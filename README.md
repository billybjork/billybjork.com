# billybjork.com

Personal portfolio site: server-rendered public pages, a file-based CMS, in-browser block editing, media processing, and persistence to S3-compatible object storage.

## Code map

Imports point down this list; `tests/test_architecture.py` enforces it.

| Where | What it owns |
| --- | --- |
| `main.py` | `create_app()`: wiring, startup, error pages |
| `routers/` | HTTP: `pages` (public site), `media` (`/media/*`), `feed`, `auth`, `admin` (content APIs), `admin_media` (upload and video APIs), `valentine` |
| `edit_auth.py`, `client_address.py`, `analytics.py`, `templating.py`, `static_files.py` | Who may edit, who is asking, page views (one empty object each, under `views/` in the bucket), Jinja setup (with each page's CSS inline), `/static` in brotli |
| `middleware/` | Cache and security headers, proxy scheme |
| `media/` | `image`, `video` (ffmpeg), `hero_sessions` (the hero video workflow), `uploads` (dedupe) |
| `cms/` | Content on disk: `projects`, `about`, `site_settings`, `documents` (frontmatter files), `markdown` (rendering), `sync` (to and from object storage), `assets` (registry and orphan cleanup), `paths` |
| `object_storage.py`, `config.py`, `media/keys.py`, `media/sprite_format.py`, `media/rgbd_format.py` | The bucket and public URLs; settings; the bucket's layout, sprite and point-cloud atlas formats, shared by `cms` and `media` |
| `tools/` | One-off scripts, and `tools/rgbd/`: the point-cloud atlas pipeline (`just rgbd`) |
| `static/ts/` | Frontend, one esbuild bundle per entry (`esbuild.config.mjs`, with the unused parts of three.js cut by `three-slim.mjs`): `roll/` (the homepage), `point-cloud/` (its other view, `?view=clouds`, which the `1` key brings up and projects are edited in), `about/`, `edit/`, with `project/` (an open project's content) and `core/` shared |

## Setup

Requires Python 3.12+, Node 20+, `uv`, `just`, and ffmpeg.

```bash
just setup
cp .env.example .env   # or: fnox exec -- just dev, with production-like secrets
just dev               # http://localhost:8001, rebuilding the frontend on change
```

Without object storage, set `CONTENT_STARTUP_SYNC_POLICY=off` for a first boot: text edits work locally, uploads and video processing do not.

`just check` is the gate. `just` lists the other entrypoints.

## Environment

`.env.example` lists every variable. `docs/infrastructure.md` says what production uses.

- `EDIT_TOKEN` enables remote edit login at `/edit/login`. `COOKIE_SECRET` signs its cookie and defaults to the token.
- `LOCALHOST_EDIT_BYPASS` lets localhost edit without login. Defaults to on only when `EDIT_TOKEN` is unset.
- `CONTENT_STARTUP_SYNC_POLICY`: `always` (default) pulls `content/` from object storage at startup; `guarded` does so only once the canonical marker exists; `off` skips it.
- `OBJECT_STORAGE_*` configure any S3-compatible bucket. `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `S3_BUCKET` and `CLOUDFRONT_DOMAIN` are accepted in their place, and are what production sets.
- `OBJECT_STORAGE_PUBLIC_BASE_URL` (or `CLOUDFRONT_DOMAIN`) is the host written into saved content URLs. `OBJECT_STORAGE_LEGACY_PUBLIC_BASE_URLS` lists older hosts rewritten to it at read time. For a bucket that isn't public, point the base at the app's own `/media` route.
- `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_PURGE_TOKEN` (permission: Zone, Cache Purge) let the site clear its copies at Cloudflare after a save and a deploy. Unset, it clears nothing.
- `STATIC_VERSION` is the `?v=` cache-buster for `/static/*`, served as immutable. It comes from each file's content when unset.

To move public asset hosts: copy objects preserving keys, set the new base and list the old one as legacy, then optionally `uv run python tools/rewrite_asset_base_urls.py --apply` followed by `uv run python -m cms.sync seed`, since the script changes only local files.

## Routes

Public: `/`, `/me`, `/{slug}` (a project, 404 for a draft unless editing; `?_partial=1` returns just its detail fragment and counts a view, which `&_prefetch=1` suppresses), `/feed.xml`, `/media/*`, `/will-you-be-my-valentine`.

Editing: `/edit/login`, `/edit/logout`, `/api/*` (gated server-side by `edit_auth.require_edit_mode`). `Cmd/Ctrl+E` enters edit mode on project pages and `/me`.

## Content

```text
content/
├── about.md
├── assets.json       upload dedupe registry
├── settings.json     social links, about photo
└── projects/{slug}.md
```

Project frontmatter:

```yaml
---
name: Project Title
slug: project-slug
date: 2024-01-15
draft: false
pinned: false
og_image: https://cdn.example.com/images/custom-og.webp # optional
video:
  hls: https://cdn.example.com/videos/slug/1700000000/master.m3u8
  thumbnail: https://cdn.example.com/images/thumbnails/slug_1700000000.webp # the first frame of the sprite range
  spriteSheet: https://cdn.example.com/images/sprite-sheets/slug_1700000000_sprite_sheet.jpg
  sprite_start: 12.5 # the range picked in the editor, in seconds
  sprite_duration: 3.0
  rgbd: # written by the server after a save, or `just rgbd slug --publish`; without it the project shows its thumbnail, as it does where its cloud cannot load
    base_url: https://cdn.example.com/images/rgbd/slug/1700000000
    frames: 30
    columns: 5
    sizes: [320x180]
youtube: https://youtube.com/watch?v=...
---
```

The OG image is `og_image`, else `video.thumbnail`, else `video.spriteSheet`.

**Object storage is the runtime source of truth; git is a backup.** Saves write the local file and then upload it, and report `synced: false` if the upload failed. Startup pulls everything back and removes local files the bucket lacks, unless the bucket has no content at all. Deletes and renames archive to `content-archive/` first, and stop if that fails. Direct edits under `content/` are not canonical until published:

```bash
uv run python -m cms.sync seed                 # upload content/ and write the canonical marker
uv run python -m cms.sync seed --delete-extra  # also remove stale keys
uv run python -m cms.sync status
```

Saves use optimistic locking: a request carries `base_revision`, a mismatch returns `409`, and the editor offers `Keep mine` (force) or `Load theirs`.

## Media

| Type | Processing | Output |
| --- | --- | --- |
| Images | Resize (max 2000px) | WebP @ 80%, deduplicated by content |
| Content videos | Compress | MP4 @ 720p, crf 28 |
| Hero videos | Full pipeline | HLS ladder, sprite sheet, poster of the range's first frame |

Point-cloud atlases (`media/rgbd.py`): the project's sprite range at 10 fps, with depth estimated on a Modal GPU, as colour and greyscale depth AVIF atlases with 320 px frames (long edge), none over 4096 px on an edge. With `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET` set, saving a new hero video or sprite range builds them in the background, at about 2 cents a time; a clip that fails is not retried until the app restarts. `just rgbd <slug>` builds them by hand into `.local/rgbd/<slug>/`. `--publish` uploads them and records them in the frontmatter. It pulls `content/` from the bucket first; the running site picks the change up at its next deploy.

`media/keys.py` defines the object keys. Hero video files are deleted only when no content references them and no encode is writing them; a project's hero folder need not match its slug.
