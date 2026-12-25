#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
root="$PWD"
backup_dir="${1:?Usage: backup.sh /absolute/new/backup-directory}"
[[ "$backup_dir" = /* && ! -e "$backup_dir" ]] || { echo 'Use a new absolute backup directory.' >&2; exit 2; }
mkdir -m 700 -p "$(dirname "$backup_dir")"
mkdir -m 700 "$backup_dir"
compose() { "$root/infra/scripts/local/compose.sh" "$@"; }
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
state_root_raw="$(compose config --format json | node -e 'let b="";process.stdin.on("data",d=>b+=d);process.stdin.on("end",()=>{const c=JSON.parse(b);const v=c.services.web.volumes.find(v=>v.target==="/data/codenavi");if(!v||v.type!=="bind"||!v.source.endsWith("/data"))process.exit(2);process.stdout.write(v.source.slice(0,-5));});')"
state_root="$(host_local_path "$state_root_raw")" || exit 2
[[ -d "$state_root/secrets" ]] || exit 2
running_services="$(compose ps --status running --services)" || exit 2
for service in web gateway; do
  if [[ $'\n'"$running_services"$'\n' != *$'\n'"$service"$'\n'* ]]; then
    echo 'Backup requires web and gateway already running; use an offline snapshot procedure otherwise.' >&2
    exit 2
  fi
done
restart_needed=0
resume() { if [[ "$restart_needed" = 1 ]]; then compose up -d web gateway >/dev/null; fi; }
trap resume EXIT
restart_needed=1
compose stop gateway
for attempt in $(seq 1 60); do
  if compose exec -T web node infra/scripts/ops/ops-data.cjs drain > "$backup_dir/counts.json"; then break; fi
  if [[ "$attempt" = 60 ]]; then echo 'Drain did not complete. Backup aborted; investigate cleanupPending.' >&2; exit 2; fi
  sleep 1
done
compose stop web
compose run --rm --no-deps --entrypoint node web infra/scripts/ops/ops-data.cjs drain > "$backup_dir/counts.json"
compose exec -T mongo sh -ec 'exec mongodump --quiet --username codenavi_admin --password "$(cat /run/secrets/mongo_root_password)" --authenticationDatabase admin --db codenavi --archive --gzip' > "$backup_dir/mongo.archive.gz"
tar --exclude=slots -C "$state_root" -czf "$backup_dir/files-config.tar.gz" data secrets certificates
git rev-parse HEAD > "$backup_dir/source-commit.txt"
cp infra/docker/images.lock.json "$backup_dir/images.lock.json"
(cd "$backup_dir" && sha256sum mongo.archive.gz files-config.tar.gz counts.json source-commit.txt images.lock.json > SHA256SUMS)
chmod 600 "$backup_dir"/*
echo 'Backup captured after drain. Files contain private data; protect and encrypt before copying off-host.'
