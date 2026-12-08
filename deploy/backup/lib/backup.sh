# shellcheck shell=busybox
# One backup run: dump, bundle with a manifest, compress, encrypt, upload, verify, prune.
# Usage: facilitu-backup run
set -u
set -o pipefail

LIB_DIR=${LIB_DIR:-/usr/local/lib/facilitu-backup}
# shellcheck source=deploy/backup/lib/common.sh
. "$LIB_DIR/common.sh"

STAGE=config

fail() {
  log "error: $1"
  alert_failure "$STAGE" "$1"
  exit 1
}

# Helpers in common.sh stop with die; here every stop also alerts.
die() {
  fail "$*"
}

# An object uploaded but not yet verified; removed (best effort) when the run fails, so a bad copy
# never lingers. Bucket locks may refuse the delete; it then has no marker and is never trusted.
UNVERIFIED=

cleanup() {
  if [ -n "$UNVERIFIED" ]; then
    rclone deletefile "$UNVERIFIED" 2>/dev/null || true
  fi
  remove_run_dir
}
trap cleanup EXIT
# BACKUP_MAX_RUNTIME (the entry point's watchdog) and container shutdown send TERM to the whole run.
trap 'pkill -P $$ 2>/dev/null; fail "stopped before finishing (BACKUP_MAX_RUNTIME or shutdown)"' INT TERM

load_secrets

# --- configuration --------------------------------------------------------------------------------
[ -n "${PGHOST:-}" ] || fail "PGHOST is not set"
[ -n "${PGUSER:-}" ] || fail "PGUSER is not set"
[ -n "${PGDATABASE:-}" ] || fail "PGDATABASE is not set"
[ -n "${AGE_RECIPIENTS:-}" ] || fail "AGE_RECIPIENTS is not set"
for _var in BACKUP_RETRIES BACKUP_RETRY_DELAY BACKUP_ZSTD_LEVEL BACKUP_KEEP_DAILY_DAYS \
  BACKUP_KEEP_WEEKLY_DAYS BACKUP_KEEP_MONTHLY_DAYS BACKUP_WEEKLY_DAY BACKUP_MONTHLY_DAY \
  BACKUP_WARN_ARCHIVE_BYTES BACKUP_MAX_ARCHIVE_BYTES BACKUP_MAX_TARGET_BYTES; do
  eval "_val=\${$_var:-0}"
  # shellcheck disable=SC2154 # assigned by the eval above
  is_uint "$_val" || fail "$_var must be a whole number"
done
ZSTD_LEVEL=${BACKUP_ZSTD_LEVEL:-10}
[ "$ZSTD_LEVEL" -ge 1 ] && [ "$ZSTD_LEVEL" -le 19 ] || fail "BACKUP_ZSTD_LEVEL must be 1-19"
WEEKLY_DAY=${BACKUP_WEEKLY_DAY:-1}
MONTHLY_DAY=${BACKUP_MONTHLY_DAY:-1}
[ "$WEEKLY_DAY" -le 7 ] || fail "BACKUP_WEEKLY_DAY must be 0 (off) or 1-7 (Monday-Sunday)"
[ "$MONTHLY_DAY" -le 28 ] || fail "BACKUP_MONTHLY_DAY must be 0 (off) or 1-28"
LOCK_TIMEOUT=${BACKUP_PG_LOCK_TIMEOUT:-5s}
# Guardrails (0 turns one off). The defaults keep a shared R2 bucket inside its free 10 GB-month.
WARN_ARCHIVE_BYTES=${BACKUP_WARN_ARCHIVE_BYTES:-100000000}
MAX_ARCHIVE_BYTES=${BACKUP_MAX_ARCHIVE_BYTES:-225000000}
MAX_TARGET_BYTES=${BACKUP_MAX_TARGET_BYTES:-6000000000}

make_run_dir
setup_remote
STAGE=lock
acquire_run_lock
STAGE=config

# Recipients are public keys; one per line, from AGE_RECIPIENTS (comma or newline separated).
RECIPIENTS="$RUN_DIR/recipients"
printf '%s\n' "$AGE_RECIPIENTS" | tr ',' '\n' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' |
  grep -v '^$' >"$RECIPIENTS" || fail "AGE_RECIPIENTS has no recipient"
while IFS= read -r _line; do
  case "$_line" in
    age1* | ssh-ed25519\ * | ssh-rsa\ *) ;;
    AGE-SECRET-KEY-*) fail "AGE_RECIPIENTS holds a private key; set only public recipients" ;;
    *) fail "AGE_RECIPIENTS has an entry that is not an age or SSH public key" ;;
  esac
done <"$RECIPIENTS"
# age refuses to mix them: a classic key would leave the archive open to quantum attacks.
if grep -q '^age1pq1' "$RECIPIENTS" && grep -qv '^age1pq1' "$RECIPIENTS"; then
  fail "AGE_RECIPIENTS mixes post-quantum and classic keys; use only one kind"
fi

NOW=$(date -u +%s)
STAMP=$(date -u -d "@$NOW" +%Y%m%dT%H%M%SZ)
NAME="${ARCHIVE_PREFIX}-${STAMP}"
FILE="${NAME}${ARCHIVE_SUFFIX}"
BUNDLE="$RUN_DIR/$NAME"
ARCHIVE="$RUN_DIR/$FILE"
mkdir "$BUNDLE" || fail "cannot create the staging directory"

STARTED=$(date -u +%s)
log "backup $NAME started"
hc_ping /start

# --- dump -----------------------------------------------------------------------------------------
STAGE=dump
dump_database() {
  rm -f "$BUNDLE/database.dump"
  # Custom format, one consistent snapshot. Uncompressed here because zstd compresses the bundle.
  # pg_dump turns row security off and fails rather than dump a partial table, so it needs a role
  # that bypasses RLS (the database owner set up by Compose).
  low_priority pg_dump --format=custom --compress=0 --no-password \
    --lock-wait-timeout="$LOCK_TIMEOUT" --file="$BUNDLE/database.dump" "$PGDATABASE"
}
retry "$STAGE" dump_database || fail "pg_dump failed after ${BACKUP_RETRIES:-3} attempts"
pg_restore --list "$BUNDLE/database.dump" >/dev/null || fail "the dump does not list"

dump_globals() {
  pg_dumpall --globals-only --no-role-passwords --no-password >"$BUNDLE/globals.sql"
}
retry "$STAGE" dump_globals || fail "pg_dumpall --globals-only failed"
# Never ship an archive that silently lacks a part.
grep -q 'CREATE ROLE' "$BUNDLE/globals.sql" || fail "the globals dump has no roles"
[ "$(pg_restore --list "$BUNDLE/database.dump" | grep -c ' TABLE DATA ')" -gt 0 ] ||
  fail "the dump has no table data"

SERVER_VERSION=$(psql -XAtq --no-password -c 'SHOW server_version' 2>/dev/null) || SERVER_VERSION=unknown
MIGRATION=$(psql -XAtq --no-password -c "SELECT migration_name FROM _prisma_migrations
  WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY finished_at DESC LIMIT 1" \
  2>/dev/null) || MIGRATION=unknown

# --- redis (optional) -----------------------------------------------------------------------------
# A fresh RDB snapshot over the network (the replication handshake), validated before it is bundled.
STAGE=redis
REDIS_INCLUDED=false
if is_true "${BACKUP_REDIS_RDB:-false}"; then
  mkdir "$BUNDLE/redis" || fail "cannot create the Redis staging directory"
  fetch_rdb() {
    rm -f "$BUNDLE/redis/dump.rdb"
    low_priority redis-cli -h "${BACKUP_REDIS_HOST:-redis}" -p "${BACKUP_REDIS_PORT:-6379}" \
      --no-auth-warning --rdb "$BUNDLE/redis/dump.rdb" >/dev/null
  }
  retry "$STAGE" fetch_rdb || fail "could not fetch a Redis snapshot"
  redis-check-rdb "$BUNDLE/redis/dump.rdb" >/dev/null 2>&1 || fail "the Redis snapshot does not validate"
  REDIS_INCLUDED=true
fi

# Package versions of this image, so a restore can rebuild the same toolset.
if [ -r /usr/local/share/facilitu-backup/packages.txt ]; then
  cp /usr/local/share/facilitu-backup/packages.txt "$BUNDLE/image-packages.txt" ||
    fail "could not copy the package list"
fi

# --- manifest -------------------------------------------------------------------------------------
STAGE=manifest
cd "$BUNDLE" || fail "cannot enter the staging directory"
FILES_JSON=$(find . -type f | sed 's#^\./##' | sort | while IFS= read -r _f; do
  printf '    {"path":"%s","bytes":%s,"sha256":"%s"}\n' "$(json_escape "$_f")" \
    "$(stat -c %s "$_f")" "$(sha256sum "$_f" | cut -d ' ' -f 1)"
done | sed '$!s/$/,/') || fail "could not hash the staged files"
PG_DUMP_VERSION=$(pg_dump --version)
ZSTD_VERSION=$(zstd -V)
AGE_VERSION=$(age --version)
RCLONE_VERSION=$(rclone version 2>/dev/null | head -n 1)
REDIS_CLI_VERSION=$(redis-cli --version)
{
  printf '{\n'
  printf '  "format": 1,\n'
  printf '  "name": "%s",\n' "$NAME"
  printf '  "createdAt": "%s",\n' "$(date -u -d "@$NOW" +%Y-%m-%dT%H:%M:%SZ)"
  printf '  "database": "%s",\n' "$(json_escape "$PGDATABASE")"
  printf '  "serverVersion": "%s",\n' "$(json_escape "$SERVER_VERSION")"
  printf '  "lastMigration": "%s",\n' "$(json_escape "${MIGRATION:-none}")"
  printf '  "redisIncluded": %s,\n' "$REDIS_INCLUDED"
  printf '  "tools": {\n'
  printf '    "backupImage": "%s",\n' "$(json_escape "${FACILITU_BACKUP_VERSION:-dev}")"
  printf '    "pgDump": "%s",\n' "$(json_escape "$PG_DUMP_VERSION")"
  printf '    "zstd": "%s",\n' "$(json_escape "$ZSTD_VERSION")"
  printf '    "age": "%s",\n' "$(json_escape "$AGE_VERSION")"
  printf '    "rclone": "%s",\n' "$(json_escape "$RCLONE_VERSION")"
  printf '    "redisCli": "%s"\n' "$(json_escape "$REDIS_CLI_VERSION")"
  printf '  },\n'
  printf '  "files": [\n%s\n  ]\n' "$FILES_JSON"
  printf '}\n'
} >manifest.json || fail "could not write the manifest"
find . -type f | sed 's#^\./##' | sort | xargs sha256sum >"$RUN_DIR/SHA256SUMS" ||
  fail "could not write SHA256SUMS"
mv "$RUN_DIR/SHA256SUMS" SHA256SUMS || fail "could not write SHA256SUMS"
cd "$RUN_DIR" || fail "cannot leave the staging directory"

# --- compress and encrypt -------------------------------------------------------------------------
STAGE=encrypt
tar -C "$RUN_DIR" -cf - "$NAME" | low_priority zstd -q -T0 "-$ZSTD_LEVEL" |
  age --encrypt -R "$RECIPIENTS" -o "$ARCHIVE" || fail "compress or encrypt failed"
# The plaintext is gone before anything leaves the host.
rm -rf "$BUNDLE"
ARCHIVE_BYTES=$(stat -c %s "$ARCHIVE")
ARCHIVE_SHA=$(sha256sum "$ARCHIVE" | cut -d ' ' -f 1)
log "archive $FILE: $ARCHIVE_BYTES bytes, sha256 $ARCHIVE_SHA"

# --- guardrails -----------------------------------------------------------------------------------
STAGE=guardrail
DUE=1
IS_WEEKLY=false
IS_MONTHLY=false
if [ "$WEEKLY_DAY" -ne 0 ] && [ "$(date -u -d "@$NOW" +%u)" -eq "$WEEKLY_DAY" ]; then
  IS_WEEKLY=true
  DUE=$((DUE + 1))
fi
if [ "$MONTHLY_DAY" -ne 0 ] && [ "$(date -u -d "@$NOW" +%d | sed 's/^0//')" -eq "$MONTHLY_DAY" ]; then
  IS_MONTHLY=true
  DUE=$((DUE + 1))
fi
if [ "$MAX_ARCHIVE_BYTES" -gt 0 ] && [ "$ARCHIVE_BYTES" -gt "$MAX_ARCHIVE_BYTES" ]; then
  fail "the archive is larger than BACKUP_MAX_ARCHIVE_BYTES; nothing was uploaded"
fi
if [ "$WARN_ARCHIVE_BYTES" -gt 0 ] && [ "$ARCHIVE_BYTES" -gt "$WARN_ARCHIVE_BYTES" ]; then
  log "warning: the archive is larger than BACKUP_WARN_ARCHIVE_BYTES ($WARN_ARCHIVE_BYTES)"
fi
if [ "$MAX_TARGET_BYTES" -gt 0 ]; then
  # Measured over the whole bucket or directory, so services sharing it share one budget.
  USED=$(target_bytes)
  if [ -z "$USED" ]; then
    if [ "${BACKUP_TARGET:-s3}" = local ] && [ ! -e "$REMOTE_ROOT" ]; then
      USED=0
    else
      fail "cannot measure the target's usage for BACKUP_MAX_TARGET_BYTES"
    fi
  fi
  if [ $((USED + DUE * ARCHIVE_BYTES)) -gt "$MAX_TARGET_BYTES" ]; then
    fail "the target would exceed BACKUP_MAX_TARGET_BYTES; nothing was uploaded"
  fi
  log "target usage $USED bytes before this run"
fi

# --- upload and verify ----------------------------------------------------------------------------
STAGE=upload
# Every attempt re-checks the object it wrote against the local ciphertext's size and SHA-256 (the
# same ciphertext across retries); an object that merely exists is never taken as verified. Only
# then is the marker written, and restore latest and prune consider only archives with one.
upload_daily() {
  UNVERIFIED="$REMOTE/daily/$FILE"
  # --immutable never overwrites an existing object with different content.
  low_priority rclone copyto --immutable "$ARCHIVE" "$REMOTE/daily/$FILE" &&
    verify_remote "$REMOTE/daily/$FILE" "$ARCHIVE_BYTES" "$ARCHIVE_SHA" &&
    write_marker "$REMOTE/daily" "$FILE" "$ARCHIVE_SHA" &&
    UNVERIFIED=
}
retry "$STAGE" upload_daily || fail "upload or verification of the daily copy failed"
TIERS=daily

# copy_tier TIER: weekly and monthly copy the local ciphertext like the daily one.
copy_tier() {
  UNVERIFIED="$REMOTE/$1/$FILE"
  low_priority rclone copyto --immutable "$ARCHIVE" "$REMOTE/$1/$FILE" &&
    verify_remote "$REMOTE/$1/$FILE" "$ARCHIVE_BYTES" "$ARCHIVE_SHA" &&
    write_marker "$REMOTE/$1" "$FILE" "$ARCHIVE_SHA" &&
    UNVERIFIED=
}
if $IS_WEEKLY; then
  retry "$STAGE" copy_tier weekly || fail "upload or verification of the weekly copy failed"
  TIERS="$TIERS weekly"
fi
if $IS_MONTHLY; then
  retry "$STAGE" copy_tier monthly || fail "upload or verification of the monthly copy failed"
  TIERS="$TIERS monthly"
fi
rm -f "$ARCHIVE"

# --- prune (optional) -----------------------------------------------------------------------------
STAGE=prune
if is_true "${BACKUP_PRUNE:-false}"; then
  # shellcheck source=deploy/backup/lib/prune.sh
  . "$LIB_DIR/prune.sh"
  prune_all || fail "pruning old archives failed"
fi

ELAPSED=$(($(date -u +%s) - STARTED))
log "backup $NAME done in ${ELAPSED}s ($TIERS)"
hc_ping "" "$FILE $ARCHIVE_BYTES bytes in ${ELAPSED}s ($TIERS)"
