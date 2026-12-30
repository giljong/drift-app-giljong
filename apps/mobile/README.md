# Drift 휴대폰 앱 (Android)

컴퓨터에서 실행 중인 Drift를 휴대폰에서 확인하고 지시하는 앱입니다. AI는 컴퓨터에서 실행되고, 휴대폰은 컴퓨터에 직접 연결합니다. 중간 서버나 회원가입은 없습니다. Android 10 이상이 필요합니다.

## 설치

1. `Drift-Mobile-<버전>.apk`를 휴대폰으로 옮겨 엽니다. Android가 이 출처의 앱 설치를 허용할지 한 번 묻습니다.
2. 새 버전은 그대로 덮어 설치합니다. 연결한 컴퓨터와 설정은 유지됩니다. beta.9부터는 `설정 → 앱 업데이트`에서 새 버전을 찾아 내려받을 수 있습니다. 설치는 항상 Android가 묻습니다.

## 컴퓨터 연결

1. 컴퓨터의 Drift에서 `설정 → 휴대폰`을 열고 `휴대폰 연결 허용`을 켠 뒤 QR 코드를 띄웁니다.
2. 휴대폰 앱에서 `컴퓨터 추가 → QR 코드 스캔`을 누릅니다. 카메라를 쓸 수 없으면 컴퓨터에서 링크를 복사해 붙여 넣습니다.
3. 컴퓨터와 휴대폰에 같은 숫자 네 자리가 보이는지 확인하고, 컴퓨터에서 허용 범위(보기 / 보기와 답변 / 모든 작업)를 골라 허용합니다.

컴퓨터는 여러 대 등록할 수 있습니다. 연결을 끊으려면 어느 쪽에서든 해제합니다. 컴퓨터에서 해제하면 휴대폰에 저장된 업무 목록도 지워집니다.

### 집이나 회사 밖에서

컴퓨터와 휴대폰에 Tailscale 같은 VPN을 설치하고 같은 네트워크에 넣습니다. 그다음 컴퓨터를 새로 등록하거나, 이미 등록한 컴퓨터라면 `설정 → 주소 추가`에 컴퓨터의 VPN 주소를 넣습니다. 공유기의 포트를 인터넷에 열지 마세요. 컴퓨터는 사설망과 VPN 주소에서 온 연결만 받습니다.

### 화면 없는 Linux 컴퓨터

SSH로 등록한 실행 환경(`설정 → 실행 환경`)도 휴대폰이 직접 연결할 대상입니다. 그 컴퓨터는 Tailscale 주소나 직접 고른 사설 주소 하나에서만 연결을 받고, 그런 주소가 없으면 포트를 열지 않습니다. 연결용 인증서의 개인키를 어디에 둘지 아직 정하지 않아 **지금은 켜지지 않습니다.** 설정에 그 이유가 표시됩니다.

### 컴퓨터가 계속 켜져 있어야 합니다

컴퓨터가 꺼지거나 절전에 들어가면 연결이 끊깁니다. 컴퓨터의 `설정 → 휴대폰`에서 창을 닫아도 계속 실행하기와 업무 중 절전 막기를 켤 수 있습니다. 연결이 끊기면 앱은 마지막으로 받은 내용과 그 시각을 보여 주고 지시 단추를 막습니다.

## 알림

앱을 닫아도 휴대폰이 컴퓨터와의 연결을 유지해 알림을 받습니다. 그래서 상태 표시줄에 연결 상태가 항상 보입니다. `설정`에서 끌 수 있고, 알림 종류와 폴더도 고를 수 있습니다.

Firebase 같은 푸시 서비스는 쓰지 않습니다. 회사마다 외부 계정을 만들어야 하고, 업무 소식이 다른 회사의 서버를 거치기 때문입니다. 대신 휴대폰을 오래 두면 Android가 연결을 멈춰 알림이 늦을 수 있습니다. 늦으면 안 되는 경우 `설정 → 배터리 제한 없이 허용`을 켜세요.

## 팀 업무

`팀` 탭에서 조직의 팀 서버에 로그인합니다(회사 계정 SSO 또는 이메일). 팀 업무를 `내 AI에게 맡기기`로 컴퓨터의 AI에 넘기려면, 컴퓨터의 Drift도 같은 팀 계정으로 로그인되어 있어야 합니다. 서버가 `http`면 사설망 주소만 됩니다. 사내 인증서를 쓰는 `https` 서버는 휴대폰에 그 인증서를 설치해야 합니다.

## 휴대폰에 저장하는 것과 외부로 나가는 것

- 컴퓨터 연결 토큰과 팀 로그인은 Android Keystore의 키로 암호화합니다. 기기 백업에는 아무것도 넣지 않습니다.
- 앱은 등록한 컴퓨터, 로그인한 경우 팀 서버, 새 버전을 확인할 때 GitHub에만 연결합니다. 외부 업무(Asana, Slack, Jira 등)는 컴퓨터가 대신 읽고 씁니다. 그 계정과 토큰은 휴대폰에 오지 않습니다. `원본 열기`는 휴대폰의 브라우저를 엽니다.
- 음성 입력은 휴대폰에 설치된 음성 인식 앱을 부릅니다. 그 앱이 음성을 외부로 보낼 수 있습니다. 쓰지 않으면 보내지 않습니다.

## 빌드 (배포 담당자)

JDK 17과 Android SDK(플랫폼 36, 빌드 도구 35.0.0)가 필요합니다. `JAVA_HOME`과 `ANDROID_HOME`을 설정하고 이 폴더에서 실행합니다.

```bash
./gradlew testDebugUnitTest   # 테스트
./gradlew assembleRelease     # app/build/outputs/apk/release/app-release.apk
```

- **서명 키:** 이 폴더의 `keystore/keystore.properties`에 `file`, `password`, `alias`를 적습니다. Git에는 올라가지 않습니다. 파일이 없으면 서명되지 않은 APK가 나옵니다. **키와 비밀번호를 안전한 곳에 따로 보관하세요.** 잃어버리면 기존 앱 위에 업데이트를 설치할 수 없고, 앱을 지운 뒤 다시 연결해야 합니다.
- 배포한 앱이 없을 때만 새 키 만들기: `keytool -genkeypair -keystore keystore/drift-mobile.jks -alias drift -keyalg RSA -keysize 3072 -validity 10950`
- 배포할 때마다 `app/build.gradle.kts`의 `versionCode`를 1 올리고 `versionName`을 바꿉니다.
- Windows에서 `classes.dex`를 다른 프로세스가 사용 중이라는 오류가 나면 `./gradlew --stop` 뒤 다시 빌드합니다.
- 라이브러리를 바꾸면 `app/src/main/res/raw/notices.txt`의 고지도 고칩니다.

### 서명 키 옮기기

서명에 필요한 것은 `keystore/drift-mobile.jks`와 `keystore/keystore.properties` 두 파일뿐입니다. 서명용 환경변수나 절대 경로는 없어서 Windows, macOS, Linux에서 그대로 씁니다. 암호화 백업(`drift-mobile-signing-*.7z`)에는 두 파일과 `SHA256SUMS`가 들어 있습니다. macOS에서는 이렇게 복원합니다. 비밀번호는 명령에 적지 않고 물을 때 입력합니다.

```bash
brew install sevenzip
umask 077
7zz x <백업 파일> -o"$HOME/drift-signing-restore"
(cd "$HOME/drift-signing-restore" && shasum -a 256 -c SHA256SUMS)     # 두 파일 모두 OK
mkdir -p keystore && cp -n "$HOME/drift-signing-restore/keystore/"* keystore/    # 이 폴더(apps/mobile)에서
git check-ignore keystore/drift-mobile.jks                            # 경로가 나와야 한다
./gradlew assembleRelease
"$ANDROID_HOME/build-tools/35.0.0/apksigner" verify --print-certs app/build/outputs/apk/release/app-release.apk
rm -rf "$HOME/drift-signing-restore"
```

인증서의 SHA-256이 `6c417a7a25c41cce95340164fc87152dc2d29c1a8fc4e120d97f454c291ff836`이면 배포한 앱과 같은 서명입니다. 이 값은 APK에 들어 있는 공개 정보입니다.

주고받는 형식의 기준은 컴퓨터 쪽 `apps/desktop/src/shared/mobile.ts`와 `apps/desktop/electron/mobile/`입니다. 업무 판단과 상태 문구는 컴퓨터가 만들고 앱은 그리기만 합니다.
