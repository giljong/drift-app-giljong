<p align="center">
  <img src="docs/assets/readme-banner.png" alt="Drift" width="520" />
</p>

<p align="center">
  <strong>여러 AI에게 프로젝트의 일을 맡기고, 진행과 결과를 한곳에서 확인하는 데스크톱 앱</strong>
</p>

<p align="center">
  <a href="#설치">설치</a>
  ·
  <a href="https://github.com/giljong/drift-app-giljong/releases/tag/workspace-0.40.2-beta.10">최신 베타 (beta.10)</a>
  ·
  <a href="docs/workspace/INSTALL.md">설치 가이드</a>
  ·
  <a href="docs/workspace/INSTALL-WINDOWS.md">Windows 가이드</a>
  ·
  <a href="#알려진-제한">알려진 제한</a>
</p>

---

**Drift Workspace**는 내 컴퓨터에 설치된 Claude Code, Codex 같은 AI 도구에 일을 맡기는 작업실입니다. 프로젝트마다 채팅을 열어 지시하면, Drift가 필요한 만큼 일을 나누고 다른 AI에게 검수시킨 뒤 결과를 정리합니다. 터미널과 문서를 자유롭게 펼치는 보드도 함께 쓸 수 있습니다.

AI는 선택한 실행 환경에서 내 계정으로 실행됩니다. Drift에 회원가입할 필요는 없습니다.

> **처음 써보시나요?** [Windows에서 실행](#windows에서-빠르게-실행하기)한 뒤 [첫 업무 맡기기](#첫-업무-맡기기)를 따라 해 보세요. 이 PC에서 시작하면 WSL2나 별도 서버가 필요 없습니다.

이 저장소는 [doob9p/drift-app](https://github.com/doob9p/drift-app)의 Fork입니다. 원본 Drift의 보드와 터미널 위에 업무 관리, AI 협업, 휴대폰 앱, 팀 협업을 더했습니다. 원본과 별개의 앱이며 지금은 **베타**입니다.

## 설치

| 환경 | 방법 | 상태 |
| --- | --- | --- |
| **macOS** (Apple Silicon, 13 이상) | [DMG 받기](https://github.com/giljong/drift-app-giljong/releases/download/workspace-0.40.2-beta.10/Drift-Workspace-0.40.2-beta.10-mac-arm64.dmg) · [설치 방법](docs/workspace/INSTALL.md#mac) | 지원 |
| **Windows** (x64) | [저장소를 받아 소스로 실행](docs/workspace/INSTALL-WINDOWS.md) | `main`에서 Windows 빌드와 WSL2 연결 확인 |
| **Android** (10 이상) | [APK 받기](https://github.com/giljong/drift-app-giljong/releases/download/workspace-0.40.2-beta.10/Drift-Mobile-1.0.0-beta.10.apk) · [설치 방법](docs/workspace/INSTALL.md#android) | 지원. PC의 Drift가 필요 |
| Intel Mac, Linux | 제공하는 파일 없음 | 확인하지 않아 지원하지 않음 |
| iPhone, iPad | 앱 없음 | 지원하지 않음 |

AI 도구가 하나 이상 필요합니다. [Claude Code](https://code.claude.com/docs/en/setup)나 [Codex](https://developers.openai.com/codex/cli)를 설치하고 로그인해 두세요. 사용량과 요금은 각 서비스의 내 계정에 적용됩니다.

- **Mac:** Apple 공증을 받지 않아 처음 열 때 macOS가 막습니다. `시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기`로 한 번 허용합니다.
- **Android:** 혼자 동작하는 앱이 아닙니다. PC에서 실행 중인 Drift에 연결해 쓰는 원격 작업 화면입니다.

### Windows에서 빠르게 실행하기

최신 개발 버전을 새 폴더에 받습니다. Git과 Node.js 22.13 이상이 있으면 PowerShell에서 실행합니다. C++ 빌드 도구는 필요 없습니다.

```powershell
cd $HOME
git clone --branch main https://github.com/giljong/drift-app-giljong.git drift-workspace
cd drift-workspace
npm.cmd ci --ignore-scripts
npx.cmd install-electron
npm.cmd run build
.\node_modules\electron\dist\electron.exe apps\desktop "--user-data-dir=$env:APPDATA\Drift Workspace"
```

준비, 업데이트, 오류 해결은 [Windows 가이드](docs/workspace/INSTALL-WINDOWS.md)에 있습니다.

## 첫 업무 맡기기

1. 시작 안내에서 **혼자 쓰기**를 고르고 Claude Code나 Codex 중 하나에 로그인했는지 확인합니다.
2. 작은 예제 프로젝트나 복사본을 엽니다. 실행 환경은 기본값인 **이 컴퓨터**로 둡니다.
3. **새 채팅**에서 아래 요청을 보내 보세요. AI 사용량은 로그인한 계정에 청구될 수 있습니다.

   > 이 프로젝트가 무슨 일을 하는지 세 줄로 설명해 줘. 처음 읽으면 좋은 파일 세 개와 그 이유도 알려 줘. 파일은 수정하지 마.

4. 답변과 작업 기록을 확인합니다. 이어서 같은 채팅에서 궁금한 파일을 하나 골라 더 물어보세요.

## 실행 환경 선택하기

WSL2와 SSH는 선택 사항입니다. 이 기능을 쓰려면 위의 Windows 실행 절차로 `main`을 받으세요. `beta.10` 배포 파일에는 포함되어 있지 않습니다.

| 원하는 작업 | 선택 | Drift 종료 후 |
| --- | --- | --- |
| 기존 PC에서 바로 작업 | 이 컴퓨터 | 로컬 업무는 중단됩니다 |
| Windows에서 Linux 도구 사용 | WSL2 배포판 | 정상 종료 시 실행 중인 업무를 유지합니다. PC 절전·종료와 WSL 종료에 영향을 받습니다 |
| PC를 꺼도 업무 계속 | 별도 Linux 서버로 SSH 연결 | 서버와 호스트 서비스가 계속 실행돼야 합니다 |

**설정 → 실행 환경**에서 등록한 뒤 이 컴퓨터의 프로젝트에서 **새 채팅**을 열고 실행할 환경을 고르세요. Drift가 프로젝트별로 선택을 기억합니다. WSL2는 SSH가 필요 없습니다. Linux용 호스트 패키지와 해당 환경의 AI 로그인이 필요합니다. [패키지 준비와 연결 방법](docs-src/hosts.md#준비)을 참고하세요.

처음 원격으로 보낼 때 전송 내용을 확인하세요. 자동 전송을 허용하면 다음 새 채팅부터 최신 파일, 미커밋 변경, 프로젝트 설정과 기억을 해당 환경에 보냅니다. 같은 프로젝트의 채팅은 한 목록에 모이고 각 채팅은 처음 실행한 환경에서 이어집니다.

완료 시 변경 사항을 이 컴퓨터의 작업 폴더에 자동으로 반영합니다. Git 결과는 별도 브랜치에도 남습니다. 양쪽에서 같은 파일을 수정했거나 삭제·실행 설정 등 검토할 변경이 있으면 자동 반영을 멈춥니다. [동기화 범위와 예외](docs-src/hosts.md#프로젝트-주고받기)를 확인하세요.

## 할 수 있는 일

### 프로젝트별 채팅과 업무

폴더가 곧 프로젝트입니다. 프로젝트마다 채팅을 여러 개 열고, 앱을 껐다 켜도 이어서 일합니다. 일의 크기에 맞게 방식을 고릅니다.

| 방식 | 이럴 때 | 검수 |
| --- | --- | --- |
| 직접 채팅 | 묻고 답하며 바로 진행 | 없음 |
| 빠른 작업 | AI 하나로 끝나는 작은 일 | 위험한 변경이거나 프로젝트 검사가 실패했을 때 |
| 자동 협업 | 여러 부분으로 나뉘는 일 | 프로젝트 설정에 따라 |
| 정밀 검수 | 결과가 특히 중요한 일 | 모든 변경 |

### AI 협업과 검수

- 총괄 AI가 일을 나눠 다른 AI에게 맡기고 결과를 합칩니다.
- 작업한 AI와 다른 세션이 결과를 독립적으로 검수합니다. 막는 결함은 고치게 한 뒤 다시 확인합니다.
- 누가 누구에게 무엇을 맡겼는지 관계도와 시간 순서로 보고, 바뀐 파일과 검사 결과를 함께 확인합니다.
- 질문, 승인 요청, 실패처럼 내가 답할 일은 한곳에 모입니다.
- 한도에 닿으면 기다리거나 다른 AI에게 넘길 수 있습니다.

### AI와 실행 환경

- **AI 도구:** Claude Code, Codex, Gemini CLI, Cursor CLI, OpenCode, 그 밖의 ACP 에이전트. 도구마다 모델과 역할을 정합니다.
- **작업 폴더:** 같은 저장소의 일이 겹치면 Git worktree로 나눠 진행합니다.
- **실행 위치:** 이 PC, WSL2, SSH로 연결한 Linux 호스트. 기존 Docker 실행은 ACP 에이전트용입니다.
- **개발 서버:** 업무마다 켜고 끄며, 앱 안에서 웹 화면을 확인합니다.

### 휴대폰

[Android 앱](apps/mobile/README.md)에서 새 일을 맡기고, 질문에 답하고, 명령을 승인하고, 바뀐 내용과 검수 결과를 봅니다. PC에서 켜진 개발 서버의 웹 화면도 Live Preview로 엽니다. PC와 직접 연결하며 중간 서버를 거치지 않습니다. 밖에서는 Tailscale 같은 VPN이 필요합니다.

### 외부 업무

외부 서비스의 업무나 메시지를 가져와 AI에게 맡기고, 확인한 결과를 댓글이나 상태로 돌려보냅니다. 토큰은 PC에만 저장합니다. [연결 방법과 지원 범위](docs/workspace/INTEGRATIONS.md)

| 서비스 | 연결 | 확인한 정도 |
| --- | --- | --- |
| GitHub Issues | REST API | 실제 계정으로 목록, 상세, 댓글 읽기 |
| Jira, GitLab | REST API | **가짜 서버로만 확인** |
| Asana, Slack, Linear, Notion | 공식 MCP | **가짜 서버로만 확인** |

가짜 서버로만 확인한 서비스는 실제 계정에서 목록이나 내용이 다르게 나올 수 있습니다.

### 혼자 또는 팀으로

- **개인 모드:** 서버 없이 바로 씁니다. 업무와 대화는 실행한 환경에 저장됩니다.
- **협업 모드:** 팀이 직접 운영하는 [서버](apps/server/README.md)에 연결해 업무, 메시지, 결과물을 공유합니다. 내가 공유한 것만 서버로 가고, AI와의 대화나 폴더 경로는 보내지 않습니다.

### 원본 Drift의 보드

<p align="center">
  <img src="docs/assets/screenshot-board.png" alt="터미널, SSH, AI 카드를 펼친 보드" width="720" />
</p>

<p align="center"><sub>원본 Drift의 문서용 데모 화면입니다. 호스트, IP, 경로는 예시이며 지금 화면과 조금 다를 수 있습니다.</sub></p>

- **자유 배치 보드:** 로컬·SSH 터미널, AI 세션, PDF, 웹 페이지를 카드로 펼치고 정렬합니다.
- **PDF 카드:** AI와 함께 읽고, 이전 버전과 바뀐 곳을 비교합니다.
- **Git 서랍:** 커밋 그래프, 브랜치, PR과 CI 상태, 커밋별 차이.
- **파일과 검색:** 폴더 탐색, 편집, 파일 안의 글 찾기.
- **자동화:** 정해진 요일과 시각에 프롬프트 실행.
- **메모, 회의 기록, 팀 수신함,** 그리고 눈·단풍·벚꽃·비·반딧불 테마.

보드의 자세한 사용법은 [원본 Drift 가이드](https://doob9p.github.io/drift-app/guide/)를 참고하세요. 이 Fork에서 더하거나 바꾼 기능은 나오지 않습니다.

## 시작하기

1. Drift를 열고 시작 안내에서 `혼자 쓰기`나 `팀과 함께 쓰기`를 고릅니다.
2. AI 도구의 설치와 로그인 상태를 확인합니다.
3. 프로젝트 폴더를 고르고 새 채팅에서 할 일을 적습니다.
4. AI가 묻거나 승인을 요청하면 답하고, 끝나면 변경과 검수 결과를 확인합니다.
5. 휴대폰에서도 쓰려면 `설정 → 휴대폰`의 QR 코드를 Android 앱으로 스캔합니다.

## 업데이트

| 환경 | 방법 |
| --- | --- |
| macOS | beta.9부터 앱의 새 버전 알림에서 `업데이트` |
| Android | beta.9부터 `설정 → 앱 업데이트` |
| Windows (소스 실행) | 자동 업데이트 없음. [main 또는 배포 태그로 업데이트](docs/workspace/INSTALL-WINDOWS.md#6-새-버전으로-업데이트) |

beta.8 이하의 Mac과 Android 앱은 새 파일을 받아 기존 앱 위에 설치합니다. 앱을 먼저 지우지 마세요. **beta.9에는 외부 업무 읽기의 보안 결함이 있으니 beta.10 이상을 쓰세요.**

## 알려진 제한

- Mac 앱은 Apple 공증이 없고, Windows 설치 파일은 코드 서명을 준비한 뒤 제공할 예정입니다.
- Windows에서는 beta.10을 실행해 보지 못했습니다. 스마트 앱 컨트롤이나 회사 정책이 서명 없는 실행 파일을 막을 수 있습니다.
- Asana, Slack, Linear, Notion, Jira, GitLab은 실제 계정으로 확인하지 못했습니다.
- Gemini CLI와 Cursor CLI는 실제 업무로 확인하지 못했고, OpenCode와 ACP 에이전트는 모의 환경으로만 확인했습니다.
- 여러 사람이 각자의 PC에서 함께 쓰는 협업은 아직 확인하지 못했습니다.
- 휴대폰을 오래 두면 Android가 연결을 멈춰 알림이 늦을 수 있습니다.

버전별 내용은 [릴리스 노트](https://github.com/giljong/drift-app-giljong/releases)에 있습니다. 문제나 의견은 앱의 `설정 → 도움말·피드백`이나 [Issues](https://github.com/giljong/drift-app-giljong/issues)에 남겨 주세요. 회사 자료, 키, 개인정보는 넣지 마세요.

## 문서

| 문서 | 내용 |
| --- | --- |
| [설치 가이드](docs/workspace/INSTALL.md) · [Windows](docs/workspace/INSTALL-WINDOWS.md) | 설치, 업데이트, 외부 업무 연결 |
| [베타 안내](docs/workspace/BETA.md) | 데이터 위치, 외부로 나가는 연결, 제거, 빌드와 배포 |
| [기능 지원표](docs/workspace/FEATURES.md) | PC와 Android에서 되는 것 |
| [외부 업무 연동](docs/workspace/INTEGRATIONS.md) | 서비스별 연결과 권한 |
| [Android 앱](apps/mobile/README.md) · [협업 서버](apps/server/README.md) | 연결, 설치와 운영 |
| [실행 환경](docs-src/hosts.md) | WSL2와 SSH, 파일 수신, 휴대폰 직접 연결 |

## 개발

Node.js 22.13 이상이 필요합니다. macOS에서는 Xcode 명령줄 도구도 필요합니다.

```bash
git clone https://github.com/giljong/drift-app-giljong.git
cd drift-app-giljong
npm ci
npm run dev
```

- `npm run dev`는 원본 Drift와 같은 데이터 폴더를 씁니다. Windows에서 원본도 사용한다면 [별도 데이터 폴더로 실행](docs/workspace/INSTALL-WINDOWS.md#3-실행)하세요.
- C++ 도구가 없는 Windows에서는 `npm ci` 대신 [Windows 가이드](docs/workspace/INSTALL-WINDOWS.md#2-내려받기와-설치)대로 설치합니다.
- 검사는 `./scripts/verify.sh`(타입 검사, 테스트, 빌드)로 실행합니다.
- 베타를 만들고 게시하는 방법은 [베타 안내](docs/workspace/BETA.md#빌드하는-방법-배포-담당자)에 있습니다. `npm run release`와 `v*` 태그는 원본의 배포용이므로 쓰지 않습니다.
- 가이드는 `docs-src/`에서 수정합니다. 저장소 루트에서 `npm ci --prefix docs-src`와 `npm run build --prefix docs-src`를 실행하고 `docs/guide/` 결과를 함께 커밋합니다.

## 출처와 라이선스

- **원본:** [Drift](https://github.com/doob9p/drift-app), 만든 이 [doob9p](https://github.com/doob9p). 원본 코드와 이름, 로고의 권리는 원저작자에게 있습니다.
- 원본 저장소와 이 Fork에는 별도의 `LICENSE` 파일이 없습니다. 다시 배포하거나 다른 곳에 쓰려면 원저작자에게 먼저 확인하세요.
- 앱에 포함된 오픈소스의 고지는 설치 파일에 들어 있습니다. 저장소에는 [agent-desktop](third-party/agent-desktop-LICENSE.txt)과 [PokeTokenBar](apps/desktop/electron/potomon/LICENSE-PokeTokenBar)의 고지가 있습니다.
