#!/usr/bin/env bash
# End-to-end test of the backup image against throwaway containers: PostgreSQL 18 with RLS and
# binary rows, MinIO as the S3 target, Redis for the optional snapshot and a tiny HTTP sink that
# records alert requests. It encrypts to two post-quantum age recipients (and a classic one), backs up,
# restores into a new database and into a fresh server, compares row counts and checksums, and
# checks the refusals, failure alerts and pruning.
#
# Needs only Docker. From the repository root:
#   deploy/backup/test/integration.sh
#   wsl -d Ubuntu -e deploy/backup/test/integration.sh     (Docker inside WSL)
set -Eeuo pipefail

cd "$(dirname "$0")/.."
ID="fbt-$$-${RANDOM}"
NET="$ID-net"
IMAGE=${BACKUP_TEST_IMAGE:-facilitu-backup:test}
PG_IMAGE=${PG_IMAGE:-postgres:18-alpine}
MINIO_IMAGE=${MINIO_IMAGE:-pgsty/minio:RELEASE.2026-08-04T00-00-00Z}
REDIS_IMAGE=${REDIS_IMAGE:-redis:7-alpine}
SINK_IMAGE=${SINK_IMAGE:-alpine:3.25}
PG_PASSWORD=pg-secret-6f1d2c
S3_SECRET=s3-secret-9b7e4a
BUCKET=facilitu-backups
TMP=$(mktemp -d)
PASSED=0

cleanup() {
  docker rm -f "$ID-pg" "$ID-pg2" "$ID-minio" "$ID-redis" "$ID-sink" >/dev/null 2>&1 || true
  docker volume rm "$ID-local" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT

step() { printf '\n== %s\n' "$*"; }
ok() {
  PASSED=$((PASSED + 1))
  printf 'ok - %s\n' "$*"
}
fail() {
  printf 'FAIL - %s\n' "$*" >&2
  exit 1
}

step "build image"
docker build -q -t "$IMAGE" . >/dev/null

step "start services"
docker network create "$NET" >/dev/null
for name in pg pg2; do
  alias=postgres
  [ "$name" = pg2 ] && alias=postgres2
  docker run -d --name "$ID-$name" --network "$NET" --network-alias "$alias" \
    -e POSTGRES_USER=facilitu -e POSTGRES_PASSWORD="$PG_PASSWORD" -e POSTGRES_DB=facilitu \
    "$PG_IMAGE" >/dev/null
done
docker run -d --name "$ID-minio" --network "$NET" --network-alias minio \
  -e MINIO_ROOT_USER=backup-test -e MINIO_ROOT_PASSWORD="$S3_SECRET" "$MINIO_IMAGE" server /data >/dev/null
docker run -d --name "$ID-redis" --network "$NET" --network-alias redis "$REDIS_IMAGE" \
  redis-server --appendonly yes >/dev/null
# Answers every request with 200 and appends it to a log.
docker run -d --name "$ID-sink" --network "$NET" --network-alias sink "$SINK_IMAGE" sh -c \
  'while true; do printf "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n" |
     nc -l -p 8080 >>/tmp/requests.log; echo >>/tmp/requests.log; done' >/dev/null

wait_pg() {
  for _ in $(seq 60); do
    docker exec "$1" pg_isready -q -h 127.0.0.1 -U facilitu -d facilitu && return 0
    sleep 1
  done
  fail "$1 did not start"
}
wait_pg "$ID-pg"
wait_pg "$ID-pg2"
for _ in $(seq 30); do
  docker exec "$ID-redis" redis-cli ping >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$ID-redis" redis-cli set bull:backup-test:marker 42 >/dev/null

psql_in() { docker exec -i "$1" psql -X -q -v ON_ERROR_STOP=1 -U facilitu -d "$2" "${@:3}"; }

step "seed a schema like Facilitu's (app role, forced RLS, binary images)"
psql_in "$ID-pg" facilitu <<'SQL'
CREATE ROLE facilitu_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT facilitu_app TO CURRENT_USER;
CREATE TABLE "_prisma_migrations" (id text PRIMARY KEY, migration_name text NOT NULL,
  finished_at timestamptz, rolled_back_at timestamptz);
INSERT INTO "_prisma_migrations" VALUES ('1', '20261208000000_backup_test', now(), NULL);
CREATE TABLE "Workspace" (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL);
CREATE TABLE "Transaction" (id bigserial PRIMARY KEY,
  "workspaceId" uuid NOT NULL REFERENCES "Workspace"(id), "amountCents" integer NOT NULL,
  description text NOT NULL);
CREATE TABLE "Image" (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bytes bytea NOT NULL);
ALTER TABLE "Transaction" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Transaction" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON "Transaction"
  USING ("workspaceId"::text = current_setting('app.workspace_id', true));
GRANT USAGE ON SCHEMA public TO facilitu_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO facilitu_app;
INSERT INTO "Workspace" (name) SELECT 'household ' || g FROM generate_series(1, 3) g;
INSERT INTO "Transaction" ("workspaceId", "amountCents", description)
  SELECT w.id, (random() * 100000)::int - 50000, 'entry ' || g
  FROM "Workspace" w, generate_series(1, 2000) g;
INSERT INTO "Image" (bytes)
  SELECT decode(repeat(md5(g::text || random()::text), 4000), 'hex') FROM generate_series(1, 25) g;
SQL

# fingerprint CONTAINER DB: row counts plus content checksums of every seeded table.
fingerprint() {
  psql_in "$1" "$2" -A -t <<'SQL'
SELECT 'workspaces ' || count(*) || ' ' || md5(string_agg(id::text || name, ',' ORDER BY id))
  FROM "Workspace";
SELECT 'transactions ' || count(*) || ' ' || sum("amountCents") || ' '
  || md5(string_agg(id || description, ',' ORDER BY id)) FROM "Transaction";
SELECT 'images ' || count(*) || ' ' || md5(string_agg(md5(bytes), ',' ORDER BY id)) FROM "Image";
SELECT 'policies ' || count(*) FROM pg_policies WHERE tablename = 'Transaction';
SQL
}
SOURCE=$(fingerprint "$ID-pg" facilitu)
echo "$SOURCE"

step "keys and bucket"
# The default key is post-quantum (age1pq1...). age refuses to mix it with classic X25519 keys,
# so the classic key gets its own backup in the local target step.
docker run --rm "$IMAGE" age-keygen >"$TMP/identity" 2>/dev/null
docker run --rm "$IMAGE" age-keygen >"$TMP/second-identity" 2>/dev/null
docker run --rm "$IMAGE" age-keygen -pq=false >"$TMP/classic-identity" 2>/dev/null
docker run --rm "$IMAGE" age-keygen >"$TMP/other-identity" 2>/dev/null
PQ_RECIPIENT=$(docker run --rm -i "$IMAGE" age-keygen -y <"$TMP/identity")
PQ_RECIPIENT_2=$(docker run --rm -i "$IMAGE" age-keygen -y <"$TMP/second-identity")
CLASSIC_RECIPIENT=$(docker run --rm -i "$IMAGE" age-keygen -y <"$TMP/classic-identity")
case "$PQ_RECIPIENT" in age1pq1*) ;; *) fail "age-keygen did not make a post-quantum key" ;; esac
case "$CLASSIC_RECIPIENT" in age1pq1* | '') fail "no classic key" ;; esac
RECIPIENT="$PQ_RECIPIENT, $PQ_RECIPIENT_2"
printf '%s\n' "$S3_SECRET" >"$TMP/s3-secret"
chmod 0755 "$TMP"
chmod 0644 "$TMP"/*

S3_ENV=(-e BACKUP_TARGET=s3 -e BACKUP_S3_PROVIDER=Minio -e BACKUP_S3_ENDPOINT=http://minio:9000
  -e BACKUP_S3_BUCKET="$BUCKET" -e BACKUP_PREFIX=instance-a -e BACKUP_S3_ACCESS_KEY_ID=backup-test
  -e BACKUP_S3_SECRET_ACCESS_KEY_FILE=/run/secrets/s3 -v "$TMP/s3-secret:/run/secrets/s3:ro")
backup_run() {
  docker run --rm --network "$NET" --read-only \
    --tmpfs /work:size=256m,mode=0700,uid=10001,gid=10001 \
    -e PGHOST=postgres -e PGUSER=facilitu -e PGPASSWORD="$PG_PASSWORD" -e PGDATABASE=facilitu \
    -e AGE_RECIPIENTS="$RECIPIENT" -e BACKUP_RETRY_DELAY=1 \
    -e HC_PING_URL=http://sink:8080/hc/check-1 -e ALERT_WEBHOOK_URL=http://sink:8080/hook \
    "$@"
}
for _ in $(seq 30); do
  docker run --rm --network "$NET" --read-only --tmpfs /work:uid=10001,gid=10001 \
    -e RCLONE_CONFIG_M_TYPE=s3 -e RCLONE_CONFIG_M_PROVIDER=Minio \
    -e RCLONE_CONFIG_M_ENDPOINT=http://minio:9000 -e RCLONE_CONFIG_M_ACCESS_KEY_ID=backup-test \
    -e RCLONE_CONFIG_M_SECRET_ACCESS_KEY="$S3_SECRET" "$IMAGE" rclone mkdir "m:$BUCKET" \
    2>/dev/null && break
  sleep 1
done

step "backup to S3 with every tier due today and a Redis snapshot"
DOW=$(date -u +%u)
DOM=$(date -u +%d | sed 's/^0//')
[ "$DOM" -le 28 ] || DOM=0
backup_run "${S3_ENV[@]}" -e BACKUP_WEEKLY_DAY="$DOW" -e BACKUP_MONTHLY_DAY="$DOM" \
  -e BACKUP_REDIS_RDB=true -e BACKUP_REDIS_HOST=redis "$IMAGE" run 2>&1 |
  tee "$TMP/backup.log"
grep -q 'done in' "$TMP/backup.log" || fail "backup did not finish"
ok "backup finished"

LIST=$(backup_run "${S3_ENV[@]}" "$IMAGE" list)
echo "$LIST"
echo "$LIST" | grep -q ' daily/facilitu-.*\.tar\.zst\.age$' || fail "no daily archive"
docker run --rm --network "$NET" --read-only --tmpfs /work:uid=10001,gid=10001 \
  -e RCLONE_CONFIG_M_TYPE=s3 -e RCLONE_CONFIG_M_PROVIDER=Minio \
  -e RCLONE_CONFIG_M_ENDPOINT=http://minio:9000 -e RCLONE_CONFIG_M_ACCESS_KEY_ID=backup-test \
  -e RCLONE_CONFIG_M_SECRET_ACCESS_KEY="$S3_SECRET" "$IMAGE" rclone lsf -R --files-only "m:$BUCKET" |
  grep -q '^instance-a/daily/facilitu-' || fail "objects are not under the BACKUP_PREFIX"
echo "$LIST" | grep -q ' weekly/facilitu-' || fail "no weekly copy"
if [ "$DOM" -ne 0 ]; then
  echo "$LIST" | grep -q ' monthly/facilitu-' || fail "no monthly copy"
fi
ok "daily, weekly and monthly objects listed"

REQUESTS=$(docker exec "$ID-sink" cat /tmp/requests.log)
grep -q 'POST /hc/check-1/start ' <<<"$REQUESTS" || fail "no start ping"
grep -q 'POST /hc/check-1 ' <<<"$REQUESTS" || fail "no success ping"
ok "start and success pings sent"

restore_run() {
  docker run --rm --network "$NET" --read-only \
    --tmpfs /work:size=256m,mode=0700,uid=10001,gid=10001 \
    -e PGUSER=facilitu -e PGPASSWORD="$PG_PASSWORD" -v "$TMP:/keys:ro" "$@"
}

step "restore the latest archive into a new database on the same server"
restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore latest \
  --identity /keys/identity --target-db facilitu_restore
RESTORED=$(fingerprint "$ID-pg" facilitu_restore)
[ "$RESTORED" = "$SOURCE" ] || fail "restored data differs: $RESTORED"
ok "row counts and checksums match"

step "refuse a non-empty target without --force"
if restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore latest \
  --identity /keys/identity --target-db facilitu_restore 2>"$TMP/refuse.log"; then
  fail "restore into a non-empty database succeeded"
fi
grep -q 'refusing without --force' "$TMP/refuse.log" || fail "unexpected refusal: $(cat "$TMP/refuse.log")"
ok "non-empty target refused"

step "restore with --force replaces the objects"
psql_in "$ID-pg" facilitu_restore -c 'DELETE FROM "Image"'
restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore latest \
  --identity /keys/identity --target-db facilitu_restore --force
[ "$(fingerprint "$ID-pg" facilitu_restore)" = "$SOURCE" ] || fail "--force restore differs"
ok "--force restore matches"

step "restore into a fresh server with globals, and the Redis snapshot"
mkdir "$TMP/out"
chmod 0777 "$TMP/out"
restore_run -e PGHOST=postgres2 "${S3_ENV[@]}" -v "$TMP/out:/out" "$IMAGE" restore latest \
  --identity /keys/identity --target-db facilitu --with-globals --redis-rdb-out /out/dump.rdb
[ "$(fingerprint "$ID-pg2" facilitu)" = "$SOURCE" ] || fail "fresh server restore differs"
psql_in "$ID-pg2" facilitu -A -t -c "SELECT rolname FROM pg_roles WHERE rolname = 'facilitu_app'" |
  grep -q facilitu_app || fail "facilitu_app role missing after --with-globals"
docker run --rm -v "$TMP/out:/data" "$REDIS_IMAGE" sh -c \
  'redis-server --daemonize yes --dir /data >/dev/null && sleep 1 && redis-cli get bull:backup-test:marker' |
  grep -qx 42 || fail "the restored Redis snapshot lacks the marker key"
ok "fresh server restored with the app role; the Redis snapshot loads with its keys"

step "the second post-quantum recipient also decrypts"
restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore latest \
  --identity /keys/second-identity --verify-only
ok "both recipients can decrypt"

step "mixed post-quantum and classic recipients are refused"
if backup_run "${S3_ENV[@]}" -e AGE_RECIPIENTS="$PQ_RECIPIENT,$CLASSIC_RECIPIENT" "$IMAGE" run \
  2>"$TMP/mixed.log"; then
  fail "a backup to mixed recipients succeeded"
fi
grep -q 'mixes post-quantum and classic' "$TMP/mixed.log" || fail "unexpected error: $(cat "$TMP/mixed.log")"
ok "mixed recipients refused before any dump"

step "a wrong identity fails"
if restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore latest \
  --identity /keys/other-identity --verify-only 2>/dev/null; then
  fail "decryption with the wrong identity succeeded"
fi
ok "wrong identity rejected"

step "a failed upload alerts without secrets"
docker exec "$ID-sink" sh -c ': >/tmp/requests.log'
printf 'wrong-secret\n' >"$TMP/s3-secret"
if backup_run "${S3_ENV[@]}" -e BACKUP_RETRIES=1 "$IMAGE" run 2>"$TMP/fail.log"; then
  fail "backup with a wrong S3 secret succeeded"
fi
printf '%s\n' "$S3_SECRET" >"$TMP/s3-secret"
sleep 1
REQUESTS=$(docker exec "$ID-sink" cat /tmp/requests.log)
echo "$REQUESTS" | grep -E '^(POST|\{)' || true
grep -q 'POST /hc/check-1/fail ' <<<"$REQUESTS" || fail "no fail ping"
grep -q '"service":"facilitu-backup","stage":"upload","error":"' <<<"$REQUESTS" ||
  fail "no webhook with the upload stage"
for secret in "$PG_PASSWORD" "$S3_SECRET" wrong-secret AGE-SECRET-KEY; do
  if grep -q -- "$secret" <<<"$REQUESTS" || grep -q -- "$secret" "$TMP/fail.log"; then
    fail "a secret leaked into an alert or the log"
  fi
done
ok "fail ping and webhook sent, no secret in alerts or logs"

step "local target and prune"
LOCAL_ENV=(-e BACKUP_TARGET=local -e BACKUP_LOCAL_DIR=/backups -v "$ID-local:/backups")
docker run --rm -v "$ID-local:/backups" "$SINK_IMAGE" sh -c '
  mkdir -p /backups/daily && chown -R 10001:10001 /backups &&
  touch -d "2020-01-01 00:00:00" /backups/daily/facilitu-20200101T000000Z.tar.zst.age \
    /backups/daily/notes.txt'
backup_run "${LOCAL_ENV[@]}" -e AGE_RECIPIENTS="$CLASSIC_RECIPIENT" -e BACKUP_WEEKLY_DAY=0 -e BACKUP_MONTHLY_DAY=0 \
  -e BACKUP_PRUNE=true "$IMAGE" run
FILES=$(docker run --rm -v "$ID-local:/backups:ro" "$SINK_IMAGE" ls /backups/daily)
echo "$FILES"
grep -q 'facilitu-20200101T000000Z' <<<"$FILES" && fail "old archive was not pruned"
grep -q 'notes.txt' <<<"$FILES" || fail "prune removed a file it does not own"
[ "$(grep -c '^facilitu-.*\.tar\.zst\.age$' <<<"$FILES")" -eq 1 ] || fail "new archive missing"
NEWEST=$(grep '^facilitu-' <<<"$FILES")
restore_run "${LOCAL_ENV[@]}" "$IMAGE" restore "daily/$NEWEST" --identity /keys/classic-identity \
  --verify-only
ok "local archive to a classic key written, old archive pruned, foreign file kept, archive verifies"

printf '\n%s checks passed\n' "$PASSED"
