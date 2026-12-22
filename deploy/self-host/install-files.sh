#!/usr/bin/env bash
# Installs the launcher and the systemd units of one verified release. A person runs this: the
# updater service cannot write these paths.
set -euo pipefail
umask 022
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
launcher=/usr/local/sbin/facilitu-host
version_of() { sed -n 's/^export FACILITU_HOST_FILES=\([0-9]\{1,6\}\)$/\1/p' "$1" 2>/dev/null || true; }

[[ $EUID == 0 ]] || { echo 'Run as root, with sudo.' >&2; exit 1; }
new=$(version_of "$here/facilitu-host")
installed=$(version_of "$launcher")
[[ -n $new ]] || { echo 'These host files have no version.' >&2; exit 1; }
if ((${installed:-0} > new)); then
  echo "Newer host files are already installed (version $installed)."
  exit 0
fi

place() { # mode source target: readers see the old file or the new one, never a part of it
  install -m "$1" "$2" "$3.facilitu-new"
  mv -f -- "$3.facilitu-new" "$3"
}
units=(facilitu-firewall.service facilitu-support-expire.service facilitu-updater.service facilitu-updater.timer)
for unit in "${units[@]}"; do place 0644 "$here/$unit" "/etc/systemd/system/$unit"; done
place 0755 "$here/facilitu-host" "$launcher"
systemctl daemon-reload
for unit in "${units[@]}"; do
  if systemctl is-enabled --quiet "$unit"; then systemctl reenable --quiet "$unit"; fi
done
rm -f -- /var/lib/facilitu/host-files
echo "Host files version $new installed."
