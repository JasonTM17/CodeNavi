#!/usr/bin/env bash
set -euo pipefail
# File-based Compose secrets retain host mode/owner. Copy narrowly into tmpfs
# before the official Mongo entrypoint drops to the mongodb user.
install -d -m 0700 -o mongodb -g mongodb /run/codenavi-mongo
install -m 0400 -o mongodb -g mongodb /run/secrets/mongo_root_password /run/codenavi-mongo/root
install -m 0400 -o mongodb -g mongodb /run/secrets/mongo_app_password /run/codenavi-mongo/app
export MONGO_INITDB_ROOT_PASSWORD_FILE=/run/codenavi-mongo/root
exec /usr/local/bin/docker-entrypoint.sh "$@"
