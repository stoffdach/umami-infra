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
 *   GET  /u.js        ->  <origin>/u.js      (tracker script; Umami env TRACKER_SCRIPT_NAME=u.js)
 *   POST /u/api/send  ->  <origin>/api/send  (collection endpoint)
 *
 * The Worker forwards the real visitor IP (CF-Connecting-IP) as
 * X-Forwarded-For and passes through Cloudflare's geo headers
 * (CF-IPCountry, CF-Region-Code, CF-IPCity) so sessions and location data are
 * correct. Umami must run with CLIENT_IP_HEADER=x-forwarded-for.
 *
 * To get region/city (not just country), enable in Cloudflare:
 *   Rules → Settings → Managed Transforms → "Add visitor location headers".
 *
 * env.UMAMI_ORIGIN — the DO App Platform default URL of the Umami app
 * (set in wrangler.toml [vars] after the App Platform deploy). Not a secret.
 */

const SCRIPT_ROUTE = "/u.js";
const COLLECT_ROUTE = "/u/api/send";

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
    if (request.method === "GET" && url.pathname === SCRIPT_ROUTE) {
      targetPath = "/u.js";
    } else if (request.method === "POST" && url.pathname === COLLECT_ROUTE) {
      targetPath = "/api/send";
    } else {
      return new Response("Not found", { status: 404 });
    }

    // Copy inbound headers (this carries the CF-* geo headers through) and
    // overwrite X-Forwarded-For with the clean, single visitor IP.
    const headers = new Headers(request.headers);
    const clientIp = request.headers.get("CF-Connecting-IP");
    if (clientIp) headers.set("X-Forwarded-For", clientIp);
    headers.delete("Host"); // let fetch() set the origin Host

    const upstream = await fetch(origin + targetPath + url.search, {
      method: request.method,
      headers,
      body: request.method === "POST" ? request.body : undefined,
    });

    const response = new Response(upstream.body, upstream);

    // Let the edge cache the tracker script briefly; never cache collection.
    if (targetPath === "/u.js") {
      response.headers.set("Cache-Control", "public, max-age=3600");
    } else {
      response.headers.set("Cache-Control", "no-store");
    }

    return response;
  },
};
