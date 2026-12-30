<# =============================================================================
   Duksan Global Portal Windows 운영서버 최초 1회 구축 스크립트 (01_setup_windows_prod.ps1)
   - 운영서버에 Git을 설치할 필요가 없습니다! (DuksanGlobal-Live-Full.zip 압축 해제 후 실행)
   - DUKSAN Portal 라이브 서버(192.168.200.65) 공존 운영 지원 (:4173 포트 사용, :3000~:3201 무간섭)
   - PM2에서 오직 'duksan-global-portal' 앱만 제어하므로 기존 'duksan-portal-*' 프로세스에 영향 0%

   실행 방법 (운영서버 관리자 권한 PowerShell):
     cd C:\DuksanGlobal
     powershell -ExecutionPolicy Bypass -File .\deploy\01_setup_windows_prod.ps1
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
    } elseif (Test-Path "C:\DuksanGlobal\package.json") {
        "C:\DuksanGlobal"
    } elseif (Test-Path "C:\Duksan-Global-Portal\package.json") {
        "C:\Duksan-Global-Portal"
    } else {
        throw "DuksanGlobal 폴더(C:\DuksanGlobal)를 찾을 수 없습니다. DuksanGlobal-Live-Full.zip 을 C:\DuksanGlobal 에 압축 해제한 뒤 실행해 주세요."
    }

    Set-Location $ProjectRoot

    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host "  Duksan Global Portal Windows 운영서버 초기 구축 (무Git 방식)" -ForegroundColor Cyan
    Write-Host "  경로: $ProjectRoot (포트: 4173)" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Cyan

    # 1. Node.js (>= 22.5.0, 내장 node:sqlite 필수) 확인 (Git 설치 불필요!)
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        throw "Node.js(v22.5.0 이상 LTS)가 설치되어 있지 않습니다. https://nodejs.org 에서 설치해 주세요."
    }
    $NodeVerRaw = (node -v).Trim().TrimStart('v')
    $VerParts = $NodeVerRaw.Split('.')
    $Major = [int]$VerParts[0]
    $Minor = if ($VerParts.Length -gt 1) { [int]$VerParts[1] } else { 0 }
    if (($Major -lt 22) -or ($Major -eq 22 -and $Minor -lt 5)) {
        throw "현재 Node.js 버전(v$NodeVerRaw)이 낮습니다. 내장 SQLite(node:sqlite) 지원을 위해 Node.js v22.5.0 이상(권장 v22 LTS 또는 v24)이 필요합니다."
    }
    Write-Host "[1/7] Node v$NodeVerRaw 확인 완료 (Git 설치 불필요)" -ForegroundColor Green

    # 2. data / logs 폴더 및 SSO RS256 서명키 자동 시드
    $DataDir = Join-Path $ProjectRoot "data"
    $LogsDir = Join-Path $ProjectRoot "logs"
    New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
    New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null

    $SsoKeyFile = Join-Path $DataDir "sso-rs256.key.json"
    $SeedKeyFile = Join-Path $ProjectRoot "deploy\.sso-rs256.key.seed.json"
    if (-not (Test-Path $SsoKeyFile) -and (Test-Path $SeedKeyFile)) {
        Copy-Item -Path $SeedKeyFile -Destination $SsoKeyFile -Force
        Write-Host "[2/7] DUKSAN Portal 호환 SSO RS256 서명키 자동 설치 완료" -ForegroundColor Green
    } elseif (Test-Path $SsoKeyFile) {
        Write-Host "[2/7] 기존 SSO RS256 서명키 확인 완료" -ForegroundColor Green
    } else {
        Write-Host "[알림] SSO 서명키 시드가 없어 최초 기동 시 신규 키가 생성됩니다." -ForegroundColor Yellow
    }
    if (Test-Path $SeedKeyFile) {
        Remove-Item -Path $SeedKeyFile -Force -ErrorAction SilentlyContinue
    }

    # 3. 운영 .env 파일 확인 및 안전 검증
    $EnvPath = Join-Path $ProjectRoot ".env"
    if (-not (Test-Path $EnvPath)) {
        $TemplatePath = if (Test-Path "$ProjectRoot\.env.production.example") {
            "$ProjectRoot\.env.production.example"
        } else {
            "$ProjectRoot\.env.example"
        }
        Copy-Item $TemplatePath $EnvPath
        Write-Host ""
        Write-Host "[필수 설정] .env 파일이 생성되었습니다: $EnvPath" -ForegroundColor Yellow
        Write-Host "  1) DATABASE_URL 의 <DB_PASSWORD> 를 실제 운영 DB(DUKSAN) 비밀번호로 수정" -ForegroundColor Yellow
        Write-Host "  2) AUTH_SECRET 을 32자 이상 운영 전용 시크릿 문자열로 수정" -ForegroundColor Yellow
        Write-Host "  저장 후 이 스크립트를 한 번 더 실행해 주세요." -ForegroundColor Yellow
        notepad $EnvPath
        return
    }

    $EnvRaw = Get-Content $EnvPath -Raw
    if ($EnvRaw -match "<DB_PASSWORD>" -or $EnvRaw -match "CHANGE_THIS_TO_A_STRONG") {
        throw ".env 파일에 아직 템플릿 기본값(<DB_PASSWORD> 또는 CHANGE_THIS_TO_A_STRONG...)이 남아 있습니다. 실제 운영 값으로 수정 후 다시 실행해 주세요."
    }
    Write-Host "[3/7] 운영 .env 설정 파일 확인 완료" -ForegroundColor Green

    # 4. PM2 확인 및 의존성 점검 (Full ZIP 번들 시 npm ci 생략)
    if (-not (Get-Command pm2.cmd -ErrorAction SilentlyContinue)) {
        Write-Host "[4/7] PM2 프로세스 매니저 전역 설치 중..." -ForegroundColor Cyan
        npm.cmd install -g pm2
        if ($LASTEXITCODE -ne 0) { throw "PM2 전역 설치 실패" }
    }

    try { pm2.cmd stop duksan-global-portal 2>$null | Out-Null; Start-Sleep -Seconds 1 } catch {}

    $Busy4173 = @(Get-NetTCPConnection -State Listen -LocalPort 4173 -ErrorAction SilentlyContinue)
    if ($Busy4173.Count -gt 0) {
        $Pid4173 = $Busy4173[0].OwningProcess
        $PName = (Get-Process -Id $Pid4173 -ErrorAction SilentlyContinue).ProcessName
        throw "포트 4173을 다른 프로세스($PName, PID $Pid4173)가 사용 중입니다. 종료 후 다시 실행해 주세요."
    }

    if (-not (Test-Path (Join-Path $ProjectRoot "node_modules\mssql\package.json"))) {
        Write-Host "[4/7] node_modules 미포함 패키지 감지 - npm ci --omit=dev 설치 중..." -ForegroundColor Cyan
        npm.cmd ci --omit=dev
        if ($LASTEXITCODE -ne 0) { throw "npm ci 패키지 설치 실패" }
    } else {
        Write-Host "[4/7] 번들 내장 node_modules 확인 완료 (별도 npm install 불필요)" -ForegroundColor Green
    }

    npm.cmd run check
    if ($LASTEXITCODE -ne 0) { throw "JavaScript 구문 무결성 검증(npm run check) 실패" }

    # 5. PM2 기동 (기존 duksan-portal-* 프로세스는 전혀 건드리지 않음)
    Write-Host "[5/7] PM2(duksan-global-portal :4173) 기동 중..." -ForegroundColor Cyan
    pm2.cmd startOrRestart ecosystem.config.cjs --only "duksan-global-portal" --update-env
    if ($LASTEXITCODE -ne 0) { throw "PM2 기동 실패" }

    # 6. 로컬 헬스체크 검증 (:4173)
    Write-Host "[6/7] 서비스 응답 헬스체크(http://127.0.0.1:4173/api/auth/me) 확인 중..." -ForegroundColor Cyan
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

    pm2.cmd save
    if ($LASTEXITCODE -ne 0) { throw "pm2 save 실패" }

    # 7. Windows 방화벽(4173) 및 부팅 자동 복구 스케줄러 등록
    $IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($IsAdmin) {
        Write-Host "[7/7] Windows 방화벽 인바운드(TCP 4173) 및 부팅 자동 시작 점검 중..." -ForegroundColor Cyan
        if (-not (Get-NetFirewallRule -DisplayName "Duksan Global Portal (4173)" -ErrorAction SilentlyContinue)) {
            New-NetFirewallRule -DisplayName "Duksan Global Portal (4173)" -Direction Inbound -Protocol TCP -LocalPort 4173 -Action Allow | Out-Null
        }

        $ExistingPortalTask = Get-ScheduledTask -TaskName "DUKSAN-Portal-PM2-Resurrect" -ErrorAction SilentlyContinue
        $ExistingGlobalTask = Get-ScheduledTask -TaskName "Duksan-Global-PM2-Resurrect" -ErrorAction SilentlyContinue
        if (-not $ExistingPortalTask -and -not $ExistingGlobalTask) {
            $Pm2Cmd = (Get-Command pm2.cmd -ErrorAction SilentlyContinue).Source
            if (-not $Pm2Cmd) { $Pm2Cmd = "pm2.cmd" }
            $Pm2Home = if ($env:PM2_HOME) { $env:PM2_HOME } else { Join-Path $env:USERPROFILE ".pm2" }
            $TaskUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
            $Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"set `"PM2_HOME=$Pm2Home`"&& `"$Pm2Cmd`" resurrect`"" -WorkingDirectory $ProjectRoot
            $Trigger = New-ScheduledTaskTrigger -AtStartup
            $Trigger.Delay = "PT30S"
            $TaskPrincipal = New-ScheduledTaskPrincipal -UserId $TaskUser -LogonType S4U -RunLevel Highest
            $TaskSettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
            Register-ScheduledTask -TaskName "Duksan-Global-PM2-Resurrect" -Action $Action -Trigger $Trigger -Principal $TaskPrincipal -Settings $TaskSettings -Force | Out-Null
        }
        Write-Host "[7/7] 방화벽(4173) 및 재부팅 자동 복구 구성 완료" -ForegroundColor Green
    } else {
        Write-Host "[참고] 관리자 권한 PowerShell이 아니므로 방화벽 규칙 자동 등록은 건너뛰었습니다." -ForegroundColor Yellow
    }

    Write-Host ""
    pm2.cmd status
    Write-Host "==========================================================" -ForegroundColor Green
    Write-Host "  Duksan Global Portal 초기 구축 및 기동 완료! (:4173)" -ForegroundColor Green
    Write-Host "  - 사내 접속 확인: http://192.168.200.65:4173" -ForegroundColor White
    Write-Host "==========================================================" -ForegroundColor Green
}
