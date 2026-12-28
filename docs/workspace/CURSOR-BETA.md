# Cursor 연동 점검 기록

통합 확인에서 Windows의 `cursor-agent.cmd` 설치 폴더 `2026.08.11-e8db854`를 찾았다. 일반 사용자 환경에서 버전, 도움말, 상태 명령 모두 Windows 애플리케이션 제어가 `merkle-tree-napi.win32-x64-msvc.node` 로드를 차단해 종료됐다. 로그인 판정 이전의 실패이며 설치 폴더 이름만으로 실행 버전을 확정하지 않았다. 정책과 설치 파일을 변경하지 않았다. 아래 샌드박스 관측과 구분한다.

2026-12-28 기준 `fix/post-beta11`의 시작점은 `7382b73`이다.

## Windows에서 확인한 범위

- `cursor.cmd --version`은 편집기 3.36.4 x64를 반환했다. `--help`에는 Grok Build를 여는 agent 하위 명령이 있다. 같은 설치의 `grok-build.cmd`는 Cursor.exe와 편집기 cli.js를 호출한다. 이 버전으로 에이전트 설치나 인증을 판정할 수 없다.
- 이 세션의 PATH에서 agent, cursor-agent, grok을 찾지 못했다. LOCALAPPDATA 아래 cursor-agent 항목은 보였지만 폴더 열람이 거부됐다. 에이전트 설치 여부, OS 차단 원인, 버전과 로그인은 미확인이다. 권한을 변경하거나 편집기의 agent를 실행하지 않았다.
- [Cursor 설치 문서](https://cursor.com/docs/cli/installation)는 확인 시 [후속 터미널 개요](https://docs.grok.com/build/overview)로 연결됐다. Windows PowerShell과 WSL이 안내된다. Windows 앱에서 WSL 내부 설치를 자동 실행하지 않는다.

## 제품 결함과 수정

수정 전 회귀 검사 4건이 모두 실패했다. 폴더 직접 지정, 색상 코드가 들어간 로그아웃 문구, 비어 있는 session_id와 유효한 conversation_id가 함께 온 경우, 옵션처럼 시작하는 첫 지시를 각각 재현했다.

- 직접 지정한 파일과 기존 설치 경로를 우선한다. Windows 버전 폴더의 네이티브 파일 또는 자체 node.exe와 index.js가 함께 있는 설치를 확인한다. 일반 agent는 Cursor 설치 경로나 cursor-agent로 연결되는 링크만 자동 선택한다. 편집기 래퍼를 실행하지 않는다. 권한 오류와 누락은 구분 가능한 경우에만 구분한다.
- [CLI 전환 안내](https://docs.grok.com/build/whats-new)와 [인증 범위](https://docs.grok.com/build/agents-window/security/api-keys)에 따라 기존 CLI가 없고 grok을 찾으면 별도 successor 경로와 버전을 반환한다. 자동으로 계정, 인증 키, 세션이나 업무를 이전하지 않는다.
- 기존 CLI는 도움말에 status 명령이 보일 때만 상태를 조회한다. 불명확한 출력은 미확인으로 유지한다. 플러그인과 요청된 옵션을 도움말에서 확인할 수 없으면 실행을 중지한다. 숨겨진 옵션을 쓰는 구버전은 이 단계에서 차단될 수 있다. 자동 검토를 강제 승인으로 대체하지 않는다.
- 첫 지시가 하이픈으로 시작하면 옵션 종료 기호를 넣는다. 재개는 유효한 UUID만 사용한다. 업무와 일반 카드의 플러그인 폴더를 나눠 카드가 이전 업무의 MCP 설정을 읽지 않도록 했다.
- [훅 규격](https://docs.grok.com/build/agents-window/hooks)에 맞춰 stop의 completed만 완료로 처리한다. aborted와 error는 호스트에서 오류로 표시하고 원래 상태를 raw에 보존한다. sessionEnd가 앞선 오류를 완료로 바꾸지 않는다. 이 문서는 Agents Window 규격이며 기존 CLI의 실제 이벤트 전달 여부는 별도 확인이 필요하다.
- 기존 공통 릴레이는 응답을 기다리지 않았고 Git 검사는 대문자로 시작하는 PreToolUse만 처리했다. Cursor preToolUse는 기존 beforeGitTool 결과를 기다린다. 정책 거절, 응답 누락, 연결 실패 시 종료 코드 2로 차단한다. 훅 통과는 CLI 자체의 사용자 승인과 별개다. 플러그인이 로드되지 않으면 훅 자체를 보장할 수 없으므로 기존 Git 제한을 유지한다.

## 조회 범위와 총괄 연결

| 항목 | 현재 범위와 필요한 연결 |
| --- | --- |
| 설치와 인증 | main.ts의 findTool은 탐지 오류를 null로 축약한다. 지원 UI에서 blocked와 successor를 구분하고 후속 로그인은 명시적으로 선택한 프로필에서만 안내한다. 기존 로그인 안내는 cursor-agent login이다. |
| 모델과 사용량 | 기존 업무의 --model은 요청값이다. 실제 적용 모델은 훅의 model_id 또는 model이 있을 때만 별도 표시한다. [후속 명령](https://docs.grok.com/build/cli/reference)은 grok models와 grok login을 안내한다. 터미널 개요의 /usage는 세션 내 조회다. 실계정의 모델 목록, 소비량, 잔여 한도, 갱신 시각은 조회하지 않았다. 미확인 값을 0으로 표시하지 않는다. |
| 후속 CLI | 사용자 선택 시 기존 ACP 프로필의 grok agent stdio를 활용한다. 공유 task-core와 서비스의 speaksAcp 분기 및 UI에서 실제 경로, 프로필, 모델을 확인한다. 경로에 공백이 있으면 실행 파일만 따옴표로 묶는다. ACP usage_update와 비용은 수신된 값만 사용한다. |
| 오류와 중단 | tasks/service.ts의 onHook은 StopFailure 이외의 오류도 idle로 보낸다. Cursor stop 원본 상태를 먼저 분기하고 engine.ts의 중단 요청과 대조해 취소, 오류, 완료를 구분해야 한다. sessionEnd 단독 수신으로 완료를 추론하지 않는다. |
| 추가 지시와 인계 | 기존 PTY 입력과 beforeSubmitPrompt, 중단 시 Esc 또는 입력 취소, ACP의 session/cancel 경로를 코드로 확인했다. 미전송 지시 ID 보존, 중복 방지, 재개 실패 시 인계문 사용은 서비스와 엔진에서 확인해야 한다. 다른 CLI의 세션 ID를 재사용하지 않는다. |

## 검증 기록과 분리 UI 인수 절차

루트 Vitest에서 out 아래 중첩 작업 폴더를 제외하고 cursor-cli, agent-cli, support 파일만 실행했다. 신규 13건을 포함해 60건 통과, Windows 제외 1건이다. 데스크톱 설정 직접 로드는 상위 폴더 접근 거부로 실패해 루트 실행을 사용했다. cursor-cli.test.ts와 claude-host.ts를 진입점으로 한 독립 타입 검사가 통과했다. 모의 프로세스와 릴레이 검사이며 실제 계정이나 업무 결과를 증명하지 않는다.

1. 총괄의 분리 UI에서 편집기만 있는 경우, 폴더 접근 거부, 기존 CLI, 후속 CLI만 있는 경우를 구분한다. 승인된 시험 계정에서만 로그인과 모델, 사용량 표시를 대조한다.
2. 격리한 시험 업무에 첫 지시와 추가 지시를 차례로 보내고 각각 한 번만 시작되는지, 도구와 업무 보고가 연결되는지 확인한다.
3. 정상 완료, 오류, 중단, 취소를 각각 확인한다. 같은 대화 재개와 새 대화 인계에서 누락 및 중복 여부를 확인한다.
4. 실제 원격이 없는 시험 저장소에서 제한된 Git 요청의 거절과 일반 도구의 승인 대기를 확인한다. 훅을 불러오지 못하거나 정책 응답이 없으면 성공으로 판정하지 않는다.
