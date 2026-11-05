#!/usr/bin/env bash
# Restricts the published HTTPS port to Cloudflare's ranges on the VM (run as root, re-run after
# Cloudflare changes its ranges). Defense in depth on top of the OCI security list.
#
# Docker publishes ports through the FORWARD path, so rules in INPUT do not apply to them; the
# filter goes into DOCKER-USER and matches the original destination port (443) with conntrack.
# Persist afterwards with `netfilter-persistent save` (package iptables-persistent).
set -Eeuo pipefail

PORT=443
CHAIN=FACILITOO-CLOUDFLARE
here="$(cd "$(dirname "$0")" && pwd)"

apply() {
  local tool="$1" family="$2" ranges
  ranges="$("$here/cloudflare-ips.sh" "$family")"
  [[ -n "$ranges" ]] || { echo "no $family ranges fetched, aborting" >&2; exit 1; }

  "$tool" -N "$CHAIN" 2>/dev/null || "$tool" -F "$CHAIN"
  while read -r range; do
    "$tool" -A "$CHAIN" -s "$range" -j RETURN
  done <<<"$ranges"
  "$tool" -A "$CHAIN" -j DROP

  local match=(-p tcp -m conntrack --ctorigdstport "$PORT" --ctdir ORIGINAL -j "$CHAIN")
  "$tool" -C DOCKER-USER "${match[@]}" 2>/dev/null || "$tool" -I DOCKER-USER "${match[@]}"
  echo "$tool: port $PORT limited to $(wc -l <<<"$ranges") Cloudflare $family ranges"
}

apply iptables v4
if ip6tables -L DOCKER-USER >/dev/null 2>&1; then
  apply ip6tables v6
else
  echo "ip6tables: no DOCKER-USER chain (Docker IPv6 disabled), skipped"
fi
