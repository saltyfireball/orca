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

# A running Orca.exe (a copy of Node.js), its install and registration, and a terminal-host copy.
function Start-StockOrca {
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
  Write-Host "Stock Orca untouched after $after"
}

function Stop-StockOrca {
  if (-not $stockApp.HasExited) { Stop-Process -Id $stockApp.Id -Force; $stockApp.WaitForExit() }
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
