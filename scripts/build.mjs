// SPDX-License-Identifier: GPL-3.0-only
// Build everything: typecheck, Electron main + preload (esbuild), renderer pages (Vite), web client + remote (Vite, dist/web).
// Usage: node scripts/build.mjs [--flavor local|public]  (private is an alias of local) [--audit] [--skip-typecheck]
// Flavour comes from --flavor, else GGXR_FLAVOR, else the default from scripts/flavor.cjs (local with the overlay, else public).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

const argv = process.argv.slice(2);
const flagIdx = argv.indexOf('--flavor');
let flavor;
try { flavor = createRequire(import.meta.url)('./flavor.cjs').resolveFlavor(flagIdx >= 0 ? argv[flagIdx + 1] : process.env.GGXR_FLAVOR).flavor; } catch (e) { console.error(`[build] ${e.message}`); process.exit(1); }
process.env.GGXR_FLAVOR = flavor;
console.log(`[build] flavour: ${flavor}`);

function run(label, cmd, args) {
  console.log(`[build] ${label}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: root });
  if (r.status !== 0) {
    console.error(`[build] ${label} failed (exit ${r.status ?? r.signal})`);
    process.exit(r.status || 1);
  }
}

if (flavor === 'public' || argv.includes('--audit')) {
  // Public builds always pass the licence audit (incl. the blocked-media rules) before anything is built; --audit forces it for a local build too.
  run('license audit (public)', process.execPath, ['media/tools/license-audit.mjs', '--flavor', 'public']);
}

if (!argv.includes('--skip-typecheck')) {
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!existsSync(tsc)) {
    console.error('[build] typescript not installed; run npm install');
    process.exit(1);
  }
  run('typecheck', process.execPath, [tsc, '--noEmit', '-p', 'tsconfig.json']);
}

const { build: esbuild } = await import('esbuild');
console.log('[build] electron main + preload');
await esbuild({
  entryPoints: { main: 'app/main.ts', preload: 'app/preload.ts' },
  outdir: 'dist-electron',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  define: { __GGXR_FLAVOR__: JSON.stringify(flavor) },
  sourcemap: true,
  logLevel: 'warning',
});

console.log('[build] renderer (vite)');
const { build: viteBuild } = await import('vite');
await viteBuild({ configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn' });

console.log('[build] web client + phone remote (vite)');
await viteBuild({ configFile: path.join(root, 'vite.web.config.ts'), logLevel: 'warn' });

console.log(`[build] done (${flavor})`);
