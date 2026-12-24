# DuksanGlobal 글로벌 통합 접속 창구(Gateway) 확정 아키텍처 설계서 (v2.1)

> **[보류] 2026-12-24 기준 현재 구성이 아닙니다.** 65번 서버 한 대에서 두 포탈을 운영하기로 결정했습니다([전환 절차서](./deploy/CUTOVER_65_SINGLE_SERVER.md)). 이 설계의 코드(해외 직원·바이어 계정, RS256 티켓, 커넥터)는 보존돼 있지만 `CLOUD_GATEWAY_ENABLED`가 꺼져 있어 동작하지 않습니다.
> 다시 추진할 때는 먼저 서버 주소(63·64·65번)와 `DuksanBI_*` 명칭을 갱신하고, 하위 시스템의 SSO 수신부, HTTPS, 바이어 전용 화면을 준비해야 합니다. 덕산 포탈은 현재 ERP 계정만 받습니다.

> **문서 버전:** `v2.1` (Naver Cloud Platform & 한·영·중·태 4개 국어 확정판)  
> **갱신일:** `2026-12-23`  
> **클라우드 환경:** **Naver Cloud Platform (NCP · 한국 `KR` 리전 VPC)**  
> **공식 도메인:** `duksan.kr`, `duksan.co.kr` (`global.duksan.kr` 외 서브도메인)  
> **초기 지원 언어 (4개 국어):** 한국어(`ko`) · 영어(`en`) · 중국어 간체(`zh`) · 태국어(`th`)

---

## 1. 확정된 6대 설계 기준 요약

| 구분 | 확정 결정 사항 | 아키텍처 적용 방식 |
| :--- | :--- | :--- |
| **1. 통합 계정 & SSO** | **해외 현지 직원 · 거래처/바이어(비ERP 계정)** 접속 및 SSO | `DuksanGlobal` 자체 통합 IdP 구축: **① 본사 ERP(`empSeq`) + ② 해외 현지 직원(`GLOBAL_STAFF`) + ③ 해외 바이어(`PARTNER`, 거래처 `custSeq` 매핑)** 3계층 로그인 및 `RS256` 서명 JWT 무로그인 SSO |
| **2. 중국·태국·글로벌 망** | **중국 본토(GFW)** 및 **태국** 등 다국가 무장애 접속 | **NCP 한국(`KR`) 리전** 배치(중국 `30~55ms`, 태국 `70~95ms`, 중국 ICP 비안 불필요) + **Google·차단 외부 CDN 0개** + 표준 `TCP 443(HTTP/2)` 및 오프라인 TOTP / 이메일 OTP |
| **3. 공식 도메인** | **`duksan.kr`, `duksan.co.kr`** 활용 | `global.duksan.kr`(통합 로그인) 및 `portal` · `bi` · `wms.duksan.kr` 체계 일원화 (NCP Global DNS & Certificate Manager 무료 SSL 연동) |
| **4. 클라우드 ↔ 방화벽 분리** | **외부 로그인은 NCP 클라우드**, **업무 시스템은 사내 방화벽 내** 운영 | 사내 방화벽 외부 인바운드 포트 **0개** 유지, NCP VPC ↔ 사내 방화벽(`192.168.200.63` 사내 커넥터) 간 **NCP IPsec VPN 또는 아웃바운드 mTLS 전용 암호화 터널**만 연결 |
| **5. 클라우드 벤더** | **Naver Cloud Platform (NCP)** | NCP VPC, ALB(Application Load Balancer), ACG(방화벽), Certificate Manager, Server(Node.js v24 + PM2 + 내장 SQLite/Cloud DB) 구성 |
| **6. 다국어(i18n)** | **한국어(`KO`) · 영어(`EN`) · 중국어 간체(`ZH`) · 태국어(`TH`)** | 외부 웹폰트 없이 중국·태국 현지 OS에서도 깨지지 않는 시스템 네이티브 폰트 스택 + 브라우저 언어 자동 감지 + 상단 4개 국어 즉시 전환 및 `KST`/현지 시간 동시 표시 |

---

## 2. Naver Cloud Platform(외부 관문) ↔ 사내 방화벽 분리 아키텍처

중국·태국·미주·유럽 등 전 세계 사용자의 브라우저는 오직 **Naver Cloud(`KR` 리전)의 `DuksanGlobal`(`global.duksan.kr`)** 에만 접속하며, 사내 방화벽 안쪽의 `DUKSAN Portal`, `DUKSAN BI`, `Duksan WMS`, `ERP DB`는 외부 인터넷에 전혀 노출되지 않습니다.

```mermaid
flowchart LR
    subgraph Users["해외 다국가 접속자 (4개 국어 UI)"]
        CN["중국 본토 지사 · 바이어 (ZH)\nTCP 443 직결 · GFW 차단요소 0개"]
        TH["태국 법인 · 바이어 (TH)\n동남아 해저케이블 고속 연결"]
        GL["글로벌 · 본사 출장자 (EN / KO)\n미국 · 유럽 · 일본 · 베트남 등"]
    end

    subgraph NCP["Naver Cloud Platform (한국 KR 리전 VPC)"]
        ALB["NCP ALB + Certificate Manager\nHTTPS(443) 종료 · ACG · WAF 방어"]
        DG["DuksanGlobal v2 (global.duksan.kr)\nKO · EN · ZH · TH 4개 국어 로그인\nTOTP / 이메일 2차 인증(MFA)\nRS256 OIDC / JWT SSO 발급기"]
        CDB[("NCP 통합 인증 DB\n해외직원 · 바이어(custSeq) 계정\n접속 감사 로그 (ERP 접속정보 없음)")]
        ALB --> DG
        DG --> CDB
    end

    subgraph OnPrem["덕산 사내 방화벽 내부 (외부 인터넷 포트 개방 0개)"]
        Conn["사내 ERP 커넥터 (192.168.200.63)\n터널 종단 · /internal/erp-verify"]
        EDB[("사내 ERP DB (DUKSAN)\nEXEC dbo.DuksanBI_USER\nDuksanBI_GlobalServiceAccess")]
        P["DUKSAN Portal\n(192.168.200.64:3000)"]
        B["DUKSAN BI\n(192.168.200.65:3000)"]
        W["Duksan WMS\n(내부망 보호 · 28080 외부 폐쇄)"]

        Conn --> EDB
        Conn -->|"SSO 검증 트래픽"| P
        Conn -->|"SSO 검증 트래픽"| B
        Conn -->|"SSO 검증 트래픽"| W
    end

    CN -->|"https://global.duksan.kr"| ALB
    TH -->|"https://global.duksan.kr"| ALB
    GL -->|"https://global.duksan.kr"| ALB
    DG <==>|"NCP IPsec VPN 또는 아웃바운드 mTLS 터널"| Conn
```

---

## 3. 본사 ERP 계정 + 비ERP(해외 현지 직원 · 바이어) 통합 SSO 구조

```mermaid
flowchart LR
    Login["1. 4개 국어 통합 로그인\nglobal.duksan.kr\n(KO · EN · ZH · TH)"] --> Type{"2. 계정 유형 자동 판별"}

    Type -->|"본사 임직원 (ERP ID)"| ERP["사내 커넥터 암호화 호출\nEXEC dbo.DuksanBI_USER\n사번(empSeq) 실시간 검증"]
    Type -->|"해외 현지 직원 · 바이어\n(이메일 / 글로벌 ID)"| EXT["NCP 클라우드 인증 DB 검증\nscrypt 암호화 해시 검증\n국가코드 · 거래처(custSeq) 매핑"]

    ERP --> MFA["3. TOTP / 이메일 MFA & 국가 정책\n허용 국가(allowedCountries) 검증"]
    EXT --> MFA

    MFA --> SSO["4. RS256 비대칭키 서명 SSO 티켓\n30초 유효 일회용 JWT 발급\n(/.well-known/jwks.json 공개키 검증)"]

    SSO --> Staff["임직원 · 해외 현지 직원\nPortal · BI · WMS 자동 로그인\n부서/법인별 허용 서비스 즉시 진입"]
    SSO --> Partner["해외 거래처 · 바이어 (PARTNER)\n자사 거래처(custSeq) 데이터 격리\n발주 · 수출 출하 · COA 성적서 조회"]
```

---

## 4. 구현 아키텍처 상세 (`DuksanGlobal v2.0` 코드베이스 구성)

본 저장소에 즉시 구동·검증 가능한 `v2.0` 핵심 모듈을 다음과 같이 구성합니다.

1. **클라우드 통합 게이트웨이 서버 ([scripts/serve.mjs](./scripts/serve.mjs)):**
   - **하이브리드 인증 엔진:**
     - `ERP` 계정: `ERP_CONNECTOR_URL` 설정 시 사내 커넥터 API로 위임 검증(클라우드에 ERP DB 접속 문자열 불필요), 로컬 개발 환경에서는 기존 `DATABASE_URL` 직접 검증도 하위 호환 지원.
     - `GLOBAL_STAFF`(해외 현지 직원) & `PARTNER`(해외 바이어): Node.js v24 내장 SQLite(`data/global-auth.sqlite`) 기반 자체 계정 디렉터리(`scrypt` 암호화 해시, `partnerCustSeq` 거래처 매핑, `allowedCountries` 국가 제한) 지원.
   - **RFC 6238 표준 TOTP 2차 인증(MFA):** 외부 패키지나 Google 서버 통신 없이 중국·태국 어디서나 오프라인 동작하는 6자리 OTP 검증 내장.
   - **표준 `RS256` SSO 티켓 & Forward Auth 수문장:**
     - `POST /api/sso/ticket`: 하위 시스템(`portal`, `bi`, `wms`) 이동용 30초 유효 일회용 `RS256` 서명 JWT 발급 (`lang`, `accountType`, `empSeq`, `partnerCustSeq` 포함).
     - `GET /.well-known/jwks.json`: 하위 시스템이 SSO 토큰을 검증하는 공개키 엔드포인트.
     - `GET /api/auth/verify?service=portal|bi|wms`: 리버스 프록시(`Nginx` / `Caddy`) 앞단에서 비인가 우회 접속을 차단하는 Forward Auth API.
   - **실시간 서비스 헬스체크 & IP+계정 복합 브루트포스 방어:** 계정 잠금 DoS를 막는 `IP + userId` 복합 잠금 및 접속 감사 로그 기록.

2. **사내 방화벽 내부용 ERP 인증 커넥터 ([scripts/onprem-erp-connector.mjs](./scripts/onprem-erp-connector.mjs)):**
   - 사내 `192.168.200.63` VM에서 실행되어 사내 SQL Server(`DUKSAN`)와 로컬 통신하며, NCP 클라우드 게이트웨이의 공유 서명 시크릿(`ERP_CONNECTOR_SECRET`)이 확인된 요청에 대해서만 ERP 로그인 및 권한 조회 결과를 반환합니다.

3. **4개 국어(`KO` · `EN` · `ZH` · `TH`) & 글로벌 시차 UI ([public/i18n.js](./public/i18n.js), [public/index.html](./public/index.html), [public/app.js](./public/app.js)):**
   - 한국어, 영어, 중국어(간체), 태국어 전체 UI 즉시 전환 및 브라우저 언어 자동 감지.
   - 중국·태국 현지 환경에서 외부 웹폰트 다운로드 지연 없이 선명하게 표시되는 다국어 시스템 폰트 스택.
   - 헤더 내 **한국 본사 시각(`KST UTC+9`) ↔ 현지 시각** 실시간 듀얼 클록 표시.

4. **Naver Cloud Platform 구축 매뉴얼 ([deploy/README_NAVER_CLOUD_DEPLOY.md](./deploy/README_NAVER_CLOUD_DEPLOY.md)):**
   - NCP VPC, ACG, ALB(Certificate Manager SSL), IPsec VPN / mTLS 터널, `duksan.kr` DNS 레코드 및 PM2 무중단 운영 절차 수록.

---

## 5. 단계별 오픈 로드맵

```mermaid
flowchart LR
    S1["1단계: NCP 관문 & 사내 커넥터 개통\nglobal.duksan.kr · 한/영/중/태 포털 오픈"] --> S2["2단계: 해외 직원 · 바이어 시범 운영\n중국·태국 현지 접속 & MFA 검증"] --> S3["3단계: Portal · BI · WMS SSO 통합\n바이어 뷰 오픈 & WMS 28080 외부 폐쇄"]
```
