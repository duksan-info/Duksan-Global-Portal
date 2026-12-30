<# =============================================================================
   Duksan Global Portal Windows 운영서버 일상 업데이트 배포 스크립트 (02_deploy_prod_update.ps1)
   - origin/main 최신 코드 수신 -> 의존성 변경 시에만 npm ci -> 구문 검증 -> PM2 재기동 -> 헬스체크
   - 같은 서버(192.168.200.65)에서 실행 중인 DUKSAN Portal 프로세스(:3000~:3201)에는 일절 영향 없음
   - .env 및 data/(global-auth.sqlite, sso-rs256.key.json) 데이터 100% 보존

   실행 방법 (운영서버 C:\Duksan-Global-Portal):
     cd C:\Duksan-Global-Portal
     powershell -ExecutionPolicy Bypass -File .\deploy\02_deploy_prod_update.ps1
============================================================================= #>

& {
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $OutputEncoding = [System.Text.Encoding]::UTF8
    $ErrorActionPreference = "Stop"
    try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}

    $ProjectRoot = if ($PSScriptRoot) {
        Split-Path -Parent $PSScriptRoot
    } elseif (Test-Path ".\package.json") {
        (Get-Location).Path
    } elseif (Test-Path "C:\Duksan-Global-Portal\package.json") {
        "C:\Duksan-Global-Portal"
    } else {
        throw "Duksan-Global-Portal 폴더(C:\Duksan-Global-Portal)를 찾을 수 없습니다."
    }

    Set-Location $ProjectRoot
    $StartTime = Get-Date

    # [안전 장치] 개발 PC(DUKSANTEST1)에서 실수로 운영 PM2 배포를 실행하는 것 방지
    $EnvFile = Join-Path $ProjectRoot ".env"
    if (-not (Test-Path $EnvFile)) {
        throw "운영 .env 파일이 없습니다. 먼저 .\deploy\01_setup_windows_prod.ps1 를 실행해 초기 구축을 완료해 주세요."
    }
    $EnvRaw = Get-Content $EnvFile -Raw
    if ($EnvRaw -match "DUKSANTEST") {
        throw "[안전 차단] 개발 DB(DUKSANTEST) 환경이 감지되었습니다! 이 스크립트는 Windows 운영서버 전용입니다."
    }

    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host "  Duksan Global Portal 라이브 업데이트 배포 시작" -ForegroundColor Cyan
    Write-Host "  경로: $ProjectRoot" -ForegroundColor Cyan
    Write-Host "  시각: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Cyan

    # 1. 최신 코드 수신 (origin/main)
    Write-Host "[1/4] GitHub 원격 저장소(origin/main) 최신 변경사항 수신 중..." -ForegroundColor Cyan
    git fetch origin main
    if ($LASTEXITCODE -ne 0) { throw "git fetch origin main 실패" }
    git pull --ff-only origin main
    if ($LASTEXITCODE -ne 0) {
        throw "git pull --ff-only 실패 (운영서버 내 로컬 파일이 수동 수정되었는지 git status 로 확인해 주세요)"
    }

    # 2. package-lock.json 변경 시에만 npm ci 수행
    $LockFile = Join-Path $ProjectRoot "package-lock.json"
    $LockHashFile = Join-Path $ProjectRoot "node_modules\.duksan-global-lock.sha256"
    $CurrentHash = if (Test-Path $LockFile) { (Get-FileHash $LockFile -Algorithm SHA256).Hash } else { "" }
    $SavedHash = if (Test-Path $LockHashFile) { (Get-Content $LockHashFile -Raw).Trim() } else { "" }

    if (($CurrentHash -ne $SavedHash) -or (-not (Test-Path (Join-Path $ProjectRoot "node_modules\mssql\package.json")))) {
        Write-Host "[2/4] 패키지 변경 감지 - npm ci --omit=dev 동기화 중..." -ForegroundColor Yellow
        npm.cmd ci --omit=dev
        if ($LASTEXITCODE -ne 0) { throw "npm ci 패키지 업데이트 실패" }
        if ($CurrentHash) {
            Set-Content -Path $LockHashFile -Value $CurrentHash -Encoding ASCII -NoNewline
        }
    } else {
        Write-Host "[2/4] package-lock.json 변경 없음 - 패키지 설치 생략" -ForegroundColor Green
    }

    # 3. 재기동 전 JavaScript 구문 무결성 사전 검증
    Write-Host "[3/4] JavaScript 구문 무결성 검증(npm run check) 중..." -ForegroundColor Cyan
    npm.cmd run check
    if ($LASTEXITCODE -ne 0) { throw "구문 검증 실패로 재기동을 중단합니다." }

    # 4. PM2 프로세스 단독 재시작 및 헬스체크
    Write-Host "[4/4] PM2(duksan-global-portal :4173) 재시작 및 헬스체크 중..." -ForegroundColor Cyan
    pm2.cmd startOrRestart ecosystem.config.cjs --only "duksan-global-portal" --update-env
    if ($LASTEXITCODE -ne 0) { throw "PM2 재시작 실패" }

    $Healthy = $false
    for ($i = 1; $i -le 15; $i++) {
        Start-Sleep -Seconds 1
        try {
            $Res = Invoke-RestMethod -Uri "http://127.0.0.1:4173/api/auth/me" -TimeoutSec 3
            if ($null -ne $Res.authenticated) {
                $Healthy = $true
                Write-Host "      헬스체크 정상 응답 확인 (DB=$($Res.dbName), GoogleOAuth=$($Res.googleAuthEnabled))" -ForegroundColor Green
                break
            }
        } catch {}
    }
    if (-not $Healthy) {
        pm2.cmd logs duksan-global-portal --lines 30 --nostream
        throw "포트 4173 헬스체크에 실패했습니다. 위 PM2 로그를 확인해 주세요."
    }

    pm2.cmd save | Out-Null

    $ElapsedSec = [math]::Round(((Get-Date) - $StartTime).TotalSeconds, 1)
    Write-Host ""
    pm2.cmd status
    Write-Host "==========================================================" -ForegroundColor Green
    Write-Host "  Duksan Global Portal 라이브 업데이트 완료! (${ElapsedSec}초)" -ForegroundColor Green
    Write-Host "  - 접속 확인: http://192.168.200.65:4173" -ForegroundColor White
    Write-Host "==========================================================" -ForegroundColor Green
}
