/**
 * Cloudflare Worker — first-party Umami proxy for SZ-1
 * (www.stoffdach-sonnenschutz.de)
 *
 * Why: ad/tracking blockers match on `umami`, `analytics`, `script.js`, and
 * `/api/send`. Serving the tracker and the collection endpoint first-party,
 * same-origin from the main domain under innocuous paths makes the requests
 * indistinguishable from normal site assets, so most blockers let them pass.
 *
 * Routes (see wrangler.toml):
 *   GET  /u.js          ->  <origin>/u.js        (tracker script; Umami env TRACKER_SCRIPT_NAME=u.js)
 *   POST /u/api/send    ->  <origin>/api/send    (collection endpoint)
 *   GET  /r.js          ->  <origin>/recorder.js (session-replay recorder script)
 *   POST /u/api/record  ->  <origin>/api/record  (replay collection endpoint)
 *
 * Replay note: Umami's recorder.js CANNOT be renamed via TRACKER_SCRIPT_NAME
 * (that env only aliases script.js → u.js, not the separately-built recorder),
 * and it posts rrweb chunks to a DIFFERENT endpoint (/api/record, not
 * /api/send). Both therefore need their own first-party routes here, otherwise
 * the replay would have to load from the raw umami host and defeat the whole
 * ad-blocker-resistance scheme. The page sets data-host-url=…/u, so the
 * recorder derives its POST target as …/u/api/record.
 *
 * Visitor IP + geo: this is fiddly because Umami sits behind TWO proxies
 * (this Worker, then DO's ingress) and Cloudflare strips cf-* headers on the
 * Worker's egress fetch. So:
 *   - IP:  we pass the real visitor IP in a dedicated, single-value header
 *          `X-Client-IP`. Umami must run with CLIENT_IP_HEADER=x-client-ip.
 *          (We avoid X-Forwarded-For for this: DO appends its own hop, making
 *          it multi-value, and Umami's CLIENT_IP_HEADER path does NOT
 *          comma-split — it would then parse an invalid IP and drop geo.)
 *   - GEO: taken from `request.cf` (always populated on a zoned route) and
 *          injected as the Vercel header family `X-Vercel-IP-Country/-Region/
 *          -City`, which Umami also recognises and which is NOT cf-prefixed,
 *          so it survives the egress. cf-* geo headers would be stripped.
 *
 * Without a valid single IP, Umami's getLocation() returns early and every
 * visitor shows as "Unknown".
 *
 * env.UMAMI_ORIGIN — the DO App Platform default URL of the Umami app
 * (set in wrangler.toml [vars] after the App Platform deploy). Not a secret.
 */

const SCRIPT_ROUTE = "/u.js";
const COLLECT_ROUTE = "/u/api/send";
const RECORDER_SCRIPT_ROUTE = "/r.js";
const RECORD_COLLECT_ROUTE = "/u/api/record";

// --- Edge bot filtering -----------------------------------------------------
// Drops obvious bots before they reach Umami. Deliberately catches only what
// Umami's server-side isbot (user-agent based) MISSES: requests that fake a
// normal browser UA but originate from cloud / data-center networks, plus
// empty user-agents. Named crawlers (Googlebot, GPTBot, …) are already handled
// by Umami's isbot and the Cloudflare "Block AI scrapers" toggle — not
// duplicated here.
//
// Lives in the Worker (not a per-zone WAF rule) so it protects EVERY site this
// one Worker serves, in one version-controlled place. High-precision signals
// only → effectively zero false positives, and even a misclassification only
// drops an analytics hit, never affects the actual website (served by Pages).
//
// ASNs of major cloud / data-center providers — keep in sync with
// docs/architecture/analytics-bot-protection.md (§9) in the website repo.
const DATACENTER_ASNS = new Set([
  16509, 14618, // Amazon AWS
  15169, 396982, // Google / Google Cloud
  8075, // Microsoft Azure
  14061, // DigitalOcean
  24940, // Hetzner
  16276, // OVH
  20473, // Vultr / Choopa
  63949, // Akamai / Linode
  31898, // Oracle Cloud (OCI)
  12876, // Scaleway / Online SAS
  51167, // Contabo
  45102, // Alibaba Cloud
  60781, // LeaseWeb
  9009, // M247
  132203, // Tencent Cloud
]);

function isLikelyBot(request) {
  const ua = (request.headers.get("user-agent") || "").trim();
  if (ua === "") return true; // empty UA → effectively always a script/bot
  const asn = request.cf && request.cf.asn;
  if (asn && DATACENTER_ASNS.has(asn)) return true; // real visitors ≠ data centers
  return false;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = (env.UMAMI_ORIGIN || "").replace(/\/$/, "");

    if (!origin) {
      return new Response("Proxy misconfigured: UMAMI_ORIGIN is not set", {
        status: 500,
      });
    }

    let targetPath;
    let isScript = false; // script routes are cacheable; collection routes never
    if (request.method === "GET" && url.pathname === SCRIPT_ROUTE) {
      targetPath = "/u.js";
      isScript = true;
    } else if (request.method === "GET" && url.pathname === RECORDER_SCRIPT_ROUTE) {
      targetPath = "/recorder.js";
      isScript = true;
    } else if (request.method === "POST" && url.pathname === COLLECT_ROUTE) {
      targetPath = "/api/send";
    } else if (request.method === "POST" && url.pathname === RECORD_COLLECT_ROUTE) {
      targetPath = "/api/record";
    } else {
      return new Response("Not found", { status: 404 });
    }

    // Drop obvious bots before they ever reach Umami. 204 = silent success:
    // the client gets a normal empty response, the hit is simply never
    // recorded. Applies to both the script and the collection route.
    if (isLikelyBot(request)) {
      return new Response(null, { status: 204 });
    }

    // Copy inbound headers, then hand Umami a clean visitor IP + edge geo.
    const headers = new Headers(request.headers);
    const clientIp = request.headers.get("CF-Connecting-IP");
    if (clientIp) {
      // Dedicated single-value header → Umami reads it via
      // CLIENT_IP_HEADER=x-client-ip. DO does not append to this name, so it
      // stays a single, parseable IP.
      headers.set("X-Client-IP", clientIp);
    }

    // Geo from Cloudflare's edge, sent as the Vercel header family (not
    // cf-prefixed, so it is not stripped on egress; Umami recognises it).
    const cf = request.cf;
    if (cf) {
      if (cf.country) headers.set("X-Vercel-IP-Country", cf.country);
      if (cf.regionCode) headers.set("X-Vercel-IP-Country-Region", cf.regionCode);
      if (cf.city) headers.set("X-Vercel-IP-City", cf.city);
    }

    headers.delete("Host"); // let fetch() set the origin Host

    const upstream = await fetch(origin + targetPath + url.search, {
      method: request.method,
      headers,
      body: request.method === "POST" ? request.body : undefined,
    });

    const response = new Response(upstream.body, upstream);

    // Let the edge cache the tracker / recorder scripts briefly; never cache
    // collection endpoints (pageviews + replay chunks).
    if (isScript) {
      response.headers.set("Cache-Control", "public, max-age=3600");
    } else {
      response.headers.set("Cache-Control", "no-store");
    }

    return response;
  },
};
