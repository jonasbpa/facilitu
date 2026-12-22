#!/usr/bin/env bash
set -euo pipefail
root=/var/lib/facilitu
[[ $EUID == 0 ]] || { echo 'Run as root.' >&2; exit 1; }
version=$(python3 - "$root/state.json" <<'PY'
import json, re, sys
with open(sys.argv[1]) as stream:
    version = json.load(stream)['active']['version']
if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version):
    sys.exit('Invalid installed release.')
print(version)
PY
)
bundle=$root/releases/$version/self-host
action=${1:-tick}
case "$action" in
  tick|recover|backup|start|finish-setup|discard-failed) exec python3 "$bundle/updater.py" "$action" ;;
  restore)
    [[ $# == 2 && -f $2 ]] || { echo 'Usage: facilitu-host restore DUMP_FILE' >&2; exit 2; }
    exec python3 "$bundle/updater.py" restore "$2"
    ;;
  grant-support|revoke-support) exec bash "$bundle/support.sh" "$@" ;;
  *) echo 'Usage: facilitu-host {tick|backup|recover|start|finish-setup|discard-failed|restore|grant-support|revoke-support}' >&2; exit 2 ;;
esac
