# 덕산 서비스 사이트맵과 서버 구성

## 현재 구성 (2026-12-24 결정)

```mermaid
flowchart LR
    U["사내 / VPN 사용자"] --> G
    U --> P
    subgraph S65 ["192.168.200.65 (PM2 하나로 함께 운영)"]
        G["글로벌 포털 :4173"]
        P["덕산 포탈 :3000 사용자 / :3001 관리자"]
        B["DuksanBI (종료, 보관)"]
    end
    G -. "일회용 코드로 자동 로그인" .-> P
    G --> DB[("운영 DB DUKSAN")]
    P --> DB
    U --> W["Duksan WMS 220.88.54.66:28080"]
```

DuksanBI를 종료하고 65번 서버 한 대에서 두 포탈을 운영합니다. 절차는 [deploy/CUTOVER_65_SINGLE_SERVER.md](./deploy/CUTOVER_65_SINGLE_SERVER.md)에 있습니다. 서버 한 대에 장애가 나면 두 포탈이 함께 중단되므로, 이중화나 망 분리가 필요해지면 아래 분리안을 검토합니다.

> **아래 내용은 2026-12-07에 작성한 VM 분리 검토안이며 현재 구성과 다릅니다.** 글로벌 포털에 로그인이 추가되기 전 문서라 "정적 서버", "DB 접속 불필요", "글로벌 로그인 없음" 같은 설명도 지금과 맞지 않습니다.

---

# [참고] Hyper-V 분리 검토안

## 사용자 사이트맵

```mermaid
flowchart TB
    U[사용자 브라우저] --> G[덕산 글로벌 포털 · 독립 정적 서버]
    G -. 서비스 주소로 브라우저 이동 .-> P[덕산 포탈 로그인]
    G -. 서비스 주소로 브라우저 이동 .-> B[DUKSAN BI 로그인]
    G -. 서비스 주소로 브라우저 이동 .-> W[Duksan WMS 로그인]
    P --> PA[통합 업무 화면]
    B --> BA[분석 · 대시보드]
    W --> WA[입출고 · 재고 관리]
```

점선은 글로벌 서버가 업무 서버로 요청을 전달한다는 뜻이 아닙니다. 사용자의 브라우저가 새 주소로 직접 접속합니다. 사용자는 글로벌 포털을 거치지 않고도 서비스 URL에 직접 접근할 수 있으므로 인증과 권한 검사는 반드시 각 서비스에서 수행합니다. 현재 구현에는 글로벌 로그인 및 SSO가 없습니다.

## 권장 배치

```mermaid
flowchart TB
    U[사내 사용자 / 외부 사용자는 VPN·ZTNA] --> FW[방화벽 · 구간별 접근 정책]
    FW --> G[DMZ: GLOBAL VM · 정적 웹 · HTTPS]
    FW --> P[PORTAL 구간: PORTAL VM · HTTPS]
    FW --> B[BI 구간: BI VM · HTTPS]
    FW --> W[WMS 구간: WMS VM · HTTPS]
    P --> DBP[DB 구간: 포탈 DB]
    B --> DBB[DB 구간: BI 조회 계정 / 분석 데이터]
    W --> DBW[DB 구간: WMS DB]
    A[관리자 전용 단말 / 관리 VPN] --> M[관리 VLAN · Hyper-V 호스트]
```

VM을 나누는 것만으로 네트워크 접근이 차단되지는 않습니다. 구간별 VLAN과 방화벽 정책을 함께 구성하세요. 가능하면 포탈·BI·WMS도 서로 다른 VLAN으로 분리하고, 초기에는 같은 업무 VLAN을 사용하더라도 호스트 방화벽으로 서비스 간 통신을 제한합니다. GLOBAL VM은 업무 DB 접속 권한이 필요 없습니다.

| VM | 초기 검토용 자원 | 역할 |
| --- | --- | --- |
| GLOBAL | 2 vCPU / RAM 2–4GB | 정적 웹 화면만 제공 |
| PORTAL | 4 vCPU / RAM 8GB | 기존 Next.js 통합 업무 포탈 |
| BI | 4 vCPU / RAM 8GB 이상 | 독립 분석 앱, 실제 규모에 따라 산정 |
| WMS | 4 vCPU / RAM 8GB | 기존 WMS 프런트·백엔드 |
| DB | 기존 DB 서버 활용 또는 별도 산정 | 데이터 크기·동시 사용자·SQL 라이선스 기준 |

위 값은 성능 보장이 아닌 시작 견적입니다. 부하 테스트로 조정하고 Hyper-V 호스트 OS용 메모리와 저장소 여유를 남깁니다. Windows GUI 게스트는 OS 자체 요구량도 반영합니다. 초기에는 한 호스트에서 VM을 분리할 수 있지만 호스트 장애는 전체 서비스에 영향을 줍니다. 중요한 서비스는 두 번째 호스트 및 복구 계획을 마련하세요.

## Hyper-V 설정 순서

1. 호스트에는 Hyper-V와 관리 도구만 설치하고 업무 웹·DB를 직접 설치하지 않습니다. 관리 NIC/VLAN은 사용자·DMZ 구간과 분리합니다.
2. VLAN을 지원하는 물리 스위치·방화벽과 External vSwitch를 구성합니다. 각 VM 가상 NIC에 해당 VLAN을 배정하고 구간 간 통신은 방화벽을 통과하게 설계합니다. 관리 연결을 잃지 않도록 콘솔 접근을 확보한 상태에서 변경합니다.
3. Generation 2 VM을 생성하고 게스트 OS에 맞는 Secure Boot를 사용합니다. 서비스별 OS 업데이트, 서비스 계정, 배포 권한을 분리합니다.
4. DNS 이름을 각 서비스의 지정 IP 또는 리버스 프록시로 연결하고 HTTPS 인증서를 설치합니다. 서비스 URL 이동에는 CORS를 열 필요가 없습니다.
5. 기본 차단 정책에서 필요한 통신만 허용합니다. 사용자→웹 HTTPS 443, 앱→해당 DB의 실제 설정 포트, 관리자→관리 포트만 허용합니다. SQL Server가 기본 포트를 쓰는 경우 1433이지만 실제 인스턴스 설정을 확인합니다. RDP·SSH·DB 포트를 인터넷에 직접 공개하지 않습니다.
6. 인증 쿠키는 서비스 호스트별로 제한하고 `.회사도메인` 전체 공유를 피합니다. 서비스별 비밀 키와 최소 권한 DB 계정을 사용합니다. BI는 가능하면 읽기 전용 계정이나 별도 분석 데이터에 접근합니다.
7. 백업은 호스트 외부에도 보관하고 복구 시험을 합니다. 체크포인트만으로 백업을 대체하지 않습니다. OS·앱 업데이트, 인증 실패, 관리자 작업, 웹 접근 로그를 점검합니다.

External 스위치는 물리 네트워크와 연결합니다. Internal은 같은 호스트의 VM과 호스트 사이, Private은 같은 호스트의 VM 사이만 연결합니다. Private 스위치만 사용하면 일반 사내 사용자가 접속할 수 없으므로 라우팅/방화벽 VM 같은 별도 경로가 필요합니다. 운영 업무망에 단순히 기본 스위치/NAT를 사용하는 구성보다 명시적인 VLAN/방화벽 설계를 권장합니다.

## 단계별 전환

1. 기존 DuksanBI의 미커밋 변경 보존 및 복제 기준 커밋 확정.
2. `DUKSAN-Portal` 저장소 복제, 포탈 브랜드 변경, 테스트 DB 및 신규 비밀 키로 검증.
3. 별도 BI의 기능 범위와 주소 결정. 기존 포탈을 곧바로 독립 BI라고 간주하지 않음.
4. GLOBAL VM에 이 프로젝트의 `public` 배포, 실제 3개 URL 등록.
5. 허용된 사내/VPN 사용자 접속, 비인가 사용자 차단, 서비스 간 DB 격리, 백업 복구 확인 후 DNS 전환.

## 참고 자료

Microsoft 공식 문서 확인 기준: 2026-12-07.

- [Hyper-V 보안 계획](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/plan/plan-hyper-v-security-in-windows-server)
- [Hyper-V 네트워크 계획](https://learn.microsoft.com/windows-server/virtualization/hyper-v/plan/plan-hyper-v-networking-in-windows-server)
- [Hyper-V VLAN 구성](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/deploy/configure-virtual-local-area-networks-for-hyper-v)

위 구성도와 자원 수치는 덕산의 요청을 바탕으로 한 설계 제안이며 Microsoft 문서의 고정 요구 사양은 아닙니다.
