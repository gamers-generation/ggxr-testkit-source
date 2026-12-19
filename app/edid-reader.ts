// SPDX-License-Identifier: GPL-3.0-only
// Reads raw EDIDs of the currently active displays (main process only). Async, never throws, no network.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseEdid } from './edid';
import type { MatchCandidate } from './display-match';

const PS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$active = @{}
Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorID | ForEach-Object { $active[($_.InstanceName -replace '_\\d+$','').ToUpper()] = $true }
$tech = @{}
Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorConnectionParams | ForEach-Object { $tech[($_.InstanceName -replace '_\\d+$','').ToUpper()] = [int64]$_.VideoOutputTechnology }
$rows = @()
Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Enum\\DISPLAY' | ForEach-Object {
  $code = $_.PSChildName
  Get-ChildItem $_.PSPath | ForEach-Object {
    $inst = $_.PSChildName
    $e = (Get-ItemProperty -Path (Join-Path $_.PSPath 'Device Parameters') -Name EDID).EDID
    if ($e) {
      $key = ('DISPLAY\\' + $code + '\\' + $inst).ToUpper()
      if ($active.ContainsKey($key)) {
        $t = -1
        if ($tech.ContainsKey($key)) { $t = $tech[$key] }
        $rows += [pscustomobject]@{ id = $key; tech = $t; hex = (($e | ForEach-Object { $_.ToString('x2') }) -join '') }
      }
    }
  }
}
ConvertTo-Json -InputObject @($rows) -Compress
`;

function run(cmd: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

const hexToBytes = (hex: string): Uint8Array => Uint8Array.from((hex.match(/../g) ?? []).map((h) => parseInt(h, 16)));

async function readWindows(): Promise<MatchCandidate[]> {
  const encoded = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], 20000);
  const text = out.trim();
  if (!text) return [];
  const parsed = JSON.parse(text) as { id: string; tech: number; hex: string } | { id: string; tech: number; hex: string }[];
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const seen = new Set<string>();
  const res: MatchCandidate[] = [];
  for (const row of list) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const identity = parseEdid(hexToBytes(row.hex));
    if (!identity.productCode) continue;
    // VideoOutputTechnology: 0x80000000 internal, 6 LVDS, 11 DisplayPort embedded (eDP).
    const internal = row.tech === 2147483648 || row.tech === -2147483648 || row.tech === 6 || row.tech === 11;
    res.push({ identity, internal });
  }
  return res;
}

async function readLinux(): Promise<MatchCandidate[]> {
  const base = '/sys/class/drm';
  const res: MatchCandidate[] = [];
  for (const name of await fs.promises.readdir(base)) {
    try {
      const dir = path.join(base, name);
      const status = (await fs.promises.readFile(path.join(dir, 'status'), 'utf8')).trim();
      if (status !== 'connected') continue;
      const identity = parseEdid(new Uint8Array(await fs.promises.readFile(path.join(dir, 'edid'))));
      if (!identity.productCode) continue;
      res.push({ identity, internal: /(eDP|LVDS|DSI)/i.test(name) });
    } catch { /* connector without edid */ }
  }
  return res;
}

export async function readEdids(): Promise<MatchCandidate[]> {
  try {
    if (process.platform === 'win32') return await readWindows();
    if (process.platform === 'linux') return await readLinux();
  } catch (err) {
    console.warn('[edid] read failed:', String(err));
  }
  return [];
}
