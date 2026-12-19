# SPDX-License-Identifier: GPL-3.0-only
# QA for the self-contained zip: extract a zip into a fresh folder, run the app three ways, and check that it wrote
# only into <extract>\data and nothing new into %APPDATA%, %LOCALAPPDATA% or Documents.
#   powershell -File scripts\portable-check.ps1 -Zip "release\local\<productName> 0.1.0.zip" -Dest release\portable-qa\local
param([Parameter(Mandatory)][string]$Zip, [Parameter(Mandatory)][string]$Dest, [int]$Seconds = 20)
$ErrorActionPreference = 'Stop'
$sevenZip = if ($env:SEVENZIP) { $env:SEVENZIP } else { 'C:\Program Files\7-Zip\7z.exe' }
$docs = [Environment]::GetFolderPath('MyDocuments')

function Get-Snapshot {
  $roots = @()
  foreach ($base in @($env:APPDATA, $env:LOCALAPPDATA, $docs)) {
    $roots += Get-ChildItem -LiteralPath $base -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'ggxr|GGXR' }
  }
  $map = @{}
  foreach ($r in $roots) {
    $map[$r.FullName] = "$($r.LastWriteTimeUtc.Ticks)"
    Get-ChildItem -LiteralPath $r.FullName -Recurse -Force -File -ErrorAction SilentlyContinue | ForEach-Object { $map[$_.FullName] = "$($_.LastWriteTimeUtc.Ticks)/$($_.Length)" }
  }
  return $map
}
function Compare-Snapshot($a, $b) {
  $changed = @()
  foreach ($k in $b.Keys) { if (-not $a.ContainsKey($k)) { $changed += "NEW  $k" } elseif ($a[$k] -ne $b[$k]) { $changed += "MOD  $k" } }
  return $changed
}
function Invoke-App($exe, [string[]]$appArgs, [int]$waitSec, [switch]$UntilExit) {
  $p = if ($appArgs.Count) { Start-Process -FilePath $exe -ArgumentList $appArgs -PassThru } else { Start-Process -FilePath $exe -PassThru }
  if ($UntilExit) { if (-not $p.WaitForExit($waitSec * 1000)) { Write-Host "  timeout, killing"; $p.Kill() } }
  else {
    Start-Sleep -Seconds $waitSec
    $null = $p.CloseMainWindow(); if (-not $p.WaitForExit(10000)) { $p.Kill() }
  }
  # Wait for every child process of this exe to go away before the next snapshot.
  $name = [IO.Path]::GetFileNameWithoutExtension($exe)
  for ($i = 0; $i -lt 30 -and (Get-Process -Name $name -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
  Get-Process -Name $name -ErrorAction SilentlyContinue | Stop-Process -Force
}

if (Test-Path -LiteralPath $Dest) { Remove-Item -LiteralPath $Dest -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
$Dest = (Resolve-Path -LiteralPath $Dest).Path
& $sevenZip x -y -bso0 -bsp0 "-o$Dest" $Zip
if ($LASTEXITCODE -ne 0) { throw "7z extract failed" }
$exe = Get-ChildItem -LiteralPath $Dest -Filter '*.exe' | Where-Object { $_.Name -like 'GGXR Test Kit*' } | Select-Object -First 1
if (-not (Test-Path -LiteralPath (Join-Path $Dest 'portable.flag'))) { throw 'portable.flag missing after extract' }
if (Test-Path -LiteralPath (Join-Path $Dest 'data')) { throw 'data folder already present in the zip' }
Write-Host "extracted to $Dest ($($exe.Name))"

$before = Get-Snapshot
$fail = 0
Write-Host "run 1: plain launch, $Seconds s"
Invoke-App $exe.FullName @() $Seconds
Write-Host "run 2: --instance=alt, $Seconds s"
Invoke-App $exe.FullName @('--instance=alt') $Seconds
$qaOut = Join-Path $Dest 'qa-quick.json'
Write-Host "run 3: --ggxr-qa quick check (offscreen)"
$payload = (@{ mode = 'quick'; out = $qaOut } | ConvertTo-Json -Compress).Replace('"', '\"')
Invoke-App $exe.FullName @("--ggxr-qa=$payload") 300 -UntilExit
$after = Get-Snapshot

$diff = Compare-Snapshot $before $after
if ($diff.Count) { Write-Host "FAIL: changes outside the extract folder:"; $diff | ForEach-Object { Write-Host "  $_" }; $fail++ }
else { Write-Host "OK: nothing new or changed under %APPDATA%, %LOCALAPPDATA% or Documents (ggxr folders)" }

$data = Join-Path $Dest 'data'
$checks = [ordered]@{
  'data\ created'                  = Test-Path -LiteralPath $data
  'data\window-state.json'         = Test-Path -LiteralPath (Join-Path $data 'window-state.json')
  'data\Local Storage (renderer)'  = Test-Path -LiteralPath (Join-Path $data 'Local Storage')
  'data\alt\ (--instance)'         = Test-Path -LiteralPath (Join-Path $data 'alt')
  'data\qa-run\ (QA override)'     = Test-Path -LiteralPath (Join-Path $data 'qa-run')
  'qa report in data\qa-run\reports' = [bool](Get-ChildItem -LiteralPath (Join-Path $data 'qa-run\reports') -Filter '*.html' -ErrorAction SilentlyContinue)
  'qa result json'                 = Test-Path -LiteralPath $qaOut
}
foreach ($k in $checks.Keys) { $ok = $checks[$k]; Write-Host ("  {0,-34} {1}" -f $k, $(if ($ok) { 'ok' } else { 'MISSING' })); if (-not $ok) { $fail++ } }
Write-Host "data folder: $([math]::Round(((Get-ChildItem -LiteralPath $data -Recurse -Force -File | Measure-Object Length -Sum).Sum / 1MB), 1)) MB, top level: $((Get-ChildItem -LiteralPath $data -Force | ForEach-Object Name) -join ', ')"
if ($fail) { Write-Host "RESULT: FAIL ($fail)"; exit 1 } else { Write-Host 'RESULT: PASS' }
