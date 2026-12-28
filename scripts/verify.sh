#!/usr/bin/env bash
# Drift 최소 검증 루프: typecheck -> test -> build
#
#   scripts/verify.sh          # 전체 (typecheck, test, build)
#   scripts/verify.sh --fast   # build 생략 (typecheck, test)
#
# 환경변수: VERIFY_SKIP_BUILD=1 로도 build를 생략할 수 있다.
# 실패한 단계에서 멈추고 그 단계의 종료 코드로 끝난다.
# 서버 통합 검사는 PostgreSQL이 있어야 실행된다. 없으면 "미검증"으로 적고,
# 서버를 바꾼 상태라면 통과로 치지 않고 종료 코드 3으로 끝난다.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

SKIP_BUILD="${VERIFY_SKIP_BUILD:-0}"
for arg in "$@"; do
  case "$arg" in
    --fast) SKIP_BUILD=1 ;;
    -h|--help)
      sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "verify: unknown option '$arg' (use --fast or --help)" >&2
      exit 2
      ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "verify: node를 찾을 수 없습니다. Node.js >= 22를 설치하세요." >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "verify: Node.js >= 22가 필요합니다 (현재 $(node -v))." >&2
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "verify: node_modules가 없습니다. 먼저 'npm install'을 실행하세요." >&2
  exit 1
fi

# apps/desktop/dist-electron/*.js 는 저장소에 커밋된 빌드 산출물이다.
# build 전에 깨끗했다면 build가 바꾼 내용을 원복해 기능 변경 diff와 섞지 않는다.
DIST_ELECTRON_CLEAN=0
if git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 \
  && git -C "$ROOT" diff --quiet -- apps/desktop/dist-electron; then
  DIST_ELECTRON_CLEAN=1
fi

# DB 없이 건너뛴 서버 통합 검사를 통과와 섞지 않는다.
SERVER_DB="$(node apps/server/scripts/test.mjs --probe)" || SERVER_DB=""
SERVER_CHANGED=0
if [ -n "$(git status --porcelain -- apps/server 2>/dev/null)" ] \
  || ! git diff --quiet origin/main...HEAD -- apps/server 2>/dev/null; then
  SERVER_CHANGED=1
fi

STEPS="typecheck test"
if [ "$SKIP_BUILD" != "1" ]; then STEPS="$STEPS build"; fi

FAILED=0
SUMMARY=""
for step in $STEPS; do
  echo ""
  echo "▶ $step"
  case "$step" in
    typecheck) npm run typecheck ;;
    test) npm test ;;
    build) npm run build ;;
  esac
  code=$?
  if [ "$code" -ne 0 ]; then
    SUMMARY="$SUMMARY
  ✘ $step (exit $code)"
    FAILED=$code
    break
  fi
  SUMMARY="$SUMMARY
  ✔ $step"
  if [ "$step" = "test" ]; then
    if [ -n "$SERVER_DB" ]; then
      SUMMARY="$SUMMARY
  ✔ 서버 통합 검사 (DB: $SERVER_DB)"
    else
      SUMMARY="$SUMMARY
  – 서버 통합 검사: 미검증 (PostgreSQL 없음, apps/server/README.md 참고)"
    fi
  fi
done

if [ "$SKIP_BUILD" != "1" ] && [ "$DIST_ELECTRON_CLEAN" = "1" ] \
  && ! git -C "$ROOT" diff --quiet -- apps/desktop/dist-electron; then
  git -C "$ROOT" checkout -- apps/desktop/dist-electron
  echo ""
  echo "↺ apps/desktop/dist-electron 변경을 원복했습니다 (커밋된 빌드 산출물)."
fi

echo ""
echo "검증 요약:$SUMMARY"
if [ "$FAILED" -eq 0 ] && [ -z "$SERVER_DB" ] && [ "$SERVER_CHANGED" = "1" ]; then
  echo "미검증 — 서버를 바꿨지만 서버 통합 검사를 실행하지 못했습니다."
  FAILED=3
elif [ "$FAILED" -eq 0 ] && [ -z "$SERVER_DB" ]; then
  echo "통과 (서버 통합 검사는 미검증, 서버 변경 없음)"
elif [ "$FAILED" -eq 0 ]; then
  echo "통과"
else
  echo "실패 — 위 에러를 읽고 고친 뒤 다시 실행하세요 (같은 실패 최대 3회)."
fi
exit "$FAILED"
