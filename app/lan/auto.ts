// SPDX-License-Identifier: GPL-3.0-only
// Headless LAN control for QA (npm run sync-check): `--ggxr-lan-auto=<json>`.
//  host: { host: { test, runs, port?, pin?, display?, params?, view?, waitPeers?, intervalMs?, out } }
//  join: { join: { addr, pin, name?, display? } }
// Both print "[lan-auto] ..." lines on stdout. The host writes its results to `out` and quits; the joined app quits when
// the host goes away.
import fs from 'node:fs';
import path from 'node:path';
import type { DisplayDescriptor } from './../shared';
import type { LanController } from './controller';

export interface LanAutoHost {
  test: string; runs: number; port?: number; pin?: string; display: string; params: Record<string, unknown>; view?: string;
  waitPeers: number; intervalMs: number; out: string;
  /** Publish a sample RemoteState so the phone remote page has something to show (QA). */
  demoState: boolean;
}
export interface LanAutoJoin { addr: string; pin: string; name: string; display: string }
export interface LanAutoOpts { host?: LanAutoHost; join?: LanAutoJoin }

export function parseLanAuto(argv: readonly string[]): LanAutoOpts | null {
  const arg = argv.find((a) => a.startsWith('--ggxr-lan-auto='));
  if (!arg) return null;
  let o: Record<string, unknown>;
  try { o = JSON.parse(arg.slice('--ggxr-lan-auto='.length)); } catch { return null; }
  const out: LanAutoOpts = {};
  const h = o.host as Record<string, unknown> | undefined;
  if (h && typeof h === 'object') {
    out.host = {
      test: String(h.test ?? 'solid-color'),
      runs: Math.max(1, Math.min(500, Number(h.runs ?? 5))),
      ...(typeof h.port === 'number' ? { port: h.port } : {}),
      ...(typeof h.pin === 'string' && /^\d{6}$/.test(h.pin) ? { pin: h.pin } : {}),
      display: String(h.display ?? '0'),
      params: h.params && typeof h.params === 'object' ? (h.params as Record<string, unknown>) : {},
      ...(typeof h.view === 'string' ? { view: h.view } : {}),
      waitPeers: Math.max(0, Number(h.waitPeers ?? 1)),
      intervalMs: Math.max(500, Number(h.intervalMs ?? 1500)),
      out: path.resolve(String(h.out ?? 'lan-auto.json')),
      demoState: h.demoState === true,
    };
  }
  const j = o.join as Record<string, unknown> | undefined;
  if (j && typeof j === 'object') {
    out.join = { addr: String(j.addr ?? ''), pin: String(j.pin ?? ''), name: String(j.name ?? 'sync-check client'), display: String(j.display ?? '1') };
  }
  return out.host || out.join ? out : null;
}

export interface LanAutoDeps {
  lan: LanController;
  /** Resolve "index|id|auto" to a display (falls back to the first display). */
  resolveDisplay(spec: string): { id: number; descriptor: DisplayDescriptor; note?: string };
  quit(): void;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const say = (s: string, data?: unknown) => console.log(`[lan-auto] ${s}${data === undefined ? '' : ' ' + JSON.stringify(data)}`);

export async function runLanAuto(opts: LanAutoOpts, d: LanAutoDeps): Promise<void> {
  if (opts.host) await runHost(opts.host, d);
  else if (opts.join) await runJoin(opts.join, d);
}

async function runHost(o: LanAutoHost, d: LanAutoDeps): Promise<void> {
  const { lan } = d;
  const disp = d.resolveDisplay(o.display);
  const st = await lan.hostStart({ ...(o.port ? { port: o.port } : {}), ...(o.pin ? { pin: o.pin } : {}) });
  say('host listening', { port: st.port, pin: st.pin, ips: st.ips, error: st.error });
  if (!st.enabled) { d.quit(); return; }
  if (o.demoState) {
    lan.publishState({
      tests: [{ id: 'solid-color', title: 'Solid colour', group: 'Pixel' }, { id: 'gradients', title: 'Gradients', group: 'Pixel' }, { id: 'pursuit', title: 'Pursuit', group: 'Motion' }],
      current: { testId: 'solid-color', title: 'Solid colour', view: 'a', views: [{ id: 'a', title: 'Fill' }, { id: 'b', title: 'Flicker' }] },
      playlist: { title: 'Shootout standard', step: 2, steps: 8, running: true, remainingSec: 12 },
      quick: { question: 'Do you see any dead or stuck pixels?', options: [{ key: 'y', label: 'Yes' }, { key: 'n', label: 'No' }] },
    });
  }
  const t0 = Date.now();
  const peersReady = () => lan.server.peerList().filter((p) => p.role !== 'remote' && p.clock !== null);
  while (peersReady().length < o.waitPeers && Date.now() - t0 < 90_000) await sleep(250);
  const waitedPeers = peersReady().length;
  say('peers ready', { n: waitedPeers });
  const runs: unknown[] = [];
  for (let i = 0; i < o.runs && waitedPeers >= o.waitPeers; i++) {
    const runId = lan.newRunId('chk');
    const r = await lan.syncRun({ runId, testId: o.test, params: o.params, ...(o.view ? { view: o.view } : {}) }, { displayId: disp.id });
    const host = r.peers.find((p) => p.id === 'host');
    const others = r.peers.filter((p) => p.id !== 'host');
    const diffs = others.flatMap((p) => (p.revealWallMs !== undefined && host?.revealWallMs !== undefined ? [p.revealWallMs - host.revealWallMs] : []));
    runs.push({ run: i + 1, runId, startAtHostWallMs: r.startAtHostWallMs, spreadMs: r.spreadMs, stragglers: r.stragglers, peers: r.peers, diffMs: diffs });
    say('run', { i: i + 1, spreadMs: r.spreadMs, errors: r.peers.map((p) => [p.name, p.errorMs]) });
    await sleep(o.intervalMs);
  }
  const peerInfo = lan.status().peers;
  fs.mkdirSync(path.dirname(o.out), { recursive: true });
  fs.writeFileSync(o.out, JSON.stringify({ test: o.test, hostDisplay: disp.descriptor, hostDisplayNote: disp.note ?? null, peers: peerInfo, runs }, null, 2));
  say('wrote', { out: o.out });
  await lan.hostStop();
  d.quit();
}

async function runJoin(o: LanAutoJoin, d: LanAutoDeps): Promise<void> {
  const { lan } = d;
  const disp = d.resolveDisplay(o.display);
  say('joining', { addr: o.addr, display: disp.descriptor.label, note: disp.note });
  const r = await lan.join(o.addr, o.pin, o.name, { displayId: disp.id });
  say('join result', { ok: r.ok, error: r.error });
  if (!r.ok) { d.quit(); return; }
  // Leave when the host goes away.
  const watch = setInterval(() => {
    if (!lan.status().joined?.connected) { clearInterval(watch); say('host gone'); d.quit(); }
  }, 500);
  setTimeout(() => { say('timeout'); d.quit(); }, 15 * 60_000);
}
