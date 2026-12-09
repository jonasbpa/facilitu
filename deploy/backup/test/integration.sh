#!/usr/bin/env bash
# End-to-end test of the backup image against throwaway containers: PostgreSQL 18 with RLS, binary
# rows, database settings and a tablespace, a second PostgreSQL with a different bootstrap role,
# MinIO as the S3 target, Redis for the optional snapshot and a tiny HTTP sink that records alert
# requests. It backs up to post-quantum age recipients, restores into a new database and into a
# fresh server, compares row counts and checksums, and checks refusals, alerts, locking,
# verification markers, guardrails, the runtime limit, catch-up and pruning.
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
HC_TOKEN=hc-token-5d8e1f
BUCKET=facilitu-backups
LOCK_KEY=7346510263
ARCHIVE_RE='facilitu-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}\.tar\.zst\.age'
TMP=$(mktemp -d)
PASSED=0

cleanup() {
  docker rm -f "$ID-pg" "$ID-pg2" "$ID-minio" "$ID-redis" "$ID-sink" "$ID-slow" "$ID-sched" \
    >/dev/null 2>&1 || true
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
# expect_failure LOG PATTERN CMD...: CMD must fail and its stderr must match PATTERN.
expect_failure() {
  local log=$1 pattern=$2
  shift 2
  if "$@" 2>"$log"; then
    fail "expected a failure matching '$pattern'"
  fi
  grep -q -- "$pattern" "$log" || fail "unexpected error: $(tail -n 5 "$log")"
}

step "build image"
# BACKUP_TEST_NO_BUILD=1 tests an image that is already tagged BACKUP_TEST_IMAGE.
if [ "${BACKUP_TEST_NO_BUILD:-0}" != 1 ]; then
  docker build -q -t "$IMAGE" . >/dev/null
fi

step "start services"
docker network create "$NET" >/dev/null
docker run -d --name "$ID-pg" --network "$NET" --network-alias postgres \
  -e POSTGRES_USER=facilitu -e POSTGRES_PASSWORD="$PG_PASSWORD" -e POSTGRES_DB=facilitu \
  "$PG_IMAGE" >/dev/null
# A fresh server set up with a different bootstrap role than the source.
docker run -d --name "$ID-pg2" --network "$NET" --network-alias postgres2 \
  -e POSTGRES_USER=bootstrap -e POSTGRES_PASSWORD="$PG_PASSWORD" -e POSTGRES_DB=facilitu \
  "$PG_IMAGE" >/dev/null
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
    docker exec "$1" pg_isready -q -h 127.0.0.1 -U "$2" -d facilitu && return 0
    sleep 1
  done
  fail "$1 did not start"
}
wait_pg "$ID-pg" facilitu
wait_pg "$ID-pg2" bootstrap
for _ in $(seq 30); do
  docker exec "$ID-redis" redis-cli ping >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$ID-redis" redis-cli set bull:backup-test:marker 42 >/dev/null

# psql_in CONTAINER DB [ARGS]: as PSQL_USER (default facilitu) over the container's socket.
psql_in() {
  docker exec -i "$1" psql -X -q -v ON_ERROR_STOP=1 -U "${PSQL_USER:-facilitu}" -d "$2" "${@:3}"
}

step "seed a schema like Facilitu's (app role, forced RLS, binary images, database settings)"
docker exec -u postgres "$ID-pg" mkdir -p /var/lib/postgresql/extra-ts
psql_in "$ID-pg" facilitu <<'SQL'
CREATE ROLE facilitu_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT facilitu_app TO CURRENT_USER;
CREATE ROLE facilitu_extra NOLOGIN;
-- The dump-only role the docs suggest: reads everything across RLS, writes nothing.
CREATE ROLE backup_reader LOGIN BYPASSRLS PASSWORD 'reader-secret-7a1c';
GRANT pg_read_all_data TO backup_reader;
CREATE TABLESPACE extra_ts LOCATION '/var/lib/postgresql/extra-ts';
ALTER DATABASE facilitu SET work_mem TO '7MB';
REVOKE CONNECT, TEMPORARY ON DATABASE facilitu FROM PUBLIC;
GRANT CONNECT ON DATABASE facilitu TO backup_reader, facilitu_app;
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
# db_props CONTAINER DB: the database's own settings and whether PUBLIC may connect.
db_props() {
  psql_in "$1" postgres -A -t -v db="$2" <<'SQL'
SELECT coalesce((SELECT array_to_string(setconfig, ',') FROM pg_db_role_setting s
    WHERE s.setdatabase = d.oid AND s.setrole = 0), '') || ' public-connect='
  || has_database_privilege('public', d.oid, 'CONNECT')
  FROM pg_database d WHERE datname = :'db';
SQL
}
SOURCE=$(fingerprint "$ID-pg" facilitu)
SOURCE_PROPS=$(db_props "$ID-pg" facilitu)
echo "$SOURCE"
echo "$SOURCE_PROPS"

step "keys and bucket"
# The default key is post-quantum (age1pq1...). age refuses to mix it with classic X25519 keys,
# so the classic key gets its own backup in the local target step.
docker run --rm "$IMAGE" age-keygen -pq >"$TMP/identity" 2>/dev/null
docker run --rm "$IMAGE" age-keygen -pq >"$TMP/second-identity" 2>/dev/null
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
TMPFS=(--read-only --tmpfs "/work:size=256m,mode=0700,uid=10001,gid=10001")
backup_run() {
  docker run --rm --network "$NET" "${TMPFS[@]}" \
    -e PGHOST=postgres -e PGUSER=facilitu -e PGPASSWORD="$PG_PASSWORD" -e PGDATABASE=facilitu \
    -e AGE_RECIPIENTS="$RECIPIENT" -e BACKUP_RETRY_DELAY=1 \
    -e HC_PING_URL="http://sink:8080/hc/$HC_TOKEN" -e ALERT_WEBHOOK_URL=http://sink:8080/hook \
    "$@"
}
# lib_run [DOCKER ARGS] -- SCRIPT: runs SCRIPT with the image's helpers loaded and REMOTE set up.
lib_run() {
  local args=()
  while [ "$1" != -- ]; do
    args+=("$1")
    shift
  done
  shift
  backup_run "${args[@]}" --entrypoint sh "$IMAGE" -c \
    ". /usr/local/lib/facilitu-backup/common.sh; load_secrets; make_run_dir; setup_remote; $1"
}
# rclone against the bucket with full rights, as the test's own observer.
s3() {
  docker run --rm -i --network "$NET" --read-only --tmpfs /work:uid=10001,gid=10001 \
    -e RCLONE_CONFIG_M_TYPE=s3 -e RCLONE_CONFIG_M_PROVIDER=Minio \
    -e RCLONE_CONFIG_M_ENDPOINT=http://minio:9000 -e RCLONE_CONFIG_M_ACCESS_KEY_ID=backup-test \
    -e RCLONE_CONFIG_M_SECRET_ACCESS_KEY="$S3_SECRET" "$IMAGE" rclone "$@"
}
for _ in $(seq 30); do
  s3 mkdir "m:$BUCKET" 2>/dev/null && break
  sleep 1
done
sink_log() { docker exec "$ID-sink" cat /tmp/requests.log; }
sink_clear() { docker exec "$ID-sink" sh -c ': >/tmp/requests.log'; }
# tier_names TIER: archive names in instance-a/TIER, newest first.
tier_names() {
  s3 lsf --files-only "m:$BUCKET/instance-a/$1" 2>/dev/null | grep -E "^$ARCHIVE_RE\$" | sort -r || true
}
# hc_sha FILE: the SHA-256 the success ping reported for FILE, as an operator reads it in the
# monitor's log.
hc_sha() {
  sink_log | grep -o "$1 [0-9]* bytes sha256 [0-9a-f]\{64\}" | tail -n 1 | awk '{ print $5 }'
}

restore_run() {
  docker run --rm --network "$NET" "${TMPFS[@]}" \
    -e PGUSER=facilitu -e PGPASSWORD="$PG_PASSWORD" -v "$TMP:/keys:ro" "$@"
}

step "an empty database backs up (the table inventory check matches zero tables)"
backup_run "${S3_ENV[@]}" -e BACKUP_PREFIX=empty-instance -e PGHOST=postgres2 -e PGUSER=bootstrap \
  -e BACKUP_WEEKLY_DAY=0 -e BACKUP_MONTHLY_DAY=0 "$IMAGE" run 2>&1 | grep -q 'done in' ||
  fail "the empty database did not back up"
ok "empty database backed up"

step "a prefix owned by another database is refused"
expect_failure "$TMP/owner.log" 'belongs to another database' \
  backup_run "${S3_ENV[@]}" -e BACKUP_PREFIX=empty-instance "$IMAGE" run
s3 purge "m:$BUCKET/empty-instance"
ok "two installations cannot share one prefix"

step "backup to S3 with every tier due today and a Redis snapshot"
DOW=$(date -u +%u)
DOM=$(date -u +%d | sed 's/^0//')
[ "$DOM" -le 28 ] || DOM=0
backup_run "${S3_ENV[@]}" -e BACKUP_WEEKLY_DAY="$DOW" -e BACKUP_MONTHLY_DAY="$DOM" \
  -e BACKUP_REDIS_RDB=true -e BACKUP_REDIS_HOST=redis "$IMAGE" run 2>&1 |
  tee "$TMP/backup.log"
grep -q 'done in' "$TMP/backup.log" || fail "backup did not finish"
WITH_REDIS=$(tier_names daily | head -n 1)
[ -n "$WITH_REDIS" ] || fail "no daily archive with the random name suffix"
WITH_REDIS_SHA=$(hc_sha "$WITH_REDIS")
[ -n "$WITH_REDIS_SHA" ] || fail "the success ping lacks the archive checksum"
ok "backup finished; the success ping records the archive checksum"

LIST=$(backup_run "${S3_ENV[@]}" "$IMAGE" list)
echo "$LIST"
grep -qE " daily/$ARCHIVE_RE\$" <<<"$LIST" || fail "no verified daily archive"
grep -q 'unverified' <<<"$LIST" && fail "an archive is listed as unverified"
OBJECTS=$(s3 lsf -R --files-only "m:$BUCKET")
grep -qE "^instance-a/daily/$ARCHIVE_RE\.sha256\$" <<<"$OBJECTS" || fail "no marker"
grep -q '^instance-a/.facilitu-backup-owner$' <<<"$OBJECTS" || fail "no prefix owner file"
grep -q ' weekly/facilitu-' <<<"$LIST" || fail "no weekly copy"
if [ "$DOM" -ne 0 ]; then
  grep -q ' monthly/facilitu-' <<<"$LIST" || fail "no monthly copy"
fi
grep -q "POST /hc/$HC_TOKEN/start " <<<"$(sink_log)" || fail "no start ping"
ok "daily, weekly and monthly copies listed with markers; start and success pings sent"

count_tier() { tier_names "$1" | wc -l; }

step "a dump-only role backs up everything; a second run in the period adds no weekly copy"
backup_run "${S3_ENV[@]}" -e PGUSER=backup_reader -e PGPASSWORD=reader-secret-7a1c \
  -e BACKUP_WEEKLY_DAY="$DOW" -e BACKUP_MONTHLY_DAY=0 "$IMAGE" run 2>&1 | tail -n 1
[ "$(count_tier weekly)" -eq 1 ] || fail "a second run in the same week added a weekly copy"
READER=$(tier_names daily | head -n 1)
restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore "daily/$READER" \
  --identity /keys/identity --target-db facilitu_reader --expected-sha256 "$(hc_sha "$READER")"
[ "$(fingerprint "$ID-pg" facilitu_reader)" = "$SOURCE" ] || fail "the dump-only role's archive differs"
ok "the dump-only role's archive restores identically; no duplicate weekly copy"

step "a weekly archive whose ciphertext is gone (orphan marker) is caught up"
ORPHAN=$(tier_names weekly | head -n 1)
s3 deletefile "m:$BUCKET/instance-a/weekly/$ORPHAN"
backup_run "${S3_ENV[@]}" -e BACKUP_WEEKLY_DAY="$DOW" -e BACKUP_MONTHLY_DAY=0 "$IMAGE" run 2>&1 |
  tail -n 1
[ "$(count_tier weekly)" -eq 1 ] || fail "a lone weekly marker still counted as a weekly copy"
ok "an orphan marker does not cover its period"

step "a missed weekly copy is caught up by the next run in the period"
s3 purge "m:$BUCKET/instance-a/weekly"
OTHER_DAY=$((DOW % 7 + 1))
backup_run "${S3_ENV[@]}" -e BACKUP_WEEKLY_DAY="$OTHER_DAY" -e BACKUP_MONTHLY_DAY=0 "$IMAGE" run 2>&1 |
  tail -n 1
[ "$(count_tier weekly)" -eq 1 ] || fail "the missed weekly copy was not caught up"
ok "weekly copy promoted on a later day of the period"

step "alert URLs never appear in process arguments"
# A ping to an unroutable address keeps curl connecting for its whole time limit, long enough to
# read the container's process list from the host.
docker run -d --name "$ID-slow" --network "$NET" "${TMPFS[@]}" \
  -e HC_PING_URL="http://10.255.255.1/hc/$HC_TOKEN" --entrypoint sh "$IMAGE" -c \
  '. /usr/local/lib/facilitu-backup/common.sh && hc_ping /start' >/dev/null
SEEN=""
for _ in $(seq 10); do
  SEEN="$SEEN$(docker top "$ID-slow" 2>/dev/null || true)"
  sleep 0.5
done
docker rm -f "$ID-slow" >/dev/null
grep -q 'curl --config -' <<<"$SEEN" || fail "no curl process seen: $SEEN"
grep -q "$HC_TOKEN" <<<"$SEEN" && fail "the Healthchecks URL appeared in the process list"
ok "pings go through curl --config -, the URL is not in the process list"

step "a database-changing restore needs the digest from the monitor"
expect_failure "$TMP/untrusted.log" 'expected-sha256 is required' \
  restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore latest \
  --identity /keys/identity --target-db facilitu_untrusted
expect_failure "$TMP/wrongsha.log" 'does not match --expected-sha256' \
  restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore "daily/$WITH_REDIS" \
  --identity /keys/identity --target-db facilitu_untrusted --expected-sha256 "$(printf '0%.0s' $(seq 64))"
ok "restores without, or with a different, trusted digest are refused"

step "restore latest skips orphan markers and falls back past a damaged newer archive"
NEWEST=$(tier_names daily | head -n 1)
NEWEST_SHA=$(hc_sha "$NEWEST")
# An orphan marker with a newer name, and a newer archive whose content does not match its marker.
s3 copyto "m:$BUCKET/instance-a/daily/$NEWEST.sha256" \
  "m:$BUCKET/instance-a/daily/facilitu-29991231T235959Z-0000000a.tar.zst.age.sha256"
s3 copyto "m:$BUCKET/instance-a/daily/$WITH_REDIS" \
  "m:$BUCKET/instance-a/daily/facilitu-29991231T235958Z-0000000b.tar.zst.age"
printf '%s  %s\n' "$NEWEST_SHA" facilitu-29991231T235958Z-0000000b.tar.zst.age |
  s3 rcat "m:$BUCKET/instance-a/daily/facilitu-29991231T235958Z-0000000b.tar.zst.age.sha256"
restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore latest --identity /keys/identity \
  --verify-only 2>&1 | tee "$TMP/fallback.log" | grep -q 'archive is intact' ||
  fail "restore latest did not fall back: $(tail -n 5 "$TMP/fallback.log")"
grep -q "does not match its verification marker" "$TMP/fallback.log" || fail "the damaged archive was not tried"
grep -q "downloading daily/$NEWEST" "$TMP/fallback.log" || fail "the fallback did not reach the intact archive"
restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore latest --identity /keys/identity \
  --target-db facilitu_restore --expected-sha256 "$NEWEST_SHA" 2>&1 | tee "$TMP/restore.log"
grep -q "downloading daily/$NEWEST" "$TMP/restore.log" || fail "restore latest did not pick the trusted archive"
LIST=$(backup_run "${S3_ENV[@]}" "$IMAGE" list)
grep -q 'facilitu-29991231T235958Z-0000000b.tar.zst.age' <<<"$LIST" || fail "list lost the damaged archive"
s3 deletefile "m:$BUCKET/instance-a/daily/facilitu-29991231T235959Z-0000000a.tar.zst.age.sha256"
s3 deletefile "m:$BUCKET/instance-a/daily/facilitu-29991231T235958Z-0000000b.tar.zst.age"
s3 deletefile "m:$BUCKET/instance-a/daily/facilitu-29991231T235958Z-0000000b.tar.zst.age.sha256"
[ "$(fingerprint "$ID-pg" facilitu_restore)" = "$SOURCE" ] || fail "restored data differs"
[ "$(db_props "$ID-pg" facilitu_restore)" = "$SOURCE_PROPS" ] ||
  fail "database settings or grants were not restored: $(db_props "$ID-pg" facilitu_restore)"
ok "restored the trusted archive with its data, database settings and grants"

step "refuse a non-empty target without --force"
expect_failure "$TMP/refuse.log" 'refusing without --force' \
  restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore latest \
  --identity /keys/identity --target-db facilitu_restore --expected-sha256 "$NEWEST_SHA"
ok "non-empty target refused"

step "a Redis export that cannot be made stops before the database is touched"
mkdir "$TMP/out"
chmod 0777 "$TMP/out"
psql_in "$ID-pg" facilitu_restore -c 'DELETE FROM "Image"'
expect_failure "$TMP/redis-pre.log" 'has no Redis snapshot' \
  restore_run -e PGHOST=postgres "${S3_ENV[@]}" -v "$TMP/out:/out" "$IMAGE" restore "daily/$NEWEST" \
  --identity /keys/identity --target-db facilitu_restore --force --expected-sha256 "$NEWEST_SHA" \
  --redis-rdb-out /out/none.rdb
[ "$(psql_in "$ID-pg" facilitu_restore -A -t -c 'SELECT count(*) FROM "Image"')" = 0 ] ||
  fail "the database was swapped before the failed Redis export"
[ -z "$(psql_in "$ID-pg" facilitu -A -t -c "SELECT datname FROM pg_database WHERE datname LIKE 'facilitu_restore_%'")" ] ||
  fail "a side database was left behind"
[ -z "$(find "$TMP/out" -mindepth 1)" ] || fail "a partial Redis file was left behind"
ok "the failed export changed nothing"

step "--force restores beside the database and swaps, keeping the old one"
restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore latest \
  --identity /keys/identity --target-db facilitu_restore --force --expected-sha256 "$NEWEST_SHA"
[ "$(fingerprint "$ID-pg" facilitu_restore)" = "$SOURCE" ] || fail "--force restore differs"
OLD=$(psql_in "$ID-pg" facilitu -A -t -c "SELECT datname FROM pg_database WHERE datname LIKE 'facilitu_restore_before_%'")
[ -n "$OLD" ] || fail "the previous database was not kept"
[ "$(psql_in "$ID-pg" "$OLD" -A -t -c 'SELECT count(*) FROM "Image"')" = 0 ] ||
  fail "the kept database is not the previous one"
ok "--force restore matches; the previous database was kept as $OLD"

step "restore into a fresh server with another bootstrap role, globals and the Redis snapshot"
restore_run -e PGHOST=postgres2 -e PGUSER=bootstrap "${S3_ENV[@]}" -v "$TMP/out:/out" "$IMAGE" \
  restore "daily/$WITH_REDIS" --identity /keys/identity --target-db facilitu --with-globals \
  --redis-rdb-out /out/dump.rdb --expected-sha256 "$WITH_REDIS_SHA" 2>&1 | tee "$TMP/fresh.log"
grep -q 'defines tablespaces' "$TMP/fresh.log" || fail "the skipped tablespace was not reported"
PSQL_USER=bootstrap
[ "$(fingerprint "$ID-pg2" facilitu)" = "$SOURCE" ] || fail "fresh server restore differs"
psql_in "$ID-pg2" facilitu -A -t -c "SELECT pg_has_role('facilitu', 'facilitu_app', 'MEMBER')" |
  grep -qx t || fail "the facilitu_app membership is missing after --with-globals"
[ "$(psql_in "$ID-pg2" facilitu -A -t -c "SELECT tableowner FROM pg_tables WHERE tablename = 'Image'")" = facilitu ] ||
  fail "table ownership was not restored"
[ "$(db_props "$ID-pg2" facilitu)" = "$SOURCE_PROPS" ] || fail "database settings were not restored on the fresh server"
# Globals are applied only after the target passed its checks: a refused restore changes no role.
psql_in "$ID-pg2" facilitu -c 'DROP ROLE facilitu_extra'
expect_failure "$TMP/refuse-globals.log" 'refusing without --force' \
  restore_run -e PGHOST=postgres2 -e PGUSER=bootstrap "${S3_ENV[@]}" "$IMAGE" restore "daily/$WITH_REDIS" \
  --identity /keys/identity --target-db facilitu --with-globals --expected-sha256 "$WITH_REDIS_SHA"
[ -z "$(psql_in "$ID-pg2" facilitu -A -t -c "SELECT 1 FROM pg_roles WHERE rolname = 'facilitu_extra'")" ] ||
  fail "a refused restore still applied the globals"
PSQL_USER=facilitu
docker run --rm -v "$TMP/out:/data" "$REDIS_IMAGE" sh -c \
  'redis-server --daemonize yes --dir /data >/dev/null && sleep 1 && redis-cli get bull:backup-test:marker' |
  grep -qx 42 || fail "the restored Redis snapshot lacks the marker key"
ok "fresh server restored with roles, owners and settings; tablespace reported; Redis loads"

step "the second recipient decrypts, from a private key file as the docs run it (root, mode 0600)"
cp "$TMP/second-identity" "$TMP/private.key"
chmod 0600 "$TMP/private.key"
restore_run -e PGHOST=postgres "${S3_ENV[@]}" --user 0:0 -v "$TMP/private.key:/run/age.key:ro" \
  "$IMAGE" restore latest --identity /run/age.key --verify-only
ok "both recipients can decrypt; a 0600 key works with --user 0:0"

step "a crafted archive with a link is refused before extraction"
docker run --rm "${TMPFS[@]}" -v "$TMP:/keys:ro" --entrypoint sh "$IMAGE" -c '
  set -e
  mkdir -p /work/c/facilitu-20200101T000000Z-00000000
  ln -s /etc/passwd /work/c/facilitu-20200101T000000Z-00000000/database.dump
  age-keygen -y /keys/identity >/work/recipient
  tar -C /work/c -cf - facilitu-20200101T000000Z-00000000 | zstd -q | age -R /work/recipient -o /work/evil.age
  exec facilitu-backup restore /work/evil.age --identity /keys/identity --verify-only' 2>"$TMP/evil.log" &&
  fail "a crafted archive was accepted"
grep -q 'links or special files' "$TMP/evil.log" || fail "unexpected error: $(tail -n 3 "$TMP/evil.log")"
ok "crafted archive refused"

step "mixed post-quantum and classic recipients are refused"
expect_failure "$TMP/mixed.log" 'mixes post-quantum and classic' \
  backup_run "${S3_ENV[@]}" -e AGE_RECIPIENTS="$PQ_RECIPIENT,$CLASSIC_RECIPIENT" "$IMAGE" run
ok "mixed recipients refused"

step "a wrong identity fails"
expect_failure "$TMP/wrong.log" 'decryption failed' \
  restore_run -e PGHOST=postgres "${S3_ENV[@]}" "$IMAGE" restore latest \
  --identity /keys/other-identity --verify-only
ok "wrong identity rejected"

step "staging outside a tmpfs is refused"
expect_failure "$TMP/disk.log" 'is not a tmpfs' \
  docker run --rm --network "$NET" -e PGHOST=postgres -e PGUSER=facilitu \
  -e PGPASSWORD="$PG_PASSWORD" -e PGDATABASE=facilitu -e AGE_RECIPIENTS="$RECIPIENT" \
  "${S3_ENV[@]}" "$IMAGE" run
ok "no plaintext staging on the container's disk"

step "markers: a matching marker is accepted, a different one is a conflict and never overwritten"
MARK=$(lib_run "${S3_ENV[@]}" -- "
  printf 'x' | rclone rcat \"\$REMOTE/daily/facilitu-20200101T000000Z-0000000c.tar.zst.age\"
  write_marker \"\$REMOTE/daily\" facilitu-20200101T000000Z-0000000c.tar.zst.age $NEWEST_SHA; echo first=\$?
  write_marker \"\$REMOTE/daily\" facilitu-20200101T000000Z-0000000c.tar.zst.age $NEWEST_SHA; echo again=\$?
  write_marker \"\$REMOTE/daily\" facilitu-20200101T000000Z-0000000c.tar.zst.age $WITH_REDIS_SHA; echo other=\$?
  read_marker \"\$REMOTE/daily\" facilitu-20200101T000000Z-0000000c.tar.zst.age
  discard_unverified \"\$REMOTE/daily/facilitu-20200101T000000Z-0000000c.tar.zst.age\"
  remote_exists \"\$REMOTE/daily/facilitu-20200101T000000Z-0000000c.tar.zst.age\" && echo kept
  printf 'y' | rclone rcat \"\$REMOTE/daily/facilitu-20200101T000000Z-0000000d.tar.zst.age\"
  discard_unverified \"\$REMOTE/daily/facilitu-20200101T000000Z-0000000d.tar.zst.age\"
  remote_exists \"\$REMOTE/daily/facilitu-20200101T000000Z-0000000d.tar.zst.age\" || echo dropped" 2>&1)
echo "$MARK"
for expected in first=0 again=0 other=2; do
  grep -qx "$expected" <<<"$MARK" || fail "marker writes did not behave ($expected)"
done
grep -qx "$NEWEST_SHA" <<<"$MARK" || fail "a conflicting marker overwrote the first one"
grep -qx kept <<<"$MARK" || fail "failure cleanup deleted an object that has a marker"
grep -qx dropped <<<"$MARK" || fail "failure cleanup kept an unmarked object it created"
s3 delete --include 'facilitu-20200101T000000Z-*' "m:$BUCKET/instance-a/daily"
ok "markers are never overwritten; cleanup never deletes a marked archive"

step "a run in another container waits its turn (PostgreSQL advisory lock)"
docker exec -d "$ID-pg" psql -U facilitu -d facilitu -c \
  "SELECT pg_advisory_lock($LOCK_KEY), pg_sleep(20)"
sleep 2
expect_failure "$TMP/locked.log" 'another backup of this database is running' \
  backup_run "${S3_ENV[@]}" "$IMAGE" run
psql_in "$ID-pg" facilitu -A -t -c \
  "SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND pid <> pg_backend_pid()" >/dev/null
ok "a second run is refused while another holds the lock"

step "a run that loses its lock stops before writing"
BEFORE=$(s3 lsf -R --files-only "m:$BUCKET" | wc -l)
# The dump waits for a table lock longer than the idle timeout that ends the lock session.
docker exec -d "$ID-pg" psql -U facilitu -d facilitu -c \
  'BEGIN; LOCK TABLE "Image" IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(8); COMMIT;'
sleep 1
expect_failure "$TMP/lost.log" 'lost the backup lock' \
  backup_run "${S3_ENV[@]}" -e PGOPTIONS='-c idle_session_timeout=3000' -e BACKUP_PG_LOCK_TIMEOUT=60s \
  -e BACKUP_RETRIES=1 "$IMAGE" run
[ "$(s3 lsf -R --files-only "m:$BUCKET" | wc -l)" = "$BEFORE" ] || fail "a run without its lock wrote objects"
ok "lock loss detected before any upload"

step "guardrails stop oversized archives and an over-budget target before upload"
BEFORE=$(s3 lsf -R --files-only "m:$BUCKET" | wc -l)
expect_failure "$TMP/size.log" 'larger than BACKUP_MAX_ARCHIVE_BYTES' \
  backup_run "${S3_ENV[@]}" -e BACKUP_MAX_ARCHIVE_BYTES=1000 "$IMAGE" run
expect_failure "$TMP/budget.log" 'would exceed BACKUP_MAX_TARGET_BYTES' \
  backup_run "${S3_ENV[@]}" -e BACKUP_MAX_TARGET_BYTES=100000 "$IMAGE" run
[ "$(s3 lsf -R --files-only "m:$BUCKET" | wc -l)" = "$BEFORE" ] || fail "a guardrail let an upload through"
ok "both guardrails refused before uploading"

step "BACKUP_MAX_RUNTIME stops a hung run and alerts"
sink_clear
docker exec -d "$ID-pg" psql -U facilitu -d facilitu -c \
  'BEGIN; LOCK TABLE "Image" IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(40); COMMIT;'
sleep 2
START=$(date +%s)
expect_failure "$TMP/hung.log" 'stopped before finishing' \
  backup_run "${S3_ENV[@]}" -e BACKUP_PG_LOCK_TIMEOUT=60s -e BACKUP_MAX_RUNTIME=8 "$IMAGE" run
[ $(($(date +%s) - START)) -lt 30 ] || fail "the watchdog did not stop the run in time"
sleep 1
grep -q '"stage":"dump","error":"stopped before finishing' <<<"$(sink_log)" ||
  fail "no alert for the stopped run"
psql_in "$ID-pg" facilitu -A -t -c \
  "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(40)%' AND pid <> pg_backend_pid()" >/dev/null
ok "the hung run was stopped by the watchdog and alerted from its stage"

step "a failed upload alerts without secrets and leaves no unverified object"
sink_clear
BEFORE=$(s3 lsf -R --files-only "m:$BUCKET" | wc -l)
printf 'wrong-secret\n' >"$TMP/s3-secret"
expect_failure "$TMP/fail.log" 'backup prefix' \
  backup_run "${S3_ENV[@]}" -e BACKUP_RETRIES=1 -e BACKUP_MAX_TARGET_BYTES=0 -e BACKUP_WEEKLY_DAY=0 \
  -e BACKUP_MONTHLY_DAY=0 "$IMAGE" run
expect_failure "$TMP/list-fail.log" 'cannot list daily/' backup_run "${S3_ENV[@]}" "$IMAGE" list
printf '%s\n' "$S3_SECRET" >"$TMP/s3-secret"
sleep 1
REQUESTS=$(sink_log)
echo "$REQUESTS" | grep -E '^(POST|\{)' || true
grep -q "POST /hc/$HC_TOKEN/fail " <<<"$REQUESTS" || fail "no fail ping"
grep -q '"service":"facilitu-backup","stage":"target","error":"' <<<"$REQUESTS" ||
  fail "no webhook with the target stage"
for secret in "$PG_PASSWORD" "$S3_SECRET" wrong-secret AGE-SECRET-KEY; do
  if grep -q -- "$secret" <<<"$REQUESTS" || grep -q -- "$secret" "$TMP/fail.log"; then
    fail "a secret leaked into an alert or the log"
  fi
done
[ "$(s3 lsf -R --files-only "m:$BUCKET" | wc -l)" = "$BEFORE" ] || fail "the failed run left objects"
ok "fail ping and webhook sent, no secret in alerts or logs; list reports storage errors"

step "the scheduler catches up a missed slot once at start"
SLOT=$(date -u -d "@$(($(date -u +%s) - 120))" +%H:%M)
sched() {
  docker run -d --name "$ID-sched" --network "$NET" "${TMPFS[@]}" \
    -e PGHOST=postgres -e PGUSER=facilitu -e PGPASSWORD="$PG_PASSWORD" -e PGDATABASE=facilitu \
    -e AGE_RECIPIENTS="$RECIPIENT" "${S3_ENV[@]}" -e BACKUP_PREFIX=catch-up \
    -e BACKUP_WEEKLY_DAY=0 -e BACKUP_MONTHLY_DAY=0 -e BACKUP_SCHEDULE="$SLOT" "$IMAGE" >/dev/null
  for _ in $(seq 60); do
    docker logs "$ID-sched" 2>&1 | grep -q 'next backup at' && break
    sleep 1
  done
  docker logs "$ID-sched" 2>&1
  docker rm -f "$ID-sched" >/dev/null
}
FIRST=$(sched)
grep -q 'catching up now' <<<"$FIRST" || fail "no catch-up for the missed slot: $FIRST"
grep -q 'done in' <<<"$FIRST" || fail "the catch-up run did not finish: $FIRST"
SECOND=$(sched)
grep -q 'catching up now' <<<"$SECOND" && fail "the scheduler caught up a slot that already ran"
s3 purge "m:$BUCKET/catch-up"
ok "a restart after the scheduled time runs the missed backup once"

step "local target: prune before the budget check, by name time, in pairs, in this prefix only"
LOCAL_ENV=(-e BACKUP_TARGET=local -e BACKUP_LOCAL_DIR=/backups -v "$ID-local:/backups")
docker run --rm -v "$ID-local:/backups" "$SINK_IMAGE" sh -c '
  mkdir -p /backups/daily/other /backups/weekly && cd /backups/daily &&
  old=facilitu-20200101T000000Z-0000aaaa.tar.zst.age &&
  head -c 5000000 /dev/urandom >"$old" && echo x >"$old.sha256" &&
  echo x >facilitu-20200102T000000Z-0000bbbb.tar.zst.age.sha256 &&
  echo x >facilitu-20200103T000000Z-0000cccc.tar.zst.age &&
  echo x >facilitu-20200104T000000Z-0000ffff.tar.zst.age &&
  echo x >facilitu-20200104T000000Z-0000ffff.tar.zst.age.sha256 &&
  touch other/facilitu-20200101T000000Z-0000dddd.tar.zst.age app-20200101T000000Z.tar.zst.age \
    facilitu-old.tar.zst.age notes.txt &&
  cd /backups/weekly && echo x >facilitu-20200101T000000Z-0000eeee.tar.zst.age &&
  echo x >facilitu-20200101T000000Z-0000eeee.tar.zst.age.sha256 &&
  chown -R 10001:10001 /backups'
# The expired 5 MB archive fills the budget; prune runs first, so the run still fits.
backup_run "${LOCAL_ENV[@]}" -e AGE_RECIPIENTS="$CLASSIC_RECIPIENT" -e BACKUP_WEEKLY_DAY=0 \
  -e BACKUP_MONTHLY_DAY=0 -e BACKUP_PRUNE=true -e BACKUP_MAX_TARGET_BYTES=3000000 "$IMAGE" run
FILES=$(docker run --rm -v "$ID-local:/backups:ro" "$SINK_IMAGE" sh -c 'cd /backups && find . -type f | sort')
echo "$FILES"
grep -q '20200101T000000Z-0000aaaa' <<<"$FILES" && fail "the expired pair was not pruned"
grep -q '0000bbbb' <<<"$FILES" && fail "an expired orphan marker was not pruned"
grep -q '0000cccc' <<<"$FILES" && fail "an expired unverified archive was not pruned"
for keep in ./daily/other/facilitu-20200101T000000Z-0000dddd.tar.zst.age \
  ./daily/app-20200101T000000Z.tar.zst.age ./daily/facilitu-old.tar.zst.age ./daily/notes.txt \
  ./weekly/facilitu-20200101T000000Z-0000eeee.tar.zst.age \
  ./daily/facilitu-20200104T000000Z-0000ffff.tar.zst.age; do
  grep -qx "$keep" <<<"$FILES" || fail "prune removed $keep"
done
NEWEST=$(grep -oE "daily/$ARCHIVE_RE\$" <<<"$FILES" | sort | tail -n 1)
[ -n "$NEWEST" ] || fail "new archive missing"
restore_run "${LOCAL_ENV[@]}" "$IMAGE" restore "$NEWEST" --identity /keys/classic-identity \
  --verify-only
ok "prune freed the budget; only this service's expired files went; the newest weekly stays"

printf '\n%s checks passed\n' "$PASSED"
