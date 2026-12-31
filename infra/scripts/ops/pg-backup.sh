#!/usr/bin/env bash
set -euo pipefail
umask 077

# PostgreSQL 17 logical backup script (custom format).
# Takes configuration via explicit environment variables or positional arguments.
# Never reads or deletes .env* files, and never hardcodes real credentials.

PG_CONTAINER="${PG_CONTAINER:-${1:-}}"
PG_DATABASE="${PG_DATABASE:-${2:-}}"
PG_USER="${PG_USER:-${PG_ADMIN_USER:-${3:-codenavi_migrator}}}"
BACKUP_DIR="${BACKUP_DIR:-${4:-}}"

if [[ -z "$PG_CONTAINER" || -z "$PG_DATABASE" || -z "$PG_USER" || -z "$BACKUP_DIR" ]]; then
  echo "Usage: PG_CONTAINER=<container> PG_DATABASE=<db> PG_USER=<user> BACKUP_DIR=<dir> $0" >&2
  echo "   or: $0 <container> <db> <user> <backup_dir>" >&2
  exit 2
fi

mkdir -m 700 -p "$BACKUP_DIR"

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
target_dump="${BACKUP_DIR%/}/${PG_DATABASE}-${timestamp}.dump"
target_sha="${target_dump}.sha256"
tmp_dump="$(mktemp "${BACKUP_DIR%/}/.${PG_DATABASE}-${timestamp}.XXXXXX.tmp")"

cleanup() {
  rm -f "$tmp_dump"
}
trap cleanup EXIT

docker exec -i "$PG_CONTAINER" pg_dump \
  -U "$PG_USER" \
  -d "$PG_DATABASE" \
  -Fc \
  --no-owner \
  --no-acl > "$tmp_dump"

if [[ ! -s "$tmp_dump" ]]; then
  echo "Backup failed: dump file is empty." >&2
  exit 2
fi

# Verify archive integrity before publishing.
docker exec -i "$PG_CONTAINER" pg_restore --list < "$tmp_dump" >/dev/null

chmod 600 "$tmp_dump"
mv -f "$tmp_dump" "$target_dump"

(
  cd "$(dirname "$target_dump")"
  sha256sum "$(basename "$target_dump")" > "$(basename "$target_sha")"
)
chmod 600 "$target_sha"

printf 'Backup created: %s\nChecksum: %s\n' "$target_dump" "$target_sha"
