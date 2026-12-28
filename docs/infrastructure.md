# Infrastructure

What runs production, where each piece is configured, and how to check it.
`just smoke` probes the public hostnames; `just domains` prints Railway's view
of the custom domains.

## Map

| Piece | Vendor | Configured in |
| --- | --- | --- |
| App (FastAPI, `nixpacks.toml`) | Railway, project and service `billybjork.com`, environment `production` | Railway dashboard / `railway` CLI |
| Deploy healthcheck | Railway: a new version must answer `/` within 5 minutes, or the old one keeps serving | Railway service settings (`railway environment config`) |
| Runtime env vars | Railway service variables | `railway variables`; `.env.example` documents each one |
| DNS, and the edge cache in front of the site | Cloudflare, zone `billybjork.com`, Free plan, in the Heaters account | Cloudflare dashboard |
| Registrar | Squarespace Domains (migrated from Google Domains) | Squarespace, signed in with Billy's personal Google account |
| Email | Google Workspace | Workspace Admin console |
| Media | S3 behind CloudFront (`CLOUDFRONT_DOMAIN`); answers any origin with CORS headers, which the point clouds need | AWS |
| Page views | The media bucket, prefix `views/`: one empty object per view, named by project, day, and a visitor hash keyed with `COOKIE_SECRET`. Only the Railway `production` environment writes them | `analytics.py` |
| Point-cloud depth | Modal GPU, app `rgbd-depth`, called by the site after a save and by `just rgbd`; costs nothing idle | `tools/rgbd/depth_modal.py`, deployed with `just rgbd-deploy`; token in Railway as `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET`, in `~/.modal.toml` locally |

## DNS

Cloudflare is authoritative. The two records that lead to the site are proxied
(orange cloud), so visitors reach Cloudflare and get its certificate; the rest
are DNS-only:

| Name | Type | Target | Why |
| --- | --- | --- | --- |
| `billybjork.com` | CNAME (flattened at the apex) | `dp05nhne.up.railway.app` | Railway custom domain |
| `www` | CNAME | `qqj8m13k.up.railway.app` | Railway custom domain |
| `_railway-verify` | TXT | `railway-verify=…` | Railway ownership proof for the apex custom domain |
| `billybjork.com` | MX ×5 | `aspmx.l.google.com` and `alt1`–`alt4` | Workspace mail |
| `billybjork.com` | TXT | `google-site-verification=…` ×2 | Workspace and Search Console ownership |
| `billybjork.com` | TXT | `v=spf1 include:_spf.google.com ~all` | SPF: Workspace is the only sender |
| `google._domainkey` | TXT | `v=DKIM1; k=rsa; p=…` | DKIM key for Workspace (Admin console → Gmail → Authenticate email) |
| `_dmarc` | TXT | `v=DMARC1; p=reject; …` | DMARC: receivers reject mail failing SPF and DKIM, so a new sender needs aligned SPF or DKIM before it sends |

The Railway targets come from Railway, not from us: `just domains` shows the
record each custom domain requires and whether it has propagated. Point
hostnames at those names, never at an IP; Railway moves its edge IPs
(`docs/retrospectives/2026-09-29-apex-outage.md`).

`just domains` can show `REQUIRES_UPDATE` for a proxied record: Railway sees
Cloudflare's addresses in place of its own name.

## Edge cache

Cloudflare keeps copies of pages and `/static`, for as long as the site's own
`Cache-Control` says (`middleware/cache_control.py`): a page is fresh for five
minutes, then for a day it is served at once while Cloudflare fetches the next.

- **What is never kept:** a request with the `bb_edit` cookie, `?_partial`
  (answering it counts a view), `/api/`, `/edit/`, and any response without a
  `Cache-Control`, such as a 404. The cache rule "Pages by their own headers"
  says so (Caching → Cache Rules).
- **Clearing:** a save clears the pages within about 15 seconds, and a deploy
  clears everything after two minutes (`edge_cache.py`), with
  `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_PURGE_TOKEN` from Railway. By hand:
  Caching → Configuration → Purge Everything.
- **Zone settings it depends on:** SSL mode Full (Railway's docs say Full
  (strict) does not work), Always Use HTTPS on, Browser Cache TTL "Respect
  Existing Headers" (the default would hold pages in browsers for four hours),
  Email Address Obfuscation off (it rewrites the HTML), Smart Tiered Cache on.
- **Limits:** an upload over 100 MB or an answer slower than 125 seconds fails
  at Cloudflare. For those, edit at
  `https://billybjorkcom-production.up.railway.app/edit/login`, which goes
  straight to Railway. It is also the way to see the site without the cache.

**Turning it off:** check that `just domains` shows both certificates as
`VALID`, since visitors get Railway's again. Then DNS → Records → Edit on
`billybjork.com` and `www` → Proxy status off. It takes effect within about
five minutes. Nothing else needs undoing.

## Checking production

- `just smoke` fails on any hostname that does not return 200 over HTTPS or
  whose certificate expires within 14 days. Behind Cloudflare that is
  Cloudflare's certificate; there it also fails when pages are not cached, when
  a project's fragment is, or when Railway does not answer by itself.
  `.github/workflows/smoke.yml` runs it on a schedule; GitHub emails on failure.
- A certificate stuck in `ISSUING` or `VALIDATING_OWNERSHIP` in `just domains`
  means Railway cannot see a record it requires: the traffic CNAME, or for a
  newly added domain the `_railway-verify` TXT. Fix DNS first; the
  certificate follows.
