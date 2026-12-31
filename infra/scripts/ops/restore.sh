#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
root="$PWD"

# PostgreSQL 17 isolated restore for the Spring topology.
#
# Flow: verify the backup manifest -> start `postgres` inside a brand-new
# `codenavi-restore-*` compose project -> delegate the actual restore to
# `infra/scripts/ops/pg-restore.sh` (checksum, drop/create, pg_restore, Flyway +
# platform.immutable_unaccent verification) -> compare catalog counts -> start the
# restored `spring-server`/`gateway` on a private port for the HTTP acceptance gate.
#
# The legacy Mongo lane is gone: there is no `mongo.archive.gz`, no `mongorestore`,
# no files-config/secrets archive and no overwrite of the running project.

backup_dir="${1:?Usage: restore.sh /absolute/backup-directory codenavi-restore-NAME [port]}"
restore_project="${2:?A new codenavi-restore-NAME project is required}"
restore_port="${3:-18080}"
pg_service="${PG_SERVICE:-postgres}"
pg_user="${PG_USER:-${PG_ADMIN_USER:-codenavi_migrator}}"
pg_database="${PG_DATABASE:-codenavi}"
# C27: default stays .env; an isolated env file may be supplied for restore drills/tests.
RESTORE_ENV_FILE="${RESTORE_ENV_FILE:-.env}"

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

# --- path and target guards (no Docker call before these pass) ----------------
case "$backup_dir" in
  [A-Za-z]:*) backup_dir="$(host_local_path "$backup_dir")" || die 'Cannot convert the Windows backup path; pass an absolute path.' ;;
esac
case "$backup_dir" in
  /*) ;;
  *) die 'Use an absolute backup directory (a relative path was refused).' ;;
esac
[[ "$backup_dir" != '/' ]] || die 'Refusing the filesystem root as a backup directory.'
case "/${backup_dir#/}/" in
  *'/../'*) die 'Backup directory must not contain parent-directory traversal.' ;;
  *'/./'*|*'//'*) die 'Backup directory must not contain empty or "." path segments.' ;;
esac
while [[ "$backup_dir" = */ ]]; do backup_dir="${backup_dir%/}"; done
root_real="$(pwd -P)"
case "/${backup_dir#/}/" in
  "/${root_real#/}/"*|"/${root_real#/}/") die 'Backup directory must live outside the repository.' ;;
esac
[[ "$restore_project" =~ ^codenavi-restore-[a-z0-9][a-z0-9-]{0,35}$ ]] || die 'Restore project must be named codenavi-restore-NAME.'
[[ "$restore_port" =~ ^[0-9]{4,5}$ ]] || die 'Restore port must be a 4-5 digit TCP port.'
[[ "$restore_port" -le 65535 && "$restore_port" != 8080 && "$restore_port" != 5432 ]] \
  || die 'Restore port must be 1-65535 and must not be the production HTTP or PostgreSQL port.'
[[ -d "$backup_dir" ]] || die "Backup directory not found: ${backup_dir}"
[[ -f "$backup_dir/SHA256SUMS" ]] || die 'Backup manifest SHA256SUMS not found; refusing to restore an unverified snapshot.'
[[ -f "$backup_dir/postgres.dump" ]] || die 'postgres.dump not found; this is not a PostgreSQL 17 backup directory.'
[[ -f "$backup_dir/source-commit.txt" ]] || die 'source-commit.txt not found; the restore target revision is unknown.'

existing_containers="$(docker ps -aq --filter "label=com.docker.compose.project=$restore_project")" \
  || die 'Cannot inspect restore containers; refusing to continue.'
[[ -z "$existing_containers" ]] || die 'Restore project already exists; refusing to overwrite it.'
existing_volumes="$(docker volume ls -q --filter "label=com.docker.compose.project=$restore_project")" \
  || die 'Cannot inspect restore volumes; refusing to continue.'
[[ -z "$existing_volumes" ]] || die 'Restore volumes already exist; refusing overwrite.'

(cd "$backup_dir" && sha256sum --check --strict SHA256SUMS) \
  || die 'Backup checksum verification failed; restore refused.'

[[ "$(cat "$backup_dir/source-commit.txt")" = "$(git rev-parse HEAD)" ]] \
  || die 'Restore requires the exact backup source revision; checkout that release first.'

restore_state="$root/.codenavi/restore/$restore_project"
[[ ! -e "$restore_state" ]] || die 'Restore state directory already exists.'
mkdir -m 700 -p "$(dirname "$restore_state")"
mkdir -m 700 "$restore_state"

compose() {
  COMPOSE_PROJECT_NAME="$restore_project" \
  CODENAVI_HTTP_PORT="$restore_port" \
  docker compose --env-file "$RESTORE_ENV_FILE" -f "$root/infra/docker/compose.yaml" --project-name "$restore_project" "$@"
}

compose up -d --wait "$pg_service" || die 'The isolated PostgreSQL 17 service did not become healthy; restore aborted.'
container="$(compose ps -q "$pg_service" | head -n 1)" \
  || die 'Cannot resolve the isolated restore container; refusing to continue.'
[[ -n "$container" ]] || die "Restore container for ${pg_service} not found; refusing to restore into an unknown target."
docker container inspect "$container" >/dev/null 2>&1 \
  || die "Restore container ${container} not found; refusing to restore into an unknown target."

# --- restore: one proven implementation, shared with the manual PG17 lane ----
"$root/infra/scripts/ops/pg-restore.sh" "$container" "$pg_database" "$pg_user" "$backup_dir/postgres.dump" \
  || die 'pg-restore.sh failed; the isolated database is not a valid restore target.'

# Counts must use the exact SQL from backup.sh so the comparison is like with like.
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

compose exec -T "$pg_service" psql -U "$pg_user" -d "$pg_database" -v ON_ERROR_STOP=1 -Atc "$counts_sql" \
  > "$restore_state/restored-counts.json" || die 'Restored count capture failed; leave the project stopped and investigate.'

node -e '
const fs = require("node:fs");
const [beforePath, afterPath] = process.argv.slice(1);
const before = JSON.parse(fs.readFileSync(beforePath, "utf8"));
const after = JSON.parse(fs.readFileSync(afterPath, "utf8"));
const misread = (a, b) => typeof a !== "number" || typeof b !== "number";
for (const key of ["database", "schemas", "tables"]) {
  if (before[key] !== after[key]) {
    console.error(`RESTORE_COUNTS_FAIL: ${key} differs ${JSON.stringify(before[key])} -> ${JSON.stringify(after[key])}`);
    process.exit(1);
  }
}
const warnings = [];
if (misread(before.liveTuplesApproximate, after.liveTuplesApproximate)
    || before.liveTuplesApproximate !== after.liveTuplesApproximate) {
  warnings.push(`live tuples are approximate (pg_stat_user_tables): ${before.liveTuplesApproximate} -> ${after.liveTuplesApproximate}; run ANALYZE on both sides before comparing again`);
}
if (misread(before.bytes, after.bytes) || before.bytes !== after.bytes) {
  warnings.push(`database bytes differ (expected: pg_restore rewrites storage): ${before.bytes} -> ${after.bytes}`);
}
console.log(JSON.stringify({ catalogCounts: "match", warnings }, null, 2));
' "$backup_dir/counts.json" "$restore_state/restored-counts.json" \
  || die 'Restored catalog counts differ; do not start user traffic on this restore.'

compose up -d --wait spring-server gateway || die 'The restored spring-server/gateway did not become healthy.'

printf 'Isolated restore project: %s\nPostgres container: %s\nRestored counts: %s/restored-counts.json\n' \
  "$restore_project" "$container" "$restore_state"
printf 'HTTP acceptance is NOT_RUN by this script. Run it explicitly once the restored stack answers:\n'
printf '  node infra/scripts/ops/restore-acceptance.mjs verify "http://127.0.0.1:%s" <fixture.json> [--execute-smoke]\n' "$restore_port"
printf 'With --execute-smoke the restored stack needs a live worker for capability system_design:sysdesign_sim\n'
printf '  (go-runner -capability system_design:sysdesign_sim -spring-url http://127.0.0.1:%s -worker-id restore-smoke) plus CODENAVI_WORKER_TOKEN.\n' "$restore_port"
printf 'Matching catalog counts do not prove ACL, verdicts or storage integrity; keep this project isolated until the acceptance gate passes.\n'
