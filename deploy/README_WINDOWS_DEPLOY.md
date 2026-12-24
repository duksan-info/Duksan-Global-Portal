# Duksan Global Portal Windows 운영서버 배포 매뉴얼 (`192.168.200.65`)

글로벌 포털은 **덕산 포탈과 같은 65번 서버**에서 운영합니다. DuksanBI 종료부터 시작하는 최초 전환은 [CUTOVER_65_SINGLE_SERVER.md](./CUTOVER_65_SINGLE_SERVER.md)를 순서대로 따르세요. 이 문서는 전환 이후의 설치·업데이트 방법입니다.

- **접속 주소:** `http://192.168.200.65:4173`
- **설치 폴더:** `C:\Duksan-Global-Portal`
- **PM2 이름:** `duksan-global-portal`
- **Git 저장소:** `https://github.com/duksan-info/Duksan-Global-Portal.git`

## 1. 운영 원칙

1. **포트:** `.env`의 `PORT`에서만 정합니다(기본 `4173`, 80번이 비어 있으면 `80` 가능). `3000`, `3001`, `3100`, `3101`, `3200`, `3201`은 덕산 포탈 전용이므로 사용할 수 없습니다.
2. **DB:** 로그인과 권한 조회를 위해 운영 DB(`DUKSAN`)에 접속합니다. 서버에서 DB로 나가는 통신을 막으면 로그인이 되지 않습니다. `DuksanPortal_USER` 실행과 `DuksanPortal_GlobalServiceAccess` 조회만 가능한 전용 계정을 권장합니다.
3. **비밀키:** `AUTH_SECRET`은 덕산 포탈과 반드시 다른 값을 사용합니다. 같으면 일반 사용자의 세션이 덕산 포탈 관리자 세션으로 통과될 수 있습니다.
4. **덕산 포탈 자동 로그인:** 설치 스크립트가 `SSO_EXCHANGE_SECRET`을 두 포탈의 `.env`에 함께 기록합니다. 덕산 포탈 `.env`가 바뀌었다는 안내가 나오면 `C:\DUKSAN-Portal\deploy\02_deploy_prod_update.ps1`도 실행합니다. 수동 설정은 `npm run sso:link`입니다.
5. **Node.js:** 22.13 이상(권장 24 LTS)이 필요합니다.
6. **실행 계정:** 덕산 포탈을 설치한 것과 같은 Windows 계정, 관리자 권한 PowerShell을 사용합니다.

## 2. 설치

덕산 포탈(`C:\DUKSAN-Portal`)을 먼저 설치합니다. PM2와 재부팅 자동 시작 작업이 그때 등록되며, 이 작업 하나가 두 포탈을 모두 복구합니다.

```powershell
cd C:\
git clone https://github.com/duksan-info/Duksan-Global-Portal.git
cd C:\Duksan-Global-Portal
powershell -ExecutionPolicy Bypass -File .\deploy\01_setup_windows_prod.ps1
```

첫 실행에서는 `.env`를 만들고 멈춥니다. `DATABASE_URL`을 입력해 저장한 뒤 같은 명령을 다시 실행하면 사전 점검, 기동, 응답 확인, 방화벽 등록까지 진행합니다.

## 3. 업데이트 및 `.env` 변경 반영

```powershell
cd C:\Duksan-Global-Portal
git pull origin main        # .env만 바꿨다면 생략
powershell -ExecutionPolicy Bypass -File .\deploy\01_setup_windows_prod.ps1
```

글로벌 포털만 잠시 재시작되고 덕산 포탈에는 영향이 없습니다. `PORT`를 바꾼 경우 `pm2.cmd restart duksan-global-portal`로는 반영되지 않으므로 위 스크립트를 사용하세요.

## 4. 연결 주소 (`.env`)

| 항목 | 운영 값 | 설명 |
| :--- | :--- | :--- |
| `PORTAL_URL` | `http://192.168.200.65:3000` | 사용자 PC가 직접 접속하는 주소이므로 `127.0.0.1`은 사용할 수 없습니다. |
| `BI_URL` | 비워 둠 | BI 종료 상태입니다. 비어 있으면 카드가 숨겨지고, 주소를 넣으면 다시 나타납니다. |
| `WMS_URL` | `http://220.88.54.66:28080/` | |

`public/config.js`에는 더 이상 주소를 적지 않습니다. 로그인하지 않아도 볼 수 있는 파일이기 때문입니다.

## 5. 관리 명령

| 목적 | 명령 |
| :--- | :--- |
| 상태 확인 | `pm2.cmd status` |
| 로그 확인 | `pm2.cmd logs duksan-global-portal` |
| 설정 점검만 실행 | `node .\scripts\preflight.mjs` |
| OTP 초기화 (휴대폰 분실 등) | `node .\scripts\manage-global-user.mjs reset-mfa --id <사용자 ID>` |
| 글로벌 포털만 중지 | `pm2.cmd stop duksan-global-portal` |

`pm2.cmd delete all`, `stop all`, `restart all`, `kill`은 덕산 포탈까지 중단시키므로 사용하지 않습니다.
