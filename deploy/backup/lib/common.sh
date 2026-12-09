# shellcheck shell=busybox
# Shared helpers for the backup, restore and schedule commands. Sourced, never executed.
#
# Secrets come from the environment or from <NAME>_FILE. Nothing here prints them, passes them on
# a command line or sends them in an alert.

WORK=${BACKUP_WORK_DIR:-/work}
SERVICE_NAME=${BACKUP_SERVICE_NAME:-facilitu-backup}
ARCHIVE_PREFIX=facilitu
ARCHIVE_SUFFIX=.tar.zst.age
# Written next to an archive only after its upload has been read back and matched; holds
# "<sha256>  <file>". Only an archive with a valid marker beside it counts as a verified copy.
MARKER_SUFFIX=.sha256
# Names carry the UTC time plus 8 random hex digits, so two runs never pick the same key.
# shellcheck disable=SC2034 # used by the scripts that source this file
{
  # rclone filters that match exactly the names this service writes, never another service's
  # files in a shared prefix (for example app-20261208T053500Z.tar.zst.age or facilitu-old.tar).
  ARCHIVE_FILTER="${ARCHIVE_PREFIX}-{{[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}}}${ARCHIVE_SUFFIX}"
  MARKER_FILTER="${ARCHIVE_FILTER}${MARKER_SUFFIX}"
  ARCHIVE_NAME_RE="^${ARCHIVE_PREFIX}-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}\\.tar\\.zst\\.age\$"
  # Marks which instance owns a prefix, so two installations never share (and prune) one.
  OWNER_FILE=.facilitu-backup-owner
}
# Fail fast instead of hanging on an unreachable database.
export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-30}"

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

die() {
  log "error: $*"
  exit 1
}

# load_secret NAME: when NAME_FILE is set, read NAME from that file (one trailing newline dropped).
load_secret() {
  eval "_file=\${${1}_FILE:-}"
  # shellcheck disable=SC2154 # assigned by the eval above
  if [ -n "$_file" ]; then
    [ -r "$_file" ] || die "cannot read ${1}_FILE"
    _value=$(cat "$_file") || die "cannot read ${1}_FILE"
    export "$1=$_value"
    unset _value
  fi
  unset _file
}

load_secrets() {
  for _name in PGPASSWORD BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY AGE_RECIPIENTS \
    HC_PING_URL ALERT_WEBHOOK_URL REDISCLI_AUTH; do
    load_secret "$_name"
  done
  unset _name
}

is_true() {
  case "${1:-}" in
    1 | true | TRUE | True | yes | YES | on | ON) return 0 ;;
    *) return 1 ;;
  esac
}

is_uint() {
  case "${1:-}" in
    '' | *[!0-9]*) return 1 ;;
    *) return 0 ;;
  esac
}

# random_hex: 8 random hex digits.
random_hex() {
  od -An -N4 -tx1 /dev/urandom | tr -d ' \n'
}

# name_stamp NAME: the YYYYMMDDTHHMMSSZ part of an archive or marker name.
name_stamp() {
  printf '%s\n' "$1" | sed -n "s/^${ARCHIVE_PREFIX}-\\([0-9]\\{8\\}T[0-9]\\{6\\}Z\\)-.*/\\1/p"
}

# stamp_epoch STAMP: seconds since the epoch for a YYYYMMDDTHHMMSSZ stamp.
stamp_epoch() {
  date -u -d "$(printf '%s' "$1" |
    sed 's/^\(....\)\(..\)\(..\)T\(..\)\(..\)\(..\)Z$/\1-\2-\3 \4:\5:\6/')" +%s
}

# Plaintext dumps must never reach the container's writable layer or a disk volume, where they
# would outlive the run (SIGKILL skips cleanup). Refuses to stage anywhere but a tmpfs unless the
# operator accepts that with BACKUP_ALLOW_DISK_STAGING=true.
require_private_staging() {
  if awk -v d="$WORK" '$2 == d && $3 == "tmpfs" { found = 1 } END { exit !found }' /proc/mounts; then
    return 0
  fi
  is_true "${BACKUP_ALLOW_DISK_STAGING:-false}" && return 0
  die "$WORK is not a tmpfs; mount one (Compose does) or set BACKUP_ALLOW_DISK_STAGING=true"
}

# A private, per-process scratch directory in the tmpfs. Plaintext only ever lives under it.
make_run_dir() {
  umask 077
  [ -d "$WORK" ] && [ -w "$WORK" ] || die "work directory $WORK is missing or not writable"
  require_private_staging
  RUN_DIR=$(mktemp -d "$WORK/run.XXXXXX") || die "cannot create a directory in $WORK"
  export RCLONE_CONFIG="$RUN_DIR/rclone.conf"
  export RCLONE_CACHE_DIR="$RUN_DIR/rclone-cache"
  export RCLONE_LOG_LEVEL=ERROR RCLONE_STATS=0
  : >"$RCLONE_CONFIG"
}

remove_run_dir() {
  if [ -n "${RUN_DIR:-}" ] && [ -d "$RUN_DIR" ]; then
    rm -rf "$RUN_DIR"
  fi
}

LOCK_KEY=${BACKUP_LOCK_KEY:-7346510263}

# acquire_run_lock: a PostgreSQL advisory lock held by a background psql session until this
# process exits. Every backup container of the instance talks to the same database, so a
# scheduled run, a manual `exec ... run` and a one-off `run --rm` container never overlap. A
# killed run drops its connection and its lock; lock_check notices when the session is gone.
acquire_run_lock() {
  _fifo="$RUN_DIR/lock.fifo"
  mkfifo "$_fifo" || die "cannot create the lock pipe"
  { printf 'SELECT pg_try_advisory_lock(%s);\n' "$LOCK_KEY" && cat "$_fifo"; } |
    psql -XAtq --no-password -d "$PGDATABASE" >"$RUN_DIR/lock.out" 2>/dev/null &
  LOCK_PID=$!
  # The write end stays open (fd 8) for the life of this process; closing it ends the session.
  exec 8>"$_fifo"
  _waited=0
  while [ ! -s "$RUN_DIR/lock.out" ] && [ "$_waited" -lt $((PGCONNECT_TIMEOUT + 5)) ]; do
    sleep 1
    _waited=$((_waited + 1))
  done
  _got=$(head -n 1 "$RUN_DIR/lock.out")
  unset _fifo _waited
  case "$_got" in
    t) unset _got ;;
    f) die "another backup of this database is running" ;;
    *) die "cannot take the backup lock in PostgreSQL" ;;
  esac
}

# lock_check: the lock session is still connected and still holds the lock. Called before every
# step that writes to the target, so a run that lost its lock (session killed, server restart,
# idle timeout) stops before another run can overlap with it.
lock_check() {
  kill -0 "$LOCK_PID" 2>/dev/null || return 1
  _before=$(wc -l <"$RUN_DIR/lock.out")
  # Taking an advisory lock the session already holds succeeds; another session's would not.
  printf "SELECT 'held:' || pg_try_advisory_lock(%s);\n" "$LOCK_KEY" >&8 || return 1
  _waited=0
  while [ "$(wc -l <"$RUN_DIR/lock.out")" -le "$_before" ] && [ "$_waited" -lt 20 ]; do
    sleep 0.5
    _waited=$((_waited + 1))
  done
  _last=$(tail -n 1 "$RUN_DIR/lock.out")
  unset _before _waited
  [ "$_last" = held:true ]
}

# Points REMOTE at the configured target and REMOTE_ROOT at the whole bucket or directory (for the
# usage guardrail). rclone reads the S3 settings from RCLONE_CONFIG_TARGET_* variables, so keys
# never appear in a command line or a config file.
setup_remote() {
  case "${BACKUP_TARGET:-s3}" in
    s3)
      [ -n "${BACKUP_S3_BUCKET:-}" ] || die "BACKUP_S3_BUCKET is required for BACKUP_TARGET=s3"
      [ -n "${BACKUP_S3_ENDPOINT:-}" ] || die "BACKUP_S3_ENDPOINT is required for BACKUP_TARGET=s3"
      [ -n "${BACKUP_S3_ACCESS_KEY_ID:-}" ] || die "BACKUP_S3_ACCESS_KEY_ID is required"
      [ -n "${BACKUP_S3_SECRET_ACCESS_KEY:-}" ] || die "BACKUP_S3_SECRET_ACCESS_KEY is required"
      export RCLONE_CONFIG_TARGET_TYPE=s3
      export RCLONE_CONFIG_TARGET_PROVIDER="${BACKUP_S3_PROVIDER:-Other}"
      export RCLONE_CONFIG_TARGET_ENV_AUTH=false
      export RCLONE_CONFIG_TARGET_ENDPOINT="$BACKUP_S3_ENDPOINT"
      export RCLONE_CONFIG_TARGET_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID"
      export RCLONE_CONFIG_TARGET_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY"
      # The bucket must exist: a bucket-scoped token cannot create or list buckets.
      export RCLONE_CONFIG_TARGET_NO_CHECK_BUCKET=true
      if [ -n "${BACKUP_S3_REGION:-}" ]; then
        export RCLONE_CONFIG_TARGET_REGION="$BACKUP_S3_REGION"
      fi
      REMOTE="target:${BACKUP_S3_BUCKET}"
      ;;
    local)
      REMOTE=${BACKUP_LOCAL_DIR:-/backups}
      case "$REMOTE" in
        /*) ;;
        *) die "BACKUP_LOCAL_DIR must be an absolute path" ;;
      esac
      ;;
    *) die "BACKUP_TARGET must be s3 or local" ;;
  esac
  REMOTE_ROOT=$REMOTE
  # Optional key prefix, so several services can share one bucket: <prefix>/daily/...
  _prefix=$(printf '%s' "${BACKUP_PREFIX:-}" | sed 's#^/*##; s#/*$##')
  case "$_prefix" in
    *..* | *[!A-Za-z0-9._/-]*) die "BACKUP_PREFIX may hold only letters, digits, . _ - and /" ;;
  esac
  REMOTE="${REMOTE}${_prefix:+/$_prefix}"
  unset _prefix
}

# list_tier TIER OUT: names of this service's archives and markers directly in TIER, one per line.
# Returns 1 when the target cannot be listed; a tier that was never written is empty.
list_tier() {
  if ! rclone lsf --files-only --max-depth 1 --include "$ARCHIVE_FILTER" --include "$MARKER_FILTER" \
    "$REMOTE/$1" >"$2" 2>"$2.err"; then
    grep -qi 'directory not found' "$2.err" || return 1
    : >"$2"
  fi
}

# verified_names LISTING: archive names from a list_tier listing that have their marker beside
# them, newest first. An orphan marker (its archive gone) or an archive without one is skipped.
verified_names() {
  grep -E "$ARCHIVE_NAME_RE" "$1" | while IFS= read -r _n; do
    grep -qxF "$_n$MARKER_SUFFIX" "$1" && printf '%s\n' "$_n"
  done | sort -r
}

# read_marker DIR NAME: prints the SHA-256 a marker records, only if it is exactly
# "<64 hex>  NAME"; prints nothing for a missing, empty or malformed marker.
read_marker() {
  rclone cat "$1/$2$MARKER_SUFFIX" 2>/dev/null | head -c 200 |
    sed -n "1{/^[0-9a-f]\\{64\\}  $(printf '%s' "$2" | sed 's/\./\\./g')\$/s/  .*//p}"
}

# remote_exists PATH: the object exists.
remote_exists() {
  [ -n "$(rclone lsf --files-only "$1" 2>/dev/null | head -n 1)" ]
}

# remote_size PATH: prints the size in bytes of one remote object, or nothing.
remote_size() {
  rclone lsf --files-only --format s "$1" 2>/dev/null | head -n 1
}

# target_bytes: total bytes stored under REMOTE_ROOT (every prefix of a shared bucket).
target_bytes() {
  rclone size --json "$REMOTE_ROOT" 2>/dev/null | sed -n 's/.*"bytes":\([0-9]*\).*/\1/p'
}

# verify_remote PATH SIZE SHA256: the object must exist with this size and, unless
# BACKUP_VERIFY=size, read back to this checksum. An existing object is never taken as proof.
verify_remote() {
  _size=$(remote_size "$1")
  if [ "$_size" != "$2" ]; then
    log "size check failed for $1 (expected $2 bytes, found ${_size:-nothing})"
    return 1
  fi
  if [ "${BACKUP_VERIFY:-download}" != size ]; then
    _sum=$(rclone cat "$1" | sha256sum | cut -d ' ' -f 1)
    if [ "$_sum" != "$3" ]; then
      log "checksum check failed for $1"
      return 1
    fi
  fi
  unset _size _sum
}

# discard_unverified PATH: deletes an object this run created, unless a marker exists for it (an
# earlier attempt may have verified it and lost the reply). Best effort.
discard_unverified() {
  remote_exists "$1$MARKER_SUFFIX" && return 0
  rclone deletefile "$1" 2>/dev/null || true
}

# write_marker DIR FILE SHA256: records a verified archive. An existing matching marker (a retry
# after a write whose reply was lost) is accepted as is; a different one is a conflict and never
# overwritten, which also keeps working under bucket locks. Returns 2 on a conflict.
write_marker() {
  _have=$(read_marker "$1" "$2")
  if [ -n "$_have" ]; then
    [ "$_have" = "$3" ] && return 0
    log "a different verification marker already exists for $1/$2"
    return 2
  fi
  if remote_exists "$1/$2$MARKER_SUFFIX"; then
    log "an unreadable verification marker already exists for $1/$2"
    return 2
  fi
  printf '%s  %s\n' "$3" "$2" | rclone rcat "$1/$2$MARKER_SUFFIX" || true
  # Read back even after an error: the write may have committed although its reply was lost.
  for _try in 1 2 3; do
    [ "$(read_marker "$1" "$2")" = "$3" ] && return 0
    sleep 2
  done
  return 1
}

# instance_id: identifies this database cluster and database, for the prefix owner file.
instance_id() {
  _sysid=$(psql -XAtq --no-password -c 'SELECT system_identifier FROM pg_control_system()') ||
    return 1
  printf '%s/%s\n' "$_sysid" "$PGDATABASE"
  unset _sysid
}

# claim_prefix: the prefix must be empty of owners or owned by this instance. Two installations
# writing (and pruning) the same prefix would destroy each other's backups.
claim_prefix() {
  _id=$(instance_id) || die "cannot identify this database for the prefix owner check"
  _owner=$(rclone cat "$REMOTE/$OWNER_FILE" 2>/dev/null | head -n 1)
  if [ -z "$_owner" ]; then
    if remote_exists "$REMOTE/$OWNER_FILE"; then
      die "cannot read $OWNER_FILE in the backup prefix"
    fi
    printf '%s\n' "$_id" | rclone rcat "$REMOTE/$OWNER_FILE" ||
      die "cannot write $OWNER_FILE in the backup prefix"
    _owner=$(rclone cat "$REMOTE/$OWNER_FILE" 2>/dev/null | head -n 1)
  fi
  if [ "$_owner" != "$_id" ]; then
    die "the backup prefix belongs to another database (see $OWNER_FILE); set a distinct BACKUP_PREFIX, or delete that file if this database replaced the old one"
  fi
  unset _id _owner
}

# curl_quote VALUE: a double-quoted string for a curl config file.
curl_quote() {
  printf '"%s"' "$(printf '%s' "$1" | tr -d '\000-\037' | sed 's/\\/\\\\/g; s/"/\\"/g')"
}

json_escape() {
  printf '%s' "$1" | tr -d '\000-\037' | sed 's/\\/\\\\/g; s/"/\\"/g'
}

# http_post URL BODY [CONTENT_TYPE]: best effort, a failed alert never fails the backup. The URL
# (a secret check or webhook address) goes to curl on stdin, never in its arguments, which any
# user on the host could read from the process list.
http_post() {
  if ! {
    printf 'url = %s\n' "$(curl_quote "$1")"
    printf 'data-binary = %s\n' "$(curl_quote "$2")"
    printf 'header = %s\n' "$(curl_quote "Content-Type: ${3:-text/plain}")"
    printf 'user-agent = %s\n' "$(curl_quote "$SERVICE_NAME")"
    printf 'max-time = 15\nretry = 2\nsilent\nfail\noutput = "/dev/null"\n'
  } | curl --config - 2>/dev/null; then
    log "warning: could not deliver an alert"
  fi
}

# hc_ping SUFFIX [BODY]: Healthchecks.io-style ping (""=success, /start, /fail).
hc_ping() {
  [ -n "${HC_PING_URL:-}" ] || return 0
  http_post "${HC_PING_URL%/}$1" "${2:-}"
}

# alert_failure STAGE REASON: the stage is one of a fixed set and the reason a short fixed text
# written by these scripts, never a tool's output, so no data, key or personal detail leaves the
# host.
alert_failure() {
  hc_ping /fail "$1: $2"
  if [ -n "${ALERT_WEBHOOK_URL:-}" ]; then
    _payload=$(printf '{"service":"%s","stage":"%s","error":"%s","timestamp":"%s"}' \
      "$(json_escape "$SERVICE_NAME")" "$(json_escape "$1")" "$(json_escape "$2")" \
      "$(date -u +%Y-%m-%dT%H:%M:%SZ)")
    http_post "$ALERT_WEBHOOK_URL" "$_payload" application/json
    unset _payload
  fi
}

# retry STAGE CMD...: runs CMD up to BACKUP_RETRIES times with a doubling delay. The whole run is
# also bounded by BACKUP_MAX_RUNTIME in the entry point. A return code of 2 (a conflict) is not
# retried.
retry() {
  _stage=$1
  shift
  _tries=${BACKUP_RETRIES:-3}
  _delay=${BACKUP_RETRY_DELAY:-60}
  _n=1
  while :; do
    "$@"
    _rc=$?
    if [ "$_rc" -eq 0 ] || [ "$_rc" -eq 2 ] || [ "$_n" -ge "$_tries" ]; then
      unset _stage _tries _delay _n
      return "$_rc"
    fi
    log "$_stage attempt $_n of $_tries failed, retrying in ${_delay}s"
    sleep "$_delay"
    _n=$((_n + 1))
    _delay=$((_delay * 2))
  done
}

# Lower CPU and I/O priority for the local side of the job (dump client, compression, upload).
low_priority() {
  if ionice -c 3 true 2>/dev/null; then
    nice -n 10 ionice -c 3 "$@"
  else
    nice -n 10 "$@"
  fi
}
