# BAD-2112: a stand-in stock Orca beside Blackfish on the build runner, which every Blackfish install,
# update and uninstall must leave alone, and the folder the installer's page offers. Dot-source it.
$stockDir = Join-Path $env:LOCALAPPDATA 'Programs\orca'
$stockExe = Join-Path $stockDir 'Orca.exe'
# electron-builder's APP_GUID for stock Orca's app id (windows-fork-installer.nsh).
$stockKey = 'HKCU:\Software\2b325ec9-0ed1-575f-ad70-e08307aee879'
$stockMirror = Join-Path $env:LOCALAPPDATA 'Orca\daemon-host-profiles\stock-stand-in'
$stockFiles = @(
  $stockExe
  (Join-Path $stockDir 'Uninstall Orca.exe')
  (Join-Path $stockDir 'resources\app.asar')
  (Join-Path $stockMirror 'host.txt')
)

# BAD-2133: the "Open with" entries, by ProgID. Blackfish up to 1.4.323002 used stock Orca's names.
$classes = 'Software\Classes'
$openWithTypes = @{ Markdown = '.md', '.markdown', '.mdx'; Tabular = '.csv', '.tsv' }
$supportedTypes = "$classes\Applications\Orca.exe\SupportedTypes"

function Get-UserClassValue([string] $path, [string] $name) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($path)
  if (-not $key) { return $null }
  try { $key.GetValue($name) } finally { $key.Dispose() }
}

function Test-UserClassValue([string] $path, [string] $name) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($path)
  if (-not $key) { return $false }
  try { $key.GetValueNames() -contains $name } finally { $key.Dispose() }
}

# Writes the shared names as upstream's installer does, opening $exe.
function Set-SharedOpenWith([string] $exe) {
  $root = "HKEY_CURRENT_USER\$classes"
  foreach ($kind in $openWithTypes.Keys) {
    [Microsoft.Win32.Registry]::SetValue("$root\Orca.$kind", '', "$kind Document")
    [Microsoft.Win32.Registry]::SetValue("$root\Orca.$kind\DefaultIcon", '', "$exe,0")
    [Microsoft.Win32.Registry]::SetValue("$root\Orca.$kind\shell\open", '', 'Open with Orca')
    [Microsoft.Win32.Registry]::SetValue("$root\Orca.$kind\shell\open\command", '', "`"$exe`" `"%1`"")
    foreach ($type in $openWithTypes[$kind]) {
      [Microsoft.Win32.Registry]::SetValue("$root\$type\OpenWithProgids", "Orca.$kind", [byte[]]::new(0), 'None')
      [Microsoft.Win32.Registry]::SetValue("HKEY_CURRENT_USER\$supportedTypes", $type, '')
    }
  }
}

function Remove-SharedOpenWith {
  $user = [Microsoft.Win32.Registry]::CurrentUser
  foreach ($kind in $openWithTypes.Keys) {
    $user.DeleteSubKeyTree("$classes\Orca.$kind", $false)
    foreach ($type in $openWithTypes[$kind]) {
      foreach ($value in @(@("$classes\$type\OpenWithProgids", "Orca.$kind"), @($supportedTypes, $type))) {
        $key = $user.OpenSubKey($value[0], $true)
        if ($key) { $key.DeleteValue($value[1], $false); $key.Dispose() }
      }
    }
  }
}

# The app's ProgIDs open $exe, as Windows itself resolves them, and each file type lists them.
function Assert-OpenWith([string] $app, [string] $exe, [string] $after) {
  foreach ($kind in $openWithTypes.Keys) {
    $command = [OpenWithEntry]::Command("$app.$kind")
    if ($command -ne "`"$exe`" `"%1`"") { throw "$app.$kind opens '$command' after $after, expected $exe" }
    foreach ($type in $openWithTypes[$kind]) {
      if (-not (Test-UserClassValue "$classes\$type\OpenWithProgids" "$app.$kind")) { throw "$type lost $app.$kind after $after" }
    }
  }
  Write-Host "$app.Markdown and $app.Tabular open $exe after $after"
}

function Assert-StockOpenWith([string] $after) {
  Assert-OpenWith 'Orca' $stockExe $after
  foreach ($kind in $openWithTypes.Keys) {
    if ((Get-UserClassValue "$classes\Orca.$kind\shell\open" '') -ne 'Open with Orca') { throw "Stock Orca's $kind entry has another name after $after" }
    if ((Get-UserClassValue "$classes\Orca.$kind\DefaultIcon" '') -ne "$stockExe,0") { throw "Stock Orca's $kind entry has another icon after $after" }
    foreach ($type in $openWithTypes[$kind]) {
      if (-not (Test-UserClassValue $supportedTypes $type)) { throw "Orca.exe no longer supports $type after $after" }
    }
  }
}

# No entry of Blackfish's own is left, and no shared one that opens it.
function Assert-NoBlackfishOpenWith([string] $exe, [string] $after) {
  foreach ($kind in $openWithTypes.Keys) {
    if ($null -ne (Get-UserClassValue "$classes\Blackfish.$kind" '')) { throw "Blackfish.$kind is still there after $after" }
    if ((Get-UserClassValue "$classes\Orca.$kind\shell\open\command" '') -eq "`"$exe`" `"%1`"") { throw "Orca.$kind still opens $exe after $after" }
    foreach ($type in $openWithTypes[$kind]) {
      if (Test-UserClassValue "$classes\$type\OpenWithProgids" "Blackfish.$kind") { throw "$type still lists Blackfish.$kind after $after" }
    }
  }
  Write-Host "No Blackfish Open with entry after $after"
}

# A running Orca.exe (a copy of Node.js), its install and registration, and a terminal-host copy.
function Start-StockOrca {
  Set-SharedOpenWith $stockExe
  New-Item -ItemType Directory -Force -Path (Join-Path $stockDir 'resources'), $stockMirror | Out-Null
  Copy-Item (Get-Command node.exe).Source $stockExe -Force
  $stockFiles | Select-Object -Skip 1 | ForEach-Object { Set-Content -LiteralPath $_ -Value 'stock Orca' }
  New-Item -Path $stockKey -Force | Out-Null
  Set-ItemProperty -Path $stockKey -Name InstallLocation -Value $stockDir
  $script:stockHashes = @($stockFiles | ForEach-Object { (Get-FileHash -LiteralPath $_).Hash })
  $script:stockCount = @(Get-ChildItem $stockDir -Recurse).Count
  $script:stockApp = Start-Process -FilePath $stockExe -ArgumentList '-e', '"setInterval(()=>{},1000)"' -PassThru -WindowStyle Hidden
  Start-Sleep -Seconds 1
  if ($stockApp.HasExited) { throw 'The stand-in stock Orca did not start' }
}

function Assert-StockOrca([string] $after) {
  for ($i = 0; $i -lt $stockFiles.Count; $i++) {
    if (-not (Test-Path -LiteralPath $stockFiles[$i])) { throw "Stock Orca lost $($stockFiles[$i]) after $after" }
    if ((Get-FileHash -LiteralPath $stockFiles[$i]).Hash -ne $stockHashes[$i]) { throw "Stock Orca's $($stockFiles[$i]) changed after $after" }
  }
  if (@(Get-ChildItem $stockDir -Recurse).Count -ne $stockCount) { throw "Stock Orca's folder has other files after $after" }
  if ((Get-ItemProperty $stockKey).InstallLocation -ne $stockDir) { throw "Stock Orca's registration changed after $after" }
  if ($stockApp.HasExited) { throw "The running stock Orca was stopped by $after" }
  Assert-StockOpenWith $after
  Write-Host "Stock Orca untouched after $after"
}

function Stop-StockOrca {
  if (-not $stockApp.HasExited) { Stop-Process -Id $stockApp.Id -Force; $stockApp.WaitForExit() }
}

# BAD-2130: a background wsl.exe as each app leaves one running (a copy of Node.js with the holder's
# argv; the runner has no distro), recorded in Blackfish's data folder and in stock Orca's.
$holderDir = Join-Path ([IO.Path]::GetTempPath()) 'blackfish-wsl-stand-in'

function Start-WslHolder([string] $dataFolder, [string] $distro) {
  New-Item -ItemType Directory -Force -Path $holderDir | Out-Null
  $exe = Join-Path $holderDir 'wsl.exe'
  if (-not (Test-Path $exe)) { Copy-Item (Get-Command node.exe).Source $exe }
  $process = Start-Process -FilePath $exe -PassThru -WindowStyle Hidden `
    -ArgumentList '-e', '"setInterval(()=>{},1000)"', '--', '-d', $distro, 'orca-wsl-distro-holder'
  $record = Join-Path $env:APPDATA "$dataFolder\wsl-distro-holders\$distro.json"
  New-Item -ItemType Directory -Force -Path (Split-Path $record) | Out-Null
  @{ version = 1; distro = $distro; pid = $process.Id; creationTimeMs = $null; startedAtMs = 1 } |
    ConvertTo-Json -Compress | Set-Content -LiteralPath $record
  Start-Sleep -Seconds 1
  if ($process.HasExited) { throw "The stand-in $distro holder did not start" }
  @{ Process = $process; Record = $record }
}

function Start-WslHolders {
  $script:ownHolder = Start-WslHolder 'Orca Fork' 'blackfish-stand-in'
  $script:stockHolder = Start-WslHolder 'orca' 'stock-stand-in'
}

# Blackfish's uninstall ends what its own record names, and nothing of stock Orca's.
function Assert-WslHolders([string] $after) {
  try {
    if (-not $ownHolder.Process.WaitForExit(5000)) { throw "Blackfish's WSL process still runs after $after" }
    if (Test-Path -LiteralPath $ownHolder.Record) { throw "Blackfish's WSL record is still there after $after" }
    if ($stockHolder.Process.HasExited) { throw "Stock Orca's WSL process was stopped by $after" }
    if (-not (Test-Path -LiteralPath $stockHolder.Record)) { throw "Stock Orca lost its WSL record after $after" }
    Write-Host "Blackfish's WSL process ended, stock Orca's untouched after $after"
  } finally { Stop-WslHolders }
}

function Stop-WslHolders {
  foreach ($holder in @($ownHolder, $stockHolder)) {
    if (-not $holder) { continue }
    if (-not $holder.Process.HasExited) { Stop-Process -Id $holder.Process.Id -Force; $holder.Process.WaitForExit() }
    Remove-Item -LiteralPath $holder.Record -Force -ErrorAction SilentlyContinue
  }
  $script:ownHolder = $script:stockHolder = $null
  # The app must not find a stock data folder it did not have.
  Remove-Item -LiteralPath (Join-Path $env:APPDATA 'orca') -Recurse -Force -ErrorAction SilentlyContinue
}

# What a failed uninstall left: files, registration, whether Orca.exe is held, and who may hold it.
function Show-UninstallLeftovers([string] $folder) {
  $files = @(Get-ChildItem $folder -Recurse -File)
  Write-Host "Left in ${folder}: $($files.Count) files"
  $files | Select-Object -First 15 | ForEach-Object { Write-Host "  $($_.FullName)" }
  $entries = @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' | Get-ItemProperty |
    Where-Object { $_.DisplayName -like 'Blackfish*' })
  Write-Host "Uninstall entries: $($entries.Count)"
  try { [IO.File]::Open((Join-Path $folder 'Orca.exe'), 'Open', 'ReadWrite', 'None').Dispose(); Write-Host 'Orca.exe is not held' }
  catch { Write-Host "Orca.exe: $($_.Exception.InnerException.Message)" }
  Get-CimInstance Win32_Process |
    Where-Object { "$($_.Name) $($_.ExecutablePath) $($_.CommandLine)" -match 'orca|blackfish|Au_|Un_|setup' } |
    ForEach-Object { Write-Host "  $($_.ProcessId) (parent $($_.ParentProcessId), $($_.CreationDate)) $($_.ExecutablePath): $($_.CommandLine)" }
  Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Orca') -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  LOCALAPPDATA\Orca: $($_.Name)" }
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class OpenWithEntry {
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] static extern int AssocQueryStringW(uint flags, int kind, string progId, string verb, StringBuilder text, ref uint size);
  // The open command Windows resolves for a ProgID, or "" (ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_COMMAND).
  public static string Command(string progId) {
    uint size = 2048;
    var text = new StringBuilder((int)size);
    return AssocQueryStringW(0x400, 1, progId, "open", text, ref size) == 0 ? text.ToString() : "";
  }
}
public static class InstallerPage {
  delegate bool EnumProc(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc visit, IntPtr data);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeoutW(IntPtr window, uint message, IntPtr size, StringBuilder text, uint flags, uint timeout, out IntPtr result);
  // The text of the page's folder box, or "" while there is none.
  public static string Folder(IntPtr dialog) {
    var folder = "";
    EnumChildWindows(dialog, (window, data) => {
      var name = new StringBuilder(64);
      GetClassNameW(window, name, name.Capacity);
      if (name.ToString() != "Edit") return true;
      var text = new StringBuilder(1024);
      IntPtr result;
      SendMessageTimeoutW(window, 0x000D, (IntPtr)text.Capacity, text, 2, 2000, out result);
      if (text.ToString().IndexOf('\\') < 0) return true;
      folder = text.ToString();
      return false;
    }, IntPtr.Zero);
    return folder;
  }
}
'@

# Opens the installer as a person does, reads the folder it offers and closes it, installing nothing.
function Get-OfferedInstallFolder([string] $installer) {
  $setup = Start-Process -FilePath $installer -PassThru
  try {
    $deadline = (Get-Date).AddSeconds(60)
    while ((Get-Date) -lt $deadline -and -not $setup.HasExited) {
      $setup.Refresh()
      if ($setup.MainWindowHandle -ne 0) {
        $folder = [InstallerPage]::Folder($setup.MainWindowHandle)
        if ($folder) { return $folder }
      }
      Start-Sleep -Milliseconds 500
    }
    throw 'The installer showed no folder page'
  } finally {
    if (-not $setup.HasExited) { Stop-Process -Id $setup.Id -Force; $setup.WaitForExit() }
  }
}
