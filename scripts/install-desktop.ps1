[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ConfigFile,
    [Parameter(Mandatory)][string]$Node,
    [Parameter(Mandatory)][string]$DataDirectory,
    [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA 'Programs\Command Central')
)
$ErrorActionPreference = 'Stop'
if ($DataDirectory -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)') { throw 'DataDirectory must be an explicitly selected absolute directory.' }
$selectedDataDirectory = [IO.Path]::GetFullPath($DataDirectory)
$serverConfig = Get-Content -LiteralPath $ConfigFile -Raw | ConvertFrom-Json
if ($serverConfig.dataDir -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)' -or [IO.Path]::GetFullPath($serverConfig.dataDir).TrimEnd('\', '/') -ne $selectedDataDirectory.TrimEnd('\', '/')) { throw 'DataDirectory must match dataDir in ConfigFile. Choose the storage location for this machine explicitly.' }
if (-not (Test-Path -LiteralPath $selectedDataDirectory -PathType Container)) { throw 'The selected data directory does not exist. Restore it, or deliberately create a directory for a new collection before installation.' }
if (-not $serverConfig.orderRegisterDir -or $serverConfig.orderRegisterDir -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)' -or -not (Test-Path -LiteralPath $serverConfig.orderRegisterDir -PathType Container)) { throw 'orderRegisterDir in ConfigFile must name the existing order register folder as an absolute path.' }
$toolRoot = Split-Path $PSScriptRoot -Parent
$built = Join-Path $toolRoot 'dist\desktop\win-unpacked'
if (-not (Test-Path -LiteralPath (Join-Path $built 'CommandCentral.exe'))) { throw 'Build the desktop package first.' }
$resolvedInstall = [IO.Path]::GetFullPath($InstallDirectory)
$installedExecutable = Join-Path $resolvedInstall 'CommandCentral.exe'
$openClients = @(Get-CimInstance Win32_Process -Filter "Name = 'CommandCentral.exe'" | Where-Object { $_.ExecutablePath -and [IO.Path]::GetFullPath($_.ExecutablePath) -eq $installedExecutable })
if ($openClients.Count -gt 0) { throw 'Close the installed Command Central app before updating. No files have been replaced.' }
New-Item -ItemType Directory -Force -Path $resolvedInstall | Out-Null
Get-ChildItem -LiteralPath $built -Force | Copy-Item -Destination $resolvedInstall -Recurse -Force
$clientRoot = Join-Path $env:LOCALAPPDATA 'CommandCentral'
New-Item -ItemType Directory -Force -Path $clientRoot | Out-Null
$backupDirectory = Join-Path $clientRoot ('backups\install-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force -Path $backupDirectory | Out-Null
$clientFile = Join-Path $clientRoot 'client.json'
if (Test-Path -LiteralPath $clientFile) { Copy-Item -LiteralPath $clientFile -Destination (Join-Path $backupDirectory 'client.json') -Force }
$clientJson = @{ repoRoot = $toolRoot; configFile = [IO.Path]::GetFullPath($ConfigFile); node = [IO.Path]::GetFullPath($Node); dataDir = $selectedDataDirectory } | ConvertTo-Json
[IO.File]::WriteAllText($clientFile, $clientJson, [Text.UTF8Encoding]::new($false))
$serverOutput = & $Node (Join-Path $PSScriptRoot 'restart-server.mjs') --config ([IO.Path]::GetFullPath($ConfigFile))
if ($LASTEXITCODE -ne 0) { throw 'Server update failed. Let active requests finish and inspect the server identity before retrying.' }
$server = ($serverOutput | Out-String) | ConvertFrom-Json
$executable = Join-Path $resolvedInstall 'CommandCentral.exe'
$shell = New-Object -ComObject WScript.Shell
$links = @()
foreach ($destination in @(@{folder=[Environment]::GetFolderPath('Programs'); backup='StartMenu.lnk'}, @{folder=[Environment]::GetFolderPath('Startup'); backup='Startup.lnk'})) {
    $folder = $destination.folder
    $linkPath = Join-Path $folder 'Command Central.lnk'
    if (Test-Path -LiteralPath $linkPath) { Copy-Item -LiteralPath $linkPath -Destination (Join-Path $backupDirectory $destination.backup) -Force }
    $link = $shell.CreateShortcut($linkPath)
    $link.TargetPath = $executable
    $link.WorkingDirectory = $resolvedInstall
    $link.Description = 'Command Central'
    $link.IconLocation = "$executable,0"
    $link.Save()
    $readback = $shell.CreateShortcut($linkPath)
    if ($readback.TargetPath -ne $executable) { throw 'Shortcut verification failed.' }
    $links += @{ path = $linkPath; target = $readback.TargetPath; icon = $readback.IconLocation }
}
@{ executable = $executable; clientFile = $clientFile; dataDirectory = $selectedDataDirectory; shortcuts = $links; server = $server } | ConvertTo-Json -Depth 4
