# CLAUDE.md

Drift — 보드 위에 터미널·SSH·Claude Code·PDF 카드를 펼치는 Electron 데스크톱 앱. 이 파일은 이 저장소에서 작업하는 에이전트가 지킬 규칙이다. 이어받는 작업의 현재 상태와 다음 순서는 `docs/workspace/HANDOVER.md`에 있다.

## 저장소 지도

| 경로 | 내용 |
| --- | --- |
| `apps/desktop/electron/` | Electron 메인 프로세스·IPC·MCP·정책: `main.ts`, `screen-ai.ts`, `desktop-ai.ts`, `app-blocklist.ts`, `app-control-policy.ts`, `claude-mcp.ts`, `claude-mcp-sessions.cjs`, `handoff.ts` |
| `apps/desktop/src/renderer/` | 보드 UI (Vite 렌더러, TypeScript) |
| `apps/desktop/test/` | Vitest 단위 테스트 (`test/**/*.test.ts`) |
| `apps/server/` | 자체 구축 협업 서버 (NestJS, PostgreSQL, Docker Compose). `README.md`에 설치·운영 |
| `apps/mobile/` | Android 앱 (Kotlin, Gradle). npm 워크스페이스가 아니다 |
| `docs/workspace/` | 인수인계(`HANDOVER.md`), 테스트 기준(`TESTING.md`), 설계·검증 기록(`PROGRESS.md`), 베타 배포(`BETA.md`). 직접 고친다 |
| `packages/core`, `packages/host-local`, `packages/host-ssh` | `@drift/*` npm 워크스페이스 패키지 (TS 소스를 직접 import) |
| `docs-src/` → `docs/guide/` | VitePress 가이드 원본 → 빌드 결과. `docs-src/`만 고치고 `cd docs-src && npm install && npm run build`로 다시 만든다 |
| `tools/docs-capture/` | 시험용 Electron 화면과 가이드 스크린샷(Puppeteer 별도 패키지)이 모의 데이터를 공유한다 |
| `scripts/` | `release.mjs`, `fetch-agent-desktop.mjs`, `fetch-win-openssh.mjs`, `patch-electron-name.mjs`, `after-sign-mac.cjs`, `verify.sh`, `real-ai-test.sh`(실제 AI 시험의 격리) |
| `.github/workflows/release-windows.yml` | Windows 릴리스 CI (태그 `v*` / 수동 실행) |

## 명세 고정

작업 전에 세 줄을 먼저 정하고 쉽게 바꾸지 않는다.

- **Goal** — 이번 작업이 끝내야 할 한 가지.
- **Non-goals** — 이번에 건드리지 않을 것.
- **DoD** — 실행할 검증 명령과 기대 결과(예를 들어 `npm run verify` 통과).

범위가 달라지면 코드보다 명세를 먼저 갱신한다. 없는 명령·파일명을 지어내지 말고 `package.json`과 실제 파일에서 확인한다.

## 검증 (실제 명령)

```bash
npm install          # 의존성 설치 (postinstall에서 node-pty 재빌드)
npm run typecheck    # 모든 워크스페이스 tsc --noEmit
npm test             # 데스크톱과 서버의 vitest run. 서버는 임시 PostgreSQL을 띄운다. 없으면 건너뛰고 미검증이라고 알린다
npm run build        # vite build → apps/desktop/dist(무시), dist-electron(추적)
npm run verify      # typecheck → test → build (빌드 생략은 npm run verify -- --fast)
npm run test:tasks  # 업무 엔진과 MCP, 실제 AI 호출 없음
npm run test:ui     # 시험용 Electron 렌더러와 PNG·접근성 트리
```

- `apps/desktop/dist-electron/*.js`는 저장소에 커밋된 빌드 산출물이다. 기능 변경 diff와 섞지 않는다. `verify.mjs`는 `apps/desktop/out/verify`에 따로 빌드한다.
- `npm run release`, `release:*`, `dist:*`는 검증 명령이 아니다.
- 테스트를 쓰거나 고치거나 리뷰하기 전에 [docs/workspace/TESTING.md](docs/workspace/TESTING.md)를 읽는다. 고치는 중에는 `npm run test:related -w @drift/desktop -- <파일>`로 관련 테스트만, main 병합 전에는 전체를 돌린다. 부분 통과를 전체 통과라고 쓰지 않는다.

## 크로스플랫폼 개발

제품과 검수 도구 모두 기존 공통 구현부터 찾는다. 다음으로 Node.js와 Electron, Docker 등 공통 기술을 검토하고 OS 차이가 남는 부분만 나눈다. 업무 규칙·상태·MCP·측정·시험 데이터와 정리 절차는 공유한다. 새 공통 스크립트는 TS나 JS를 우선한다. 인증 저장소, 시스템 권한, 터미널, 설치·업데이트·서명, 보안 격리는 필요한 OS에서 확인한다.

자체 UI 검수는 직접 만든 시험 창 참조만 사용한다. 실행 중인 Drift 검색·접속, 화면 전체 제어, 인증정보 복사, 이름으로 일괄 종료를 금한다. AI의 업무 조작은 공식 업무 MCP로 한정한다. [검증 환경 선택과 실제 AI 격리](docs/workspace/TESTING.md#9-실제-ai로-시험할-때의-격리)를 따른다.

## 검증·재시도 루프

1. 변경 후 검증 명령을 실행한다. **Exit 0**이면 종료 보고로 넘어간다(무엇을 실행했는지 적는다).
2. 실패하면 에러 원문을 읽고 원인을 좁혀 고친 뒤 다시 시도한다. 같은 실패에 대한 재시도는 **최대 3회**.
3. 3회 안에 풀리지 않으면 추측으로 우회하지 말고 멈춘다 — **Ask**: 지금까지 시도, 에러 로그, 의심 지점을 붙여 사용자에게 묻는다.
4. 테스트를 통과시키려고 테스트·타입 검사·안전 검사를 약화하거나 삭제하지 않는다.

## 절대 규칙 (안전 경계)

- `apps/desktop/electron/app-blocklist.ts`의 `BLOCKED_APPS`와 `app-control-policy.ts`의 앱별 허용 다이얼로그를 약화·우회·제거하지 않는다. `screen-ai.ts`(`screen_*`)와 `desktop-ai.ts`(`desktop_*`)는 같은 정책을 공유하며, 새 앱 제어 도구도 같은 정책을 통과시킨다.
- 비밀번호 차단 우회 금지: `screen-ai.ts`의 `screen_type` 비밀번호 유사 문자열 거부와 `desktop-ai.ts`의 보안 필드(sensitive ref) 입력 거부를 건드리지 않는다. 비밀번호를 읽거나 대신 입력하지 않는다.
- `docs/guide/`를 직접 수정하지 않는다. 원본은 `docs-src/`이고 빌드 결과만 커밋한다.
- 승인 없이 릴리스·배포·버전 범프(`release.mjs`, `release:*`, `dist:*`, `package.json`의 `version`), 강제 푸시(`git push --force`), 파일·브랜치·태그 삭제, PR 머지를 하지 않는다.
- 실제 AI를 부르는 macOS 시험 앱은 `scripts/real-ai-test.sh`의 검사를 통과해야 한다. Windows·Linux는 별도 격리 환경이 필요하다. 프롬프트나 도구 설정만 믿고 실제 AI를 호스트에서 실행하지 않는다.
- 비밀(SSH 비밀번호, `.env`, 토큰)을 커밋하거나 로그에 출력하지 않는다. `scripts/release.mjs`는 작업 트리에 커밋되지 않은 변경이 없고 HEAD가 `origin/main`에 포함될 때만 실행된다.

## 분업형 handoff 4칸

다른 세션·카드에 일을 넘길 때는 이 네 칸만 적는다.

```md
## 목표 (Goal) — 한 줄
## 맥락 (Context) — 결정된 것, 확인한 파일 경로:줄
## 완료 조건 (Done when) — 실행할 명령과 기대 결과
## 경계 (Guardrails) — 하지 말 것, 사용자 제약
```

## 작업 종료 보고

- **바꾼 것** — 파일 경로와 한 줄 요약
- **검증** — 실행한 명령과 실제 결과(통과/실패, 테스트 수)
- **남은 것** — 못 한 일, 확인이 필요한 것, 위험
