#!/usr/bin/env bash
set -euo pipefail
umask 077

# PostgreSQL 17 logical restore script (custom format).
# Verifies .sha256 manifest before restoring, executes inside PG_CONTAINER,
# and verifies Flyway / schema / platform.immutable_unaccent state afterward.
# Never connects to host :5432 or deletes .env* files.

PG_CONTAINER="${PG_CONTAINER:-${1:-}}"
PG_DATABASE="${PG_DATABASE:-${2:-}}"
PG_USER="${PG_USER:-${3:-}}"
DUMP_FILE="${DUMP_FILE:-${4:-}}"

if [[ -z "$PG_CONTAINER" || -z "$PG_DATABASE" || -z "$PG_USER" || -z "$DUMP_FILE" ]]; then
  echo "Usage: PG_CONTAINER=<container> PG_DATABASE=<db> PG_USER=<user> DUMP_FILE=<path.dump> $0" >&2
  echo "   or: $0 <container> <db> <user> <dump_file>" >&2
  exit 2
fi

if [[ ! -f "$DUMP_FILE" ]]; then
  echo "Dump file not found: $DUMP_FILE" >&2
  exit 2
fi

SHA_FILE="${DUMP_FILE}.sha256"
if [[ ! -f "$SHA_FILE" ]]; then
  echo "Checksum manifest not found: $SHA_FILE" >&2
  exit 2
fi

(
  cd "$(dirname "$DUMP_FILE")"
  sha256sum --check --strict "$(basename "$SHA_FILE")"
)

# Drop and recreate target database so pg_restore --clean --if-exists does not fail
# on inherited constraints of partitioned tables (e.g. audit.events_default_pkey).
docker exec -i "$PG_CONTAINER" psql -U "$PG_USER" -d postgres -v ON_ERROR_STOP=1 -c \
  "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${PG_DATABASE}' AND pid <> pg_backend_pid();" \
  -c "DROP DATABASE IF EXISTS \"${PG_DATABASE}\";" \
  -c "CREATE DATABASE \"${PG_DATABASE}\" OWNER \"${PG_USER}\";"

docker exec -i "$PG_CONTAINER" pg_restore \
  -U "$PG_USER" \
  -d "$PG_DATABASE" \
  --clean \
  --if-exists \
  --exit-on-error \
  --no-owner \
  --no-acl < "$DUMP_FILE"

# Post-restore verification: platform.immutable_unaccent, Flyway history, and schema count.
docker exec -i "$PG_CONTAINER" psql -U "$PG_USER" -d "$PG_DATABASE" -v ON_ERROR_STOP=1 -Atc "
SELECT 'immutable_unaccent=' || count(*) FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'platform' AND p.proname = 'immutable_unaccent';
SELECT 'flyway_tables=' || count(*) FROM information_schema.tables
  WHERE table_name = 'flyway_schema_history';
SELECT 'user_schemas=' || count(*) FROM information_schema.schemata
  WHERE schema_name NOT LIKE 'pg_%' AND schema_name <> 'information_schema';
"

printf 'Restore and verification completed for database: %s\n' "$PG_DATABASE"
