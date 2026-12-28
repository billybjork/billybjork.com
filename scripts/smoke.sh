#!/usr/bin/env bash
# Production smoke check: every public hostname answers 200 over HTTPS with a
# certificate that is not close to expiring. For a hostname behind Cloudflare,
# also: its pages may be cached, a project's fragment (which counts a view) is
# not, and Railway answers for it without Cloudflare. Exits non-zero on any failure.
# Usage: scripts/smoke.sh [host ...]   (defaults to the apex and www)
set -euo pipefail

hosts=("$@")
[ ${#hosts[@]} -eq 0 ] && hosts=(billybjork.com www.billybjork.com)
min_cert_days=${MIN_CERT_DAYS:-14}
failures=0

fail() { echo "FAIL $1: $2"; failures=$((failures + 1)); }

# Railway's name for each hostname (`just domains`), which its own DNS record holds but a proxied one hides.
railway_target() {
  case "$1" in
    billybjork.com) echo dp05nhne.up.railway.app ;;
    www.billybjork.com) echo qqj8m13k.up.railway.app ;;
  esac
}

cert_days() { # SERVER HOST: days left on the certificate SERVER gives for HOST
  local not_after expires
  not_after=$(echo | openssl s_client -servername "$2" -connect "$1:443" 2>/dev/null |
    openssl x509 -noout -enddate | cut -d= -f2)
  expires=$(date -j -f '%b %e %T %Y %Z' "$not_after" +%s 2>/dev/null || date -d "$not_after" +%s)
  echo $(((expires - $(date +%s)) / 86400))
}

headers() { curl -sS -o /dev/null -D- --max-time 15 "$1" | tr -d '\r' | tr '[:upper:]' '[:lower:]'; }

cache_status() { headers "$1" | sed -n 's/^cf-cache-status: //p'; }

check_proxied() { # HOST: prints why it fails, if it does
  local host=$1 status slug target code
  status=$(cache_status "https://$host/")
  case "$status" in
    hit | miss | expired | updating | revalidated | stale) ;;
    *) echo "the page is not cached at the edge (cf-cache-status: ${status:-none})"; return ;;
  esac

  slug=$(curl -sS --max-time 15 "https://$host/feed.xml" | grep -o '<guid[^>]*>[^<]*' | head -1 | sed 's|.*/||')
  status=$(cache_status "https://$host/$slug?_partial=1&_prefetch=1")
  case "$status" in
    dynamic | bypass) ;;
    *) echo "a project's fragment is cached, so its views are not counted (cf-cache-status: ${status:-none})"; return ;;
  esac

  target=$(railway_target "$host")
  [ -n "$target" ] || return 0
  # Cloudflare accepts any certificate from Railway (SSL mode Full), and so does this.
  code=$(curl -ksS -o /dev/null -w '%{http_code}' --max-time 15 --connect-to "$host:443:$target:443" "https://$host/" 2>&1) || true
  [ "$code" = 200 ] || echo "Railway itself answers $code"
}

for host in "${hosts[@]}"; do
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "https://$host/" 2>&1) || {
    fail "$host" "request failed ($code)"
    continue
  }
  [ "$code" = 200 ] || { fail "$host" "HTTP $code"; continue; }

  days=$(cert_days "$host" "$host")
  [ "$days" -ge "$min_cert_days" ] || { fail "$host" "certificate expires in ${days}d"; continue; }

  via=Railway
  if headers "https://$host/" | grep -q '^cf-ray:'; then
    via=Cloudflare
    problem=$(check_proxied "$host")
    [ -z "$problem" ] || { fail "$host" "$problem"; continue; }
  fi

  echo "ok   $host (HTTP 200, cert ${days}d, via $via)"
done

exit "$failures"
