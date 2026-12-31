<# =============================================================================
   Duksan Global Portal Windows 운영서버 무Git 일상 업데이트 스크립트 (02_deploy_prod_update.ps1)
   - 운영서버에 Git이 없어도 동작합니다!
   - C:\DuksanGlobal 폴더 안에 복사해 둔 DuksanGlobal-Live-Update.zip (또는 Full.zip)을
     자동 감지하여 압축 해제 반영하거나, 이미 수동 덮어쓰기된 코드를 검증 후 PM2 재시작합니다.
   - 운영서버의 .env 설정은 100% 안전하게 보존됩니다. (인증 데이터 및 SSO 서명키는 MSSQL DB 중앙 보관)
   - 같은 서버(192.168.200.65)의 DUKSAN Portal 프로세스(:3000~:3201)에는 일절 영향이 없습니다.

   실행 방법 (운영서버 C:\DuksanGlobal):
     1) 개발 PC의 release\DuksanGlobal-Live-Update.zip 을 C:\DuksanGlobal\ 에 붙여넣기
     2) powershell -ExecutionPolicy Bypass -File .\deploy\02_deploy_prod_update.ps1
============================================================================= #>

param(
    [string]$ZipPath = ""
)

& {
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $OutputEncoding = [System.Text.Encoding]::UTF8
    $ErrorActionPreference = "Stop"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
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
        throw "DuksanGlobal 폴더(C:\DuksanGlobal)를 찾을 수 없습니다."
    }

    Set-Location $ProjectRoot
    $StartTime = Get-Date

    # [안전 장치] 개발 PC(DUKSANTEST1 / DuksanGlobalDev)에서 실수로 실행하는 것 방지
    $EnvFile = Join-Path $ProjectRoot ".env"
    if (-not (Test-Path $EnvFile)) {
        throw "운영 .env 파일이 없습니다. 먼저 .\deploy\01_setup_windows_prod.ps1 를 실행해 초기 구축을 완료해 주세요."
    }
    $EnvRaw = Get-Content $EnvFile -Raw
    $EnvActiveLines = ($EnvRaw -split "`r?`n" | Where-Object { $_ -notmatch "^\s*#" }) -join "`n"
    if ($EnvActiveLines -match "(?i)database\s*=\s*(DUKSANTEST|DuksanGlobalDev)") {
        throw "[안전 차단] 개발 DB(DUKSANTEST / DuksanGlobalDev) 환경이 감지되었습니다! 운영 .env 의 DATABASE_URL / GLOBAL_DATABASE_URL 값을 운영 DB(DUKSAN / DuksanGlobal)로 변경해 주세요."
    }
    if ($EnvActiveLines -notmatch "(?m)^\s*GLOBAL_DATABASE_URL\s*=") {
        throw "[필수 환경변수 누락] 운영 .env 파일에 GLOBAL_DATABASE_URL 설정이 없습니다. .env.production.example 을 참고해 GLOBAL_DATABASE_URL(database=DuksanGlobal;user=DuksanGlobalPass;...)을 추가한 뒤 다시 실행해 주세요."
    }

    # 기존 PORT=4173 설정이 남아 있으면 PORT=4000 으로 자동 마이그레이션
    if ($EnvRaw -match "(?m)^\s*PORT\s*=\s*4173\s*$") {
        $UpdatedEnv = [regex]::Replace($EnvRaw, "(?m)^\s*PORT\s*=\s*4173\s*$", "PORT=4000")
        [System.IO.File]::WriteAllText($EnvFile, $UpdatedEnv, (New-Object System.Text.UTF8Encoding($false)))
        Write-Host "[알림] 운영 .env 의 PORT 설정을 4173 -> 4000 으로 자동 업데이트했습니다." -ForegroundColor Yellow
    }

    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host "  Duksan Global Portal 라이브 업데이트 배포 시작 (무Git 방식)" -ForegroundColor Cyan
    Write-Host "  경로: $ProjectRoot" -ForegroundColor Cyan
    Write-Host "  시각: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Cyan

    # 1. 배포 ZIP 파일 자동 감지 및 안전 덮어쓰기 (.env, data/ 보호)
    $ResolvedZip = $null
    if ($ZipPath -and (Test-Path $ZipPath)) {
        $ResolvedZip = (Resolve-Path $ZipPath).Path
    } else {
        $Candidates = @(
            (Join-Path $ProjectRoot "DuksanGlobal-Live-Update.zip"),
            (Join-Path $ProjectRoot "DuksanGlobal-Live-Full.zip")
        )
        foreach ($Cand in $Candidates) {
            if (Test-Path $Cand) {
                $ResolvedZip = $Cand
                break
            }
        }
    }

    if ($ResolvedZip) {
        Write-Host "[1/3] 배포 패키지 감지됨: $(Split-Path -Leaf $ResolvedZip) -> 안전 압축 해제 중..." -ForegroundColor Cyan
        $ExtractTmp = Join-Path $env:TEMP ("duksan-global-upd-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
        New-Item -ItemType Directory -Force -Path $ExtractTmp | Out-Null
        try {
            [System.IO.Compression.ZipFile]::ExtractToDirectory($ResolvedZip, $ExtractTmp)

            # .env 및 data/ 폴더는 절대 건드리지 않고 허용된 디렉터리·파일만 정확히 제자리에 덮어쓰기
            # (PowerShell Copy-Item의 기존 폴더 내부 중첩 복사 public\public 버그 방지를 위해 robocopy 사용)
            $SafeDirsMir = @("public", "scripts")
            foreach ($DirName in $SafeDirsMir) {
                $SrcDir = Join-Path $ExtractTmp $DirName
                if (Test-Path $SrcDir) {
                    $DstDir = Join-Path $ProjectRoot $DirName
                    $null = robocopy $SrcDir $DstDir /MIR /NFL /NDL /NJH /NJS /NC /NS /NP
                    if ($LASTEXITCODE -ge 8) { throw "$DirName 폴더 동기화 실패 (robocopy exit $LASTEXITCODE)" }
                }
            }

            $SafeDirsCopy = @("deploy", "node_modules")
            foreach ($DirName in $SafeDirsCopy) {
                $SrcDir = Join-Path $ExtractTmp $DirName
                if (Test-Path $SrcDir) {
                    $DstDir = Join-Path $ProjectRoot $DirName
                    $null = robocopy $SrcDir $DstDir /E /NFL /NDL /NJH /NJS /NC /NS /NP
                    if ($LASTEXITCODE -ge 8) { throw "$DirName 폴더 복사 실패 (robocopy exit $LASTEXITCODE)" }
                }
            }

            $SafeFiles = @("ecosystem.config.cjs", "package.json", "package-lock.json", ".env.production.example", ".env.example")
            foreach ($FileName in $SafeFiles) {
                $SrcFile = Join-Path $ExtractTmp $FileName
                if (Test-Path $SrcFile) {
                    Copy-Item -Path $SrcFile -Destination (Join-Path $ProjectRoot $FileName) -Force
                }
            }

            # 이전 버전 Copy-Item으로 중첩 생성되었을 수 있는 폴더 자동 정리
            foreach ($Nested in @("public\public", "scripts\scripts", "deploy\deploy")) {
                $NestedPath = Join-Path $ProjectRoot $Nested
                if (Test-Path $NestedPath) { Remove-Item $NestedPath -Recurse -Force -ErrorAction SilentlyContinue }
            }

            # 적용 완료된 ZIP은 logs\applied-releases\ 로 백업 이동 (다음 실행 시 중복 압축해제 방지)
            $HistoryDir = Join-Path $ProjectRoot "logs\applied-releases"
            New-Item -ItemType Directory -Force -Path $HistoryDir | Out-Null
            $Stamp = Get-Date -Format "yyyyMMdd-HHmmss"
            $ArchivedName = "$Stamp-" + (Split-Path -Leaf $ResolvedZip)
            Move-Item -Path $ResolvedZip -Destination (Join-Path $HistoryDir $ArchivedName) -Force
            Write-Host "      패키지 반영 완료 (.env 및 data/ 보존됨, 원본 ZIP -> logs\applied-releases\$ArchivedName)" -ForegroundColor Green
        } finally {
            Remove-Item -Path $ExtractTmp -Recurse -Force -ErrorAction SilentlyContinue
        }
    } else {
        Write-Host "[1/3] 새 ZIP 파일 없음 -> 현재 폴더에 반영된 코드로 재기동을 진행합니다." -ForegroundColor Yellow
    }

    # 2. 재기동 전 JavaScript 구문 무결성 사전 검증
    Write-Host "[2/3] JavaScript 구문 무결성 검증(npm run check) 중..." -ForegroundColor Cyan
    npm.cmd run check
    if ($LASTEXITCODE -ne 0) { throw "구문 검증 실패로 재기동을 중단합니다." }

    # 3. PM2 프로세스 단독 재시작 및 헬스체크
    Write-Host "[3/3] PM2(duksan-global-portal :4000) 재시작 및 헬스체크 중..." -ForegroundColor Cyan
    pm2.cmd startOrRestart ecosystem.config.cjs --only "duksan-global-portal" --update-env
    if ($LASTEXITCODE -ne 0) { throw "PM2 재시작 실패" }

    $Healthy = $false
    for ($i = 1; $i -le 15; $i++) {
        Start-Sleep -Seconds 1
        try {
            $Res = Invoke-RestMethod -Uri "http://127.0.0.1:4000/api/auth/me" -TimeoutSec 3
            if ($null -ne $Res.authenticated) {
                $Healthy = $true
                Write-Host "      헬스체크 정상 응답 확인 (DB=$($Res.dbName), GoogleOAuth=$($Res.googleAuthEnabled))" -ForegroundColor Green
                break
            }
        } catch {}
    }
    if (-not $Healthy) {
        pm2.cmd logs duksan-global-portal --lines 30 --nostream
        throw "포트 4000 헬스체크에 실패했습니다. 위 PM2 로그를 확인해 주세요."
    }

    # 관리자 권한 실행 시 Windows 방화벽 인바운드(TCP 4000) 자동 등록
    $IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($IsAdmin) {
        if (-not (Get-NetFirewallRule -DisplayName "Duksan Global Portal (4000)" -ErrorAction SilentlyContinue)) {
            New-NetFirewallRule -DisplayName "Duksan Global Portal (4000)" -Direction Inbound -Protocol TCP -LocalPort 4000 -Action Allow | Out-Null
            Write-Host "      Windows 방화벽 인바운드 규칙(TCP 4000) 자동 등록 완료" -ForegroundColor Green
        }
    } elseif (-not (Get-NetFirewallRule -DisplayName "Duksan Global Portal (4000)" -ErrorAction SilentlyContinue)) {
        Write-Host "[참고] Windows 방화벽에 TCP 4000 인바운드 규칙이 아직 없습니다. 외부 PC 접속 시 관리자 PowerShell에서 아래 명령을 1회 실행하세요:" -ForegroundColor Yellow
        Write-Host '      New-NetFirewallRule -DisplayName "Duksan Global Portal (4000)" -Direction Inbound -Protocol TCP -LocalPort 4000 -Action Allow' -ForegroundColor Yellow
    }

    pm2.cmd save | Out-Null

    $ElapsedSec = [math]::Round(((Get-Date) - $StartTime).TotalSeconds, 1)
    Write-Host ""
    pm2.cmd status
    Write-Host "==========================================================" -ForegroundColor Green
    Write-Host "  Duksan Global Portal 라이브 업데이트 완료! (${ElapsedSec}초)" -ForegroundColor Green
    Write-Host "  - 접속 확인: http://192.168.200.65:4000" -ForegroundColor White
    Write-Host "==========================================================" -ForegroundColor Green
}
