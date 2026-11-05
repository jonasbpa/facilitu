#!/usr/bin/env bash
# Deploys the current main branch on the VM: pull, build natively, migrate, restart, prune.
# Usage, from anywhere in the clone: deploy/deploy.sh [--no-pull]
set -Eeuo pipefail

cd "$(dirname "$0")/.."
compose() { docker compose -f deploy/compose.prod.yml "$@"; }

for required in deploy/env/api.env deploy/env/worker.env deploy/env/postgres.env \
  deploy/certs/origin.pem deploy/certs/origin.key; do
  if [[ ! -f "$required" ]]; then
    echo "Missing $required (see deploy/README.md)." >&2
    exit 1
  fi
done

if [[ "${1:-}" != "--no-pull" ]]; then
  echo "==> Pulling"
  git pull --ff-only
fi

echo "==> Building images"
compose build --pull
compose --profile tools build migrate

echo "==> Updating PostgreSQL and Redis images"
compose pull postgres redis

echo "==> Starting PostgreSQL and Redis"
compose up -d --wait postgres redis

echo "==> Applying database migrations"
# --profile is required: without it Compose ignores env_file for profiled services in `run`.
compose --profile tools run --rm migrate

echo "==> Starting the stack"
compose up -d --wait --remove-orphans

echo "==> Pruning dangling Facilitoo images"
docker image prune -f --filter label=com.docker.compose.project=facilitoo

compose ps
