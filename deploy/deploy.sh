#!/usr/bin/env bash
# Runs on the server after CI has loaded facilitu-{api,worker,migrate,web}:<sha>
# and copied compose.yml and this script next to .env.
#
# Usage:
#   deploy.sh <sha>        promote <sha> to :current (the old :current becomes :previous) and roll out
#   deploy.sh --rollback   swap :current and :previous and roll out again
set -Eeuo pipefail

cd "$(dirname "$0")"
images=(api worker migrate web)

[[ -f .env ]] || { echo "Missing $(pwd)/.env (template: .env.example in the repository)." >&2; exit 1; }
# Fail before touching image tags when the configuration is incomplete, such as an enabled
# backup service without its backup.env.
docker compose config --quiet

tag() { docker image tag "facilitu-$1:$2" "facilitu-$1:$3"; }
exists() { docker image inspect "facilitu-$1:$2" >/dev/null 2>&1; }

if [[ "${1:-}" == "--rollback" ]]; then
  for image in "${images[@]}"; do
    exists "$image" previous || { echo "No facilitu-$image:previous to roll back to." >&2; exit 1; }
  done
  for image in "${images[@]}"; do
    tag "$image" current swap
    tag "$image" previous current
    tag "$image" swap previous
    docker image rm "facilitu-$image:swap" >/dev/null
  done
else
  sha="${1:?usage: deploy.sh <sha> | --rollback}"
  # Check every image first so a partial upload never leaves mixed versions behind.
  for image in "${images[@]}"; do
    exists "$image" "$sha" || { echo "facilitu-$image:$sha is not loaded." >&2; exit 1; }
  done
  for image in "${images[@]}"; do
    if exists "$image" current; then tag "$image" current previous; fi
    tag "$image" "$sha" current
  done
fi

# Starting the api pulls in postgres, redis and migrate; a failed migration or an unhealthy
# service fails the deploy.
docker compose up -d --remove-orphans --wait --wait-timeout 180 api worker web

# The optional backup service runs only when .env enables its profile (COMPOSE_PROFILES=backup).
# Compose pulls its pinned public image and recreates it when compose.yml or backup.env changed.
services=$(docker compose config --services)
if grep -qx backup <<<"$services"; then
  docker compose up -d --wait --wait-timeout 180 backup
fi

# Keep only the current and previous tags.
for image in "${images[@]}"; do
  docker image ls "facilitu-$image" --format '{{.Tag}}' |
    grep -vE '^(current|previous)$' |
    xargs -r -I{} docker image rm "facilitu-$image:{}" >/dev/null 2>&1 || true
done
docker image prune -f >/dev/null

docker compose ps
