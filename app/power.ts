// SPDX-License-Identifier: GPL-3.0-only
// Estimated power on Windows, main process. Battery: CallNtPowerInformation(SystemBatteryState) through one PowerShell
// helper (Add-Type P/Invoke, no native npm module, no admin rights). NVIDIA: the driver's own nvidia-smi.
// Nothing here starts a process while the toggle is off. nvidia-smi is never run during a battery measurement: it can
// wake a sleeping laptop GPU and raise the draw that is being measured.
// AMD is not read: the user-mode ADL library refuses the power sensors on integrated graphics, and where it does answer
// there the figure covers the whole chip, CPU included.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseNvidiaLine, type GpuLine, type WindowsBattery } from '../core/power/readings';
import { GPU_MARGIN, summarise, type Sample } from '../core/power/stats';
import type { GpuResult, PowerCheck, PowerEvent, PowerRaw } from './shared';

const CSHARP = String.raw`
using System;
using System.Runtime.InteropServices;
public static class GgxrPower {
  [DllImport("powrprof.dll")] static extern int CallNtPowerInformation(int level, IntPtr inBuf, int inLen, byte[] outBuf, int outLen);
  static string B(byte b) { return b != 0 ? "true" : "false"; }
  // SYSTEM_BATTERY_STATE: AcOnLine, BatteryPresent, Charging, Discharging, Spare[3], Tag, MaxCapacity, RemainingCapacity, Rate, ...
  public static bool Present() { byte[] b = new byte[32]; return CallNtPowerInformation(5, IntPtr.Zero, 0, b, 32) == 0 && b[1] != 0; }
  public static string Read() {
    byte[] b = new byte[32];
    int rc = CallNtPowerInformation(5, IntPtr.Zero, 0, b, 32);
    if (rc != 0) return "\"error\":" + rc;
    return "\"acOnline\":" + B(b[0]) + ",\"present\":" + B(b[1]) + ",\"charging\":" + B(b[2]) + ",\"discharging\":" + B(b[3])
      + ",\"maxCapacity\":" + BitConverter.ToUInt32(b, 8) + ",\"rate\":" + BitConverter.ToInt32(b, 16);
  }
}
`;

/** The helper ends on its own after `count` readings, so it cannot outlive a crashed app for long. */
export const batteryScript = (count: number, intervalMs: number): string => `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${CSHARP}
'@
$relative = 'false'
if ([GgxrPower]::Present()) {
  try { foreach ($b in (Get-CimInstance -Namespace root/wmi -ClassName BatteryStaticData)) { if ($b.Capabilities -band 0x40000000) { $relative = 'true' } } } catch { }
}
$bright = 'null'
for ($i = 0; $i -lt ${Math.round(count)}; $i++) {
  if ($i % 5 -eq 0) {
    $bright = 'null'
    try { $m = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness | Where-Object { $_.Active } | Select-Object -First 1; if ($m) { $bright = [string][int]$m.CurrentBrightness } } catch { }
  }
  [Console]::Out.WriteLine('{' + [GgxrPower]::Read() + ',"relative":' + $relative + ',"brightness":' + $bright + '}')
  if ($i -lt ${Math.round(count) - 1}) { Start-Sleep -Milliseconds ${Math.round(intervalMs)} }
}
`;

/** One helper line, or null when it is not a complete reading. */
export function parseBatteryLine(line: string, t: number): PowerRaw | null {
  let j: Record<string, unknown>;
  try { const v: unknown = JSON.parse(line); if (typeof v !== 'object' || v === null) return null; j = v as Record<string, unknown>; } catch { return null; }
  const bool = (k: keyof WindowsBattery): boolean => j[k] === true;
  if (typeof j.present !== 'boolean' || typeof j.rate !== 'number' || typeof j.maxCapacity !== 'number') return null;
  const br = j.brightness;
  return {
    t,
    battery: { present: j.present, acOnline: bool('acOnline'), charging: bool('charging'), discharging: bool('discharging'), maxCapacity: j.maxCapacity, rate: j.rate, relative: bool('relative') },
    brightness: typeof br === 'number' && br >= 0 && br <= 100 ? br : null,
  };
}

/** The driver's own nvidia-smi: the two folders NVIDIA installs it to, never whatever is first on PATH. */
export function nvidiaSmiPath(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync): string | null {
  const list = [
    path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe'),
    path.win32.join(env.ProgramFiles || 'C:\\Program Files', 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'),
  ];
  return list.find((p) => exists(p)) ?? null;
}
export const NVIDIA_ARGS: readonly string[] = ['--query-gpu=index,name,power.draw', '--format=csv,noheader,nounits', '-lms', '1000'];
export const GPU_SAMPLES = 10;

/** Averages the polled lines per GPU. A GPU with any unusable reading is "not available" rather than half measured. */
export function summariseGpus(lines: readonly { t: number; line: GpuLine }[]): GpuResult['gpus'] {
  const by = new Map<number, { name: string; samples: Sample[]; bad: boolean }>();
  for (const { t, line } of lines) {
    const g = by.get(line.index) ?? { name: line.name, samples: [], bad: false };
    if (line.watts === null) g.bad = true; else g.samples.push({ t, w: line.watts, key: String(line.watts) });
    by.set(line.index, g);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([, g]) => {
    const s = g.bad ? null : summarise(g.samples, GPU_MARGIN);
    return { name: g.name, ...(s ? { watts: s.mean, plusMinus: s.plusMinus, updates: s.updates, seconds: s.seconds } : {}) };
  });
}

// ---- process control ------------------------------------------------------------------------------------------------

export interface Proc { onLine(cb: (line: string) => void): void; onExit(cb: () => void): void; kill(): void }

/** A hidden child process read line by line. */
export function spawnLines(cmd: string, args: readonly string[]): Proc {
  const c = spawn(cmd, [...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const lineCbs: ((l: string) => void)[] = [];
  const exitCbs: (() => void)[] = [];
  let buf = '';
  let gone = false;
  const exit = (): void => { if (!gone) { gone = true; for (const cb of exitCbs) cb(); } };
  c.stdout.setEncoding('utf8');
  c.stdout.on('data', (d: string) => {
    buf += d;
    const parts = buf.split(/\r?\n/);
    buf = parts.pop() ?? '';
    for (const l of parts) if (l.trim()) for (const cb of lineCbs) cb(l);
  });
  c.on('error', exit);
  c.on('close', exit);
  return { onLine: (cb) => { lineCbs.push(cb); }, onExit: (cb) => { exitCbs.push(cb); }, kill: () => { c.kill(); } };
}

export interface PowerDeps {
  spawn(cmd: string, args: readonly string[]): Proc;
  nvidiaSmi(): string | null;
  /** Other graphics makers in this PC (their power is not read). */
  otherGpus(): Promise<string[]>;
  emit(e: PowerEvent): void;
  now(): number;
  supported: boolean;
}

export const SAMPLE_MS = 2000;
/** Longest step (135 s) plus start-up, with room to spare. */
const MAX_SAMPLES = 120;
const OFF = 'Estimated power is turned off.';
const BUSY = 'A battery measurement is running. The GPU is not read until it ends, because reading it can raise the draw.';

const powershell = (): string => path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const psArgs = (script: string): string[] => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];

export class PowerMonitor {
  private on = false;
  private session: Proc | null = null;
  private checking: Proc | null = null;
  private gpuProc: Proc | null = null;
  /** The GPU reading was stopped from outside (measurement started, toggle off). */
  private gpuCut = false;

  constructor(private readonly d: PowerDeps) {}

  get enabled(): boolean { return this.on; }
  setEnabled(on: boolean): void { this.on = on; if (!on) this.stopAll(); }
  get measuring(): boolean { return this.session !== null; }

  /** One battery reading. */
  check(): Promise<PowerCheck> {
    if (!this.on) return Promise.resolve({ ok: false, error: OFF });
    if (!this.d.supported) return Promise.resolve({ ok: false, error: 'Not available on this system.' });
    if (this.session || this.checking) return Promise.resolve({ ok: false, error: 'A reading is already running.' });
    return new Promise((resolve) => {
      const p = this.d.spawn(powershell(), psArgs(batteryScript(1, 0)));
      this.checking = p;
      let raw: PowerRaw | null = null;
      const timer = setTimeout(() => p.kill(), 25_000);
      p.onLine((l) => { raw = parseBatteryLine(l, this.d.now()) ?? raw; });
      p.onExit(() => {
        clearTimeout(timer);
        if (this.checking === p) this.checking = null;
        resolve(this.on && raw ? { ok: true, raw } : { ok: false, error: this.on ? 'Windows did not return a battery reading.' : OFF });
      });
    });
  }

  /** Starts a run of readings for one measurement step; they arrive as events. */
  start(): string | null {
    if (!this.on) return OFF;
    if (!this.d.supported) return 'Not available on this system.';
    this.stop();
    this.cutGpu();
    const p = this.d.spawn(powershell(), psArgs(batteryScript(MAX_SAMPLES, SAMPLE_MS)));
    this.session = p;
    p.onLine((l) => { const raw = this.session === p ? parseBatteryLine(l, this.d.now()) : null; if (raw) this.d.emit({ type: 'sample', raw }); });
    p.onExit(() => { if (this.session === p) { this.session = null; this.d.emit({ type: 'ended' }); } });
    return null;
  }

  stop(): void { const p = this.session; this.session = null; p?.kill(); }

  async gpu(): Promise<GpuResult> {
    if (!this.on) return { ok: false, error: OFF, gpus: [] };
    if (this.session) return { ok: false, error: BUSY, gpus: [] };
    if (this.gpuProc) return { ok: false, error: 'A GPU reading is already running.', gpus: [] };
    const others = (await this.d.otherGpus()).map((name) => ({ name }));
    // Checked again: a battery measurement or the toggle may have changed while waiting.
    if (!this.on) return { ok: false, error: OFF, gpus: [] };
    if (this.session || this.gpuProc) return { ok: false, error: BUSY, gpus: [] };
    const exe = this.d.supported ? this.d.nvidiaSmi() : null;
    if (!exe) return { ok: true, gpus: others };
    return new Promise((resolve) => {
      const p = this.d.spawn(exe, NVIDIA_ARGS);
      this.gpuProc = p;
      this.gpuCut = false;
      const lines: { t: number; line: GpuLine }[] = [];
      let complete = false;
      const timer = setTimeout(() => p.kill(), 30_000);
      p.onLine((l) => {
        const line = parseNvidiaLine(l);
        if (!line) return;
        // A new round starts with the first GPU: stop once every GPU has its full set.
        if (line.index === lines[0]?.line.index && lines.filter((x) => x.line.index === line.index).length >= GPU_SAMPLES) { complete = true; p.kill(); return; }
        lines.push({ t: this.d.now(), line });
      });
      p.onExit(() => {
        clearTimeout(timer);
        if (this.gpuProc === p) this.gpuProc = null;
        if (!this.on) { resolve({ ok: false, error: OFF, gpus: [] }); return; }
        // The tool ended by itself without one GPU line: the driver gives no reading.
        if (!complete && !lines.length && !this.gpuCut) { resolve({ ok: true, gpus: [{ name: 'NVIDIA graphics' }, ...others] }); return; }
        if (!complete) { resolve({ ok: false, error: 'The GPU reading was interrupted.', gpus: [] }); return; }
        resolve({ ok: true, gpus: [...summariseGpus(lines), ...others] });
      });
    });
  }

  stopAll(): void { this.stop(); this.checking?.kill(); this.cutGpu(); }

  private cutGpu(): void { if (this.gpuProc) { this.gpuCut = true; this.gpuProc.kill(); } }
}

/** Names of graphics makers other than NVIDIA from app.getGPUInfo('basic'). */
export function otherGpuNames(info: unknown): string[] {
  const list = (info as { gpuDevice?: { vendorId?: number }[] } | null)?.gpuDevice;
  if (!Array.isArray(list)) return [];
  const ids = new Set(list.map((g) => g?.vendorId));
  return [...(ids.has(0x1002) ? ['AMD graphics'] : []), ...(ids.has(0x8086) ? ['Intel graphics'] : [])];
}

/** The full-screen page shown on every display during the guided steps: one flat grey, no script, nothing that moves. */
export const PATTERN_ID = 'Mid grey, full screen';
export const PATTERN_COLOUR = '#808080';
export const patternUrl = (): string => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><html style="height:100%;background:${PATTERN_COLOUR};cursor:none"><title>Measuring power</title><body style="margin:0;height:100%;display:flex;align-items:flex-end;justify-content:center;font:16px 'Segoe UI',sans-serif;color:#5a5a5a"><p>Measuring power, about 2 minutes. Leave the brightness and the cables alone. Esc, or hold B on a controller, stops it.</p></body></html>`)}`;
