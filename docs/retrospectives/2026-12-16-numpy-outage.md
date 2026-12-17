# 2026-12-16: production down after a deploy

## What happened

`https://billybjork.com/` returned 502 from about 23:37:50 to 23:40:15 UTC,
under three minutes. The deploy of `bef2060` made the server import numpy for
the first time. Railway's image, built by Nixpacks, has no `libstdc++.so.6`,
which numpy needs, so the app crashed on import. Reverting the commit restored
it.

## Why the checks missed it

- `just check` runs on a Mac, where numpy loads.
- Railway had no healthcheck. It marked the deploy a success and
  stopped the old one before the new one had answered a request.

## Fixes

- The server does not use numpy. Depth and atlas encoding run on Modal
  (`tools/rgbd/depth_modal.py`); the server sends frames and stores files.
  Pillow's AVIF encoder needs the same library, so it is not used there.
- The new version was booted, and a full atlas build run, in a Linux container
  with `libstdc++` removed, before it was deployed.
- Railway has a healthcheck on `/`, so a new version takes over only once it
  has answered a request.
