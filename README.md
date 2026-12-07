# Duksan Global Portal (덕산 글로벌 포털)

덕산약품의 사내 통합 업무 포탈(**DUKSAN Portal**), 데이터 분석(**DUKSAN BI**), 창고 물류(**Duksan WMS**)를 한곳에서 연결하는 **독립 정적 진입 랜딩페이지**입니다.

- **Git 원격 저장소:** https://github.com/duksan-info/Duksan-Global-Portal
- **운영(LIVE) 서버 IP:** `192.168.200.63` (Hyper-V `GLOBAL VM`)
- **인증 및 권한:** 영림원 ERP 계정(`EXEC dbo.DuksanBI_USER`) 로그인 + `dbo.DuksanBI_GlobalServiceAccess` 테이블 기반 사용자별 서비스 접근 제어 (`DUKSAN Portal` 관리자/시스템 메뉴에서 관리)

---

## 연결 서비스 현황 (`public/config.js`)

| 서비스 | 역할 | 연결 URL | 상태 |
| :--- | :--- | :--- | :---: |
| **덕산 포탈 (`portal`)** | 통합 업무 시스템 (`DUKSAN-Portal`, 구 DuksanBI 계승) | 로컬 테스트: `http://127.0.0.1:3000`<br>운영 전환 시: `http://192.168.200.64:3000` | 연결됨 |
| **DUKSAN BI (`bi`)** | 데이터 분석·경영 리포트 (`DuksanBI`) | `http://192.168.200.65:3000` | 연결됨 |
| **Duksan WMS (`wms`)** | 창고·입출고·재고 관리 시스템 | `http://220.88.54.66:28080/` | 연결됨 |

> 서비스 URL 변경 시 `public/config.js`의 `window.DUKSAN_CONFIG` 값만 수정하면 즉시 반영됩니다.
> 각 서비스의 로그인 및 권한(RBAC) 검증은 이동된 대상 서비스 서버에서 독립적으로 수행됩니다.

---

## 전체 시스템 연동 구조

```mermaid
flowchart LR
    User["사내 사용자 / VPN 사용자"] --> Global["Duksan Global Portal\n192.168.200.63 (GLOBAL VM · DB 없음)"]
    Global -. "브라우저 URL 이동" .-> Portal["DUKSAN Portal\n192.168.200.64:3000 (PORTAL VM)"]
    Global -. "브라우저 URL 이동" .-> BI["DUKSAN BI\n192.168.200.65:3000 (BI VM)"]
    Global -. "브라우저 URL 이동" .-> WMS["Duksan WMS\n220.88.54.66:28080"]
```

---

## 빠른 시작 (로컬 미리보기 & 검증)

외부 패키지 설치(`npm install`)나 외부 CDN 없이 **Node.js만으로 즉시 실행**됩니다.

```powershell
# 1) 로컬 미리보기 서버 실행 (기본 포트 4173)
node scripts/serve.mjs
# 접속 주소: http://127.0.0.1:4173

# 2) 다른 포트로 실행할 때
$env:PORT = "3000"; node scripts/serve.mjs

# 3) JavaScript 구문 무결성 검사
node --check public/app.js
node --check public/config.js
node --check scripts/serve.mjs
```

---

## 프로젝트 구조

```text
Duksan-Global-Portal/
├── public/
│   ├── index.html                  # 글로벌 포털 랜딩페이지 (검색, 서비스 카드, 사이트맵, FAQ)
│   ├── config.js                   # 서비스 접속 URL 설정 파일 (portal / bi / wms)
│   ├── app.js                      # URL 유효성 검증(http/https), 검색 필터, 카드 활성화 로직
│   ├── styles.css                  # Slate/Teal 테마 반응형 스타일 (외부 폰트/CDN 없음)
│   └── favicon.svg                 # 브랜드 파비콘
├── scripts/
│   └── serve.mjs                   # 보안 헤더 내장 경량 정적 웹 서버 (HOST/PORT 환경변수 지원)
├── deploy/
│   └── README_WINDOWS_DEPLOY.md    # Windows 운영서버(192.168.200.63) 배포 및 방화벽 가이드
├── ecosystem.config.cjs            # Windows 운영서버 PM2 프로세스 설정 파일
├── ARCHITECTURE.md                 # Hyper-V VM 분리 및 네트워크 보안 구성안
└── package.json                    # 실행 및 PM2 관리 스크립트
```

---

## Git 프로젝트 분리 현황 (`duksan-info`)

| 저장소명 | 역할 | 운영 서버 IP |
| :--- | :--- | :--- |
| **`Duksan-Global-Portal`** | 공통 진입 랜딩페이지 (본 프로젝트) | `192.168.200.63` |
| **`DUKSAN-Portal`** | 통합 업무 포탈 (기존 `DuksanBI` 계승) | `192.168.200.64` (`:3000` / `:3001`) |
| **`DuksanBI`** | 기존 원본 보존 및 향후 독립 BI 기준 | `192.168.200.65` (기존) |
| **`DuksanWMS`** | 창고·물류 관리 시스템 | `220.88.54.66:28080` |

---

## 운영 서버 배포 및 보안 원칙

상세 Windows 운영서버 구축 절차는 [deploy/README_WINDOWS_DEPLOY.md](./deploy/README_WINDOWS_DEPLOY.md) 및 [ARCHITECTURE.md](./ARCHITECTURE.md)를 참고하세요.

1. **DB 완전 격리:** `GLOBAL VM`(`192.168.200.63`)에는 `.env`나 DB 접속 정보를 두지 않으며, 방화벽에서 DB 포트(`21433`/`1433`) 아웃바운드 통신을 차단합니다.
2. **보안 응답 헤더 기본 적용 (`scripts/serve.mjs`):**
   - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
   - `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`
3. **정적 배포 옵션:** Node/PM2(`ecosystem.config.cjs`)로 바로 서비스하거나, IIS/Nginx 정적 사이트 루트에 `public/` 폴더만 배포할 수 있습니다.
