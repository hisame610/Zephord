param(
  [Parameter(Mandatory = $true)]
  [string]$Version,
  [string]$Notes = "Cập nhật cải thiện hiệu năng và sửa lỗi.",
  [switch]$SkipUpload
)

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
  } finally {
    $ErrorActionPreference = $prevPref
  }
}

# Normalize leading "v" if user passes v0.1.1
$Version = $Version.Trim().TrimStart("v", "V")
if ($Version -notmatch '^\d+\.\d+\.\d+([\-+][0-9A-Za-z\.-]+)?$') {
  throw "Phiên bản không hợp lệ ('$Version'). Hãy dùng định dạng SemVer, ví dụ: 0.1.1"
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
  Write-Error "Không tìm thấy file khóa ký Tauri tại: $KeyPath`nHãy tạo khóa ký bằng lệnh: npx tauri signer generate -w `"$KeyPath`""
  exit 1
}

$env:TAURI_SIGNING_PRIVATE_KEY = $KeyPath
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""

$Utf8NoBom = [System.Text.UTF8Encoding]::new($false)

# Extract GitHub release repo ("owner/repo") from tauri.conf.json updater endpoint
$TauriConfJson = ([System.IO.File]::ReadAllText($TauriConfPath, $Utf8NoBom)) | ConvertFrom-Json
$UpdaterEndpoint = $TauriConfJson.plugins.updater.endpoints | Select-Object -First 1
$ReleaseRepo = "hisame610/zephord-releases"
if ($UpdaterEndpoint -and ($UpdaterEndpoint -match 'https://github\.com/([^/]+/[^/]+)/releases/')) {
  $ReleaseRepo = $Matches[1]
}

Write-Host "[1/6] Cập nhật phiên bản $Version vào tauri.conf.json, package.json và Cargo.toml..." -ForegroundColor Cyan

# Update package.json ("version": "...")
$pkgText = [System.IO.File]::ReadAllText($PackageJsonPath, $Utf8NoBom)
$pkgRegex = [regex]'(?m)^(\s*"version"\s*:\s*")([^"]+)(")'
if (-not $pkgRegex.IsMatch($pkgText)) {
  throw "Không tìm thấy trường version trong $PackageJsonPath"
}
$pkgText = $pkgRegex.Replace($pkgText, "`${1}$Version`${3}", 1)
[System.IO.File]::WriteAllText($PackageJsonPath, $pkgText, $Utf8NoBom)

# Update tauri.conf.json ("version": "...")
$confText = [System.IO.File]::ReadAllText($TauriConfPath, $Utf8NoBom)
$confRegex = [regex]'(?m)^(\s*"version"\s*:\s*")([^"]+)(")'
if (-not $confRegex.IsMatch($confText)) {
  throw "Không tìm thấy trường version trong $TauriConfPath"
}
$confText = $confRegex.Replace($confText, "`${1}$Version`${3}", 1)
[System.IO.File]::WriteAllText($TauriConfPath, $confText, $Utf8NoBom)

# Update Cargo.toml (first version = "..." under [package])
$cargoText = [System.IO.File]::ReadAllText($CargoTomlPath, $Utf8NoBom)
$cargoRegex = [regex]'(?m)^(version\s*=\s*")([^"]+)(")'
if (-not $cargoRegex.IsMatch($cargoText)) {
  throw "Không tìm thấy trường version trong $CargoTomlPath"
}
$cargoText = $cargoRegex.Replace($cargoText, "`${1}$Version`${3}", 1)
[System.IO.File]::WriteAllText($CargoTomlPath, $cargoText, $Utf8NoBom)

Write-Host "[2/6] Dọn thư mục NSIS cũ..." -ForegroundColor Cyan
if (Test-Path -LiteralPath $NsisDir) {
  Remove-Item -LiteralPath $NsisDir -Recurse -Force
}

Write-Host "[3/6] Đóng gói Zephord Desktop (npm run tauri build)..." -ForegroundColor Cyan
Push-Location $DesktopDir
try {
  npm.cmd run tauri build
  if ($LASTEXITCODE -ne 0) {
    throw "Lệnh 'npm run tauri build' thất bại với mã thoát $LASTEXITCODE."
  }
} finally {
  Pop-Location
}

Write-Host "[4/6] Kiểm tra file cài đặt (*-setup.exe) và chữ ký (.sig)..." -ForegroundColor Cyan
if (-not (Test-Path -LiteralPath $NsisDir)) {
  throw "Không tìm thấy thư mục output NSIS: $NsisDir"
}

$ExeFile = Get-ChildItem -LiteralPath $NsisDir -Filter "*-setup.exe" -File |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1

if (-not $ExeFile) {
  throw "Không tìm thấy file *-setup.exe trong $NsisDir"
}

$SigPath = "$($ExeFile.FullName).sig"
if (-not (Test-Path -LiteralPath $SigPath -PathType Leaf)) {
  throw "Không tìm thấy file chữ ký $SigPath. Kiểm tra lại bundle.createUpdaterArtifacts và TAURI_SIGNING_PRIVATE_KEY."
}

$Signature = ([System.IO.File]::ReadAllText($SigPath, $Utf8NoBom)).Trim()
if ([string]::IsNullOrWhiteSpace($Signature)) {
  throw "File chữ ký $SigPath bị rỗng."
}

Write-Host "[5/6] Tạo latest.json (UTF-8 không BOM) và gom file ra desktop/release-out/..." -ForegroundColor Cyan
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
  Write-Host "[6/6] Hoàn tất xuất bản cục bộ (bỏ qua upload do có cờ -SkipUpload)!" -ForegroundColor Green
  Write-Host ""
  Write-Host "============================================================" -ForegroundColor DarkGray
  Write-Host "  Phiên bản      : $Tag" -ForegroundColor White
  Write-Host "  Repo đích      : $ReleaseRepo" -ForegroundColor White
  Write-Host "  Thư mục output : $ReleaseOutDir" -ForegroundColor White
  Write-Host "  Upload 2 file lên GitHub Release tag ${Tag}:" -ForegroundColor Cyan
  Write-Host "    1) $($ExeFile.Name)"
  Write-Host "    2) latest.json"
  Write-Host "  URL kiểm tra cập nhật: https://github.com/$ReleaseRepo/releases/latest/download/latest.json" -ForegroundColor DarkGray
  Write-Host "============================================================" -ForegroundColor DarkGray

  Start-Process explorer.exe -ArgumentList $ReleaseOutDir
  exit 0
}

Write-Host "[6/6] Đang đẩy bản phát hành $Tag lên GitHub Releases ($ReleaseRepo)..." -ForegroundColor Cyan

$ghCmd = Get-Command gh -ErrorAction SilentlyContinue
if (-not $ghCmd) {
  Write-Host "Không tìm thấy GitHub CLI ('gh'). Hãy cài đặt bằng lệnh:" -ForegroundColor Yellow
  Write-Host "  winget install --id GitHub.cli" -ForegroundColor White
  Write-Host "Sau đó chạy 'gh auth login' hoặc dùng cờ '-SkipUpload' để chỉ build cục bộ." -ForegroundColor Yellow
  exit 1
}

$authExit = Invoke-NativeExitCode { gh auth status }
if ($authExit -ne 0) {
  Write-Host "GitHub CLI chưa đăng nhập. Vui lòng chạy lệnh sau trước khi xuất bản:" -ForegroundColor Yellow
  Write-Host "  gh auth login" -ForegroundColor White
  exit 1
}

$viewExit = Invoke-NativeExitCode { gh release view $Tag --repo $ReleaseRepo }
if ($viewExit -eq 0) {
  Write-Host "  -> Release $Tag đã tồn tại trên $ReleaseRepo. Đang ghi đè file và cập nhật ghi chú..." -ForegroundColor Yellow
  gh release upload $Tag $ExeDestPath $LatestJsonOutPath --repo $ReleaseRepo --clobber
  if ($LASTEXITCODE -ne 0) {
    throw "gh release upload thất bại với mã thoát $LASTEXITCODE."
  }
  gh release edit $Tag --repo $ReleaseRepo --notes $Notes --latest
  if ($LASTEXITCODE -ne 0) {
    throw "gh release edit thất bại với mã thoát $LASTEXITCODE."
  }
} else {
  Write-Host "  -> Đang tạo Release mới $Tag trên $ReleaseRepo..." -ForegroundColor Cyan
  gh release create $Tag $ExeDestPath $LatestJsonOutPath --repo $ReleaseRepo --title "Zephord $Tag" --notes $Notes --latest
  if ($LASTEXITCODE -ne 0) {
    throw "gh release create thất bại với mã thoát $LASTEXITCODE."
  }
}

$ReleasePageUrl = "https://github.com/$ReleaseRepo/releases/tag/$Tag"
$LatestEndpointUrl = "https://github.com/$ReleaseRepo/releases/latest/download/latest.json"

Write-Host ""
Write-Host "Xuất bản Zephord $Tag lên GitHub Releases thành công!" -ForegroundColor Green
Write-Host "  Trang Release : $ReleasePageUrl" -ForegroundColor Cyan
Write-Host "  Updater JSON  : $LatestEndpointUrl" -ForegroundColor DarkGray
