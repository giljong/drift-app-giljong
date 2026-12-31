# Windows에서 소스로 실행하기

Windows용 설치 파일은 아직 없습니다. 코드 서명을 준비한 뒤 제공할 예정입니다. 그때까지는 저장소를 내려받아 직접 실행합니다.

> **개발자용 최신 코드**는 `main`에서 받습니다. WSL2와 SSH 호스트 기능은 `workspace-0.40.2-beta.10`에 없습니다. 배포판을 재현하려는 경우에만 아래 복제 명령의 `main`을 해당 태그로 바꾸세요.

모든 명령은 **PowerShell**에서 한 묶음씩 복사해 실행합니다. 관리자 권한으로 열 필요는 없습니다.

## 1. 준비

| 필요한 것 | 버전 |
| --- | --- |
| Windows | x64. Windows 11 권장, Windows 10은 1809 이상 |
| Git | 최신 |
| Node.js | **22.13 이상**. LTS(22, 24, 26) 권장 |
| npm | Node.js에 들어 있는 것 |
| 디스크 | 약 2GB |

**Visual Studio, C++ 빌드 도구, Python은 필요 없습니다.** 터미널에 쓰는 `node-pty`에 Windows용으로 미리 빌드된 파일이 들어 있습니다. Android Studio와 Docker도 필요 없습니다.

Git과 Node.js가 없으면 설치합니다.

```powershell
winget install --id Git.Git -e
winget install --id OpenJS.NodeJS.LTS -e
```

`winget`이 없으면 [Git](https://git-scm.com/downloads/win)과 [Node.js](https://nodejs.org/)에서 받습니다. 설치한 뒤 **PowerShell을 새로 열고** 버전을 확인합니다.

```powershell
git --version
node --version
npm.cmd --version
```

> 이 문서는 `npm` 대신 `npm.cmd`, `npx` 대신 `npx.cmd`를 씁니다. PowerShell의 실행 정책을 바꾸지 않아도 되기 때문입니다.

## 2. 내려받기와 설치

```powershell
cd $HOME
git clone --branch main https://github.com/giljong/drift-app-giljong.git drift-workspace
cd drift-workspace
```

태그를 지정한 경우에만 `detached HEAD` 안내가 나옵니다.

```powershell
npm.cmd ci --ignore-scripts
npx.cmd install-electron
npm.cmd run build
```

- `--ignore-scripts`를 빼지 마세요. 빼면 `node-pty`를 새로 빌드하려고 해서 C++ 도구가 없는 PC에서는 실패합니다.
- `npx.cmd install-electron`은 앱을 실행하는 Electron을 내려받습니다. 성공하면 아무 말 없이 끝날 수 있습니다.
- `vulnerabilities` 안내가 나와도 `npm audit fix`를 실행하지 마세요. 확인한 의존성 버전이 바뀝니다.

## 3. 실행

```powershell
cd "$HOME\drift-workspace"
.\node_modules\electron\dist\electron.exe apps\desktop "--user-data-dir=$env:APPDATA\Drift Workspace"
```

처음 실행하면 시작 안내가 열립니다. 다음부터는 이 두 줄만 실행하면 됩니다.

- **`--user-data-dir`는 항상 같은 값으로 붙이세요.** 업무, 채팅, 설정이 이 폴더에 저장됩니다. 나중에 나올 설치 파일도 같은 폴더를 쓰도록 만들어져 있습니다.
- 빼고 실행하거나 `npm run dev`로 실행하면 원본 Drift의 폴더(`%APPDATA%\Drift`)를 씁니다. 업무가 비어 보이고, 원본 Drift를 쓰는 PC에서는 데이터가 섞일 수 있습니다.
- 소스로 실행하면 앱 이름은 `Drift`, 버전은 `0.40.2`로 나옵니다. 베타 번호는 `git describe --tags`로 확인합니다.
- **앱 안의 자동 업데이트는 동작하지 않습니다.** [6번](#6-새-버전으로-업데이트)대로 업데이트합니다.

## 4. AI 도구 연결

**WSL2 또는 SSH를 쓸 경우** [실행 환경 가이드](../../docs-src/hosts.md)를 따라 Linux 쪽에 AI 도구를 설치하고 로그인하세요. 호스트 패키지를 준비한 뒤 **설정 → 실행 환경 → 확인하고 추가**를 누릅니다. 아래 PowerShell 설치 절차는 Windows에서 직접 업무를 실행할 때 사용합니다.

하나 이상 필요합니다. Drift는 AI 도구의 로그인 정보를 받지 않습니다. 로그인은 각 도구에서 직접 합니다.

**Claude Code** ([공식 설치 안내](https://code.claude.com/docs/en/setup))

```powershell
irm https://claude.ai/install.ps1 | iex
```

PowerShell을 새로 열고 로그인합니다.

```powershell
claude
```

**Codex** ([공식 설치 안내](https://developers.openai.com/codex/cli))

```powershell
npm.cmd install -g @openai/codex
codex.cmd login
```

`codex.cmd`를 찾지 못하면 PowerShell을 새로 엽니다. Codex가 Windows 샌드박스 설정이나 관리자 승인을 물으면 [공식 설명](https://developers.openai.com/codex/windows)을 보고 정하세요. 회사 PC라면 관리자에게 문의합니다.

Gemini CLI, Cursor CLI, OpenCode와 ACP 에이전트도 연결할 수 있지만 실제 계정으로 충분히 확인하지 못했습니다.

설치와 로그인을 마치면 **Drift를 완전히 종료하고 새 PowerShell에서 다시 실행합니다.** Windows에서는 실행 중인 앱이 바뀐 `PATH`를 읽지 못합니다. 그다음 `설정 → 도움말·피드백`에서 상태를 확인합니다.

## 5. Android 앱 연결

휴대폰은 PC의 Drift에 연결해 쓰는 원격 화면입니다. AI는 PC에서 실행되므로 PC의 Drift가 켜져 있어야 합니다.

1. 휴대폰에서 [beta.10 릴리스](https://github.com/giljong/drift-app-giljong/releases/tag/workspace-0.40.2-beta.10)의 `Drift-Mobile-1.0.0-beta.10.apk`를 받아 설치합니다.
2. PC의 `설정 → 휴대폰`에서 `휴대폰 연결 허용`을 켜고 QR 코드를 띄웁니다.
3. Windows 방화벽이 `Electron`의 통신을 물으면, 내 PC이고 믿는 네트워크일 때 **개인 네트워크만** 허용합니다. 회사 정책으로 막혀 있으면 관리자에게 문의합니다.
4. 휴대폰의 `PC 추가`로 QR 코드를 스캔하고, 양쪽의 숫자 네 자리가 같은지 확인한 뒤 PC에서 허용합니다.

기본 포트는 TCP 47830입니다. 사용 중이면 47839까지에서 고릅니다. 밖에서 쓰는 방법은 [휴대폰 앱 설명](../../apps/mobile/README.md#집이나-회사-밖에서)에 있습니다. 공유기의 포트를 인터넷에 열지 마세요.

## 6. 새 버전으로 업데이트

### main 개발 버전

Drift를 완전히 종료하고 `git status --short`로 작업 내용을 확인하세요. 아래 명령은 두 JS 파일의 변경이 빌드 결과뿐인 경우에 사용합니다. 직접 수정한 내용이 있으면 먼저 보관하세요.

```powershell
cd "$HOME\drift-workspace"
git status --short
git restore --worktree -- apps/desktop/dist-electron/main.js apps/desktop/dist-electron/preload.js
git switch main
git pull --ff-only origin main
npm.cmd ci --ignore-scripts
npx.cmd install-electron
npm.cmd run build
```

오류가 나면 그 단계에서 멈춥니다. 성공하면 [3번](#3-실행)으로 다시 실행하세요. 호스트도 변경됐다면 진행 중인 업무가 끝난 뒤 같은 소스에서 만든 패키지로 업데이트합니다.

### 배포 태그

진행 중인 업무를 마치고 Drift를 완전히 종료한 뒤 배포된 버전을 확인합니다.

```powershell
cd "$HOME\drift-workspace"
git fetch --tags
git tag --list "workspace-*" --sort=-v:refname
```

맨 위가 최신입니다. [릴리스 설명](https://github.com/giljong/drift-app-giljong/releases)을 읽고, 첫 줄의 태그를 원하는 버전으로 바꿔 실행합니다.

```powershell
$version = "workspace-0.40.2-beta.10"
git restore apps/desktop/dist-electron
git checkout $version
npm.cmd ci --ignore-scripts
npx.cmd install-electron
npm.cmd run build
```

그다음 [3번](#3-실행)의 명령으로 다시 실행합니다.

- `git restore`는 빌드하면서 바뀐 파일만 되돌립니다. 사용자 데이터는 건드리지 않습니다.
- 빌드를 건너뛰면 옛 화면이 나올 수 있습니다. 버전을 바꾸면 항상 빌드까지 하세요.
- 배포된 버전만 사용하려면 `workspace-` 태그를 쓰세요.
- beta.9에는 외부 업무 읽기의 보안 결함이 있습니다. beta.10 이상을 쓰세요.

## 데이터는 어디에 있나

| 무엇 | 위치 | 업데이트하면 |
| --- | --- | --- |
| 업무, 채팅, 보드, 설정, 휴대폰 연결 | `%APPDATA%\Drift Workspace` | 그대로 |
| 내 프로젝트 | 내가 고른 폴더 | 그대로 |
| 폴더를 고르지 않은 업무의 결과물 | `문서\Drift` | 그대로 |
| Claude Code, Codex의 로그인과 기록 | 각 도구의 폴더 | 그대로 |
| Drift 소스 | `%USERPROFILE%\drift-workspace` | 새 버전으로 바뀜 |

소스 폴더와 데이터 폴더는 따로 있습니다. 소스 폴더를 지우고 다시 받아도 업무와 설정은 남습니다. `%APPDATA%\Drift Workspace`는 지우지 마세요. 저장된 키는 이 Windows 계정으로 암호화되어 다른 PC로 복사하면 열리지 않습니다.

업데이트 전에 백업하려면 Drift를 종료하고 실행합니다.

```powershell
Copy-Item "$env:APPDATA\Drift Workspace" "$env:APPDATA\Drift Workspace backup $(Get-Date -Format yyyyMMdd-HHmmss)" -Recurse
```

## 문제가 생겼을 때

| 증상 | 해결 |
| --- | --- |
| `npm.ps1` 파일을 로드할 수 없다, 스크립트를 실행할 수 없다 | `npm.cmd`, `npx.cmd`, `codex.cmd`처럼 `.cmd`를 붙입니다. 실행 정책은 바꾸지 않아도 됩니다 |
| `git`이나 `node`를 찾을 수 없다 | 설치한 뒤 PowerShell을 새로 엽니다 |
| `EBADENGINE`, 버전 관련 오류 | `node --version`이 22.13 이상인지 확인합니다 |
| `node-gyp`, `Could not find any Visual Studio installation` | `npm.cmd ci --ignore-scripts`로 다시 설치합니다. `npm install`이나 `rebuild:native`는 C++ 도구가 필요합니다 |
| `EPERM`, `EBUSY` | Drift와 저장소 폴더를 쓰는 편집기, 터미널을 닫고 다시 실행합니다 |
| `electron.exe`가 없다 | `npx.cmd install-electron`을 다시 실행합니다. 회사 프록시를 쓰면 관리자에게 npm과 GitHub 접속 방법을 문의합니다 |
| Windows나 회사 정책이 `electron.exe` 또는 `.node` 파일을 막는다 | 아래 [실행이 막힐 때](#실행이-막힐-때)를 봅니다 |
| 창이 새로 열리지 않는다 | 이미 실행 중이면 기존 창이 나옵니다. 작업 표시줄의 알림 영역도 확인합니다 |
| 업무가 비어 보이거나 옛 화면이 나온다 | `--user-data-dir`를 [3번](#3-실행)과 같게 붙였는지, 버전을 바꾼 뒤 `npm.cmd run build`를 했는지 확인합니다 |
| `Failed to load native module` | `npm.cmd ci --ignore-scripts`를 다시 실행합니다. 계속되면 보안 정책이 막았는지 확인합니다 |
| Claude Code나 Codex를 찾지 못한다 | Drift를 종료하고 새 PowerShell에서 실행합니다. 그래도 안 되면 `where.exe claude`나 `where.exe codex`로 위치를 찾아 `설정 → 도움말·피드백`에서 직접 고릅니다 |
| 휴대폰이 연결되지 않는다 | 같은 네트워크인지, 방화벽이 개인 네트워크를 허용하는지, PC가 절전 상태가 아닌지 확인합니다 |

앱의 오류 기록은 `%APPDATA%\Drift Workspace\drift\logs\app.log`에 있습니다. 올리기 전에 개인정보나 회사 자료가 없는지 확인하세요.

### 실행이 막힐 때

소스로 실행해도 `electron.exe`와 `node-pty`의 실행 파일에는 코드 서명이 없습니다. 그래서 스마트 앱 컨트롤, Defender, 회사의 앱 제어 정책이 막을 수 있습니다.

**이 보호 기능을 끄거나 우회하지 마세요.** 회사 PC라면 관리자에게 허용할 수 있는지 문의하고, 개인 PC라면 서명된 설치 파일이 나올 때까지 기다려 주세요. 막혔을 때 나온 문구를 알려 주시면 서명 준비에 도움이 됩니다.

## Windows에서 다른 점

- 업무 폴더에서 켜진 개발 서버를 자동으로 찾지 못합니다. 웹 화면의 주소를 직접 넣습니다.
- 업무별 CPU와 메모리 사용량이 나오지 않습니다.
- iPhone 미러링처럼 Mac 앱을 쓰는 기능은 없습니다.
- SSH는 Windows에 들어 있는 OpenSSH를 씁니다. 없으면 저장소 폴더에서 `npm.cmd run fetch:win-openssh -w @drift/desktop`을 실행합니다.
- AI가 다른 Windows 앱을 조작하게 하려면 `npm.cmd run fetch:agent-desktop:win -w @drift/desktop`을 한 번 실행합니다. 쓰지 않으면 필요 없습니다. 앱마다 허용을 따로 묻습니다.

## 확인한 것과 확인하지 못한 것

2026-12-31에 Windows에서 `main`에 반영한 소스(`98874f1`)로 빌드하고 WSL2 연결과 모의 업무를 확인했습니다. [검증 범위](HANDOVER.md)를 참고하세요.

아래 표는 2026-12-28의 beta.10 기록입니다.

| | |
| --- | --- |
| macOS에서 확인 | 새로 복제한 태그에서 `--ignore-scripts` 설치, 빌드, 실행. beta.9에서 beta.10으로 태그를 바꾼 뒤 데이터 유지 |
| macOS에서 받아 확인 | Windows x64용 의존성과 Electron 45, 미리 빌드된 `node-pty` 파일이 있음 |
| 초기 버전에서 Windows 11로 확인 | C++ 도구 없이 설치와 테스트, 실제 Claude Code와 Codex 업무 |
| **확인하지 못함** | **이 문서의 PowerShell 명령, Windows에서 beta.10의 실행과 업데이트, 터미널과 AI 업무, 방화벽과 휴대폰 연결, Windows ARM64** |
