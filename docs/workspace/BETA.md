# Drift Workspace 사내 베타

원본 Drift와 함께 설치할 수 있는 별도 앱입니다. 서로 데이터를 덮어쓰거나 업데이트를 바꾸지 않습니다.

| 항목 | 원본 Drift | Drift Workspace |
| --- | --- | --- |
| 앱 ID | `app.drift.desktop` | `app.drift.workspace.beta` |
| 데이터 | `%APPDATA%\Drift` | `%APPDATA%\Drift Workspace` |
| 설치 위치(기본) | `%LOCALAPPDATA%\Programs\@driftdesktop` | `%LOCALAPPDATA%\Programs\drift-workspace` |
| 실행 파일 | `Drift.exe` | `DriftWorkspace.exe` |
| 업데이트 | 원본 GitHub 릴리스 | [Fork의 GitHub Release](https://github.com/giljong/drift-app-giljong/releases), 또는 지정한 사내 주소 |

macOS의 데이터 위치는 `~/Library/Application Support/Drift Workspace`입니다.

## 설치 (macOS)

Apple Silicon, macOS 13 이상입니다.

1. `Drift-Workspace-<버전>-mac-arm64.dmg`를 열고 `Drift Workspace`를 `Applications` 폴더로 끌어 놓습니다.
2. Apple 공증이 없는 빌드라 처음 열 때 macOS가 막습니다. 배포한 사람에게 받은 파일인지 확인한 뒤 `시스템 설정 → 개인정보 보호 및 보안` 아래쪽에서 `그래도 열기`를 누릅니다. 한 번만 하면 됩니다.
3. 처음 실행하면 시작 안내가 열립니다.

**새 버전으로 바꾼 뒤 처음 실행하면** macOS가 "Drift Workspace Safe Storage" 키체인 접근을 물을 수 있습니다. Drift가 저장해 둔 휴대폰 연결 키와 팀 로그인을 여는 데 필요합니다. Mac 암호를 넣고 `항상 허용`을 누르세요. 거부해도 저장된 내용은 지워지지 않으며, 다시 실행하면 다시 묻습니다. 유료 서명 인증서가 없어 macOS가 새 버전을 다른 앱으로 보기 때문입니다.

## 설치 (Windows)

**지금은 Windows 설치 파일을 배포하지 않습니다.** 코드 서명을 준비한 뒤 제공할 예정이며, 그때까지는 [소스로 실행](INSTALL-WINDOWS.md)합니다. 아래는 설치 파일을 배포할 때의 안내입니다.

1. `Drift-Workspace-<버전>-win-x64.exe`를 실행합니다. 개발 도구나 관리자 권한은 필요 없습니다.
2. 코드 서명이 없는 빌드라 Windows가 "알 수 없는 게시자"라고 알립니다. 배포한 사람에게 받은 파일인지 확인하세요. 조직 정책으로 서명되지 않은 앱이 막혀 있으면 관리자에게 허용이나 서명을 요청해야 합니다.
3. 처음 실행하면 시작 안내가 열립니다. 혼자 쓰기·팀과 함께 쓰기, AI 도구, 작업 폴더, 첫 업무 순서입니다. `설정 → 도움말·피드백`에서 다시 열 수 있습니다.

AI 도구는 하나 이상 필요합니다. Claude Code, Codex, Gemini, Cursor CLI의 설치와 로그인 상태를 앱이 확인합니다. 로그인은 각 도구가 직접 처리하며 Drift는 그 내용을 보지 않습니다.

**Codex의 승인을 Drift와 휴대폰에서 답하려면** 보드에서 Codex 카드를 한 번 열고, Codex가 `Hooks need review`를 띄우면 내용을 확인한 뒤 신뢰하세요. 다음 업무부터 적용됩니다. 신뢰하지 않아도 업무는 되며, 승인은 PC의 세션에서 답합니다. 새 폴더를 신뢰할지는 언제나 PC에서 답합니다.

휴대폰에서도 쓰려면 `Drift-Mobile-<버전>.apk`를 설치합니다. 삼성 휴대폰에서 설치가 막히면 `설정 → 보안 및 개인정보 보호 → 보안 위험 자동 차단`을 설치하는 동안만 끄고, 끝나면 다시 켜세요. 방법은 [휴대폰 앱 설명](../../apps/mobile/README.md)에 있습니다.

## 기존 Drift의 데이터 가져오기

이 PC에 원본 Drift의 데이터가 있으면 시작 안내 첫 화면에 가져오기가 나옵니다. 보드, 업무, 일지, 설정을 **복사**하며 원본은 바꾸지 않습니다. 복사하기 전에 원본 Drift를 종료하세요.

가져오지 않는 것: 저장된 SSH 비밀번호와 API 키(앱마다 다른 키로 암호화됨), 팀 서버 로그인, 화면 배치 같은 창 설정.

## 업데이트

beta.9부터 앱이 [Fork의 GitHub Release](https://github.com/giljong/drift-app-giljong/releases)에서 새 버전을 찾는다. **beta.8까지는 이 기능이 없으므로 새 버전을 직접 내려받아 설치한다.** Windows에서 소스로 실행하면 앱 안의 업데이트가 동작하지 않는다. [Git 태그로 업데이트](INSTALL-WINDOWS.md#6-새-버전으로-업데이트)한다.

- **데스크톱:** 새 버전이 있으면 창 위에 알림이 나온다. `변경 내용`을 보고 `업데이트`, `재시작`을 누른다. 실행 중인 업무가 있으면 먼저 묻는다.
- **Android:** `설정 → 앱 업데이트`. 내려받아 확인한 뒤 Android의 설치 화면을 연다. 처음에는 이 앱의 설치 허용을 묻는다. 연결한 PC와 설정은 남는다.
- **확인하는 것:** 두 앱 모두 `SHA256SUMS`의 서명과 파일의 해시를 앱에 든 공개 키로 확인하고, 맞지 않으면 설치하지 않는다. Android는 앱 이름, 서명 인증서, versionCode도 본다.
- 공개 저장소라 GitHub 로그인이나 토큰이 필요 없다.

다른 방법:

- **설치 파일로:** 새 버전의 설치 파일을 실행하면 데이터와 설정을 유지한 채 바뀝니다.
- **사내 주소로:** (GitHub Release 대신) 빌드할 때 `DRIFT_UPDATE_URL`을 주면 앱이 그 주소의 `latest.yml`(macOS는 `latest-mac.yml`)을 보고 새 버전을 알립니다. 내려받기와 설치는 사용자가 누를 때만 합니다. 주소는 `https`여야 하고, 사내망 주소는 `http`도 됩니다. 원본의 릴리스는 어떤 경우에도 확인하지 않습니다.

`https` 웹 서버의 한 폴더에 `latest.yml`, 설치 파일(`.exe`), `.exe.blockmap`을 함께 올립니다. macOS는 `latest-mac.yml`과 `.zip`입니다. `yml` 파일은 마지막에 올리세요. 서명되지 않은 앱을 막는 PC에서는 업데이트의 설치 단계도 막혀 앱만 종료됩니다. 다시 실행하면 이전 버전을 그대로 쓸 수 있습니다.

## 제거와 재설치

Windows는 앱 목록에서, macOS는 앱을 휴지통으로 옮겨 제거합니다. 데이터는 남기 때문에 다시 설치하면 이어서 쓸 수 있습니다. 완전히 지우려면 제거한 뒤 데이터 폴더를 지우세요. 업무용 폴더(`문서\Drift`)는 데이터 폴더와 별개입니다.

## 외부 인터넷을 쓰는 기능

| 기능 | 언제 | 끄는 방법 |
| --- | --- | --- |
| AI 서비스 | 해당 AI로 업무나 카드를 실행할 때 | `설정 → AI 팀`에서 쓰지 않도록 설정. 사내 서버의 모델은 사용자 정의 연결로 등록 |
| 업데이트 확인 (GitHub) | 시작할 때와 4시간마다. 휴대폰은 앱을 열 때 | `설정 → 도움말·피드백`. 조직 전체는 빌드할 때 `DRIFT_EXTERNAL_OFF=updates` |
| 포토몬 그림·이름 | 게임을 열 때 | 위와 같음(`creatures`) |
| 외부 업무(Jira, Asana, Slack, Linear, Notion, GitHub, GitLab) | 서비스를 연결했을 때만. 목록을 볼 때와, 진행 중인 연결된 업무를 5분마다 | 연결하지 않거나 `설정 → 외부 업무`에서 연결 해제. 자세한 것은 [INTEGRATIONS.md](INTEGRATIONS.md) |
| 팀 서버 | 팀 서버를 연결했을 때만 | 연결하지 않으면 요청 없음. 주소는 조직의 서버 |
| SSO | 팀 서버에 OIDC를 설정했을 때만 | 서버의 OIDC 설정을 비움 |
| 웹 카드 | 사용자가 주소를 열 때 | 열지 않음 |
| 휴대폰 연결 | 켰을 때만. 휴대폰이 같은 네트워크나 VPN으로 이 PC에 직접 연결하며 외부 서버를 거치지 않음 | `설정 → 휴대폰`(기본 꺼짐) |
| 휴대폰의 음성 입력 | 마이크 단추를 누를 때. 휴대폰의 음성 인식 앱이 처리 | 쓰지 않음 |

개인 모드는 위 항목을 모두 꺼도 동작합니다. AI 실행에만 해당 AI 서비스와의 연결이 필요합니다.

## 문제가 생겼을 때

`설정 → 도움말·피드백`에서 상태를 점검하고 피드백을 남깁니다.

- 피드백은 먼저 이 PC에만 저장합니다. `파일로 저장`으로 내보내거나, 팀 서버를 쓰면 `팀에 보내기`로 팀 업무로 등록합니다. 팀 업무가 되면 처리 상태를 같은 화면에서 볼 수 있고, 담당자는 그 업무를 자기 AI에게 바로 맡길 수 있습니다.
- 화면 캡처와 진단 정보는 고른 경우에만 붙고, 저장하기 전에 내용을 볼 수 있습니다. 자동으로 수집하거나 보내는 정보는 없습니다.
- 진단 정보에는 버전, AI 도구의 설치·로그인 여부, 업무 수, 앱 오류 기록이 들어갑니다. 대화, 프롬프트, 코드, 키, 이메일, 사용자 폴더 이름은 넣지 않습니다.
- 앱 오류 기록 파일: 데이터 폴더의 `drift/logs/app.log`

## 빌드하는 방법 (배포 담당자)

```bash
npm install
npm run dist:beta:win     # apps/desktop/release-beta/ 에 설치 파일. 게시하지 않음
npm run dist:beta:mac     # macOS에서 실행
```

- 배포할 때마다 `apps/desktop/electron-builder.beta.cjs`의 `BETA` 번호를 올립니다. 버전은 `<원본 버전>-beta.<번호>`입니다.
- **게시:** `main`의 커밋에서 빌드한 파일을 한 폴더에 모으고 `node scripts/beta-sums.mjs <폴더>`로 `SHA256SUMS`와 `SHA256SUMS.sig`를 만든다. 태그는 `workspace-<버전>`, 종류는 Pre-release다. `v*` 태그는 원본의 Windows 릴리스 작업을 실행하므로 쓰지 않는다. 데스크톱 업데이트에는 `latest-mac.yml`, `.zip`, 두 `SHA256SUMS` 파일이, 휴대폰에는 `.apk`와 두 `SHA256SUMS` 파일이 있어야 한다.
- **업데이트 서명 키:** `~/Dev/drift-releases/keys/update-signing.pem`. 저장소에 없다. **잃어버리면 이미 설치된 앱이 새 버전을 받지 못하므로** Android 서명 키처럼 따로 백업한다. 공개 키는 `electron-builder.beta.cjs`와 `apps/mobile/app/build.gradle.kts`에 있다.
- 한 버전의 파일을 바꿔 올리지 않는다. 고치면 번호를 올려 새로 게시한다.
- Windows에 Visual Studio C++ 도구가 없으면 `npm install`이 실패합니다. 대신 `npm ci --ignore-scripts`와 `npx install-electron`을 실행하세요. `node-pty`는 패키지에 들어 있는 미리 빌드된 파일을 씁니다.
- macOS에서는 `.dmg`와 `.zip`이 나옵니다. 공증이 없어 처음 열 때 `시스템 설정 → 개인정보 보호 및 보안`에서 허용해야 합니다.
- 빌드한 뒤 `git checkout -- apps/desktop/dist-electron`으로 커밋된 빌드 산출물을 되돌립니다.
- 스마트 앱 컨트롤이나 조직 정책이 서명 없는 실행 파일을 막는 PC에서도 빌드됩니다. 이때 제거 프로그램은 실행하지 않고 파일에서 꺼냅니다. 다만 그런 PC에는 서명 없는 설치 파일을 **설치할 수 없습니다.** 이 보호 기능을 끄지 말고 서명한 설치 파일을 배포하세요.
- 오픈소스 고지는 `dist:beta:*`가 만들어 설치 파일에 넣습니다. 따로 만들려면 `npm run notices -w @drift/desktop`을 실행합니다.
- 코드 서명 인증서가 있으면 electron-builder의 서명 설정(`win.signtoolOptions` 또는 `CSC_LINK`)과 `signExecutable`을 추가하세요.
