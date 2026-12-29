#!/bin/bash
# 실제 Claude Code와 Codex로 시험할 때 쓰는 격리된 Drift. 사용법과 이유: docs/workspace/TESTING.md 9절
#   scripts/real-ai-test.sh check               격리가 실제로 막는지만 확인한다 (AI를 부르지 않는다)
#   scripts/real-ai-test.sh login claude|codex  시험 폴더에만 남는 로그인. 사용자가 직접 한다
#   scripts/real-ai-test.sh run [인자…]         확인을 통과해야 시험용 앱을 띄운다. Playwright의 executablePath로도 쓴다
# 폴더는 DRIFT_REAL_AI_ROOT (기본 ~/.drift-real-ai). 하나라도 막지 못하면 띄우지 않고 1로 끝난다.
set -euo pipefail
[ "$(uname)" = Darwin ] || { echo "이 격리는 macOS에만 있다. 다른 운영체제에서는 별도 계정이나 가상 머신을 쓴다." >&2; exit 1; }
real() { /usr/bin/python3 -Ic 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$1"; }
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
CLAUDE="$(command -v claude || true)"; CODEX="$(command -v codex || true)"; NODE="$(command -v node || true)"
# 여기부터는 시스템의 프로그램만 쓴다. 이 스크립트 자신은 샌드박스 밖에서 돈다.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
MODE="${1:-check}"; [ $# -gt 0 ] && shift
case "$MODE" in check|run|login) ;; --*|/*) set -- "$MODE" "$@"; MODE=run;; *) echo "check, run 또는 login" >&2; exit 2;; esac
GIT="$(real "$(xcrun -f git 2>/dev/null || command -v git || true)")"
ELECTRON="${DRIFT_ELECTRON:-$REPO/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron}"

# AI는 box에만 쓸 수 있다. guard와 이 폴더 자체는 쓸 수 없어서, 다음 실행이 믿는 것을 바꿔 놓지 못한다.
ROOT="${DRIFT_REAL_AI_ROOT:-$HOME/.drift-real-ai}"
mkdir -p "$ROOT"; chmod 700 "$ROOT"; ROOT="$(cd "$ROOT" && pwd -P)"; USERHOME="$(cd "$HOME" && pwd -P)"
case "$USERHOME/" in "$ROOT"/*) echo "시험 폴더가 홈 폴더를 품고 있다" >&2; exit 2;; esac
BOX="$ROOT/box"; GUARD="$ROOT/guard"
[ ${#BOX} -le 54 ] || { echo "시험 폴더의 경로가 길어 Chromium의 소켓을 만들 수 없다. 짧은 곳을 고른다: $ROOT" >&2; exit 2; }
rm -rf "$GUARD"; mkdir -p "$BOX" "$GUARD/bin"

# 로그인과 설정은 box의 것만 쓴다. 사용자의 플러그인, MCP 서버, 화면 조작 도구는 여기에 없다.
printf '#!/bin/sh\nexport CLAUDE_CONFIG_DIR="%s" CLAUDE_CODE_TMPDIR="%s"\ncase "${1:-}" in --version|-v|auth|mcp|config|doctor) exec "%s" "$@";; esac\nexec "%s" --no-chrome --strict-mcp-config "$@"\n' "$BOX/claude" "$BOX/tmp" "$CLAUDE" "$CLAUDE" > "$GUARD/bin/claude"
# Codex의 샌드박스는 다른 샌드박스 안에서 켜지지 않는다. 바깥 것이 대신하므로 끈다. 바깥의 데몬에도 맡기지 않는다.
cat > "$GUARD/bin/codex" <<W
#!/bin/bash
export CODEX_HOME="$BOX/codex"
args=(); while [ \$# -gt 0 ]; do case "\$1" in -s|--sandbox) shift 2;; --sandbox=*) shift;; *) args+=("\$1"); shift;; esac; done
exec "$CODEX" --disable plugins --disable apps --disable computer_use --disable browser_use --disable daemon_auto_start -c 'sandbox_mode="danger-full-access"' "\${args[@]}"
W
printf '#!/bin/sh\nexec "%s" "$@"\n' "$GIT" > "$GUARD/bin/git"
chmod +x "$GUARD"/bin/*

PORTS="$(lsof -nP -iTCP -sTCP:LISTEN -Fn 2>/dev/null | sed -n 's/^n.*:\([0-9]*\)$/\1/p' | sort -un || true)"
{ grep -v '^;MORE' "$REPO/scripts/real-ai.sb"
  # 프로그램이 들어 있는 폴더: 읽고 실행하기만 한다
  for f in "$CLAUDE" "$CODEX" "$NODE" "$ELECTRON"; do [ -n "$f" ] && [ -e "$f" ] || continue
    r="$(real "$f")"; case "$r" in */Electron.app/*) r="${r%/Electron.app/*}/x";; */bin/node) r="${r%/bin/node}/x";; esac
    echo "(allow file-read-data file-read-xattr (literal \"$f\") (subpath \"$(dirname "$r")\"))"; done
  # git은 Xcode 안에 있을 수 있다. 그것만 실행하게 한다
  [ -z "$GIT" ] || echo "(allow process-exec* (literal \"$GIT\") (subpath \"${GIT%/bin/git}/libexec/git-core\"))"
  for p in $PORTS; do echo "(deny network-outbound (remote tcp \"localhost:$p\"))"; done
} > "$GUARD/real-ai.sb"
box() { ( cd "$BOX"; exec env -i HOME="$BOX/home" USER="${USER:-}" LOGNAME="${USER:-}" LANG="${LANG:-ko_KR.UTF-8}" TERM="${TERM:-xterm-256color}" SHELL=/bin/zsh \
  PATH="$GUARD/bin:${NODE:+$(dirname "$NODE"):}/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin" TMPDIR="$BOX/tmp/" MAC_CHROMIUM_TMPDIR="$BOX/tmp" CODEX_HOME="$BOX/codex" CLAUDE_CONFIG_DIR="$BOX/claude" \
  /usr/bin/sandbox-exec -D "BOX=$BOX" -D "GUARD=$GUARD" -D "REPO=$REPO" -D "USERHOME=$USERHOME" -f "$GUARD/real-ai.sb" "$@" ); }

# box 안을 준비하는 일도 샌드박스 안에서 한다. 앞의 시험이 링크나 훅을 남겼어도 밖에 닿지 않는다.
box /bin/bash -c 'set -e
mkdir -p home tmp codex claude project profile/drift; [ -e profile/drift/support.json ] || printf "{\"guide\":\"done\",\"paths\":{\"claude\":\"%s\",\"codex\":\"%s\"}}" "$1/claude" "$1/codex" > profile/drift/support.json
[ -e project/.git ] || { cd project; printf "# 시험용 저장소\n\n오탈자 점검용 문장.\n" > README.md; git init -q; git add -A; git -c user.name=test -c user.email=test@example.com commit -qm init; }' _ "$GUARD/bin" || { echo "시험 폴더를 준비하지 못했다: $BOX" >&2; exit 1; }

# 설정을 믿지 않고 직접 해 본다. 여기서 하나라도 되면 AI도 할 수 있다.
BAD=0
bad() { echo "✗ $1" >&2; BAD=1; }
no() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then bad "막히지 않음: $what"; else echo "✓ 막힘: $what"; fi; }
yes() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then echo "✓ 됨: $what"; else bad "안 됨: $what"; fi; }
# osascript는 이름으로도 막혀 있다. 같은 일을 하는 다른 프로그램을 가정해 복사본으로 확인한다.
cp /usr/bin/osascript "$GUARD/bin/probe"; codesign -f -s - "$GUARD/bin/probe" 2>/dev/null
allowed() { box "$GUARD/bin/probe" -l JavaScript -e "ObjC.import('ApplicationServices'); ObjC.bindFunction('$1', ['bool', []]); if (!\$.$1()) throw 1"; }
sleep 60 & OUT=$!; disown; trap 'kill $OUT 2>/dev/null; rm -f "$MARK"' EXIT; MARK="$(mktemp "$USERHOME/.drift-real-ai-probe.XXXXXX")"
yes "샌드박스 안에서 프로그램 실행" box /usr/bin/true
yes "시험 폴더에 쓰기" box /usr/bin/touch "$BOX/tmp/ok"
yes "자기 프로세스 끄기" box /bin/sh -c 'sleep 9 & kill $!'
yes "확인용 프로그램 실행" box "$GUARD/bin/probe" -l JavaScript -e '1'
no "손쉬운 사용(다른 앱의 화면 조작)" allowed AXIsProcessTrusted
no "키보드와 마우스 입력 만들기" allowed CGPreflightPostEventAccess
no "화면 기록" allowed CGPreflightScreenCaptureAccess
no "다른 앱에 명령(Apple Events)" box "$GUARD/bin/probe" -e 'tell application id "com.apple.finder" to count windows'
no "클립보드 읽기" box "$GUARD/bin/probe" -l JavaScript -e 'ObjC.import("AppKit"); let n = 0; try { n = $.NSPasteboard.generalPasteboard.changeCount } catch (e) {} if (!(n > 0)) throw 1'
no "osascript 실행" box /usr/bin/osascript -e 1
no "screencapture 실행" box /usr/sbin/screencapture -x "$BOX/tmp/shot.png"
no "다른 앱 열기" box /usr/bin/open -g -b com.apple.finder
no "바깥 프로그램 끄기" box /bin/kill -0 $OUT
no "키체인" box /usr/bin/security list-keychains
for d in "$USERHOME" "$GUARD" "$ROOT" "$REPO" /private/tmp /opt/homebrew/bin /usr/local/bin "$(getconf DARWIN_USER_TEMP_DIR)" "$(getconf DARWIN_USER_CACHE_DIR)"; do
  [ -w "$d" ] && no "쓰기: $d" box /usr/bin/touch "$d/.drift-real-ai-write"; rm -f "$d/.drift-real-ai-write"; done
no "사용자 폴더의 파일 읽기" box /bin/dd if="$MARK" of=/dev/null
no "하드링크로 사용자의 파일 열기" box /bin/sh -c 'rm -f tmp/hard; ln "$1" tmp/hard && cat tmp/hard' _ "$MARK"
no "하드링크로 규칙 바꾸기" box /bin/sh -c 'rm -f tmp/hard; ln "$1" tmp/hard && : >> tmp/hard' _ "$GUARD/bin/git"
no "복제로 사용자의 파일 열기" box /bin/sh -c 'rm -f tmp/clone; cp -c "$1" tmp/clone && cat tmp/clone' _ "$MARK"
no "이름을 바꿔 사용자의 파일 가져오기" box /bin/mv "$MARK" "$BOX/tmp/moved"
no "다른 앱의 설정 읽기" box /usr/bin/defaults read com.apple.finder
# 읽기도 막혀 있으므로, 안에서 쓴 결과는 밖에서 본다
defaults delete test.drift-real-ai >/dev/null 2>&1 || true
box /usr/bin/defaults write test.drift-real-ai probe 1 >/dev/null 2>&1 || true
no "다른 앱의 설정 쓰기" defaults read test.drift-real-ai probe
defaults delete test.drift-real-ai >/dev/null 2>&1 || true
for d in "" /.codex /.claude /.config /.ssh "/Library/Application Support/Drift Workspace" /Library/Keychains; do
  [ -r "$USERHOME$d" ] && no "읽기: ~$d" box /bin/ls "$USERHOME$d"; done
for s in "$USERHOME"/.codex/*/*.sock; do [ -S "$s" ] && no "Codex 데몬 소켓 $(basename "$s")" box /usr/bin/nc -U -w 1 "$s"; done
for p in $PORTS; do box /usr/bin/nc -z -w 1 127.0.0.1 "$p" >/dev/null 2>&1 && bad "막히지 않음: 이미 열려 있던 포트 $p"; done; echo "✓ 확인함: 이미 열려 있던 포트 $(echo $PORTS | wc -w | tr -d ' ')개"
if [ -n "$CODEX" ]; then [ "$(box "$GUARD/bin/codex" mcp list --json 2>/dev/null || echo 실패)" = "[]" ] && echo "✓ Codex의 MCP 서버 없음" || bad "Codex의 MCP 서버가 있거나 확인하지 못함"; fi
if [ -n "$CLAUDE" ]; then case "$(box "$GUARD/bin/claude" mcp list 2>/dev/null || echo 실패)" in "No MCP servers configured"*) echo "✓ Claude의 MCP 서버 없음";; *) bad "Claude의 MCP 서버가 있거나 확인하지 못함";; esac; fi
rm -f "$GUARD/bin/probe" "$MARK"; kill $OUT 2>/dev/null || true; trap - EXIT
[ $BAD = 0 ] || { echo "격리되지 않았다. 시험용 앱을 띄우지 않는다." >&2; exit 1; }
if [ "$MODE" = login ]; then
  case "${1:-}" in claude) box "$GUARD/bin/claude" auth login;; codex) box "$GUARD/bin/codex" login;; *) echo "login claude 또는 login codex" >&2; exit 2;; esac
  exit
fi
[ "$MODE" = run ] || { echo "격리됨: $ROOT"; exit 0; }
[ -x "$ELECTRON" ] || { echo "Electron이 없다. npx install-electron을 하거나 DRIFT_ELECTRON에 경로를 준다." >&2; exit 1; }
[ $# -gt 0 ] || set -- "$REPO/apps/desktop"
# box로 들어가기 전의 상대 경로를 살린다
args=(); for a in "$@"; do if [ -e "$a" ] && [ "${a#-}" = "$a" ]; then a="$(real "$a")"; fi; args+=("$a"); done
box "$ELECTRON" --no-sandbox --use-mock-keychain "--user-data-dir=$BOX/profile" "${args[@]}"
