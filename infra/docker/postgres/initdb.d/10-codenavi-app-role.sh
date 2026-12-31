#!/usr/bin/env bash
set -euo pipefail

# C09: create the least-privilege runtime login separate from POSTGRES_USER (codenavi_migrator).
# Group-role membership (NOINHERIT + SET LOCAL ROLE) is granted by Flyway V0026.
: "${POSTGRES_USER:?POSTGRES_USER is required}"
: "${POSTGRES_DB:?POSTGRES_DB is required}"
: "${CODENAVI_APP_PASSWORD:?CODENAVI_APP_PASSWORD is required}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v app_password="$CODENAVI_APP_PASSWORD" <<'SQL'
SELECT format(
    'CREATE ROLE codenavi_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L',
    :'app_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'codenavi_app')
\gexec
SELECT format(
    'ALTER ROLE codenavi_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L',
    :'app_password'
)
WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'codenavi_app')
\gexec
SQL
