#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
root="$PWD"

# PostgreSQL 17 logical backup for the Spring topology (service `postgres`, `pg_dump -Fc`).
#
# The legacy Mongo lane is gone and must not come back: compose no longer defines
# `web`/`mongo`, the old drain CLI (`infra/scripts/ops/ops-data.cjs`) reads the sealed
# `apps/api` Mongo lane, and `mongodump`/`mongorestore` have no target. The old
# ingress-quiet step (stop gateway, drain, stop web) is therefore removed instead of
# translated: `pg_dump` opens one transaction-consistent snapshot, so writers keep
# running and the snapshot is still point-in-time coherent per database.
# Because this topology keeps no host filesystem bind for app data (PostgreSQL uses
# the `postgres-data` volume, content is repo-tracked, secrets are operator-owned),
# no files-config/secrets archive is taken either; secrets are never copied.
#
# Output: postgres.dump (custom format, already compressed), postgres.dump.sha256
# (sidecar consumed by pg-restore.sh), counts.json, source-commit.txt,
# images.lock.json and SHA256SUMS.

backup_dir="${1:?Usage: backup.sh /absolute/new/backup-directory}"
pg_service="${PG_SERVICE:-postgres}"
pg_user="${PG_USER:-${PG_ADMIN_USER:-codenavi_migrator}}"
pg_database="${PG_DATABASE:-codenavi}"

die() { echo "$*" >&2; exit 2; }

host_local_path() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    [A-Za-z]:*)
      command -v cygpath >/dev/null 2>&1 || return 2
      local converted
      converted="$(cygpath -u -- "$1" 2>/dev/null)" || return 2
      [[ "$converted" = /* ]] || return 2
      printf '%s\n' "$converted"
      ;;
    *) return 2 ;;
  esac
}

# --- path guards: must run before any Docker/compose call ---------------------
[[ "$backup_dir" != *$'\n'* ]] || die 'Backup directory must be a single-line absolute path.'
case "$backup_dir" in
  [A-Za-z]:*) backup_dir="$(host_local_path "$backup_dir")" || die 'Cannot convert the Windows backup path; pass an absolute path.' ;;
esac
case "$backup_dir" in
  /*) ;;
  *) die 'Use a new absolute backup directory (a relative path was refused).' ;;
esac
[[ "$backup_dir" != '/' ]] || die 'Refusing the filesystem root as a backup directory.'
case "/${backup_dir#/}/" in
  *'/../'*) die 'Backup directory must not contain parent-directory traversal.' ;;
  *'/./'*|*'//'*) die 'Backup directory must not contain empty or "." path segments.' ;;
esac
while [[ "$backup_dir" = */ ]]; do backup_dir="${backup_dir%/}"; done
root_real="$(pwd -P)"
case "/${backup_dir#/}/" in
  "/${root_real#/}/"*|"/${root_real#/}/") die 'Backup directory must live outside the repository; use an external private directory.' ;;
esac
[[ ! -e "$backup_dir" ]] || die 'Use a new absolute backup directory (the target already exists).'
mkdir -m 700 -p -- "$(dirname -- "$backup_dir")"
mkdir -m 700 -- "$backup_dir"

compose() { "$root/infra/scripts/local/compose.sh" "$@"; }

# --- guards: the PostgreSQL service must already be running ------------------
running_services="$(compose ps --status running --services)" || die 'Cannot inspect compose services; refusing to continue.'
if [[ $'\n'"$running_services"$'\n' != *$'\n'"$pg_service"$'\n'* ]]; then
  die "Backup requires the ${pg_service} service already running; start it and retry."
fi

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
target_dump="$backup_dir/postgres.dump"
tmp_dump="$(mktemp "$backup_dir/.postgres-${timestamp}.XXXXXX.tmp")"
tmp_counts="$(mktemp "$backup_dir/.counts-${timestamp}.XXXXXX.tmp")"
cleanup() { rm -f -- "$tmp_dump" "$tmp_counts"; }
trap cleanup EXIT

# Counts use the same catalog SQL every time so restore can compare like with like.
# liveTuplesApproximate is explicitly approximate (pg_stat_user_tables), never a claim
# of exact row equality.
read -r -d '' counts_sql <<'SQL' || true
SELECT json_build_object(
  'database', current_database(),
  'schemas', (SELECT count(*) FROM information_schema.schemata
              WHERE schema_name NOT LIKE 'pg\_%' AND schema_name <> 'information_schema'),
  'tables', (SELECT count(*) FROM information_schema.tables
             WHERE table_schema NOT LIKE 'pg\_%' AND table_schema <> 'information_schema'
               AND table_type = 'BASE TABLE'),
  'liveTuplesApproximate', (SELECT coalesce(sum(n_live_tup), 0) FROM pg_stat_user_tables),
  'bytes', pg_database_size(current_database())
);
SQL

# --- snapshot: one transaction-consistent custom-format dump -----------------
compose exec -T "$pg_service" pg_dump \
  -U "$pg_user" \
  -d "$pg_database" \
  -Fc \
  --no-owner \
  --no-acl > "$tmp_dump" \
  || die 'pg_dump failed; no backup artifact was published.'
[[ -s "$tmp_dump" ]] || die 'pg_dump produced an empty dump; no backup artifact was published.'
compose exec -T "$pg_service" pg_restore --list < "$tmp_dump" >/dev/null \
  || die 'The dump failed its archive-integrity check; no backup artifact was published.'

compose exec -T "$pg_service" psql -U "$pg_user" -d "$pg_database" -v ON_ERROR_STOP=1 -Atc "$counts_sql" > "$tmp_counts" \
  || die 'Count capture failed; no backup artifact was published.'
[[ -s "$tmp_counts" ]] || die 'Count capture returned nothing; no backup artifact was published.'

chmod 600 -- "$tmp_dump" "$tmp_counts"
mv -f -- "$tmp_dump" "$target_dump"
mv -f -- "$tmp_counts" "$backup_dir/counts.json"

(cd "$backup_dir" && sha256sum postgres.dump > postgres.dump.sha256)
git rev-parse HEAD > "$backup_dir/source-commit.txt" || die 'Cannot record the source commit; refusing to publish an untraceable backup.'
cp infra/docker/images.lock.json "$backup_dir/images.lock.json"
(cd "$backup_dir" && sha256sum postgres.dump postgres.dump.sha256 counts.json source-commit.txt images.lock.json > SHA256SUMS)
chmod 600 -- "$backup_dir"/*
echo 'Backup captured from PostgreSQL 17 as a consistent snapshot without stopping services. Files contain user data; protect and encrypt before copying off-host.'
