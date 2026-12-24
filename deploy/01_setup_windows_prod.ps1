<# =============================================================================
   Duksan Global Portal 설치·업데이트 스크립트 (192.168.200.65 통합 서버)
   - 최초 설치와 이후 업데이트에 모두 사용합니다. 여러 번 실행해도 안전합니다.
   - 글로벌 포털(duksan-global-portal)만 시작/재시작하며 덕산 포탈은 건드리지 않습니다.
   - DUKSAN-Portal 의 deploy\01_setup_windows_prod.ps1 을 먼저 실행한 뒤 사용하세요.
     (PM2 설치와 재부팅 자동 시작 작업을 그쪽에서 등록합니다)

   실행 방법 (덕산 포탈을 설치한 것과 같은 Windows 계정, 관리자 권한 PowerShell):
     cd C:\Duksan-Global-Portal
     powershell -ExecutionPolicy Bypass -File .\deploy\01_setup_windows_prod.ps1
============================================================================= #>

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot
$AppName = "duksan-global-portal"

Write-Host "=== Duksan Global Portal 설치/업데이트 ($ProjectRoot) ===" -ForegroundColor Cyan

# 1. 실행 환경 확인
$Principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $Principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "관리자 권한 PowerShell에서 실행해 주세요."
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node.js 24 LTS를 먼저 설치해 주세요. (22.13 이상 필요)" }
if (-not (Get-Command pm2.cmd -ErrorAction SilentlyContinue)) {
    throw "PM2가 없습니다. DUKSAN-Portal의 deploy\01_setup_windows_prod.ps1을 같은 계정으로 먼저 실행해 주세요."
}
Write-Host "[1/5] Node $(node -v) / PM2 확인 완료" -ForegroundColor Green

# 2. .env 확인 (없으면 템플릿 복사 + 전용 AUTH_SECRET 자동 생성)
$EnvFile = Join-Path $ProjectRoot ".env"
if (-not (Test-Path $EnvFile)) {
    $Secret = (node -e "process.stdout.write(require('crypto').randomBytes(48).toString('base64url'))")
    $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $Template = [System.IO.File]::ReadAllText((Join-Path $ProjectRoot ".env.example"), $Utf8NoBom)
    $Template = $Template -replace '(?m)^AUTH_SECRET=.*$', "AUTH_SECRET=`"$Secret`""
    $Template = $Template -replace '(?m)^PORTAL_URL=.*$', 'PORTAL_URL="http://192.168.200.65:3000"'
    $Template = $Template -replace 'database=DUKSANTEST1', 'database=DUKSAN'
    [System.IO.File]::WriteAllText($EnvFile, $Template, $Utf8NoBom)
    Write-Host "[주의] .env를 만들었습니다. DATABASE_URL에 운영 DB 접속정보를 입력하고 저장한 뒤 이 스크립트를 다시 실행하세요." -ForegroundColor Yellow
    Write-Host "       (AUTH_SECRET은 글로벌 포털 전용 값으로 자동 생성했습니다. 덕산 포탈 값으로 바꾸지 마세요.)" -ForegroundColor Yellow
    notepad $EnvFile
    return
}
Write-Host "[2/5] .env 확인 완료" -ForegroundColor Green

# 3. 의존성 설치, 덕산 포탈과 SSO 연결, 사전 점검 (포트 충돌, 비밀키, 주소, DB 일치)
npm.cmd install "--omit=dev" --no-package-lock --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "패키지 설치 실패" }
node .\scripts\link-sso.mjs
if ($LASTEXITCODE -ne 0) { throw "SSO 연결 설정 실패. 덕산 포탈(C:\DUKSAN-Portal)을 먼저 설치했는지 확인하세요." }
node .\scripts\preflight.mjs
if ($LASTEXITCODE -ne 0) { throw "사전 점검에서 오류가 발견되어 중단했습니다. 위 [오류] 항목을 수정하고 다시 실행하세요. (기존 서비스는 그대로 유지됩니다)" }
Write-Host "[3/5] 패키지 설치 및 사전 점검 완료" -ForegroundColor Green

# 4. 기동 및 응답 확인
pm2.cmd startOrRestart ecosystem.config.cjs --update-env
if ($LASTEXITCODE -ne 0) { throw "PM2 기동 실패" }
$Port = [int](node .\scripts\preflight.mjs --print-port)
$Healthy = $false
foreach ($i in 1..20) {
    Start-Sleep -Milliseconds 500
    try {
        $Res = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/auth/me" -UseBasicParsing -TimeoutSec 3
        if ($Res.StatusCode -eq 200) { $Healthy = $true; break }
    } catch {}
}
if (-not $Healthy) { throw "글로벌 포털이 응답하지 않습니다. logs\global-portal-error.log를 확인하세요. (pm2 save는 하지 않았습니다)" }
pm2.cmd save
if ($LASTEXITCODE -ne 0) { throw "pm2 save 실패" }
Write-Host "[4/5] 기동 및 응답 확인 완료 (:$Port)" -ForegroundColor Green

# 5. 방화벽 및 재부팅 자동 시작 확인
$RuleName = "Duksan Global Portal ($Port)"
if (-not (Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $RuleName -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow | Out-Null
}
if (Get-ScheduledTask -TaskName "DUKSAN_Portal_PM2_AutoResurrect" -ErrorAction SilentlyContinue) {
    Write-Host "[5/5] 방화벽 등록 완료, 재부팅 자동 시작 작업 확인 완료" -ForegroundColor Green
} else {
    Write-Host "[5/5] 방화벽 등록 완료. [주의] 재부팅 자동 시작 작업이 없습니다. DUKSAN-Portal의 deploy\01_setup_windows_prod.ps1을 관리자 권한으로 실행하세요." -ForegroundColor Yellow
}

pm2.cmd status
Write-Host "완료: http://192.168.200.65:$Port" -ForegroundColor Green
