// Adds "SPDX-License-Identifier: GPL-3.0-only" to source files in the public tree that lack it.
//   node scripts/spdx.mjs [--check] [dir ...]     default dirs: app core web scripts media/tools + root configs
// --check lists files without the header and exits 1 if there are any. A shebang line stays first.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listPublicFiles, ROOT } from './public-tree.mjs';

export const SPDX = 'SPDX-License-Identifier: GPL-3.0-only';
const SLASH = new Set(['.ts', '.tsx', '.mts', '.mjs', '.cjs', '.js']);
const HASH = new Set(['.py', '.ps1', '.sh']);

export function commentFor(file) {
  const ext = path.extname(file).toLowerCase();
  return SLASH.has(ext) ? `// ${SPDX}` : HASH.has(ext) ? `# ${SPDX}` : null;
}

/** Returns the text with the header added, or null when it is not a source file or already has one. */
export function withHeader(file, text) {
  const c = commentFor(file);
  if (!c || text.slice(0, 2000).includes(SPDX)) return null;
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  if (text.startsWith('#!')) { const i = text.indexOf('\n'); return text.slice(0, i + 1) + c + nl + text.slice(i + 1); }
  return c + nl + text;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const dirs = args.filter((a) => !a.startsWith('--'));
  const scope = dirs.length ? dirs : ['app/', 'core/', 'web/', 'scripts/', 'media/tools/', 'vite.config.ts', 'vite.web.config.ts', 'vitest.config.ts', 'electron-builder.config.cjs'];
  const files = listPublicFiles().filter((f) => scope.some((d) => f === d || f.startsWith(d.endsWith('/') ? d : `${d}/`)));
  const missing = [];
  for (const f of files) {
    const full = path.join(ROOT, f);
    const next = withHeader(f, fs.readFileSync(full, 'utf8'));
    if (next === null) continue;
    missing.push(f);
    if (!check) fs.writeFileSync(full, next);
  }
  console.log(`${check ? 'missing the SPDX header' : 'added the SPDX header to'}: ${missing.length} file(s)`);
  if (check && missing.length) { console.log(missing.join('\n')); process.exit(1); }
}
