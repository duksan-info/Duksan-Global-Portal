# Duksan Global Portal Windows 운영서버 배포 매뉴얼 (`192.168.200.65` 공존 기준)

본 문서는 **덕산 글로벌 포털(`Duksan-Global-Portal`)**을 Windows 운영서버(`192.168.200.65`, `DUKSAN Portal` 라이브 서버 공존)에 구축하고 일상 업데이트하는 표준 절차를 안내합니다.

### 운영(LIVE) 서버 포트 및 공존 구성
- **운영 서버 IP:** `192.168.200.65`
- **`DuksanGlobal` 포트:** **`4173`** (`http://192.168.200.65:4173`, 도메인 연결 시 `https://global.duksan.kr`)
- **`DUKSAN Portal` 포트 (기존 운영 유지):** `3000`(사용자), `3001`(관리자), `3100~3201`(Blue-Green 슬롯) — **상호 포트·쿠키·PM2 앱 충돌 0%**
- **Git 저장소:** `https://github.com/duksan-info/Duksan-Global-Portal.git`

---

## 1. 사전 준비물 (`192.168.200.65` 서버)

1. **Node.js v22.5.0 이상 LTS** *(내장 `node:sqlite` 모듈 사용을 위해 Node 22.5+ 또는 24 LTS 필수)*
2. **Git for Windows** & **PM2** (`01_setup_windows_prod.ps1`에서 자동 확인)

---

## 2. 최초 1회 운영서버 구축 절차

운영서버(`192.168.200.65`)에서 **관리자 권한 PowerShell**을 열고 아래 순서로 실행합니다.

### 1단계: 저장소 복제
```powershell
cd C:\
git clone https://github.com/duksan-info/Duksan-Global-Portal.git
cd C:\Duksan-Global-Portal
```

### 2단계: SSO 서명 키(`sso-rs256.key.json`) 복사 (★ 필수)
이미 배포된 라이브 `DUKSAN Portal`(`:3000`)과 RS256 공개키가 일치해야 무로그인 SSO가 즉시 동작합니다.  
개발 PC의 아래 파일을 운영서버 `C:\Duksan-Global-Portal\data\` 폴더에 복사해 넣으세요.
- 복사 필수: `data\sso-rs256.key.json`
- *(선택)* 개발 PC에서 미리 연동해 둔 계정 정보까지 그대로 옮기려면 `data\global-auth.sqlite`도 함께 복사

### 3단계: 초기 구축 스크립트 실행 (`.env` 생성 → 설정 후 재실행)
```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\01_setup_windows_prod.ps1
```
- 첫 실행 시 `.env.production.example`을 기반으로 `.env` 파일이 자동 생성되고 메모장이 열립니다.
- `.env`에서 **운영 DB(`DUKSAN`) 비밀번호**, **운영용 `AUTH_SECRET`(32자 이상 난수)**, (도메인 연결 시) **Google OAuth 키**를 입력하고 저장한 뒤 위 명령어를 한 번 더 실행하면:
  1. `npm ci --omit=dev` 및 구문 검사
  2. PM2 `duksan-global-portal` (`:4173`) 단독 기동 및 헬스체크 *(기존 `duksan-portal-*` 프로세스 무간섭)*
  3. `pm2 save` 및 Windows 방화벽 인바운드 규칙(`TCP 4173`) 자동 등록이 완료됩니다.

---

## 3. 일상 업데이트 배포 (코드 수정 후 반영 시)

개발 PC에서 Git Push 후, 운영서버(`192.168.200.65`) PowerShell에서 아래 명령어 한 줄만 실행합니다.

```powershell
cd C:\Duksan-Global-Portal
powershell -ExecutionPolicy Bypass -File .\deploy\02_deploy_prod_update.ps1
```
*(또는 `npm run prod:deploy`)*

- `.env`와 `data/`(계정 DB·SSO 키)는 그대로 보존되며, 코드 수신 → 구문 검증 → `duksan-global-portal` 재시작 → `http://127.0.0.1:4173/api/auth/me` 헬스체크까지 자동으로 완료됩니다.

---

## 4. 외부 도메인(`https://global.duksan.kr`) 및 Google 로그인 연결 시 참고

- Google Cloud Console의 OAuth 리디렉션 URI는 사설 IP(`192.168.200.65`)를 허용하지 않으므로, 전사 Google 로그인을 사용하려면 공식 도메인(예: `https://global.duksan.kr`)을 `65`번 서버의 `4173` 포트로 리버스 프록시(HTTPS 종료, `X-Forwarded-Proto: https`, `X-Forwarded-Host` 전달) 연결하세요.
- 연결 후 운영서버 `.env`의 `GOOGLE_REDIRECT_URI="https://global.duksan.kr/api/auth/google/callback"` 값을 Google Cloud Console의 **승인된 리디렉션 URI**에 추가하고 `npm run prod:deploy` (또는 `pm2 restart duksan-global-portal --update-env`)만 실행하면 즉시 적용됩니다.
