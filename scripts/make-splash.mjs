// SPDX-License-Identifier: GPL-3.0-only
// Generates build/splash.bmp (portable exe splash) from the REAL badge core/assets/gg_badge.png.
// The badge is only scaled and centred on a dark #14161a canvas (never redrawn), with the app name as text below it.
// Needs ffmpeg on PATH (or FFMPEG=<path>). Run: node scripts/make-splash.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const badge = path.join(root, 'core', 'assets', 'gg_badge.png');
const out = path.join(root, 'build', 'splash.bmp');
if (!existsSync(badge)) { console.error(`[splash] missing ${badge}`); process.exit(1); }
mkdirSync(path.dirname(out), { recursive: true });

const font = process.platform === 'win32' ? 'C\\:/Windows/Fonts/segoeui.ttf' : '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
const W = 480;
const H = 360;
const filter = [
  `color=c=0x14161a:s=${W}x${H}[bg]`,
  `[0:v]scale=-1:230:flags=lanczos,format=rgba[badge]`,
  `[bg][badge]overlay=(W-w)/2:28:format=auto[a]`,
  `[a]drawtext=fontfile='${font}':text='HPDL':fontcolor=0xe6e8eb:fontsize=30:x=(w-text_w)/2:y=272,drawtext=fontfile='${font}':text='Handheld & Portable Display Lab':fontcolor=0xa4a9b0:fontsize=18:x=(w-text_w)/2:y=316,format=bgr24`,
].join(';');
const r = spawnSync(process.env.FFMPEG || 'ffmpeg', ['-y', '-loglevel', 'error', '-i', badge, '-filter_complex', filter, '-frames:v', '1', out], { stdio: 'inherit' });
if (r.status !== 0) { console.error('[splash] ffmpeg failed'); process.exit(r.status || 1); }
console.log(`[splash] wrote ${path.relative(root, out)} (${W}x${H})`);
