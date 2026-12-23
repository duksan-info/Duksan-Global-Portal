# DuksanGlobal 글로벌 통합 접속 창구(Gateway) 구축 방안

현재 프로젝트(`Duksan-Global-Portal`)의 코드와 인프라 설계 문서를 분석한 결과, 현재 `DuksanGlobal`은 이름은 글로벌 포털이지만 실제로는 **사내망(LAN) 및 사내 VPN 내부에서만 동작하는 인트라넷 진입 페이지** 구조로 되어 있습니다.

세계 여러 나라에서 안전하고 빠르게 덕산의 핵심 시스템(`DUKSAN Portal`, `DUKSAN BI`, `Duksan WMS`)에 접속하는 **진정한 글로벌 관문(Global Access Gateway)** 으로 전환하기 위한 기술 진단과 실행 방안을 제안합니다.

---

## 1. 현황 진단: 왜 현재 구조로는 해외 접속이 불가능·위험한가?

현재 구현된 [scripts/serve.mjs](./scripts/serve.mjs), [public/app.js](./public/app.js), [ARCHITECTURE.md](./ARCHITECTURE.md) 기준으로 해외 인터넷 개방 시 **4가지 핵심 병목**이 존재합니다.

| 구분 | 현재 구조 (`Duksan-Global-Portal`) | 해외 접속 시 발생하는 문제점 |
| :--- | :--- | :--- |
| **1. 사설 IP 직접 이동** | 로그인 후 카드 클릭 시 브라우저가 `http://192.168.200.64:3000`(포탈), `http://192.168.200.65:3000`(BI)로 직접 이동 ([scripts/serve.mjs](./scripts/serve.mjs)) | `DuksanGlobal`(`192.168.200.63`)만 외부에 공개해도 하위 시스템이 **사설 IP**이므로 해외 브라우저에서 즉시 **`접속 시간 초과(Timed Out)`** 발생 |
| **2. 평문 HTTP 노출** | `Duksan WMS`가 `http://220.88.54.66:28080/` 공인 IP 평문 포트로 연결 ([public/config.js](./public/config.js)) | 해외 공용 Wi-Fi·호텔·현지 ISP 구간에서 계정/물류 데이터 패킷 감청 위험 및 비표준 포트(`28080`) 차단 사례 빈번 |
| **3. 1차 비밀번호만 사용 & 잠금 취약점** | ERP ID/PW 단일 인증(`EXEC dbo.DuksanBI_USER`) 및 **ID 기준** 5회 실패 잠금 ([scripts/serve.mjs](./scripts/serve.mjs)) | 전 세계 봇의 무차별 대입 공격 대상이 되며, 공격자가 `admin`이나 직원 사번으로 오입력 반복 시 **정상 직원이 로그인 못하는 계정 잠금(DoS)** 발생 |
| **4. 우회 접속 & 이중 로그인 & 한국어 전용** | 글로벌 포털을 거치지 않고 하위 URL 직접 접근 가능 ([ARCHITECTURE.md](./ARCHITECTURE.md)), 이동 후 재로그인 필요, 100% 한국어 UI ([public/index.html](./public/index.html)) | 글로벌 포털의 권한 제어(`DuksanBI_GlobalServiceAccess`)가 네트워크 차원에서 강제되지 않으며, 해외 현지 인력·파트너 사용 불가 |

> [!TIP]
> **현재 코드의 큰 강점:** [public/index.html](./public/index.html)과 [scripts/serve.mjs](./scripts/serve.mjs)가 외부 폰트나 외부 CDN 의존성 없이 100% 자체 정적 자산으로 구축되어 있습니다. 이 구조는 중국·동남아 등 해외 방화벽 환경에서 외부 CDN 차단으로 화면이 깨지는 문제를 원천 방지하므로 글로벌 확장에 매우 유리합니다.

---

## 2. 글로벌 네트워크 · 진입 아키텍처 3가지 방안 비교

해외에서 사내 시스템(`192.168.200.64/65` 및 `WMS`)까지 연결하는 인프라는 아래 **3가지 방안** 중 덕산의 접속 대상과 운영 정책에 맞춰 선택할 수 있습니다.

### 방안 A. Cloudflare 글로벌 엣지 터널 + 내부 Auth 게이트웨이 (가장 권장)

사내 방화벽의 인바운드 포트(`80`, `443`, `3000`, `28080`)를 인터넷에 **단 하나도 열지 않고**, `GLOBAL VM (192.168.200.63)`에서 아웃바운드 암호화 터널(`cloudflared`)을 연결해 전 세계 300개 이상 글로벌 엣지 거점을 통해 접속시키는 현대적 Zero-Trust 방식입니다.

```mermaid
flowchart LR
    subgraph World["해외 여러 나라 사용자"]
        U1["해외 주재원 / 출장자"]
        U2["해외 법인 / 파트너"]
    end

    subgraph Edge["Cloudflare Global Edge (300+ 거점)"]
        WAF["HTTPS 종료 + DDoS/WAF\n접속 허용 국가(Geo-IP) 필터"]
    end

    subgraph OnPrem["덕산 사내망 (인바운드 포트 개방 0개)"]
        Tunnel["GLOBAL VM (192.168.200.63)\ncloudflared + 리버스 프록시\n+ DuksanGlobal (인증/권한 검증)"]
        P["DUKSAN Portal\n(192.168.200.64:3000)"]
        B["DUKSAN BI\n(192.168.200.65:3000)"]
        W["Duksan WMS\n(내부망 전환, 28080 외부 폐쇄)"]
        DB[("ERP / 권한 DB\n(최소권한 조회)")]
    end

    U1 -->|"https://global.duksan..."| WAF
    U2 -->|"https://global.duksan..."| WAF
    WAF ==>|"아웃바운드 암호화 터널"| Tunnel
    Tunnel -->|"세션 + portal 권한 통과 시"| P
    Tunnel -->|"세션 + bi 권한 통과 시"| B
    Tunnel -->|"세션 + wms 권한 통과 시"| W
    Tunnel --> DB
```

- **장점:**
  - **방화벽 인바운드 무개방:** 덕산 공인 IP가 숨겨져 포트 스캔·디도스 공격 표적이 되지 않으며, 기존 `WMS (220.88.54.66:28080)` 외부 노출 포트도 닫을 수 있습니다.
  - **해외 접속 속도 향상:** 미국·유럽·동남아·일본 등 현지 엣지 서버에서 TLS 핸드셰이크와 정적 리소스를 처리하여 장거리 지연(Latency)을 줄입니다.
  - **국가별 차단 즉시 적용:** 접속이 필요한 국가(예: 한국, 베트남, 미국, 일본 등) 외의 해외 해킹 시도 트래픽을 사내망 도달 전에 엣지에서 차단합니다.
- **유의사항:** **중국 본토(China)** 접속이 핵심인 경우 중국 만리방화벽(GFW) 특성상 일반 글로벌 엣지 구간이 느려질 수 있으므로, 중국 접속이 포함된다면 아래 **방안 B**를 백업 도메인으로 병행하는 것이 좋습니다.

---

### 방안 B. 사내 DMZ 공인 HTTPS 단일 리버스 프록시 게이트웨이 (온프레미스 독립형)

외부 클라우드 없이 덕산 공인 IP의 **`443(HTTPS)` 포트 딱 1개만** `GLOBAL VM (192.168.200.63)`으로 포트포워딩하고, `GLOBAL VM`의 Caddy 또는 Nginx가 **단일 관문(Reverse Proxy + Forward Auth)** 역할을 수행하는 구조입니다.

```mermaid
flowchart LR
    World["해외 사용자 브라우저\n(중국 포함 전 국가 직접 연결)"] -->|"HTTPS 443 단일 포트"| FW["덕산 방화벽\n(443 -> 192.168.200.63)"]

    subgraph DMZ["GLOBAL VM (192.168.200.63)"]
        RP["Nginx / Caddy 리버스 프록시\n(자동 SSL + GeoIP + Rate Limit)"]
        DG["DuksanGlobal (serve.mjs)\n로그인 + MFA + /api/auth/verify"]
        RP <-->|"매 요청 세션·권한 확인"| DG
    end

    FW --> RP
    RP -->|"portal.duksan..."| P["DUKSAN Portal (.64:3000)"]
    RP -->|"bi.duksan..."| B["DUKSAN BI (.65:3000)"]
    RP -->|"wms.duksan..."| W["Duksan WMS (내부망)"]
```

- **장점:** 외부 서비스 의존도 0%, 추가 인프라 비용 없음, **중국 본토를 포함한 모든 국가에서 한국 공인 IP로 직접 연결 가능**, `DuksanGlobal` 로그인 없이는 하위 서비스 접근을 네트워크 레벨에서 100% 차단합니다.
- **단점:** 공인 IP `443` 포트가 인터넷에 열리므로 Geo-IP 모듈(MaxMind), 자동 차단(CrowdSec / Fail2Ban), SSL 인증서 갱신(Let's Encrypt)을 서버에서 직접 관리해야 합니다.

---

### 방안 C. ZTNA / 경량 오버레이 VPN (소수 임직원·주재원 전용)

Tailscale, Cloudflare WARP, WireGuard 같은 경량 ZTNA 에이전트를 해외 출장자·주재원 노트북/모바일에 설치해 인가된 기기만 `192.168.200.63~65`에 접속하는 방식입니다.

- **장점:** 웹 로그인 창조차 인터넷에 공개되지 않아 보안성이 가장 높고, 현재 코드 수정이 거의 없습니다.
- **단점:** 해외 현지 거래처·바이어·파트너사나 에이전트 미설치 PC에서는 접속할 수 없어 **"개방형 글로벌 창구"** 목적에는 제약이 큽니다.

---

### 아키텍처 한눈에 비교

| 평가 항목 | 방안 A: Cloudflare Tunnel + Auth 프록시 | 방안 B: DMZ 공인 HTTPS Auth 프록시 | 방안 C: ZTNA 에이전트 전용 |
| :--- | :---: | :---: | :---: |
| **해외 현지 직원·파트너 접속** | 매우 쉬움 (브라우저만으로 접속) | 매우 쉬움 (브라우저만으로 접속) | 어려움 (기기별 앱 설치·승인 필요) |
| **사내 방화벽 포트 개방** | **0개 (인바운드 완전 폐쇄)** | `TCP 443` 1개만 개방 | **0개** (또는 UDP 1개) |
| **해외 접속 속도 / 안정성** | 매우 우수 (글로벌 Edge 가속) | 보통 (한국까지 국제 회선 직결) | 보통 |
| **중국 본토 접속 호환성** | 보통~변동 (GFW 영향 가능) | **우수 (한국 공인 IP 직결)** | 낮음 (VPN 프로토콜 차단 가능) |
| **DDoS / 해외 봇 방어** | 클라우드 엣지에서 선제 차단 | 사내 방화벽·서버에서 직접 방어 | 공격 표면 자체가 없음 |
| **추천 시나리오** | **글로벌 표준 창구 (1순위 추천)** | **자체 운영 선호 / 중국 지사 접속 시** | **극소수 본사 출장자만 사용 시** |

---

## 3. `DuksanGlobal` 핵심 고도화 과제 (코드 · 보안 · UX)

방안 A 또는 방안 B를 채택해 `DuksanGlobal`을 진짜 글로벌 관문으로 만들기 위해 프로젝트에 추가해야 할 **5대 기능 설계**입니다.

### ① 통합 관문 강제화 (`Forward Auth` 게이트키퍼)
현재 [ARCHITECTURE.md](./ARCHITECTURE.md)에 적힌 *"사용자가 글로벌 포털을 거치지 않고도 서비스 URL에 직접 접근할 수 있음"* 문제를 해결합니다.
- 도메인을 서브도메인(또는 경로) 체계로 통일합니다:
  - `https://global.<덕산도메인>` ➔ `DuksanGlobal` (`192.168.200.63:3000`)
  - `https://portal.<덕산도메인>` ➔ `DUKSAN Portal` (`192.168.200.64:3000`)
  - `https://bi.<덕산도메인>` ➔ `DUKSAN BI` (`192.168.200.65:3000`)
  - `https://wms.<덕산도메인>` ➔ `Duksan WMS` (기존 `220.88.54.66:28080` 외부 포트는 닫고 내부 프록시로만 연결)
- [scripts/serve.mjs](./scripts/serve.mjs)에 `GET /api/auth/verify?service=portal|bi|wms` 내부 검증 API를 추가합니다.
- 리버스 프록시(Caddy `forward_auth` / Nginx `auth_request`)가 하위 도메인 요청마다 이 API를 먼저 확인하여, **`DuksanGlobal` 세션이 없거나 해당 서비스 권한이 `0`이면 하위 서버에 패킷조차 보내지 않고 글로벌 로그인 창으로 리다이렉트**합니다.

### ② 글로벌 보안 강화 (MFA + 국가별 권한 + 브루트포스 개편)

> [!WARNING]
> 전 세계 인터넷에서 ERP 아이디·비밀번호 1단계만으로 사내 업무망 진입을 허용하면 피싱이나 유출 비밀번호 공격에 매우 취약합니다. 해외 개방 전 반드시 **2차 인증(MFA)** 과 **국가 정책**을 함께 적용해야 합니다.

1. **TOTP 2차 인증 (Google / Microsoft Authenticator):**
   - 외부 SMS 비용이나 해외 문자 수신 지연 없이 전 세계 어디서나 오프라인으로도 동작하는 **TOTP 6자리 인증**을 [scripts/serve.mjs](./scripts/serve.mjs)에 내장합니다 (Node 기본 `node:crypto`만으로 외부 의존성 없이 구현 가능).
2. **사용자별 허용 국가 제어 (`dbo.DuksanBI_GlobalServiceAccess` 컬럼 확장):**
   - 기존 권한 테이블에 `allowedCountries` (예: `KR` = 국내 전용, `KR,VN,US` = 지정 국가만 허용, `*` = 전 세계 출장 허용) 및 `mfaEnabled` 컬럼을 추가하면, **해외 접속이 필요 없는 일반 사내 계정은 해외 IP에서 로그인이 시도될 때 원천 차단**할 수 있습니다.
3. **IP + 계정 복합 잠금 & 감사 로그:**
   - [scripts/serve.mjs](./scripts/serve.mjs)의 `userId` 단독 잠금을 **`클라이언트 공인 IP + userId` 복합 잠금 및 IP 단위 Rate Limit**으로 변경해 악의적인 계정 잠금(DoS)을 막습니다.
   - `dbo.DuksanBI_GlobalAccessLog` 테이블에 로그인 성공/실패 시각(UTC), 사용자 ID, 접속 국가, 공인 IP, 진입 서비스를 기록합니다.
4. **DB 최소 권한 분리:**
   - [scripts/serve.mjs](./scripts/serve.mjs)의 런타임 `CREATE TABLE` DDL 코드를 운영 분리 스크립트로 이관하고, `GLOBAL VM`의 DB 계정은 인증 SP 실행·권한 `SELECT`·감사 로그 `INSERT`만 가능하도록 제한합니다. (아울러 구버전 기준으로 작성된 [deploy/README_WINDOWS_DEPLOY.md](./deploy/README_WINDOWS_DEPLOY.md)의 `DB-Less` 설명도 현행화합니다.)

### ③ 하위 서비스 자동 로그인 (SSO 핸드오프)
- `DuksanGlobal`에서 이미 ERP 인증 + MFA를 마쳤는데 `DUKSAN Portal`이나 `DUKSAN BI`에서 또 로그인하는 불편을 없앱니다.
- 서비스 카드 클릭 시 `DuksanGlobal`이 **30초 유효 일회용 서명 티켓(HMAC/JWT Handoff Token)** 을 발급하여 전달하고, `DUKSAN Portal`과 `DUKSAN BI`가 이를 검증해 즉시 세션을 발급하도록 연동합니다 (`Duksan WMS`는 자체 인증 구조에 맞춰 단계적 연동).

### ④ 다국어(i18n) · 해외 시차 · 실시간 상태 안내 (`public/`)
- **다국어 전환 (`KO` / `EN` + 진출국 언어 확장):**
  - 현재 한국어로 고정된 [public/index.html](./public/index.html), [public/app.js](./public/app.js), API 오류 문구를 언어 팩(`ko`, `en`, 필요시 `vi`, `zh`, `ja`) 구조로 분리하고, 브라우저 언어 자동 감지 및 상단 언어 선택 스위치를 제공합니다.
- **KST(한국 본사 시각) ↔ 현지 시각 동시 표시 및 서비스 헬스체크:**
  - 해외 사용자가 접속 장애를 겪을 때 한국 본사 정기 점검 시간인지 즉시 인지할 수 있도록 헤더/안내 영역에 **한국 시간(KST)과 현지 시간**을 함께 표기하고, 각 서비스 카드에 서버 응답 상태(`정상 운영 중` / `점검 중`)를 실시간 표시합니다.

### ⑤ 해외 비ERP 계정 확장 (필요 시)
- 본사 임직원·주재원은 기존 영림원 ERP 계정(`DuksanBI_USER`)을 그대로 사용합니다.
- 만약 **영림원 ERP 사번이 없는 해외 현지 채용 직원이나 해외 파트너/바이어**도 접속해야 한다면, `DUKSAN Portal` 관리자 콘솔에서 발급하는 **글로벌 전용 외부 계정 테이블**을 병행 인증하도록 로그인 파이프라인을 확장할 수 있습니다.

---

## 4. 단계별 추진 로드맵

```mermaid
flowchart LR
    P1["1단계: 글로벌 망 개통 & 보호\n(1~2주)"] --> P2["2단계: 글로벌 보안 & 다국어 UX\n(2~3주)"] --> P3["3단계: SSO 통합 & 해외 계정 확장\n(3~4주)"]
```

| 단계 | 핵심 목표 | 주요 작업 내역 |
| :--- | :--- | :--- |
| **Phase 1**<br>글로벌 네트워크 개통 & 기본 보안 | 해외에서 사설 IP 시스템(`Portal`, `BI`, `WMS`)에 HTTPS로 안전하게 접속 가능 | • 공식 도메인(`global`, `portal`, `bi`, `wms`) 연결 및 Cloudflare Tunnel(또는 DMZ Caddy/Nginx) 구축<br>• `WMS (28080)` 평문 외부 노출 제거 및 HTTPS 리버스 프록시 통합<br>• `serve.mjs` Forward Auth(`/api/auth/verify`), IP 복합 브루트포스 방어, 운영 DB 최소권한 적용<br>• [WORK_PROGRESS.md](./WORK_PROGRESS.md)의 운영 LIVE 전환 항목(`192.168.200.63~65`, `DUKSAN` DB) 동시 완료 |
| **Phase 2**<br>해외 보안 고도화 & 다국어 UX | 해외 해킹 방어선 완비 및 외국인·해외 거점 사용성 확보 | • TOTP 2차 인증(MFA) 및 사용자별 허용 국가(`allowedCountries`) 제어 도입<br>• 접속 국가·IP 감사 로그(`DuksanBI_GlobalAccessLog`) 구축<br>• 한/영(및 주요 거점 언어) 다국어 UI, KST/현지 시간 표기, 하위 서비스 실시간 헬스체크 추가 |
| **Phase 3**<br>완전 통합(SSO) & 대상 확장 | 재로그인 없는 단일 창구 완성 및 해외 파트너/법인 확장 | • `DuksanGlobal` ↔ `DUKSAN Portal` / `DUKSAN BI` 일회용 토큰 기반 SSO 자동 로그인 연동<br>• ERP 미보유 해외 현지 직원·파트너용 글로벌 계정 발급/인증 체계 연동 |

---

## 5. 설계 확정을 위해 확인이 필요한 4가지 사항

구체적인 구현(코드 수정 및 인프라 설정 스크립트 작성)에 바로 착수하기 위해 아래 기준을 알려주시면 최적안으로 확정하겠습니다.

1. **접속 사용자 범위:** 본사 출장자·해외 주재원(**기존 영림원 ERP 계정 보유자**)만 접속하나요, 아니면 **해외 현지 직원·해외 거래처/바이어(ERP 계정 미보유자)** 도 접속해야 하나요?
2. **주요 접속 국가:** 접속해야 하는 나라들이 어디인가요? (특히 **중국 본토**가 포함되는지에 따라 네트워크 구성이 달라집니다.)
3. **공식 도메인 보유 여부:** 연결에 사용할 덕산 공식 도메인(예: `duksan.co.kr`, `duksan.kr` 등)이 준비되어 있나요?
4. **인프라 운영 선호도:** 사내 방화벽 포트 개방 없이 가는 **방안 A (Cloudflare Tunnel 기반)** 와 사내 방화벽 `443` 포트만 열어 자체 운영하는 **방안 B (온프레미스 리버스 프록시 기반)** 중 어느 쪽이 사내 전산 환경에 더 적합한가요?
