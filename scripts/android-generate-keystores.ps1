param(
    [string]$Password = "",
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$AndroidDir = Join-Path $RepoRoot "android-staff"
$KeystoreDir = Join-Path $AndroidDir "keystores"
$PropsPath = Join-Path $AndroidDir "keystore.properties"

function Find-Keytool {
    $candidates = @()
    if ($env:JAVA_HOME) {
        $candidates += (Join-Path $env:JAVA_HOME "bin\keytool.exe")
    }
    $jdkMatches = Get-ChildItem "$env:USERPROFILE\.jdks" -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
    foreach ($d in $jdkMatches) {
        $candidates += (Join-Path $d.FullName "bin\keytool.exe")
    }
    $candidates += "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe"
    $candidates += "$env:LOCALAPPDATA\Programs\Android Studio\jbr\bin\keytool.exe"
    $cmd = Get-Command keytool -ErrorAction SilentlyContinue
    if ($cmd) { $candidates += $cmd.Source }

    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) {
            return $c
        }
    }
    throw "Could not find keytool.exe. Install JDK 17 or set JAVA_HOME."
}

function New-RandomPassword {
    $chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789".ToCharArray()
    $bytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $out = ""
    foreach ($b in $bytes) {
        $out += $chars[$b % $chars.Length]
    }
    return $out
}

function Get-Sha256Fingerprint([string]$KeytoolPath, [string]$KsPath, [string]$StorePass, [string]$Alias) {
    $out = & $KeytoolPath -list -v -keystore $KsPath -storepass $StorePass -alias $Alias 2>&1
    $shaLine = $out | Select-String -Pattern "SHA256:\s*([0-9A-Fa-f:]+)" | Select-Object -First 1
    if ($shaLine) {
        return $shaLine.Matches[0].Groups[1].Value.ToUpperInvariant()
    }
    return ""
}

$keytool = Find-Keytool
Write-Host "Using keytool: $keytool"

if (-not (Test-Path $KeystoreDir)) {
    New-Item -ItemType Directory -Force -Path $KeystoreDir | Out-Null
}

$effectivePass = if ($Password -and $Password.Trim().Length -ge 8) { $Password.Trim() } else { New-RandomPassword }

$waiterKs = Join-Path $KeystoreDir "smm-waiter-upload.jks"
$waiterAlias = "smm-waiter-upload"
$kitchenKs = Join-Path $KeystoreDir "smm-kitchen-in-upload.jks"
$kitchenAlias = "smm-kitchen-in-upload"

$dname = "CN=SMM Taj Imperia, OU=Hospitality Ops, O=FoodBliz, L=Ramanagara, ST=Karnataka, C=IN"

if ($Force -or -not (Test-Path $waiterKs)) {
    if (Test-Path $waiterKs) { Remove-Item $waiterKs -Force }
    & $keytool -genkeypair -v `
        -keystore $waiterKs `
        -alias $waiterAlias `
        -keyalg RSA `
        -keysize 2048 `
        -validity 10000 `
        -storepass $effectivePass `
        -keypass $effectivePass `
        -dname $dname | Out-Null
    Write-Host "Generated Waiter Upload Keystore: $waiterKs"
} else {
    Write-Host "Waiter keystore already exists (pass -Force to regenerate): $waiterKs"
}

if ($Force -or -not (Test-Path $kitchenKs)) {
    if (Test-Path $kitchenKs) { Remove-Item $kitchenKs -Force }
    & $keytool -genkeypair -v `
        -keystore $kitchenKs `
        -alias $kitchenAlias `
        -keyalg RSA `
        -keysize 2048 `
        -validity 10000 `
        -storepass $effectivePass `
        -keypass $effectivePass `
        -dname $dname | Out-Null
    Write-Host "Generated Kitchen-In Upload Keystore: $kitchenKs"
} else {
    Write-Host "Kitchen-In keystore already exists (pass -Force to regenerate): $kitchenKs"
}

if ($Force -or -not (Test-Path $PropsPath)) {
    $propsContent = @"
# Auto-generated gitignored signing configuration for SMM Staff Apps
waiterStoreFile=keystores/smm-waiter-upload.jks
waiterStorePassword=$effectivePass
waiterKeyAlias=$waiterAlias
waiterKeyPassword=$effectivePass

kitchenInStoreFile=keystores/smm-kitchen-in-upload.jks
kitchenInStorePassword=$effectivePass
kitchenInKeyAlias=$kitchenAlias
kitchenInKeyPassword=$effectivePass
"@
    Set-Content -Path $PropsPath -Value $propsContent -Encoding ASCII
    Write-Host "Wrote gitignored signing properties: $PropsPath"
} else {
    Write-Host "keystore.properties already exists; reading configured passwords for SHA-256 display."
}

$propsMap = @{}
foreach ($line in Get-Content $PropsPath) {
    $trimmed = $line.Trim()
    if (-not $trimmed -or $trimmed.StartsWith("#")) { continue }
    $idx = $trimmed.IndexOf("=")
    if ($idx -gt 0) {
        $k = $trimmed.Substring(0, $idx).Trim()
        $v = $trimmed.Substring($idx + 1).Trim()
        $propsMap[$k] = $v
    }
}

$wPass = if ($propsMap["waiterStorePassword"]) { $propsMap["waiterStorePassword"] } else { $effectivePass }
$wAlias = if ($propsMap["waiterKeyAlias"]) { $propsMap["waiterKeyAlias"] } else { $waiterAlias }
$wFile = if ($propsMap["waiterStoreFile"]) { Join-Path $AndroidDir $propsMap["waiterStoreFile"] } else { $waiterKs }

$kPass = if ($propsMap["kitchenInStorePassword"]) { $propsMap["kitchenInStorePassword"] } else { $effectivePass }
$kAlias = if ($propsMap["kitchenInKeyAlias"]) { $propsMap["kitchenInKeyAlias"] } else { $kitchenAlias }
$kFile = if ($propsMap["kitchenInStoreFile"]) { Join-Path $AndroidDir $propsMap["kitchenInStoreFile"] } else { $kitchenKs }

$waiterSha = Get-Sha256Fingerprint $keytool $wFile $wPass $wAlias
$kitchenSha = Get-Sha256Fingerprint $keytool $kFile $kPass $kAlias

Write-Host ""
Write-Host "=== UPLOAD KEY SHA-256 FINGERPRINTS (DO NOT COMMIT KEYSTORES!) ===" -ForegroundColor Green
Write-Host "SMM Waiter (in.foodbliz.smm.waiter):      $waiterSha"
Write-Host "SMM Kitchen-In (in.foodbliz.smm.kitchen): $kitchenSha"
Write-Host "Back up $KeystoreDir and $PropsPath securely offline!"
