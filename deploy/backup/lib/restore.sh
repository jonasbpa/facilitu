# shellcheck shell=busybox
# Downloads one archive, decrypts it with an age identity given at run time, verifies it and only
# then writes anything outside the private tmpfs: roles, the database, the Redis snapshot.
set -u
set -o pipefail

LIB_DIR=${LIB_DIR:-/usr/local/lib/facilitu-backup}
# shellcheck source=deploy/backup/lib/common.sh
. "$LIB_DIR/common.sh"

usage() {
  cat >&2 <<'EOF'
Usage: facilitu-backup restore [options] ARCHIVE

ARCHIVE is "latest" (newest verified daily archive), a key such as
daily/facilitu-20261208T053500Z-1a2b3c4d.tar.zst.age, or the path of an archive file inside the
container.

Options:
  --identity FILE     age identity (private key) file; required. Mount it read-only for this run only.
  --expected-sha256 H the archive's SHA-256 from the monitor's success ping (Healthchecks.io log);
                      required to change a database, so only an archive this service reported is
                      restored. With "latest", picks the newest verified archive with that digest.
  --target-db NAME    database to restore into; created when missing.
  --force             replace a database that already has tables: restore into a new database,
                      then swap names; the old one is kept as NAME_before_<time>.
  --with-globals      create the archived roles and memberships first (for a fresh server).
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
TRUSTED_SHA=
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
    --expected-sha256) TRUSTED_SHA=${2:-} && shift ;;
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
    *[!a-z0-9_]* | [0-9]*) die "--target-db must be lowercase letters, digits and underscores" ;;
  esac
  # Room for the _before_<time> suffix within PostgreSQL's 63-byte names.
  [ "${#TARGET_DB}" -le 40 ] || die "--target-db must be at most 40 characters"
fi
if [ -n "$TRUSTED_SHA" ]; then
  printf '%s\n' "$TRUSTED_SHA" | grep -Eqx '[0-9a-f]{64}' ||
    die "--expected-sha256 must be 64 lowercase hex digits"
elif ! $VERIFY_ONLY; then
  # Anyone with the public key and write access to the storage can place an archive with a
  # matching marker. The digest from the monitor's log is the record kept apart from the storage.
  die "--expected-sha256 is required to restore into a database: take it from the success ping in the monitor's log"
fi
if [ -n "$REDIS_OUT" ]; then
  [ ! -e "$REDIS_OUT" ] || die "$REDIS_OUT already exists"
  [ -d "$(dirname "$REDIS_OUT")" ] && [ -w "$(dirname "$REDIS_OUT")" ] ||
    die "the directory of $REDIS_OUT is missing or not writable"
fi

load_secrets
trap remove_run_dir EXIT
trap 'exit 130' INT TERM
make_run_dir
ARCHIVE="$RUN_DIR/archive$ARCHIVE_SUFFIX"

# --- fetch ----------------------------------------------------------------------------------------
# fetch_key KEY: downloads KEY and checks it against its marker (when it has a valid one) and the
# trusted digest (when given). Returns 1, with the reason logged, when either does not match.
fetch_key() {
  _marker=$(read_marker "$REMOTE/${1%/*}" "${1#*/}")
  rm -f "$ARCHIVE"
  log "downloading $1"
  rclone copyto "$REMOTE/$1" "$ARCHIVE" 2>/dev/null || {
    log "cannot download $1"
    return 1
  }
  _actual=$(sha256sum "$ARCHIVE" | cut -d ' ' -f 1)
  if [ -n "$_marker" ] && [ "$_marker" != "$_actual" ]; then
    log "$1 does not match its verification marker"
    return 1
  fi
  if [ -n "$TRUSTED_SHA" ] && [ "$TRUSTED_SHA" != "$_actual" ]; then
    log "$1 does not match --expected-sha256"
    return 1
  fi
  [ -n "$_marker" ] || log "warning: $1 has no valid verification marker"
  unset _marker _actual
}

case "$ARCHIVE_ARG" in
  /*)
    [ -r "$ARCHIVE_ARG" ] || die "cannot read $ARCHIVE_ARG"
    cp "$ARCHIVE_ARG" "$ARCHIVE" || die "cannot copy $ARCHIVE_ARG"
    if [ -n "$TRUSTED_SHA" ] && [ "$(sha256sum "$ARCHIVE" | cut -d ' ' -f 1)" != "$TRUSTED_SHA" ]; then
      die "the archive does not match --expected-sha256"
    fi
    ;;
  latest)
    setup_remote
    list_tier daily "$RUN_DIR/daily" || die "cannot list the daily archives"
    # Newest first, only archives with their marker beside them; one that is missing, damaged or
    # does not match falls back to the next older one.
    FOUND=
    for _name in $(verified_names "$RUN_DIR/daily"); do
      if [ -n "$TRUSTED_SHA" ] && [ "$(read_marker "$REMOTE/daily" "$_name")" != "$TRUSTED_SHA" ]; then
        continue
      fi
      if fetch_key "daily/$_name"; then
        FOUND=daily/$_name
        break
      fi
    done
    [ -n "$FOUND" ] || die "no verified daily archive could be downloaded${TRUSTED_SHA:+ with that digest}"
    ;;
  *)
    setup_remote
    case "$ARCHIVE_ARG" in
      daily/* | weekly/* | monthly/*) ;;
      *) die "the archive key must start with daily/, weekly/ or monthly/" ;;
    esac
    printf '%s\n' "${ARCHIVE_ARG#*/}" | grep -Eq "$ARCHIVE_NAME_RE" ||
      die "not an archive name: $ARCHIVE_ARG"
    fetch_key "$ARCHIVE_ARG" || die "$ARCHIVE_ARG failed its checks"
    ;;
esac
log "archive sha256 $(sha256sum "$ARCHIVE" | cut -d ' ' -f 1)"

# --- decrypt and verify, all inside the private tmpfs ---------------------------------------------
# age authenticates the ciphertext for the identity, but anyone with the public key can write an
# archive, so the member list is checked before anything is extracted: one top-level directory,
# regular files and directories only, plain names.
decrypted() {
  age --decrypt -i "$IDENTITY" "$ARCHIVE" | zstd -q -d -c
}
decrypted | tar -tvf - >"$RUN_DIR/members" || die "decryption failed (wrong identity or damaged archive)"
awk '{ print substr($0, 1, 1) }' "$RUN_DIR/members" | grep -qv '^[-d]$' &&
  die "the archive holds links or special files"
decrypted | tar -tf - >"$RUN_DIR/names" || die "decryption failed"
grep -Evq "^${ARCHIVE_PREFIX}-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}(/[A-Za-z0-9_-][A-Za-z0-9._-]*)*/?\$" "$RUN_DIR/names" &&
  die "the archive holds unexpected paths"
mkdir "$RUN_DIR/x" || die "cannot create the extract directory"
decrypted | tar -C "$RUN_DIR/x" -xf - || die "extraction failed"
rm -f "$ARCHIVE"
set -- "$RUN_DIR"/x/"${ARCHIVE_PREFIX}"-*
[ $# -eq 1 ] && [ -d "$1" ] || die "unexpected archive layout"
BUNDLE=$1
for _f in manifest.json SHA256SUMS database.dump globals.sql; do
  [ -f "$BUNDLE/$_f" ] || die "the archive has no $_f"
done
(cd "$BUNDLE" && sha256sum -c -s SHA256SUMS) || die "checksum verification failed"
# Every file must be covered by SHA256SUMS, and every listed file present.
_listed=$(sed 's/^[0-9a-f]*  //' "$BUNDLE/SHA256SUMS" | sort)
_present=$(cd "$BUNDLE" && find . -type f ! -name SHA256SUMS | sed 's#^\./##' | sort)
[ "$_listed" = "$_present" ] || die "the archive's files do not match SHA256SUMS"
pg_restore --list "$BUNDLE/database.dump" >/dev/null || die "the dump does not list"
if [ -f "$BUNDLE/redis/dump.rdb" ]; then
  redis-check-rdb "$BUNDLE/redis/dump.rdb" >/dev/null 2>&1 || die "the Redis snapshot does not validate"
fi
log "checksums verified; manifest:"
cat "$BUNDLE/manifest.json" >&2

# The Redis snapshot is staged next to its destination before any database change and published
# with a rename at the end, so a failed export never follows a database that was already swapped.
REDIS_STAGED=
if [ -n "$REDIS_OUT" ]; then
  [ -f "$BUNDLE/redis/dump.rdb" ] || die "the archive has no Redis snapshot"
  REDIS_STAGED="$REDIS_OUT.partial.$$"
  (umask 077 && cp "$BUNDLE/redis/dump.rdb" "$REDIS_STAGED") || {
    rm -f "$REDIS_STAGED"
    die "cannot write next to $REDIS_OUT"
  }
fi
cleanup_restore() {
  [ -n "$REDIS_STAGED" ] && rm -f "$REDIS_STAGED"
  remove_run_dir
}
trap cleanup_restore EXIT
publish_redis() {
  [ -n "$REDIS_STAGED" ] || return 0
  mv "$REDIS_STAGED" "$REDIS_OUT" || die "cannot rename the staged Redis snapshot to $REDIS_OUT"
  REDIS_STAGED=
  log "Redis snapshot written to $REDIS_OUT"
}

if $VERIFY_ONLY; then
  publish_redis
  log "verify-only: archive is intact, nothing restored"
  exit 0
fi

# --- restore --------------------------------------------------------------------------------------
MAINT_DB=${BACKUP_PG_MAINTENANCE_DB:-postgres}
psql_maint() {
  psql -X -A -t -q --no-password -v ON_ERROR_STOP=1 -d "$MAINT_DB" "$@"
}

db_exists() {
  [ "$(echo "SELECT 1 FROM pg_database WHERE datname = :'db';" | psql_maint -v db="$1")" = 1 ]
}
create_db() {
  echo 'CREATE DATABASE :"db" TEMPLATE template0;' | psql_maint -v db="$1" >/dev/null
}
drop_db() {
  echo 'DROP DATABASE IF EXISTS :"db";' | psql_maint -v db="$1" >/dev/null
}

OWNER_FLAG=
if $NO_OWNER; then
  OWNER_FLAG=--no-owner
fi
# restore_into DB: one transaction; a failure leaves DB without partial data.
restore_into() {
  # shellcheck disable=SC2086 # OWNER_FLAG is intentionally empty or one word
  pg_restore --exit-on-error --single-transaction --no-password $OWNER_FLAG -d "$1" \
    "$BUNDLE/database.dump"
}

INTO=$TARGET_DB
SWAP=false
if db_exists "$TARGET_DB"; then
  TABLES=$(psql -X -A -t -q --no-password -d "$TARGET_DB" -c "SELECT count(*) FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_toast%'") || die "cannot inspect $TARGET_DB"
  if [ "$TABLES" -gt 0 ]; then
    $FORCE || die "$TARGET_DB already has $TABLES relations; refusing without --force"
    # Restore beside it and swap names only once the restore succeeded, keeping the old database.
    INTO="${TARGET_DB}_restoring"
    SWAP=true
    db_exists "$INTO" && die "$INTO exists from an earlier attempt; drop it first"
  fi
fi

# Cluster-wide changes only after the target passed its checks, in one transaction that stops on
# the first error.
if $WITH_GLOBALS; then
  # Roles that already exist keep their attributes (the server's bootstrap role among them), and
  # memberships are granted by the restoring role instead of the original grantor, which may not
  # exist or lack ADMIN on a server set up with a different bootstrap role. Passwords are not in
  # the archive: set them from your password manager afterwards.
  psql_maint -c 'SELECT rolname FROM pg_roles' >"$RUN_DIR/roles" || die "cannot list roles"
  awk '
    function unquote(s) { if (s ~ /^".*"$/) { s = substr(s, 2, length(s) - 2); gsub(/""/, "\"", s) } return s }
    FNR == NR { existing[$0] = 1; next }
    /^CREATE ROLE / {
      name = $0; sub(/^CREATE ROLE /, "", name); sub(/;$/, "", name)
      if (unquote(name) in existing) next
      created[unquote(name)] = 1
      print; next
    }
    /^ALTER ROLE / {
      name = $0; sub(/^ALTER ROLE /, "", name)
      if (name ~ /^"/) { match(name, /^"([^"]|"")*"/); name = substr(name, 1, RLENGTH) } else { sub(/ .*/, "", name) }
      if (!(unquote(name) in created)) next
      print; next
    }
    # Tablespaces need their directories on this server and cannot be created in a transaction;
    # they are reported and left to the operator (Facilitu itself uses none).
    /TABLESPACE/ { print "-- skipped: " $0; skipped++; next }
    { sub(/ GRANTED BY [^;]*;$/, ";"); print }
    END { if (skipped) print skipped > "/dev/stderr" }
  ' "$RUN_DIR/roles" "$BUNDLE/globals.sql" >"$RUN_DIR/globals.sql" 2>"$RUN_DIR/globals.skipped" ||
    die "cannot prepare the globals"
  if [ -s "$RUN_DIR/globals.skipped" ]; then
    log "warning: the archive defines tablespaces; they were not created (recreate them by hand)"
  fi
  log "creating archived roles and memberships"
  psql -X -q --no-password -v ON_ERROR_STOP=1 -1 -d "$MAINT_DB" -f "$RUN_DIR/globals.sql" >/dev/null ||
    die "applying globals failed; nothing was changed"
fi

CREATED=false
if [ "$INTO" != "$TARGET_DB" ] || ! db_exists "$TARGET_DB"; then
  log "creating database $INTO"
  create_db "$INTO" || die "cannot create $INTO"
  CREATED=true
fi

# database_properties DB: the source database's own settings and grants (ALTER DATABASE ... SET,
# GRANT/REVOKE ... ON DATABASE), which pg_restore applies only with --create, rewritten for DB.
database_properties() {
  _src=$(sed -n 's/^  "database": "\([a-z_][a-z0-9_]*\)",$/\1/p' "$BUNDLE/manifest.json")
  if [ -z "$_src" ]; then
    log "warning: the archived database name is not a plain identifier; database settings and grants were not restored"
    return 0
  fi
  pg_restore --create --list "$BUNDLE/database.dump" |
    grep -E '; [0-9]+ [0-9]+ (ACL - DATABASE|DATABASE PROPERTIES) ' >"$RUN_DIR/dbprops.list"
  [ -s "$RUN_DIR/dbprops.list" ] || return 0
  # --create also emits CREATE DATABASE and the owner; keep only the settings and grants, which
  # are single-line statements, and point them at DB.
  pg_restore --create -L "$RUN_DIR/dbprops.list" -f - "$BUNDLE/database.dump" >"$RUN_DIR/dbprops.raw" ||
    return 1
  grep -E "^(ALTER DATABASE $_src (SET|RESET) |ALTER ROLE .* IN DATABASE $_src |(GRANT|REVOKE) .* ON DATABASE $_src )" \
    "$RUN_DIR/dbprops.raw" |
    sed -E "s/DATABASE $_src( |;)/DATABASE \"$1\"\\1/" >"$RUN_DIR/dbprops.sql"
  [ -s "$RUN_DIR/dbprops.sql" ] || return 0
  psql -X -q --no-password -v ON_ERROR_STOP=1 -1 -d "$MAINT_DB" -f "$RUN_DIR/dbprops.sql" >/dev/null
}

log "restoring into $INTO"
if ! restore_into "$INTO" || ! database_properties "$INTO"; then
  $CREATED && drop_db "$INTO"
  die "the restore failed and was rolled back; $TARGET_DB is unchanged (roles created by --with-globals stay)"
fi

if $SWAP; then
  OLD="${TARGET_DB}_before_$(date -u +%Y%m%dT%H%M%SZ | tr 'TZ' 'tz')"
  # Both renames in one transaction; fails while anything is connected to the old database.
  printf '%s\n' 'ALTER DATABASE :"target" RENAME TO :"old";' 'ALTER DATABASE :"into" RENAME TO :"target";' |
    psql -X -q --no-password -v ON_ERROR_STOP=1 -1 -d "$MAINT_DB" -v target="$TARGET_DB" -v old="$OLD" \
      -v into="$INTO" >/dev/null ||
    die "restored into $INTO, but could not swap it in; stop the app (it is still connected to $TARGET_DB) and run in one transaction: BEGIN; ALTER DATABASE $TARGET_DB RENAME TO $OLD; ALTER DATABASE $INTO RENAME TO $TARGET_DB; COMMIT;${REDIS_STAGED:+ The Redis snapshot is staged at $REDIS_STAGED.}"
  log "the previous $TARGET_DB was kept as $OLD; drop it once the restore is confirmed"
fi
psql -X -q --no-password -d "$TARGET_DB" -c 'ANALYZE' >/dev/null || log "warning: ANALYZE failed"

publish_redis
log "restore into $TARGET_DB finished"
