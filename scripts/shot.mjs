// SPDX-License-Identifier: GPL-3.0-only
// Headless QA capture. Full list of flags: scripts/README.md.
// Control panel capture (no test window): npm run shot -- --panel --size 1920x1080 --out qa-shots/ui/panel.png [--select <testId>] [--popover|--media-popover|--menu|--about-popover]
// P4 screens (fixture data): npm run shot -- --screen shootout|scorecard|lan|quick|fov --size 1280x720 --out qa-shots/p4/x.png
// npm run shot -- --test solid-color --size 1920x1080 --params '{"color":"#ff0000"}' --out qa-shots/x.png [--dpr 1]
// Playlist overlay / slate on a test: --overlay '{"text":"VITURE Beast","corner":"tl","showClock":true}' --slate '{"countdownSec":3}' --slate-at 3.5
// Guided Quick check with scripted answers (offscreen): npm run shot -- --qa-quick --out qa-shots/quick/run.json
// Controller UI (pretend a pad is connected): --pad-demo xbox|nintendo|playstation [--pad-remap]  (hint row; --pad-remap opens the Controller screen)
// Media popover fixtures: --packs-fixture default|downloading|error|fresh|off  --updates-fixture available|current|unconfigured|off|local|downloading|error (env GGXR_SHOT_PACKS / GGXR_SHOT_UPDATES still work)
// Pack manager run: npm run shot -- --qa-packs --dist-base http://127.0.0.1:<port> --out qa-shots/p45/packs.json [--pack public] [--steps enable,check,install,verify,tamper,verify,remove]
// Full local playlist run (no peers, offscreen): npm run shot -- --qa-playlist --out qa-shots/playlist/run.json [--step-sec 2] [--countdown 1]
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const get = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const die = (msg) => { console.error(`[shot] ${msg}`); process.exit(2); };
const json = (name) => {
  const v = get(name);
  if (v === undefined) return undefined;
  try { return JSON.parse(v); } catch (e) { return die(`--${name} is not valid JSON: ${e.message}`); }
};

const mainJs = path.join(root, 'dist-electron', 'main.cjs');
if (!existsSync(mainJs)) die('build output missing; run npm run build first');
const electronPath = createRequire(import.meta.url)('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const out = get('out');
const size = get('size', '1920x1080');
const m = /^(\d+)x(\d+)$/.exec(size);
if (!m) die(`bad --size "${size}"`);

if (args.includes('--qa-packs')) {
  // Drives the real pack manager (Media popover buttons, IPC, main-process PackManager) against a local fake release server.
  // npm run shot -- --qa-packs --dist-base http://127.0.0.1:<port> --out qa-shots/p45/packs.json [--pack public|local] [--steps enable,check,install,verify,tamper,verify,remove] [--timeout ms]
  if (!out) die('usage: --qa-packs --dist-base <url> --out <file.json> [--pack public|local] [--steps a,b,c] [--timeout ms]');
  const distBase = get('dist-base');
  if (!distBase) die('--qa-packs needs --dist-base <loopback url> (the fake release server)');
  const payload = JSON.stringify({ mode: 'packs', pack: get('pack', 'public'), steps: get('steps'), width: Number(m[1]), height: Number(m[2]), out: path.resolve(out), timeoutMs: Number(get('timeout', '900000')) });
  const r = spawnSync(electronPath, [root, `--ggxr-qa=${payload}`, `--ggxr-dist-base=${distBase}`], { stdio: 'inherit', env, cwd: root });
  process.exit(r.status ?? 1);
}

if (args.includes('--qa-playlist') || args.includes('--qa-quick')) {
  // The real panel + runner + main + test host with offscreen windows; writes every step start with its reveal time.
  if (!out) die('usage: --qa-playlist --out <file.json> [--step-sec N] [--countdown N] [--size WxH] [--timeout ms]');
  const mode = args.includes('--qa-quick') ? 'quick' : 'playlist';
  const payload = JSON.stringify({ mode, stepSec: Number(get('step-sec', '2')), countdownSec: Number(get('countdown', '1')), width: Number(m[1]), height: Number(m[2]), out: path.resolve(out), timeoutMs: Number(get('timeout', '240000')) });
  const r = spawnSync(electronPath, [root, `--ggxr-qa=${payload}`], { stdio: 'inherit', env, cwd: root });
  process.exit(r.status ?? 1);
}

const panel = args.includes('--panel');
const screen = get('screen');
const select = get('select');
const view = get('view');
const test = get('test');
const dpr = Number(get('dpr', '1'));
const timeoutMs = Number(get('timeout', '30000'));
if ((!test && !panel && !screen) || !out) die('usage: --test <id> | --panel | --screen <name>  --size WxH --out <file.png> [--params <json>] [--dpr N] [--accept-flash]');
if (!(dpr > 0)) die('bad --dpr');
let params = {};
try { params = JSON.parse(get('params', '{}')); } catch (e) { die(`--params is not valid JSON: ${e.message}`); }
if (screen && !['shootout', 'scorecard', 'lan', 'quick', 'fov'].includes(screen)) die(`unknown --screen "${screen}" (shootout|scorecard|lan|quick|fov)`);

let quickFixture;
const qf = get('quick-fixture');
if (qf) {
  try { quickFixture = JSON.stringify(JSON.parse(readFileSync(path.resolve(qf), 'utf8'))); } catch (e) { die(`--quick-fixture: ${e.message}`); }
}
if (screen === 'quick' && !quickFixture && get('quick-step') === undefined) die('--screen quick needs --quick-fixture <file.json> (summary modal) or --quick-step <n> (the running screen)');
const slateAtArg = get('slate-at');

const payload = JSON.stringify({
  view, panel: panel || !!screen, select, popover: args.includes('--media-popover') ? 'media' : args.includes('--menu') ? 'menu' : args.includes('--about-popover') ? 'about' : args.includes('--popover') ? 'display' : '',
  test: test ?? '', width: Number(m[1]), height: Number(m[2]), dpr, params, out: path.resolve(out), timeoutMs, acceptFlash: args.includes('--accept-flash'),
  screen, overlay: json('overlay'), slate: json('slate'), slateAt: slateAtArg === undefined ? undefined : Number(slateAtArg),
  quickFixture, prompt: json('prompt'), fovPhoto: get('fov-photo') ? path.resolve(get('fov-photo')) : undefined, fovTab: get('fov-tab'), fovDist: get('fov-dist'),
  packsFixture: get('packs-fixture'), updatesFixture: get('updates-fixture'),
  padDemo: get('pad-demo'), padRemap: args.includes('--pad-remap'),
  plUser: args.includes('--pl-user'), plEdit: args.includes('--pl-edit'), quickStep: get('quick-step') === undefined ? undefined : Number(get('quick-step')),
});
const r = spawnSync(electronPath, [root, `--ggxr-shot=${payload}`], { stdio: 'inherit', env, cwd: root });
process.exit(r.status ?? 1);
