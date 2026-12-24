# Duksan Global Portal 작업 진행 내역 및 향후 할 일 (`WORK_PROGRESS.md`)

> **최종 갱신일:** `2026-12-09`  
> **프로젝트 경로:** `D:\Rev_work\07_Project\Duksan-Global-Portal`  
> **Git 원격 저장소:** https://github.com/duksan-info/Duksan-Global-Portal (`main`)  
> **운영 목표 서버:** `192.168.200.63` (Hyper-V `GLOBAL VM`)

본 문서는 **덕산 글로벌 포털(`Duksan-Global-Portal`)** 프로젝트의 지금까지 완료된 작업 내역과 앞으로 수행해야 할 잔여 작업(To-Do)을 정리한 인수인계·트래킹 문서입니다. 작업을 이어서 진행하기 전에 반드시 본 문서를 먼저 확인해 주세요.

---

## 1. 현재까지 완료된 작업 내역 (Done)

### 1) 프로젝트 독립 생성 및 Git 저장소 연결
- [x] 기존 작업본(`duksan-global-portal`)을 별도 프로젝트 폴더(`D:\Rev_work\07_Project\Duksan-Global-Portal`)로 독립 구성
- [x] GitHub 원격 저장소(`https://github.com/duksan-info/Duksan-Global-Portal.git`) 연결 및 `main` 브랜치 Push 완료
- [x] `README.md`, `ARCHITECTURE.md`, `deploy/README_WINDOWS_DEPLOY.md`, `ecosystem.config.cjs`, `.env.example` 구축

### 2) ERP 계정 로그인 및 서비스별 접근 권한 제어 구현
- [x] `mssql` + `dotenv` 패키지 도입 및 `DUKSANTEST1` 개발 DB 연동 (`.env` 기반, Git 미추적)
- [x] **ERP 동일 인증 API 구현 (`scripts/serve.mjs`)**
  - `POST /api/auth/login`: 영림원 ERP 계정 검증 저장 프로시저(`EXEC [dbo].[DuksanBI_USER]`) 호출, 5회 연속 실패 시 5분 잠금, HMAC-SHA256 서명 `HttpOnly` 세션 쿠키(`duksan_global_session`, 8시간 유효) 발급
  - `GET /api/auth/me`: 세션 검증 후 **`dbo.DuksanBI_GlobalServiceAccess` 테이블을 실시간 조회**하여 최신 권한 반환 (권한이 없는 서비스는 서버 응답에서 `url: null`로 원천 차단)
  - `POST /api/auth/logout`: 세션 쿠키 즉시 만료
- [x] **ERP 로그인 게이트 및 권한 기반 랜딩 UI (`public/index.html`, `public/app.js`, `public/styles.css`)**
  - 미로그인 상태에서는 ERP 로그인 창 표시 (`DUKSANTEST1` 연결 시 개발 DB 경고 배너 표시)
  - 로그인 후 상단에 사용자명/ID 배지, **`권한 갱신`** 버튼(새로고침 없이 실시간 권한 재조회), **`로그아웃`** 버튼 제공
  - 서비스 카드(`덕산 포탈`, `DUKSAN BI`, `Duksan WMS`) 및 사이트맵에 권한 상태(`접근 가능` / `권한 없음`) 표시 및 비허용 서비스 클릭 차단
  - 사내망 HTTP(`http://`) 및 HTTPS(`https://`) 주소 모두 정상 검증·연결되도록 `app.js` 보완

### 3) 연결 서비스 주소 구성 및 로컬 End-to-End 테스트 환경 검증
- [x] **현재 로컬 테스트 연결 주소 (`.env` / `public/config.js`):**
  - `PORTAL_URL`: `http://127.0.0.1:3000` *(로컬 `DUKSAN-Portal` 직접 연동 — 운영 전환 시 `http://192.168.200.64:3000`으로 변경 예정)*
  - `BI_URL`: `http://192.168.200.65:3000`
  - `WMS_URL`: `http://220.88.54.66:28080/`
- [x] 로컬 미리보기 서버(`http://127.0.0.1:4173`) 기동 및 `/api/auth/me`, `/api/auth/login` 동작 검증 완료

---

## 2. 앞으로 해야 될 작업 (To-Do)

### [우선순위 높음] 운영 전환 전 필수 협의 및 설정
- [ ] **DB 테이블·SP 명칭 최종 확정 (타 작업자 협의 필요)**
  - 현재 `DuksanBI_USER`(인증 SP)와 `DuksanBI_GlobalServiceAccess`(권한 테이블) 명칭을 사용 중
  - 협의 결과에 따라 테이블/SP 이름이 변경될 경우 `scripts/serve.mjs`의 쿼리 객체명 동기화 필요
- [ ] **운영 LIVE 환경변수 전환 (`.env` & `public/config.js`)**
  - `PORTAL_URL`: `http://127.0.0.1:3000` ➔ **`http://192.168.200.64:3000`** 으로 변경
  - `DATABASE_URL`: 개발 DB(`DUKSANTEST1`) ➔ 운영 LIVE DB(`DUKSAN`)로 변경 (가능하면 `DuksanBI_USER` 실행 + `DuksanBI_GlobalServiceAccess` SELECT 권한만 가진 **최소권한 DB 전용 계정** 분리 권장)
  - `AUTH_SECRET`: 운영 전용 64자 랜덤 시크릿 별도 발급
- [ ] **운영 LIVE DB(`DUKSAN`)에 권한 테이블 이관 및 사용자별 권한 초기 세팅**
  - `DUKSAN-Portal`에서 `npm run release:live` (또는 `db:promote-live`) 실행으로 `DUKSAN` DB에 `dbo.DuksanBI_GlobalServiceAccess` 생성
  - `DUKSAN-Portal`의 `글로벌 포털 접근 권한 관리` 화면에서 실제 부서·직원별 `덕산 포탈` / `DUKSAN BI` / `Duksan WMS` 권한 부여 완료

### [우선순위 중간] Hyper-V `GLOBAL VM` (`192.168.200.63`) 구축 및 배포
- [ ] Hyper-V `GLOBAL VM`(`192.168.200.63`) 생성 및 OS·Node.js LTS·Git·PM2 설치
- [ ] `C:\Duksan-Global-Portal` 경로에 저장소 복제 및 `npm ci` / `pnpm install` 실행
- [ ] 운영 서비스 포트 확정 (`80`/`443` 표준 포트 또는 `3000` 포트 결정 후 `ecosystem.config.cjs` 반영)
- [ ] Windows 방화벽 인바운드 규칙 등록 및 재부팅 자동 복구 스케줄러(`pm2 save` + 작업 스케줄러) 구성
- [ ] 운영 배포 자동화 스크립트(`deploy/01_setup_windows_prod.ps1`, `deploy/02_deploy_prod_update.ps1`) 보강 검토

### [우선순위 낮음 / 고도화] 보안·UX 개선
- [ ] 사내 DNS(예: `home.duksan.local`) 및 HTTPS 인증서 적용 검토 (적용 시 `Strict-Transport-Security` 헤더 및 `Secure` 쿠키 자동 활성화)
- [ ] 글로벌 포털 로그인 후 하위 서비스(`DUKSAN Portal`, `DUKSAN BI`, `Duksan WMS`)로 이동 시 재로그인 없이 자동 로그인되는 **통합 인증(SSO / OIDC 또는 토큰 교환)** 연동 검토
- [ ] 로그인 감사 로그(`DuksanBI_AuditEvent` 기록) 연동 검토
