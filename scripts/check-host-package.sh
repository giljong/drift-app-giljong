#!/usr/bin/env bash
# Runs a packed drift-host the way it is installed: unpacked into a home of its own, then as a systemd service of the user.
# For a throw-away computer (CI): it installs and removes the service `drift-host` of the user who runs it.
set -euo pipefail
tar_file=$(realpath "$1")
root=$(mktemp -d)
data="$root/data"
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$root"' EXIT
tar -xzf "$tar_file" -C "$root"
host=$(echo "$root"/drift-host-*/drift-host)
cd /
# No Node of the computer: the package has its own.
clean() { env -i HOME="$HOME" USER="$USER" PATH=/usr/bin:/bin XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus" "$host" "$@" --data "$data"; }
say() { printf '%s\n' "$*"; }
want() { case "$1" in *"$2"*) say "ok   $3";; *) say "FAIL $3: $1"; exit 1;; esac; }

want "$(clean version)" '"protocol"' "version"
want "$(clean check)" '"arch":"x64"' "check"
want "$(clean status)" '"running":false' "nothing runs yet"
want "$(clean start)" "running" "started apart"
want "$(clean status)" '"running":true' "answers"
want "$(clean serve 2>&1 || true)" "another host" "one per data folder"
if ss -ltnp 2>/dev/null | grep -v '127.0.0.1\|\[::1\]' | grep -q "$(basename "$(dirname "$host")")\|/node"; then say "FAIL a port is open to others"; exit 1; fi
say "ok   no port for others"
want "$(clean stop)" "stopped" "stopped"

if [ "$(sudo -n true 2>/dev/null && echo yes)" = yes ]; then
  want "$(sudo -n "$host" serve --data "$root/as-root" 2>&1 || true)" "not as root" "not as root"
  sudo -n loginctl enable-linger "$USER"
fi
export XDG_RUNTIME_DIR=/run/user/$(id -u)
for _ in $(seq 50); do [ -S "$XDG_RUNTIME_DIR/bus" ] && break; sleep 0.2; done
if systemctl --user show -p Version >/dev/null 2>&1; then
  want "$(clean service install)" "installed" "service installed"
  want "$(clean start)" "running" "started by systemd"
  want "$(clean status)" '"stays":"yes"' "stays on after logout"
  pid=$(systemctl --user show -p MainPID --value drift-host)
  kill -9 "$pid"
  for _ in $(seq 100); do now=$(systemctl --user show -p MainPID --value drift-host); [ "$now" != 0 ] && [ "$now" != "$pid" ] && clean status | grep -q '"running":true' && break; sleep 0.2; done
  want "$(clean status)" '"running":true' "back by itself after a kill"
  want "$(clean stop)" "stopped" "stopped"
  sleep 3
  want "$(clean status)" '"running":false' "stays stopped"
  want "$(clean service remove)" "removed" "service removed"
else
  say "SKIP systemd does not answer for this user"
fi
