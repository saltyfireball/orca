# BAD-1973: checks the Authenticode signature of each -File (required) and of every .exe under
# each -Tree, as a signed (Azure) Windows build must ship them. It reads each file with
# Get-AuthenticodeSignature and leaves the decision (Valid, signer CN equals
# FORK_WIN_PUBLISHER_NAME, timestamped) and the table to windows-fork-build.cjs authenticode.
# electron-builder signs executables only (no win.signExts), so DLLs are not checked.
param(
  [Parameter(Mandatory = $true)][string]$Label,
  [string[]]$File = @(),
  [string[]]$Tree = @()
)
$ErrorActionPreference = 'Stop'

$paths = [System.Collections.Generic.List[object]]::new()
foreach ($path in $File) { $paths.Add(@{ Path = $path; Root = $null }) }
foreach ($root in $Tree) {
  if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw "No folder $root to check" }
  $full = (Resolve-Path -LiteralPath $root).Path
  Get-ChildItem -LiteralPath $full -Recurse -File -Filter '*.exe' | Sort-Object FullName | ForEach-Object {
    $paths.Add(@{ Path = $_.FullName; Root = $full })
  }
}

$seen = @{}
$rows = foreach ($entry in $paths) {
  $exists = Test-Path -LiteralPath $entry.Path -PathType Leaf
  $key = if ($exists) { (Resolve-Path -LiteralPath $entry.Path).Path } else { $entry.Path }
  if ($seen.ContainsKey($key)) { continue }
  $seen[$key] = $true
  $name = if ($entry.Root) {
    (Split-Path -Leaf $entry.Root) + '\' + $key.Substring($entry.Root.Length).TrimStart('\')
  } else { $entry.Path }
  if (-not $exists) {
    [pscustomobject]@{ file = $name; status = 'Missing'; subject = $null; timestamped = $false }
    continue
  }
  $signature = Get-AuthenticodeSignature -LiteralPath $key
  [pscustomobject]@{
    file        = $name
    status      = "$($signature.Status)"
    subject     = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { $null }
    timestamped = $null -ne $signature.TimeStamperCertificate
  }
}

$out = Join-Path ([System.IO.Path]::GetTempPath()) "authenticode-$Label-$PID.json"
ConvertTo-Json -InputObject @($rows) -Depth 3 | Set-Content -LiteralPath $out -Encoding utf8
Write-Host "Authenticode ($Label)"
& node (Join-Path $PSScriptRoot 'windows-fork-build.cjs') authenticode $out
$code = $LASTEXITCODE
Remove-Item -LiteralPath $out -ErrorAction SilentlyContinue
if ($code -ne 0) { throw "Authenticode check failed ($Label)" }
