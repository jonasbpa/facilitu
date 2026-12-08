# shellcheck shell=busybox
# Age-based retention for targets without lifecycle rules (a local directory, MinIO, some S3
# providers). Sourced by backup.sh after a verified upload, or run with `facilitu-backup prune`.
# Only archives and markers named exactly as this service writes them are considered; anything
# else under the prefixes is left alone.

# prune_tier TIER DAYS
prune_tier() {
  [ "$2" -gt 0 ] || return 0
  log "pruning $1/ archives older than $2 days"
  # Exact name patterns, and only files directly in the tier: another service's archives in a
  # shared or nested prefix (such as <prefix>/daily/other/...) are never touched.
  rclone delete --max-depth 1 --min-age "${2}d" --include "$ARCHIVE_FILTER" \
    --include "$MARKER_FILTER" \
    "$REMOTE/$1" 2>"$RUN_DIR/prune.err" && return 0
  # A tier that has never been written is not an error.
  if grep -qi 'directory not found' "$RUN_DIR/prune.err"; then
    return 0
  fi
  cat "$RUN_DIR/prune.err" >&2
  return 1
}

prune_all() {
  prune_tier daily "${BACKUP_KEEP_DAILY_DAYS:-7}" &&
    prune_tier weekly "${BACKUP_KEEP_WEEKLY_DAYS:-28}" &&
    prune_tier monthly "${BACKUP_KEEP_MONTHLY_DAYS:-184}"
}
