param(
  [Parameter(Mandatory = $true)]
  [string]$Version,
  [string]$Notes = "Cap nhat cai thien hieu nang va sua loi.",
  [switch]$SkipUpload,
  [switch]$AllowDirty
)

[System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = "BelowNormal"
$ErrorActionPreference = "Stop"

function Invoke-NativeExitCode {
  param(
    [scriptblock]$Command
  )
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $Command *> $null
    return $LASTEXITCODE
  }
  finally {
    $ErrorActionPreference = $prevPref
  }
}

# Normalize leading "v" if user passes v0.1.1
$Version = $Version.Trim().TrimStart("v", "V")
if ($Version -notmatch '^\d+\.\d+\.\d+([\-+][0-9A-Za-z\.-]+)?$') {
  throw "Phien ban khong hop le ('$Version'). Hay dung dinh dang SemVer, vi du: 0.1.1"
}
$Tag = "v$Version"

$DesktopDir = $PSScriptRoot
$PackageJsonPath = Join-Path $DesktopDir "package.json"
$TauriConfPath = Join-Path $DesktopDir "src-tauri\tauri.conf.json"
$CargoTomlPath = Join-Path $DesktopDir "src-tauri\Cargo.toml"
$NsisDir = Join-Path $DesktopDir "src-tauri\target\release\bundle\nsis"
$ReleaseOutDir = Join-Path $DesktopDir "release-out"

$KeyPath = Join-Path $env:USERPROFILE ".tauri\zephord.key"
if (-not (Test-Path -LiteralPath $KeyPath -PathType Leaf)) {
  Write-Error "Khong tim thay file khoa ky Tauri tai: $KeyPath`nHay tao khoa ky bang lenh: npx tauri signer generate -w `"$KeyPath`""
  exit 1
}

$env:TAURI_SIGNING_PRIVATE_KEY = $KeyPath
if (-not (Test-Path Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD)) {
  $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
}

$gitCmd = Get-Command git -ErrorAction SilentlyContinue
if ($gitCmd) {
  Push-Location $DesktopDir
  try {
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $dirtyLines = & git status --porcelain 2>$null
    $gitStatusExit = $LASTEXITCODE
    $ErrorActionPreference = $prevPref

    if ($gitStatusExit -eq 0 -and $dirtyLines -and ($dirtyLines | Measure-Object).Count -gt 0) {
      Write-Warning "Kho Git dang co file chua commit (git status --porcelain):"
      $dirtyLines | Select-Object -First 15 | ForEach-Object {
        Write-Host "  $_" -ForegroundColor Yellow
      }
      $totalDirty = ($dirtyLines | Measure-Object).Count
      if ($totalDirty -gt 15) {
        Write-Host "  ... va $($totalDirty - 15) file khac." -ForegroundColor Yellow
      }

      if (-not $AllowDirty -and [Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
        $answer = Read-Host "Tiep tuc build phat hanh du con thay doi chua commit? (y/N)"
        if ($answer -notmatch '^[yY]([eE][sS])?$') {
          Write-Host "Da huy dong goi phat hanh. Hay commit/stash thay doi hoac truyen -AllowDirty." -ForegroundColor Yellow
          exit 1
        }
      }
      else {
        Write-Warning "Tiep tuc dong goi voi working tree chua sach (khong tuong tac hoac co co -AllowDirty)."
      }
    }
  }
  finally {
    Pop-Location
  }
}

$Utf8NoBom = [System.Text.UTF8Encoding]::new($false)

# Extract GitHub release repo ("owner/repo") from tauri.conf.json updater endpoint
$TauriConfJson = ([System.IO.File]::ReadAllText($TauriConfPath, $Utf8NoBom)) | ConvertFrom-Json
$UpdaterEndpoint = $TauriConfJson.plugins.updater.endpoints | Select-Object -First 1
$ReleaseRepo = "hisame610/zephord-releases"
if ($UpdaterEndpoint -and ($UpdaterEndpoint -match 'https://github\.com/([^/]+/[^/]+)/releases/')) {
  $ReleaseRepo = $Matches[1]
}

Write-Host "[1/6] Cap nhat phien ban $Version vao tauri.conf.json, package.json va Cargo.toml..." -ForegroundColor Cyan

# Update package.json ("version": "...")
$pkgText = [System.IO.File]::ReadAllText($PackageJsonPath, $Utf8NoBom)
$pkgRegex = [regex]'(?m)^(\s*"version"\s*:\s*")([^"]+)(")'
if (-not $pkgRegex.IsMatch($pkgText)) {
  throw "Khong tim thay truong version trong $PackageJsonPath"
}
$pkgText = $pkgRegex.Replace($pkgText, "`${1}$Version`${3}", 1)
[System.IO.File]::WriteAllText($PackageJsonPath, $pkgText, $Utf8NoBom)

# Update tauri.conf.json ("version": "...")
$confText = [System.IO.File]::ReadAllText($TauriConfPath, $Utf8NoBom)
$confRegex = [regex]'(?m)^(\s*"version"\s*:\s*")([^"]+)(")'
if (-not $confRegex.IsMatch($confText)) {
  throw "Khong tim thay truong version trong $TauriConfPath"
}
$confText = $confRegex.Replace($confText, "`${1}$Version`${3}", 1)
[System.IO.File]::WriteAllText($TauriConfPath, $confText, $Utf8NoBom)

# Update Cargo.toml (first version = "..." under [package])
$cargoText = [System.IO.File]::ReadAllText($CargoTomlPath, $Utf8NoBom)
$cargoRegex = [regex]'(?m)^(version\s*=\s*")([^"]+)(")'
if (-not $cargoRegex.IsMatch($cargoText)) {
  throw "Khong tim thay truong version trong $CargoTomlPath"
}
$cargoText = $cargoRegex.Replace($cargoText, "`${1}$Version`${3}", 1)
[System.IO.File]::WriteAllText($CargoTomlPath, $cargoText, $Utf8NoBom)

Write-Host "[2/6] Don thu muc NSIS cu..." -ForegroundColor Cyan
if (Test-Path -LiteralPath $NsisDir) {
  Remove-Item -LiteralPath $NsisDir -Recurse -Force
}

Write-Host "[3/6] Dong goi Zephord Desktop (npm run tauri build)..." -ForegroundColor Cyan
Push-Location $DesktopDir
try {
  npm.cmd run tauri build
  if ($LASTEXITCODE -ne 0) {
    throw "Lenh 'npm run tauri build' that bai voi ma thoat $LASTEXITCODE."
  }
}
finally {
  Pop-Location
}

Write-Host "[4/6] Kiem tra file cai dat (*-setup.exe) va chu ky (.sig)..." -ForegroundColor Cyan
if (-not (Test-Path -LiteralPath $NsisDir)) {
  throw "Khong tim thay thu muc output NSIS: $NsisDir"
}

$ExeFile = Get-ChildItem -LiteralPath $NsisDir -Filter "*-setup.exe" -File |
Sort-Object LastWriteTime -Descending |
Select-Object -First 1

if (-not $ExeFile) {
  throw "Khong tim thay file *-setup.exe trong $NsisDir"
}

$SigPath = "$($ExeFile.FullName).sig"
if (-not (Test-Path -LiteralPath $SigPath -PathType Leaf)) {
  throw "Khong tim thay file chu ky $SigPath. Kiem tra lai bundle.createUpdaterArtifacts va TAURI_SIGNING_PRIVATE_KEY."
}

$Signature = ([System.IO.File]::ReadAllText($SigPath, $Utf8NoBom)).Trim()
if ([string]::IsNullOrWhiteSpace($Signature)) {
  throw "File chu ky $SigPath bi rong."
}

Write-Host "[5/6] Tao latest.json (UTF-8 khong BOM) va gom file ra desktop/release-out/..." -ForegroundColor Cyan
if (Test-Path -LiteralPath $ReleaseOutDir) {
  Remove-Item -LiteralPath $ReleaseOutDir -Recurse -Force
}
New-Item -ItemType Directory -Path $ReleaseOutDir -Force | Out-Null

$ExeDestPath = Join-Path $ReleaseOutDir $ExeFile.Name
Copy-Item -LiteralPath $ExeFile.FullName -Destination $ExeDestPath -Force

$PubDate = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$DownloadUrl = "https://github.com/$ReleaseRepo/releases/download/$Tag/$($ExeFile.Name)"

$Manifest = [ordered]@{
  version   = $Version
  notes     = $Notes
  pub_date  = $PubDate
  platforms = [ordered]@{
    "windows-x86_64" = [ordered]@{
      signature = $Signature
      url       = $DownloadUrl
    }
  }
}

$LatestJsonText = $Manifest | ConvertTo-Json -Depth 4
$LatestJsonOutPath = Join-Path $ReleaseOutDir "latest.json"
[System.IO.File]::WriteAllText($LatestJsonOutPath, $LatestJsonText, $Utf8NoBom)

if ($SkipUpload) {
  Write-Host "[6/6] Hoan tat xuat ban cuc bo (bo qua upload do co co -SkipUpload)!" -ForegroundColor Green
  Write-Host ""
  Write-Host "============================================================" -ForegroundColor DarkGray
  Write-Host "  Phien ban        : $Tag" -ForegroundColor White
  Write-Host "  Repo dich        : $ReleaseRepo" -ForegroundColor White
  Write-Host "  Thu muc output   : $ReleaseOutDir" -ForegroundColor White
  Write-Host "  Upload 2 file len GitHub Release tag ${Tag}:" -ForegroundColor Cyan
  Write-Host "    1) $($ExeFile.Name)"
  Write-Host "    2) latest.json"
  Write-Host "  URL kiem tra cap nhat: https://github.com/$ReleaseRepo/releases/latest/download/latest.json" -ForegroundColor DarkGray
  Write-Host "============================================================" -ForegroundColor DarkGray

  Start-Process explorer.exe -ArgumentList $ReleaseOutDir
  exit 0
}

Write-Host "[6/6] Dang day ban phat hanh $Tag len GitHub Releases ($ReleaseRepo)..." -ForegroundColor Cyan

$ghCmd = Get-Command gh -ErrorAction SilentlyContinue
if (-not $ghCmd) {
  Write-Host "Khong tim thay GitHub CLI ('gh'). Hay cai dat bang lenh:" -ForegroundColor Yellow
  Write-Host "  winget install --id GitHub.cli" -ForegroundColor White
  Write-Host "Sau do chay 'gh auth login' hoac dung co '-SkipUpload' de chi build cuc bo." -ForegroundColor Yellow
  exit 1
}

$authExit = Invoke-NativeExitCode { gh auth status }
if ($authExit -ne 0) {
  Write-Host "GitHub CLI chua dang nhap. Vui long chay lenh sau truoc khi xuat ban:" -ForegroundColor Yellow
  Write-Host "  gh auth login" -ForegroundColor White
  exit 1
}

$viewExit = Invoke-NativeExitCode { gh release view $Tag --repo $ReleaseRepo }
if ($viewExit -eq 0) {
  Write-Host "  -> Release $Tag da ton tai tren $ReleaseRepo. Dang ghi de file va cap nhat ghi chu..." -ForegroundColor Yellow
  gh release upload $Tag $ExeDestPath $LatestJsonOutPath --repo $ReleaseRepo --clobber
  if ($LASTEXITCODE -ne 0) {
    throw "gh release upload that bai voi ma thoat $LASTEXITCODE."
  }
  gh release edit $Tag --repo $ReleaseRepo --notes $Notes --latest
  if ($LASTEXITCODE -ne 0) {
    throw "gh release edit that bai voi ma thoat $LASTEXITCODE."
  }
}
else {
  Write-Host "  -> Dang tao Release moi $Tag tren $ReleaseRepo..." -ForegroundColor Cyan
  gh release create $Tag $ExeDestPath $LatestJsonOutPath --repo $ReleaseRepo --title "Zephord $Tag" --notes $Notes --latest
  if ($LASTEXITCODE -ne 0) {
    throw "gh release create that bai voi ma thoat $LASTEXITCODE."
  }
}

$ReleasePageUrl = "https://github.com/$ReleaseRepo/releases/tag/$Tag"
$LatestEndpointUrl = "https://github.com/$ReleaseRepo/releases/latest/download/latest.json"

Write-Host ""
Write-Host "Xuat ban Zephord $Tag len GitHub Releases thanh cong!" -ForegroundColor Green
Write-Host "  Trang Release : $ReleasePageUrl" -ForegroundColor Cyan
Write-Host "  Updater JSON  : $LatestEndpointUrl" -ForegroundColor DarkGray
