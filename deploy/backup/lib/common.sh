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
# "<sha256>  <file>". restore latest and prune trust only archives that have one.
MARKER_SUFFIX=.sha256
# shellcheck disable=SC2034 # used by the scripts that source this file
{
  # rclone filters that match exactly the names this service writes, never another service's
  # files in a shared prefix (for example app-20261208T053500Z.tar.zst.age or facilitu-old.tar).
  ARCHIVE_FILTER="${ARCHIVE_PREFIX}-{{[0-9]{8}T[0-9]{6}Z}}${ARCHIVE_SUFFIX}"
  MARKER_FILTER="${ARCHIVE_FILTER}${MARKER_SUFFIX}"
  ARCHIVE_NAME_RE="^${ARCHIVE_PREFIX}-[0-9]{8}T[0-9]{6}Z\\.tar\\.zst\\.age\$"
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

# acquire_run_lock: a PostgreSQL advisory lock held by a background psql session until this
# process exits. Every backup container of the instance talks to the same database, so a
# scheduled run, a manual `exec ... run` and a one-off `run --rm` container never overlap, and
# the lock covers verification and pruning. A killed run drops its connection and its lock.
acquire_run_lock() {
  _fifo="$RUN_DIR/lock.fifo"
  mkfifo "$_fifo" || die "cannot create the lock pipe"
  { printf 'SELECT pg_try_advisory_lock(%s);\n' "${BACKUP_LOCK_KEY:-7346510263}" && cat "$_fifo"; } |
    psql -XAtq --no-password -d "$PGDATABASE" >"$RUN_DIR/lock.out" 2>/dev/null &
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

# write_marker DIR FILE SHA256: records a verified archive; read back before it counts.
write_marker() {
  printf '%s  %s\n' "$3" "$2" | rclone rcat "$1/$2$MARKER_SUFFIX" &&
    [ "$(rclone cat "$1/$2$MARKER_SUFFIX" | cut -d ' ' -f 1)" = "$3" ]
}

json_escape() {
  printf '%s' "$1" | tr -d '\000-\037' | sed 's/\\/\\\\/g; s/"/\\"/g'
}

# curl_quote VALUE: a double-quoted string for a curl config file.
curl_quote() {
  printf '"%s"' "$(printf '%s' "$1" | tr -d '\000-\037' | sed 's/\\/\\\\/g; s/"/\\"/g')"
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
# also bounded by BACKUP_MAX_RUNTIME in the entry point.
retry() {
  _stage=$1
  shift
  _tries=${BACKUP_RETRIES:-3}
  _delay=${BACKUP_RETRY_DELAY:-60}
  _n=1
  while :; do
    if "$@"; then
      unset _stage _tries _delay _n
      return 0
    fi
    if [ "$_n" -ge "$_tries" ]; then
      unset _stage _tries _delay _n
      return 1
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
