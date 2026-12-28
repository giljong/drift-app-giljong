# Drift 테스트 적정성 분석: 개선 후보 전체 목록

줄 번호와 아래 표의 "현재"는 분석 기준 커밋 a329d73의 `apps/desktop/test/<파일>.test.ts`를 가리킨다. 2026-12-29에 1순위 35개와 2순위 38개를 적용했다. 각 행의 **최종 처리**가 실제 결과다.

## 적용 결과 (2026-12-29)

| | 전 | 후 |
|---|--:|--:|
| 데스크톱 | 1,452 | 1,405 |
| 협업 서버 | 27 (실제 실행 0) | 27 (실제 실행 27) |
| Android | 33 | 32 |

- **3순위 33개는 고치지 않았다.** 해당 파일을 고칠 때 참고한다. 옮기거나 지우기 전에 그 행의 "남는 검증"이 아직 있는지 확인한다.
- **이름과 다르게 아무것도 막지 못하던 것.** `task-modes:106`은 검사 실패를 무시해도 통과했고, MCP 등록 사례 3개는 소스에 글자가 있는지만 봤다. `issues`의 GitLab 사례는 글을 보내지 않았고, `task-activity`의 "일하는 동안만"은 멈춘 뒤 새 기록을 넣지 않았다. 모두 실제 결과를 보게 고쳤다.
- **순서에 기대던 것.** `mobile` 사례 중 5개는 앞선 사례가 화면 언어를 영어로 바꿔 놓아야만 통과했다. `mobile-view`는 언어를 직접 정한다.
- **제거한 제품 코드.** `src/renderer/agent-stall.ts` 전체, `verify-core.ts`의 `resolveVerifyCommands`와 `hasCodeChanges`, `support.ts`의 `readLogin` 중 Claude 분기. 앞의 셋은 데스크톱, 서버, 모바일, 공통 패키지, 스크립트, 문서 원본에서 이름으로 찾아 정의와 테스트 말고는 쓰는 곳이 없음을 확인했다. 렌더러와 메인에는 이름을 조합해 부르는 동적 import가 없고, preload나 IPC로 내보내지도 않으며, 운영체제별 분기에도 없다. Claude의 로그인 답은 `loginStatus`가 먼저 처리해 그 분기에 닿지 않았다.
- **보강.** 권한 검사를 바꾼 변경의 `access` 위험(`qa-plan`), 빈 검사 명령(`verify-runner`), GitLab에 보내는 글(`issues`), 멈춘 Codex 기록(`task-activity`).
- **Android.** `RulesTest`의 재전송 사례를 `FollowUpTest`의 같은 사례에 합치고 거절 단언을 옮겼다.
- **서버.** `isAppAddress`는 DB 없이 도는 `rules.test.ts`로, "서버 없이는 아무것도 하지 않는다"는 데스크톱의 `team-sync`로 옮겼다.

### 변이 검사

합치거나 없앤 뒤에도 같은 결함을 잡는지 판단이 필요한 규칙 29곳을 하나씩 깨뜨렸다. 27곳에서 남은 테스트가 실패했다. 나머지 두 곳은 `removeWorktree`가 주 폴더와 저장하지 않은 작업을 스스로 거르는 조건인데, 지워도 `git worktree remove`가 똑같이 거부해 결과가 달라지지 않는다. `--force`까지 더하면 테스트가 실패한다.

검수 판정(검사 실패, `access`), MCP 도착 주소 2, GitLab 명령, 활동 추적, worktree 3, 빈 검사 명령, 예약 경계 4, 모델 이름 2, ACP의 Ctrl+C, AI 상태 4, 배포 뒤 확인, PATH 재탐지, 로그인 답, Git 없는 폴더, 멈춘 업무 문구, 슬라이드 나누기, 이름 검색, 코드 파일만 고르기다.

## 분석 당시의 집계

| 영역 | 현재 | 유지 | 통합 | 이동 | 다른 계층 | 구현 세부 | 제거 고려 | 개선 후 |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| 업무 엔진 | 246 | 231 | 5 | 2 | 2 | 1 | 5 | 232 |
| 검수·검증 판정 | 204 | 193 | 5 | 1 | 1 | 1 | 3 | 195 |
| Git·실행 환경 | 292 | 282 | 4 | 2 | 0 | 0 | 4 | 284 |
| AI 계정·인증·CLI | 425 | 397 | 5 | 0 | 9 | 4 | 10 | 398 |
| 외부 연동 | 107 | 102 | 4 | 0 | 0 | 1 | 0 | 103 |
| UI·모바일·기타 | 178 | 141 | 10 | 20 | 5 | 1 | 1 | 162 |
| 합계 | 1452 | 1346 | 33 | 25 | 17 | 8 | 23 | 1374 |

서버 테스트 desktop-client:95를 데스크톱으로 옮기면 데스크톱은 하나 늘어난다.

## 1순위: 검증이 실제로 나아지는 것

| 위치 | 사례 | 분류 | 근거와 남는 검증 | 개선 방향 | 수 변화 | 최종 처리 |
|---|---|---|---|---|--:|---|
| task-modes:106 | is not waved through when the project's own checks fail | 이동 | 변경 내용이 미상이라 검사 실패를 무시해도 통과함. 완료 차단은 task-engine:878, task-check-gate:17 | qa-plan:72에 policy risk + 무해한 변경 + 검사 실패 조건으로 흡수 | -1 | 완료. qa-plan:72에 실패와 오류 두 경우를 넣음 |
| agent-stall:9 | flags a coordinator that never spoke | 제거 고려 | leadStall을 부르는 제품 코드가 없음 | 제품 파일 agent-stall.ts와 함께 제거 | -1 | 완료 |
| agent-stall:13 | is quiet when the coordinator spoke last | 제거 고려 | leadStall을 부르는 제품 코드가 없음 | 제품 파일 agent-stall.ts와 함께 제거 | -1 | 완료 |
| agent-stall:18 | waits while agents are still working | 제거 고려 | leadStall을 부르는 제품 코드가 없음 | 제품 파일 agent-stall.ts와 함께 제거 | -1 | 완료 |
| agent-stall:23 | flags an unanswered result once agents are done | 제거 고려 | leadStall을 부르는 제품 코드가 없음 | 제품 파일 agent-stall.ts와 함께 제거 | -1 | 완료 |
| agent-stall:28 | still flags a start stall even if a job exists | 제거 고려 | leadStall을 부르는 제품 코드가 없음 | 제품 파일 agent-stall.ts와 함께 제거 | -1 | 완료 |
| task-economy:257 | takes a request that names a source file for development, wherever it is made | 이동 | 순수 규칙인데 process 묶음에 있음 | task-decisions의 detectKind 표로 이동 | 0 | 완료. 표 옆에 사례 그대로 이동 |
| verify-core:68 | prefers configured commands and reports the source | 제거 고려 | resolveVerifyCommands는 제품에서 쓰이지 않음. 실제 경로는 verify-runner:230 | 빈 배열이면 none 단언을 verify-runner:230에 더한 뒤 함수와 함께 제거 | -1 | 완료 |
| verify-core:99 | filters and checks lists | 제거 고려 | hasCodeChanges는 제품에서 쓰이지 않음. filterCodeFiles는 verify-core:84, verify-runner:178 | 함수와 함께 제거 | -1 | 완료 |
| place:137 | removes a worktree, but neither the main folder nor unsaved work | 이동 | 대상이 원격 사본이 아닌 removeWorktree이고 Windows에서 건너뜀 | git-changes로 이동해 Windows에서도 실행 | 0 | 완료. git-changes의 작은 저장소에서 실행 |
| git-changes:204 | numbers lines and pairs removed with added | 이동 | 순수 화면 함수 splitRows인데 process 묶음에 있음 | git-lanes 등 unit 묶음으로 이동 | 0 | 완료. git-lanes로 이동 |
| claude-mcp-source:10 | lists the pdf_* tools and routes them to the board | 구현 세부 의존 | 소스에 특정 문자열이 있는지만 확인. 잘못 연결돼도 통과 | 스크립트를 띄워 tools/list와 세 도구의 도착 주소를 보는 사례 하나로 교체 | -1 | 완료. desktop-ai의 실제 실행 사례로 교체 |
| desktop-ai:96 | lists and routes desktop tools to the desktop endpoint | 구현 세부 의존 | 위와 같음 | 위와 같은 사례로 교체 | -1 | 완료. 같은 사례로 교체 |
| desktop-ai:104 | keeps the existing screen_* tools | 구현 세부 의존 | 위와 같음 | 이 자리에 교체 사례 1개를 둠 | 0 | 완료. 도구 18개의 도착 주소와 인자를 확인 |
| support:73 | reads the tools' own answers | 구현 세부 의존 | Claude 분기는 health.ts:42에서 먼저 갈라져 실행되지 않음 | loginStatus를 대상으로 바꾸고 Codex 두 응답은 유지 | 0 | 완료. 실행되지 않던 readLogin의 Claude 분기도 제거 |
| mobile:147 | is told apart from other addresses | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:153 | is a valid one that signs itself, new for each computer | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:241 | only own networks | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:418 | says why a task stopped in words, not in codes | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:428 | never offers what only the terminal can answer | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:437 | takes known options only, and never how much an AI may do | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:443 | 한 휴대폰의 같은 지시는 명령 번호가 달라도 같은 번호이고, 다른 기기나 잘못된 번호와 섞이지 않는다 | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:515 | shortens folders in a part's title however they are written, and nothing else of it | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:529 | puts a task whose part waits for the user first and says what it waits for | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:537 | lists every task that has not ended, and some of each project, however many others are done | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:546 | says on a phone what a passed review leaves open, and that later changes need a new one | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:566 | tells who should look again, what went between two AIs, and which of two folders it is | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:596 | sends reasons as words and codes, never folders or names of other computers | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:616 | lets nothing through but codes and what people wrote, wherever an error is shown | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:641 | takes one word for no code unless it is one, and names no computer | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:652 | takes a folder off a path only where the path begins | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:656 | shows the page of a task's own server only while that server runs | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:666 | offers an AI by its own place and program, not by what this computer has | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:680 | tells a phone the projects, what an AI does, and how a waiting task can start | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |
| mobile:718 | puts everything a phone needs into the QR code | 이동 | 서버를 쓰지 않는데 beforeEach가 인증서와 HTTPS 서버를 준비 | 서버 준비가 없는 파일로 단언 그대로 이동 | 0 | 완료. mobile-view로 이동 |

## 2순위: 근거가 분명한 중복

| 위치 | 사례 | 분류 | 근거와 남는 검증 | 개선 방향 | 수 변화 | 최종 처리 |
|---|---|---|---|---|--:|---|
| task-engine:849 | marks a finished result stale when the user keeps changing it in the session | 통합 | task-engine:861이 같은 준비와 흐름을 반복 | 861에 status done 단언 추가 | -1 | 완료 |
| task-engine:606 | OpenCode 단독으로 위임·모바일 승인·독립 검수를 처리한다 (%s) [qwen/qwen3] | 다른 계층에서 검증 | 엔진에 모델 이름 분기 없음. 이름 확인은 return-brief:22 | deepseek-chat 한 줄만 유지 | -1 | 완료 |
| task-engine:606 | OpenCode 단독으로 위임·모바일 승인·독립 검수를 처리한다 (%s) [llama3:latest] | 다른 계층에서 검증 | 위와 같음 | 위와 같음 | -1 | 완료 |
| task-review:71 | a reviewer that was stopped is not at work any more | 통합 | task-review:52와 초기 상태가 같음 | 52에 qaShort, checksOf, verdictOf 단언 이동 | -1 | 완료 |
| task-review:86 | a paused task does not speak of its session | 통합 | task-projects:70이 같은 sessionText 확인 | task-projects:71에 단언 한 줄 추가 | -1 | 완료 |
| task-review:153 | a single tilde is a range, two strike out | 통합 | markdown:31이 취소선 확인 | 물결표 하나 단언만 markdown:31로 이동 | -1 | 완료 |
| task-review-bounds:78 | reviews a commit that was only taken over | 통합 | task-review-bounds:162가 같은 준비와 보고로 시작 | 162에 checking, files 단언 이동 | -1 | 완료 |
| task-insights:29 | 두 프로젝트의 업무 천 건을 한 번씩만 집계한다 | 제거 고려 | 정확한 집계는 16, 38이 확인. 시간은 출력만 하고 단언하지 않음 | 제거 | -1 | 완료 |
| task-git-tree:60 | works in a folder without Git, and says that there is nothing to compare with | 통합 | task-git-tree:126과 같은 Git 없는 폴더 | 126에 changesSince, diffSince no_before 단언 추가 | -1 | 완료 |
| git-lanes:63 | lists lanes running past a row for headers inserted after it | 통합 | git-lanes:17과 입력이 완전히 같음 | through 단언 2개를 17로 이동 | -1 | 완료 |
| git-status:51 | is undefined when nothing is in progress | 통합 | git-status:63의 첫 단언과 같은 반환 | 63 첫 줄에 빈 폴더 단언 추가 | -1 | 완료 |
| external-editors:35 | returns nothing when no editor is installed | 제거 고려 | 22의 정확한 목록 비교가 같은 결함을 잡음 | 제거 | -1 | 완료 |
| file-search:144 | searches names | 제거 고려 | 이름 검색 연결은 133의 후반, 대소문자는 buildMatcher 단위 사례 | 제거 | -1 | 완료 |
| acp:137 | 구독 CLI 없이 모의 ACP에서 %s 업무를 시작한다 [deepseek-chat] | 다른 계층에서 검증 | return-brief:22가 모델 이름을 확인. 행마다 프로세스를 띄움 | qwen/qwen3 한 줄만 유지 | -1 | 완료 |
| acp:137 | 구독 CLI 없이 모의 ACP에서 %s 업무를 시작한다 [llama3:latest] | 다른 계층에서 검증 | 위와 같음 | 위와 같음 | -1 | 완료 |
| agent-cli:227 | %s → %s [UserPromptSubmit] | 다른 계층에서 검증 | SessionStart 외에는 mapHookToStatus에 위임. claude-hooks:11 표가 확인 | Gemini 고유 이벤트 3줄만 유지 | -1 | 완료 |
| agent-cli:227 | %s → %s [PermissionRequest] | 다른 계층에서 검증 | SessionStart 외에는 mapHookToStatus에 위임. claude-hooks:11 표가 확인 | Gemini 고유 이벤트 3줄만 유지 | -1 | 완료 |
| agent-cli:227 | %s → %s [Stop] | 다른 계층에서 검증 | SessionStart 외에는 mapHookToStatus에 위임. claude-hooks:11 표가 확인 | Gemini 고유 이벤트 3줄만 유지 | -1 | 완료 |
| agent-cli:227 | %s → %s [Notification] | 다른 계층에서 검증 | SessionStart 외에는 mapHookToStatus에 위임. claude-hooks:11 표가 확인 | Gemini 고유 이벤트 3줄만 유지 | -1 | 완료 |
| agent-cli:227 | %s → %s [SessionEnd] | 다른 계층에서 검증 | SessionStart 외에는 mapHookToStatus에 위임. claude-hooks:11 표가 확인 | Gemini 고유 이벤트 3줄만 유지 | -1 | 완료 |
| acp:247 | 앱이 보류하면 키로 선택하거나 취소한다 (%#) [2] | 제거 고려 | acp:257, 276이 2로 거절 | 행 제거 | -1 | 완료 |
| acp:247 | 앱이 보류하면 키로 선택하거나 취소한다 (%#) [\x03] | 제거 고려 | acp:311이 더 어려운 조건에서 확인 | 행 제거 | -1 | 완료 |
| send-request:21 | 전송 구간에 고정 이름과 소요 시간만 기록한다 (%s) [instruct] | 제거 고려 | kind는 이름 문자열에만 쓰임 | 행 제거 | -1 | 완료 |
| support:175 | looks at the PATH anew when the user checks again and something is missing | 통합 | support:165가 첫 조회와 재조회의 호출을 정확히 확인 | 165 이름에 조건을 넣고 합침 | -1 | 완료 |
| issues-mcp:490 | keeps a found message whole, up to the next result | 통합 | issues-mcp:319와 같은 parseSaid 분기 | 입력과 단언을 319로 이동 | -1 | 완료 |
| automations-schedule:29 | rolls to the next day once the time has passed | 통합 | 32가 정각 경계까지 확인 | 32에 단언 추가 | -1 | 완료 |
| automations-schedule:35 | skips the weekend | 통합 | 38과 같은 요일 필터 | 38에 단언 추가 | -1 | 완료 |
| automations-schedule:69 | is still due within the grace window | 통합 | 66과 같은 due 분기의 끝점 | 66에 단언 추가 | -1 | 완료 |
| automations-schedule:85 | ignores due times before the automation was created | 통합 | 77과 같은 handledDueAt 분기 | 77에 단언 추가 | -1 | 완료 |
| automations-schedule:53 | returns today's time once it has passed | 다른 계층에서 검증 | 73이 dueAt 값까지 확인 | 제거 | -1 | 완료 |
| automations-schedule:56 | includes exactly the due time | 다른 계층에서 검증 | 66이 정각 경계를 확인 | 제거 | -1 | 완료 |
| automations-schedule:100 | sorts numerically (not lexically) | 제거 고려 | 0~6 한 자리라 이름이 말하는 결함에 실패할 수 없음. 정렬은 94 | 제거 | -1 | 완료 |
| return-brief:22 | OpenCode 모델과 한글 계정 폴더를 격리한다 (%s) [qwen/qwen3] | 통합 | 허용 문자 정규식 하나뿐이고 모델별 분기 없음 | 한 사례에서 세 이름을 반복. 입력은 모두 유지 | -1 | 완료 |
| return-brief:22 | OpenCode 모델과 한글 계정 폴더를 격리한다 (%s) [llama3:latest] | 통합 | 위와 같음 | 위와 같음 | -1 | 완료 |
| tasks-renderer:9 | team mode keeps today's tabs and gets no task tab | 다른 계층에서 검증 | rail-layout:23이 전체 목록과 개수 9를 확인 | 제거 | -1 | 완료 |
| journal-search:32 | is empty when nothing matches | 다른 계층에서 검증 | journal-search:52가 같은 빈 결과를 확인 | 제거 | -1 | 완료 |
| next-step:56 | spots a flow that already verifies itself | 다른 계층에서 검증 | next-step:105가 참과 거짓을 최종 추천까지 확인 | 제거 | -1 | 완료 |
| doc-tools:36 | splits at rules, not inside code | 통합 | 37이 같은 원문으로 3장 확인 | 37에 단언 추가 | -1 | 완료 |

## 3순위: 해당 파일을 고칠 때 함께 할 것

| 위치 | 사례 | 분류 | 근거와 남는 검증 | 개선 방향 | 수 변화 | 최종 처리 |
|---|---|---|---|---|--:|---|
| task-engine:720 | keeps a task in a worktree of its own part of the user's project | 통합 | task-engine:9가 worktree 경로와 homeOf 확인. create 입구는 401, 449가 지남 | 9에 projectDir, home 단언 추가 | -1 | 보류 |
| task-engine:385 | asks the user when nobody they allow can review here, instead of the AI on the other computer | 통합 | task-engine:1668이 같은 설정으로 첫 검수까지 반복 | no_auto_profile 단언을 1668로 옮긴 뒤 합침 | -1 | 보류 |
| task-engine:1708 | gives nobody the task when the window opens only after %s [cancel] | 통합 | task-engine:1725가 취소된 카드를 확인 | 1725의 cancel 직후에 launchFor stopped 단언 추가 | -1 | 보류 |
| task-session-log:79 | maskSecrets hides keys but keeps ordinary words | 통합 | task-session-log:65가 같은 maskSecrets 규칙표 | Bearer, sk-ant 입력과 평문 보존 단언을 65로 옮김 | -1 | 보류 |
| task-engine:359 | leaves an ACP agent out until the user allows it | 이동 | ACP 자동 배정 규칙을 단위에서 보는 곳이 없음 | ai-connections의 automatic choice로 이동. 삭제 금지 | 0 | 보류 |
| subagent-core:17 | ships the four role presets with default instructions | 구현 세부 의존 | 상수 목록을 그대로 복사해 비교. review 지시문은 31이 확인 | 제거. 프리셋 누락을 잡지 못하게 되는 점은 감수 | -1 | 보류 |
| qa-plan:51 | the number of lines does not matter | 통합 | qa-plan:34 comments 행과 같은 분기 | 34의 added를 400줄로 변경 | -1 | 보류 |
| task-review-bounds:99 | understands a path that leads out of the task's folder | 다른 계층에서 검증 | task-scope:46이 경로 세 형태를 확인하고, 연결은 task-review-bounds:156, 228 | 제거 | -1 | 보류 |
| task-economy:83 | gives the reviewer its scope and what was checked already, so that neither the product nor a test is gone through twice | 구현 세부 의존 | 프롬프트 고정 문장 두 개를 그대로 비교 | 89~90을 핵심어 확인으로 완화 | 0 | 보류 |
| place-edges:161 | knows a control character in a name from a line break | 통합 | place-edges:150과 같은 이름 치환 코드 | 한 저장소에서 두 이름을 차례로 확인. \x01 입력 유지 | -1 | 보류 |
| editor-config:57 | returns empty when nothing is configured | 제거 고려 | 37, 41의 정확한 비교. 이름과 달리 useTabs만 확인 | 제거하거나 toEqual({})로 강화 | -1 | 보류 |
| editor-comment:20 | %s uses # [.npmrc] | 제거 고려 | .editorconfig 행과 같은 목록 조건 | 행 제거 | -1 | 보류 |
| secrets:20 | leaves %s [leaves: docker run -p 8080:80 -e NODE_ENV=production web] | 통합 | 같은 파일의 DB_PASSWORD 행이 -p 보존을 비교 | 그 행에 NODE_ENV=production 추가 | -1 | 보류 |
| agent-cli:81 | codex: resume uses the subcommand and keeps the hooks | 통합 | agent-cli:75와 같은 resume 분기 | 75로 합침 | -1 | 보류 |
| agent-cli:91 | codex: hook command quotes survive TOML and the shell | 통합 | agent-cli:59와 같은 명령줄 | 59로 합침 | -1 | 보류 |
| tool-call:29 | 새 파일과 여러 곳을 수정하는 파일, 노트북도 상대 경로로 표시한다 | 통합 | tool-call:52와 같은 변경 목록 조립 | NotebookEdit 단언을 52로 이동 | -1 | 보류 |
| tool-call:118 | 링크로 연 업무 폴더에서 실제 경로로 요청한 새 하위 폴더의 파일을 짧게 표시한다 | 통합 | tool-call:111과 같은 displayPath 갈래 | 한 사례에서 기존 파일과 새 파일 확인 | -1 | 보류 |
| ai-accounts:179 | 기본 Codex 로그인 대기 중에는 폴더 안내와 Claude 코드 입력 없이 브라우저에서 계속한다 | 다른 계층에서 검증 | 코드 전달 금지는 91[codex], 카드 화면은 206. 모의 CLI가 interact를 부르지 않아 코드 입력창 단언은 실패할 수 없음 | 제거하거나 코드 안내 문구를 실제로 보내게 보강 | -1 | 보류 |
| provider-chat:169 | 기존 %s 경로와 인증을 유지한다 [anthropic] | 다른 계층에서 검증 | ai-connections:52(인증), 64(허용하지 않은 경로) | ai-connections:52에 상위 경로 단언을 먼저 추가 | -1 | 보류 |
| claude-mcp-source:23 | asks the user which QA tool to use instead of picking one | 구현 세부 의존 | 프롬프트 문구 고정. 실제로 묻는지는 확인하지 못함 | 제거하거나 실제 앱 확인 항목으로 이동 | -1 | 보류 |
| secrets:83 | %s [curl https://u:p4ss@x.test/] | 제거 고려 | 같은 표의 201자 사용자 이름 행이 더 어려운 입력 | 행 제거 | -1 | 보류 |
| secrets:136 | hides it in %.60s [https://user:1234,Fake9876@] | 제거 고려 | secrets:199가 두 함수를 정확한 결과로 비교 | 행 제거 | -1 | 보류 |
| secrets:83 | %s [JSON "xy abcd"] | 제거 고려 | 다음 행이 공백과 이스케이프 따옴표를 함께 확인 | 행 제거 | -1 | 보류 |
| secrets:155 | remembers the value of a single cookie for what is printed later | 제거 고려 | secrets:174 표의 Cookie 행들이 KnownSecrets까지 확인 | 제거 | -1 | 보류 |
| tool-call:35 | 업무 폴더 밖의 경로를 그대로 표시한다 (%s) [/other/a.js] | 제거 고려 | /p/app2/a.js 행이 접두어 경계까지 확인 | 행 제거 | -1 | 보류 |
| tool-call:35 | 업무 폴더 밖의 경로를 그대로 표시한다 (%s) [/p/app/src/../../a.js] | 제거 고려 | /p/app/../other/a.js 행과 같은 반환 | 행 제거 | -1 | 보류 |
| send-request:30 | %s 시 응답 전 중복 접수를 막고 다른 업무는 허용한다 [클릭 직후 Enter] | 제거 고려 | 나머지 두 행이 두 입력 경로를 확인 | 행 제거 | -1 | 보류 |
| issues-mcp:473 | stays whole and keeps who wrote it: %j [From: CEO Park] | 통합 | User 행과 같은 case | User 행 입력 맨 앞에 From 줄 추가 | -1 | 보류 |
| support:248 | writes a report as plain text | 통합 | 고정 문구 확인. support:226도 본문이 비어 있음 | 226에서 팀 업무 body를 확인 | -1 | 보류 |
| flow-mcp:50 | places the flow card on the board before running | 통합 | 43과 준비와 동작이 같음. 이름의 '실행 전'은 확인하지 않음 | 43에 합치고 열기와 실행의 순서를 확인 | -1 | 보류 |
| follow-up-ui:87 | 자동 검사 대기와 독립 검수 대기를 별도로 표시한다 | 통합 | 92가 같은 두 행을 확인 | 92에 두 초기 조건을 함께 둠 | -1 | 보류 |
| rail-layout:41 | moves from the popover onto the rail | 통합 | moveTab에 방향별 규칙 차이가 거의 없음 | 36에 단언 이동 | -1 | 보류 |
| crew-mascots:41 | every state has a face in the markup, and ids are unique per drawing | 구현 세부 의존 | SVG 안의 클래스 이름을 고정 | 그림 ID가 겹치지 않는지만 남기고 클래스 이름 단언 완화 | 0 | 보류 |
