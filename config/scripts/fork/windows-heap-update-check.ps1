# BAD-2036: an update over the newest published Windows release, with the heap terminating on
# corruption (HeapEnableTerminationOnCorruption, as on many managed PCs), ends with the app
# installed. StdUtils 1.14's argument parsing kills an installer or uninstaller at exit with
# 0xC0000374 under that policy; the old uninstaller has removed the app by then. Heap termination is
# set per image name through Image File Execution Options, so nothing else on the runner changes.
# The control run updates the old build over itself as before (a build without the fix leaves the
# folder empty); it is reported, not judged.
# BAD-2112: that update also stays in its folder and keeps the data and the `orca` command's PATH
# entry, and neither it nor the uninstall touches a stock Orca beside it.
# BAD-2133: older releases share stock Orca's "Open with" names. The update gives them back to a stock
# Orca beside it, and with none keeps them opening Blackfish until its uninstall.
param(
  [Parameter(Mandatory)] [string] $Version,
  [Parameter(Mandatory)] [string] $Arch,
  [Parameter(Mandatory)] [string] $Repo
)
$ErrorActionPreference = 'Stop'

$suffix = if ($Arch -eq 'arm64') { '-arm64' } else { '' }
$assetName = "blackfish-windows-setup$suffix.exe"
$installer = (Resolve-Path "dist/$assetName").Path
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\blackfish'
$exe = Join-Path $installDir 'Orca.exe'
$heapCrash = -1073740940
$ifeo = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options'
# PROCESS_CREATION_MITIGATION_POLICY_HEAP_TERMINATE_ALWAYS_ON (1 << 12), little-endian.
$heapTerminate = [byte[]](0, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
$guarded = [System.Collections.Generic.List[string]]::new()

function Set-HeapTermination([string[]] $images) {
  foreach ($image in $images) {
    $key = Join-Path $ifeo $image
    New-Item -Path $key -Force | Out-Null
    New-ItemProperty -Path $key -Name MitigationOptions -PropertyType Binary -Value $heapTerminate -Force | Out-Null
    if (-not $guarded.Contains($image)) { $guarded.Add($image) }
  }
}

function Clear-HeapTermination {
  foreach ($image in $guarded) { Remove-Item -Path (Join-Path $ifeo $image) -Recurse -Force -ErrorAction SilentlyContinue }
  $guarded.Clear()
}

function Get-Entry {
  @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' |
    Get-ItemProperty | Where-Object { $_.DisplayName -like 'Blackfish*' })
}

# The uninstaller relaunches from a temp copy, whose last step removes the uninstall entry.
function Wait-Uninstalled([string] $after) {
  $deadline = (Get-Date).AddSeconds(60)
  while ((Get-Date) -lt $deadline -and ((Test-Path $exe) -or (Get-Entry).Count -ne 0)) { Start-Sleep -Seconds 2 }
  if ((Test-Path $exe) -or (Get-Entry).Count -ne 0) {
    Show-UninstallLeftovers $installDir
    throw "$exe or its uninstall entry is still there after $after"
  }
}

. (Join-Path $PSScriptRoot 'windows-stock-orca-stand-in.ps1')

# Unexpanded, as the installer rewrites it.
function Get-UserPath {
  [string](Get-Item 'HKCU:\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')
}

$setupImages = @('blackfish-previous-setup.exe', 'old-uninstaller.exe', 'Au_.exe', 'Un_A.exe', 'WerFault.exe')
$timedOut = -1

# A build without the fix ends a failed update on a MessageBox that /S does not answer: stop the
# tree after the timeout instead of waiting for ever.
function Invoke-Setup([string] $path, [string[]] $arguments, [int] $timeoutSeconds = 300) {
  $started = Get-Date
  $run = Start-Process -FilePath $path -ArgumentList $arguments -PassThru
  $code = if ($run.WaitForExit($timeoutSeconds * 1000)) { $run.ExitCode } else {
    Write-Host "$(Split-Path $path -Leaf) still running after $timeoutSeconds s; stopping its tree"
    & taskkill /PID $run.Id /T /F 2>&1 | Out-Host
    Get-Process -ErrorAction SilentlyContinue | Where-Object { "$($_.ProcessName).exe" -in $setupImages } |
      ForEach-Object { Write-Host "  stopping $($_.ProcessName) $($_.Id)"; Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
    $timedOut
  }
  $files = if (Test-Path $installDir) { @(Get-ChildItem $installDir -Recurse -File).Count } else { 0 }
  $entry = Get-Entry
  $version = if ($entry.Count -eq 1) { $entry[0].DisplayVersion } else { '(none)' }
  Write-Host ("{0} {1}: exit 0x{2:X8} in {3:N0}s, app exe {4}, {5} files, installed version {6}" -f `
    (Split-Path $path -Leaf), ($arguments -join ' '), $code, ((Get-Date) - $started).TotalSeconds,
    $(if (Test-Path $exe) { 'present' } else { 'missing' }), $files, $version)
  $code
}

function Show-HeapCrashes([datetime] $since) {
  $events = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000; StartTime = $since } -ErrorAction SilentlyContinue |
    Where-Object { $_.Message -match 'c0000374' })
  foreach ($event in $events) { Write-Host "  crash event: $(($event.Message -split "`n")[0].Trim())" }
  Write-Host "  0xC0000374 crash events: $($events.Count)"
}

$headers = @{ Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28' }
if ($env:GH_TOKEN) { $headers.Authorization = "Bearer $env:GH_TOKEN" }
$releases = Invoke-RestMethod -Headers $headers -Uri "https://api.github.com/repos/$Repo/releases?per_page=30"
$previous = $releases | Where-Object {
  -not $_.draft -and -not $_.prerelease -and $_.tag_name -ne "v$Version" -and
  @($_.assets | Where-Object { $_.name -eq $assetName }).Count -eq 1
} | Select-Object -First 1
if (-not $previous) {
  Write-Host "::warning::No published release has $assetName; the update with heap termination on is not checked"
  return
}
$previousVersion = $previous.tag_name.TrimStart('v')
$previousSetup = Join-Path $env:RUNNER_TEMP 'blackfish-previous-setup.exe'
$url = ($previous.assets | Where-Object { $_.name -eq $assetName }).browser_download_url
Invoke-WebRequest -Uri $url -OutFile $previousSetup
Write-Host "Previous release: $($previous.tag_name) ($url)"
if ((Get-Entry).Count -ne 0 -or (Test-Path $exe)) { throw 'Blackfish is still installed before the update check' }

# A crash otherwise waits on Windows Error Reporting's dialog.
$wer = 'HKCU:\Software\Microsoft\Windows\Windows Error Reporting'
New-Item -Path $wer -Force | Out-Null
$werBefore = (Get-ItemProperty -Path $wer -Name DontShowUI -ErrorAction SilentlyContinue).DontShowUI
New-ItemProperty -Path $wer -Name DontShowUI -PropertyType DWord -Value 1 -Force | Out-Null

try {
  if ((Invoke-Setup $previousSetup @('/S')) -ne 0) { throw "The $previousVersion installer failed without heap termination" }

  Write-Host "Control: $previousVersion updates over itself with heap termination on"
  $since = Get-Date
  Set-HeapTermination @('blackfish-previous-setup.exe', 'old-uninstaller.exe')
  $control = Invoke-Setup $previousSetup @('--updated', '/S') 240
  Show-HeapCrashes $since
  Clear-HeapTermination
  if ($control -eq $heapCrash -or $control -eq $timedOut) {
    Write-Host "Control reproduced the failure: $previousVersion has StdUtils argument parsing"
  }

  # A fresh old install for the update (the control may have left none).
  Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$installDir\*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  if ((Invoke-Setup $previousSetup @('/S')) -ne 0) { throw "The $previousVersion installer failed without heap termination" }
  $entry = Get-Entry
  if ($entry.Count -ne 1 -or $entry[0].DisplayVersion -ne $previousVersion -or -not (Test-Path $exe)) {
    throw "$previousVersion is not installed before the update"
  }
  if ($entry[0].UninstallString -notmatch '^"([^"]+)"') { throw "Unreadable UninstallString $($entry[0].UninstallString)" }
  $oldUninstaller = Split-Path $Matches[1] -Leaf

  Start-StockOrca
  # Blackfish installed last: the shared names open it.
  Set-SharedOpenWith $exe
  $marker = Join-Path $env:APPDATA 'Orca Fork\update-check.txt'
  New-Item -ItemType Directory -Force -Path (Split-Path $marker) | Out-Null
  Set-Content -LiteralPath $marker -Value 'kept'
  $cliDir = Join-Path $installDir 'resources\bin'
  $pathBefore = Get-UserPath
  $pathWithCli = (@("$stockDir\resources\bin", $cliDir) + @($pathBefore -split ';' | Where-Object { $_ })) -join ';'
  Set-ItemProperty -Path 'HKCU:\Environment' -Name Path -Type ExpandString -Value $pathWithCli

  Write-Host "Update: $previousVersion to $Version with heap termination on, as electron-updater starts it"
  $since = Get-Date
  Set-HeapTermination @($assetName, 'old-uninstaller.exe', $oldUninstaller)
  $update = Invoke-Setup $installer @('--updated', '/S', "/D=$installDir")
  Show-HeapCrashes $since
  $entry = Get-Entry
  if ($update -ne 0) { throw ("The update exited with 0x{0:X8}" -f $update) }
  if (-not (Test-Path $exe)) { throw "No $exe after the update" }
  if ($entry.Count -ne 1 -or $entry[0].DisplayVersion -ne $Version) { throw "The update did not leave $Version installed" }
  $location = (Get-ItemProperty "HKCU:\Software\$($entry[0].PSChildName)").InstallLocation
  if ($location -ne $installDir) { throw "The update moved the install to $location" }
  if ((Get-Content -LiteralPath $marker) -ne 'kept') { throw 'The update did not keep the data' }
  if ((Get-UserPath) -ne $pathWithCli) { throw "The update changed the user PATH to $(Get-UserPath)" }
  $cliVersion = (& (Join-Path $cliDir 'orca.exe') --version 2>&1 | Out-String).Trim()
  if ($cliVersion -notmatch [regex]::Escape($Version)) { throw "orca --version answers $cliVersion after the update" }
  Assert-StockOrca 'the update'
  Assert-OpenWith 'Blackfish' $exe 'the update'

  if ($entry[0].UninstallString -notmatch '^"([^"]+)"\s*(.*)$') { throw "Unreadable UninstallString $($entry[0].UninstallString)" }
  $uninstaller = $Matches[1]
  $uninstallArgs = @($Matches[2] -split '\s+' | Where-Object { $_ }) + '/S'
  # Without _?= the uninstaller relaunches from a temp copy (Au_.exe) and waits for it.
  Set-HeapTermination @((Split-Path $uninstaller -Leaf), 'Au_.exe', 'Un_A.exe')
  if ((Invoke-Setup $uninstaller $uninstallArgs) -ne 0) { throw "The $Version uninstaller failed with heap termination on" }
  Wait-Uninstalled 'the uninstall'
  if (-not (Test-Path -LiteralPath $marker)) { throw 'The uninstall removed the data' }
  $pathWithoutCli = ($pathWithCli -split ';' | Where-Object { $_ -ne $cliDir }) -join ';'
  if ((Get-UserPath) -ne $pathWithoutCli) { throw "The uninstall left the user PATH as $(Get-UserPath)" }
  Assert-StockOrca 'the uninstall'
  Assert-NoBlackfishOpenWith $exe 'the uninstall'
  Clear-HeapTermination

  Stop-StockOrca
  Remove-Item -Path $stockKey -Recurse -Force
  Remove-SharedOpenWith
  if ((Invoke-Setup $previousSetup @('/S')) -ne 0) { throw "The $previousVersion installer failed before the update with no stock Orca" }
  Set-SharedOpenWith $exe
  if ((Invoke-Setup $installer @('--updated', '/S', "/D=$installDir")) -ne 0) { throw 'The update with no stock Orca failed' }
  Assert-OpenWith 'Blackfish' $exe 'the update with no stock Orca'
  foreach ($kind in $openWithTypes.Keys) {
    $command = [OpenWithEntry]::Command("Orca.$kind")
    if ($command -ne "`"$exe`" `"%1`"") { throw "A default app stored as Orca.$kind opens '$command' after the update" }
  }
  if ((Invoke-Setup $uninstaller $uninstallArgs) -ne 0) { throw 'The uninstall after the update with no stock Orca failed' }
  Wait-Uninstalled 'the last uninstall'
  Assert-NoBlackfishOpenWith $exe 'the uninstall with no stock Orca'
  Write-Host "Updated over $previousVersion and uninstalled with heap termination on"
} finally {
  Clear-HeapTermination
  if ($stockApp) { Stop-StockOrca }
  if ($null -ne $pathBefore) { Set-ItemProperty -Path 'HKCU:\Environment' -Name Path -Type ExpandString -Value $pathBefore }
  if ($null -eq $werBefore) { Remove-ItemProperty -Path $wer -Name DontShowUI -ErrorAction SilentlyContinue }
  else { Set-ItemProperty -Path $wer -Name DontShowUI -Value $werBefore }
}
