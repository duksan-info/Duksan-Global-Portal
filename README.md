# Duksan Global Portal (덕산 글로벌 포털)
덕산약품 사내 통합 진입 게이트웨이 · ERP 기반 서비스 접근 제어 포털

> **[필독] 작업 진행 내역 및 향후 할 일:** 본 프로젝트의 현재까지 완료된 작업과 앞으로 수행할 과제(운영 전환, DB 명칭 협의, VM 배포 등)는 **[WORK_PROGRESS.md](./WORK_PROGRESS.md)** 를 반드시 먼저 읽어 주세요.

Node.js(경량 HTTP 서버), Vanilla JS/HTML/CSS, `mssql`(영림원 K-System ERP 인증 연동) 기반으로 구축된 **덕산약품 공통 진입 포털**입니다.  
사내 사용자가 **영림원 ERP 계정**으로 로그인하면, `DUKSAN Portal`에서 부여된 사용자별 권한(`dbo.DuksanBI_GlobalServiceAccess`)에 따라 **덕산 포탈(`DUKSAN Portal`)**, **데이터 분석(`DUKSAN BI`)**, **창고 관리(`Duksan WMS`)**로의 접속을 제어합니다.

- **Git 원격 저장소:** https://github.com/duksan-info/Duksan-Global-Portal
- **운영(LIVE) 목표 서버:** `192.168.200.63` (Hyper-V `GLOBAL VM`)
- **권한 관리 연동:** [DUKSAN-Portal](https://github.com/duksan-info/DUKSAN-Portal) (`시스템 > 글로벌 포털 접근 권한 관리` / 관리자 콘솔 `/admin/global-access`)

---

## 주요 기능 및 아키텍처

- **Runtime & Backend:** Node.js LTS (외부 프레임워크 없이 `node:http` + `mssql` + `dotenv` 경량 서버 `scripts/serve.mjs`)
- **UI & Security:** 외부 CDN/폰트 없는 자체 정적 UI (`Slate/Teal` 다크 테마), 엄격한 보안 응답 헤더(`CSP`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`)
- **ERP 동일 인증 (`EXEC [dbo].[DuksanBI_USER]`):**
  - 기존 `DuksanBI` / `DUKSAN Portal`과 동일한 영림원 ERP 아이디·비밀번호로 로그인
  - 5회 연속 실패 시 5분 잠금(브루트포스 방어), HMAC-SHA256 서명 `HttpOnly` 세션 쿠키(`duksan_global_session`, 8시간 유효)
- **실시간 DB 기반 서비스 접근 제어 (`dbo.DuksanBI_GlobalServiceAccess`):**
  - 매 세션 조회(`/api/auth/me`) 및 `권한 갱신` 클릭 시 DB에서 최신 권한을 실시간 조회
  - **서버 측 URL 차단:** 접근 권한이 없는 서비스는 API 응답에서 접속 URL을 `null`로 내려주어 프론트엔드 우회 노출을 차단
- **운영 프로세스 매니저:** Windows Server + PM2 (`ecosystem.config.cjs`) 지원

---

## 전체 시스템 연동 및 개발(`DUKSANTEST1`) ↔ 운영(`DUKSAN`) 구조

```mermaid
flowchart LR
    User["사내 사용자 / VPN 사용자"] --> Global["Duksan Global Portal\n로컬 :4000 / 운영 192.168.200.65:4000"]

    subgraph AUTH ["ERP 인증 & 실시간 권한 조회"]
        SP[("EXEC dbo.DuksanBI_USER\n(ERP 계정 검증)")]
        Perm[("dbo.DuksanBI_GlobalServiceAccess\n(유저별 서비스 허용 여부)")]
    end

    Global --> SP
    Global --> Perm

    Global -. "portal 허용 시 이동" .-> Portal["DUKSAN Portal (통합 업무)\n로컬 127.0.0.1:3000\n운영 192.168.200.64:3000"]
    Global -. "bi 허용 시 이동" .-> BI["DUKSAN BI (데이터 분석)\n192.168.200.65:3000"]
    Global -. "wms 허용 시 이동" .-> WMS["Duksan WMS (창고 관리)\n220.88.54.66:28080"]
    Portal -->|"관리자 권한 편집"| Perm
```

### 연결 서비스 현황

| 서비스 키 | 표시 명칭 | 현재 로컬 테스트 URL | 운영(LIVE) 목표 URL |
| :--- | :--- | :--- | :--- |
| **`portal`** | 덕산 포탈 (`DUKSAN Portal`) | `http://127.0.0.1:3000` | `http://192.168.200.64:3000` |
| **`bi`** | `DUKSAN BI` | `http://192.168.200.65:3000` | `http://192.168.200.65:3000` |
| **`wms`** | `Duksan WMS` | `http://220.88.54.66:28080/` | `http://220.88.54.66:28080/` |

> **참고:** 로그인 후 각 서비스로 이동하면 해당 서비스 자체의 로그인·RBAC 권한 검증이 독립적으로 적용됩니다.

---

## 환경 변수 설정 (`.env`)

실제 DB 비밀번호와 `AUTH_SECRET`이 담긴 `.env` 파일은 절대 Git에 커밋하지 않습니다(`.gitignore` 등록됨). 템플릿은 [.env.example](./.env.example)을 참고하세요.

### 1. 로컬 개발 / 테스트용 `.env` (현재 적용 기준)
```env
HOST=0.0.0.0
PORT=4000

# 개발 DB(DUKSANTEST1) 연결 — 화면 상단에 '개발 DB' 배지 자동 표시
DATABASE_URL="sqlserver://<DB_HOST>:<DB_PORT>;database=DUKSANTEST1;user=<DB_USER>;password=<DB_PASSWORD>;encrypt=true;trustServerCertificate=true"
AUTH_SECRET="duksan-global-portal-dev-secret-change-in-prod"

# 로컬 테스트용 (DUKSAN-Portal 로컬 서버에 직접 연결)
PORTAL_URL="http://127.0.0.1:3000"
BI_URL="http://192.168.200.65:3000"
WMS_URL="http://220.88.54.66:28080/"
```

### 2. Windows 운영서버(`192.168.200.63`)용 `.env`
```env
NODE_ENV=production
HOST=0.0.0.0
PORT=3000

# 운영 LIVE DB(DUKSAN) 연결 (최소권한 계정 권장)
DATABASE_URL="sqlserver://<DB_HOST>:<DB_PORT>;database=DUKSAN;user=<DB_USER>;password=<DB_PASSWORD>;encrypt=true;trustServerCertificate=true"
AUTH_SECRET="CHANGE_THIS_TO_A_STRONG_RANDOM_PRODUCTION_SECRET_64_CHARS"

# 운영 서버 주소
PORTAL_URL="http://192.168.200.64:3000"
BI_URL="http://192.168.200.65:3000"
WMS_URL="http://220.88.54.66:28080/"
```

---

## 데이터베이스 객체 및 권한 정책

글로벌 포털은 아래 2개 DB 객체만 조회·실행합니다. 테이블 생성 및 사용자별 권한 편집은 **[DUKSAN-Portal](https://github.com/duksan-info/DUKSAN-Portal)** 에서 통합 관리합니다.

1. **인증 저장 프로시저:** `dbo.DuksanBI_USER`
   - ERP `_TCAUser` 기준 계정·비밀번호 검증 (`LoginStatus = 1`일 때 로그인 성공)
2. **서비스 접근 권한 테이블:** `dbo.DuksanBI_GlobalServiceAccess`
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

---

## 빠른 시작 (Quick Start) 및 관리 명령어

### 1. 로컬 개발 환경 실행
```powershell
# 1) 의존성 설치 (mssql, dotenv)
pnpm install
# 또는 npm install

# 2) .env 생성 (.env.example 복사 후 DUKSANTEST1 접속정보 입력)
copy .env.example .env

# 3) 로컬 서버 실행 (기본 포트 4000 -> http://127.0.0.1:4000)
node scripts/serve.mjs

# 4) JavaScript 구문 무결성 검증
node --check public/app.js
node --check public/config.js
node --check scripts/serve.mjs
```

### 2. Windows 운영서버(`192.168.200.63`) 구축 및 PM2 관리
상세 구축·방화벽 가이드는 [deploy/README_WINDOWS_DEPLOY.md](./deploy/README_WINDOWS_DEPLOY.md) 및 [ARCHITECTURE.md](./ARCHITECTURE.md)를 참고하세요.

```powershell
# PM2 프로덕션 관리 명령어
pm2.cmd start ecosystem.config.cjs             # 서비스 시작
pm2.cmd restart duksan-global-portal --update-env  # .env 변경 반영 및 재시작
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
│   ├── config.js                   # 서비스 접속 URL 참고 설정 파일 (portal / bi / wms)
│   ├── styles.css                  # Slate/Teal 테마 반응형 스타일 (외부 폰트·CDN 미사용)
│   └── favicon.svg                 # 브랜드 파비콘
├── scripts/
│   └── serve.mjs                   # 정적 서빙 + ERP 인증/권한 조회 API 서버 (mssql, 보안 헤더 내장)
├── deploy/
│   └── README_WINDOWS_DEPLOY.md    # Windows 운영서버(192.168.200.63) 구축 및 운영 매뉴얼
├── WORK_PROGRESS.md                # ★ 작업 진행 내역 및 앞으로 해야 할 작업(To-Do) 목록
├── ARCHITECTURE.md                 # Hyper-V VM 분리 및 네트워크 보안 구성안
├── ecosystem.config.cjs            # Windows 운영서버 PM2 프로세스 설정 파일
├── .env.example                    # 환경변수 템플릿 (실제 .env는 Git 커밋 금지)
└── package.json                    # 의존성(mssql, dotenv) 및 실행 스크립트
```

---

## Git 프로젝트 분리 현황 (`duksan-info`) 및 보안 수칙

| 저장소명 | 역할 | 운영 서버 IP |
| :--- | :--- | :--- |
| **`Duksan-Global-Portal`** | 공통 진입 포털 및 서비스 접근 게이트 (본 프로젝트) | `192.168.200.63` |
| **`DUKSAN-Portal`** | 통합 업무 포탈 및 글로벌 권한 관리 (구 `DuksanBI` 계승) | `192.168.200.64` (`:3000` / `:3001`) |
| **`DuksanBI`** | 기존 원본 보존 및 독립 BI 분석 기준 | `192.168.200.65` (`:3000` / `:3001`) |
| **`DuksanWMS`** | 창고·물류 관리 시스템 | `220.88.54.66:28080` |

### 보안 수칙
1. `.env` 파일(DB 비밀번호, `AUTH_SECRET`)은 절대 Git에 커밋하지 않습니다.
2. `public/config.js`는 브라우저에 공개되는 파일이므로 비밀번호·토큰·DB 접속 정보를 절대 넣지 않습니다.
3. 운영서버(`192.168.200.63`)에서는 `DUKSAN` DB에 대해 인증 SP 실행과 권한 테이블 조회만 가능한 최소권한 계정 사용을 권장합니다.
4. 세션 쿠키는 `duksan_global_session` 이름으로 독립 관리하여 `DUKSAN Portal`(`duksan_portal_*_session`) 및 `DuksanBI`(`duksanbi_*_session`)와 충돌하지 않도록 유지합니다.
