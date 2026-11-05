#!/usr/bin/env bash
# Runs on the server, in /srv/facilitoo, after CI has loaded facilitoo-{api,worker,migrate,web}:<sha>
# and copied compose.yml and this script next to .env.
#
# Usage:
#   deploy.sh <sha>        promote <sha> to :current (the old :current becomes :previous) and roll out
#   deploy.sh --rollback   swap :current and :previous and roll out again
set -Eeuo pipefail

cd "$(dirname "$0")"
images=(api worker migrate web)

[[ -f .env ]] || { echo "Missing $(pwd)/.env (template: deploy/env.production.example)." >&2; exit 1; }

tag() { docker image tag "facilitoo-$1:$2" "facilitoo-$1:$3"; }
exists() { docker image inspect "facilitoo-$1:$2" >/dev/null 2>&1; }

if [[ "${1:-}" == "--rollback" ]]; then
  for image in "${images[@]}"; do
    exists "$image" previous || { echo "No facilitoo-$image:previous to roll back to." >&2; exit 1; }
  done
  for image in "${images[@]}"; do
    tag "$image" current swap
    tag "$image" previous current
    tag "$image" swap previous
    docker image rm "facilitoo-$image:swap" >/dev/null
  done
else
  sha="${1:?usage: deploy.sh <sha> | --rollback}"
  # Check every image first so a partial upload never leaves mixed versions behind.
  for image in "${images[@]}"; do
    exists "$image" "$sha" || { echo "facilitoo-$image:$sha is not loaded." >&2; exit 1; }
  done
  for image in "${images[@]}"; do
    if exists "$image" current; then tag "$image" current previous; fi
    tag "$image" "$sha" current
  done
fi

# Starting the api pulls in postgres, redis and migrate; a failed migration or an unhealthy
# service fails the deploy.
docker compose up -d --remove-orphans --wait --wait-timeout 180 api worker web

# Keep only the current and previous tags.
for image in "${images[@]}"; do
  docker image ls "facilitoo-$image" --format '{{.Tag}}' |
    grep -vE '^(current|previous)$' |
    xargs -r -I{} docker image rm "facilitoo-$image:{}" >/dev/null 2>&1 || true
done
docker image prune -f >/dev/null

docker compose ps
