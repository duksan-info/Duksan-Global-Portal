# Duksan Global Portal 작업 진행 내역 및 향후 할 일 (`WORK_PROGRESS.md`)

> **최종 갱신일:** `2026-12-24`  
> **프로젝트 경로:** `D:\Rev_work\07_Project\Duksan-Global-Portal`  
> **Git 원격 저장소:** https://github.com/duksan-info/Duksan-Global-Portal (`main`)  
> **운영 목표 서버:** `192.168.200.65` (덕산 포탈과 같은 서버, `:4173`)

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
  - `POST /api/auth/login`: 영림원 ERP 계정 검증 저장 프로시저(`EXEC [dbo].[DuksanPortal_USER]`) 호출, 5회 연속 실패 시 5분 잠금, HMAC-SHA256 서명 `HttpOnly` 세션 쿠키(`duksan_global_session`, 8시간 유효) 발급
  - `GET /api/auth/me`: 세션 검증 후 **`dbo.DuksanPortal_GlobalServiceAccess` 테이블을 실시간 조회**하여 최신 권한 반환 (권한이 없는 서비스는 서버 응답에서 `url: null`로 원천 차단)
  - `POST /api/auth/logout`: 세션 쿠키 즉시 만료
- [x] **ERP 로그인 게이트 및 권한 기반 랜딩 UI (`public/index.html`, `public/app.js`, `public/styles.css`)**
  - 미로그인 상태에서는 ERP 로그인 창 표시 (`DUKSANTEST1` 연결 시 개발 DB 경고 배너 표시)
  - 로그인 후 상단에 사용자명/ID 배지, **`권한 갱신`** 버튼(새로고침 없이 실시간 권한 재조회), **`로그아웃`** 버튼 제공
  - 서비스 카드(`덕산 포탈`, `DUKSAN BI`, `Duksan WMS`) 및 사이트맵에 권한 상태(`접근 가능` / `권한 없음`) 표시 및 비허용 서비스 클릭 차단
  - 사내망 HTTP(`http://`) 및 HTTPS(`https://`) 주소 모두 정상 검증·연결되도록 `app.js` 보완

### 3) 연결 서비스 주소 구성 및 로컬 End-to-End 테스트 환경 검증
- [x] **현재 로컬 테스트 연결 주소 (`.env`):**
  - `PORTAL_URL`: `http://127.0.0.1:3000` *(로컬 `DUKSAN-Portal` 직접 연동 — 운영에서는 `http://192.168.200.65:3000`)*
  - `BI_URL`: 비워 둠 *(BI 운영 종료, 카드 숨김)*
  - `WMS_URL`: `http://220.88.54.66:28080/`
- [x] 로컬 미리보기 서버(`http://127.0.0.1:4173`) 기동 및 `/api/auth/me`, `/api/auth/login` 동작 검증 완료

### 4) 65번 서버 통합 전환 준비 및 GitHub v2.0.0 병합 (2026-12-24)
- [x] **GitHub `origin/main` v2.0.0(`f3d51df`) 병합 완료:** 4개 국어(`ko/en/zh/th`), 비ERP·해외 바이어 계정(Node 20 LTS JSON 폴백 호환 포함), TOTP 2차 인증, RS256 SSO 티켓 및 사내 ERP 커넥터(`onprem-erp-connector.mjs`) 기능을 보존한 채 65번 단일 서버 전환 변경사항 통합
- [x] **결정:** DuksanBI를 종료하고 65번 서버에서 덕산 포탈과 글로벌 포털을 함께 운영 (63번·64번 VM 분리 계획은 보류). BI는 되살릴 수 있도록 보관
- [x] **포트 충돌 수정 (`ecosystem.config.cjs`):** PM2 설정이 `PORT=3000`으로 고정되어 `.env`의 `4173`을 무시하고 덕산 포탈과 충돌하던 문제 수정. 이제 `.env`의 `PORT`만 사용하며 덕산 포탈 전용 포트는 기동을 거부
- [x] **DB 객체 전환 (`scripts/serve.mjs`):** `DuksanBI_USER`, `DuksanBI_GlobalServiceAccess` ➔ `DuksanPortal_*`. 이전에는 덕산 포탈에서 권한을 바꿔도 글로벌 포털에 반영되지 않는 상태였음
- [x] **BI 숨김 처리:** `BI_URL`이 비어 있으면 BI 카드와 사이트맵 항목을 숨김. 코드에 있던 BI 기본 주소(`192.168.200.65:3000`, 현재는 덕산 포탈 주소)는 제거
- [x] **`public/config.js`의 서비스 주소 제거:** 화면에서 사용하지 않으면서 로그인 없이 주소가 노출되던 문제 수정
- [x] **설치 스크립트와 사전 점검 추가:** `deploy/01_setup_windows_prod.ps1`, `scripts/preflight.mjs` (포트 충돌, `AUTH_SECRET` 중복, 잘못된 주소 확인)
- [x] **전환 절차서와 BI 데이터 비교 SQL 작성:** `deploy/CUTOVER_65_SINGLE_SERVER.md`, `deploy/check_bi_portal_diff.sql`
- 검증 범위: 모의 DB와 실제 덕산 포탈 게이트웨이를 Linux의 PM2 하나에서 함께 실행해 확인. **Windows 서버와 실제 DB에서는 아직 실행하지 않음** (PowerShell 스크립트는 구문 검사만 완료)

### 5) 덕산 포탈 SSO 완성 및 보안 수정 (2026-12-24)
- [x] **일회용 코드 방식 SSO (`scripts/lib/sso-code.mjs`, `serve.mjs`):** v2.0.0은 티켓을 발급만 하고 덕산 포탈에 받는 코드가 없어 실제로는 다시 로그인해야 했음. 덕산 포탈에 수신부(`/api/sso/callback`)를 추가하고, 주소에 사용자 정보를 넣지 않는 일회용 코드로 변경
- [x] **WMS는 일반 링크로 변경:** 이름·ID·사번이 든 티켓이 HTTP로 전송되던 문제 수정
- [x] **로그인 잠금 우회 수정:** `X-Forwarded-For`를 위조하면 비밀번호를 무제한 시도할 수 있었음. `TRUSTED_PROXIES`에 등록한 프록시만 신뢰
- [x] **OTP:** 해제할 때 현재 코드 필요, 켜진 상태에서 재등록 차단, 관리자용 초기화 명령(`reset-mfa`) 추가
- [x] **Node 20용 JSON 저장소 폴백 제거:** 기존 OTP 설정과 접속 기록이 조용히 무시되는 문제. Node.js 22.13 미만에서는 기동하지 않음
- [x] **클라우드 관문 기능 기본 꺼짐 (`CLOUD_GATEWAY_ENABLED`):** 해외 직원·바이어 계정, JWKS/RS256, Forward Auth. 코드는 보존. 해외 계정 ID는 이메일 형식만 허용(ERP `admin`과 충돌 방지)
- [x] **사내용 화면 문구 (4개 국어):** 현재 제공하지 않는 기능(VPN 없는 해외 접속, 바이어 로그인) 안내를 교체. 원래 문구는 클라우드 기능을 켜면 다시 표시됨
- [x] DB 오류 때 서버 전체가 종료될 수 있던 문제, `GLOBAL_DATA_DIR`이 무시되던 문제 수정
- 검증 범위: 모의 DB, 실제 Next.js 16.4.6과 덕산 포탈 게이트웨이로 브라우저 시험(정상 흐름, 코드 재사용·도용, 권한 회수, 관리자 콘솔, IP 위조, 장애 상황). **실제 DB와 Windows 서버에서는 아직 확인하지 않음.** 중국어·태국어 문구는 원어민 검토 권장

---

## 2. 앞으로 해야 될 작업 (To-Do)

### [우선순위 높음] 65번 서버 전환 — [전환 절차서](./deploy/CUTOVER_65_SINGLE_SERVER.md) 순서대로 진행
- [ ] 변경 내용을 GitHub `main`에 반영
- [ ] `npm run sso:link` 실행 후 두 개발 서버 재시작
- [ ] `DUKSANTEST1`에 연결해 로그인, 권한 갱신, 덕산 포탈 자동 로그인 실제 확인
- [ ] 운영 DB에서 `check_bi_portal_diff.sql` 실행, 2026-12-15 이후 BI에서 입력된 데이터 처리 방법 결정
- [ ] BI 종료 ➔ 덕산 포탈 설치 ➔ 글로벌 포털 설치 ➔ 재부팅 시험
- [ ] 덕산 포탈의 `글로벌 포털 접근 권한 관리`에서 실제 사용자별 권한 부여
- [ ] 접속 주소 확정: `:4173` 유지 또는 80번 사용 (80번이 비어 있을 때만)

### [우선순위 낮음 / 고도화] 보안·UX 개선
- [ ] 사내 DNS(예: `home.duksan.local`) 및 HTTPS 인증서 적용 검토 (적용 시 `Strict-Transport-Security` 헤더 및 `Secure` 쿠키 자동 활성화)
- [ ] WMS 공급사에 SSO 지원 여부 확인 (지원 시 연동 방식 결정)
- [ ] 통합 로그아웃 (현재는 두 포탈에서 각각 로그아웃)
- [ ] 해외 직원·바이어 접속 재추진 여부 결정 (v2.0.0 작성자와 협의)
- [ ] 로그인 감사 로그(`DuksanPortal_AuditEvent` 기록) 연동 검토
