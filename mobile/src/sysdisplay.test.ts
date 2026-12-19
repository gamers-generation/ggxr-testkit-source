// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  capabilityRows, changeWithKeep, Journal, looksFailed, opFor, parseProbe, parseUserMode, parseWmDensity, parseWmSize, resetAll,
  type HelperReply, type HelperResult, type KV, type SysValue,
} from './sysdisplay';
import type { KeepRevertOutcome } from './keep-revert';

const res = (argv: string[], out: string, exit = 0): HelperResult => ({ argv, exit, out });

const DISPLAY_HELP = `Display manager commands:
  help
  set-brightness BRIGHTNESS
  set-user-preferred-display-mode WIDTH HEIGHT REFRESH-RATE DISPLAY_ID (optional)
  clear-user-preferred-display-mode DISPLAY_ID (optional)
  get-user-preferred-display-mode DISPLAY_ID (optional)
`;
const WINDOW_HELP = `Window manager (window) commands:
  help
      Print this help text.
  size [reset|WxH|WdpxHdp] [-d DISPLAY_ID]
    Return or override display size.
  density [reset|DENSITY] [-d DISPLAY_ID]
    Return or override display density.
`;

function probeResults(over: Partial<Record<string, string | null>> = {}, displayHelp = DISPLAY_HELP): HelperResult[] {
  const keys = ['force_desktop_mode_on_external_displays', 'enable_freeform_support', 'force_resizable_activities', 'mirror_built_in_display'];
  return [
    res(['getprop', 'ro.build.version.sdk'], '36\n'),
    res(['cmd', 'display', 'help'], displayHelp),
    res(['cmd', 'window', 'help'], WINDOW_HELP),
    ...keys.map((k) => res(['settings', 'get', k === 'mirror_built_in_display' ? 'secure' : 'global', k], `${over[k] ?? 'null'}\n`)),
  ];
}

describe('probe parsing', () => {
  it('reads Android 13+ display and window help', () => {
    const p = parseProbe(probeResults({ force_resizable_activities: '1' }));
    expect(p.sdk).toBe(36);
    expect(p).toMatchObject({ userMode: true, userModeGet: true, wmSize: true, wmDensity: true, wmPerDisplay: true });
    expect(p.settings.force_resizable_activities).toBe('1');
    expect(p.settings.enable_freeform_support).toBeNull();
  });
  it('treats an older cmd display, failures and missing commands as not available', () => {
    const rs = probeResults({}, 'Display manager commands:\n  set-brightness BRIGHTNESS\n');
    rs[2] = res(['cmd', 'window', 'help'], 'cmd: Can\'t find service: window', 255);
    const p = parseProbe(rs);
    expect(p).toMatchObject({ userMode: false, wmSize: false, wmDensity: false, wmPerDisplay: false });
    expect(parseProbe([]).sdk).toBe(0);
  });
  it('capability rows: helper-only rows wait for the probe; mirror needs the key present', () => {
    const caps = { sdkInt: 34, wirelessDebuggingSupported: true, hasKey: false, helperRunning: false, developerOptions: true };
    expect(capabilityRows(caps, null).at(-1)?.state).toBe('unknown');
    const rows = capabilityRows(caps, parseProbe(probeResults()));
    expect(rows.find((r) => r.control.startsWith('System-wide'))?.state).toBe('yes');
    expect(rows.find((r) => r.control.startsWith('Mirror'))?.state).toBe('no');
    const rows2 = capabilityRows(caps, parseProbe(probeResults({ mirror_built_in_display: '1' })));
    expect(rows2.find((r) => r.control.startsWith('Mirror'))?.state).toBe('yes');
    expect(capabilityRows({ ...caps, sdkInt: 29, wirelessDebuggingSupported: false }, null)[0].state).toBe('no');
  });
});

describe('output parsers', () => {
  it('wm size and density', () => {
    expect(parseWmSize('Physical size: 1920x1080\n')).toEqual({ physical: '1920x1080', override: null });
    expect(parseWmSize('Physical size: 1080x2400\nOverride size: 720x1600\n')).toEqual({ physical: '1080x2400', override: '720x1600' });
    expect(parseWmDensity('Physical density: 420\nOverride density: 320\n')).toEqual({ physical: 420, override: 320 });
    expect(parseWmDensity('Physical density: 160\n').override).toBeNull();
  });
  it('user preferred mode', () => {
    expect(parseUserMode('User preferred display mode: 1920 1080 60.0\n')).toEqual({ width: 1920, height: 1080, refresh: 60 });
    expect(parseUserMode('User preferred display mode: 3840x2160 @ 59.94\n')).toEqual({ width: 3840, height: 2160, refresh: 59.94 });
    expect(parseUserMode('User preferred display mode: null\n')).toBeNull();
    expect(parseUserMode('User preferred display mode: -1 -1 0.0\n')).toBeNull();
  });
  it('failure text with exit code 0 counts as failed', () => {
    expect(looksFailed(res(['wm'], 'Error: invalid display'))).toBe(true);
    expect(looksFailed(res(['cmd'], 'Unknown command: set-user-preferred-display-mode'))).toBe(true);
    expect(looksFailed(res(['wm'], ''))).toBe(false);
    expect(looksFailed(res(['wm'], '', 1))).toBe(true);
  });
  it('opFor maps values to allowlisted operations', () => {
    expect(opFor({ kind: 'user-mode', display: null, mode: null })).toEqual({ op: 'user-mode-clear', args: {} });
    expect(opFor({ kind: 'user-mode', display: 2, mode: { width: 1920, height: 1080, refresh: 59.9400024 } }))
      .toEqual({ op: 'user-mode-set', args: { width: '1920', height: '1080', refresh: '59.94', display: '2' } });
    expect(opFor({ kind: 'wm-size', display: 2, size: null })).toEqual({ op: 'wm-size-reset', args: { display: '2' } });
    expect(opFor({ kind: 'wm-density', display: 0, density: 320 })).toEqual({ op: 'wm-density-set', args: { display: '0', density: '320' } });
    expect(opFor({ kind: 'setting', key: 'enable_freeform_support', value: null })).toEqual({ op: 'setting-delete', args: { key: 'enable_freeform_support' } });
  });
});

// ---- a fake phone: the helper's view of wm size / settings ----
class FakePhone {
  size: Record<number, string | null> = { 2: null };
  settings: Record<string, string | null> = { enable_freeform_support: null };
  log: string[] = [];
  failNext = false;
  run = async (op: string, args: Record<string, string> = {}): Promise<HelperReply> => {
    this.log.push(`${op} ${JSON.stringify(args)}`);
    const d = Number(args.display);
    const reply = (out: string): HelperReply => ({ ok: true, results: [res([op], out)] });
    if (this.failNext && !op.endsWith('-get')) { this.failNext = false; return reply('Error: nope'); }
    switch (op) {
      case 'wm-size-get': return reply(`Physical size: 1920x1080\n${this.size[d] ? `Override size: ${this.size[d]}\n` : ''}`);
      case 'wm-size-set': this.size[d] = args.size; return reply('');
      case 'wm-size-reset': this.size[d] = null; return reply('');
      case 'setting-get': return reply(`${this.settings[args.key] ?? 'null'}\n`);
      case 'setting-put': this.settings[args.key] = args.value; return reply('');
      case 'setting-delete': this.settings[args.key] = null; return reply('Deleted 1 rows\n');
      default: return { ok: false, error: `refused: ${op}` };
    }
  };
}

class MemKV implements KV {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

const answer = (o: KeepRevertOutcome) => async () => o;
const size = (s: string | null): SysValue => ({ kind: 'wm-size', display: 2, size: s });

describe('changeWithKeep and the reset journal', () => {
  it('no answer (timeout) reverts and leaves nothing to reset', async () => {
    const ph = new FakePhone(); const j = new Journal(new MemKV());
    const r = await changeWithKeep(size('1280x720'), j, { run: ph.run, confirm: answer('reverted') });
    expect(r.outcome).toBe('reverted');
    expect(ph.size[2]).toBeNull();
    expect(j.entries()).toHaveLength(0);
    expect(ph.log.at(-1)).toContain('wm-size-reset');
  });
  it('keep records the original once; a second change keeps the first original; reset restores it', async () => {
    const ph = new FakePhone(); const kv = new MemKV(); const j = new Journal(kv);
    expect((await changeWithKeep(size('1280x720'), j, { run: ph.run, confirm: answer('kept') })).outcome).toBe('kept');
    expect((await changeWithKeep(size('1600x900'), j, { run: ph.run, confirm: answer('kept') })).outcome).toBe('kept');
    expect(ph.size[2]).toBe('1600x900');
    expect(j.entries()).toHaveLength(1);
    expect(j.original('wm-size:2')).toEqual(size(null));
    // survives an app restart
    const j2 = new Journal(kv);
    expect(j2.entries()).toHaveLength(1);
    const out = await resetAll(j2, ph.run);
    expect(out.failed).toEqual([]);
    expect(ph.size[2]).toBeNull();
    expect(j2.entries()).toHaveLength(0);
    expect(kv.m.size).toBe(0);
  });
  it('reverting a later change goes back to the previous value, not the original', async () => {
    const ph = new FakePhone(); const j = new Journal(new MemKV());
    await changeWithKeep(size('1280x720'), j, { run: ph.run, confirm: answer('kept') });
    await changeWithKeep(size('1600x900'), j, { run: ph.run, confirm: answer('reverted-by-user') });
    expect(ph.size[2]).toBe('1280x720');
    expect(j.original('wm-size:2')).toEqual(size(null));
  });
  it('changing back to the original by hand clears the entry; same value is a no-op', async () => {
    const ph = new FakePhone(); const j = new Journal(new MemKV());
    await changeWithKeep(size('1280x720'), j, { run: ph.run, confirm: answer('kept') });
    await changeWithKeep(size(null), j, { run: ph.run, confirm: answer('kept') });
    expect(j.entries()).toHaveLength(0);
    const n = ph.log.length;
    expect((await changeWithKeep(size(null), j, { run: ph.run, confirm: answer('kept') })).outcome).toBe('unchanged');
    expect(ph.log.length).toBe(n + 1); // only the read
  });
  it('a refused change is undone and reported; the dialog never shows', async () => {
    const ph = new FakePhone(); const j = new Journal(new MemKV());
    ph.failNext = true;
    let asked = false;
    const r = await changeWithKeep({ kind: 'setting', key: 'enable_freeform_support', value: '1' }, j, { run: ph.run, confirm: async () => { asked = true; return 'kept'; } });
    expect(r).toEqual({ outcome: 'failed', message: 'Error: nope' });
    expect(asked).toBe(false);
    expect(j.entries()).toHaveLength(0);
  });
  it('reset goes newest first and keeps entries that fail', async () => {
    const ph = new FakePhone(); const j = new Journal(new MemKV());
    await changeWithKeep(size('1280x720'), j, { run: ph.run, confirm: answer('kept') });
    await changeWithKeep({ kind: 'setting', key: 'enable_freeform_support', value: '1' }, j, { run: ph.run, confirm: answer('kept') });
    ph.log = [];
    ph.failNext = true; // the newest (the setting) fails
    const out = await resetAll(j, ph.run);
    expect(ph.log[0]).toContain('setting-delete');
    expect(out.failed).toHaveLength(1);
    expect(out.restored).toHaveLength(1);
    expect(j.entries().map((e) => e.key)).toEqual(['setting:enable_freeform_support']);
  });
  it('a revert that fails is reported and stays in the journal for Reset display', async () => {
    const ph = new FakePhone(); const j = new Journal(new MemKV());
    const r = await changeWithKeep(size('1280x720'), j, { run: ph.run, confirm: async () => { ph.failNext = true; return 'reverted'; } });
    expect(r.outcome).toBe('failed');
    expect(j.original('wm-size:2')).toEqual(size(null));
  });
  it('a corrupt journal is ignored', () => {
    const kv = new MemKV(); kv.setItem('ggxr.android.systemChanges.v1', '{not json');
    expect(new Journal(kv).entries()).toHaveLength(0);
    kv.setItem('ggxr.android.systemChanges.v1', JSON.stringify([{ key: 1 }, { key: 'a', original: {}, at: 'x' }]));
    expect(new Journal(kv).entries()).toHaveLength(1);
  });
});
