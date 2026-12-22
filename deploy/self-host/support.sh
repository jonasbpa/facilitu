#!/usr/bin/env bash
set -euo pipefail
[[ $EUID == 0 ]] || exit 1
account=facilitu-support
root=/var/lib/facilitu
umask 077
exec 9>"$root/support.lock"
flock 9

revoke() {
  if getent passwd "$account" >/dev/null; then
    passwd -l "$account" >/dev/null
    rm -f -- "/home/$account/.ssh/authorized_keys"
    pkill -KILL -u "$account" || true
  fi
  if iptables -w -S FACILITU_SUPPORT >/dev/null 2>&1; then
    iptables -w -F FACILITU_SUPPORT
  fi
}

case "${1:-}" in
  revoke-support)
    revoke
    ;;
  grant-support)
    [[ $# == 3 && -f $2 ]] || { echo 'Usage: facilitu-host grant-support PUBLIC_KEY_FILE IPV4_CIDR' >&2; exit 2; }
    network=$(python3 - "$3" <<'PY'
import ipaddress, sys
network = ipaddress.IPv4Network(sys.argv[1])
if network.prefixlen < 24:
    sys.exit('Use a narrow support source network.')
print(network)
PY
)
    key=$(awk 'NR == 1 && NF >= 2 && $1 == "ssh-ed25519" && $2 ~ /^[A-Za-z0-9+\/=]+$/ {print $1, $2}' "$2")
    [[ -n $key ]] || { echo 'Supply one OpenSSH Ed25519 public key.' >&2; exit 2; }
    revoke
    id "$account" >/dev/null 2>&1 || useradd -m -s /bin/bash "$account"
    home=$(getent passwd "$account" | cut -d: -f6)
    [[ $home == /home/$account && ! -L $home && ! -L $home/.ssh ]] || exit 1
    install -d -m 0700 -o root -g root "$home/.ssh"
    chmod 0755 "$home/.ssh"
    expires=$(date -u -d '+1 hour' +%Y%m%d%H%M%SZ)
    printf 'restrict,pty,from="%s",expiry-time="%s" %s\n' "$network" "$expires" "$key" > "$home/.ssh/authorized_keys"
    chmod 0644 "$home/.ssh/authorized_keys"
    iptables -w -A FACILITU_SUPPORT -p tcp --dport 22 -s "$network" -j ACCEPT
    systemctl stop facilitu-support-revoke.timer 2>/dev/null || true
    if ! systemd-run --quiet --collect --unit=facilitu-support-revoke --on-active=1h /usr/local/sbin/facilitu-host revoke-support; then
      revoke
      exit 1
    fi
    echo 'Add the same temporary SSH source to the provider firewall. Remove it when support ends.'
    ;;
  *) exit 2 ;;
esac
