# Naver Cloud Platform (NCP) 글로벌 관문 & 사내 방화벽 분리 배포 매뉴얼

> **[보류] 2026-12-24 기준 현재 구성이 아닙니다.** 65번 서버 한 대에서 두 포탈을 운영하기로 결정했습니다([전환 절차서](./CUTOVER_65_SINGLE_SERVER.md)). 현재 운영 서버 설치에는 이 문서를 사용하지 마세요.
> 다시 추진할 때는 먼저 서버 주소(63·64·65번)와 `DuksanBI_*` 명칭을 갱신하고, 하위 시스템의 SSO 수신부, HTTPS, 바이어 전용 화면을 준비해야 합니다. 덕산 포탈은 현재 ERP 계정만 받습니다.

본 매뉴얼은 **외부 로그인 및 SSO 관문(`DuksanGlobal v2.0`)은 Naver Cloud Platform(`KR` 한국 리전)** 에서 운영하고, **하위 업무 시스템(`DUKSAN Portal`, `DUKSAN BI`, `Duksan WMS`, `ERP DB`)은 덕산 사내 방화벽 내부**에서 안전하게 운영하는 표준 구축 절차를 안내합니다.

---

## 1. 공식 도메인 (`duksan.kr` / `duksan.co.kr`) DNS 구성표

중국 본토(GFW), 태국, 미주·유럽 어디서나 비표준 포트(`28080`, `3000`) 차단 없이 표준 `HTTPS(443)`로 접속되도록 **NCP Application Load Balancer (ALB) 공인 IP**로 DNS `A` 레코드를 연결합니다.

| 도메인 (`duksan.kr` 기준) | 연결 대상 | 역할 |
| :--- | :--- | :--- |
| **`global.duksan.kr`** | NCP ALB 공인 IP (`443`) | **글로벌 통합 로그인 창구 (KO · EN · ZH · TH 4개 국어)** 및 SSO 티켓 발급 IdP |
| **`portal.duksan.kr`** | NCP ALB 공인 IP (`443`) | Forward-Auth 검증 후 사내 `DUKSAN Portal (192.168.200.64:3000)` 중계 (+ 바이어 뷰) |
| **`bi.duksan.kr`** | NCP ALB 공인 IP (`443`) | Forward-Auth 검증 후 사내 `DUKSAN BI (192.168.200.65:3000)` 중계 |
| **`wms.duksan.kr`** | NCP ALB 공인 IP (`443`) | Forward-Auth 검증 후 사내 `Duksan WMS` 중계 *(기존 `220.88.54.66:28080` 외부 노출 폐쇄)* |

> `duksan.co.kr` 홈페이지의 `[글로벌 시스템 접속]` 버튼은 `https://global.duksan.kr`로 링크합니다.

---

## 2. 중국 본토(GFW) 및 태국 무장애 네트워크 체크리스트

1. **NCP 리전 및 프로토콜:**
   - NCP **`Korea (KR)` 리전** VPC에 구축합니다 (중국 ICP 비안 불필요, 한·중 해저케이블 `30~55ms`, 태국 `70~95ms`).
   - NCP ALB 리스너는 **`HTTPS (TCP 443, TLS 1.2 / 1.3, HTTP/2 활성화)`** 로 설정하고, 중국 ISP에서 패킷 드롭이 잦은 UDP QUIC 강제는 사용하지 않습니다.
2. **외부 차단 리소스 0개 유지:**
   - `DuksanGlobal` 정적 화면은 Google Fonts, Google reCAPTCHA, 외부 CDN을 일절 호출하지 않으므로 중국 본토 브라우저에서도 지연 없이 즉시 렌더링됩니다.
3. **NCP ACG (방화벽) 인바운드 규칙:**
   - **ALB 전용 ACG:** `0.0.0.0/0` → `TCP 80 (HTTPS 리다이렉트)`, `TCP 443` 허용
   - **Gateway VM 전용 ACG:** ALB 서브넷 → `TCP 3000`(또는 Nginx `8080`)만 허용, 관리자 고정 IP → `SSH(22)` 허용

---

## 3. 사내 방화벽 내부 커넥터 구축 (`192.168.200.63`)

사내 ERP DB 접속 문자열(`DATABASE_URL`)을 클라우드에 두지 않기 위해, 사내 `192.168.200.63` 서버에서 **`onprem-erp-connector.mjs`** 만 구동합니다.

1. **NCP VPC ↔ 사내 방화벽 연결 (택 1):**
   - **권장 1:** NCP **IPsec VPN** ↔ 덕산 사내 방화벽 Site-to-Site VPN 연결 (사내 방화벽 외부 인바운드 포트 개방 **0개**)
   - **권장 2:** 사내 `192.168.200.63`에서 NCP 서버로 나가는 아웃바운드 `mTLS / WireGuard` 전용 암호화 터널 구성
2. **사내 커넥터 `.env` 설정 (`192.168.200.63`):**
   ```env
   CONNECTOR_HOST=192.168.200.63
   CONNECTOR_PORT=4180
   ERP_CONNECTOR_SECRET="<NCP 게이트웨이와 공유하는 64자 랜덤 시크릿>"
   DATABASE_URL="sqlserver://<사내DB_IP>:<PORT>;database=DUKSAN;user=<최소권한계정>;password=<비밀번호>;encrypt=true;trustServerCertificate=true"
   ```
3. **사내 커넥터 기동:**
   ```powershell
   node scripts/onprem-erp-connector.mjs
   ```

---

## 4. Naver Cloud 게이트웨이 VM 구축 (`global.duksan.kr`)

1. **필수 런타임 설치 (Ubuntu 24.04 LTS 권장):**
   - **Node.js v22.5 이상 (v24 LTS 권장 — 내장 `node:sqlite` 사용)**, `git`, `pm2`, `nginx`
2. **NCP 게이트웨이 `.env` 설정 (사내 `DATABASE_URL` 없음!):**
   ```env
   NODE_ENV=production
   HOST=127.0.0.1
   PORT=3000

   ERP_CONNECTOR_URL="http://192.168.200.63:4180"
   ERP_CONNECTOR_SECRET="<사내 커넥터와 동일한 64자 랜덤 시크릿>"

   AUTH_SECRET="<운영 전용 64자 랜덤 시크릿>"
   SSO_ISSUER="https://global.duksan.kr"
   COOKIE_DOMAIN=".duksan.kr"

   PORTAL_URL="https://portal.duksan.kr"
   BI_URL="https://bi.duksan.kr"
   WMS_URL="https://wms.duksan.kr"
   ```
3. **해외 현지 직원 및 해외 바이어(비ERP 계정) 등록 예시:**
   ```bash
   # 중국 상하이 현지 직원 등록 (중국·한국 접속 허용)
   npm run user:manage -- upsert \
     --id cn.wang@duksan.kr \
     --name "Wang Lei (Shanghai)" \
     --type GLOBAL_STAFF \
     --country CN \
     --countries CN,KR \
     --portal 1 --bi 1 --wms 1 \
     --password "<초기비밀번호>"

   # 태국 방콕 거래처 바이어 등록 (ERP 거래처 코드 custSeq=10452 매핑 · 타 거래처 데이터 격리)
   npm run user:manage -- upsert \
     --id buyer@siamchem.co.th \
     --name "Siam Chemical Buyer" \
     --type PARTNER \
     --country TH \
     --cust-seq 10452 \
     --partner-name "Siam Chemical Co., Ltd." \
     --countries TH,KR \
     --portal 1 --bi 0 --wms 0 \
     --password "<초기비밀번호>"
   ```
4. **Nginx Forward-Auth 리버스 프록시 핵심 예시 (`portal.duksan.kr` 등 하위 시스템 보호):**
   ```nginx
   # global.duksan.kr 로그인 및 SSO 권한이 없는 사용자는 하위 서버에 패킷이 도달하기 전에 차단
   server {
       listen 8080;
       server_name portal.duksan.kr;

       location = /_duksan_auth_check {
           internal;
           proxy_pass http://127.0.0.1:3000/api/auth/verify?service=portal;
           proxy_pass_request_body off;
           proxy_set_header Content-Length "";
           proxy_set_header Cookie $http_cookie;
       }

       location / {
           auth_request /_duksan_auth_check;
           auth_request_set $duksan_user $upstream_http_x_duksan_user_id;
           auth_request_set $duksan_type $upstream_http_x_duksan_account_type;
           auth_request_set $duksan_cust $upstream_http_x_duksan_cust_seq;
           error_page 401 403 =302 https://global.duksan.kr/;

           proxy_set_header X-Duksan-User-Id $duksan_user;
           proxy_set_header X-Duksan-Account-Type $duksan_type;
           proxy_set_header X-Duksan-Cust-Seq $duksan_cust;
           proxy_pass http://192.168.200.64:3000; # VPN/터널 너머 사내 방화벽 내부 서버
       }
   }
   ```
