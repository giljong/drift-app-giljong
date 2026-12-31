# 시작하기

Drift Workspace에서 프로젝트별로 AI에 업무를 맡기고 검수 결과를 확인합니다. 보드에는 터미널, AI 세션과 문서를 카드로 펼칠 수 있습니다.

## 설치

- [Windows에서 main 소스로 실행하기](https://github.com/giljong/drift-app-giljong/blob/main/docs/workspace/INSTALL-WINDOWS.md)
- [macOS와 Android 배포 파일](https://github.com/giljong/drift-app-giljong/releases)

## 첫 업무 맡기기

1. 업무를 맡길 컴퓨터에서 Claude Code 또는 Codex에 로그인합니다.
2. 이 컴퓨터에서 작업한다면 프로젝트 폴더를 고릅니다. Windows의 Linux 배포판이나 외부 서버에서 작업하려면 먼저 [WSL2 또는 SSH 실행 환경](/hosts)을 연결합니다.
3. **새 채팅**에서 작업할 내용과 완료 기준을 적습니다. 승인이 필요한 명령과 검수 결과를 확인합니다.

## 첫 카드 만들기

1. 왼쪽 **로컬 터미널**을 누르면 보드에 터미널 카드가 생깁니다.
2. SSH 호스트가 있다면 목록에서 눌러 카드로 엽니다. `~/.ssh/config`의 호스트는 새로고침 버튼으로 가져옵니다.
3. Claude Code 카드는 [Claude Code 카드](/claude)에서 이어서 봅니다.

![보드](/img/board.png)

## 둘러보기

- [보드와 셸](/board): 카드 배치, 로컬·SSH 셸
- [Claude Code 카드](/claude): 상태 표시, 컨텍스트·비용, 파일 충돌, 다른 카드로 넘기기
- [PDF 카드](/pdf): PDF를 열어 Claude와 읽고 버전 비교
- [Git 서랍](/git): 커밋 그래프와 Claude 카드의 작업
- [Claude가 쓰는 도구](/claude-tools): 웹 카드 제어, Flows, 다른 Mac 앱, 보드의 움직임
- [자동화](/automations): 정해진 시각에 Claude 실행
- [팀 수신함](/inbox): 작업 지시서 주고받기
- [메모](/memo): 폴더 저널, 검색, 요약
- [설정과 업데이트](/settings)
