#!/usr/bin/env bash
# Run on a dedicated Ubuntu server, using the installer from a trusted Facilitu release.
set -euo pipefail
umask 077

if [[ $EUID != 0 || $# -lt 3 || $# -gt 4 ]]; then
  echo 'Usage: sudo bash deploy/self-host/install.sh HOSTNAME VERSION ADMIN_IPV4_CIDR [TIMEZONE]' >&2
  exit 2
fi
source /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 ]] || { echo 'Ubuntu 24.04 is required.' >&2; exit 1; }
arch=$(dpkg --print-architecture)
[[ $arch == amd64 || $arch == arm64 ]] || { echo 'Unsupported architecture.' >&2; exit 1; }
if ! command -v python3 >/dev/null; then
  apt-get update -qq
  apt-get install -y python3
fi
other=$(getent passwd 50000 | cut -d: -f1) || true
if [[ -n $other && $other != facilitu-support ]]; then
  echo "The account $other uses the id 50000, which Facilitu reserves for support access and blocks from the network. Use a dedicated server." >&2
  exit 1
fi
host=$1 version=$2 admin_network=$3 zone=${4:-America/Sao_Paulo}
root=/var/lib/facilitu
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
python3 - "$host" "$version" "$zone" <<'PY'
import re, sys, zoneinfo
host, version, zone = sys.argv[1:]
if len(host) > 253 or not re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}', host):
    sys.exit('Use a lowercase public DNS hostname.')
if not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', version):
    sys.exit('Use a published stable version without v.')
try:
    zoneinfo.ZoneInfo(zone)
except (ValueError, OSError, zoneinfo.ZoneInfoNotFoundError):
    sys.exit('Use a time zone name such as America/Sao_Paulo.')
PY
# One canonical value for the check below, the saved configuration and the firewall.
admin_network=$(PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=$source_dir python3 -c \
  'import sys, firewall; print(firewall.network(sys.argv[1]))' "$admin_network")

# After the first install these values are in use, so a different one needs its own command.
if [[ -f $root/state.json ]]; then
  python3 - "$root" "$host" "$admin_network" "$zone" <<'PY'
import json, pathlib, sys
root, host, cidr, zone = sys.argv[1:]
config = json.loads((pathlib.Path(root) / 'config.json').read_text())
if config['adminNetwork'] != cidr:
    sys.exit(f"This server allows SSH from {config['adminNetwork']}. To change it: sudo facilitu-host set-admin-network {cidr}")
if (config['host'], config['timezone']) != (host, zone):
    sys.exit(f"This server is installed as {config['host']} in {config['timezone']}. Run again with those values.")
PY
fi

apt-get update -qq
apt-get install -y ca-certificates curl python3 git openssl caddy iptables iproute2 openssh-server
install -d -m 0755 /etc/apt/keyrings

# The firewall admits new SSH connections only from the administration network. Stop before
# locking out the person who is connected right now, on whatever port SSH uses.
PYTHONDONTWRITEBYTECODE=1 python3 "$source_dir/firewall.py" check "$admin_network"

# Keep official package repositories scoped to their own signing keys.
install_source() {
  local name=$1 key_path=$2 key_url=$3 source=$4
  if [[ ! -s $key_path ]]; then
    curl -fsSL "$key_url" -o "$key_path.tmp"
    chmod 0644 "$key_path.tmp"
    mv -- "$key_path.tmp" "$key_path"
  fi
  printf '%s\n' "$source" >"/etc/apt/sources.list.d/$name.list"
}
install_source docker /etc/apt/keyrings/docker.asc https://download.docker.com/linux/ubuntu/gpg \
  "deb [arch=$arch signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable"
install_source github-cli /etc/apt/keyrings/github-cli.gpg https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  "deb [arch=$arch signed-by=/etc/apt/keyrings/github-cli.gpg] https://cli.github.com/packages stable main"
apt-get update -qq
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin gh
systemctl enable --now docker

install -d -m 0755 "$root" "$root/public"
install -d -m 0700 "$root/releases"
[[ -e $root/backup.env ]] || install -m 0600 /dev/null "$root/backup.env"
bash "$source_dir/install-files.sh"

# Until the first install finishes, the arguments of the last run win, so a corrected rerun works.
if [[ ! -e $root/state.json ]]; then
  python3 - "$root" "$host" "$admin_network" "$zone" <<'PY'
import json, os, pathlib, sys
root, host, cidr, zone = sys.argv[1:]
temporary = pathlib.Path(root, 'config.json.new')
temporary.write_text(json.dumps(dict(host=host, project='facilitu',
    adminNetwork=cidr, timezone=zone, backupEnabled=False)))
os.replace(temporary, pathlib.Path(root, 'config.json'))
PY
fi

add_secret() {
  grep -q "^$1=." "$root/instance.env" || printf '\n%s=%s\n' "$1" "$(openssl rand -hex 32)" >> "$root/instance.env"
}
if [[ ! -e $root/state.json ]]; then
  if [[ ! -e $root/instance.env ]]; then
    private_key=$(openssl rand -hex 32)
    db_password=$(openssl rand -hex 32)
    auth_secret=$(openssl rand -hex 32)
    # Node is used in a disposable image so the host does not need Node installed.
    # The generator's output is captured to a private file and never goes to the terminal.
    vapid_file=$(mktemp "$root/vapid.XXXXXXXX")
    trap 'rm -f -- "$vapid_file"' EXIT
    docker run --rm -i --network none node:24-alpine node --input-type=module \
      < "$source_dir/../../scripts/generate-vapid-keys.mjs" > "$vapid_file"
    if [[ ! -s $root/bootstrap-token ]]; then
      openssl rand -hex 32 > "$root/bootstrap-token"
    fi
    {
      printf 'POSTGRES_USER=facilitu\nPOSTGRES_DB=facilitu\nPOSTGRES_PASSWORD=%s\n' "$db_password"
      printf 'AUTH_SECRET=%s\nINSTANCE_CONFIG_KEY=%s\n' "$auth_secret" "$private_key"
      printf 'APP_ORIGIN=https://%s\nBOOTSTRAP_TOKEN=%s\n' "$host" "$(<"$root/bootstrap-token")"
      grep -E '^VAPID_(PUBLIC|PRIVATE)_KEY=[A-Za-z0-9_-]+$' "$vapid_file"
    } > "$root/instance.env.new"
    mv -- "$root/instance.env.new" "$root/instance.env"
    rm -f -- "$vapid_file"
    trap - EXIT
  fi
  # Generated secrets stay. The address follows the arguments, also in a file saved from another server.
  sed "s|^APP_ORIGIN=.*|APP_ORIGIN=https://$host|" "$root/instance.env" > "$root/instance.env.new"
  mv -- "$root/instance.env.new" "$root/instance.env"
  add_secret REDIS_PASSWORD
  if [[ ! -e $root/releases/$version ]]; then
    PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=$source_dir python3 - "$root" "$version" <<'PY'
import pathlib, subprocess, sys
from release import stage_release
root, version = sys.argv[1:]
try:
    stage_release(pathlib.Path(root, 'releases', version), version)
except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
    sys.exit(f'Release {version} is not published or its origin could not be verified '
             f'({type(error).__name__}). Check the version and the connection, then run this again.')
PY
  fi
  docker volume create facilitu_pg_initial >/dev/null
  docker volume create facilitu_redis_initial >/dev/null
  PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=$source_dir python3 - "$root" "$version" <<'PY'
import datetime, pathlib, sys
from updater import atomic_json
root, version = sys.argv[1:]
atomic_json(pathlib.Path(root, 'state.json'), {
    'active': {'version': version, 'volume': 'facilitu_pg_initial', 'redisVolume': 'facilitu_redis_initial'},
    'installedAt': datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z'),
})
PY
fi
# Seals each household's assistant keys. Servers installed before this setting get it once.
add_secret AI_KEY_SECRET
if [[ ! -L $root/current ]]; then
  active=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["active"]["version"])' "$root/state.json")
  ln -s "$root/releases/$active" "$root/current"
fi

# Preserve the existing reverse proxy configuration and validate the added virtual host.
install -d -m 0755 /etc/caddy
caddy_site=/etc/caddy/facilitu.caddy
if [[ ! -e $caddy_site ]]; then
  cat > "$caddy_site" <<EOF
$host {
  @live {
    method GET HEAD
    path_regexp ^/\\.facilitu/live/[a-f0-9]{48}/events\\.json$
  }
  @maintenance file {
    root $root/public
    try_files maintenance
  }
  @stopped file {
    root $root/public
    try_files stopped
  }
  @api path /api /api/* /socket.io /socket.io/*
  route {
    handle @live {
      header Cache-Control "no-store"
      header Referrer-Policy "no-referrer"
      root * $root/public
      file_server
    }
    respond @stopped "O Facilitu está fora do ar e precisa de atenção. Avise a pessoa que cuida deste servidor." 503
    respond @maintenance "Atualização em andamento. Tente novamente em instantes." 503
    reverse_proxy @api 127.0.0.1:3100 {
      header_up X-Forwarded-For {remote_host}
    }
    reverse_proxy 127.0.0.1:8180
  }
}
EOF
  chmod 0644 "$caddy_site"
fi
if ! grep -Fxq 'import /etc/caddy/facilitu.caddy' /etc/caddy/Caddyfile; then
  printf '\nimport /etc/caddy/facilitu.caddy\n' >> /etc/caddy/Caddyfile
fi
caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 || { echo 'Invalid Caddy configuration.' >&2; exit 1; }
systemctl daemon-reload
systemctl enable facilitu-firewall.service
systemctl restart facilitu-firewall.service
systemctl enable --now facilitu-support-expire.service
systemctl enable --now caddy
systemctl reload caddy
facilitu-host start
systemctl enable --now facilitu-updater.timer
# Last, so that it is not lost among the messages above.
PYTHONDONTWRITEBYTECODE=1 python3 "$source_dir/firewall.py" passwords "$admin_network"
printf 'Open https://%s. The first-account setup code is in %s/bootstrap-token (root only).\n' "$host" "$root"
echo 'Once signed in, run sudo facilitu-host finish-setup to remove the bootstrap code.'
