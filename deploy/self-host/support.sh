#!/usr/bin/env bash
# Limited support access: one temporary account, treated as hostile. The firewall blocks every
# connection it starts, sshd reads its key outside its home, and revoking deletes the account.
set -uo pipefail
[[ $EUID == 0 ]] || exit 1
account=facilitu-support
# firewall.py blocks this id. It is far from the ids that services use inside containers.
uid=50000
root=/var/lib/facilitu
keys=/etc/ssh/facilitu-support-keys
sshd_config=/etc/ssh/sshd_config.d/00-facilitu-support.conf
umask 077
exec 9>"$root/support.lock"
flock 9

alive() { pgrep -U "$uid" >/dev/null || pgrep -u "$uid" >/dev/null; }

stop_processes() {
  systemctl stop "user@$uid.service" "user-$uid.slice" 2>/dev/null
  for _ in {1..50}; do
    alive || return 0
    # One signal to everything the account runs, so a process that keeps forking cannot escape.
    setpriv --reuid "$uid" --regid "$uid" --clear-groups kill -KILL -1 2>/dev/null
    pkill -KILL -U "$uid"
    sleep 0.1
  done
  return 1
}

remove_schedules() {
  rm -rf -- "/var/spool/cron/crontabs/$account" "/var/lib/systemd/linger/$account"
  [[ ! -d /var/spool/cron/atjobs ]] || find /var/spool/cron/atjobs -uid "$uid" -delete
}

# Runs every step even when one fails, then checks the result instead of trusting the steps.
revoke() {
  local left=() mount owner
  iptables -w 10 -F FACILITU_SUPPORT 2>/dev/null
  rm -rf -- "$keys"
  owner=$(getent passwd "$uid" | cut -d: -f1)
  if [[ -n $owner && $owner != "$account" ]]; then
    # The steps below go by id, so they would end this account's processes and delete its files.
    echo "The account $owner uses the id $uid, which is reserved for support, so nothing of it was touched." >&2
    ! getent passwd "$account" >/dev/null
    return
  fi
  if getent passwd "$account" >/dev/null; then
    # An expired account cannot sign in or start scheduled jobs while the rest is removed.
    usermod --expiredate 1 --lock --shell /usr/sbin/nologin "$account"
  fi
  stop_processes
  remove_schedules
  stop_processes
  # A user may mount a FUSE file system, which even root cannot read or delete.
  while read -r mount; do umount -l -- "$(printf '%b' "$mount")"; done < <(
    awk -v owner="user_id=$uid" -v home="/home/$account" \
      '$2 == home || index($2, home "/") == 1 || ("," $4 ",") ~ ("," owner ",") {print $2}' /proc/mounts | tac)
  rm -rf --one-file-system -- "/home/$account" "/var/mail/$account"
  find /dev/shm /home /run /tmp /var -xdev \( -path /var/lib/docker -o -path /var/lib/containerd \) -prune \
    -o -uid "$uid" -print0 2>/dev/null | xargs -0r rm -rf --one-file-system --
  if getent passwd "$account" >/dev/null; then userdel --force "$account"; fi
  if getent group "$account" >/dev/null; then groupdel "$account"; fi

  [[ -z $(iptables -w 10 -S FACILITU_SUPPORT 2>/dev/null | grep '^-A') ]] || left+=('firewall rule')
  [[ ! -e $keys ]] || left+=('key')
  ! getent passwd "$account" >/dev/null || left+=('account')
  ! alive || left+=('processes')
  [[ ! -e /home/$account && ! -L /home/$account ]] || left+=('home')
  [[ ! -e /var/spool/cron/crontabs/$account ]] || left+=('scheduled jobs')
  if ((${#left[@]})); then
    printf 'Support access was not fully removed: %s. Restart the server and run this again.\n' "${left[*]}" >&2
    return 1
  fi
}

fail() {
  echo "$1" >&2
  revoke
  exit 1
}

grant() {
  local network key expires
  [[ $# == 2 && -f $1 ]] || { echo 'Usage: facilitu-host grant-support PUBLIC_KEY_FILE IPV4_CIDR' >&2; exit 2; }
  network=$(python3 - "$2" <<'PY'
import ipaddress, sys
try:
    network = ipaddress.IPv4Network(sys.argv[1])
except ValueError:
    sys.exit('Use an IPv4 address or network for the support source, such as 203.0.113.7/32.')
if network.prefixlen < 24:
    sys.exit('Use a narrow support source network.')
print(network)
PY
  ) || exit 1
  key=$(awk 'NR == 1 && NF >= 2 && $1 == "ssh-ed25519" && $2 ~ /^[A-Za-z0-9+\/=]+$/ {print $1, $2}' "$1")
  [[ -n $key ]] || { echo 'Supply one OpenSSH Ed25519 public key.' >&2; exit 2; }
  revoke || exit 1
  if getent passwd "$uid" >/dev/null; then
    echo "Another account uses the id $uid, which the firewall blocks for support." >&2
    exit 1
  fi
  python3 "$(dirname -- "${BASH_SOURCE[0]}")/firewall.py" apply || exit 1

  local file
  for file in /etc/cron.deny /etc/at.deny; do
    grep -Fxq "$account" "$file" 2>/dev/null || printf '%s\n' "$account" >>"$file"
    chmod 0644 "$file"
  done
  # No subordinate ids: they would let the account act under ids the firewall does not know.
  useradd --create-home --shell /bin/bash --uid "$uid" --user-group \
    -K SUB_UID_COUNT=0 -K SUB_GID_COUNT=0 "$account" || fail 'The support account could not be created.'
  ! grep -qs "^$account:" /etc/subuid /etc/subgid || fail 'The support account received subordinate ids.'

  cat >"$sshd_config" <<EOF_SSHD
# Written by facilitu-host grant-support.
Match User $account
  AuthorizedKeysFile $keys
  AuthorizedKeysCommand none
  AuthenticationMethods publickey
  PasswordAuthentication no
  KbdInteractiveAuthentication no
  AllowAgentForwarding no
  AllowStreamLocalForwarding no
  AllowTcpForwarding no
  GatewayPorts no
  PermitTunnel no
  PermitUserRC no
  X11Forwarding no
EOF_SSHD
  chmod 0644 "$sshd_config"
  mkdir -p -m 0755 /run/sshd
  if ! sshd -t; then
    rm -f -- "$sshd_config"
    fail 'The SSH configuration is not valid, so support access was not opened.'
  fi
  sshd -T -C "user=$account,host=support,addr=${network%/*}" |
    grep -Fxi "authorizedkeysfile $keys" >/dev/null ||
    fail 'Another SSH setting overrides the support rules, so support access was not opened.'
  if systemctl is-active --quiet ssh.service; then systemctl reload ssh.service || fail 'SSH could not reload.'; fi

  expires=$(date -u -d '+1 hour' +%Y%m%d%H%M%SZ)
  printf 'restrict,pty,from="%s",expiry-time="%s" %s\n' "$network" "$expires" "$key" >"$keys"
  chmod 0644 "$keys"
  systemctl stop facilitu-support-revoke.timer facilitu-support-revoke.service 2>/dev/null
  systemd-run --quiet --collect --unit=facilitu-support-revoke --on-active=1h \
    -p Restart=on-failure -p RestartSec=60 /usr/local/sbin/facilitu-host revoke-support ||
    fail 'The end of the support access could not be scheduled.'
  iptables -w 10 -A FACILITU_SUPPORT -s "$network" -j ACCEPT || fail 'The firewall could not admit support.'
  echo 'Support can connect as facilitu-support for one hour. Add the same temporary SSH source to the'
  echo 'provider firewall, and remove it when support ends.'
}

case "${1:-}" in
  revoke-support) revoke ;;
  grant-support)
    shift
    grant "$@"
    ;;
  *) exit 2 ;;
esac
