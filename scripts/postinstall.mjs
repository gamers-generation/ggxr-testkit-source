// SPDX-License-Identifier: GPL-3.0-only
// npm may skip dependency install scripts (allowScripts policy); make sure the Electron binary is present.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const installJs = path.join(root, 'node_modules', 'electron', 'install.js');
const dist = path.join(root, 'node_modules', 'electron', 'dist');
if (existsSync(installJs) && !existsSync(dist)) {
  const r = spawnSync(process.execPath, [installJs], { stdio: 'inherit' });
  if (r.status !== 0) console.warn('[postinstall] electron binary download failed; run: node node_modules/electron/install.js');
}
