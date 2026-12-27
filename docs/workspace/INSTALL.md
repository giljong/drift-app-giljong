# Drift Workspace beta.10 설치 안내

받는 곳: [GitHub Release](https://github.com/giljong/drift-app-giljong/releases/tag/workspace-0.40.2-beta.10). 원본 Drift와 별개의 앱이며 데이터도 따로 둡니다.

| 기기 | 파일 |
| --- | --- |
| Mac (Apple Silicon, macOS 13 이상) | `Drift-Workspace-0.40.2-beta.10-mac-arm64.dmg` |
| Android 10 이상 | `Drift-Mobile-1.0.0-beta.10.apk` |

`.zip`, `.blockmap`, `latest-mac.yml`, `SHA256SUMS.sig`는 앱의 자동 업데이트가 쓰는 파일입니다. Windows와 Intel Mac용 파일은 없습니다. **Windows는 [소스로 실행](https://github.com/giljong/drift-app-giljong/blob/main/docs/workspace/INSTALL-WINDOWS.md)합니다.** Intel Mac은 확인하지 않아 지원하지 않습니다.

## Mac

1. 이전 베타가 켜져 있으면 진행 중인 업무를 마치고 종료합니다.
2. `.dmg`를 열고 `Drift Workspace`를 `Applications` 폴더로 끌어 놓습니다. 이전 베타가 있으면 `대치`를 누릅니다. 업무, 보드, 설정은 남습니다.
3. 처음 열 때 macOS가 막습니다. Apple 공증을 받지 않은 앱이기 때문입니다. `시스템 설정 → 개인정보 보호 및 보안` 아래쪽의 `그래도 열기`를 누릅니다.
4. 키체인 접근을 물으면 Mac 암호를 넣고 `항상 허용`을 누릅니다. 저장해 둔 휴대폰 연결과 로그인을 여는 데 필요합니다.
5. AI 도구(Claude Code, Codex, Gemini, Cursor 중 하나 이상)가 필요합니다. 처음 실행하면 나오는 시작 안내가 설치와 로그인 상태를 확인해 줍니다.

## Android

1. 휴대폰에서 `.apk`를 내려받아 엽니다. 이 출처의 앱 설치를 허용할지 한 번 묻습니다.
2. 이전 베타 위에 그대로 설치합니다. **이전 앱을 지우지 마세요.** 연결한 PC와 설정이 남습니다.
3. 삼성 휴대폰에서 막히면 `설정 → 보안 및 개인정보 보호 → 보안 위험 자동 차단`을 설치하는 동안만 끄고, 끝나면 다시 켭니다.
4. 처음이면 PC의 `설정 → 휴대폰`에서 연결을 허용하고, 휴대폰의 `PC 추가`로 QR 코드를 스캔합니다.

## 다음 버전부터

- Mac: 새 버전 알림에서 `업데이트`를 누르고, 받은 뒤 `재시작`을 누릅니다. 직접 확인하려면 `설정 → 업데이트`를 엽니다.
- Android: `설정 → 앱 업데이트 → 업데이트 확인`. 설치는 Android의 화면에서 허용합니다.
- Windows(소스 실행): 앱 안의 업데이트가 없습니다. [Git 태그로 업데이트](https://github.com/giljong/drift-app-giljong/blob/main/docs/workspace/INSTALL-WINDOWS.md#6-새-버전으로-업데이트)합니다.

beta.8까지는 이 기능이 없어 직접 설치해야 합니다. beta.9에서는 앱 안에서 beta.10을 받을 수 있습니다.

## 받은 파일 확인 (선택)

`SHA256SUMS`를 같은 폴더에 받고 터미널에서 실행합니다. 받은 파일에 `OK`가 나오면 됩니다.

```bash
cd ~/Downloads && shasum -a 256 -c SHA256SUMS --ignore-missing
```

## 외부 업무 연결

`설정 → 외부 업무 → 서비스 추가`에서 연결합니다. Client secret과 토큰은 이 화면에만 넣고 채팅에는 붙여 넣지 마세요.

- **Linear, Notion:** `브라우저에서 로그인`만 누르면 됩니다.
- **Asana:** `앱 만들기 페이지`에서 MCP app을 만들고, 복사한 리디렉션 주소를 넣고, `Manage distribution`에서 내 워크스페이스를 허용합니다. Client ID와 secret을 Drift에 넣고 로그인합니다. 이전 베타에서 Asana를 쓰던 분도 다시 로그인해야 합니다. 프로젝트 연결과 업무는 남아 있습니다.
- **Slack:** 권한을 고르고 `앱 설정 복사`를 누른 뒤, 앱 페이지의 `From a manifest`에 붙여 넣습니다. Client ID를 Drift에 넣고 로그인합니다. 회사 워크스페이스는 관리자 승인이 필요할 수 있습니다.
- **Jira, GitHub, GitLab:** 이전과 같습니다.

팀 서버를 쓰면 서버를 먼저 새 버전으로 올려야 Asana 외의 새 서비스를 팀에서 쓸 수 있습니다.

## 피드백

`설정 → 도움말·피드백`에 남기거나 [Issues](https://github.com/giljong/drift-app-giljong/issues)에 적어 주세요. 회사 자료, 키, 개인정보는 넣지 마세요.
