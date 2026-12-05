#!/bin/sh
# Once a day at BACKUP_AT_UTC (HH:MM), writes a consistent copy of the SQLite database with
# sqlite3 .backup (safe while the services keep writing under WAL), gzips it and keeps
# BACKUP_KEEP_DAYS days of copies.
set -eu

: "${DATABASE_PATH:=/data/whistle.sqlite}"
: "${BACKUP_DIR:=/backups}"
: "${BACKUP_AT_UTC:=03:30}"
: "${BACKUP_KEEP_DAYS:=7}"

log() {
  printf '%s whistle-backup %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

seconds_until_next_run() {
  now="$(date -u +%s)"
  next="$(date -u -d "$(date -u +%Y-%m-%d) ${BACKUP_AT_UTC}" +%s)"
  if [ "${next}" -le "${now}" ]; then
    next=$((next + 86400))
  fi
  echo $((next - now))
}

run_backup() {
  if [ ! -f "${DATABASE_PATH}" ]; then
    log "skip: ${DATABASE_PATH} does not exist yet"
    return 0
  fi
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  partial="${BACKUP_DIR}/.whistle-${stamp}.sqlite"
  final="${BACKUP_DIR}/whistle-${stamp}.sqlite.gz"
  if ! sqlite3 -cmd ".timeout 10000" "${DATABASE_PATH}" ".backup '${partial}'" \
    || ! gzip -c "${partial}" >"${final}.tmp" \
    || ! mv "${final}.tmp" "${final}"; then
    rm -f "${partial}" "${final}.tmp"
    return 1
  fi
  rm -f "${partial}"
  find "${BACKUP_DIR}" -maxdepth 1 -name 'whistle-*.sqlite.gz' -mtime "+${BACKUP_KEEP_DAYS}" -delete
  log "wrote ${final} ($(wc -c <"${final}") bytes)"
}

if [ "${1:-}" = "--now" ]; then
  run_backup
  exit 0
fi

log "scheduled daily at ${BACKUP_AT_UTC} UTC, keeping ${BACKUP_KEEP_DAYS} days in ${BACKUP_DIR}"
while :; do
  sleep "$(seconds_until_next_run)"
  if ! run_backup; then
    log "backup failed, retrying at the next scheduled time"
  fi
done
