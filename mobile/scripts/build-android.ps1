<#
.SYNOPSIS
Builds and signs the Command Central Android app.

.DESCRIPTION
Bundles the dashboard into the app, runs the app's unit tests and lint, builds
a signed release APK and verifies its signature. The public URL comes from the
`remote.publicUrl` of the private Command Central configuration, so the repo
holds no host.

It also writes `release\latest.json`, which the Command Central server offers
to paired, unlocked phones as the app's update. Raise the version in
`mobile/package.json` before building one.

The output names the app's WebAuthn origin (`android:apk-key-hash:...`) for
`remote.webAuthnOrigins` and the certificate fingerprint that the relay's
`/.well-known/assetlinks.json` must list for Titan logins to work.

The signing key is created once and must be kept: a new key changes the app's
origin and fingerprint, and an installed app cannot be updated with a new key.
#>
[CmdletBinding()]
param(
  [string]$SdkRoot = $env:ANDROID_HOME,
  [string]$JavaRoot = '',
  [string]$ConfigFile = '',
  [string]$SigningDirectory = "$env:LOCALAPPDATA\CommandCentral\android-signing"
)
$ErrorActionPreference = 'Stop'
$mobileRoot = Split-Path $PSScriptRoot -Parent
$centralRoot = Split-Path $mobileRoot -Parent

if (-not $JavaRoot) {
  $JavaRoot = (Get-ChildItem "$env:ProgramFiles\Eclipse Adoptium" -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
}
if (-not $JavaRoot -or -not (Test-Path -LiteralPath "$JavaRoot\bin\java.exe")) { throw 'Ange -JavaRoot till en JDK 21-installation.' }
if (-not $SdkRoot -or -not (Test-Path -LiteralPath "$SdkRoot\platforms\android-36")) { throw 'Ange -SdkRoot till en Android SDK med plattform 36.' }
$buildTools = Get-ChildItem "$SdkRoot\build-tools" -Directory | Sort-Object { [version]$_.Name } | Select-Object -Last 1
if (-not $buildTools) { throw 'Android SDK saknar build-tools.' }

if (-not $ConfigFile) {
  $client = Join-Path $env:LOCALAPPDATA 'CommandCentral\client.json'
  if (Test-Path -LiteralPath $client) { $ConfigFile = (Get-Content -Raw -LiteralPath $client | ConvertFrom-Json).configFile }
}
if (-not $ConfigFile -or -not (Test-Path -LiteralPath $ConfigFile)) { throw 'Ange -ConfigFile till Command Centrals privata konfiguration.' }
$publicUrl = (Get-Content -Raw -LiteralPath $ConfigFile | ConvertFrom-Json).remote.publicUrl
if ($publicUrl -notmatch '^https://[a-z0-9.-]+(/[a-z0-9._-]+)*/$') { throw 'Konfigurationen saknar en giltig remote.publicUrl.' }

# A phone is offered only a higher version than its own, so one that is already published would reach none.
$version = (Get-Content -Raw -LiteralPath (Join-Path $mobileRoot 'package.json') | ConvertFrom-Json).version
$parts = $version.Split('.') | ForEach-Object { [int]$_ }
$versionCode = $parts[0] * 1000000 + $parts[1] * 1000 + $parts[2]
$latest = Join-Path $mobileRoot 'release\latest.json'
if ((Test-Path -LiteralPath $latest) -and $versionCode -le (Get-Content -Raw -LiteralPath $latest | ConvertFrom-Json).versionCode) {
  throw "Version $version är redan utlagd. Höj versionen i mobile/package.json."
}

New-Item -ItemType Directory -Path $SigningDirectory -Force | Out-Null
$keyFile = Join-Path $SigningDirectory 'command-central.jks'
$passwordFile = Join-Path $SigningDirectory 'password.dpapi'
$saved = @{ JAVA_HOME = $env:JAVA_HOME; ANDROID_HOME = $env:ANDROID_HOME }
try {
  $env:JAVA_HOME = $JavaRoot
  $env:ANDROID_HOME = $SdkRoot
  if (-not (Test-Path -LiteralPath $passwordFile)) {
    if (Test-Path -LiteralPath $keyFile) { throw 'Signeringsnyckeln saknar sitt skyddade lösenord.' }
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force |
      ConvertFrom-SecureString | Set-Content -LiteralPath $passwordFile -Encoding utf8
  }
  $secure = (Get-Content -Raw -LiteralPath $passwordFile).Trim() | ConvertTo-SecureString
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $env:CC_ANDROID_KEY_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
  $env:CC_ANDROID_KEYSTORE = $keyFile
  $env:CC_PUBLIC_URL = $publicUrl
  if (-not (Test-Path -LiteralPath $keyFile)) {
    & "$JavaRoot\bin\keytool.exe" -genkeypair -keystore $keyFile -alias command-central -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=Command Central' -storepass:env CC_ANDROID_KEY_PASSWORD -keypass:env CC_ANDROID_KEY_PASSWORD
    if ($LASTEXITCODE -ne 0) { throw 'Signeringsnyckeln kunde inte skapas.' }
  }

  Push-Location $mobileRoot
  try {
    & npm --prefix $centralRoot run build:web
    if ($LASTEXITCODE -ne 0) { throw 'Webbgränssnittet kunde inte byggas.' }
    & npx cap sync android
    if ($LASTEXITCODE -ne 0) { throw 'Androidprojektet kunde inte synkas.' }
    & .\android\gradlew.bat -p android testReleaseUnitTest assembleRelease lintRelease --console=plain
    if ($LASTEXITCODE -ne 0) { throw 'Androidbygget, testerna eller lintkontrollen misslyckades.' }

    New-Item -ItemType Directory -Path release -Force | Out-Null
    $output = Join-Path $mobileRoot "release\CommandCentral-$version.apk"
    Copy-Item -LiteralPath android\app\build\outputs\apk\release\app-release.apk -Destination $output -Force
    & "$($buildTools.FullName)\apksigner.bat" verify $output
    if ($LASTEXITCODE -ne 0) { throw 'APK-signaturen kunde inte verifieras.' }

    $certificate = Join-Path $SigningDirectory 'command-central.cer'
    & "$JavaRoot\bin\keytool.exe" -exportcert -keystore $keyFile -alias command-central -file $certificate -storepass:env CC_ANDROID_KEY_PASSWORD
    if ($LASTEXITCODE -ne 0) { throw 'Certifikatet kunde inte läsas.' }
    $digest = [Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($certificate))
    $origin = 'android:apk-key-hash:' + ([Convert]::ToBase64String($digest).TrimEnd('=').Replace('+', '-').Replace('/', '_'))
    # Publishes this build to paired phones: the server offers what latest.json names.
    $apkSha256 = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLowerInvariant()
    $release = [ordered]@{
      versionCode = $versionCode
      versionName = $version
      file = Split-Path $output -Leaf
      sha256 = $apkSha256
      sizeBytes = (Get-Item -LiteralPath $output).Length
    }
    [IO.File]::WriteAllText("$latest.tmp", ($release | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
    Move-Item -LiteralPath "$latest.tmp" -Destination $latest -Force
    [pscustomobject]@{
      version = $version
      apk = $output
      apkSha256 = $apkSha256
      webAuthnOrigin = $origin
      certificateSha256 = (($digest | ForEach-Object { $_.ToString('X2') }) -join ':')
    } | ConvertTo-Json
  } finally { Pop-Location }
} finally {
  $env:JAVA_HOME = $saved.JAVA_HOME
  $env:ANDROID_HOME = $saved.ANDROID_HOME
  Remove-Item Env:\CC_ANDROID_KEY_PASSWORD, Env:\CC_ANDROID_KEYSTORE, Env:\CC_PUBLIC_URL -ErrorAction SilentlyContinue
}
