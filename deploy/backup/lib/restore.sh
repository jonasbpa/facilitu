# shellcheck shell=busybox
# Downloads one archive, decrypts it with an age identity given at run time, verifies the manifest
# checksums and restores the dump into a database.
set -u
set -o pipefail

LIB_DIR=${LIB_DIR:-/usr/local/lib/facilitu-backup}
# shellcheck source=deploy/backup/lib/common.sh
. "$LIB_DIR/common.sh"

usage() {
  cat >&2 <<'EOF'
Usage: facilitu-backup restore [options] ARCHIVE

ARCHIVE is "latest" (newest daily archive), a key such as daily/facilitu-20261208T053500Z.tar.zst.age,
or the path of an archive file inside the container.

Options:
  --identity FILE     age identity (private key) file; required. Mount it read-only for this run only.
  --target-db NAME    database to restore into; created when missing.
  --force             restore into a database that already has tables (pg_restore --clean).
  --with-globals      apply the archived roles and grants first (for a fresh server).
  --no-owner          do not restore object ownership (when the owner role differs).
  --verify-only       download, decrypt and check checksums, then stop.
  --redis-rdb-out F   also write the archived Redis snapshot (plaintext) to F.
EOF
  exit 2
}

IDENTITY=
TARGET_DB=
FORCE=false
WITH_GLOBALS=false
NO_OWNER=false
VERIFY_ONLY=false
REDIS_OUT=
ARCHIVE_ARG=
while [ $# -gt 0 ]; do
  case "$1" in
    --identity) IDENTITY=${2:-} && shift ;;
    --target-db) TARGET_DB=${2:-} && shift ;;
    --force) FORCE=true ;;
    --with-globals) WITH_GLOBALS=true ;;
    --no-owner) NO_OWNER=true ;;
    --verify-only) VERIFY_ONLY=true ;;
    --redis-rdb-out) REDIS_OUT=${2:-} && shift ;;
    -h | --help) usage ;;
    -*) log "unknown option $1" && usage ;;
    *)
      [ -z "$ARCHIVE_ARG" ] || usage
      ARCHIVE_ARG=$1
      ;;
  esac
  shift
done
[ -n "$ARCHIVE_ARG" ] || usage
[ -n "$IDENTITY" ] || die "--identity is required (the private age key is never stored in the image)"
[ -r "$IDENTITY" ] || die "cannot read the identity file"
if ! $VERIFY_ONLY; then
  [ -n "$TARGET_DB" ] || die "--target-db is required (or use --verify-only)"
  case "$TARGET_DB" in
    *[!A-Za-z0-9_]* | [0-9]*) die "--target-db must be letters, digits and underscores" ;;
  esac
fi

load_secrets
trap remove_run_dir EXIT
trap 'exit 130' INT TERM
make_run_dir
ARCHIVE="$RUN_DIR/archive$ARCHIVE_SUFFIX"

# --- fetch ----------------------------------------------------------------------------------------
case "$ARCHIVE_ARG" in
  /*)
    [ -r "$ARCHIVE_ARG" ] || die "cannot read $ARCHIVE_ARG"
    cp "$ARCHIVE_ARG" "$ARCHIVE" || die "cannot copy $ARCHIVE_ARG"
    ;;
  *)
    setup_remote
    KEY=$ARCHIVE_ARG
    if [ "$KEY" = latest ]; then
      LATEST=$(rclone lsf --files-only --include "$ARCHIVE_GLOB" "$REMOTE/daily" | sort | tail -n 1) ||
        die "cannot list $REMOTE/daily"
      [ -n "$LATEST" ] || die "no archive under daily/"
      KEY="daily/$LATEST"
    fi
    case "$KEY" in
      *..* | /*) die "invalid archive key" ;;
    esac
    log "downloading $KEY"
    rclone copyto "$REMOTE/$KEY" "$ARCHIVE" || die "download of $KEY failed"
    ;;
esac
log "archive sha256 $(sha256sum "$ARCHIVE" | cut -d ' ' -f 1)"

# --- decrypt and verify ---------------------------------------------------------------------------
# age authenticates the ciphertext: a corrupted or truncated archive fails here.
mkdir "$RUN_DIR/x" || die "cannot create the extract directory"
age --decrypt -i "$IDENTITY" "$ARCHIVE" | zstd -q -d -c | tar -C "$RUN_DIR/x" -xf - ||
  die "decryption failed (wrong identity or damaged archive)"
rm -f "$ARCHIVE"
set -- "$RUN_DIR"/x/"${ARCHIVE_PREFIX}"-*
[ $# -eq 1 ] && [ -d "$1" ] || die "unexpected archive layout"
BUNDLE=$1
for _f in manifest.json SHA256SUMS database.dump globals.sql; do
  [ -f "$BUNDLE/$_f" ] || die "the archive has no $_f"
done
(cd "$BUNDLE" && sha256sum -c -s SHA256SUMS) || die "checksum verification failed"
# Every file must be covered by SHA256SUMS.
_listed=$(sed 's/^[0-9a-f]*  //' "$BUNDLE/SHA256SUMS" | sort)
_present=$(cd "$BUNDLE" && find . -type f ! -name SHA256SUMS | sed 's#^\./##' | sort)
[ "$_listed" = "$_present" ] || die "the archive holds files missing from SHA256SUMS"
pg_restore --list "$BUNDLE/database.dump" >/dev/null || die "the dump does not list"
log "checksums verified; manifest:"
cat "$BUNDLE/manifest.json" >&2

if [ -n "$REDIS_OUT" ]; then
  [ -f "$BUNDLE/redis/dump.rdb" ] || die "the archive has no Redis snapshot"
  redis-check-rdb "$BUNDLE/redis/dump.rdb" >/dev/null 2>&1 || die "the Redis snapshot does not validate"
  (umask 077 && cp "$BUNDLE/redis/dump.rdb" "$REDIS_OUT") || die "cannot write $REDIS_OUT"
  log "Redis snapshot written to $REDIS_OUT"
fi

if $VERIFY_ONLY; then
  log "verify-only: archive is intact, nothing restored"
  exit 0
fi

# --- restore --------------------------------------------------------------------------------------
MAINT_DB=${BACKUP_PG_MAINTENANCE_DB:-postgres}
psql_maint() {
  psql -X -A -t -q --no-password -v ON_ERROR_STOP=1 -v db="$TARGET_DB" -d "$MAINT_DB"
}

if $WITH_GLOBALS; then
  # Roles that already exist report an error and are kept as they are.
  log "applying archived roles and grants (errors for existing roles are expected)"
  psql -X -q --no-password -d "$MAINT_DB" -f "$BUNDLE/globals.sql" >/dev/null ||
    die "applying globals failed"
fi

EXISTS=$(echo "SELECT 1 FROM pg_database WHERE datname = :'db';" | psql_maint) ||
  die "cannot connect to the server"
CLEAN=
if [ "$EXISTS" = 1 ]; then
  TABLES=$(psql -X -A -t -q --no-password -d "$TARGET_DB" -c "SELECT count(*) FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_toast%'") || die "cannot inspect $TARGET_DB"
  if [ "$TABLES" -gt 0 ]; then
    $FORCE || die "$TARGET_DB already has $TABLES relations; refusing without --force"
    log "warning: --force: replacing the objects in $TARGET_DB"
    CLEAN="--clean --if-exists"
  fi
else
  log "creating database $TARGET_DB"
  echo 'CREATE DATABASE :"db" TEMPLATE template0;' | psql_maint >/dev/null ||
    die "cannot create $TARGET_DB"
fi

OWNER_FLAG=
if $NO_OWNER; then
  OWNER_FLAG=--no-owner
fi
log "restoring into $TARGET_DB"
# shellcheck disable=SC2086 # CLEAN and OWNER_FLAG are intentionally split or empty
pg_restore --exit-on-error --single-transaction --no-password $CLEAN $OWNER_FLAG \
  -d "$TARGET_DB" "$BUNDLE/database.dump" || die "pg_restore failed and was rolled back"
psql -X -q --no-password -d "$TARGET_DB" -c 'ANALYZE' >/dev/null || log "warning: ANALYZE failed"
log "restore into $TARGET_DB finished"
