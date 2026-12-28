# Drift 협업 서버

조직이나 팀이 직접 설치해 쓰는 서버입니다. 계정, Workspace, 공유 프로젝트와 업무, 메시지, 공유한 결과물, 알림을 맡습니다.

- 개인 모드에는 이 서버가 필요 없습니다. 서버가 멈춰도 개인 업무와 AI 작업은 계속됩니다.
- 서버마다 독립적입니다. 다른 서버나 외부 서비스에 의존하지 않습니다.
- 개인 AI의 프롬프트, 대화, 로그, 폴더 경로, 계정, API 키를 받는 항목이 규약([src/protocol.ts](src/protocol.ts))에 없습니다. 사용자가 공유한 것만 올라옵니다.

구성: NestJS, PostgreSQL 17, Drizzle ORM, Socket.IO.

## 1. 설치와 첫 실행

필요한 것: Docker와 Docker Compose v2, 메모리 1GB 이상.

```bash
git clone <저장소 주소> drift && cd drift/apps/server/deploy
cp .env.example .env        # DB_PASSWORD, PUBLIC_URL을 채운다
docker compose up -d --wait
curl http://127.0.0.1:3900/health   # {"ok":true}
```

테이블은 서버가 시작할 때 자동으로 만듭니다.

## 2. 첫 사용자

관리자 화면이나 역할은 없습니다. 같은 Workspace 구성원은 권한이 같습니다. 첫 초대 코드는 서버에서 만듭니다.

```bash
docker compose exec server node dist/cli.js invite "제품팀"
```

없던 Workspace면 새로 만들고, 한 번만 쓸 수 있는 초대 코드를 보여 줍니다. Drift의 **협업 → 팀 업무**에서 서버 주소와 이 코드를 넣고 가입합니다. 그다음부터는 구성원 누구나 Drift에서 초대 코드를 만들 수 있습니다.

| 명령 (`docker compose exec server node dist/cli.js …`) | 하는 일 |
| --- | --- |
| `invite <Workspace>` | 초대 코드 만들기 |
| `users` / `workspaces` | 목록 |
| `reset-password <메일>` | 새 비밀번호를 정할 1회용 코드(24시간) |
| `disable <메일>` | 계정 닫기. 로그인과 실시간 연결이 바로 끊긴다. 남긴 기록은 유지 |
| `enable <메일>` | 다시 열기 |
| `sign-out <메일>` | 모든 기기에서 로그아웃 |

한 Workspace에서만 빼려면 Drift의 구성원 목록에서 제외합니다.

## 3. 설정 (환경변수)

[deploy/.env.example](deploy/.env.example)에 전부 있습니다. 바꾼 뒤 `docker compose up -d`를 실행하면 적용됩니다.

| 이름 | 기본값 | 내용 |
| --- | --- | --- |
| `DB_PASSWORD` | 필수 | 영문과 숫자만 |
| `PUBLIC_URL` | 필수 | 사용자가 입력할 주소. SSO 복귀 주소에도 쓴다 |
| `BIND`, `HTTP_PORT` | `127.0.0.1`, `3900` | 여는 주소와 포트 |
| `SESSION_DAYS` | 30 | 이 기간 동안 쓰지 않으면 로그인이 끝난다 |
| `INVITE_DAYS` | 7 | 초대 코드 유효 기간 |
| `MAX_FILE_MB` | 50 | 공유 파일 하나의 최대 크기 |
| `TRUST_PROXY` | `false` | 앞에 프록시가 있을 때만 `true` |
| `PASSWORD_LOGIN` | `true` | `false`면 SSO로만 로그인 |

## 4. SSO (선택)

OpenID Connect를 지원하는 서비스면 됩니다. 제공자에 `<PUBLIC_URL>/api/auth/oidc/callback`을 복귀 주소로 등록하고 `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`을 넣습니다.

| 제공자 | `OIDC_ISSUER` | 참고 |
| --- | --- | --- |
| Google Workspace | `https://accounts.google.com` | |
| Entra ID | `https://login.microsoftonline.com/<테넌트 ID>/v2.0` | 메일 확인 여부를 보내지 않으므로 `OIDC_TRUST_EMAIL=true`. 자기 테넌트 주소를 써야 하고 `common`은 쓰지 않는다 |
| Keycloak | `https://<호스트>/realms/<realm>` | 실제 연동을 확인한 제공자(26.4) |

- 처음 들어오는 사람은 초대 코드가 필요합니다. `OIDC_ALLOWED_DOMAINS`와 `OIDC_AUTO_WORKSPACE`를 함께 정하면 그 도메인의 확인된 메일은 초대 없이 들어옵니다. Workspace는 `cli.js invite`로 먼저 만들어 둡니다.
- 같은 메일의 자체 계정이 있으면 그 계정에 연결됩니다.
- 회사 계정을 막아도 이미 열린 세션은 남습니다. 퇴사 처리는 `disable`까지 실행하세요.

## 5. 네트워크

Drift는 인터넷 주소에는 `https`만 허용합니다. `http`는 이 PC와 사설 주소(10.x, 172.16–31.x, 192.168.x, Tailscale 100.64–127.x)에만 됩니다.

- **내부망에서만:** `BIND=0.0.0.0`, `PUBLIC_URL=http://192.168.0.10:3900`. 같은 망에서 내용이 암호화되지 않으므로 믿을 수 있는 망에서만 쓰거나 아래의 HTTPS를 쓰세요.
- **내부망 + HTTPS:** `DOMAIN=drift.corp.local`, `TLS=tls internal`, `TRUST_PROXY=true`로 두고 `docker compose --profile https up -d`. Caddy가 만든 루트 인증서(`docker compose cp https:/data/caddy/pki/authorities/local/root.crt .`)를 각 PC에 설치해야 합니다.
- **외부 공개:** 도메인을 서버로 연결하고 80·443 포트를 연 뒤 `DOMAIN`, `PUBLIC_URL=https://<도메인>`, `TRUST_PROXY=true`로 `docker compose --profile https up -d`. 공인 인증서를 자동으로 받습니다.
- **VPN/Tailscale:** 서버를 Tailscale에 넣고 그 주소를 씁니다. 포트를 외부에 열지 않아도 됩니다.
- 이미 있는 nginx 등을 쓸 때는 WebSocket 업그레이드 헤더를 넘기고 `TRUST_PROXY=true`로 둡니다.

## 6. 업데이트와 마이그레이션

```bash
./backup.sh
git pull
docker compose up -d --build --wait
```

새 버전이 시작하면서 데이터 구조를 맞춥니다. 실패하면 서버가 시작하지 않고 `docker compose logs server`에 이유가 남습니다. 되돌릴 때는 이전 버전을 체크아웃한 뒤 백업을 복구하세요. 구조 변경은 거꾸로 되돌리지 않습니다.

## 7. 백업과 복구

```bash
./backup.sh [폴더]                    # DB와 공유 파일. 만든 폴더 이름을 출력한다
./restore.sh backups/20261224-160300  # 지금 내용을 백업으로 바꾼다
```

`.env`는 백업에 들어가지 않으니 따로 보관하세요. 복구 뒤 접속한 Drift는 서버의 순번이 줄어든 것을 보고 처음부터 다시 읽습니다. 백업 이후에 공유된 내용은 사라집니다. 매일 백업하려면 cron에 `backup.sh`를 등록하세요.

## 8. 장애가 났을 때

| 상황 | 동작 | 할 일 |
| --- | --- | --- |
| 서버 프로세스 종료 | 자동으로 다시 시작 | `docker compose logs server` 확인 |
| DB 중단 | API는 503(`unavailable`), `/health`도 503. DB가 돌아오면 재시작 없이 이어진다 | `docker compose up -d db` |
| 호스트 재부팅 | 컨테이너가 자동으로 다시 시작 | Docker 자동 시작 설정 확인 |
| SSO 제공자 중단 | 새 SSO 로그인만 실패. 이미 로그인한 사람과 비밀번호 로그인은 계속 | 제공자 복구 |
| 디스크 부족 | 업로드와 저장 실패 | 공간 확보 후 `docker compose restart` |

어느 경우에도 Drift의 개인 업무는 멈추지 않습니다. 사용자가 끊긴 동안 만든 변경은 다시 연결될 때 보내며, 같은 요청이 두 번 와도 한 번만 처리합니다.

## 9. 외부로 나가는 연결

| 대상 | 언제 | 끄는 법 |
| --- | --- | --- |
| OIDC 제공자 | SSO를 설정했을 때 | `OIDC_ISSUER`를 비운다 |
| Let's Encrypt | `https` 프로필에서 공인 인증서를 쓸 때 | `TLS=tls internal` 또는 프로필을 쓰지 않는다 |

그 밖에 서버가 스스로 여는 외부 연결은 없습니다. 설치·업데이트할 때는 Docker 이미지와 npm 패키지를 내려받습니다.

## 10. 보안 요약

- 비밀번호는 scrypt로, 로그인 토큰과 초대 코드는 SHA-256 해시로만 저장합니다. 요청 본문과 토큰은 로그에 남기지 않습니다.
- 모든 API와 소켓이 세션을 확인하고, Workspace의 읽기와 쓰기는 매번 구성원인지 확인합니다. 구성원이 아니면 "없음"으로 답합니다.
- 모든 변경에 실행한 사람을 남기고, AI가 한 일은 AI 이름과 맡긴 사람을 함께 남깁니다. 기록은 고치지 않습니다.
- 컨테이너는 일반 사용자로, 읽기 전용 파일 시스템에서 실행합니다.
- 서버는 한 대로 운영하는 구성입니다. 여러 대로 늘리면 접속자 표시와 로그인 시도 제한이 서버마다 따로 계산됩니다.

## 개발과 테스트

```bash
npm run test -w @drift/server                           # 임시 PostgreSQL을 띄워 검사하고 지운다
npm run db:generate -w @drift/server -- --name <이름>   # src/schema.ts를 바꾼 뒤
```

테스트가 쓸 PostgreSQL은 다음 순서로 찾습니다. 운영 DB의 설정(`DATABASE_URL`, `deploy/.env`)은 읽지 않습니다.

1. `TEST_DATABASE_URL`에 적은 서버. 테스트 묶음마다 이름이 임의인 DB를 만들고 지웁니다. DB를 만들 권한이 필요하니 시험용 서버만 적으세요.
2. `deploy/compose.yml`이 쓰는 이미지. 이미 받아 둔 경우에만 쓰며 내려받지 않습니다. 준비: `docker pull postgres:17-alpine`
3. `PATH`에 있는 `initdb`와 `postgres`. 임시 폴더에 새로 만들고 끝나면 지웁니다. 배포 버전(17)과 다를 수 있어 쓴 버전을 출력합니다.

셋 다 없으면 DB가 필요 없는 테스트만 실행하고 `NOT VERIFIED`라고 알립니다. 통과한 것이 아닙니다. 건너뛰지 않고 실패하게 하려면 `-- --require-db`를 붙입니다. GitHub에서는 서버나 팀 기능을 바꾸면 `Server tests`가 PostgreSQL 17로 실행합니다.
