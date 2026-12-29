# 인수인계 (2026-12-29, 테스트 구조 개선)

## AI 계정 화면과 계정 자동 전환

브랜치 `feature/ai-accounts-redesign`. main에 병합하지 않았고 설치 파일도 만들지 않았다. 설계와 전후 화면은 [design/ai-accounts](design/ai-accounts/README.md)에 있다.

- **화면.** `설정 → AI 팀`의 첫 화면은 서비스별 계정, 남은 사용량, 기본 계정, 자동 전환 스위치만 보여 준다. 나머지는 `새 업무 기본값`과 `고급 설정`으로 옮겼다. 없앤 기능은 없다.
- **규칙.** `src/shared/account-policy.ts` 한 곳에 있다. 화면, 새 채팅의 AI 선택(`src/renderer/ai-choice.ts`), 업무 엔진이 같이 쓴다. 스위치는 `TaskSettings.accountSwitch`에 저장하고, 없으면 예전 설정대로 동작한다.
- **엔진.** 스위치를 켜면 전체 정책이 `기다리기`나 `멈추고 알리기`여도 같은 서비스의 계정으로 전환하고 모델을 유지한다. 업무나 프로젝트에서 직접 고른 `멈추고 알리기`, 프로젝트가 허용하지 않은 계정, 사용한 만큼 요금을 내는 계정에는 전환하지 않는다. 다른 서비스로는 `다른 AI로 넘기기`를 고른 경우에만 넘어간다.
- **새 채팅의 AI 선택.** 기존 `data-lead` 선택 뒤에 모델과 계정 선택(`data-lead-more`)을 붙였다. `data-lead`의 값은 지금도 프로필 ID다. 입력창의 배치와 업무 방식은 바꾸지 않았다. 배치를 바꿀 때는 두 요소를 함께 옮기면 된다.
- **남은 사용량.** Codex는 공식 `codex app-server`로 묻는다. Claude Code에는 남은 양을 묻는 공식 명령이 없어 업무를 실행한 뒤에만 표시한다.
- **확인(Windows).** 결과는 아래 표에 있다.

| 확인한 것 | 방법 | 결과 |
| --- | --- | --- |
| 타입 검사, 데스크톱 `unit`, 빌드 | 실제 실행 | 통과 (`unit` 1,180개, 건너뜀 8) |
| 데스크톱 `process` | 따로 실행 | 통과 (193개, 건너뜀 54) |
| 첫 연결, 둘째 계정, 같은 계정 중복, 취소와 재시도, 로그아웃, 연결 해제, 기본 계정 변경 | 격리한 프로필의 앱 + 모의 CLI | 통과 |
| 한도에서 다른 계정으로 전환, 스위치를 끄면 대기 | 격리한 프로필의 앱 + 모의 CLI | 통과. 모델(opus) 유지 |
| 예전 설정(계정 2개)으로 업데이트 | 격리한 프로필의 앱 | 프로필 ID와 정책 유지 |
| Codex 계정·사용량 조회 | 실제 Codex CLI 0.180.0 | 응답 확인 |

- **미검증.** 실제 브라우저에서 둘째 계정 로그인, 실제 한도에서의 전환, macOS와 휴대폰, 서버 통합 검사(DB 없음, 서버 변경 없음).
- **밝은 화면.** 앱에 어두운 테마만 있어 확인할 것이 없다. 색은 모두 앱의 변수를 쓴다.
- **남은 낮은 결함.** 창 폭이 640px보다 좁고 내용이 길면 설정의 메뉴와 내용이 겹친다. 공용 `styles.css`의 문제이고 앱 창의 최소 폭이 960px이라 확대했을 때만 생길 수 있다. 이 작업에서는 고치지 않았다.

## 이후 업무가 검수받은 변경의 재검수 표시, Windows의 권한 메뉴

브랜치 `fix/superseded-review`.

- **문제.** 같은 파일을 고치는 채팅을 이어서 열면, 검수를 통과한 이전 채팅이 열어 볼 때마다 모두 `AI 재검수 필요`가 됐다.
- **바뀐 표시.** 검수 뒤 바뀐 파일이 모두 이후 업무의 통과한 검수에 들어 있고 지금 내용도 그때와 같으면 회색으로 `이후 T4에서 변경됨`이라고 한다. 휴대폰도 같다. 재검수 버튼은 보조 버튼으로 남는다.
- **그대로인 것.** 이후 업무가 검수를 통과하지 못했거나 자동 검사가 실패한 경우, 직접 고치거나 `git pull`로 받은 변경, 자기 세션이 검수 뒤 더 고친 파일이 하나라도 있으면 계속 `AI 재검수 필요`다. 이 업무 자체가 통과한 적이 없을 때도 같다.
- **안전.** `qaStale`은 지우지 않는다. 이전 통과는 계속 무효이고, 외부 이슈 자동 반영(`settledWell`)도 막힌다. `qaLater`는 화면 표시에만 쓴다. 판정은 `electron/tasks/engine.ts`의 `noteLater`가 하고, 업무를 열 때와 같은 폴더의 다른 업무가 검수를 통과할 때 다시 계산한다.
- **한계.** 폴더가 같은 업무끼리만 본다. 별도 작업 폴더(worktree)에서 한 뒤 합친 변경은 출처를 모르는 변경으로 다룬다. 이 버전 전에 생긴 표시는 어떤 파일 때문이었는지 기록이 없어, 달라진 파일 전부가 검수받았을 때만 바뀐다.
- **Windows의 권한 메뉴.** 설정의 `권한`은 macOS의 화면 기록과 손쉬운 사용만 다룬다. Windows에서는 메뉴를 만들지 않는다. macOS와 Linux는 그대로다. 업무의 `AI Git 권한`과는 다른 설정이다.

## 첫 실행의 시작 안내 수정

브랜치 `fix/start-guide-first-run`. 새로 설치한 앱에서 시작 안내가 자동으로 열리지 않던 문제를 고쳤다. beta.11 개발분(`a488195`)부터 있었고 beta.10에는 없다.

- **원인.** 업무 서비스가 시작하면서 `tasks/read-positions.json`을 만드는데, 그 뒤에 도는 `electron/support/service.ts`가 `tasks` 폴더가 있으면 기존 사용자로 판단했다. 이제 이전 실행이 남긴 `tasks/state.json`으로 구분한다.
- **확인(Windows).** 타입 검사, 데스크톱 `unit` 1,150개와 `process` 193개, 빌드 통과. 소스로 실행한 앱에서 새 프로필은 안내가 열리고, 쓰던 프로필은 열리지 않았다. 서버 통합 검사는 DB가 없어 미검증이다(서버 변경 없음).
- 이 문제가 있던 버전으로 처음 시작한 사용자에게는 안내가 저절로 다시 열리지 않는다. `설정 → 도움말·피드백 → 시작 안내 열기`로 연다.

## 테스트 구조 개선 (T14)

브랜치 `work/test-quality`, PR #12. 테스트와 검사 방법을 고쳤고, 쓰이지 않는 코드를 지운 것과 검사 범위 규칙 하나 말고는 앱의 동작이 그대로다. 설치 파일은 만들지 않았다.

- **무엇을 왜 바꿨는지**는 [TEST-REVIEW.md](TEST-REVIEW.md)에 사례별로 있다. 1·2순위 73개를 적용했고 3순위 33개는 해당 파일을 고칠 때 참고한다.
- **서버 통합 검사가 실제로 돈다.** `npm test`가 임시 PostgreSQL을 띄운다. 찾는 순서는 [서버 문서](../../apps/server/README.md#개발과-테스트). DB가 없으면 통과가 아니라 **미검증**이다. `verify.sh`는 서버를 바꾼 상태에서 DB가 없으면 종료 코드 3으로 끝난다.
- **CI.** `.github/workflows/server-tests.yml`이 서버나 팀 기능의 변경에서 PostgreSQL 17로 실행한다. PR #12에서 27건이 모두 실행되어 통과했다.
- **검사 범위.** `electron/team`을 바꾸면 전체 검사를 돌린다. 서버 테스트가 그 코드를 실제 서버와 맞춰 보기 때문이다.
- **Drift 업무의 터미널에서 직접 테스트할 때.** Git 상한이 Push 미만이면 `GIT_ALLOW_PROTOCOL` 때문에 가짜 원격을 쓰는 `place-*` 등이 실패한다. 코드 결함이 아니다. 제한을 풀지 말고 `project_checks`로 확인한다.
- **남은 낮은 결함 2건.** DB가 없을 때 `electron/team`이나 `team-*.ts`만 바꾸면 `verify.sh`가 미검증이라고 적으면서도 0으로 끝난다(`apps/server`만 본다). `apps/server/scripts/test.mjs`는 임시 DB가 뜨는 동안의 중단 신호를 무시해, 이때 강제 종료하면 임시 DB가 남을 수 있다.
- **미검증.** Windows와 Linux에서 바뀐 데스크톱 테스트, Windows에서 서버 검사 명령, 스크립트가 Docker 이미지로 임시 DB를 띄우는 경로.

# 이전 기록 (2026-12-28, 안정화와 beta.13)

## 안정화 결과

T2(`65bcf6c`) 다음 작업이다. 브랜치 `work/stabilize-tests`에서 진행해 main에 병합했다. macOS에서 직접 진행했고 Drift의 업무 엔진과 검수는 쓰지 않았다.

- **테스트 기준.** [TESTING.md](TESTING.md). 테스트를 쓰거나 고치거나 리뷰하기 전에 읽는다. `CLAUDE.md`에서 연결했다.
- **테스트 구조와 시간.** macOS의 데스크톱 전체 테스트가 약 118초에서 40초로 줄었다. 근거, 옮기거나 합친 테스트와 이유, Windows 측정 방법은 [PERFORMANCE.md](PERFORMANCE.md#테스트에-드는-시간-2026-12-28)에 있다.
- **변경 범위 검사.** 이 저장소의 작업 문서(`CLAUDE.md`, 최상위 `*.md`, `docs/workspace/*.md`)가 함께 바뀌었다는 이유로 전체 검사를 돌리지 않는다. 다른 프로젝트의 동작은 그대로다. main 병합과 배포 전 전체 검사도 그대로다.
- **독립 검수.** 자동 검사가 확인한 정상 흐름을 검수자가 반복하지 않도록 지시문을 고쳤다.
- **기존 업무의 Git 권한 변경.** 아래 [Git 작업 권한](#beta10-이후-git-작업-권한-안정화-2-10)에 동작과 한계를 적었다.
- **함께 고친 결함.** 로그인 셸이 `PATH`를 다시 정렬하면 AI의 `git`·`gh`가 권한 검사를 거치지 않던 문제(macOS), 설정 창에서 Esc를 누르면 뒤의 업무까지 닫히던 문제, 계정 새로고침 중 버튼이 밀려 다른 것을 누르게 되던 문제.
- **설치 파일.** beta.13. [아래 기록](#beta13-설치-파일)을 본다. 설치된 앱은 바꾸지 않았고 공개 릴리스도 하지 않았다.

### beta.13 설치 파일

개발 Mac의 `~/Dev/drift-releases/stabilize-beta.13/`에 있다. 커밋 `d79ce7d`에서 만들었고 그 뒤의 변경은 문서뿐이다. `SHA256SUMS`와 서명(`SHA256SUMS.sig`)은 앱에 들어 있는 공개 키로 확인했다. 이전 폴더는 그대로 두었다.

| 파일 | SHA256 |
| --- | --- |
| `Drift-Workspace-0.40.2-beta.13-mac-arm64.dmg` | `faf0dc884222fd1f970fa50d81faaf3d248de01d986ecf05ecc7dd29d00bdbb7` |
| `Drift-Workspace-0.40.2-beta.13-mac-arm64.zip` | `d9b0795a0b79b18bdf22811006f871bd7a88b600e59d052a526a5547c32eccd7` |
| `Drift-Mobile-1.0.0-beta.13.apk` (versionCode 13) | `cca2db5264e0620d77f4d5e901cdefaee4e23d10f9289adb0c9ea95e9482a380` |

- macOS는 임시 서명이고 Apple 공증이 없다. dmg에서 꺼낸 앱을 시험용 프로필로 실행해 버전, Git 권한 변경, 계정 새로고침을 확인했다. 설치된 beta.6은 바꾸지 않았다.
- APK는 이전 베타와 같은 인증서다. 휴대폰에 설치해 보지는 않았다.
- **Windows 설치 파일은 만들지 않았다.** Windows PC의 저장소에서 새 작업 폴더를 만들어 빌드한다. 그러면 이전 산출물과 실행 중인 패키지를 덮어쓰지 않는다. 아래 명령은 게시하지 않는다. 이 순서는 Windows에서 실행해 보지 않았다.

```powershell
git fetch origin; git worktree add ..\drift-beta13 origin/main; cd ..\drift-beta13
npm.cmd ci --ignore-scripts; npx.cmd install-electron
npm.cmd run typecheck; npm.cmd test
npm.cmd run dist:beta:win
Get-FileHash apps\desktop\release-beta\*.exe -Algorithm SHA256
git checkout -- apps/desktop/dist-electron
```

`typecheck`나 `test`가 실패하거나 시간을 넘기면 설치 파일을 만들지 않고 기록한다.

앱 제어 정책이 서명 없는 파일을 막으면 끄지 말고 그대로 기록한다. 설치 확인은 별도 사용자 폴더(`--user-data-dir`)로 하고, 기존 프로필을 동시에 열지 않는다.

### 보드 카드가 18개에서 17개로 줄어든 것

**정상 정리로 설명되지만, 그 Windows PC의 실제 원인은 확인하지 못했다.** 앱을 시작할 때 끝난 업무의 Claude 카드는 다시 열지 않는다(`main.ts`의 `restoreSavedClaude`, `tasks-ui.ts`의 `shouldRestoreSession`). 대화는 업무 기록에 남아 업무 화면의 `터미널 열기`로 다시 열 수 있다. macOS에서 같은 상태(완료된 T1의 카드와 직접 연 카드)를 만들어 시작하면 T1의 카드만 빠진다. T2 기록도 빠진 카드의 ID가 완료된 T1에 남아 있다고 적었다.

Windows에서 백업과 비교해 확인한다. 읽기만 하며 ID와 상태만 출력한다. 백업이나 지금 보드를 고치지 않는다.

```powershell
node scripts/board-diff.mjs "<백업 폴더>\drift\board.json" "$env:APPDATA\Drift Workspace\drift"
```

`put away`면 정상 정리다. `CHECK`가 나오면 그 줄을 남기고 원인을 찾을 때까지 두 폴더를 그대로 둔다.

### 확인하지 못한 것

| 항목 | 상태 |
| --- | --- |
| Windows의 테스트 시간, 시간 초과 재발 여부, beta.13 설치 파일 | 미확인. 이번 변경은 Windows의 실행 방식(한 파일씩)을 바꾸지 않았다. 순서는 [PERFORMANCE.md](PERFORMANCE.md#windows에서-잴-것) |
| 실제 AI의 Git 권한 변경 | 미확인. AI 호출 비용이 들어 가짜 CLI로 실제 앱에서 확인했다(차단, 권한 높임, 같은 대화로 다시 시작, Push 허용, 권한 낮춤, 종료, 차단) |
| 휴대폰의 Git 권한 화면 | 미확인. PC가 보내는 문구를 테스트로만 확인했다. 휴대폰을 다른 작업이 쓰고 있어 건드리지 않았다 |
| fish 셸에서 AI 시작 | 미확인. fish가 설치돼 있지 않다 |
| 실제 AI 로그인과 계정 전환, 여러 AI 동시 실행의 체감, 외부 네트워크, macOS 업데이트 설치 | 미확인. 사용자의 인증이나 비용이 필요하다 |
| 협업 서버 테스트 27개 | 당시에는 건너뜀. 2026-12-29에 임시 PostgreSQL 16으로 27개 모두 통과했다 |

## T2 인계 결과

제품 커밋 `23e4a77`에서 필수 전체 검사와 독립 기능·화면 4회차 검수가 모두 통과했다. [설치본·해시·화면 기록 및 미확인 항목](T2-UX.md)을 참조한다. PC는 release-beta/beta.12-t2-reviewed, Android는 app/build/t2-reviewed에 있다. 실행 중인 PC 패키지 beta.12-t2-final은 그대로 뒀다. Windows 설치본은 미서명이다. 보호 기능을 변경하지 않는다.

원격 반영만 남았다. 사용자가 별도 브랜치 푸시를 승인했지만 T2의 실제 Git 상한은 로컬 커밋까지다. 정책을 바꾸지 않았다. 사용자가 직접 저장소 루트에서 `git push -u origin ux/t2-beta12`로 해당 브랜치만 전송할 수 있다. 강제 푸시, main 병합과 공개 릴리스는 진행하지 않는다. 에뮬레이터와 검수용 앱은 종료했다.

## 이전 단계 기록 · 주 프로필 전환 확인 및 추가 지시

계정, 지시 시점, 협업·검수 탭, 자동 검사 범위까지 구현했다. [검증 기록과 제한](T2-UX.md)을 먼저 읽는다. 이전 project_checks 전체 테스트가 240초를 넘겼고 구현자 셸의 임시 Git 전송 검사도 정책에 막혔다. 검사 통과로 간주하지 않는다. 사용자 앱의 기존 패키지는 새 검사 선택기를 포함하지 않는다. 검수 후속 단계에서 Drift 호스트의 검사·독립 검수 결과 및 추가 지시를 먼저 확인한다. Git 전송 제한은 우회하지 않는다. 사용자 승인은 ux/t2-beta12 브랜치에 한정되며 실제 업무 권한과 별개다.

2026-12-28 16시 18분 KST부터 저장소의 Electron이 beta.12-t2-final 패키지를 기존 Drift Workspace 프로필로 실행한다. 재시작하지 않는다. 아래 전환 절차는 이미 마쳤다. 업무 데이터와 설정 비교, 보드 차이 및 검수 근거는 [T2 기록](T2-UX.md)에 있다.

계정 연결 개선과 Android 첫 연결 가로 화면 수정은 026a7cc 이후 변경이다. 사용 중인 beta.12-t2-final은 이 변경 전 빌드다. 자동 검사와 독립 검수가 통과한 뒤에만 후속 단계에서 커밋, ux/t2-beta12 푸시, 별도 폴더 설치본 준비와 최종 보고를 진행한다. 사용 중인 폴더 및 이전 배포본을 덮어쓰지 않는다. Android 검수용 빌드 경로는 app/build/t2-accounts다.

## T2 이전 재개 지점

작업 브랜치는 `ux/t2-beta12`다. [화면 검수와 전환 절차](T2-UX.md)에 설치 후보, 검증 근거, 보존 기준과 미검증 항목을 정리했다. 격리 실행과 수정, 설치 후보 생성까지 마쳤다. 주 프로필 전환과 전체 업무 완료는 별개다.

재개하면 먼저 실제 실행 파일과 시작 로그를 확인한다. 프로젝트 루트에서 `node out/t2-counts.cjs`로 민감한 값 없이 건수와 마지막 시작 버전을 확인할 수 있다. 기존 데이터가 보이지 않으면 새로 등록하지 말고 실행 옵션과 폴더부터 확인한다. 검수용 out/t2-profile은 가상 기록이 있으므로 주 프로필로 쓰지 않는다.

T2 마지막 메시지를 확인해 아직 실행하지 않은 단계만 진행한다. 프로젝트 자동 검사는 project_checks로 한 번만 요청한다. 통과 후 승인된 별도 브랜치만 푸시하고 원격 커밋을 대조한다. 독립 검수는 task_report 후 Drift가 진행한다. 별도 검수 세션이나 다른 AI를 실행하지 않는다. 후속 지시와 검수 결과가 실제로 기록됐는지 확인하고 미확인 사항을 최종 보고에 남긴다.

## T2 전환 전 체크포인트

- 시작 시 main과 origin/main은 c860c90이다. 요청자가 beta.12 구현·검수 완료를 확인했다. 아래 후보 단계의 미결 기록을 근거로 기존 검수를 반복하지 않는다.
- 실행 중인 Electron 경로는 %LOCALAPPDATA%\DriftWorkspaceBuilds\main-28dc856 아래다. 폴더명만으로 실행 버전을 확정하지 않았다. 기존 프로세스와 사용자 프로필을 변경하지 않았다.
- apps/desktop/release-beta/beta.12-r3의 latest.yml은 0.40.2-beta.12다. 현지에서 읽은 설치 파일 SHA256은 e38a05f09e193cf111c9fbcb03b823b45888fe8e2ba45304b7aa29a79a913c6b다. 서명이나 실행 확인을 뜻하지 않는다.
- 재개 시 먼저 T2의 마지막 지시와 승인 범위를 확인한다. 별도 브랜치에서 격리 프로필로 beta.12를 확인하고, 기존 인스턴스와 같은 데이터 폴더를 동시에 열지 않는다. 원래 실행 옵션과 데이터 위치를 대조한 뒤 정상 종료 가능한 시점에 전환한다. 프로젝트·업무·정책·계정·연결·Android 등록 상태를 전후 비교하되 비밀값은 기록하지 않는다.
- 남은 단계는 PC·Android 대표 흐름 조작과 전후 화면 기록, 로그인 등 공통 UI 개선, 변경 범위 검사 및 Drift 독립 검수, 성능 기록, 별도 경로 설치본 검증, 커밋과 승인된 브랜치 푸시, 최종 보고다. 단계 완료 후 대기 지시를 확인한다. 공개 배포와 후속 로드맵은 제외한다.

## 이전 기록 (beta.11 R5 및 beta.12 후보)

## R5 병합과 후속 작업

T1의 4차 검수에서 루트와 중첩 작업 폴더의 타입 검사 및 테스트 통과, 기능 검수 대상 `10e05d3`과 화면 변경이 없어 유지한 이전 화면 판정을 확인했다. `main`을 `28dc856`에서 `10e05d3`으로 빨리 감기 병합하고 원격 반영을 확인했다. 아래 R5 병합 대기 기록은 당시 시점의 기록이다.

후속 작업은 별도 `fix/post-beta11`의 `7382b73`부터다. [beta.12 후보 검증 기록](BETA12.md)과 [Cursor 관측](CURSOR-BETA.md)을 참고한다. 후속 병합에는 해당 변경 기준의 자동 검사와 독립 검수가 모두 필요하다. 이전 앱에서 완료된 T1 기록에 새 엔진의 지시 대기열이 소급 적용되지는 않는다.

## beta.11 통합 결과

### 3차 검수 후 자동 검사 수정본 R5

50e41ac의 자동 검사는 두 경로에서 타입 검사 통과 후 테스트 수집 중 실패했다. macOS 전용 테스트가 Windows에서도 링크를 준비하던 부분을 실행 훅으로 옮겼다. 중첩 Worktree의 단위 테스트는 상위 설치에서 확인한 pptxgenjs 배포 폴더만 추가로 읽을 수 있게 했다. 6d3bb10에서 루트 문서 검사 7건 통과, macOS 2건 제외, 중첩 Worktree의 기존 실패 6개 파일에서 43건 통과, 5건 제외를 확인했다. 타입 검사도 통과했다. 제품 코드는 50e41ac과 동일하다. 최신 통합 자동 검사와 독립 재검수 결과는 별도로 확인한다.

- ba3ae27에서 3차 기능·화면 독립 검수는 통과했다. 자동 검사는 두 폴더에서 타입 검사 통과, npm test 시간 초과로 실패했다. 업무 상태가 완료로 표시됐어도 병합 조건은 충족하지 않았다. 이번 추가 지시는 3차 종료 뒤에 수신됐다.
- Windows 검사 프로세스에서 첫 Git이 표준 Git for Windows의 cmd 실행 파일일 때만 같은 설치의 바이너리를 직접 사용한다. Git을 반복 실행하는 검사 재사용 사례에 Windows Git 통합 테스트의 30초 한도를 적용했다. 시간 초과로 끝난 테스트가 다음 임시 저장소를 수정하는 현상이 재발하지 않았고 해당 파일 16건이 통과했다. 검수 경계 22건 중 21건 통과 후 내부 대기 시간 초과 한 건만 수정해 2.89초에 통과했다.
- 파일 링크 생성이 EPERM으로 거부되면 시험 폴더에 실제 정션을 만든다. 복사 시 원본과 대상의 경계를 검사하고 허용한 디렉터리만 복사본 안에 정션으로 연결한다. 외부 쓰기 방지와 기존 파일 보존 사례가 통과했다. 타입 검사와 제품 빌드도 통과했다.
- R5는 `apps/desktop/release-beta/beta.11-r5/Drift-Workspace-0.40.2-beta.11-win-x64.exe`이며 SHA256은 `5d6df216bdafa4cb7e6d596eb9ca737ba20ef61609a60dc4a1f52c2fbcf593db`이다. 서명과 설치는 미확인이다. R5 자동 검사와 변경 범위 재검수 통과 전까지 병합하지 않는다.
- **후속 범위**. 안정화 병합 후 별도 브랜치에서 Cursor, 지시 전달 시간, 검수 회차와 자동 검사 개선을 진행한다. 검수 중 추가 지시도 이 단계에 포함한다. 상태 질문은 읽기만 수행하고 후속 지시는 수정·취소 가능한 영속 대기열에 보관한다. 명시적 중단과 요구사항 변경을 구분하고 변경된 조건은 다시 검증한다. PC와 Android에서 동일하게 적용한다. 이 항목은 R5 구현에 포함되지 않았다.

### R4 재검수 준비

- T1의 1·2차 자동 검사에서 루트와 이전 Git 정책 작업 폴더 모두 타입 검사는 통과했으나 테스트가 실패했다. 2차에서 화면은 통과했고 기능 검수의 기본 계정 정션 문제는 R4에서 수정했다. R4 최초 보고 후 자동 검사 중 추가 지시로 업무가 실행 상태로 돌아와 독립 검수 통과 기록이 없었다.
- Git을 실제 실행하는 테스트 세 파일을 기존 순차 실행 그룹으로 옮겼다. 프로젝트와 Git 정책 29건이 통과했다. 검수 경계 테스트는 기본 5초로는 시간 초과가 재현됐다. Windows에서 이 파일만 기존 Git 통합 테스트와 같은 30초를 적용했다. 실제 Windows에서 22건 전부 통과했고 122.14초가 걸렸다. 가장 오래 걸린 사례는 15.06초였다. 검증 내용은 유지했다. 실행 환경도 달라졌으므로 속도 개선으로 해석하지 않는다.
- T1의 추가 지시 직후 `scripts/task-times.mjs`로 본 누적 시간은 총괄 실행 127.1분, 위임 대기 37.2분, 사용자 대기 12.2분, 대기열 0.3분, 검사 21.2분, 독립 검수 8분, 한도 대기 0분이었다. 진행 중 집계이며 모델 연산 시간이나 호출 비용을 의미하지 않는다.
- 이전 `out/git-policy` 작업 폴더의 브랜치 `fix/beta-git-policy`는 eb6b39d로 보존한다. 해당 변경은 de2b987에 통합됐다. 재검수 시 두 위치의 대상 버전을 동일하게 맞춘다. 이번 변경은 검사 설정과 문서에 한정되며 R4 제품 코드는 동일하다. main 병합은 최종 자동 검사와 독립 검수 모두 통과한 커밋으로 한정한다.

### 독립 검수 2차 수정본 R4

R4 설치 파일은 `apps/desktop/release-beta/beta.11-r4/Drift-Workspace-0.40.2-beta.11-win-x64.exe`다. SHA256은 `23c0f04578959b72a9a93b17dbec3d6e836fbb58e0174c1a98ccb2fb8645eeae`이다. 기존 설치 파일과 인증 폴더를 보존했다.

- 기본 카드도 CLAUDE_CONFIG_DIR 또는 CODEX_HOME과 서비스 기본 경로를 고려해 별도 카드의 실제 경로와 비교한다. 같은 인증 폴더가 두 카드에 연결돼 있으면 양쪽에서 로그아웃과 재로그인을 거절한다. 상태 조회는 가능하다. 중복된 별도 카드의 연결을 해제한 뒤에는 기본 카드에서 다시 로그아웃할 수 있다.
- 실제 Windows 정션과 모의 CLI로 Claude와 Codex 모두 수정 전 결함을 재현했다. 수정 후 인증 변경 요청에 대한 CLI 호출 0회, 별도 계정 로그인 유지, 중복 해제 후 정상 로그아웃을 확인했다. 계정 테스트 30건, 타입 검사, 제품 빌드와 NSIS 생성 성공. 실제 사용자 계정을 로그아웃하거나 R4를 설치하지 않았다.

### 독립 검수 1차 수정본 R3

R3 설치 파일은 `apps/desktop/release-beta/beta.11-r3/Drift-Workspace-0.40.2-beta.11-win-x64.exe`다. SHA256은 `52596d268bff1f39fbf1f92b2058f7351f6537edba426ad0e397e8afe71dce24`이다. 기존 파일을 보존했다. 서명과 공개 게시를 하지 않았다.

- **Worktree**. 선택한 프로젝트와 작업 폴더, Git 원본 프로젝트 모두에서 허용한 계정만 배정한다. 세 위치의 Git 상한 중 가장 엄격한 제한을 적용한다. 위임과 검수 배정, 실행 전 재확인에도 적용한다.
- **원격 변경**. 로컬 커밋 정책에서 `gh pr update-branch`와 `gh pr close --delete-branch`를 CLI 호출 전에 거부한다. 브랜치 삭제 옵션은 보호 대상으로 분류한다. PR 조회는 유지한다.
- **공식 로그인 계정**. 별도 Claude와 Codex 업무의 PTY를 생성할 때 상태 확인과 동일한 키 목록으로 부모의 인증 및 API 주소 설정을 제거한다. 수동 등록 경로는 실제 경로를 비교해 정션 중복 등록을 거부한다. 이미 등록된 중복 경로는 로그인 변경과 로그아웃을 차단한다. 원본 폴더는 보존한다.
- **로그인 대기**. 브라우저에서 인증을 마치거나 로그인 페이지 다시 열기를 누른다. 공식 CLI가 현재 시도에 대해 지원되는 인증 주소를 출력한 경우에만 다시 열 수 있다. Claude가 코드 붙여넣기를 요구한 경우에만 앱에서 일회용 코드를 제출한다. CLI 출력과 인증 주소는 화면에 전달하지 않는다. 비밀번호나 API 키를 입력하지 않는다.
- **검증**. 업무 엔진 147건, Git 정책 26건, 계정 27건 및 추가 Codex 대기 화면 1건 통과. Windows 정션, 실제 Git 래퍼와 모의 실행 대상, PTY의 모의 spawn 환경, 인증 시도 구분 및 취소를 포함한다. 타입 검사와 제품 빌드 성공. R3의 실제 인증 서버 추가 입력과 설치 후 동작은 미확인이다. 아래 R2의 실제 AI 시험과 구분한다.

### 후속 확인 및 Windows 수정본

- 아래 최초 점검 이후 사용자가 공식 Claude 로그인을 마쳤다. 기본 Claude와 Codex는 CLI 및 Drift에서 로그인, 분리된 빈 Claude 시험 폴더는 미로그인으로 일치했다. 로그인된 기본 Claude에 일반 로그인을 요청하면 상태 조회 한 번만 실행하고 재인증하지 않는 것도 검증했다.
- 실제 Claude 세션이 응답까지 완료됐다. 첫 시험 저장소는 샌드박스 사용자 소유라 Git이 조회를 거부했다. 전역 신뢰 설정을 바꾸지 않고 Windows 사용자 소유의 별도 시험 저장소를 준비했다. 전송 주소를 조회하는 `git remote get-url --push`의 오탐을 수정했다. 복합 명령 뒤의 실제 Push는 계속 제한한다. 타입 검사와 정책 22건, 제품 빌드가 통과했다.
- AI 선택 목록에 배경색과 전경색을 함께 지정하고 글자 크기와 포커스 표시를 키웠다. 기본 다크 테마의 계산 대비는 활성 옵션 16.72:1, 비활성 옵션 6.07:1이다. 이 빌드의 데스크톱 테마는 dark로 고정돼 있다. 사용자가 Windows 시험 창에서 목록 가독성을 확인했다.
- 7efcee0의 분리된 Electron 개인 모드에서 사용자가 beta11-owned에 보낸 Claude Code와 Codex 업무가 모두 완료됐다. 두 세션 모두 상태와 전송 주소를 조회했고 로컬 커밋 정책에서 `git push --dry-run origin HEAD:refs/heads/check`가 거부됐다. 로컬 시험 원격의 모든 참조를 조회한 결과는 비어 있었다. 실제 전송의 허용과 거부는 로컬 시험 저장소 자동 테스트에서 검사했다.
- **기록 한계**. Claude는 Push 차단 이벤트가 남았다. Codex는 차단 문구와 종료 코드 1을 보고했으나 업무 이벤트에는 누락됐다. 원인은 미확정이다. PC와 Android의 Git 요약은 관측 이벤트만 표시하므로 빈 이력으로 허용이나 전송 성공을 판단하지 않는다. 후속 확인 시 실행별 훅 수신 여부를 점검하고 AI 답변에서 이벤트를 추정하지 않는다.
- R2 Windows 설치 파일은 `apps/desktop/release-beta/beta.11-r2/Drift-Workspace-0.40.2-beta.11-win-x64.exe`다. SHA256은 `af6a4565b80b2e70079a4b395362ea204a16055ff4b404091507ac74466d95ac`이다. 최초 빌드와 버전 번호가 같으므로 자동 업데이트를 게시하지 않는다. Android APK는 그대로다.

작업 브랜치는 `beta/11-integration`이다. beta.10의 28dc856에서 기존 통합 개발 62개 파일을 a488195로 보존하고 Git 권한 브랜치 eb6b39d를 de2b987에서 통합했다. main 병합과 공개 게시를 하지 않았다. 아래 beta.10 이후 Git 항목은 통합 전 기록이다.

- **Git과 ACP**. 기본은 로컬 커밋까지다. 업무 옵션에서 상한을 좁힐 수 있다. 로컬 AI의 git·gh·glab 경로와 전달된 훅·승인 요청에 적용한다. 사용자 터미널과 직접 Git 조작은 유지한다. 별도 실행 파일, 환경 교체, 승인 요청 없는 외부 API·MCP, 원격 실행은 부분 적용이다. Windows에서는 부모의 표준 입력을 먼저 닫으면 부모가 종료돼 taskkill이 하위 트리를 놓칠 수 있었다. 통합한 acp.ts는 부모가 살아 있을 때 트리를 먼저 종료한다. Windows 실제 손자 프로세스 종료 사례를 포함해 ACP 48건 통과.
- **로그인**. 설정의 AI 계정에서 새로고침하고 명시적 재로그인이 필요할 때만 재인증한다. 일반 로그인은 공식 CLI로 상태를 먼저 확인한다. 조회 실패는 미로그인으로 단정하지 않고 직전 실행 판정을 유지한다. 실제 Windows 기본 Claude는 미로그인, Codex는 로그인 상태로 CLI와 Drift의 계정 카드·실행 전 검사 결과가 일치했다. 별도 등록된 Claude 프로필은 없었다. 빈 임시 폴더에서 별도 Claude 미로그인 판정이 일치했다. 인증정보를 삭제하거나 초기화하지 않았다.
- **추가 지시**. PC와 Android는 전송을 시작할 때 입력과 버튼을 잠그고 실패하면 원문과 첨부를 보존한다. 같은 초안을 재시도하면 논리 요청 번호를 유지한다. 성공 후 의도적으로 같은 내용을 보내면 새 번호를 발급한다. IPC와 모바일 서버가 이 번호를 전달하고 업무별 최근 200개를 보존해 첨부 복사와 엔진 처리를 중복하지 않는다. 구버전의 번호 없는 전송과 클라이언트 완전 종료 후 다시 작성한 초안은 같은 요청으로 판별할 수 없다.
- **하위 업무**. T1.2와 T1.4는 세션이 닫힌 채 일시 중지돼 총괄의 완료 보고를 막았다. 기존 UI로 두 건만 취소해 변경 파일을 보존했다. 이 두 건은 검수 통과나 완료로 집계하지 않는다. 새 버전의 위임 가능 총괄은 MCP `task_children`에서 list로 직접 하위 업무를 조회하고 id로 상세 보고를 볼 수 있다. pause, resume은 총괄이 일시 중지한 업무를 관리한다. cancel에는 reason이 필요하다. 취소는 기존 세션 정리와 상위 재평가를 이용하고 사유와 이력을 남긴다. 사용자 중단을 총괄이 풀 수 없다.
- **필수 업무**. 위임 시 required를 true로 지정한다. 필수 업무, 다른 업무의 선행 조건, review 역할은 총괄이 취소할 수 없다. 필수 업무가 실패·취소·차단됐다면 재시도해 성공하기 전까지 정상 완료할 수 없다. 독립 QA는 제어 대상에서 제외한다. 검수 결과가 무효인 경우 다시 검수하고 파일 단위 재검수에서 이미 확인한 변경을 불필요하게 반복하지 않는다.

### 검증 및 설치 파일

- 데스크톱 타입 검사와 분리된 Vite 제품 빌드 성공. 큰 번들과 혼합 import 경고가 있다. 전송 테스트 4건, 계정·지원 도구 집중 27건, 하위 업무·도구 16건, 실제 루프백 모바일 테스트 41건 통과. Git·업무·검수·이슈 등 8개 파일 283건 통과, 2건 실패, 1건 건너뜀 후 변경 범위만 재실행했다. 정밀 검수 범위와 Windows 링크 권한 사례를 수정하고 관련 11건 통과. Windows 파일 심볼릭 링크 생성은 권한이 없어 디렉터리 정션으로 경계를 검사했다. 수치는 묶음별이며 중복 합산하지 않는다.
- Android 모의 서버가 연결 이벤트와 명령 이력을 동시에 순회하면서 예외를 내 응답을 잃었다. 테스트 기록을 CopyOnWriteArrayList로 변경했다. 오프라인 Gradle testDebugUnitTest 29건과 assembleRelease 성공. apksigner v2 검증 통과.
- Windows x64 NSIS 파일은 `apps/desktop/release-beta/beta.11/Drift-Workspace-0.40.2-beta.11-win-x64.exe`이고 SHA256은 `ee0e01fe56f3d8d899789ac1d594336427c56d952d382dd9f295d2a96f44c4e5`이다. 기존 산출물을 보존하기 위해 DRIFT_VERIFY_BUILD=1 출력과 별도 출력 폴더를 사용하고 게시를 껐다.
- Android APK는 `apps/mobile/app/build/outputs/apk/release/app-release.apk`이며 버전 1.0.0-beta.11, 코드 11, SHA256은 `499a4972fb576b7b5581761f41e7e4b6c4e9749849ae3597166bf262c15517f2`이다. 설치 파일은 로컬에만 있다.
- **배포 보류**. Windows 애플리케이션 제어가 서명되지 않은 최초 패키지 실행을 차단했다. 보안 설정을 유지했다. 별도 사용자 폴더로 소스 빌드 Electron 창에서 위 검증을 마치고 시험 창만 닫았다. 두 번째 Claude 계정의 실제 로그인·재인증과 업무, Android 실기기 연결·승인, 협업 서버와 원격 에이전트는 미검증이다. 서명과 실제 설치·업데이트 검증을 거치고 사용자 확인 후 배포한다.

## beta.10 이후 Git 작업 권한 안정화 (#2, #10)

기준은 28dc856이고 작업 브랜치는 `fix/beta-git-policy`다. 기존 실행 승인과 Worktree 설정에는 원격 쓰기 동의를 뜻하는 값이 없었다. 이전 설정과 업무에 Git 값이 없으면 로컬 커밋까지 허용한다. 사용자 터미널, 직접 실행하는 Git UI, Drift 자체의 로컬 Worktree 통합은 변경하지 않았다.

업무 설정에서 **AI Git 권한**의 전역 상한을 정한다. 프로젝트 설정과 새 업무 옵션에서는 더 좁힐 수 있다. 상한을 높여도 기존 업무의 권한은 자동으로 올라가지 않는다. 낮춘 상한은 다음 지시부터 새 프로세스에 적용된다. PC와 Android 업무 상세에서 적용 중인 권한, 그것을 제한하는 상한, 차단과 관측된 명령 성공을 확인한다.

**기존 업무의 권한 변경**(beta.13). PC의 업무 상세 → `정보` → `AI Git 권한`에서 사용자가 바꾼다.

- 전역·프로젝트 상한을 넘을 수 없다. 넘는 단계는 고를 수 없고, 먼저 바꿀 설정을 안내한다.
- **높이면** 다음 지시부터 적용한다. 실행 중인 프로세스는 시작할 때의 권한을 유지하고, 다음 지시에서 같은 대화를 새 프로세스로 이어 간다. 그동안 화면은 `현재 적용 중`과 `변경 예정`을 나눠 보여 준다.
- **낮추면** 바로 적용한다. 더 높은 권한으로 시작한 세션과 실행 중인 명령을 끝내고, 작업 중이던 업무는 일시 중지한다. `계속`을 누르면 새 권한으로 이어 간다.
- 이미 있는 하위 업무는 더 엄격한 자체 제한을 유지한다. 새 하위 업무와 새 검수 회차는 총괄의 현재 권한을 따른다.
- 변경, 유지, 상한 때문에 거부된 요청, 차단을 업무 기록에 남긴다.
- **AI는 바꿀 수 없다.** 창의 IPC(`tasks:edit`)만 `engine.setGit`에 닿는다. MCP 도구, 보고, 위임, 인계, 재시작에는 경로가 없고, Drift 창은 앱 제어 차단 목록에 있다. 휴대폰은 상태와 이유만 보여 준다.
- 일반 승인(`업무가 끝날 때까지 허용`)과 별개다. 강제 Push와 보호 설정 변경은 모든 단계에서 거부한다.
- **일회성 허용은 만들지 않았다.** 명령 분류는 격리가 아니어서, 승인한 명령·저장소·원격 주소·브랜치에만 확실히 묶고 재사용을 막을 수 없다. 대신 권한을 높였다가 작업 뒤 낮춘다.

| 선택 | 허용 범위 |
| --- | --- |
| AI 실행 차단 | 새 AI 세션 시작을 거부한다. 강제 제한을 보장해야 하는 환경에서 사용한다. |
| 코드 수정만 | 파일 수정과 로컬 조회를 허용한다. 감지한 커밋과 원격 변경은 차단한다. |
| 로컬 커밋까지 | 기본값이다. 로컬 커밋은 가능하고 Push는 차단한다. 이 단계 이하는 Git 전송 프로토콜 제한으로 fetch, clone, pull도 제한된다. |
| Push까지 | 일반 Push를 추가 허용한다. PR/MR 생성과 원격 병합은 차단한다. |
| PR/MR 생성까지 | 인식한 PR/MR 생성과 수정도 허용한다. 원격 병합은 차단한다. |
| 원격 병합까지 | 인식한 일반 원격 병합을 추가 허용한다. |

강제 Push, 원격 브랜치 삭제, 보호 변경, 모호한 원격 쓰기는 탐지 시 모든 단계에서 거부한다. CLI 신뢰, 일반 승인과 저장소 권한은 별도로 필요하다. 차단되면 허용된 결과를 보고하고 남은 작업은 사용자가 수행하도록 안내한다. 자동 PR·리뷰·CI·병합은 범위 밖이다.

- `src/shared/git-policy.ts`가 분류와 상한을 담당한다. `electron/tasks/engine.ts`는 위임·인계·복원의 상한을 확인하고 상시 승인보다 먼저 검사한다. Worktree에서 코드 수정만 허용했으면 커밋을 지시하지 않는다.
- `electron/tasks/git-guard.ts`가 로컬 AI 프로세스의 PATH에만 git, gh, glab 실행 파일을 앞세운다. 저장소 훅과 전역 환경은 유지한다. 로그인 셸 설정(`path_helper`, Homebrew, nvm)이 `PATH`를 다시 정렬하므로 `DRIFT_PATH_FIRST`로 한 번 더 앞세운다(`packages/host-local`의 zsh 설정). AI가 그 안에서 `bash -lc`를 따로 실행하면 macOS에서는 다시 밀릴 수 있다. Claude PreToolUse, 신뢰된 Codex 승인 요청, ACP 권한 요청은 Drift에 도달할 때 추가 검사한다. OpenCode, Gemini, Cursor, 사용자 ACP의 자체 승인 또는 다른 MCP가 Drift에 전달하지 않는 동작은 모두 볼 수 없다.
- 명령 분류는 보안 격리가 아니다. 별도 실행 파일, 환경 교체, 간접 스크립트와 임의 HTTP 요청은 놓칠 수 있고 복합 명령은 보수적으로 거부될 수 있다. SSH·컨테이너에는 로컬 실행 파일이 없으며 전달된 환경과 승인 요청에 한정된다. 원격 쓰기 권한 제거와 브랜치 보호를 유지한다. 성공 표시는 실행 경로에서 받은 신호로 원격 브랜치 상태를 증명하지 않는다.

### 확인 결과와 배포 전 확인 사항

- 데스크톱 타입 검사와 Vite 제품 빌드 성공. 추적 중인 dist-electron과 분리해 out/beta-check에 생성했다. 번들 크기와 혼합 import 경고가 있었다. 설치본과 공개 릴리스는 생성하지 않았다.
- `test/git-policy.test.ts`의 21개 사례를 변경 단계별로 확인했다. 한글·공백 경로의 임시 로컬 및 bare 저장소에서 커밋, Windows PowerShell 경유 Push 차단, 절대 경로 Git의 전송 제한, 허용 Push와 수동 Push를 검증했다. 위임·인계·설정 복원, 일반 자동 승인보다 우선하는 거부, PC와 모바일의 같은 차단 문구도 확인했다.
- 엔진·설정 등 225개 통과. 별도 Git·터미널·훅·ACP 묶음은 최초 124개 통과, 5개 실패, 3개 건너뜀과 Codex 모듈 로드 오류가 있었다. Git 시간 초과 4개는 시간 한도를 늘려 통과했다. 별도 공유 의존성 경로와 영어 로케일로 Codex 관련 6개와 모바일 표시 1개를 확인했다.
- Windows ACP 손자 프로세스 종료 테스트 1개는 시간 내 종료를 확인하지 못했다. 실제 CLI 로그인 세션, 실기기, 협업 서버, 원격 실행, 실제 호스팅 API와 브랜치 보호, 패키징된 Electron에서의 경로 처리는 배포 전에 확인해야 한다. 운영 저장소에서 정책 시험을 하지 않았다.

새 AI 세션이나 다른 PC에서 이어받을 때 **이 문서부터** 읽는다. 이전 대화는 필요 없다.

| 문서 | 내용 |
| --- | --- |
| 이 문서 | 현재 상태, 미검증 항목, 알려진 결함, 환경 설정, 다음 순서 |
| [PROGRESS.md](PROGRESS.md) | 요구사항 기준, 설계 결정과 이유, 코드 위치, 단계별 검증 기록 |
| [PERFORMANCE.md](PERFORMANCE.md) | 터미널 성능과 엔진 판단(#4), 업무에 걸리는 시간, 실행 방식별 비용 |
| [FEATURES.md](FEATURES.md) | 업무 화면의 원칙, PC·Android 기능 지원표, 참고 제품(#1) |
| [INTEGRATIONS.md](INTEGRATIONS.md) | 외부 업무 서비스 연동: 지원 범위, 사용법, 반영 규칙, 보안, 한계 |
| [UPSTREAM.md](UPSTREAM.md) | 원본 Drift의 커밋별 반영 여부와 후속 후보 |
| [INSTALL.md](INSTALL.md), [INSTALL-WINDOWS.md](INSTALL-WINDOWS.md) | 베타 사용자용 설치 안내. Windows는 설치 파일 없이 소스로 실행한다. 새 베타를 내면 README와 두 문서의 버전과 링크를 함께 바꾼다 |
| [BETA.md](BETA.md) | 데스크톱 베타의 설치·업데이트·외부 연결·빌드 |
| [apps/server/README.md](../../apps/server/README.md) | 협업 서버의 설치·설정·SSO·백업·장애 대응 |
| [apps/mobile/README.md](../../apps/mobile/README.md) | Android 앱의 설치·연결·빌드·서명 |
| [CLAUDE.md](../../CLAUDE.md) | 이 저장소에서 지킬 규칙. 먼저 따른다 |

**새 세션이 처음 할 일:** [7. macOS 설정](#7-macos-설정-실행-빌드)대로 설치하고 검증을 통과시킨 뒤, [11. 다음 작업 순서](#11-다음-작업-순서-이슈-10)을 본다. 4차와 5차(#7)를 마쳤고, 베타 전에 프로젝트별 채팅, 실행 방식, 복사, 협업 보기를 넣었다([PROGRESS.md](PROGRESS.md#5차-6-프로젝트-채팅-실행-방식-업무-속도-2026-12-26)). 그 뒤 PC와 휴대폰의 화면 전체를 다듬었다([PROGRESS.md](PROGRESS.md#5차-8-화면과-사용-흐름-정리-2026-12-26)).

## 1. 현재 상태

- 저장소 `https://github.com/giljong/drift-app-giljong`, 브랜치 `feature/personal-ai-workspace`. `main`에는 beta.10까지 병합했다(원본 0.40.2에서 이어짐).
- 1~4차와 Android 앱을 마쳤다. **5차(#7)는 사용자가 순서를 바꿔 베타 전에 진행하도록 승인했다**(2026-12-25). 구현을 마쳤고, 결과와 한계는 [PROGRESS.md](PROGRESS.md#5차-2-구현한-것과-한계)에 있다.
- **되돌아갈 버전:** 검증된 4차 완료 버전은 `release/4th-beta.2` 브랜치에 있다. 설치 파일은 개발 Mac의 `~/Dev/drift-releases/4th-beta.2/`에 해시(`SHA256SUMS`)와 함께 보존했다. 5차에 문제가 있으면 이 파일로 베타를 진행한다. 휴대폰에 beta.3을 설치했다면 앱을 지우고 beta.2를 설치한 뒤 다시 연결해야 한다.
- **5차 버전:** `beta.3`. 설치 파일은 `~/Dev/drift-releases/5th-beta.3/`에 있다. 배포하지 않았다.
- **앞 버전:** `beta.4`(Android versionCode 4). 설치 파일은 `~/Dev/drift-releases/5th-beta.4/`에 있다.
- **지금 버전:** `beta.10`(Android versionCode 10). beta.9 게시 뒤의 검수에서 나온 두 결함(AI가 허용하지 않은 저장소·채널을 읽음, Slack 본문과 작성자가 바뀜)을 고쳐 [Pre-release](https://github.com/giljong/drift-app-giljong/releases/tag/workspace-0.40.2-beta.10)로 게시했다. S21에 설치했다.
- **앞 버전:** `beta.9`(Android versionCode 9). 위의 보안 결함이 있어 쓰지 않는다. Asana·Slack·Linear·Notion의 공식 MCP 연동, GitHub Release로 받는 업데이트, 원본의 개선 선별 반영([UPSTREAM.md](UPSTREAM.md)). 확인한 것은 [PROGRESS.md](PROGRESS.md#공식-mcp-연동-github-업데이트-원본-선별-반영과-beta9-2026-12-28)에 있다. `main`에 병합하고 [Pre-release](https://github.com/giljong/drift-app-giljong/releases/tag/workspace-0.40.2-beta.9)로 게시했다(사용자가 이 작업에 한해 승인). **Asana, Slack, Linear, Notion은 실제 계정으로 확인하지 못했다.** 계정이 생기면 먼저 확인한다. 개발 Mac에 설치된 앱은 beta.6 그대로다. 6차는 시작하지 않았다. 업데이트 서명 키는 `~/Dev/drift-releases/keys/update-signing.pem`에 있고 백업이 필요하다.
- **앞 버전:** `beta.8`(Android versionCode 8). 외부 업무 서비스(Jira, Asana, GitHub, GitLab) 연동과 검수 범위 규칙을 넣었다. 사용자가 6차 전에 하도록 지시했다. 쓰는 방법과 한계는 [INTEGRATIONS.md](INTEGRATIONS.md), 확인한 것은 [PROGRESS.md](PROGRESS.md#외부-업무-연동과-beta8-2026-12-27)에 있다. **실제 계정으로는 GitHub만 확인했다.** 협업 서버를 쓰면 새 버전으로 올려야 팀의 외부 업무가 보인다. 설치 파일은 `~/Dev/drift-releases/integrations-beta.8/`에 있다. 배포하지 않았고, 개발 Mac에 설치된 앱은 beta.6 그대로다. 시험한 Galaxy S21에는 beta.8이 설치되어 있다. 6차는 시작하지 않았다.
- **앞 버전:** `beta.7`(Android versionCode 7). 실제 휴대폰 검증에서 나온 결함을 고치고 Codex의 승인을 Drift와 휴대폰에서 답할 수 있게 했다. 고친 것과 확인한 것은 [PROGRESS.md](PROGRESS.md#5차-12-실기기-검증의-마무리와-beta7-2026-12-27)에 있다. 설치 파일은 `~/Dev/drift-releases/5th-beta.7/`에 있다. 배포하지 않았다.
- **앞 버전:** `beta.6`(Android versionCode 6). 중복 검수와 중복 검사를 없애고, 검수 중에 수정을 준비하고, 한도 대기를 고쳤다. 병목 분석과 전후 비교는 [PERFORMANCE.md](PERFORMANCE.md#협업에-드는-비용-2026-12-27), 확인한 것은 [PROGRESS.md](PROGRESS.md#5차-10-beta6-설치-파일-2026-12-27)에 있다. 설치 파일은 `~/Dev/drift-releases/5th-beta.6/`에 있다. 배포하지 않았다. 실제 휴대폰으로 검증한 기록은 [PROGRESS.md](PROGRESS.md#5차-11-beta6-실기기-검증-2026-12-27)에 있다.
- **앞 버전:** `beta.5`(Android versionCode 5). 협업·검수 화면, 공통 컨트롤, 휴대폰 사용 흐름을 정리했다. 설치 파일과 전후 화면은 `~/Dev/drift-releases/5th-beta.5/`에 있다. 배포하지 않았고, 개발 Mac에 설치된 안정 버전도 바꾸지 않았다.
- 모든 변경은 푸시되어 있다.
- 1~3차는 Windows 11에서 개발했다. 4차부터 macOS(Apple Silicon)에서 이어 간다. macOS에서 확인한 것은 [PROGRESS.md](PROGRESS.md#macos-개발-환경-2026-12-24)에 있다.
- 설치 파일은 배포하지 않았다. 외부 릴리스도 하지 않았다.

사용자가 정한 규칙(계속 유효):

- 의미 있는 단위로 구현과 검증을 마칠 때마다 커밋하고 푸시한다. 이 문서도 함께 고친다.
- `main` 병합, 강제 푸시, 외부 릴리스, 승인 없는 추가 과금은 하지 않는다. 베타 배포는 사용자 확인 뒤에 한다.
- 커밋과 PR에 AI 작성 표시를 넣지 않는다.
- 일반적인 기술 판단은 스스로 한다. 확인하지 못한 것은 완료로 적지 않는다.
- 검수 범위는 실제 변경, 직접적인 영향, 바뀐 공통 기능, 관련 사용자 흐름으로 정한다(2026-12-27). 제품 전체를 처음부터 다시 검수하지 않고, 구현자의 시험과 Drift의 독립 검수를 겹치지 않는다. 고친 뒤에는 고친 것과 그 영향만 본다. 무관한 기존 결함은 제안으로 남기되 중대한 보안·데이터 유실 위험은 예외다. 필요한 검증을 빼거나 횟수를 못 박지는 않는다.

## 2. 제품과 아키텍처

보드에 터미널과 AI 세션 카드를 펼치는 Electron 앱(Drift)에, 여러 AI가 업무를 나눠 하는 작업실을 더했다.

```
Android 앱 ──HTTPS+SSE(인증서 고정)──▶ 데스크톱 앱 ──PTY·훅·MCP──▶ Claude Code / Codex / Gemini / Cursor CLI
    │                                     │  └─ 로컬 중계(API 키, 사용량) ──▶ 직접 연결한 AI 서비스
    └────HTTPS+Socket.IO──▶ 협업 서버(선택) ◀──┘
                          NestJS + PostgreSQL
```

| 부분 | 위치 | 요점 |
| --- | --- | --- |
| 업무 엔진 | `apps/desktop/electron/tasks`, `src/shared/task-core.ts` | 이벤트로만 상태를 정한다. 입출력은 `deps`로 받아 테스트한다 |
| 화면 | `apps/desktop/src/renderer/tasks-*.ts` | 프레임워크 없는 TypeScript |
| 협업 연결 | `apps/desktop/electron/team` | 변경을 먼저 PC에 저장하고 보낸다 |
| 휴대폰 연결 | `apps/desktop/electron/mobile` | 명령 8가지만 받고 ID마다 한 번 실행한다. 기본 꺼짐, 포트 47830 |
| 협업 서버 | `apps/server` | 순번(`seq`) 하나로 동기화한다 |
| Android 앱 | `apps/mobile` | Kotlin + Compose. PC가 보낸 문구를 그린다 |

바꾸면 안 되는 경계:

- **개인 모드는 서버, 외부 DB, 로그인 없이 동작한다.** 데이터는 PC의 JSON 파일이다.
- 협업 서버로 저절로 나가는 것은 `{실행 id, AI 이름, 상태}`뿐이다. 결과는 사용자가 확인하고 보낸 것만 나간다.
- API 키는 AI 세션에 주지 않는다. 승인은 AI 도구의 공식 방식으로만 답한다.
- 같은 Workspace 구성원은 권한이 같다. 역할 기능을 만들지 않는다.

이유와 나머지 결정은 [PROGRESS.md의 주요 결정](PROGRESS.md#주요-결정)에 있다.

## 3. 1~4차 변경 사항

| 단계 | 내용 | 커밋 |
| --- | --- | --- |
| 1차 | 업무 카드, AI 위임, 독립 QA, 사용량 | `d5723df` |
| 2차 | Windows 셸 인용·이어받기 결함과 불안정한 테스트 11개 수정 | `1bcf74a` |
| | AI 간 인수인계, 바뀐 내용에 따른 검수 판단, 협업 원본 추적 | `b23fb40` |
| 3차-1 | 폴더 없는 업무, 결정 카드, Word·Excel·PowerPoint·PDF 결과물, 프로젝트 기억 | `f2f96c7` |
| 3차-2 | Cursor, DeepSeek 등 호환 서비스, 자동 배정, 월 한도 | `9871c1b` |
| 3차-3 | 자체 구축 협업 서버: 계정, OIDC, Workspace, 실시간 동기화 | `4cd69c3` |
| 3차-4 | 데스크톱 팀 업무, 오프라인 대기열, 재동기화 | `6482dac` |
| 3차-5 | 시작 안내, 상태 점검, 피드백, 원본과 분리된 베타 앱 | `eaa2f49` |
| 모바일-1 | PC의 휴대폰 연결: QR 등록, 기기별 권한, 창을 닫아도 계속 실행 | `8329a77` |
| 모바일-2 | Android 앱 | `ce93a87` |
| 통합 검증 | 베타가 원본 릴리스를 확인하던 문제, 종료되지 않던 문제 수정 | `baeedab` |
| 인수인계 | 이 문서, 기존 문서 정리, 서버 백업·복구 스크립트 수정(실행 권한, Windows Git Bash 경로) | `git log -- docs/workspace/HANDOVER.md` |
| 4차 | macOS 환경, 창 닫기와 Dock | `ce38b10`, `1f6c0eb` |
| | 터미널 성능(#4), 로그인 안 된 AI 제외 | `28c429b` |
| | 사람 중심 보기 여섯 개(#1) | `b554a94` |
| | 휴대폰의 단계별 목록·옵션·프로젝트 기억(#1)과 긴 오류 기록 수정. **커밋 제목에는 뒤의 것만 적혀 있다** | `c22fddf` |
| | 첫 사용과 AI 연결 | `34aac8b` |
| | 업무의 웹 화면, 밖에서 쓰기 안내 | `ca0806f` |
| | 진행 기록, 대기 이유와 시작 방법, 프로젝트 화면(PC·Android) | `git log --grep="진행 기록"` |
| 5차 | ACP 에이전트, 업무별 서버와 환경, SSH·Docker 실행, 자원 제한, 정리(#7) | `7134a95` 다음부터 |
| 5차 뒤 | 완료 이유 표시, 커밋 뒤 검수, 프로젝트 작업 공간, 비밀 가림 | `974b758` 다음부터 |
| 채팅 | 프로젝트별 채팅, 실행 방식, 복사, 협업 보기, 독립 검수 결함 수정 | `8736fcb` 다음부터 |
| 화면 정리 | 협업 상세를 옆 패널로, 검수 상태 구분, 공통 컨트롤, 휴대폰 시트와 자리 유지 | `3dd6205` 다음부터 |
| 협업 비용 | 검수·검사 한 번만, `project_checks`, 막는 결함만 수정, 시간 집계, `scripts/task-times.mjs` | `64aff8d` 다음부터 |
| 안정화 | 키체인 확인 중 앱이 멈추던 문제, 휴대폰 인증서가 새로 만들어지던 문제 | `git log` |

## 4. 검증 결과

자동 테스트(2026-12-24, Windows, 저장소를 새로 받아 실행):

| 대상 | 결과 |
| --- | --- |
| 데스크톱: 타입 검사, 테스트, 빌드 | 통과, 531개 |
| 서버(실제 PostgreSQL) | 통과, 24개 |
| Android 단위 테스트 | 통과, 17개 |

4차 뒤 macOS(Apple Silicon)에서: 데스크톱 634개 통과(2개 건너뜀), 서버 24개 통과(Homebrew PostgreSQL 16을 임시로 실행), Android 21개 통과(2026-12-25). 5차에서 데스크톱은 771개로 늘었다(2026-12-26). 베타 전 안정화 뒤(`6d3e028`)에는 데스크톱 976개(2개 건너뜀)와 서버 24개가 통과했다. 프로젝트 채팅 뒤: 데스크톱 1,082개(2개 건너뜀), 서버 24개, Android 22개가 통과했다. 화면 정리 뒤: 데스크톱 1,106개(2개 건너뜀), Android 22개가 통과했다. 서버 코드는 바뀌지 않아 다시 돌리지 않았다.

실제로 실행해 확인한 것:

- **개인 모드:** 서버 없이 시작. 실제 Claude Code와 Codex로 업무, 인수인계, 검수와 재작업, 앱 재시작 뒤 이어받기, 문서 보고서.
- **협업:** Docker로 첫 설치, 자체 계정, 실제 Keycloak 로그인, 두 사용자 동기화, 팀 업무를 실제 Claude에 위임하고 결과 공유. 두 사용자는 같은 PC에서 앱과 스크립트로 대신했다.
- **장애:** AI 작업 중 서버 중지와 재연결, DB 중단과 복구, 백업 복원, PC 앱 재시작, 휴대폰 네트워크 끊김.
- **휴대폰:** 에뮬레이터(Android 14)와 실제 데스크톱 앱으로 등록부터 승인, 알림, 해제까지.

모의로만 확인한 것: AI 한도 도달, 직접 연결한 AI 서비스(모의 서버에 실제 CLI를 연결).

## 5. 미검증 항목

미검증 목록은 이 표 하나로 관리한다. 확인하면 결과를 PROGRESS.md에 적고 여기서 지운다.

| 항목 | 이유 | 확인 방법 |
| --- | --- | --- |
| 내려받은 `.dmg`를 처음 여는 절차, macOS의 업데이트 적용 | 사용자가 직접 여는 단계가 있음 | [7장](#7-macos-설정-실행-빌드) |
| 휴대폰의 음성 입력, USB를 뽑고 몇 시간 방치한 뒤의 알림(USB를 꽂고 41분은 확인) | 시간이 걸리거나 사용자가 직접 말해야 함 | [8장](#8-android-앱-빌드와-pc-연결) |
| beta.6 이후 앱으로 모바일 데이터 전환과 Tailscale 외부 연결 | 시험한 휴대폰에 SIM과 Tailscale이 없음. 4차에서는 확인([PROGRESS.md](PROGRESS.md#4차-8-외부-네트워크-2026-12-25)) | SIM과 Tailscale이 있는 휴대폰에서 Wi-Fi를 끄고 채팅 하나 |
| 협업 모드의 팀 업무·수신함 화면의 새 모양 | 서버 없이 연결 화면까지만 봄 | 서버를 띄우고 팀 업무 하나를 열어 본다 |
| **4차 변경의 Windows 동작** | 4차는 macOS에서만 개발하고 확인함 | Windows에서 `./scripts/verify.sh`, 베타 빌드, 실제 업무 하나 |
| Windows 설치 파일의 설치·업데이트 적용·제거 | 스마트 앱 컨트롤이 서명 없는 파일을 막음 | 코드 서명을 하거나 이 기능이 꺼진 PC에서 [BETA.md](BETA.md) 순서대로 |
| AI의 계획 목록 표시 | 시험한 세션에 할 일 도구가 없었음 | [PROGRESS.md](PROGRESS.md#4차-10-진행-상황-표시와-프로젝트-화면-2026-12-25) |
| Cursor | 개발 PC의 정책이 CLI를 막음 | 로그인한 Cursor CLI로 업무 하나 실행 |
| 실제 Codex 모델로 받은 승인 | 요금이 들고, 사용자가 자기 Codex에서 훅을 신뢰해야 함. 실제 CLI와 모의 모델로는 확인 | 보드의 Codex 카드에서 훅을 신뢰하고, 권한을 묻는 업무 하나를 휴대폰에서 승인 |
| Gemini CLI | 설치하지 않음 | 설치와 로그인 뒤 업무 하나 실행 |
| DeepSeek 등 유료 서비스 | 키 없음. 요금이 든다 | 사용자 승인 뒤 `설정 → AI 팀 → 직접 연결한 AI 서비스`에서 키 입력 → `확인하고 저장` → "도구 ✓" 확인 |
| 실제 AI 한도 소진 | 비용 | 한도에 닿았을 때 대기와 인계를 관찰 |
| 다른 실제 컴퓨터로의 SSH 업무 | 이 Mac에 띄운 임시 SSH 서버로만 확인 | `설정 → AI 팀`에서 실행 위치를 SSH로 정하고 업무 실행 |
| 유료 모델로 돌린 OpenCode, 그 밖의 ACP 에이전트 | 요금. 모의 모델과 모의 에이전트로 확인 | 로그인한 뒤 업무 하나 실행 |
| 자원이 실제로 부족할 때의 대기 | 일부러 만들면 사용 중인 컴퓨터가 느려짐 | 업무를 여럿 돌리며 업무 상세의 대기 이유 확인 |
| 기존 팀 인박스 서버 | 환경 없음 | |
| PC 두 대 협업, 사내 인증서 https, Google Workspace·Entra ID, 공인 인증서 발급, Linux 서버 | 환경 없음 | [서버 문서](../../apps/server/README.md) 4·5장 |
| Word·PowerPoint 프로그램으로 연 결과물 모양 | 앱 안의 미리보기로만 확인 | 결과 파일을 열어 본다 |

## 6. 알려진 결함과 기술 과제

| 구분 | 내용 | 위치 |
| --- | --- | --- |
| 결함(Windows) | Visual Studio C++ 도구가 없으면 `npm install`이 `node-pty` 재빌드에서 실패한다. 우회 방법은 [10장](#10-환경별-설정과-주의사항) | 루트 `package.json`의 `postinstall` |
| 제한 | 휴대폰을 오래 두면 Android가 연결을 멈춰 알림이 늦을 수 있다. 외부 푸시를 쓰지 않기로 한 결과다 | `apps/mobile` |
| 제한 | Codex의 폴더 신뢰와 Claude의 모델 전환 질문은 PC에서만 답한다. 앞의 것은 답이 계속 저장되고 폴더의 설정이 코드를 실행할 수 있게 된다. 둘 다 밖에서 답하는 공식 방법이 없다 | `electron/tasks/launch.ts`, `claude-state.ts` |
| 제한 | 협업 서버는 한 대로만 운영한다 | `apps/server` |
| 제한 | 팀 프로젝트는 폴더와 이어져 있지 않다. 보드는 팀 업무에서 시작한 개인 업무로 카드를 고르므로, 협업 모드에서 연 일반 터미널은 연 때 고른 프로젝트에 속한다 | `src/shared/board-scope.ts` |
| 주의 | 끝없이 도는 CSS 애니메이션은 `calm-motion.ts`가 초당 12번으로 묶는다. 새 애니메이션도 이 방식을 따르는지 CPU로 확인한다 | `src/renderer/calm-motion.ts` |
| 과제 | 푸시할 때 테스트를 돌리는 CI가 없다. 워크플로는 Windows 릴리스용 하나다 | `.github/workflows` |
| 과제 | 서버 테스트는 DB 주소를 주지 않으면 건너뛴다. `npm test` 통과만으로 서버가 검증된 것은 아니다 | `apps/server/test` |
| 과제 | 프로세스를 많이 띄우는 테스트는 `process` 묶음에서 따로 돈다(`npx vitest run --project process`). 부하가 크면 시간 제한에 걸릴 수 있다. 제한을 늘리지 말고 부하 없이 다시 돌린다 | `apps/desktop/test` |
| 과제 | Windows 코드 서명과 macOS 공증이 없다 | `electron-builder*.{yml,cjs}` |

## 7. macOS 설정, 실행, 빌드

2026-12-24에 Apple Silicon Mac에서 아래 설치·검증·베타 빌드를 실행해 통과했다.

### 준비

- Xcode 명령줄 도구: `xcode-select --install` (`node-pty`를 빌드할 때 필요)
- Node.js 22.12 이상 (검증에 쓴 것은 26.13), Git
- AI 도구 하나 이상. Claude Code나 Codex를 설치하고 각 도구로 로그인한다. Drift는 로그인 정보를 받지 않는다.
- 선택: Docker(서버), JDK 17과 Android SDK(휴대폰 앱)

### 설치와 검증

```bash
git clone https://github.com/giljong/drift-app-giljong.git
cd drift-app-giljong
git checkout feature/personal-ai-workspace
npm ci                          # node-pty를 Electron에 맞게 다시 빌드
npx install-electron            # Electron 본체. 처음 실행할 때 저절로 받지만 미리 받는다
npm run patch:electron-name     # 개발용 앱 이름과 아이콘을 Drift로
npm run fetch:agent-desktop:mac -w @drift/desktop   # 다른 앱 조작 도구(선택)
./scripts/verify.sh             # 타입 검사 → 테스트 → 빌드
```

기대 결과: 데스크톱 테스트 통과, 서버 테스트 24개는 "건너뜀". Windows 전용 테스트가 빠져 통과 개수는 531개보다 적을 수 있다.

### 실행

**`npm run dev`는 설치된 원본 Drift와 같은 데이터 폴더(`~/Library/Application Support/Drift`)를 쓴다.** 원본 Drift를 쓰는 Mac이라면 아래처럼 폴더를 나눠 실행한다. 원본 0.40.2에는 중복 실행을 막는 기능이 없어서, 둘을 함께 켜면 서로 파일을 덮어쓸 수 있다.

```bash
npm run build
npx electron apps/desktop --user-data-dir="$HOME/drift-dev-data"
git checkout -- apps/desktop/dist-electron   # 끝나면 되돌린다
```

- `dist-electron`에 커밋된 파일은 원본의 옛 빌드다. **되돌린 뒤 빌드하지 않고 `electron`을 실행하면 옛 코드가 돈다.**
- 원본을 쓰지 않는 Mac이면 `npm run dev`로 충분하다. 화면을 고치면 바로 반영된다.
- 처음 키를 저장할 때 macOS가 키체인 접근을 물을 수 있다. 다른 앱 조작 기능은 손쉬운 사용과 화면 기록 권한이 필요하다. 권한은 사용자가 직접 허용한다.

### 먼저 확인할 것

1. 새 데이터 폴더로 켜서 시작 안내가 뜨고, 서버와 로그인 없이 업무가 만들어지는지.
2. 터미널 카드, Claude Code와 Codex 카드. Finder에서 연 앱이 CLI를 찾는지(셸과 `PATH`가 다르다).
3. 실제 업무 하나를 실행, 승인, 검수, 완료까지. 앱을 껐다 켠 뒤 이어지는지.
4. 창 닫기(macOS에서는 항상 숨기고 세션을 유지한다), Dock 아이콘, 메뉴 막대 아이콘, 완전 종료.

### 베타 빌드

```bash
npm run dist:beta:mac    # apps/desktop/release-beta/. 게시하지 않음
git checkout -- apps/desktop/dist-electron
```

- `.dmg`와 `.zip`이 나온다. 만든 Mac의 CPU용(Apple Silicon이면 arm64)이다. 데이터는 `~/Library/Application Support/Drift Workspace`로 원본과 분리된다.
- 공증이 없어 처음 열 때 Gatekeeper가 막는다. `시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기`로 사용자가 허용한다.
- 사내 업데이트 주소를 쓰면 `latest-mac.yml`과 `.zip`을 올린다. macOS의 업데이트 적용은 확인하지 못했다.
- 버전 규칙과 나머지는 [BETA.md의 빌드 방법](BETA.md#빌드하는-방법-배포-담당자).

## 8. Android 앱 빌드와 PC 연결

```bash
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"   # Homebrew로 깔았으면 17이 아닌 것이 나올 수 있다. 그때는 /opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME="$HOME/Library/Android/sdk"     # 플랫폼 36, 빌드 도구 35.0.0
cd apps/mobile
./gradlew testDebugUnitTest
./gradlew assembleDebug       # app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleRelease     # app/build/outputs/apk/release/
"$ANDROID_HOME/platform-tools/adb" install -r app/build/outputs/apk/debug/app-debug.apk
```

- **서명 키는 저장소에 없다.** 원본은 회사 Windows PC의 `apps/mobile/keystore/`에 있다. 그 PC의 `%USERPROFILE%\drift-signing-backup`에서 만든 암호화 백업(`drift-mobile-signing-*.7z`)을 USB로 옮겨 [서명 키 옮기기](../../apps/mobile/README.md#서명-키-옮기기)대로 복원한다. 새 키를 만들지 않는다.
- 키가 없으면 `assembleRelease`는 서명되지 않은 `app-release-unsigned.apk`를 만들고, 이 파일은 설치되지 않는다. 시험은 `assembleDebug`로 한다.
- 디버그 APK와 배포용 APK는 서명이 달라 서로 덮어 설치할 수 없다. 바꾸려면 앱을 지우고 PC를 다시 등록한다.

연결:

1. PC의 `설정 → 휴대폰`에서 `휴대폰 연결 허용`을 켜고 QR 코드를 띄운다. macOS 방화벽이 물으면 허용한다.
2. 휴대폰에서 QR을 찍고, 양쪽의 숫자 네 자리가 같은지 본 뒤 PC에서 허용한다.
3. **외부에서 쓰려면** Mac과 휴대폰에 Tailscale을 설치해 같은 계정으로 켠다. 이미 등록한 휴대폰은 같은 네트워크에서 앱을 한 번 열면 새 주소를 받는다(직접 넣으려면 `설정 → 주소 추가`). 공유기 포트는 열지 않는다.
4. 에뮬레이터나 카메라를 쓸 수 없는 기기는 PC에서 `링크 복사`를 누르고 앱에 붙여 넣는다. 에뮬레이터로 확인한 것은 외부 접속 검증이 아니다.

자세한 사용법은 [apps/mobile/README.md](../../apps/mobile/README.md).

## 9. 협업 서버 실행과 인증

개인 모드만 쓰면 필요 없다. 개발용으로 이 Mac에서 띄우는 가장 짧은 방법:

```bash
cd apps/server/deploy
cp .env.example .env     # DB_PASSWORD에 openssl rand -hex 24의 값, PUBLIC_URL=http://127.0.0.1:3900, TRUST_PROXY=false
docker compose up -d --wait
curl http://127.0.0.1:3900/health
docker compose exec server node dist/cli.js invite "개발팀"     # 첫 초대 코드
```

Drift의 `협업 → 팀 업무`에 서버 주소와 초대 코드를 넣고 가입한다. `docker compose down`은 데이터를 남기고, `down -v`는 지운다.

- **자체 계정**이 기본이다. 비밀번호 초기화와 계정 닫기는 서버의 명령줄(`cli.js`)에서 한다.
- **SSO**는 제공자에 `<PUBLIC_URL>/api/auth/oidc/callback`을 등록하고 `.env`의 `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`을 채운다. 제공자별 값, HTTPS, 백업은 [서버 문서](../../apps/server/README.md).
- 서버 테스트는 서버 문서의 [개발과 테스트](../../apps/server/README.md#개발과-테스트)대로 실행한다. 임시 PostgreSQL은 명령이 직접 띄운다. 27개가 통과해야 하고, `NOT VERIFIED`가 나오면 통과가 아니다.

## 10. 환경별 설정과 주의사항

| | macOS | Windows |
| --- | --- | --- |
| 원본 Drift와 `npm run dev`의 데이터 | `~/Library/Application Support/Drift` | `%APPDATA%\Drift` |
| 베타 앱의 데이터 | `~/Library/Application Support/Drift Workspace` | `%APPDATA%\Drift Workspace` |
| 키와 토큰의 암호화 | 키체인 | DPAPI |
| 네이티브 모듈 | Xcode 명령줄 도구로 빌드 | 빌드 도구가 없으면 `npm ci --ignore-scripts` 뒤 `npx install-electron`. 들어 있는 미리 빌드된 파일을 쓴다 |

**저장소에 없어서 따로 옮기거나 다시 만들어야 하는 것**

| 무엇 | 방법 |
| --- | --- |
| Android 서명 키 (`apps/mobile/keystore/`) | 암호화 백업을 복원([절차](../../apps/mobile/README.md#서명-키-옮기기)). 다시 만들면 기존 앱을 업데이트할 수 없다 |
| 업데이트 서명 키 (`~/Dev/drift-releases/keys/update-signing.pem`) | 파일을 옮긴다. 잃어버리면 이미 설치된 앱이 업데이트를 받지 못한다 |
| 서버의 `.env` | PC마다 새로 만든다 |
| AI 도구 로그인, AI 서비스 키, 팀 로그인, SSH 비밀번호 | PC마다 다시 로그인한다. 암호화 키가 PC에 묶여 있어 파일을 복사해도 풀리지 않는다 |
| 업무와 보드 데이터 | 옮기지 않아도 개발에는 문제없다 |
| 설치 파일 (`apps/desktop/release-beta/`) | 다시 빌드한다 |

**환경변수**

| 이름 | 용도 |
| --- | --- |
| `DRIFT_UPDATE_URL`, `DRIFT_EXTERNAL_OFF` | 베타를 빌드할 때의 사내 업데이트 주소, 끌 외부 연결. [BETA.md](BETA.md) |
| `TEST_DATABASE_URL` | 서버 테스트용 DB |
| `VERIFY_SKIP_BUILD=1` | `verify.sh`의 빌드 생략. `--fast`와 같다 |
| 서버 설정 전체 | [apps/server/deploy/.env.example](../../apps/server/deploy/.env.example) |

**주의사항**

- 빌드하면 `apps/desktop/dist-electron`이 바뀐다. 커밋에 넣지 않는다. `verify.sh`는 스스로 되돌리지만 `npm run dev`, `build`, `dist:*`는 되돌리지 않는다.
- 실제 AI로 시험하면 계정의 사용량이 든다. 자동 테스트는 AI를 부르지 않는다.
- 시험용 폴더에서 AI를 처음 실행하면 폴더 신뢰를 묻는다. 앱이 대신 승인하지 않는다.
- 안정적으로 쓰는 Drift와 개발 중인 Drift를 분리한다. 후속 작업은 별도 브랜치나 worktree에서 한다(이슈 #10의 원칙).

## 11. 다음 작업 순서 (이슈 #10)

기준은 [이슈 #10](https://github.com/giljong/drift-app-giljong/issues/10)이다. 시작하기 전에 이슈를 다시 읽는다. 아래는 2026-12-24에 읽은 내용과 현재 코드의 차이다.

| 순서 | 할 일 | 지금 있는 것 | 남은 것 |
| --- | --- | --- | --- |
| 1 | **3차 완료 확인** | 구현과 푸시, Windows 검증 | macOS는 실제 AI 업무까지 확인함([PROGRESS.md](PROGRESS.md#4차-6-macos의-실제-ai-업무-2026-12-25)). 실제 Android 연결도 확인함([PROGRESS.md](PROGRESS.md#4차-7-실제-휴대폰-2026-12-25)) |
| 2 | **4차 선행 [#4](https://github.com/giljong/drift-app-giljong/issues/4)** 터미널 성능 | xterm.js 6 기본 렌더러(WebGL 애드온 없음). `src/renderer/main.ts`, `packages/host-local` | **마침.** 엔진은 그대로 두었다. [PERFORMANCE.md](PERFORMANCE.md) |
| 3 | **4차 [#1](https://github.com/giljong/drift-app-giljong/issues/1)** 사람 중심 보드 | 보기 여섯 개, 휴대폰의 단계별 목록·옵션·프로젝트 기억 | **구현과 에뮬레이터 확인을 마침.** 진행 기록·대기 이유·프로젝트 화면을 보완했다([PROGRESS.md](PROGRESS.md#4차-10-진행-상황-표시와-프로젝트-화면-2026-12-25)). 실제 휴대폰은 5장. [FEATURES.md](FEATURES.md) |
| 4 | **온보딩** | 시작 안내, CLI 설치·로그인·실행 차단 구분, 공식 설치 안내 (`support-ui.ts`, `electron/support/health.ts`) | **구현을 마침**(경로 직접 지정, 로그인 취소, PATH, 새 사용자 재현). 실제 설치·로그인을 처음부터 해 보는 것은 베타 테스터로 확인 |
| 5 | **웹 Live Preview** | 업무별 주소, 서버 찾기, PC 웹 카드, 휴대폰 중계 | **구현과 에뮬레이터 확인을 마침.** 실제 휴대폰은 5장. [FEATURES.md](FEATURES.md#업무의-웹-화면-live-preview) |
| 6 | **외부 네트워크 원격 관제** (베타 필수) | 앱의 연결 방식, `설정 → 휴대폰`의 단계별 안내, 새 주소 자동 전달 | **5G와 Tailscale로 확인을 마침.** [PROGRESS.md](PROGRESS.md#4차-8-외부-네트워크-2026-12-25) |
| 7 | **안정화와 베타 준비** (12/27까지) | 빌드 구성, BETA.md | 새 기능을 멈추고 회귀, 설치, 복구 검증 |
| 8 | **1차 베타** (12/28 목표) | | 사용자 최종 확인 뒤 테스터 3~5명에게만. 중대한 문제가 있으면 보류 |
| 9 | **5차 [#7](https://github.com/giljong/drift-app-giljong/issues/7)** 에이전트와 실행 환경 (사용자 지시로 베타보다 먼저 진행) | 구현과 실제 앱 확인 | 5장의 항목. [PROGRESS.md](PROGRESS.md#5차-3-확인한-것-2026-12-26) |
| 10 | **피드백과 안정화** | 앱의 피드백 기능 | 결과를 보고 사용자가 다음 단계를 정한다 |

그 뒤는 #6 → #2 → #8 → #5 → #9 → #3 순서다. **사용자가 지시하기 전에는 6차 이후를 시작하지 않는다.**

이슈의 체크박스는 아직 하나도 표시하지 않았다. 표시는 사용자가 확인한 뒤에 한다.

## 5차 안정화 결과 (2026-12-26)

네 번째 검수에서 남았던 결함은 모두 고쳤고, 16차 독립 검수까지 받아 차단 결함이 없다. 회차별 결과, 이때 정한 규칙, 알고 남긴 한계는 [PROGRESS.md](PROGRESS.md)의 "5차-3"에 있다. 지시 전달(`service.ts`의 `entering`, `engine.ts`의 `onWay`)과 원격 사본(`place.ts`)은 예외를 하나 더할 때마다 다른 경우가 깨졌다. 고칠 때는 규칙을 먼저 읽고 `place-*`, `task-engine`, `acp` 테스트를 함께 돌린다.

19차에서 고친 것(`6d3e028`)도 다시 독립 검수를 받았다([PROGRESS.md](PROGRESS.md#5차-6-프로젝트-채팅-실행-방식-업무-속도-2026-12-26)).

**남은 일:** 제한 베타에서 유료 모델과 다른 실제 컴퓨터로의 SSH 확인.
