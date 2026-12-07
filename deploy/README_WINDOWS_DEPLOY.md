# Duksan Global Portal Windows 운영서버 배포 매뉴얼 (`192.168.200.63`)

본 문서는 **덕산 글로벌 포털(`Duksan-Global-Portal`)**을 Windows 운영서버(`192.168.200.63`, Hyper-V `GLOBAL VM`)에 구축·업데이트하는 표준 절차를 안내합니다.  
기존 `DUKSAN-Portal`([deploy/README_WINDOWS_DEPLOY.md](https://github.com/duksan-info/DUKSAN-Portal))의 PM2 기반 Windows 운영 표준을 준수합니다.

### 운영(LIVE) 서버 접속 정보
- **운영 서버 IP:** `192.168.200.63` (Hyper-V `GLOBAL VM`)
- **기본 접속 주소 (PM2 기본 포트 3000 기준):** `http://192.168.200.63:3000` *(포트 `80` 운영 시 `ecosystem.config.cjs`의 `PORT`를 `"80"`으로 변경)*
- **Git 저장소:** `https://github.com/duksan-info/Duksan-Global-Portal.git`

---

## 1. 운영 원칙

1. **DB 무접속(DB-Less) 격리**
   - 본 서버는 정적 진입 화면만 제공하며 DB 연결 정보(`.env`), 계정 정보, 토큰을 일절 보관하지 않습니다.
   - 방화벽에서 업무 DB 서버(`220.88.54.76:21433`)로의 아웃바운드 접속을 차단하는 것을 권장합니다.
2. **외부 의존성 0개**
   - `npm install` 없이 Node.js 기본 모듈만으로 실행되며, IIS 또는 Nginx 정적 호스팅으로도 그대로 전환할 수 있습니다.

---

## 2. Windows 운영서버 최초 1회 구축 (Node + PM2 방식)

### 사전 준비물
1. **Node.js LTS (v20 이상)**
2. **Git for Windows**

### 설치 명령어 (관리자 권한 PowerShell)
```powershell
# 1. 저장소 복제
cd C:\
git clone https://github.com/duksan-info/Duksan-Global-Portal.git
cd C:\Duksan-Global-Portal

# 2. PM2 전역 설치 (미설치 시)
npm.cmd install -g pm2

# 3. 서비스 기동 및 저장 (기본 포트 3000 / 80 포트 사용 시 ecosystem.config.cjs 수정)
pm2.cmd start ecosystem.config.cjs
pm2.cmd save

# 4. Windows 방화벽 인바운드 허용 (포트 3000 예시)
New-NetFirewallRule -DisplayName "Duksan Global Portal (3000)" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow
```

> **IIS / Nginx 사용 시:** `C:\Duksan-Global-Portal\public` 폴더를 웹 사이트 루트로 지정하고 기본 문서를 `index.html`로 설정하면 Node/PM2 없이도 운영할 수 있습니다.

---

## 3. 일상 업데이트 반영 (URL 변경 또는 화면 수정 시)

```powershell
cd C:\Duksan-Global-Portal
git pull origin main
pm2.cmd restart duksan-global-portal --update-env
```

---

## 4. 서비스 URL 설정 파일 (`public/config.js`)

```javascript
window.DUKSAN_CONFIG = {
  portal: "http://192.168.200.64:3000",
  bi: "",
  wms: "http://220.88.54.66:28080/"
};
```

- `bi` 주소가 확정되면 해당 값만 입력 후 커밋·배포하면 **DUKSAN BI 접속** 버튼이 자동 활성화됩니다.
- 향후 사내 HTTPS 인증서/도메인 도입 시 `https://...` 주소로 교체하면 동일하게 동작합니다.
