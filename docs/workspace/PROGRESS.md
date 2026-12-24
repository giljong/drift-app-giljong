# AI 작업실 진행 기록 (인계 문서)

다른 PC·세션에서 이어받을 때 이 파일부터 읽는다. 작업 단위가 끝날 때마다 고친다.

- 브랜치: `feature/personal-ai-workspace` (원격에 푸시함. main 병합·강제 푸시·외부 릴리스 금지)
- 규칙: 저장소 루트 `CLAUDE.md`. `apps/desktop/dist-electron`은 기능 커밋에 넣지 않는다(빌드 뒤 `git checkout -- apps/desktop/dist-electron`).
- 검증: 루트에서 `npm install` → `./scripts/verify.sh` (타입 검사 → 테스트 → 빌드)

## 단계

| 단계 | 상태 | 커밋 |
| --- | --- | --- |
| 1차: 업무 카드, 위임, 독립 QA, 사용량 | 완료 | `d5723df` |
| 2차: 인수인계, 검수 판단, 협업 업무 연결 | 완료 | `1bcf74a`, `b23fb40` |
| 3차-1: 범용 업무, 결정 카드, 결과물, 기억 | 진행 중 | |
| 3차-2: Cursor·DeepSeek·사용자 정의 AI, 라우팅 | 예정 | |
| 3차-3: 협업 서버와 팀 업무 | 예정 | |
| 3차-4: 온보딩, 피드백, 앱 식별자 분리 | 예정 | |
| 3차-5: 모바일 연결 서비스 | 예정 | |
| 3차-6: Android 앱, APK | 예정 | |
| 통합 검증, 설치 파일, 보고서 | 예정 | |

## 코드 위치 (`apps/desktop`)

| 파일 | 내용 |
| --- | --- |
| `src/shared/task-core.ts` | 업무 모델과 입출력 없는 규칙(상태 전이, 배정, 계정, 지시문) |
| `src/shared/qa-plan.ts` | 바뀐 내용으로 검수 필요 여부 판단 |
| `src/shared/task-handoff.ts`, `task-origin.ts` | 인수인계 노트, 협업 원본 추적 |
| `electron/tasks/engine.ts` | 업무 엔진. 모든 입출력은 `deps`로 받아 단위 테스트로 전체 흐름을 돌린다 |
| `electron/tasks/service.ts` | 엔진을 Electron·git·PTY·IPC에 연결 |
| `electron/tasks/tools.ts` | AI가 부르는 MCP 도구 |
| `electron/qa-browser.ts` | 화면 QA 전용 브라우저(화면 밖에서 그림) |
| `src/renderer/tasks-*.ts` | 업무 화면 |

## 주요 결정

1. **상태 판단과 집계에 AI를 쓰지 않는다.** 이벤트(훅, MCP 호출, 터미널 상태)만으로 다음 행동을 정한다.
2. **대표 AI는 역할이다.** 별도 총괄 세션을 띄우지 않고, 단순한 업무는 한 세션이 끝까지 한다.
3. **AI 연결은 실행 도구와 모델 제공사를 나눈다.** 실행 도구는 Claude Code, Codex, Gemini CLI, Cursor(또는 후속 `grok`) CLI. DeepSeek 등 Anthropic 호환 API는 Claude Code로, Responses 호환 API는 Codex로 돌린다. 도구 호출·파일 권한·이어받기를 다시 만들지 않는다.
4. **API 키는 AI 세션에 주지 않는다.** 앱 안의 로컬 중계가 키를 붙이고 사용량을 잰다. 저장은 Electron `safeStorage`.
5. **OpenCode는 넣지 않는다.** 위 방식으로 DeepSeek·OpenRouter·Ollama가 이미 연결되고, 세션·권한 체계가 하나 더 늘어난다. Chat Completions만 되는 서버가 꼭 필요해지면 다시 본다.
6. **결정 카드는 상태에서 계산한다.** 질문·승인·검수 실패·한도 등을 한 목록으로 보여 주고, 데스크톱과 모바일이 같은 처리 함수를 쓴다. 이미 처리된 카드는 다시 실행되지 않는다.
7. **협업 서버는 따로 배포한다**(`apps/server`: NestJS, PostgreSQL, Drizzle, Socket.IO). 개인 모드는 서버 없이 동작한다. 개인 AI의 대화·프롬프트·계정·경로는 서버로 보내지 않는다.
8. **모바일은 PC에 직접 연결한다.** 자체 인증서를 QR로 고정한 TLS, 기기별 토큰. 외부에서는 Tailscale 같은 사설망을 쓴다. 알림은 앱의 상시 연결이 기본이고 FCM은 선택이다.
9. **Infinitary(MIT)는 구조만 참고하고 코드는 옮기지 않았다.** 옮기게 되면 `THIRD_PARTY_NOTICES`에 고지한다.

## 환경에서 확인한 사실

- Cursor 공식 문서는 `docs.grok.com/build`(Grok Build)로 넘어간다. 후속 CLI는 `grok`이다.
- 개발 PC의 `cursor-agent`는 Windows 애플리케이션 제어 정책이 네이티브 모듈을 막아 실행되지 않는다. 우회하지 않는다.
- Codex 0.180의 `codex resume`은 `--add-dir`를 거절한다.
- 창이 가려지거나 최소화되면 Chromium이 프레임을 그리지 않는다(웹 카드 캡처 불가). 그래서 검수용 브라우저는 화면 밖 렌더링을 쓴다.
- Windows에서는 프로세스 생성이 느려 git을 많이 부르는 테스트가 부하에 약하다. 그런 테스트는 `process` 프로젝트에서 하나씩 돌린다.

## 2차 검증 결과

- `./scripts/verify.sh` 통과. 테스트 45파일 438개(1차 기준선의 실패 11개 모두 해결, 시간 제한은 늘리지 않음).
- 실제 앱과 실제 Claude·Codex로 확인: 작업 중 인수인계 왕복, 한도 도달 뒤 대기·자동 인계(한도는 모의), 앱 재시작 뒤 이어받기, 창을 가리거나 최소화한 상태의 화면 QA, 재시도, 문서만 바꾼 업무의 검수 생략.
- 미검증: 실제 한도 소진, Gemini(미설치), SSH 원격 업무, 실제 팀 인박스 서버(모의 서버로만 확인).

## 남은 일

위 단계 표의 "예정" 항목.
