# shellcheck shell=busybox
# Age-based retention for targets without lifecycle rules (a local directory, MinIO, some S3
# providers). Sourced by backup.sh under the run lock, or run with `facilitu-backup prune`.
#
# Only names written by this service, directly in each tier, are considered; another service's
# files and nested prefixes are left alone, and claim_prefix keeps two installations out of one
# prefix. Age comes from the time in the name. An archive and its marker go together, the marker
# first, so no verified-looking marker outlives its archive. Expired leftovers (an archive without
# a marker, a marker without an archive) go too. The newest verified archive of each tier is kept
# whatever its age, so a long outage never empties a tier.

# prune_tier TIER DAYS
prune_tier() {
  [ "$2" -gt 0 ] || return 0
  list_tier "$1" "$RUN_DIR/prune.list" || {
    cat "$RUN_DIR/prune.list.err" >&2
    return 1
  }
  _cutoff=$(date -u -d "@$(($(date -u +%s) - $2 * 86400))" +%Y%m%dT%H%M%SZ)
  _keep=$(verified_names "$RUN_DIR/prune.list" | head -n 1)
  # Markers sort after their archive's name; reversing puts each marker first.
  sort -r "$RUN_DIR/prune.list" | while IFS= read -r _n; do
    _stamp=$(name_stamp "$_n")
    [ -n "$_stamp" ] || continue
    case "$_n" in "$_keep" | "$_keep$MARKER_SUFFIX") continue ;; esac
    [ "$_stamp" \< "$_cutoff" ] && printf '%s\n' "$_n"
  done >"$RUN_DIR/prune.delete"
  unset _cutoff _keep _stamp _n
  [ -s "$RUN_DIR/prune.delete" ] || return 0
  log "pruning $(wc -l <"$RUN_DIR/prune.delete") expired files from $1/"
  while IFS= read -r _n; do
    rclone deletefile "$REMOTE/$1/$_n" || return 1
  done <"$RUN_DIR/prune.delete"
}

prune_all() {
  prune_tier daily "${BACKUP_KEEP_DAILY_DAYS:-7}" &&
    prune_tier weekly "${BACKUP_KEEP_WEEKLY_DAYS:-28}" &&
    prune_tier monthly "${BACKUP_KEEP_MONTHLY_DAYS:-184}"
}
