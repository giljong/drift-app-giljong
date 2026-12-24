#!/bin/sh
# Database and shared files into one folder: ./backup.sh [folder]
set -eu
# Git Bash on Windows would turn /data into a Windows path.
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")"
out="${1:-backups}/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$out"
# The database first: a file that is newer than it is harmless, a missing one is not.
docker compose exec -T db pg_dump -U drift -d drift -Fc > "$out/db.dump"
docker compose exec -T server tar -C /data -cf - . > "$out/files.tar"
echo "$out"
