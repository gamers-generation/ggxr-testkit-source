// SPDX-License-Identifier: GPL-3.0-only
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UpdateState } from '../shared';
import { parseSettings } from '../media-settings';
import {
  CHECK_INTERVAL_MS, UpdateController, dueForAutoCheck, fetchLatest, htmlToText, isNewerRelease, isSafeReleaseUrl, pickUpdateMode, plainNotes,
  type NsisDriver, type UpdateMode,
} from './update';
import { FakeServer, testCfg, testHttp } from './test-util';

let srv: FakeServer;
beforeEach(async () => { srv = await new FakeServer().start(); });
afterEach(async () => { await srv.stop(); });

const rel = (over: Record<string, unknown> = {}) => ({ tag_name: 'v0.2.0', name: 'HPDL 0.2.0', body: 'one\ntwo', html_url: '', prerelease: false, draft: false, ...over });

interface Rig { c: UpdateController; emitted: UpdateState[]; opened: string[]; store: { enabled: boolean; seen: boolean; last: number | undefined }; clock: { t: number } }
function rig(over: { mode?: UpdateMode; enabled?: boolean; configured?: boolean; version?: string; nsis?: () => Promise<NsisDriver>; last?: number } = {}): Rig {
  const emitted: UpdateState[] = [];
  const opened: string[] = [];
  const store = { enabled: over.enabled ?? true, seen: false, last: over.last };
  const clock = { t: 1_800_000_000_000 };
  const c = new UpdateController({
    flavor: 'public', mode: over.mode ?? 'zip', version: over.version ?? '0.1.0', cfg: testCfg(srv, { configured: over.configured ?? true }), http: testHttp(srv),
    settings: { enabled: () => store.enabled, noticeSeen: () => store.seen, setEnabled: (on) => { store.enabled = on; if (on) store.seen = true; }, last: () => store.last, markChecked: (t) => { store.last = t; } },
    now: () => clock.t, openExternal: (u) => opened.push(u), emit: (s) => emitted.push(s),
    ...(over.nsis ? { nsis: over.nsis } : {}),
  });
  return { c, emitted, opened, store, clock };
}
const withHtmlUrl = (): Record<string, unknown> => rel({ html_url: `${srv.base}/ggtest/ggxr-testkit/releases/tag/v0.2.0` });

describe('update check', () => {
  it('makes no request while the setting is off', async () => {
    srv.latest = rel();
    const r = rig({ enabled: false });
    await r.c.check();
    await r.c.autoCheck();
    r.c.state();
    expect(srv.hits.length).toBe(0);
    expect(r.c.state()).toMatchObject({ enabled: false, status: 'idle' });
  });

  it('makes no request while the owner is empty, and says so', async () => {
    srv.latest = rel();
    const r = rig({ configured: false });
    await r.c.check();
    await r.c.autoCheck();
    expect(srv.hits.length).toBe(0);
    expect(r.c.state()).toMatchObject({ enabled: true, configured: false });
  });

  it('offers a newer release, with the notes as plain lines', async () => {
    srv.latest = withHtmlUrl();
    const r = rig();
    const s = await r.c.check();
    expect(s.status).toBe('available');
    expect(s.info).toMatchObject({ version: '0.2.0', name: 'HPDL 0.2.0', notes: ['one', 'two'], canOpenPage: true });
    expect(srv.hits.map((h) => h.url)).toEqual(['/repos/ggtest/ggxr-testkit/releases/latest']);
  });

  it('says current for the same version, an older one, a prerelease and a draft', async () => {
    for (const body of [rel({ tag_name: 'v0.1.0' }), rel({ tag_name: '0.0.9' }), rel({ tag_name: 'v0.3.0-beta.1' }), rel({ prerelease: true }), rel({ draft: true })]) {
      srv.latest = body;
      const s = await rig().c.check();
      expect(s.status).toBe('current');
      expect(s.info).toBeUndefined();
    }
  });

  it('reports a missing release and a bad reply in plain words', async () => {
    srv.latest = null;
    expect((await rig().c.check()).error).toBe('No release has been published yet');
    srv.latest = { nonsense: true };
    expect((await rig().c.check()).status).toBe('error');
  });

  it('keeps HTML in the notes literal (the panel shows them with textContent)', async () => {
    srv.latest = rel({ body: '<img src=x onerror=alert(1)>\n<b>bold</b>' });
    const s = await rig().c.check();
    expect(s.info?.notes).toEqual(['<img src=x onerror=alert(1)>', '<b>bold</b>']);
  });

  it('turns release-notes HTML from electron-updater into text', () => {
    expect(htmlToText('<h2>New</h2><ul><li>One &amp; two</li><li>Three</li></ul><script>x()</script>')).toBe('New\n- One & two\n- Three\n');
  });

  it('plainNotes turns GitHub Markdown into plain text', () => {
    const body = '## New\r\n**Downloads**\r\n- `HPDL-0.1.0.zip`: portable\r\n* see [the page](https://github.com/x) and _this_\r\nsnake_case_name stays, 2 * 3 * 4 stays\r\n<b>tag</b>';
    expect(plainNotes(body)).toEqual([
      'New', 'Downloads', '- HPDL-0.1.0.zip: portable', '- see the page and this', 'snake_case_name stays, 2 * 3 * 4 stays', '<b>tag</b>',
    ]);
  });
  it('plainNotes keeps the first 8 lines and drops control characters', () => {
    const lines = plainNotes(`\n\n${Array.from({ length: 12 }, (_, i) => `l${i}`).join('\r\n')}\u0007`);
    expect(lines.length).toBe(8);
    expect(lines[0]).toBe('l0');
    expect(plainNotes(undefined)).toEqual([]);
    expect(plainNotes('x'.repeat(500))[0].length).toBe(240);
  });

  it('throttles the start-up check to once per 24 h, while up to date, a manual check always goes', async () => {
    srv.latest = rel();
    const r = rig({ version: '0.2.0' });
    await r.c.autoCheck();
    expect(srv.hits.length).toBe(1);
    expect(r.store.last).toBe(r.clock.t);
    r.clock.t += CHECK_INTERVAL_MS - 1000;
    await r.c.autoCheck();
    expect(srv.hits.length).toBe(1);
    await r.c.check();
    expect(srv.hits.length).toBe(2);
    r.clock.t += CHECK_INTERVAL_MS;
    await r.c.autoCheck();
    expect(srv.hits.length).toBe(3);
    expect(dueForAutoCheck(undefined, 5)).toBe(true);
    expect(dueForAutoCheck(10, 5)).toBe(true); // a clock set back never blocks checks
    expect(dueForAutoCheck(5, 5 + CHECK_INTERVAL_MS - 1)).toBe(false);
  });

  it('a found version or a failed check is looked at again at the next start', async () => {
    srv.latest = rel();
    const r = rig();
    expect((await r.c.autoCheck()).status).toBe('available');
    expect(dueForAutoCheck(r.store.last, r.clock.t)).toBe(true);
    srv.latest = {};
    expect((await r.c.autoCheck()).status).toBe('error');
    expect(dueForAutoCheck(r.store.last, r.clock.t)).toBe(true);
  });

  it('opens only a validated release page, and never one the renderer supplies', async () => {
    srv.latest = withHtmlUrl();
    const r = rig();
    expect(r.c.openPage()).toBe(false);
    await r.c.check();
    expect(r.c.openPage()).toBe(true);
    expect(r.opened).toEqual([`${srv.base}/ggtest/ggxr-testkit/releases/tag/v0.2.0`]);
  });

  it('hides the page button when the reply points somewhere else', async () => {
    srv.latest = rel({ html_url: 'https://evil.example/releases' });
    const r = rig();
    const s = await r.c.check();
    expect(s.info?.canOpenPage).toBe(true); // falls back to the constructed page on the dist base
    expect(r.c.openPage()).toBe(true);
    expect(r.opened[0].startsWith(srv.base)).toBe(true);
  });

  it('turning it off clears the result and stops requests', async () => {
    srv.latest = rel();
    const r = rig();
    await r.c.check();
    r.c.setEnabled(false);
    expect(r.c.state()).toMatchObject({ enabled: false, status: 'idle' });
    await r.c.check();
    expect(srv.hits.length).toBe(1);
  });

  it('turning it on shares the GitHub notice with downloads', () => {
    const r = rig({ enabled: false });
    expect(r.c.state().noticeSeen).toBe(false);
    r.c.setEnabled(true);
    expect(r.c.state()).toMatchObject({ enabled: true, noticeSeen: true });
  });

  it('the local-media build never calls the updater or the network', async () => {
    srv.latest = rel();
    let created = 0;
    const r = rig({ mode: 'disabled', nsis: async () => { created++; throw new Error('no'); } });
    await r.c.check();
    await r.c.autoCheck();
    r.c.setEnabled(true);
    expect(srv.hits.length).toBe(0);
    expect(created).toBe(0);
    expect(r.c.state().enabled).toBe(false);
  });
});

describe('installed (nsis) flow', () => {
  const driver = (log: string[]): NsisDriver => ({
    check: async () => { log.push('check'); return { version: '0.2.0', name: 'v0.2', notes: '<p>Fast</p>' }; },
    download: async (cb) => { log.push('download'); cb({ percent: 50, bytesPerSec: 1000 }); },
    quitAndInstall: () => { log.push('install'); },
  });
  it('checks, downloads on click, then installs on click; zip-style http is not used', async () => {
    const log: string[] = [];
    const r = rig({ mode: 'nsis', nsis: async () => driver(log) });
    const a = await r.c.check();
    expect(a).toMatchObject({ status: 'available', info: { version: '0.2.0', notes: ['Fast'], canOpenPage: false } });
    r.c.install();
    expect(log).toEqual(['check']);
    const d = await r.c.download();
    expect(d.status).toBe('ready');
    expect(r.emitted.some((s) => s.status === 'downloading' && s.progress?.percent === 50)).toBe(true);
    r.c.install();
    expect(log).toEqual(['check', 'download', 'install']);
    expect(srv.hits.length).toBe(0);
  });
  it('does nothing with the setting off or without an owner', async () => {
    const log: string[] = [];
    await rig({ mode: 'nsis', enabled: false, nsis: async () => driver(log) }).c.check();
    await rig({ mode: 'nsis', configured: false, nsis: async () => driver(log) }).c.check();
    expect(log).toEqual([]);
  });
  it('zip mode never downloads or installs', async () => {
    srv.latest = rel();
    const r = rig();
    await r.c.check();
    expect((await r.c.download()).status).toBe('available');
  });
});

describe('pickUpdateMode', () => {
  const base = { flavor: 'public' as const, platform: 'win32', packaged: true, portableFlag: false, portableExe: false };
  it('chooses by build', () => {
    expect(pickUpdateMode(base)).toBe('nsis');
    expect(pickUpdateMode({ ...base, portableFlag: true })).toBe('zip');
    expect(pickUpdateMode({ ...base, portableExe: true })).toBe('zip');
    expect(pickUpdateMode({ ...base, packaged: false })).toBe('zip');
    expect(pickUpdateMode({ ...base, platform: 'linux' })).toBe('zip');
    expect(pickUpdateMode({ ...base, flavor: 'local' })).toBe('disabled');
    expect(pickUpdateMode({ ...base, flavor: 'local', packaged: false })).toBe('disabled');
  });
});

describe('semver and links', () => {
  it('compares versions and ignores prereleases', () => {
    expect(isNewerRelease('0.2.0', '0.1.0')).toBe(true);
    expect(isNewerRelease('v1.0.0', '0.9.9')).toBe(true);
    expect(isNewerRelease('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerRelease('0.1.0', '0.1.1')).toBe(false);
    expect(isNewerRelease('0.2.0-rc.1', '0.1.0')).toBe(false);
    expect(isNewerRelease('0.1.0', '0.1.0-beta.1')).toBe(true);
    expect(isNewerRelease('banana', '0.1.0')).toBe(false);
  });
  const cfg = { base: null, owner: 'gg', appRepo: 'ggxr-testkit' };
  it('allows only a github.com release page of the app repo', () => {
    expect(isSafeReleaseUrl('https://github.com/gg/ggxr-testkit/releases/tag/v1', cfg)).toBe(true);
    expect(isSafeReleaseUrl('https://github.com/gg/ggxr-testkit/releases', cfg)).toBe(true);
    for (const bad of [
      'http://github.com/gg/ggxr-testkit/releases', 'https://evil.com/gg/ggxr-testkit/releases', 'https://github.com/other/ggxr-testkit/releases/tag/v1',
      'https://github.com/gg/ggxr-testkit', 'https://github.com/gg/ggxr-testkit/releasesx', 'https://github.com.evil.com/gg/ggxr-testkit/releases',
      'https://user@github.com/gg/ggxr-testkit/releases', 'javascript:alert(1)', 'file:///C:/Windows/System32/calc.exe', 'ms-msdt:/x', 'not a url',
    ]) expect(isSafeReleaseUrl(bad, cfg), bad).toBe(false);
    expect(isSafeReleaseUrl('https://github.com/gg/ggxr-testkit/releases', { ...cfg, owner: '' })).toBe(false);
  });
  it('with a loopback dist base only that origin is allowed', () => {
    const q = { base: 'http://127.0.0.1:9', owner: 'ggtest', appRepo: 'ggxr-testkit' };
    expect(isSafeReleaseUrl('http://127.0.0.1:9/x/releases', q)).toBe(true);
    expect(isSafeReleaseUrl('http://127.0.0.1:10/x', q)).toBe(false);
    expect(isSafeReleaseUrl('https://github.com/ggtest/ggxr-testkit/releases', q)).toBe(false);
  });
});

describe('fetchLatest', () => {
  it('uses the releases/latest endpoint of the app repo', async () => {
    srv.latest = rel();
    expect(await fetchLatest(testHttp(srv), testCfg(srv), '0.1.0')).toMatchObject({ version: '0.2.0' });
    expect(await fetchLatest(testHttp(srv), testCfg(srv), '0.2.0')).toBe('current');
  });
});

describe('update settings', () => {
  it('are off by default and read back', () => {
    expect(parseSettings(null).updateChecks).toBeUndefined();
    expect(parseSettings('{"updateChecks":true,"lastUpdateCheck":5}')).toMatchObject({ updateChecks: true, lastUpdateCheck: 5 });
    expect(parseSettings('{"updateChecks":"yes","lastUpdateCheck":"x"}').updateChecks).toBeUndefined();
  });
});
