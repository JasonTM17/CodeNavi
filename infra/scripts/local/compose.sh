#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
[[ -f .env ]] || { echo 'Run node infra/scripts/local/prepare-local.mjs first.' >&2; exit 2; }
exec docker compose --env-file .env -f infra/docker/compose.yaml "$@"
