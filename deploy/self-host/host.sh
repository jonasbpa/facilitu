#!/usr/bin/env bash
# Every facilitu-host command. It runs from the active release, so updates keep it current.
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=/var/lib/facilitu
export PYTHONDONTWRITEBYTECODE=1

usage() {
  cat >&2 <<'TEXT'
Usage: facilitu-host COMMAND
  start                        start Facilitu
  finish-setup                 remove the first-account setup code
  backup                       make and verify a backup now, and turn on daily backups
  recover                      start the previous version again after a failed update
  restore DUMP_FILE            load a decrypted facilitu.dump
  copies                       list the data copies kept on this server
  use-copy ID                  go back to a kept copy; the data in use becomes a kept copy
  discard-copy ID [--confirm]  say what a copy holds, then delete it for good
  firewall                     apply the firewall again, for example after changing the SSH port
  set-admin-network CIDR       change the address allowed to connect by SSH
  install-files                install newer host files after the panel asks for it
  grant-support KEY_FILE CIDR  open limited support access for one hour
  revoke-support               end support access now
TEXT
  exit 2
}

[[ $EUID == 0 ]] || { echo 'Run as root, with sudo.' >&2; exit 1; }
case "${1:-}" in
  tick | start | finish-setup | backup | recover | copies)
    exec python3 "$here/updater.py" "$1"
    ;;
  restore)
    [[ $# == 2 && -f $2 ]] || usage
    exec python3 "$here/updater.py" restore "$2"
    ;;
  use-copy | discard-copy)
    [[ $# == 2 || ($1 == discard-copy && $# == 3 && $3 == --confirm) ]] || usage
    exec python3 "$here/updater.py" "$@"
    ;;
  firewall) exec python3 "$here/firewall.py" apply ;;
  set-admin-network)
    [[ $# == 2 ]] || usage
    exec python3 "$here/firewall.py" set-admin "$2"
    ;;
  install-files)
    # An update that waits for newer host files leaves its verified release here.
    [[ ! -d $root/host-files ]] || here=$(cd -- "$root/host-files" && pwd -P)
    exec bash "$here/install-files.sh"
    ;;
  grant-support | revoke-support) exec bash "$here/support.sh" "$@" ;;
  *) usage ;;
esac
