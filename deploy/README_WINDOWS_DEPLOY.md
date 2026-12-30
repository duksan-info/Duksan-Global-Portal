# Duksan Global Portal Windows 운영서버 무Git(ZIP) 배포 매뉴얼 (`192.168.200.65`)

본 문서는 운영서버(`192.168.200.65`)에 **Git을 설치하지 않고**, 개발 PC에서 생성한 배포용 `ZIP` 파일 복사만으로 구축 및 업데이트하는 표준 절차를 안내합니다.

### 운영(LIVE) 서버 포트 및 공존 구성
- **운영 서버 IP:** `192.168.200.65`
- **`DuksanGlobal` 포트:** **`4173`** (`http://192.168.200.65:4173`, 도메인 연결 시 `https://global.duksan.kr`)
- **`DUKSAN Portal` 포트 (기존 운영 유지):** `3000`(사용자), `3001`(관리자), `3100~3201`(Blue-Green 슬롯) — **상호 포트·쿠키·PM2 앱 충돌 0%**
- **운영 서버 필수 프로그램:** **Node.js v20 이상 LTS** (`Git` 설치 불필요, 최초 설치 ZIP에 `node_modules` 및 `SSO 서명키`까지 모두 포함)

---

## 1. 개발 PC에서 배포용 ZIP 생성 (`npm run pack:live`)

개발 PC(`E:\DuksanGlobal`)에서 아래 명령어 한 줄을 실행합니다.

```powershell
npm run pack:live
```

실행하면 `E:\DuksanGlobal\release\` 폴더(Git 커밋 제외 폴더)에 두 파일이 즉시 만들어집니다.
1. **`DuksanGlobal-Live-Full.zip` (~10 MB):** 최초 1회 서버 구축용 (`node_modules` + `DUKSAN Portal` 연동용 `SSO RS256 서명키` 내장 → 서버에서 `npm install`도 불필요)
2. **`DuksanGlobal-Live-Update.zip` (~50 KB):** 일상 코드·화면 수정 업데이트용 초경량 파일 (원격데스크톱 `Ctrl+C` → `Ctrl+V` 복사 즉시 완료)

---

## 2. 운영서버(`192.168.200.65`) 최초 1회 구축

1. 개발 PC의 `release\DuksanGlobal-Live-Full.zip`을 `65`번 서버로 복사하여 **`C:\DuksanGlobal`** 폴더에 압축을 풉니다.
2. 글로벌 인증 계정(`global_users`, `erp_security_profiles`, `access_audit_logs`)은 MSSQL `DuksanGlobal` DB(`220.88.54.76:21433`, 로그인 ID `DuksanGlobalPass`)에 중앙 저장되므로 별도 SQLite 파일 복사가 필요하지 않습니다.
3. 운영서버에서 **관리자 권한 PowerShell**을 열고 아래 명령어를 실행합니다.
   ```powershell
   cd C:\DuksanGlobal
   powershell -ExecutionPolicy Bypass -File .\deploy\01_setup_windows_prod.ps1
   ```
   - 첫 실행 시 `.env` 파일이 자동 생성되고 메모장이 열립니다. 운영 ERP DB(`DUKSAN`), 글로벌 인증 DB(`DuksanGlobal` / `DuksanGlobalPass`) 비밀번호와 `AUTH_SECRET`(32자 이상 난수)을 입력하고 저장합니다.
   - 같은 명령어를 한 번 더 실행하면 **SSO 서명키 자동 설치 → PM2(`duksan-global-portal :4173`) 단독 기동 → 헬스체크 → 방화벽(`TCP 4173`) 등록**까지 한 번에 완료됩니다.

---

## 3. 일상 코드·화면 업데이트 배포 (무Git 2단계)

1. 개발 PC에서 `npm run pack:live` 실행 후 생성된 초경량 **`release\DuksanGlobal-Live-Update.zip`** 파일을 복사하여, `65`번 서버의 **`C:\DuksanGlobal\` 폴더 안에 그대로 붙여넣습니다.** *(압축을 직접 풀 필요도 없습니다!)*
2. `65`번 서버 PowerShell에서 아래 명령어를 실행합니다.
   ```powershell
   cd C:\DuksanGlobal
   powershell -ExecutionPolicy Bypass -File .\deploy\02_deploy_prod_update.ps1
   ```
   - 스크립트가 폴더 안의 `DuksanGlobal-Live-Update.zip`을 자동 감지하여 **운영 `.env`와 `data\`(계정 DB·SSO 키)는 절대 건드리지 않고** 코드만 덮어쓴 뒤, 구문 검증 → `duksan-global-portal` 재시작 → 헬스체크까지 2초 만에 완료합니다. (적용된 ZIP은 `logs\applied-releases\`로 자동 백업 이동됩니다.)
