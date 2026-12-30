<# =============================================================================
   Duksan Global Portal 개발 PC 전용 무Git 라이브 배포 패키지 생성기 (00_pack_live_release.ps1)
   - 운영서버(192.168.200.65)에 Git을 설치하지 않고 ZIP 복사만으로 배포하기 위한 스크립트입니다.
   - 실행 시 release\ 폴더(Git 추적 제외)에 아래 2개 파일을 자동 생성합니다:
     1) DuksanGlobal-Live-Full.zip   : 최초 1회 서버 구축용 (node_modules + SSO 서명키 시드 포함, npm install 불필요)
     2) DuksanGlobal-Live-Update.zip : 일상 코드/화면 업데이트용 (~50KB 초경량, RDP 복사·붙여넣기 즉시 반영)
   - 운영서버의 .env 및 data\global-auth.sqlite 가 덮어써지지 않도록 패키지에서 자동 제외됩니다.

   실행 방법 (개발 PC E:\DuksanGlobal):
     npm run pack:live
     또는: powershell -ExecutionPolicy Bypass -File .\deploy\00_pack_live_release.ps1
============================================================================= #>

& {
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $OutputEncoding = [System.Text.Encoding]::UTF8
    $ErrorActionPreference = "Stop"
    Add-Type -AssemblyName System.IO.Compression.FileSystem

    $ProjectRoot = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { (Get-Location).Path }
    Set-Location $ProjectRoot

    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host "  Duksan Global Portal 무Git 라이브 배포 ZIP 패키징 시작" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Cyan

    # 1. 패키징 전 구문 무결성 검증
    Write-Host "[1/4] JavaScript 구문 무결성 검증(npm run check) 중..." -ForegroundColor Cyan
    node --check ecosystem.config.cjs
    if ($LASTEXITCODE -ne 0) { throw "ecosystem.config.cjs 구문 오류" }
    npm.cmd run check
    if ($LASTEXITCODE -ne 0) { throw "JavaScript 구문 검증 실패" }

    $ReleaseDir = Join-Path $ProjectRoot "release"
    New-Item -ItemType Directory -Force -Path $ReleaseDir | Out-Null

    $TempBase = Join-Path $env:TEMP ("duksan-global-pack-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
    $StageUpdate = Join-Path $TempBase "update"
    $StageFull = Join-Path $TempBase "full"
    New-Item -ItemType Directory -Force -Path $StageUpdate | Out-Null
    New-Item -ItemType Directory -Force -Path $StageFull | Out-Null

    try {
        # 2. 공통 코드 파일 스테이징 (.env, .git, data/global-auth.sqlite 절대 제외!)
        Write-Host "[2/4] 배포 대상 코드 및 스크립트 수집 중 (.env / 계정 DB 제외)..." -ForegroundColor Cyan
        $IncludeDirs = @("public", "scripts", "deploy")
        $IncludeFiles = @("ecosystem.config.cjs", "package.json", "package-lock.json", ".env.production.example", ".env.example")

        foreach ($Stage in @($StageUpdate, $StageFull)) {
            foreach ($DirName in $IncludeDirs) {
                $SrcDir = Join-Path $ProjectRoot $DirName
                if (Test-Path $SrcDir) {
                    Copy-Item -Path $SrcDir -Destination (Join-Path $Stage $DirName) -Recurse -Force
                }
            }
            foreach ($FileName in $IncludeFiles) {
                $SrcFile = Join-Path $ProjectRoot $FileName
                if (Test-Path $SrcFile) {
                    Copy-Item -Path $SrcFile -Destination (Join-Path $Stage $FileName) -Force
                }
            }

            # Windows Server PowerShell 5.1 한글 깨짐 방지를 위해 deploy\*.ps1 에 UTF-8 BOM 강제 적용
            $Utf8Bom = New-Object System.Text.UTF8Encoding($true)
            Get-ChildItem -Path (Join-Path $Stage "deploy") -Filter "*.ps1" -File | ForEach-Object {
                $PsContent = [System.IO.File]::ReadAllText($_.FullName, [System.Text.Encoding]::UTF8)
                [System.IO.File]::WriteAllText($_.FullName, $PsContent, $Utf8Bom)
            }

            # DUKSAN Portal과 동일한 RS256 SSO 키 시드 포함 (운영서버 최초 설치 시 data\sso-rs256.key.json 이 없을 때만 자동 시드)
            $LocalSsoKey = Join-Path $ProjectRoot "data\sso-rs256.key.json"
            if (Test-Path $LocalSsoKey) {
                Copy-Item -Path $LocalSsoKey -Destination (Join-Path $Stage "deploy\.sso-rs256.key.seed.json") -Force
            }

            # 빌드 메타데이터 기록
            $Meta = @{
                builtAt = (Get-Date -Format "yyyy-MM-dd HH:mm:ss K")
                version = "2.1.0"
                port    = 4173
            } | ConvertTo-Json
            Set-Content -Path (Join-Path $Stage "deploy\release-manifest.json") -Value $Meta -Encoding UTF8
        }

        # 3. 초경량 일상 업데이트용 ZIP 생성 (DuksanGlobal-Live-Update.zip)
        $UpdateZipPath = Join-Path $ReleaseDir "DuksanGlobal-Live-Update.zip"
        if (Test-Path $UpdateZipPath) { Remove-Item $UpdateZipPath -Force }
        [System.IO.Compression.ZipFile]::CreateFromDirectory(
            $StageUpdate,
            $UpdateZipPath,
            [System.IO.Compression.CompressionLevel]::Optimal,
            $false
        )
        $UpdateKb = [math]::Round((Get-Item $UpdateZipPath).Length / 1KB, 1)
        Write-Host "[3/4] 일상 업데이트용 패키지 생성 완료: release\DuksanGlobal-Live-Update.zip (${UpdateKb} KB)" -ForegroundColor Green

        # 4. 최초 구축용 오프라인 Full ZIP 생성 (node_modules 포함)
        Write-Host "[4/4] 최초 설치용 풀 패키지(node_modules 포함) 압축 중..." -ForegroundColor Cyan
        $NodeModulesSrc = Join-Path $ProjectRoot "node_modules"
        if (Test-Path $NodeModulesSrc) {
            $RobocopyOut = robocopy $NodeModulesSrc (Join-Path $StageFull "node_modules") /E /NFL /NDL /NJH /NJS /NC /NS /NP
            if ($LASTEXITCODE -ge 8) { throw "node_modules 복사 실패 (robocopy exit $LASTEXITCODE)" }
        }

        $FullZipPath = Join-Path $ReleaseDir "DuksanGlobal-Live-Full.zip"
        if (Test-Path $FullZipPath) { Remove-Item $FullZipPath -Force }
        [System.IO.Compression.ZipFile]::CreateFromDirectory(
            $StageFull,
            $FullZipPath,
            [System.IO.Compression.CompressionLevel]::Fastest,
            $false
        )
        $FullMb = [math]::Round((Get-Item $FullZipPath).Length / 1MB, 2)
        Write-Host "[4/4] 최초 구축용 풀 패키지 생성 완료: release\DuksanGlobal-Live-Full.zip (${FullMb} MB)" -ForegroundColor Green

        Write-Host ""
        Write-Host "==========================================================" -ForegroundColor Green
        Write-Host "  무Git 라이브 배포 ZIP 2종 생성 완료! ($ReleaseDir)" -ForegroundColor Green
        Write-Host "  - 최초 서버 구축 시 : DuksanGlobal-Live-Full.zip   (${FullMb} MB) -> C:\DuksanGlobal 에 압축 해제 후 01_setup 실행" -ForegroundColor White
        Write-Host "  - 일상 업데이트 시  : DuksanGlobal-Live-Update.zip (${UpdateKb} KB) -> C:\DuksanGlobal 안에 붙여넣고 02_deploy 실행" -ForegroundColor White
        Write-Host "==========================================================" -ForegroundColor Green
    } finally {
        Remove-Item -Path $TempBase -Recurse -Force -ErrorAction SilentlyContinue
    }
}
