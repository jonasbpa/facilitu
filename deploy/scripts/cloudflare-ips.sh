#!/usr/bin/env bash
# Prints Cloudflare's current IPv4 and IPv6 ranges, one per line, from the official lists.
# Compare them with deploy/Caddyfile (trusted_proxies) and the firewall rules; update both when
# they differ. Usage: deploy/scripts/cloudflare-ips.sh [v4|v6]
set -Eeuo pipefail

family="${1:-all}"
fetch() { curl -fsS --max-time 10 "https://www.cloudflare.com/ips-$1"; echo; }

case "$family" in
  v4) fetch v4 ;;
  v6) fetch v6 ;;
  all) fetch v4; fetch v6 ;;
  *) echo "usage: $0 [v4|v6]" >&2; exit 2 ;;
esac | sed '/^$/d'
