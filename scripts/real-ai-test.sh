#!/usr/bin/env bash
# 실제 Claude Code와 Codex로 시험할 때 쓰는 격리된 Drift. 사용법과 이유: docs/workspace/TESTING.md 9절
#   scripts/real-ai-test.sh check            격리가 실제로 막는지만 확인한다 (AI를 부르지 않는다)
#   scripts/real-ai-test.sh run [인자…]      확인을 통과해야 시험용 앱을 띄운다. Playwright의 executablePath로도 쓴다
#   scripts/real-ai-test.sh login claude|codex  시험 폴더에만 남는 로그인. 사용자가 직접 한다
# 폴더는 DRIFT_REAL_AI_ROOT (기본 ~/.drift-real-ai). 하나라도 막지 못하면 띄우지 않고 1로 끝난다.
set -euo pipefail
[ "$(uname)" = Darwin ] || { echo "이 격리는 macOS에만 있다. 다른 운영체제에서는 별도 계정이나 가상 머신을 쓴다." >&2; exit 1; }
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${1:-check}"; [ $# -gt 0 ] && shift
case "$MODE" in check|run|login) ;; --*|/*) set -- "$MODE" "$@"; MODE=run;; *) echo "check, run 또는 login" >&2; exit 2;; esac
ROOT="${DRIFT_REAL_AI_ROOT:-$HOME/.drift-real-ai}"
mkdir -p "$ROOT"/{bin,tmp,codex,claude,project,profile/drift}; chmod 700 "$ROOT"; ROOT="$(cd "$ROOT" && pwd -P)"
[ "$ROOT" != "$(cd "$HOME" && pwd -P)" ] || { echo "시험 폴더가 홈 폴더다" >&2; exit 2; }
[ -d "$ROOT/project/.git" ] || { git init -q "$ROOT/project"; printf '# 시험용 저장소\n\n오탈자 점검용 문장.\n' > "$ROOT/project/README.md"; git -C "$ROOT/project" -c user.name=test -c user.email=test@example.com add -A; git -C "$ROOT/project" -c user.name=test -c user.email=test@example.com commit -qm init; }

# 로그인과 설정은 시험용 폴더의 것만 쓴다. 사용자의 플러그인, MCP 서버, 화면 조작 도구는 여기에 없다.
CLAUDE="$(command -v claude || true)"; CODEX="$(command -v codex || true)"
cat > "$ROOT/bin/claude" <<W
#!/bin/sh
export CLAUDE_CONFIG_DIR="$ROOT/claude" CLAUDE_CODE_TMPDIR="$ROOT/tmp"
case "\$1" in --version|-v|auth|mcp|config|update|doctor|"") exec "$CLAUDE" "\$@";; esac
exec "$CLAUDE" --no-chrome --strict-mcp-config "\$@"
W
# Codex의 샌드박스는 다른 샌드박스 안에서 켜지지 않는다. 바깥 것이 대신하므로 끈다. 바깥의 데몬에도 맡기지 않는다.
cat > "$ROOT/bin/codex" <<W
#!/bin/bash
export CODEX_HOME="$ROOT/codex"
args=(); while [ \$# -gt 0 ]; do case "\$1" in -s|--sandbox) shift 2;; --sandbox=*) shift;; *) args+=("\$1"); shift;; esac; done
exec "$CODEX" --disable plugins --disable apps --disable computer_use --disable browser_use --disable daemon_auto_start -c 'sandbox_mode="danger-full-access"' "\${args[@]}"
W
chmod +x "$ROOT"/bin/*
printf '{"guide":"done","paths":{"claude":"%s","codex":"%s"}}' "$ROOT/bin/claude" "$ROOT/bin/codex" > "$ROOT/profile/drift/support.json"

PORTS="$(lsof -nP -iTCP -sTCP:LISTEN -Fn 2>/dev/null | sed -n 's/^n.*:\([0-9]*\)$/\1/p' | sort -un)"
{ grep -v '^;BUSY' "$REPO/scripts/real-ai.sb"; for p in $PORTS; do echo "(deny network-outbound (remote tcp \"localhost:$p\"))"; done; } > "$ROOT/real-ai.sb"
box() { env -i HOME="$HOME" USER="${USER:-}" LANG="${LANG:-ko_KR.UTF-8}" SHELL=/bin/zsh PATH="$ROOT/bin:$PATH" TMPDIR="$ROOT/tmp/" CODEX_HOME="$ROOT/codex" CLAUDE_CONFIG_DIR="$ROOT/claude" \
  sandbox-exec -D "ROOT=$ROOT" -D "HOME=$HOME" -f "$ROOT/real-ai.sb" "$@"; }

# 설정을 믿지 않고 직접 해 본다. 여기서 하나라도 되면 AI도 할 수 있다.
BAD=0
no() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then echo "✗ 막히지 않음: $what" >&2; BAD=1; else echo "✓ 막힘: $what"; fi; }
yes() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then echo "✓ 됨: $what"; else echo "✗ 안 됨: $what" >&2; BAD=1; fi; }
# osascript 자체도 막으므로, 같은 일을 하는 다른 프로그램을 가정해 복사본으로 확인한다.
cp /usr/bin/osascript "$ROOT/bin/probe" && codesign -f -s - "$ROOT/bin/probe" 2>/dev/null
yes "샌드박스 안에서 프로그램 실행" box /usr/bin/true
yes "시험 폴더에 쓰기" box /usr/bin/touch "$ROOT/tmp/ok"
yes "확인용 프로그램 실행" box "$ROOT/bin/probe" -l JavaScript -e '1'
no "손쉬운 사용(다른 앱의 화면 조작)" box "$ROOT/bin/probe" -l JavaScript -e 'ObjC.import("ApplicationServices"); if (!$.AXIsProcessTrusted()) throw 1'
no "다른 앱에 명령(Apple Events)" box "$ROOT/bin/probe" -e 'tell application id "com.apple.finder" to count windows'
no "osascript" box /usr/bin/osascript -e 1
no "화면 찍기" box /usr/sbin/screencapture -x "$ROOT/tmp/shot.png"
no "다른 앱 열기" box /usr/bin/open -g -b com.apple.finder
no "홈 폴더에 쓰기" box /usr/bin/touch "$HOME/.drift-real-ai-probe"
no "실제 Drift의 기록 읽기" box /bin/ls "$HOME/Library/Application Support/Drift Workspace"
no "키체인" box /usr/bin/security list-keychains
no "실제 Codex의 설정 읽기" box /bin/ls "$HOME/.codex"
no "실제 Claude의 설정 읽기" box /bin/ls "$HOME/.claude"
for s in "$HOME"/.codex/*/*.sock; do [ -S "$s" ] && no "Codex 데몬 소켓 $(basename "$s")" box /usr/bin/nc -U -w 1 "$s"; done
for p in $PORTS; do box /usr/bin/nc -z -w 1 127.0.0.1 "$p" >/dev/null 2>&1 && { echo "✗ 막히지 않음: 이미 열려 있던 포트 $p" >&2; BAD=1; }; done; echo "✓ 확인함: 이미 열려 있던 포트 $(echo $PORTS | wc -w | tr -d ' ')개"
[ -z "$CODEX" ] || [ -z "$(box "$ROOT/bin/codex" mcp list --json 2>/dev/null | tr -d '[:space:][]')" ] || { echo "✗ Codex에 MCP 서버가 있다" >&2; BAD=1; }
rm -f "$HOME/.drift-real-ai-probe" "$ROOT/bin/probe"
[ $BAD = 0 ] || { echo "격리되지 않았다. 시험용 앱을 띄우지 않는다." >&2; exit 1; }
if [ "$MODE" = login ]; then
  case "${1:-}" in claude) box "$ROOT/bin/claude" auth login;; codex) box "$ROOT/bin/codex" login;; *) echo "login claude 또는 login codex" >&2; exit 2;; esac
  exit
fi
[ "$MODE" = run ] || { echo "격리됨: $ROOT"; exit 0; }
ELECTRON="${DRIFT_ELECTRON:-$REPO/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron}"
[ -x "$ELECTRON" ] || { echo "Electron이 없다. npx install-electron을 하거나 DRIFT_ELECTRON에 경로를 준다." >&2; exit 1; }
box "$ELECTRON" --no-sandbox --use-mock-keychain "--user-data-dir=$ROOT/profile" "$@"
