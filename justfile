# billybjork.com developer entrypoints. `just` lists them. `just check` is the
# one definition of green.

set dotenv-load := true
set shell := ["bash", "-euo", "pipefail", "-c"]

default:
    @just --list --unsorted

# Install Python and Node dependencies.
setup:
    uv sync
    npm ci

# Run the app locally with reload, rebuilding the frontend bundle on change.
dev:
    trap 'kill 0' EXIT; npm run watch & uv run uvicorn main:create_app --factory --reload --port 8001

# The gate: lockfile, frontend tests, typecheck, bundle build, and Python route tests.
check: lockfile
    npm test
    npm run typecheck
    npm run build
    uv run python -m unittest discover -s tests -p 'test_*.py'

# Fail if `npm ci` on Railway's npm (10, from nodejs_20 in nixpacks.toml)
# would reject package-lock.json. Regenerate with `npx npm@11 install`; npm 10
# crashes resolving this tree.
lockfile:
    d=$(mktemp -d) && trap 'rm -rf "$d"' EXIT && cp package.json package-lock.json "$d" && cd "$d" && npx --yes npm@10 ci --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null && echo "lockfile ok (npm 10)"

# Build point-cloud atlases from a project's video (Modal GPU): `just rgbd surf`, `--all`, `--publish`.
rgbd *args:
    fnox exec -- uv run python tools/rgbd/build.py {{args}}

# Deploy the depth model the point-cloud atlases are made with, after a change to it.
rgbd-deploy:
    uv run modal deploy tools/rgbd/depth_modal.py

# Probe production: HTTP 200 and a healthy certificate on every hostname.
smoke *hosts:
    scripts/smoke.sh {{hosts}}

# Railway's view of the custom domains: required DNS target and cert status.
domains:
    scripts/railway-domains.sh
