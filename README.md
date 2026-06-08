# umami-infra

Deploy configuration for one **shared, self-hosted Umami** web analytics
instance, used first-party across multiple sites:
`stoffdach-sonnenschutz.de`, `stoffdach-construction.de`, `kinddach.de`,
`stoffdach-rental.de`. A single DO App Platform app + a single Postgres `umami`
database serve all of them; each site is a separate website entry in Umami with
its own Website ID. (Initial deploy starts with `stoffdach-sonnenschutz.de`.)

This repo holds **only deploy config** — it is not a fork of Umami. We run the
official Docker image. Application source lives upstream at
[umami-software/umami](https://github.com/umami-software/umami).

## Architecture

```
Browser
  │  GET  /u.js          (first-party tracker script)
  │  POST /u/api/send     (first-party collection endpoint)
  ▼
Cloudflare (www.stoffdach-sonnenschutz.de)
  ├─ Pages:  static Astro site
  └─ Worker: umami-proxy     →  proxies /u.js and /u/api/send to the Umami app
                                        │
                                        ▼
                       DO App Platform: Umami (ghcr.io official image)
                                        │
                                        ▼
                       DO Managed Postgres (Frankfurt) — db: umami
```

Why first-party + obfuscated paths: blocklists match `umami`, `analytics`,
`script.js`, `/api/send`. Serving same-origin from the main domain under
innocuous names (`/u.js`, `/u/api/send`) makes the requests look like normal
site assets, so most blockers let them through. The admin dashboard
(`stats.stoffdach-sonnenschutz.de`) may be blocked — that is fine, visitor
tracking does not go through it.

## Contents

| Path                          | Purpose                                            |
| ----------------------------- | -------------------------------------------------- |
| `.do/app.yaml`                | DO App Platform spec (official Umami image)         |
| `cloudflare-worker/src/worker.js` | First-party proxy: `/u.js` + `/u/api/send`     |
| `cloudflare-worker/wrangler.toml` | Worker name, routes, `UMAMI_ORIGIN` var        |
| `.env.example`                | All required variables, with placeholders          |

## Path names (final)

| Public (first-party)     | Proxied to (Umami origin) | Notes                          |
| ------------------------ | ------------------------- | ------------------------------ |
| `GET /u.js`              | `/u.js`                   | `TRACKER_SCRIPT_NAME=u.js`     |
| `POST /u/api/send`       | `/api/send`               | `data-host-url=".../u"`        |

## Environment variables

| Variable              | Where set                         | Value                                  |
| --------------------- | --------------------------------- | -------------------------------------- |
| `DATABASE_URL`        | App Platform (SECRET)             | Postgres conn string, db `umami`, `?sslmode=no-verify` |
| `DATABASE_TYPE`       | App Platform                      | `postgresql` (baked into image)        |
| `APP_SECRET`          | App Platform (SECRET)             | `openssl rand -base64 32`              |
| `TRACKER_SCRIPT_NAME` | App Platform                      | `u.js`                                 |
| `CLIENT_IP_HEADER`    | App Platform                      | `x-client-ip` (Worker sets it)         |
| `UMAMI_ORIGIN`        | `wrangler.toml` `[vars]`          | DO app default URL (after Step 3)      |

Secrets are never committed. See `.env.example`.

## Deploy steps (runbook)

Source of truth for the full plan: the SZ-1 monorepo,
`docs/architecture/analytics-umami.md`.

### 1. DO Managed Postgres (Frankfurt)

1. Create a Managed PostgreSQL cluster, region **Frankfurt (fra)**.
2. Create database **`umami`** (the `strapi` db is added later in the same
   cluster).
3. Copy the connection string → this becomes `DATABASE_URL`. **End it with
   `?sslmode=no-verify`** (not `?sslmode=require`): DO uses a self-signed CA,
   and Umami's Prisma boot check (`check-db`) fails on `require` with
   "self-signed certificate in certificate chain". `no-verify` keeps SSL on
   (DO enforces it) but skips CA-chain verification. Note:
   `sslaccept=accept_invalid_certs` does NOT work with recent Prisma.
4. Under **Trusted Sources**, restrict inbound to the App Platform app
   (add the app once it exists in Step 2).

### 2. DO App Platform — Umami

1. `doctl apps create --spec .do/app.yaml` (or import the spec in the UI).
2. Set the SECRET env vars (not in the file):
   - `DATABASE_URL` — from Step 1.
   - `APP_SECRET` — `openssl rand -base64 32`.
3. Deploy. Wait for the health check (`/api/heartbeat`) to pass.
4. Note the app's default URL (`https://umami-xxxxx.ondigitalocean.app`).

### 3. Dashboard subdomain (admin only)

1. Point `stats.stoffdach-sonnenschutz.de` at the Umami app
   (App Platform → Settings → Domains).
2. Log in with the default `admin` / `umami`, then **change the password
   immediately**.
3. Add the website (`www.stoffdach-sonnenschutz.de`) → note the
   **Website ID** (used by the frontend tracking snippet).

### 4. Cloudflare Worker proxy

1. In `cloudflare-worker/wrangler.toml`, set `UMAMI_ORIGIN` to the DO app URL
   from Step 2.
2. (For region/city geo data) Cloudflare dashboard → **Rules → Settings →
   Managed Transforms → enable "Add visitor location headers"**.
3. `cd cloudflare-worker && npx wrangler deploy`.
4. Verify:
   - `GET https://www.stoffdach-sonnenschutz.de/u.js` returns the tracker JS.
   - `POST https://www.stoffdach-sonnenschutz.de/u/api/send` is accepted by
     Umami (a test hit shows up with the **real visitor IP**, not a
     Cloudflare IP).

### 5. Frontend integration (separate spec, in the monorepo)

Not done here. The tracking snippet, `data-umami-event` attributes, and the
`umami.track()` call in the Anfrage form success handler are wired in the
monorepo's frontend integration spec. Snippet shape:

```html
<script
  defer
  src="/u.js"
  data-website-id="<UMAMI_WEBSITE_ID>"
  data-host-url="https://www.stoffdach-sonnenschutz.de/u"></script>
```

## Adding another website (shared instance)

The same instance serves all four domains. To onboard a site (e.g.
`kinddach.de`):

1. **Umami UI** → add the website → note its **Website ID**.
2. **Cloudflare**: the domain must be on Cloudflare (zone active). Enable the
   "Add visitor location headers" Managed Transform on that zone too.
3. **`wrangler.toml`**: uncomment / add the route pair for that domain
   (`/u.js` + `/u/api/send`, `zone_name` = that domain). Re-run
   `npx wrangler deploy`. One Worker covers all zones in the same account.
4. **Frontend** (that site's codebase): add the snippet with the site's own
   `data-website-id` and `data-host-url="https://www.<domain>/u"`. Path names
   stay `/u.js` + `/u/api/send` everywhere (`TRACKER_SCRIPT_NAME` is global).

No new DO app, DB, or `APP_SECRET` is needed per site — only a website entry,
a route pair, and the snippet.

## Notes

- Git: this repo is managed manually (commits via GitHub Desktop). No CI here.
- **Visitor IP + geo through the double proxy (Worker → DO):** the Worker sends
  the visitor IP in `X-Client-IP` (single value) and the edge geo in the Vercel
  header family (`X-Vercel-IP-Country/-Country-Region/-City`). Reasons:
  Cloudflare strips `cf-*` headers on egress, and Umami's `CLIENT_IP_HEADER`
  path does not comma-split (so `x-forwarded-for`, which DO turns multi-value,
  parses as an invalid IP and geo silently becomes "Unknown"). Umami runs with
  `CLIENT_IP_HEADER=x-client-ip`. No Cloudflare Managed Transform is required —
  geo is injected from `request.cf` in the Worker.
