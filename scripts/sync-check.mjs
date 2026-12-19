// SPDX-License-Identifier: GPL-3.0-only
// Sync check (npm run sync-check): two real app instances on two displays of THIS PC, host + joined app-client, N synced starts.
// Run `npm run build` first. It takes over both displays for the duration (borderless fullscreen test windows); do not touch the
// keyboard or mouse. Usage:
//   npm run sync-check -- [--test solid-color] [--runs 10] [--displays 0,1] [--name sync] [--params '{}'] [--port 47821] [--client app|browser]
// --client browser: the second device is a plain Chromium window on /client (the browser client) instead of a second app.
// --displays: host display, client display. Each one is an index into Electron's display list, a display id, or "auto" (same
// rules as `npm run timing`). With one display both windows share it (reported as a warning).
// Output: qa-shots/sync/<name>.json with per-run reveal times of both windows in HOST wall ms and their difference.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const get = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };
const die = (m) => { console.error(`[sync-check] ${m}`); process.exit(2); };

const test = get('test', 'solid-color');
const runs = Math.max(1, Number(get('runs', '10')));
const [hostDisplay, clientDisplay] = get('displays', '0,1').split(',').map((s) => s.trim());
if (!hostDisplay || !clientDisplay) die('--displays needs two values, e.g. 0,1');
const name = get('name', `${test}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`);
const port = Number(get('port', '47821'));
const clientKind = get('client', 'app'); // app = a second GGXR app instance; browser = a plain Chromium window on /client
if (clientKind !== 'app' && clientKind !== 'browser') die('--client must be app or browser');
const demo = args.includes('--demo-state');
let params = {};
try { params = JSON.parse(get('params', '{}')); } catch (e) { die(`--params is not valid JSON: ${e.message}`); }
const mainJs = path.join(root, 'dist-electron', 'main.cjs');
if (!fs.existsSync(mainJs)) die('build output missing; run npm run build first');
if (!fs.existsSync(path.join(root, 'dist', 'renderer', 'test.html'))) die('renderer build missing; run npm run build first');

const outDir = path.join(root, 'qa-shots', 'sync');
fs.mkdirSync(outDir, { recursive: true });
const rawOut = path.join(outDir, `${name}.raw.json`);
const finalOut = path.join(outDir, `${name}.json`);
fs.rmSync(rawOut, { force: true });
const pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

const electron = createRequire(import.meta.url)('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const launch = (label, auto, instance) => {
  const child = spawn(electron, [root, `--instance=${instance}`, `--ggxr-lan-auto=${JSON.stringify(auto)}`], { env, cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  child.lines = [];
  child.stdout.on('data', (d) => { for (const l of d.toString().split(/\r?\n/)) if (l.includes('[lan-auto]')) { child.lines.push(l); console.log(`[${label}] ${l.slice(l.indexOf('[lan-auto]') + 11)}`); } });
  child.stderr.on('data', () => { /* chromium noise */ });
  return child;
};

console.log(`[sync-check] test ${test}, ${runs} runs, host display ${hostDisplay}, client display ${clientDisplay}, port ${port}`);
const host = launch('host', { host: { test, runs, port, pin, display: hostDisplay, params, waitPeers: 1, intervalMs: 1500, out: rawOut, demoState: demo } }, 'sync-host');
let client = null;
let hostExit = null;
host.on('exit', (code) => { hostExit = code; });
const killAll = () => { for (const c of [host, client]) { try { c?.kill(); } catch { /* gone */ } } };
process.on('SIGINT', () => { killAll(); process.exit(130); });

// Start the client once the host listens (it prints "host listening").
const listenDeadline = Date.now() + 60_000;
while (!host.lines.some((l) => l.includes('host listening')) && hostExit === null && Date.now() < listenDeadline) await new Promise((r) => setTimeout(r, 200));
if (!host.lines.some((l) => l.includes('host listening'))) { killAll(); die('the host did not start listening'); }
if (clientKind === 'browser') {
  // A plain Chromium window pairs through the QR-code URL and runs /client; its fullscreen button is not needed for the check.
  client = spawn(electron, [path.join(root, 'scripts', 'web-browser-main.cjs'), `http://127.0.0.1:${port}/?pin=${pin}&to=client`, ...(/^\d+$/.test(clientDisplay) ? [`--display=${clientDisplay}`] : [])], { env, cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  client.lines = [];
  client.stdout.on('data', (d) => { for (const l of d.toString().split(String.fromCharCode(10))) if (l.includes('[lan-auto]') || l.includes('[browser]')) console.log(`[client] ${l.replace('[lan-auto] ', '')}`); });
  client.stderr.on('data', () => { /* chromium noise */ });
} else {
  client = launch('client', { join: { addr: `127.0.0.1:${port}`, pin, name: 'sync-check client', display: clientDisplay } }, 'sync-client');
}

const deadline = Date.now() + 120_000 + runs * 9_000;
while (hostExit === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
if (hostExit === null) { killAll(); die('timeout waiting for the host to finish'); }
await new Promise((r) => setTimeout(r, 1000));
killAll();
if (!fs.existsSync(rawOut)) die(`host exited (${hostExit}) without writing results; the client may not have connected`);

const raw = JSON.parse(fs.readFileSync(rawOut, 'utf8'));
const hz = raw.hostDisplay?.refreshRate || 60;
const frameMs = 1000 / hz;
const rows = raw.runs.map((r) => {
  const h = r.peers.find((p) => p.id === 'host');
  const c = r.peers.find((p) => p.id !== 'host');
  return {
    run: r.run,
    startAtHostWallMs: r.startAtHostWallMs,
    hostRevealWallMs: h?.revealWallMs ?? null,
    clientRevealWallMs: c?.revealWallMs ?? null,
    hostErrorMs: h?.errorMs ?? null,
    clientErrorMs: c?.errorMs ?? null,
    diffMs: h?.revealWallMs !== undefined && c?.revealWallMs !== undefined ? c.revealWallMs - h.revealWallMs : null,
    hostFrameMs: h?.frameMs ?? null,
    clientFrameMs: c?.frameMs ?? null,
    stragglers: r.stragglers,
  };
});
const diffs = rows.flatMap((r) => (r.diffMs === null ? [] : [r.diffMs]));
const abs = diffs.map(Math.abs).sort((a, b) => a - b);
const summary = {
  runs: rows.length, measured: diffs.length,
  meanDiffMs: diffs.length ? +(diffs.reduce((a, b) => a + b, 0) / diffs.length).toFixed(3) : null,
  medianAbsDiffMs: abs.length ? +abs[abs.length >> 1].toFixed(3) : null,
  maxAbsDiffMs: abs.length ? +abs[abs.length - 1].toFixed(3) : null,
  frameMsAtHostHz: +frameMs.toFixed(3),
  withinOneFrame: abs.length > 0 && abs[abs.length - 1] <= frameMs,
  clientDisplay: raw.peers?.[0]?.display ?? null,
  sameDisplay: raw.hostDisplayNote ? raw.hostDisplayNote : null,
};
const out = { name, test, params, hostDisplay: raw.hostDisplay, peers: raw.peers, summary, rows };
fs.writeFileSync(finalOut, JSON.stringify(out, null, 2));
fs.rmSync(rawOut, { force: true });
console.log(JSON.stringify(summary, null, 2));
console.log(`[sync-check] wrote ${path.relative(root, finalOut)}`);
process.exit(summary.withinOneFrame ? 0 : 1);
