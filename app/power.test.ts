// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { GPU_SAMPLES, NVIDIA_ARGS, PowerMonitor, batteryScript, nvidiaSmiPath, otherGpuNames, parseBatteryLine, patternUrl, summariseGpus, type Proc } from './power';
import type { PowerEvent } from './shared';

class Fake implements Proc {
  line: (l: string) => void = () => undefined;
  exit: () => void = () => undefined;
  killed = false;
  constructor(readonly cmd: string, readonly args: readonly string[]) {}
  onLine(cb: (l: string) => void): void { this.line = cb; }
  onExit(cb: () => void): void { this.exit = cb; }
  kill(): void { if (!this.killed) { this.killed = true; this.exit(); } }
}
const SMI = 'C:\\Windows\\System32\\nvidia-smi.exe';
function rig(smi: string | null = SMI) {
  const procs: Fake[] = [];
  const events: PowerEvent[] = [];
  let t = 0;
  const m = new PowerMonitor({
    spawn: (c, a) => { const p = new Fake(c, a); procs.push(p); return p; },
    nvidiaSmi: () => smi, otherGpus: async () => ['AMD graphics'], emit: (e) => { events.push(e); }, now: () => (t += 1000), supported: true,
  });
  return { m, procs, events };
}
const flush = (): Promise<void> => new Promise((r) => { setTimeout(r, 0); });
const line = '{"acOnline":false,"present":true,"charging":false,"discharging":true,"maxCapacity":50000,"rate":-9400,"relative":false,"brightness":60}';

describe('battery helper', () => {
  it('parses a reading and rejects anything incomplete', () => {
    expect(parseBatteryLine(line, 5)).toEqual({ t: 5, battery: { present: true, acOnline: false, charging: false, discharging: true, maxCapacity: 50000, rate: -9400, relative: false }, brightness: 60 });
    expect(parseBatteryLine('{"error":-1073741790,"relative":false,"brightness":null}', 5)).toBeNull();
    expect(parseBatteryLine('Add-Type : error', 5)).toBeNull();
  });
  it('ends by itself', () => { expect(batteryScript(120, 2000)).toContain('$i -lt 120'); });
});

describe('PowerMonitor', () => {
  it('starts nothing while the toggle is off', async () => {
    const { m, procs } = rig();
    expect((await m.check()).ok).toBe(false);
    expect(m.start()).toMatch(/turned off/);
    expect((await m.gpu()).ok).toBe(false);
    expect(procs).toHaveLength(0);
  });
  it('turning it off stops the running helper at once', () => {
    const { m, procs, events } = rig();
    m.setEnabled(true);
    expect(m.start()).toBeNull();
    procs[0].line(line);
    expect(events.map((e) => e.type)).toEqual(['sample']);
    m.setEnabled(false);
    expect(procs[0].killed).toBe(true);
    procs[0].line(line);
    expect(events).toHaveLength(1);
  });
  it('never runs nvidia-smi during a battery measurement, and a measurement ends a GPU reading', async () => {
    const { m, procs } = rig();
    m.setEnabled(true);
    m.start();
    expect((await m.gpu()).error).toMatch(/battery measurement/);
    expect(procs).toHaveLength(1);
    m.stop();
    const g = m.gpu();
    await flush();
    expect(procs[1].cmd).toBe(SMI);
    expect(procs[1].args).toEqual(NVIDIA_ARGS);
    m.start();
    expect(procs[1].killed).toBe(true);
    expect((await g).gpus).toEqual([]);
  });
  it('does not start nvidia-smi when a measurement begins while it looks for GPUs', async () => {
    const { m, procs } = rig();
    m.setEnabled(true);
    const g = m.gpu();
    m.start();
    expect((await g).ok).toBe(false);
    expect(procs).toHaveLength(1);
  });
  it('averages each GPU on its own, then stops the tool', async () => {
    const { m, procs } = rig();
    m.setEnabled(true);
    const g = m.gpu();
    await flush();
    for (let i = 0; i <= GPU_SAMPLES; i++) { procs[0].line(`0, Big, ${i % 2 ? 21 : 19}.00`); procs[0].line('1, Small, [N/A]'); }
    expect(procs[0].killed).toBe(true);
    const r = await g;
    expect(r.gpus).toHaveLength(3);
    expect(r.gpus[0]).toMatchObject({ name: 'Big', watts: 20 });
    expect(r.gpus[1]).toEqual({ name: 'Small' });
    expect(r.gpus[2]).toEqual({ name: 'AMD graphics' });
  });
  it('no NVIDIA tool means not available, without starting anything', async () => {
    const { m, procs } = rig(null);
    m.setEnabled(true);
    expect(await m.gpu()).toEqual({ ok: true, gpus: [{ name: 'AMD graphics' }] });
    expect(procs).toHaveLength(0);
  });
});

describe('helpers', () => {
  it('uses only the install folders of nvidia-smi', () => {
    const env = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', PATH: 'C:\\elsewhere' };
    expect(nvidiaSmiPath(env, () => true)).toBe(SMI);
    expect(nvidiaSmiPath(env, (p) => p.includes('NVSMI'))).toBe('C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe');
    expect(nvidiaSmiPath(env, () => false)).toBeNull();
  });
  it('names other graphics makers', () => {
    expect(otherGpuNames({ gpuDevice: [{ vendorId: 0x10de }, { vendorId: 0x1002 }] })).toEqual(['AMD graphics']);
    expect(otherGpuNames(null)).toEqual([]);
  });
  it('a GPU with one unusable reading has no number', () => {
    expect(summariseGpus([{ t: 0, line: { index: 0, name: 'G', watts: 5 } }, { t: 1, line: { index: 0, name: 'G', watts: null } }])).toEqual([{ name: 'G' }]);
  });
  it('the pattern page has no script', () => { expect(decodeURIComponent(patternUrl())).not.toMatch(/<script/i); });
});
