#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
root="$PWD"
backup_dir="${1:?Usage: restore.sh /absolute/backup-directory codenavi-restore-NAME [port]}"
restore_project="${2:?A new codenavi-restore-NAME project is required}"
restore_port="${3:-18080}"
[[ "$backup_dir" = /* && "$restore_project" =~ ^codenavi-restore-[a-z0-9][a-z0-9-]{0,35}$ && "$restore_port" =~ ^[0-9]{4,5}$ ]] || exit 2
[[ "$restore_port" -le 65535 && "$restore_port" != 8080 ]] || exit 2
existing_containers="$(docker ps -aq --filter "label=com.docker.compose.project=$restore_project")" || { echo 'Cannot inspect restore containers; refusing to continue.' >&2; exit 2; }
[[ -z "$existing_containers" ]] || { echo 'Restore project already exists; refusing to overwrite it.' >&2; exit 2; }
existing_volumes="$(docker volume ls -q --filter "label=com.docker.compose.project=$restore_project")" || { echo 'Cannot inspect restore volumes; refusing to continue.' >&2; exit 2; }
[[ -z "$existing_volumes" ]] || { echo 'Restore volumes already exist; refusing overwrite.' >&2; exit 2; }
(cd "$backup_dir" && sha256sum --check --strict SHA256SUMS)
[[ "$(cat "$backup_dir/source-commit.txt")" = "$(git rev-parse HEAD)" ]] || { echo 'Restore requires the exact backup source revision; checkout that release first.' >&2; exit 2; }
restore_state="$root/.codenavi/restore/$restore_project"
[[ ! -e "$restore_state" ]] || { echo 'Restore state directory already exists.' >&2; exit 2; }
mkdir -m 700 -p "$(dirname "$restore_state")"
mkdir -m 700 "$restore_state"
python3 - "$backup_dir/files-config.tar.gz" <<'PY'
import sys, tarfile, pathlib
with tarfile.open(sys.argv[1], 'r:gz') as archive:
    for member in archive:
        path = pathlib.PurePosixPath(member.name)
        if path.is_absolute() or '..' in path.parts or member.issym() or member.islnk() or member.isdev():
            raise SystemExit('Unsafe archive member; restore refused')
        if not path.parts or path.parts[0] not in {'data', 'secrets', 'certificates'}:
            raise SystemExit('Unexpected archive root')
PY
tar --no-same-owner --no-same-permissions -xzf "$backup_dir/files-config.tar.gz" -C "$restore_state"
mkdir -m 700 "$restore_state/slots"
python3 - "$root/.env" "$restore_state" "$restore_project" "$restore_port" <<'PY'
from pathlib import Path
import sys
source, state, project, port = sys.argv[1:]
values = dict(line.split('=', 1) for line in Path(source).read_text().splitlines() if line and not line.startswith('#'))
values.update(
    CODENAVI_STATE_ROOT=state,
    CODENAVI_SQL_SLOT_ROOT=str(Path(state) / 'slots'),
    COMPOSE_PROJECT_NAME=project,
    CODENAVI_HTTP_PORT=port,
)
Path(state, 'restore.env').write_text(''.join(f'{k}={v}\n' for k, v in values.items()))
PY
compose() {
    COMPOSE_PROJECT_NAME="$restore_project" \
    CODENAVI_STATE_ROOT="$restore_state" \
    CODENAVI_SQL_SLOT_ROOT="$restore_state/slots" \
    CODENAVI_HTTP_PORT="$restore_port" \
    docker compose --env-file "$restore_state/restore.env" -f "$root/infra/docker/compose.yaml" --project-name "$restore_project" "$@"
}
compose build web
compose up -d --wait mongo
compose exec -T mongo sh -ec 'exec mongorestore --quiet --username codenavi_admin --password "$(cat /run/secrets/mongo_root_password)" --authenticationDatabase admin --archive --gzip --nsInclude "codenavi.*" --drop' < "$backup_dir/mongo.archive.gz"
compose run --rm --no-deps --entrypoint node web infra/scripts/ops/ops-data.cjs inspect > "$restore_state/restored-counts.json"
python3 - "$backup_dir/counts.json" "$restore_state/restored-counts.json" <<'PY'
import json, sys
before, after = (json.load(open(path)) for path in sys.argv[1:])
if before != after:
    raise SystemExit('Restored counts differ; do not start user traffic')
print('Database counts match. This is not yet a browser/ACL/record/fixture restore acceptance pass.')
PY
printf 'Isolated restore project: %s\nConfiguration: %s/restore.env\n' "$restore_project" "$restore_state"
