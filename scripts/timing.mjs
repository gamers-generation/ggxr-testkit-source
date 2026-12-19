// SPDX-License-Identifier: GPL-3.0-only
// Timing harness: runs a test in a real fullscreen window on a chosen display and writes ctx.log events + frame stats.
// npm run timing -- --test refresh-meter --display auto --seconds 10 [--params '{...}'] [--accept-flash] --out qa-shots/timing/x.json
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const get = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const die = (msg) => { console.error(`[timing] ${msg}`); process.exit(2); };

const test = get('test');
const display = get('display', 'auto');
const seconds = Number(get('seconds', '10'));
const out = get('out');
const view = get('view');
if (!test || !out) die("usage: --test <id> --display <index|id|auto> --seconds N [--params '{...}'] [--accept-flash] --out <file.json>");
if (!(seconds >= 1 && seconds <= 3600)) die('bad --seconds (1..3600)');
if (display !== 'auto' && !/^\d+$/.test(display)) die(`bad --display "${display}" (index, id or auto)`);
let params = {};
try { params = JSON.parse(get('params', '{}')); } catch (e) { die(`--params is not valid JSON: ${e.message}`); }

if (!existsSync(path.join(root, 'dist-electron', 'main.cjs'))) die('build output missing; run npm run build first');

const electronPath = createRequire(import.meta.url)('electron');
const payload = JSON.stringify({ view, test, display, seconds, params, acceptFlash: args.includes('--accept-flash'), out: path.resolve(out) });
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const r = spawnSync(electronPath, [root, `--ggxr-timing=${payload}`], { stdio: 'inherit', env, cwd: root });
process.exit(r.status ?? 1);
