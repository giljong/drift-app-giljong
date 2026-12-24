#!/bin/sh
# Puts a backup back and replaces what is there now: ./restore.sh <folder>
set -eu
# Git Bash on Windows would turn /data into a Windows path.
export MSYS_NO_PATHCONV=1
[ -s "$1/db.dump" ] && [ -f "$1/files.tar" ] || { echo "not a backup: $1" >&2; exit 1; }
from="$(cd "$1" && pwd)"
cd "$(dirname "$0")"
docker compose up -d --wait db
docker compose stop server
docker compose exec -T db pg_restore -U drift -d drift --clean --if-exists --exit-on-error --single-transaction < "$from/db.dump"
docker compose run --rm -T --no-deps --entrypoint tar server -C /data -xf - < "$from/files.tar"
docker compose up -d --wait server
echo "restored"
