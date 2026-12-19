// SPDX-License-Identifier: GPL-3.0-only
// LAN sync simulator (npm run lan-sim): fake peers with random 0..20 ms one-way latency and a fake clock skew talk to the REAL
// server + coordinator + client modules over real WebSockets on localhost.
// Reports (a) the clock-offset error of every peer, (b) the true scheduled-reveal error of every peer and of the host's own window
// (real time of the reveal minus the scheduled start; the peers' own reports would hide an offset error).
// Usage: npm run lan-sim -- [--peers 3] [--runs 8] [--jitter 20] [--seed 1] [--out qa-shots/sync/lan-sim.json]
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const get = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };
const PEERS = Number(get('peers', '3'));
const RUNS = Number(get('runs', '8'));
const JITTER = Number(get('jitter', '20'));
const SEED = Number(get('seed', '1'));
const OUT = path.resolve(root, get('out', 'qa-shots/sync/lan-sim.json'));

// Bundle the real modules next to node_modules so `ws` resolves.
const cacheDir = path.join(root, 'node_modules', '.cache', 'ggxr-lan-sim');
fs.mkdirSync(cacheDir, { recursive: true });
const bundle = path.join(cacheDir, 'lan.mjs');
await build({
  stdin: {
    contents: "export { LanServer } from './app/lan/server'; export { LanClient } from './app/lan/client'; export { Coordinator } from './app/lan/coordinator'; export { wallMs } from './core/runner/syncclock';",
    resolveDir: root, sourcefile: 'lan-sim-entry.ts', loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: bundle, external: ['ws'], logLevel: 'error',
});
const { LanServer, LanClient, Coordinator, wallMs } = await import(`file://${bundle.replace(/\\/g, '/')}`);

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rnd = mulberry32(SEED);
const latency = () => rnd() * JITTER;
// Precise timer, as the product's reveal should be: setTimeout to SPIN_LEAD_MS before (Windows timers can be a full 15.6 ms tick
// late), then poll with setImmediate (does not block the other peers) until 1.5 ms before, then spin on the clock.
const SPIN_LEAD_MS = Number(get('spin', '40'));
function revealAt(targetWall, fn, clock = wallMs) {
  const spin = () => { while (clock() < targetWall) { /* spin */ } fn(); };
  const poll = () => { if (targetWall - clock() > 1.5) setImmediate(poll); else spin(); };
  const wait = targetWall - clock() - SPIN_LEAD_MS;
  if (wait > 0) setTimeout(poll, wait); else poll();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = (xs) => {
  const a = xs.map(Math.abs).sort((x, y) => x - y);
  const q = (p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
  return { n: a.length, medianAbs: +q(0.5).toFixed(3), p95Abs: +q(0.95).toFixed(3), maxAbs: +a[a.length - 1].toFixed(3), meanSigned: +(xs.reduce((s, x) => s + x, 0) / xs.length).toFixed(3) };
};

const server = new LanServer({ flavor: 'local', webDir: root, hostName: 'sim', roots: () => ({ packs: new Map(), own: new Map() }), mediaItems: () => [], ips: () => ['127.0.0.1'] });
const info = await server.enable({ port: 0 });
const coord = new Coordinator({ now: wallMs, setTimeout: (f, m) => setTimeout(f, m), clearTimeout: (h) => clearTimeout(h) });

// The host's own window: replies ready after a random delay and reveals when the timer fires.
const realReveals = new Map(); // participant id -> real host-clock time of the last reveal
coord.setParticipant({
  id: 'host', name: 'host window', role: 'host',
  send(m) {
    if (m.t === 'prepare') setTimeout(() => coord.onMessage('host', { t: 'ready', runId: m.run.runId }), 50 + rnd() * 200);
    if (m.t === 'start') revealAt(m.atHostWallMs, () => { const now = wallMs(); realReveals.set('host', now); setImmediate(() => coord.onMessage('host', { t: 'started', runId: m.runId, revealWallMs: now, frameMs: 8.33 })); });
  },
});
server.on('peer-join', (p) => coord.setParticipant({ id: p.id, name: p.name, role: p.role, send: (m) => p.send(m) }));
server.on('peer-leave', (p) => coord.removeParticipant(p.id));
server.on('message', (p, m) => { if (['ready', 'started', 'failed'].includes(m.t)) coord.onMessage(p.id, m); });

// Fake peers.
const peers = [];
for (let i = 0; i < PEERS; i++) {
  const skew = (rnd() - 0.5) * 2 * 3_600_000; // up to +-1 h of clock error
  const wall = () => wallMs() + skew;
  const c = new LanClient({ name: `peer-${i + 1}`, wall, latencyMs: latency });
  const rec = { name: c.o?.name ?? `peer-${i + 1}`, skew, client: c, offsetErrors: [] };
  c.on('prepare', (run) => { setTimeout(() => c.sendReady(run.runId), 50 + rnd() * 200); });
  c.on('start', (runId, atLocal) => {
    // Truth: the host wall clock IS wallMs() here, so the true host time of the local target is atLocal - skew.
    rec.lastTarget = atLocal - rec.skew;
    // Only timestamp inside the reveal (like a window painting its frame); the report goes out afterwards, so the peers
    // sharing this one process do not delay each other.
    revealAt(atLocal, () => {
      const nowLocal = wall();
      rec.lastRealReveal = wallMs();
      setImmediate(() => c.sendStarted(runId, nowLocal, 8.33));
    }, wall);
  });
  await c.connect('127.0.0.1', info.port, info.pin);
  peers.push(rec);
}
const idByName = new Map();
await sleep(300);
for (const p of server.peerList()) idByName.set(p.name, p.id);

const offsetErrAll = [];
const sampleOffsets = (label) => {
  for (const r of peers) { const e = r.client.status().clock; if (e) { const err = e.offsetMs + r.skew; r.offsetErrors.push(err); offsetErrAll.push(err); } }
  return label;
};
console.log(`[lan-sim] ${PEERS} peers, jitter 0..${JITTER} ms one way, seed ${SEED}; waiting for the first 2 s clock burst...`);
await sleep(2600);
sampleOffsets('after first burst');
const firstBurst = stats(offsetErrAll.slice());

const trueErrs = [];
const syncErrs = []; // committed target (true host time) minus scheduled start: the clock-sync component
const timerLate = []; // real reveal minus the committed target: Node timer / event-loop component
const reportedSpread = [];
for (let r = 0; r < RUNS; r++) {
  const runId = `sim-${r}`;
  const res = await coord.run({ runId, testId: 'solid-color', params: {} });
  for (const p of res.peers) {
    if (p.state !== 'revealed') { console.log(`[lan-sim] run ${r}: ${p.name} ${p.state} ${p.error ?? ''}`); continue; }
    const real = p.id === 'host' ? realReveals.get('host') : peers.find((x) => idByName.get(x.name) === p.id)?.lastRealReveal;
    if (real !== undefined) {
      trueErrs.push(real - res.startAtHostWallMs);
      const pr = peers.find((x) => idByName.get(x.name) === p.id);
      const target = p.id === 'host' ? res.startAtHostWallMs : pr?.lastTarget;
      if (target !== undefined) { syncErrs.push(target - res.startAtHostWallMs); timerLate.push(real - target); }
    }
  }
  reportedSpread.push(res.spreadMs);
  sampleOffsets(`run ${r}`);
  process.stdout.write('.');
  await sleep(300);
}
console.log('');
const offsetStats = stats(offsetErrAll);
const schedStats = stats(trueErrs);
const result = {
  config: { peers: PEERS, runs: RUNS, jitterMs: JITTER, seed: SEED },
  clockOffsetErrorMs: { firstBurst, allSamples: offsetStats },
  scheduledRevealErrorMs: schedStats,
  revealSyncComponentMs: stats(syncErrs),
  revealTimerLatenessMs: stats(timerLate),
  note: 'scheduled reveal error = real reveal time minus the scheduled start, in host time (includes the offset error and timer jitter; excludes display frame quantisation)',
  targets: { offsetMs: 1, revealMs: 2 },
  pass: { offset: offsetStats.p95Abs <= 1, reveal: schedStats.p95Abs < 2 },
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));

for (const r of peers) r.client.disconnect();
await server.disable();
process.exit(result.pass.offset && result.pass.reveal ? 0 : 1);
