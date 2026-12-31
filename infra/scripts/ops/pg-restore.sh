#!/usr/bin/env bash
set -euo pipefail
umask 077

# PostgreSQL 17 logical restore script (custom format).
# Verifies .sha256 manifest before restoring, executes inside PG_CONTAINER,
# and verifies Flyway / schema / platform.immutable_unaccent state afterward.
# Never connects to host :5432 or deletes .env* files.

PG_CONTAINER="${PG_CONTAINER:-${1:-}}"
PG_DATABASE="${PG_DATABASE:-${2:-}}"
PG_USER="${PG_USER:-${PG_ADMIN_USER:-${3:-codenavi_migrator}}}"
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

# A29: the database and role names are interpolated into SQL, so any value outside an
# unquoted SQL identifier is refused before it can reach psql.
identifier_re='^[a-zA-Z_][a-zA-Z0-9_]*$'
digits_re='^[0-9]+$'
[[ "$PG_DATABASE" =~ $identifier_re ]] \
  || { echo "Invalid PG_DATABASE (expected an unquoted SQL identifier): refusing." >&2; exit 2; }
[[ "$PG_USER" =~ $identifier_re ]] \
  || { echo "Invalid PG_USER (expected an unquoted SQL identifier): refusing." >&2; exit 2; }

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

# C09: replay the idempotent V0013+V0026 role/grant catalog after the portable --no-acl restore.
grant_script="$(cd "$(dirname "$0")" && pwd)/post-restore-grants.sql"
if [[ ! -f "$grant_script" ]]; then
  echo "Post-restore grants script not found: $grant_script" >&2
  exit 2
fi
docker exec -i "$PG_CONTAINER" psql -U "$PG_USER" -d "$PG_DATABASE" -v ON_ERROR_STOP=1 < "$grant_script" >/dev/null

# Post-restore verification: platform.immutable_unaccent, Flyway history, and schema count.
# A29: a restore that produces zero of any of these is an empty or wrong snapshot, so the
# captured counts are asserted before the script may report success (exit 2 otherwise).
counts="$(docker exec -i "$PG_CONTAINER" psql -U "$PG_USER" -d "$PG_DATABASE" -v ON_ERROR_STOP=1 -Atc "
SELECT 'immutable_unaccent=' || count(*) FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'platform' AND p.proname = 'immutable_unaccent';
SELECT 'flyway_tables=' || count(*) FROM information_schema.tables
  WHERE table_name = 'flyway_schema_history';
SELECT 'user_schemas=' || count(*) FROM information_schema.schemata
  WHERE schema_name NOT LIKE 'pg_%' AND schema_name <> 'information_schema';
")"

for name in immutable_unaccent flyway_tables user_schemas; do
  value="$(printf '%s\n' "$counts" | sed -n "s/^${name}=//p" | tail -n 1)"
  if [[ ! "$value" =~ $digits_re || "$value" -eq 0 ]]; then
    echo "Restore verification failed: ${name}=${value:-missing}; the restored database is empty or from the wrong snapshot." >&2
    exit 2
  fi
done

printf 'Restore and verification completed for database: %s\n' "$PG_DATABASE"
printf '%s\n' "$counts"
