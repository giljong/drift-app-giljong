#!/usr/bin/env bash
# Runs a packed drift-host the way it is installed: unpacked into a home of its own, then as a systemd service of the user.
# For a throw-away computer (CI): it installs and removes the service `drift-host` of the user who runs it.
set -euo pipefail
tar_file=$(realpath "$1")
root=$(mktemp -d)
data="$root/data"
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$root" ${safe:+"$safe"}' EXIT
tar -xzf "$tar_file" -C "$root"
host=$(echo "$root"/drift-host-*/drift-host)
cd /
# No Node of the computer: the package has its own.
clean() { env -i HOME="$HOME" USER="$USER" PATH=/usr/bin:/bin XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus" "$host" "$@" --data "$data"; }
say() { printf '%s\n' "$*"; }
# One call over the same way a Drift uses: standard input and output.
ask() { { printf '%s\n%s\n' '{"t":"hello","protocol":{"major":1,"minor":0},"app":"check","client":{"id":"check","name":"check"}}' "{\"t\":\"call\",\"id\":1,\"channel\":\"$1\",\"args\":[$2]}"; sleep 2; } | clean connect | grep '"t":"answer"' || true; }
want() { case "$1" in *"$2"*) say "ok   $3";; *) say "FAIL $3: $1"; exit 1;; esac; }

want "$(clean version)" '"protocol"' "version"
want "$(clean check)" '"arch":"x64"' "check"
want "$(clean status)" '"running":false' "nothing runs yet"
want "$(clean start)" "running" "started apart"
want "$(clean status)" '"running":true' "answers"
want "$(clean serve 2>&1 || true)" "another host" "one per data folder"
# What this process listens on. The port for the AIs' hooks on this computer itself has to be there: without it nothing was seen at all.
listens() { ss -ltnpH | grep "pid=$(sed 's/.*"pid":\([0-9]*\).*/\1/' "$data/host.json")," | awk '{print $4}'; }
want "$(listens)" "127.0.0.1:" "its own port on this computer"
if listens | grep -qv '^127\.0\.0\.1:'; then say "FAIL a port is open to others: $(listens)"; exit 1; fi
say "ok   no port for others"
# This folder is a temporary one: no key may lie here, whoever asks for the link of phones.
address=$(hostname -I | tr ' ' '\n' | grep -E '^(10|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\.' | head -1)
on="{\"what\":\"set\",\"on\":true,\"address\":\"$address\"}"
[ -n "$address" ] || { say "FAIL no private address to try phones with"; exit 1; }
want "$(ask host:mobile-act "$on")" '"problem":"key_place"' "no key in a temporary folder"
[ ! -e "$data/keys" ] || { say "FAIL a key folder was made"; exit 1; }
want "$(clean stop)" "stopped" "stopped"

if [ "$(sudo -n true 2>/dev/null && echo yes)" = yes ]; then
  want "$(sudo -n "$host" serve --data "$root/as-root" 2>&1 || true)" "not as root" "not as root"
  sudo -n loginctl enable-linger "$USER"
fi
export XDG_RUNTIME_DIR=/run/user/$(id -u)
for _ in $(seq 50); do [ -S "$XDG_RUNTIME_DIR/bus" ] && break; sleep 0.2; done
if systemctl --user show -p Version >/dev/null 2>&1; then
  # Where a real one lies: in the home of its user.
  safe=$(mktemp -d "$HOME/.drift-host-check.XXXXXX")
  data="$safe/data"
  want "$(clean service install)" "installed" "service installed"
  want "$(clean start)" "running" "started by systemd"
  want "$(clean status)" '"stays":"yes"' "stays on after logout"
  shown=$(ask host:mobile-act "$on")
  want "$shown" '"running":true' "phones can connect"
  port=$(printf '%s' "$shown" | sed 's/.*"running":true,"problem":"","port":\([0-9]*\).*/\1/')
  pin() { openssl s_client -connect "$address:$port" </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256; }
  want "$(stat -c '%a %U' "$data/keys" "$data/keys/mobile-key.key" | tr '\n' ',')" "700 $USER,600 $USER," "the key is closed to others"
  if [ "$(ss -ltnH "sport = :$port" | awk '{print $4}')" != "$address:$port" ]; then say "FAIL listens elsewhere: $(ss -ltn)"; exit 1; fi
  say "ok   on one private address only"
  before=$(pin)
  want "$before" "Fingerprint=" "answers with its certificate"
  pid=$(systemctl --user show -p MainPID --value drift-host)
  kill -9 "$pid"
  for _ in $(seq 100); do now=$(systemctl --user show -p MainPID --value drift-host); [ "$now" != 0 ] && [ "$now" != "$pid" ] && clean status | grep -q '"running":true' && break; sleep 0.2; done
  want "$(clean status)" '"running":true' "back by itself after a kill"
  for _ in $(seq 50); do [ -n "$(ss -ltnH "sport = :$port")" ] && break; sleep 0.2; done
  want "$(pin)" "$before" "the same key after a kill"
  words=$(journalctl --user -u drift-host --no-pager 2>/dev/null || true)
  case "$words" in *"after crashed"*) ;; *) words=$(sudo -n journalctl _SYSTEMD_USER_UNIT=drift-host.service --no-pager 2>/dev/null || true);; esac
  case "$words" in *"after crashed"*) ;; *) say "FAIL the log of the host cannot be read"; exit 1;; esac
  # Its second line: enough to know it by, and never printed.
  if { printf '%s' "$words"; cat "$data"/logs/* "$data"/mobile/*; true; } 2>/dev/null | grep -F "$(sed -n 2p "$data/keys/mobile-key.key")" >/dev/null; then say "FAIL the key is in a log or another file"; exit 1; fi
  say "ok   the key is in no log"
  want "$(ask host:mobile-act '{"what":"set","on":false}')" '"running":false' "phones off"
  [ -z "$(ss -ltnH "sport = :$port")" ] || { say "FAIL the port stays open"; exit 1; }
  want "$(clean stop)" "stopped" "stopped"
  sleep 3
  want "$(clean status)" '"running":false' "stays stopped"
  want "$(clean service remove)" "removed" "service removed"
else
  say "SKIP systemd does not answer for this user"
  # Most of what is to be shown is shown there.
  [ -z "${CI:-}" ] || exit 1
fi
