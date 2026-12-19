// SPDX-License-Identifier: GPL-3.0-only
// Runs a PowerShell script (Windows only, main process only) with -EncodedCommand, like app/edid-reader.ts. No network.
import { execFile } from 'node:child_process';

export function runPowerShell(script: string, timeoutMs: number): Promise<string> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
  });
}

/** Last JSON object line of PowerShell output (Add-Type can print warnings before it). */
export function lastJsonLine(out: string): unknown {
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{') || l.startsWith('['));
  if (lines.length === 0) throw new Error('no JSON in PowerShell output');
  return JSON.parse(lines[lines.length - 1]);
}
