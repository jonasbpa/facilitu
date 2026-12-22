#!/usr/bin/env bash
# Runs the host scripts for real in one disposable privileged container: firewall, SSH, support
# access and installer reruns. Nothing touches the machine that runs it. Needs Docker.
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if [[ ${1:-} != inside ]]; then
  exec docker run --rm --privileged --tmpfs /run --hostname fixture \
    --mount "type=bind,src=$here/../..,dst=/src,readonly" ubuntu:24.04 bash /src/deploy/self-host/test-host.sh inside
fi

export DEBIAN_FRONTEND=noninteractive
{ apt-get update -qq && apt-get install -yqq openssh-server iptables iproute2 cron at procps python3 openssl sudo \
  fuse3 tzdata; } >/tmp/apt.log 2>&1 || { tail -20 /tmp/apt.log; exit 1; }
failures=0
check() { # description command...
  local name=$1
  shift
  if "$@" >/tmp/out 2>&1; then echo "ok    $name"; else
    echo "FAIL  $name"
    sed 's/^/        /' /tmp/out | tail -8
    failures=$((failures + 1))
  fi
}
refuse() { ! "$@"; }
says() { local text=$1; shift; "$@" >/tmp/said 2>&1 || true; grep -qF -- "$text" /tmp/said || { cat /tmp/said; return 1; }; }

# systemd does not run here, so its commands are stand-ins that record what they were asked.
mkdir -p /stub
cat >/stub/systemctl <<'STUB'
#!/bin/bash
echo "systemctl $*" >>/tmp/systemd.log
case "$1" in
  show) echo "Listen=0.0.0.0:$(cat /tmp/socket-port 2>/dev/null || echo 22) (Stream)"; echo UnitFileState=enabled ;;
  is-active) [[ $* == *ssh.service ]] ;;
  is-enabled) exit 1 ;;
  reload | try-reload-or-restart) pkill -HUP -xo sshd; sleep 0.5 ;;
  restart) [[ $2 != facilitu-firewall.service ]] || exec python3 /var/lib/facilitu/current/self-host/firewall.py apply ;;
esac
STUB
cat >/stub/systemd-run <<'STUB'
#!/bin/bash
echo "systemd-run $*" >>/tmp/systemd.log
STUB
for name in docker caddy apt-get; do printf '#!/bin/bash\nexit 0\n' >"/stub/$name"; done
printf '#!/bin/bash\necho fixture >"${@: -1}"\n' >/stub/curl
chmod +x /stub/*
export PATH=/stub:$PATH

# The administrator, support and a stranger connect from another network namespace.
sysctl -qw net.ipv6.conf.all.disable_ipv6=0
ip netns add outside
ip link add lan type veth peer name far netns outside
ip addr add 10.9.0.1/16 dev lan
ip -6 addr add fd09::1/64 dev lan nodad
ip link set lan up
for address in 10.9.1.5/16 10.9.2.5/16 10.9.3.5/16; do ip -n outside addr add "$address" dev far; done
ip -n outside -6 addr add fd09::5/64 dev far nodad
ip -n outside link set far up
admin=10.9.1.5 helper=10.9.2.5 stranger=10.9.3.5
reach() { # source port [destination]
  ip netns exec outside python3 -c 'import socket, sys
source, port, target = sys.argv[1:]
socket.create_connection((target, int(port)), 2, (source, 0)).close()' "$1" "$2" "${3:-10.9.0.1}"
}

mkdir -p /run/sshd /root/.ssh
for key in key other; do ssh-keygen -q -t ed25519 -N '' -f "/root/$key"; done
cp /root/key.pub /root/.ssh/authorized_keys
server() { # ports...
  pkill -xo sshd || true
  printf 'Port %s\n' "$@" >/etc/ssh/sshd_config.d/10-port.conf
  echo "$1" >/tmp/socket-port
  sleep 0.3
  /usr/sbin/sshd
}
login() { # source port user command [key]
  ip netns exec outside ssh -b "$1" -p "$2" -i "${5:-/root/key}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
    -o LogLevel=ERROR -o BatchMode=yes -o ConnectTimeout=3 "$3@10.9.0.1" "$4"
}
root=/var/lib/facilitu
release() { mkdir -p "$root/releases/$1/self-host" && cp /src/deploy/self-host/* "$root/releases/$1/self-host/"; }
activate() { ln -sfn "$root/releases/$1" "$root/current"; }
mkdir -p "$root/public"
release 1.0.0
activate 1.0.0
echo '{"adminNetwork": "10.9.1.0/24", "timezone": "America/Sao_Paulo"}' >"$root/config.json"
bash "$root/current/self-host/install-files.sh" >/dev/null
for port in 3000 8443; do python3 -m http.server --bind :: "$port" >/dev/null 2>&1 & done
sleep 1

echo '--- SSH on another port, both address families'
server 2222
check 'the firewall applies' facilitu-host firewall
check 'the administrator reaches SSH on its real port' reach $admin 2222
check 'a stranger does not' refuse reach $stranger 2222
check 'port 22 is closed' refuse reach $admin 22
check 'other ports are closed over IPv4' refuse reach $admin 3000
check 'other ports are closed over IPv6' refuse reach fd09::5 3000 fd09::1
check 'SSH is closed over IPv6' refuse reach fd09::5 2222 fd09::1
check 'an installer run from this session is allowed' login $admin 2222 root \
  'PATH=/stub:$PATH python3 /src/deploy/self-host/firewall.py check 10.9.1.0/24'
check 'sudo does not hide a session outside the new network' login $admin 2222 root \
  '! sudo env -u SSH_CONNECTION PATH=/stub:$PATH python3 /src/deploy/self-host/firewall.py check 10.9.3.0/24'
rm /tmp/socket-port
printf 'Port 2200\n' >/etc/ssh/sshd_config.d/10-port.conf
check 'a session on a port the configuration lost is refused' login $admin 2222 root \
  '! PATH=/stub:$PATH facilitu-host firewall'
check 'and the rules in use stay' reach $admin 2222
server 2222

echo '--- Changed administrator address'
check 'a session outside the new address is refused' login $admin 2222 root \
  '! PATH=/stub:$PATH facilitu-host set-admin-network 10.9.3.5/32'
check 'every address at once is refused' refuse facilitu-host set-admin-network 0.0.0.0/0
check 'the console, without an SSH session, can change it' facilitu-host set-admin-network 10.9.3.5/32
check 'the new address connects' login $stranger 2222 root true
check 'the old one does not' refuse reach $admin 2222
facilitu-host set-admin-network 10.9.1.0/24 >/dev/null

echo '--- Atomic changes and rollback'
login $admin 2222 root 'sleep 12; echo survived' >/tmp/session &
session=$!
sleep 1
iptables-save -t filter | grep -v '^#' | sed 's/\[.*//' >/tmp/before4
ip6tables-save -t filter | grep -v '^#' | sed 's/\[.*//' >/tmp/before6
cat >/stub/ip6tables-restore <<'STUB'
#!/bin/bash
[[ " $* " == *" --test "* ]] && exit 0
exit 1
STUB
chmod +x /stub/ip6tables-restore
sed -i 's/10.9.1.0/10.9.0.0/; s#/24#/16#' "$root/config.json"
check 'a failure in one family is reported' refuse facilitu-host firewall
rm /stub/ip6tables-restore
sed -i 's/10.9.0.0/10.9.1.0/; s#/16#/24#' "$root/config.json"
check 'and leaves IPv4 as it was' diff /tmp/before4 <(iptables-save -t filter | grep -v '^#' | sed 's/\[.*//')
check 'and IPv6 as it was' diff /tmp/before6 <(ip6tables-save -t filter | grep -v '^#' | sed 's/\[.*//')
release 1.1.0
sed -i 's/f"-A {INPUT} -p icmp -j RETURN",/f"-A {INPUT} -p tcp --dport 8443 -j ACCEPT",/' "$root/releases/1.1.0/self-host/firewall.py"
activate 1.1.0
systemctl restart facilitu-firewall.service
check 'a newer release brings its own rules' reach $admin 8443
activate 1.0.0
systemctl restart facilitu-firewall.service
check 'a rollback removes them' refuse reach $admin 8443
check 'and keeps the rules of the previous release' diff /tmp/before4 <(iptables-save -t filter | grep -v '^#' | sed 's/\[.*//')
check 'and SSH open to the administrator' login $admin 2222 root true
iptables -I INPUT 1 -p tcp --dport 3000 -j ACCEPT
facilitu-host firewall
check 'our rules come first again after another tool adds one' refuse reach $stranger 3000
check 'an open session survived all of it' wait $session
iptables -D INPUT -p tcp --dport 3000 -j ACCEPT

echo '--- SSH on a web port'
server 2222 443
check 'the installer refuses it' says 'SSH uses port 443' python3 /src/deploy/self-host/firewall.py check 10.9.1.0/24
check 'the firewall limits it' says 'SSH uses port 443' facilitu-host firewall
check 'a stranger does not reach SSH there' refuse reach $stranger 443
check 'nor over IPv6' refuse reach fd09::5 443 fd09::1
check 'the administrator does' login $admin 443 root true
server 2222
facilitu-host firewall
python3 -m http.server --bind :: 443 >/dev/null 2>&1 &
web=$!
sleep 1
check 'the website is open again on that port' reach $stranger 443
server 2222 443
check 'a port SSH names but the website holds is reported' says 'where the website answers' facilitu-host firewall
check 'and stays open to everyone' reach $stranger 443
check 'over IPv6 too' reach fd09::5 443 fd09::1
check 'while SSH stays limited on its own port' refuse reach $stranger 2222
kill $web
wait $web 2>/dev/null || true
check 'with nobody on the port, the firewall does not report success' refuse facilitu-host firewall
check 'closes it to strangers' says REJECT iptables -S FACILITU_INPUT
check 'which the public rule no longer names' refuse grep -q '443 -j ACCEPT' <(iptables -S FACILITU_INPUT | grep -v -- ' -s ')
check 'and leaves the check to the next minute' refuse ls /run/facilitu-firewall.lock
python3 -m http.server --bind :: 443 >/dev/null 2>&1 &
web=$!
sleep 1
check 'which opens it once the website answers' facilitu-host firewall
check 'to everyone' reach $stranger 443
server 2222
facilitu-host firewall

echo '--- Full disk'
# The saved files live on a file system without a free block.
live() { iptables -S FACILITU_INPUT | grep -q -- "-s $1 "; }
mkdir /small
mount -t tmpfs -o size=64k tmpfs /small
cp -a "$root/config.json" "$root/ssh-ports.json" /small/
small() { python3 "$root/current/self-host/firewall.py" "$@" --root /small; }
head -c 1M /dev/zero >/small/full 2>/dev/null || true
check 'changing the address fails' refuse small set-admin 10.9.3.5/32
check 'and the rules match the saved address' live 10.9.1.0/24
check 'which is still the old one' grep -q '"10.9.1.0/24"' /small/config.json
check 'loading the rules does not need free space' small apply
rm /small/full
check 'with space the address changes' small set-admin 10.9.3.5/32
check 'in the rules' live 10.9.3.5/32
check 'and in the saved value' grep -q '"10.9.3.5/32"' /small/config.json
facilitu-host firewall
umount /small

echo '--- Failures at boot'
boot() { # as after a restart: no rules, no marker
  rm -f /run/facilitu-firewall.lock
  local tool chain
  for tool in iptables ip6tables; do
    for chain in INPUT OUTPUT FACILITU_INPUT FACILITU_OUTPUT FACILITU_SUPPORT; do $tool -F $chain; done
    for chain in FACILITU_INPUT FACILITU_OUTPUT FACILITU_SUPPORT; do $tool -X $chain; done
  done 2>/dev/null || true
}
boot
cp "$root/config.json" /tmp/config.json
echo '{"adminNet' >"$root/config.json"
check 'a damaged configuration still fails' refuse facilitu-host firewall
check 'but the administrator gets in, from the last address in use' reach $admin 2222
check 'and a stranger does not' refuse reach $stranger 2222
check 'the console can change the address' facilitu-host set-admin-network 10.9.3.5/32
check 'which repairs the file' grep -q '"timezone": "America/Sao_Paulo"' "$root/config.json"
check 'and moves SSH' reach $stranger 2222
facilitu-host set-admin-network 10.9.1.0/24 >/dev/null
boot
rm "$root/config.last.json"
echo '{"adminNet' >"$root/config.json"
check 'without a copy it is reported' says 'SSH accepts connections from no address' facilitu-host firewall
boot
check 'as a failure' refuse facilitu-host firewall
check 'SSH is closed to a stranger' refuse reach $stranger 2222
check 'and to the administrator, who has the console' refuse reach $admin 2222
check 'other ports are closed' refuse reach $stranger 3000
check 'the website stays open' reach $stranger 443
check 'the next run is not told that the rules are in place' refuse ls /run/facilitu-firewall.lock
cp /tmp/config.json "$root/config.json"
check 'the console opens SSH again after the repair' facilitu-host firewall
check 'to the administrator' login $admin 2222 root true
boot
printf '#!/bin/bash\nexit 1\n' >/stub/ip6tables-restore
chmod +x /stub/ip6tables-restore
check 'one family that cannot load is reported' says 'No rules at all: ip6tables' facilitu-host firewall
check 'and the other one still protects SSH' refuse reach $stranger 2222
check 'which the administrator reaches' reach $admin 2222
rm /stub/ip6tables-restore
facilitu-host firewall
kill $web

echo '--- Hostile support user'
user=facilitu-support
/usr/sbin/cron
atd 2>/dev/null || true
redis_like() { python3 -c 'import socket, sys; socket.create_connection((sys.argv[1], 3000), 2)' "$1"; }
support() { login $helper 2222 $user "$1"; }
useradd --uid 50000 --create-home resident
setpriv --reuid 50000 --clear-groups sleep 600 &
resident=$!
check 'revoking leaves another account with the reserved id alone' facilitu-host revoke-support
check 'with its processes and files' bash -c "kill -0 $resident && [[ -e /home/resident/.bashrc ]]"
check 'and support cannot open beside it' refuse facilitu-host grant-support /root/key.pub $helper/32
check 'nor can the installer start' says 'account resident uses the id 50000' \
  bash /src/deploy/self-host/install.sh app.example.com 1.0.0 10.9.1.0/24
kill $resident 2>/dev/null || true
userdel --remove resident 2>/dev/null
check 'a wide source is refused' refuse facilitu-host grant-support /root/key.pub 10.0.0.0/8
check 'support opens for one address' facilitu-host grant-support /root/key.pub $helper/32
check 'support signs in' support true
check 'only from that address' refuse login $stranger 2222 $user true
check 'root itself can reach the service the next checks use' redis_like 10.9.0.1
check 'support cannot connect to a container address' support \
  "! python3 -c 'import socket; socket.create_connection((\"10.9.0.1\", 3000), 2)'"
check 'nor to a loopback port' support "! python3 -c 'import socket; socket.create_connection((\"127.0.0.1\", 3000), 2)'"
check 'nor over IPv6' support "! python3 -c 'import socket; socket.create_connection((\"::1\", 3000), 2)'"
send() { echo "import socket; socket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b'x', ('10.9.3.5', 53))"; }
check 'root can send to the network' python3 -c "$(send)"
check 'support cannot' support "! python3 -c \"$(send)\""
check 'nor forward a port through SSH' refuse ip netns exec outside ssh -b $helper -p 2222 -i /root/key \
  -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes -W 127.0.0.1:3000 $user@10.9.0.1 </dev/null
check 'nor read the secrets' support "! cat $root/config.json"
check 'nor use cron or at' support '! (echo "* * * * * true" | crontab -) && ! (echo true | at now)'
check 'nor get subordinate ids' refuse grep -q $user /etc/subuid /etc/subgid
support 'mv .ssh old 2>/dev/null; mkdir -p .ssh/authorized_keys; cp /dev/null .ssh/authorized_keys2
  touch /tmp/left /var/tmp/left /dev/shm/left; mkdir -p "/tmp/a dir
with a line"; chmod 000 .ssh
  for i in 1 2 3; do (trap "" TERM HUP INT; setsid bash -c "while :; do sleep 1 & sleep 0.05; done") >/dev/null 2>&1 </dev/null & done' || true
# As good as they could make it: readable by sshd, with a key that only this file allows.
chmod 700 /home/$user/.ssh
for file in .ssh/authorized_keys2 .ssh/keys; do install -o $user -g $user -m 600 /root/other.pub "/home/$user/$file"; done
printf '* * * * * touch /tmp/cron-ran\n' >/var/spool/cron/crontabs/$user
chown $user:crontab /var/spool/cron/crontabs/$user
mkdir -p /var/lib/systemd/linger && touch /var/lib/systemd/linger/$user
check 'the granted key still works' support true
check 'their second key file does not count' refuse login $helper 2222 $user true /root/other
runuser -u $user -- sleep 300 &
check 'they still have processes' pgrep -U 50000
check 'revoking succeeds' facilitu-host revoke-support
check 'no account' refuse getent passwd $user
check 'no process' refuse pgrep -U 50000
check 'no home' refuse ls -d /home/$user
check 'no file anywhere' bash -c '[[ -z $(find / -xdev -uid 50000 2>/dev/null; find /run /dev/shm -uid 50000) ]]'
check 'no scheduled job' refuse ls /var/spool/cron/crontabs/$user
check 'no key' refuse ls /etc/ssh/facilitu-support-keys
check 'no way in' refuse reach $helper 2222
check 'the administrator still gets in' login $admin 2222 root true
check 'a new grant starts clean' facilitu-host grant-support /root/key.pub $helper/32
check 'with an empty home' support '[[ $(ls -A | grep -cv "^\.\(bash\|profile\|cache\)") == 0 ]]'
check 'support survives a firewall refresh' bash -c 'facilitu-host firewall && iptables -S FACILITU_SUPPORT | grep -q 10.9.2.5'
rm /run/facilitu-firewall.lock
check 'and never a boot' bash -c 'facilitu-host firewall && ! iptables -S FACILITU_SUPPORT | grep -q 10.9.2.5'
printf '#!/bin/bash\nexit 1\n' >/stub/userdel
chmod +x /stub/userdel
check 'a step that fails is reported' says 'not fully removed: account' facilitu-host revoke-support
check 'while every other step still ran' bash -c "! pgrep -U 50000 && [[ ! -e /home/$user && ! -e /etc/ssh/facilitu-support-keys ]]"
rm /stub/userdel
check 'and a second run finishes' facilitu-host revoke-support

echo '--- Installer reruns'
rm -rf "$root"
install=(bash /src/deploy/self-host/install.sh)
cat >/stub/docker <<'STUB'
#!/bin/bash
[[ $1 != run ]] || printf 'VAPID_PUBLIC_KEY=public\nVAPID_PRIVATE_KEY=private\n'
STUB
check 'an unpublished release stops the first run' says 'is not published' \
  "${install[@]}" typo.example.com 0.0.1 10.9.3.5/32
secrets() { grep -E '^(POSTGRES_PASSWORD|AUTH_SECRET|INSTANCE_CONFIG_KEY)=' "$root/instance.env"; }
secrets >/tmp/secrets
mkdir -p "$root/releases/1.0.0"
release 1.0.0
"${install[@]}" right.example.com 1.0.0 10.9.1.0/24 >/tmp/install 2>&1 || true
check 'the corrected run saves the corrected values' python3 -c 'import json; c = json.load(open("/var/lib/facilitu/config.json"))
assert (c["host"], c["adminNetwork"]) == ("right.example.com", "10.9.1.0/24"), c'
check 'also as the address of the app' grep -Fxq 'APP_ORIGIN=https://right.example.com' "$root/instance.env"
check 'and in the web server' grep -q '^right.example.com {' /etc/caddy/facilitu.caddy
check 'and in the firewall' reach $admin 2222
check 'and keeps the generated secrets' diff /tmp/secrets <(secrets)
check 'the assistant and Redis secrets exist once' bash -c \
  "[[ \$(grep -cE '^(AI_KEY_SECRET|REDIS_PASSWORD)=[a-f0-9]{64}\$' $root/instance.env) == 2 ]]"
cp "$root/instance.env" /tmp/env
check 'a later run with another address names the command' says 'set-admin-network 10.9.3.5/32' \
  "${install[@]}" right.example.com 1.0.0 10.9.3.5/32
sed -i '/^AI_KEY_SECRET/d' "$root/instance.env"
"${install[@]}" right.example.com 1.0.0 10.9.1.0/24 >/tmp/install 2>&1 || true
check 'an older server gets the assistant secret' grep -q '^AI_KEY_SECRET=' "$root/instance.env"

echo '--- SSH passwords'
# Stands in for the application, so that the installer reaches its end.
echo 'pass' >"$root/releases/1.0.0/self-host/updater.py"
finish() { "${install[@]}" right.example.com 1.0.0 10.9.1.0/24; }
sign_in() { printf 'PasswordAuthentication %s\nKbdInteractiveAuthentication %s\n' "$1" "$2" >/etc/ssh/sshd_config.d/20-sign-in.conf; }
warning='SSH on this server accepts passwords'
sign_in yes no
sha256sum /etc/ssh/sshd_config /etc/ssh/sshd_config.d/* >/tmp/ssh-files
check 'the installer warns about passwords' says "$warning" finish
check 'and still finishes' finish
check 'without changing the SSH settings' diff /tmp/ssh-files <(sha256sum /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*)
sign_in no yes
check 'keyboard-interactive counts too' says "$warning" finish
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nMatch User operator\nPasswordAuthentication yes\n' \
  >/etc/ssh/sshd_config.d/20-sign-in.conf
check 'and so does a rule for the person who installs' says "$warning" env SUDO_USER=operator "${install[@]}" \
  right.example.com 1.0.0 10.9.1.0/24
sign_in yes yes
finish >/tmp/warned 2>&1
sed -n 's/^  sudo //p' /tmp/warned >/tmp/advice
check 'its advice runs' bash -ec '[[ -s /tmp/advice ]]; . /tmp/advice'
check 'and ends the warning' bash -c "! grep -q '$warning' <<<\"\$(${install[*]} right.example.com 1.0.0 10.9.1.0/24 2>&1)\""
check 'the key still signs in' login $admin 2222 root true
rm /etc/ssh/sshd_config.d/00-keys-only.conf /etc/ssh/sshd_config.d/20-sign-in.conf

echo '--- Host files'
sed -i 's/HOST_FILES=1$/HOST_FILES=2/' "$root/releases/1.0.0/self-host/facilitu-host"
ln -s "$root/releases/1.0.0/self-host" "$root/host-files"
check 'the command installs the files of a waiting release' says 'version 2 installed' facilitu-host install-files
check 'once' refuse ls "$root/host-files"
check 'and an older installer does not go back' says 'Newer host files' bash /src/deploy/self-host/install-files.sh

echo
if ((failures)); then echo "$failures checks failed"; exit 1; fi
echo 'All host checks passed'
