# Umami Analytics – Feedback & Decisions (Infra → Frontend handover)

Output of the infra setup session (2026-06-08). Bring this into the **frontend
integration spec** session in the monorepo. Infra is live and verified
end-to-end on staging.

## Final identifiers & paths

| Thing | Value |
| --- | --- |
| First-party script path | `/u.js` |
| First-party collect path | `/u/api/send` |
| Tracker `data-host-url` base | `/u` (→ posts to `/u/api/send`) |
| Umami env `TRACKER_SCRIPT_NAME` | `u.js` |
| Umami app origin (`UMAMI_ORIGIN`) | `https://starfish-app-dqlfi.ondigitalocean.app` |
| Admin dashboard | `stats.stoffdach.de` (DO custom domain; DNS pending) |
| **Website ID** (STOFFDACH Sonnenschutz) | `7e79caf8-10c8-4416-9edd-dc1bb9495950` |

One shared Umami instance + one Postgres `umami` DB serve all sites
(stoffdach-sonnenschutz.de now; stoffdach-construction.de, kinddach.de,
stoffdach-rental.de later — one website entry + one Worker route pair each).

## Tracking snippet (for the Astro base layout)

**Staging** (active now; Worker route for `staging.` is deployed):

```html
<script defer
  src="https://staging.stoffdach-sonnenschutz.de/u.js"
  data-website-id="7e79caf8-10c8-4416-9edd-dc1bb9495950"
  data-host-url="https://staging.stoffdach-sonnenschutz.de/u"></script>
```

**Production** at launch (same Website ID; just swap the host):

```html
<script defer
  src="https://www.stoffdach-sonnenschutz.de/u.js"
  data-website-id="7e79caf8-10c8-4416-9edd-dc1bb9495950"
  data-host-url="https://www.stoffdach-sonnenschutz.de/u"></script>
```

Drive `data-host-url` / the host from an env var per environment
(staging vs www), so the same component works in both.

## Events to instrument (from analytics-umami.md taxonomy)

Naming: `area-element-action`, kebab-case, English. Declarative CTAs via
`data-umami-event`; conversions via `umami.track()` in success handlers.

| Element | `data-umami-event` |
| --- | --- |
| Hero primary CTA ("Angebot") | `cta-hero-quote` |
| Sticky/header CTA | `cta-header-quote` |
| Product page request CTA | `cta-pdp-quote` |
| Phone link click | `contact-phone-click` |
| Email link click | `contact-email-click` |

Form events (fire programmatically, not on button click):

| Event | When |
| --- | --- |
| `contact-form-view` | form section enters viewport |
| `contact-form-start` | first field focus |
| `contact-form-error` | validation fail |
| `contact-form-submitted` | **successful** submit (conversion) |

The Anfrage form lives at **`/kontakt-anfrage/`** (see `site-ia.md`). The
`umami.track('contact-form-submitted', { form: 'anfrage' })` call goes into
that form's success handler (`docs/architecture/contact-form.md` /
`anfrage-backend-as-built.md`).

## Funnel (configured / to configure in Umami UI)

URL scheme is real (`site-ia.md`); product systems live on root, Anfrage page
is `/kontakt-anfrage/`, `trailingSlash: always`.

1. URL `/`
2. URL `/markisen/` — product interest *(finalize to the product pages that
   actually go live at launch; consider wildcard `/markisen/*`)*
3. URL `/kontakt-anfrage/`
4. Event `contact-form-submitted` — conversion

Steps 1–3 work from pageviews; step 4 needs the frontend event wired.

## Google Ads UTM (final-URL suffix, account level)

```
utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_term={keyword}&utm_content={creative}
```

Read per-keyword behavior by filtering Umami reports on `utm_term`; build the
funnel filtered to `utm_medium=cpc`. Broad match returns the *matched* keyword,
not the exact search term.

## Key infra decisions / gotchas (so they aren't re-discovered)

- **DB SSL:** `DATABASE_URL` must end with `?sslmode=no-verify` (DO self-signed
  CA; `require` fails Prisma boot; `sslaccept=accept_invalid_certs` no longer
  works on recent Prisma).
- **Visitor IP + geo through Worker → DO:** Worker sends `X-Client-IP` (single
  value) and Vercel geo headers (`X-Vercel-IP-Country/-Country-Region/-City`
  from `request.cf`). Umami runs `CLIENT_IP_HEADER=x-client-ip`. Do **not** use
  `x-forwarded-for` (DO makes it multi-value; Umami doesn't comma-split → geo
  "Unknown"). cf-* headers are stripped on Worker egress, hence the Vercel set.
- **App instance:** DO App Platform, official image
  `ghcr.io/umami-software/umami:postgresql-latest`, 1 GB (`apps-s-1vcpu-1gb-fixed`,
  ~$10/mo), region fra. DB: DO Managed Postgres fra, ~$15/mo, shared with
  `strapi` later. Verified: `/u.js` served, `/u/api/send` accepted, hit
  attributed to website, geo = Germany/Sachsen/Leipzig, real IP → distinct
  sessions.

## Open questions / to-do for frontend + launch

- **Do Not Track:** set `data-do-not-track="true"` on the snippet? Decision
  affects the privacy-policy opt-out wording (see `datenschutz-umami-de.md`).
- **Funnel step 2 URL:** finalize once product pages are live.
- **CTA inventory:** confirm exact buttons/pages to instrument.
- **Outbound clicks:** track PDF downloads / `tel:` / `mailto:`? (open item)
- **At launch:**
  - Flip the site at `www` onto Cloudflare (proxied) — the `www` Worker route
    is already deployed and waiting.
  - In Umami: change the website Domain field staging → www and **Reset** the
    website to clear staging test data (same Website ID continues).
  - Set Google Ads final-URL suffix live and verify `utm_term`.
- **Admin DNS:** finish `stats.stoffdach.de` CNAME → app (grey cloud) + add as
  DO custom domain.
- **Trusted Sources:** restrict the Postgres cluster to the App Platform app
  (DB → Network Access).
