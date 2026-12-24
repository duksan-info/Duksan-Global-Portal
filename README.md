# Duksan Global Portal (덕산 글로벌 포털)
덕산약품 사내 통합 진입 게이트웨이 · ERP 기반 서비스 접근 제어 포털

> **[필독] 작업 진행 내역 및 향후 할 일:** 본 프로젝트의 현재까지 완료된 작업과 앞으로 수행할 과제(65번 서버 통합 전환 등)는 **[WORK_PROGRESS.md](./WORK_PROGRESS.md)** 를 반드시 먼저 읽어 주세요.

Node.js(경량 HTTP 서버), Vanilla JS/HTML/CSS, `mssql`(영림원 K-System ERP 인증 연동) 기반으로 구축된 **덕산약품 공통 진입 포털**입니다.  
사내 사용자가 **영림원 ERP 계정**으로 로그인하면, `DUKSAN Portal`에서 부여된 사용자별 권한(`dbo.DuksanPortal_GlobalServiceAccess`)에 따라 **덕산 포탈(`DUKSAN Portal`)**, **창고 관리(`Duksan WMS`)**로의 접속을 제어합니다. `DUKSAN BI`는 덕산 포탈로 대체되어 운영을 종료했으며(보관), `.env`의 `BI_URL`을 채우면 다시 표시됩니다.

- **Git 원격 저장소:** https://github.com/duksan-info/Duksan-Global-Portal
- **운영(LIVE) 서버:** `192.168.200.65` — 덕산 포탈과 같은 서버 (`http://192.168.200.65:4173`)
- **서버 전환 절차:** [deploy/CUTOVER_65_SINGLE_SERVER.md](./deploy/CUTOVER_65_SINGLE_SERVER.md)
- **권한 관리 연동:** [DUKSAN-Portal](https://github.com/duksan-info/DUKSAN-Portal) (`시스템 > 글로벌 포털 접근 권한 관리` / 관리자 콘솔 `/admin/global-access`)

---

## 주요 기능 및 아키텍처

- **Runtime & Backend:** Node.js 22.13 이상, 권장 24 LTS (외부 프레임워크 없이 `node:http` + `mssql` + `dotenv` 경량 서버 `scripts/serve.mjs`)
- **UI & Security:** 외부 CDN/폰트 없는 자체 정적 UI (`Slate/Teal` 다크 테마), 엄격한 보안 응답 헤더(`CSP`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`)
- **ERP 동일 인증 (`EXEC [dbo].[DuksanPortal_USER]`):**
  - `DUKSAN Portal`과 동일한 영림원 ERP 아이디·비밀번호로 로그인
  - 5회 연속 실패 시 5분 잠금(브루트포스 방어), HMAC-SHA256 서명 `HttpOnly` 세션 쿠키(`duksan_global_session`, 8시간 유효)
- **실시간 DB 기반 서비스 접근 제어 (`dbo.DuksanPortal_GlobalServiceAccess`):**
  - 매 세션 조회(`/api/auth/me`) 및 `권한 갱신` 클릭 시 DB에서 최신 권한을 실시간 조회
  - **서버 측 URL 차단:** 접근 권한이 없는 서비스는 API 응답에서 접속 URL을 `null`로 내려주어 프론트엔드 우회 노출을 차단
- **운영 프로세스 매니저:** Windows Server + PM2 (`ecosystem.config.cjs`) 지원

---

## 전체 시스템 연동 및 개발(`DUKSANTEST1`) ↔ 운영(`DUKSAN`) 구조

```mermaid
flowchart LR
    User["사내 사용자 / VPN 사용자"] --> Global["Duksan Global Portal\n로컬 :4173 / 운영 192.168.200.65:4173"]

    subgraph AUTH ["ERP 인증 & 실시간 권한 조회"]
        SP[("EXEC dbo.DuksanPortal_USER\n(ERP 계정 검증)")]
        Perm[("dbo.DuksanPortal_GlobalServiceAccess\n(유저별 서비스 허용 여부)")]
    end

    Global --> SP
    Global --> Perm

    Global -. "portal 허용 시 이동" .-> Portal["DUKSAN Portal (통합 업무)\n로컬 127.0.0.1:3000\n운영 192.168.200.65:3000"]
    Global -. "BI_URL 설정 시에만 표시" .-> BI["DUKSAN BI\n운영 종료 (보관)"]
    Global -. "wms 허용 시 이동" .-> WMS["Duksan WMS (창고 관리)\n220.88.54.66:28080"]
    Portal -->|"관리자 권한 편집"| Perm
```

### 연결 서비스 현황

| 서비스 키 | 표시 명칭 | 현재 로컬 테스트 URL | 운영(LIVE) 목표 URL |
| :--- | :--- | :--- | :--- |
| **`portal`** | 덕산 포탈 (`DUKSAN Portal`) | `http://127.0.0.1:3000` | `http://192.168.200.65:3000` |
| **`bi`** | `DUKSAN BI` (운영 종료, 보관) | 비워 둠 | 비워 둠 (카드 숨김) |
| **`wms`** | `Duksan WMS` | `http://220.88.54.66:28080/` | `http://220.88.54.66:28080/` |

> **참고:** 덕산 포탈은 자동 로그인되며, 메뉴별 권한은 덕산 포탈이 따로 확인합니다. WMS는 해당 시스템에서 로그인합니다.

---

## 환경 변수 설정 (`.env`)

실제 DB 비밀번호와 `AUTH_SECRET`이 담긴 `.env` 파일은 절대 Git에 커밋하지 않습니다(`.gitignore` 등록됨). 템플릿은 [.env.example](./.env.example)을 참고하세요.

### 1. 로컬 개발 / 테스트용 `.env` (현재 적용 기준)
```env
HOST=0.0.0.0
PORT=4173

# 개발 DB(DUKSANTEST1) 연결 — 화면 상단에 '개발 DB' 배지 자동 표시
DATABASE_URL="sqlserver://<DB_HOST>:<DB_PORT>;database=DUKSANTEST1;user=<DB_USER>;password=<DB_PASSWORD>;encrypt=true;trustServerCertificate=true"
AUTH_SECRET="duksan-global-portal-dev-secret-change-in-prod"

# 로컬 테스트용 (DUKSAN-Portal 로컬 서버에 직접 연결)
PORTAL_URL="http://127.0.0.1:3000"
BI_URL=""
WMS_URL="http://220.88.54.66:28080/"
```

### 2. Windows 운영서버(`192.168.200.65`)용 `.env`
```env
HOST=0.0.0.0
# 3000/3001/3100/3101/3200/3201 은 같은 서버의 덕산 포탈 전용
PORT=4173

# 운영 LIVE DB(DUKSAN) 연결 (최소권한 계정 권장)
DATABASE_URL="sqlserver://<DB_HOST>:<DB_PORT>;database=DUKSAN;user=<DB_USER>;password=<DB_PASSWORD>;encrypt=true;trustServerCertificate=true"
# 덕산 포탈의 AUTH_SECRET 과 반드시 다른 값
AUTH_SECRET="CHANGE_THIS_TO_A_STRONG_RANDOM_PRODUCTION_SECRET_64_CHARS"

# 운영 서버 주소
PORTAL_URL="http://192.168.200.65:3000"
BI_URL=""
WMS_URL="http://220.88.54.66:28080/"

# npm run sso:link 가 자동으로 입력
SSO_EXCHANGE_SECRET=""
```

---

## 덕산 포탈 자동 로그인 (SSO)

글로벌 포털에 로그인한 직원이 `덕산 포탈 접속`을 누르면 다시 로그인하지 않고 덕산 포탈이 열립니다.

```mermaid
sequenceDiagram
    participant U as 사용자 브라우저
    participant G as 글로벌 포털 :4173
    participant P as 덕산 포탈 :3000
    U->>G: 덕산 포탈 접속 클릭
    G-->>U: 일회용 코드 (60초, 난수) + 브라우저 확인용 쿠키
    U->>P: /api/sso/callback?code=...
    P->>G: 서버끼리 코드 확인 (127.0.0.1, 공유 비밀키)
    G-->>P: 사용자 ID, 계정 종류, DB 이름
    P->>P: ERP 계정, 같은 DB, 포탈 권한 확인
    P-->>U: 일반 사용자 세션 발급 후 대시보드로 이동
```

- **설정:** `npm run sso:link` (두 프로젝트의 `.env`에 `SSO_EXCHANGE_SECRET`을 함께 기록). 이후 두 서비스를 재시작합니다. 설정하지 않으면 일반 링크로 동작합니다.
- **코드:** 한 번만 쓸 수 있고, 발급받은 브라우저에서만 유효하며, 주소에 ID·이름·사번이 들어가지 않습니다.
- **대상:** ERP 계정의 덕산 포탈 **사용자 화면(:3000)만** 해당합니다. 관리자 콘솔(:3001)은 `admin`도 따로 로그인합니다.
- **주소:** 운영에서는 글로벌 포털과 덕산 포탈을 같은 IP로 접속해야 합니다. 주소창의 IP가 `PORTAL_URL`과 다르면 자동 로그인 없이 일반 링크로 연결됩니다.
- **WMS:** SSO 지원이 확인되지 않아 사용자 정보를 붙이지 않은 일반 링크로 연결합니다.
- **로그아웃:** 두 포탈의 로그아웃은 별개입니다. 공용 PC에서는 양쪽 모두 로그아웃해야 합니다.

> **해외 직원·바이어 계정, RS256 티켓, 네이버 클라우드 관문(v2.0.0)** 코드는 보존돼 있지만 기본으로 꺼져 있습니다(`CLOUD_GATEWAY_ENABLED`). HTTPS, 바이어 전용 화면, 하위 시스템 연동이 준비되기 전에는 켜지 마세요. 설계는 [GLOBAL_ACCESS_GATEWAY_PLAN.md](./GLOBAL_ACCESS_GATEWAY_PLAN.md)를 참고하세요.

---

## 데이터베이스 객체 및 권한 정책

글로벌 포털은 아래 2개 DB 객체만 조회·실행합니다. 테이블 생성 및 사용자별 권한 편집은 **[DUKSAN-Portal](https://github.com/duksan-info/DUKSAN-Portal)** 에서 통합 관리합니다.

1. **인증 저장 프로시저:** `dbo.DuksanPortal_USER`
   - ERP `_TCAUser` 기준 계정·비밀번호 검증 (`LoginStatus = 1`일 때 로그인 성공)
2. **서비스 접근 권한 테이블:** `dbo.DuksanPortal_GlobalServiceAccess`
   - 주요 컬럼: `userId` (PK), `canAccessPortal`, `canAccessBi`, `canAccessWms`, `remark`, `updatedBy`, `createdAt`, `updatedAt`
   - **기본 정책 (테이블에 행이 없는 계정):**
     - `admin` 계정: 전체 허용 (`portal=1`, `bi=1`, `wms=1`)
     - 일반 ERP 계정: `덕산 포탈`만 기본 허용 (`portal=1`), `DUKSAN BI`·`Duksan WMS`는 **기본 차단(`0`)**
   - 테이블에 행이 등록되어 있으면 해당 행의 허용/차단 값(`BIT`)을 최우선 적용합니다.

---

## API 엔드포인트 요약 (`scripts/serve.mjs`)

| 메서드 & 경로 | 역할 | 비고 |
| :--- | :--- | :--- |
| `GET /api/auth/me` | 현재 로그인 세션 및 DB 실시간 권한 조회 | 미로그인 시 `{ authenticated: false }` 반환 |
| `POST /api/auth/login` | ERP 계정 인증 및 서명 세션 쿠키 발급 | 5회 연속 실패 시 5분 잠금(`HTTP 429`) |
| `POST /api/auth/logout` | 세션 쿠키 만료(로그아웃) | `Max-Age=0` |
| `POST /api/auth/mfa/*` | OTP 등록·확인·해제 | 해제하려면 현재 OTP 코드 필요 |
| `POST /api/sso/ticket` | 서비스 이동 주소 발급 | 덕산 포탈은 일회용 코드, 그 외는 일반 링크 |
| `POST /api/sso/exchange` | 덕산 포탈 서버의 코드 확인 | 같은 서버 + 공유 비밀키만 허용 |

---

## 빠른 시작 (Quick Start) 및 관리 명령어

### 1. 로컬 개발 환경 실행
```powershell
# 1) 의존성 설치 (mssql, dotenv)
pnpm install
# 또는 npm install

# 2) .env 생성 (.env.example 복사 후 DUKSANTEST1 접속정보 입력)
copy .env.example .env

# 3) 로컬 서버 실행 (기본 포트 4173 -> http://127.0.0.1:4173)
node scripts/serve.mjs

# 4) JavaScript 구문 무결성 검증
node --check public/app.js
node --check public/config.js
node --check scripts/serve.mjs
```

### 2. Windows 운영서버(`192.168.200.65`) 설치 및 관리
최초 전환은 [deploy/CUTOVER_65_SINGLE_SERVER.md](./deploy/CUTOVER_65_SINGLE_SERVER.md), 이후 업데이트는 [deploy/README_WINDOWS_DEPLOY.md](./deploy/README_WINDOWS_DEPLOY.md)를 따르세요.

```powershell
# 설치, 업데이트, .env 변경 반영 (관리자 권한 PowerShell)
powershell -ExecutionPolicy Bypass -File .\deploy\01_setup_windows_prod.ps1

# 상태 및 로그 (delete all / stop all / kill 은 덕산 포탈까지 중단되므로 사용 금지)
pm2.cmd status                                 # 프로세스 상태 확인
pm2.cmd logs duksan-global-portal              # 실시간 로그 확인
```

---

## 프로젝트 구조

```text
Duksan-Global-Portal/
├── public/
│   ├── index.html                  # ERP 로그인 게이트 + 서비스 카드 + 사이트맵 + FAQ 화면
│   ├── app.js                      # 로그인/로그아웃/권한 갱신 API 호출, 검색 및 권한별 카드 잠금 로직
│   ├── i18n.js                     # 한·영·중·태 문구 (사내용 문구는 DUKSAN_I18N_INTRANET)
│   ├── config.js                   # 공개 파일 (주소·비밀값 없음, 서비스 주소는 .env에서만 관리)
│   ├── styles.css                  # Slate/Teal 테마 반응형 스타일 (외부 폰트·CDN 미사용)
│   └── favicon.svg                 # 브랜드 파비콘
├── scripts/
│   ├── serve.mjs                   # 정적 서빙 + ERP 인증/권한 조회 API 서버 (mssql, 보안 헤더 내장)
│   ├── preflight.mjs               # 운영 기동 전 점검 (포트, 비밀키, 주소, DB 일치, Node 버전)
│   ├── link-sso.mjs                # 덕산 포탈과 SSO 연결 설정
│   ├── manage-global-user.mjs      # OTP 초기화, (꺼짐) 해외 계정 관리
│   ├── onprem-erp-connector.mjs    # (꺼짐) 클라우드 관문용 사내 커넥터
│   └── lib/                        # sso-code(일회용 코드), global-store(SQLite), totp, sso-jwt(꺼짐)
├── deploy/
│   ├── 01_setup_windows_prod.ps1   # 설치·업데이트 스크립트
│   ├── CUTOVER_65_SINGLE_SERVER.md # ★ BI 종료 및 65번 서버 통합 전환 절차서
│   ├── check_bi_portal_diff.sql    # BI 종료 전 데이터 차이 확인 (읽기 전용)
│   └── README_WINDOWS_DEPLOY.md    # Windows 운영서버(192.168.200.65) 운영 매뉴얼
├── WORK_PROGRESS.md                # ★ 작업 진행 내역 및 앞으로 해야 할 작업(To-Do) 목록
├── ARCHITECTURE.md                 # 현재 구성 및 향후 VM 분리 참고안
├── ecosystem.config.cjs            # Windows 운영서버 PM2 프로세스 설정 파일
├── .env.example                    # 환경변수 템플릿 (실제 .env는 Git 커밋 금지)
└── package.json                    # 의존성(mssql, dotenv) 및 실행 스크립트
```

---

## Git 프로젝트 분리 현황 (`duksan-info`) 및 보안 수칙

| 저장소명 | 역할 | 운영 서버 IP |
| :--- | :--- | :--- |
| **`Duksan-Global-Portal`** | 공통 진입 포털 및 서비스 접근 게이트 (본 프로젝트) | `192.168.200.65` (`:4173`) |
| **`DUKSAN-Portal`** | 통합 업무 포탈 및 글로벌 권한 관리 (구 `DuksanBI` 계승) | `192.168.200.65` (`:3000` / `:3001`) |
| **`DuksanBI`** | 운영 종료, 원본 보관 (필요 시 재가동) | 없음 |
| **`DuksanWMS`** | 창고·물류 관리 시스템 | `220.88.54.66:28080` |

### 보안 수칙
1. `.env` 파일(DB 비밀번호, `AUTH_SECRET`)은 절대 Git에 커밋하지 않습니다.
2. `public/config.js`는 브라우저에 공개되는 파일이므로 비밀번호·토큰·DB 접속 정보를 절대 넣지 않습니다.
3. 운영서버(`192.168.200.65`)에서는 `DUKSAN` DB에 대해 인증 SP 실행과 권한 테이블 조회만 가능한 최소권한 계정 사용을 권장합니다.
4. 세션 쿠키는 `duksan_global_session` 이름으로 독립 관리하여 `DUKSAN Portal`(`duksan_portal_*_session`) 및 `DuksanBI`(`duksanbi_*_session`)와 충돌하지 않도록 유지합니다.
5. `data/` 폴더에는 OTP 설정과 접속 기록(SQLite)이 있으므로 함께 백업하고, Git에 올리지 않습니다.
6. `AUTH_SECRET`은 덕산 포탈과 반드시 다른 값을 사용합니다. 두 포탈이 같은 값을 쓰는 것은 `SSO_EXCHANGE_SECRET` 하나뿐입니다. 같은 값이면 일반 사용자의 글로벌 포털 세션이 덕산 포탈 관리자 세션으로 통과될 수 있습니다.
