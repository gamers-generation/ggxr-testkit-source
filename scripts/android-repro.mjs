// SPDX-License-Identifier: GPL-3.0-only
// Reproducible-build check for the Android APK (F-Droid "reproducible builds" route, see private/docs/phases/P4.9-fdroid.md).
//   node scripts/android-repro.mjs [--ref HEAD] [--keep] [--with-media] [--b-lf] [--signed <release.apk>] [--report <file.json>]
// Makes TWO separate clean clones of a committed ref (default HEAD) in a temp folder OUTSIDE the repo, runs `npm ci` and the
// unsigned release build (`android-build.mjs --release`, no keystore.properties in a clone, so assembleRelease leaves
// app-release-unsigned.apk) in each, then compares the two APKs: byte compare first, and if they differ, a per-entry
// listing (name, CRC, sizes, method, DOS time, order) plus apkanalyzer's own compare when the SDK has it.
// Uncommitted work is never part of the check. The build itself is not changed here; differences are only reported.
// --with-media links the local public media pack (git-ignored, not in a clone) into both clones, so the media subset is
//   part of the comparison too. Without it the clones get no built-in media, which is also what F-Droid would see today.
// --b-lf checks clone b out with core.autocrlf=false (LF line endings, as on F-Droid's Linux build server) while clone a
//   uses this machine's git settings (core.autocrlf=true on this PC), to catch line-ending differences.
// --signed <apk> also checks a signed release APK against build a the way F-Droid's apksigcopier does for v2/v3
//   signatures: drop the APK Signing Block, fix the central-directory offset, and byte-compare with the unsigned build.
// The temp clones are deleted at the end unless --keep.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { root, sdkRoot, toolchain, toolEnv } from './android-env.mjs';

// ---------- zip reading (pure; unit-tested) ----------

/** Central-directory listing of a zip/APK buffer: [{ name, method, time, date, crc, csize, usize, offset, extraLen, index }]. */
export function listZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file (no end of central directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`bad central directory entry at ${p}`);
    const method = buf.readUInt16LE(p + 10);
    const time = buf.readUInt16LE(p + 12);
    const date = buf.readUInt16LE(p + 14);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    out.push({ name, method, time, date, crc, csize, usize, offset, extraLen: elen, index: k });
    p += 46 + nlen + elen + clen;
  }
  return out;
}

/** Uncompressed bytes of one entry (stored or deflated). */
export function readEntry(buf, e) {
  const p = e.offset;
  if (buf.readUInt32LE(p) !== 0x04034b50) throw new Error(`bad local header for ${e.name}`);
  const start = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28);
  const raw = buf.subarray(start, start + e.csize);
  if (e.method === 0) return Buffer.from(raw);
  if (e.method === 8) return inflateRawSync(raw);
  throw new Error(`unsupported zip method ${e.method} for ${e.name}`);
}

/** Entry-level differences between two listings. */
export function diffListings(a, b) {
  const ma = new Map(a.map((e) => [e.name, e]));
  const mb = new Map(b.map((e) => [e.name, e]));
  const onlyA = a.filter((e) => !mb.has(e.name)).map((e) => e.name);
  const onlyB = b.filter((e) => !ma.has(e.name)).map((e) => e.name);
  const changed = [];
  for (const ea of a) {
    const eb = mb.get(ea.name);
    if (!eb) continue;
    const why = [];
    if (ea.crc !== eb.crc || ea.usize !== eb.usize) why.push('content');
    if (ea.method !== eb.method) why.push('method');
    if (ea.csize !== eb.csize && ea.crc === eb.crc) why.push('compressed size');
    if (ea.time !== eb.time || ea.date !== eb.date) why.push('timestamp');
    if (ea.extraLen !== eb.extraLen) why.push('extra field (alignment)');
    if (ea.index !== eb.index) why.push('order');
    if (why.length) changed.push({ name: ea.name, why, a: { crc: ea.crc, usize: ea.usize, csize: ea.csize }, b: { crc: eb.crc, usize: eb.usize, csize: eb.csize } });
  }
  return { onlyA, onlyB, changed };
}

/**
 * The unsigned APK inside a v2/v3-signed one: removes the APK Signing Block (between the last entry and the central
 * directory) and moves the EOCD central-directory offset back. Returns null when there is no signing block.
 */
export function stripSigningBlock(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file');
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (cdOff < 32 || buf.toString('latin1', cdOff - 16, cdOff) !== 'APK Sig Block 42') return null;
  const size = Number(buf.readBigUInt64LE(cdOff - 24)); // size of the block, excluding this leading size field
  const start = cdOff - size - 8;
  if (start < 0 || Number(buf.readBigUInt64LE(start)) !== size) throw new Error('malformed APK Signing Block');
  const out = Buffer.concat([buf.subarray(0, start), buf.subarray(cdOff)]);
  out.writeUInt32LE(start, out.length - (buf.length - eocd) + 16);
  return out;
}

/** Rough cause label for a differing entry, to point at the fix. */
export function classify(name) {
  if (/^classes\d*\.dex$/.test(name)) return 'dex (R8/D8 output)';
  if (/baseline\.prof(m)?$/.test(name)) return 'ART baseline profile';
  if (/^assets\/public\/assets\/.*\.(js|css)$/.test(name)) return 'Vite bundle';
  if (/^assets\/public\/media\//.test(name)) return 'media subset';
  if (/^assets\/public\//.test(name)) return 'web assets';
  if (/^assets\/capacitor\./.test(name)) return 'Capacitor config/plugins json';
  if (name === 'resources.arsc' || name === 'AndroidManifest.xml' || /^res\//.test(name)) return 'aapt2 resources';
  if (/^META-INF\//.test(name)) return 'META-INF (version files / signature)';
  if (/^kotlin\//.test(name) || /\.kotlin_builtins$/.test(name)) return 'Kotlin metadata';
  return 'other';
}

// ---------- the check ----------

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function sh(label, cmd, args, opts = {}) {
  console.log(`[android-repro] ${label}`);
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { stdio: opts.capture ? 'pipe' : 'inherit', encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  if (r.status !== 0) {
    if (opts.capture) process.stderr.write(`${r.stdout ?? ''}${r.stderr ?? ''}`);
    throw new Error(`${label} failed (exit ${r.status ?? r.error}) after ${secs} s`);
  }
  console.log(`[android-repro] ${label}: ok (${secs} s)`);
  return r;
}

const npmCmd = process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'npm';
const npmArgs = (args) => (process.platform === 'win32' ? ['/d', '/s', '/c', `npm ${args.join(' ')}`] : args);

/** sha256 of every file under dir, keyed by forward-slash relative path. */
function treeHashes(dir) {
  const out = {};
  if (!existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) out[path.relative(dir, p).replace(/\\/g, '/')] = sha256(readFileSync(p));
    }
  }
  return out;
}

function firstTextDiff(x, y) {
  const a = x.toString('utf8');
  const b = y.toString('utf8');
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return { at: i, a: a.slice(Math.max(0, i - 40), i + 60), b: b.slice(Math.max(0, i - 40), i + 60) };
}

function rmTree(dir) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); return true; } catch (err) { console.warn(`[android-repro] could not delete ${dir}: ${err.message}`); return false; }
}

function main(argv) {
  const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
  const ref = opt('--ref', 'HEAD');
  const keep = argv.includes('--keep');
  const withMedia = argv.includes('--with-media');
  const reportPath = opt('--report', null);
  const bLf = argv.includes('--b-lf');
  const signed = opt('--signed', null);

  const sha = sh(`resolve ${ref}`, 'git', ['rev-parse', ref], { cwd: root, capture: true }).stdout.trim();
  const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  if (dirty) console.log('[android-repro] note: the working tree has uncommitted changes; they are NOT part of this check (clones use the commit only)');

  const base = path.join(os.tmpdir(), `ggxr-repro-${Date.now()}`);
  if (path.resolve(base).toLowerCase().startsWith(path.resolve(root).toLowerCase() + path.sep)) throw new Error('temp folder is inside the repo');
  mkdirSync(base, { recursive: true });
  const report = { ref, commit: sha, startedAt: new Date().toISOString(), base, withMedia, bLf, builds: {}, result: null };
  const apks = {};
  const wwwHashes = {};
  const t0 = Date.now();
  try {
    for (const tag of ['a', 'b']) {
      const dir = path.join(base, tag);
      const eol = tag === 'b' && bLf ? ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf'] : [];
      sh(`${tag}: git clone${eol.length ? ' (LF checkout)' : ''}`, 'git', [...eol, 'clone', '--quiet', '--no-hardlinks', '--no-checkout', ...(eol.length ? ['--config', 'core.autocrlf=false', '--config', 'core.eol=lf'] : []), root, dir]);
      sh(`${tag}: checkout ${sha.slice(0, 10)}`, 'git', ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', sha], { cwd: dir });
      if (withMedia) {
        const src = path.join(root, 'media', 'packs', 'public');
        if (!existsSync(path.join(src, 'manifest.json'))) throw new Error('--with-media: no local public pack at media/packs/public');
        mkdirSync(path.join(dir, 'media', 'packs'), { recursive: true });
        symlinkSync(src, path.join(dir, 'media', 'packs', 'public'), 'junction');
      }
      const env = { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1', GGXR_TOOLCHAIN: toolchain };
      sh(`${tag}: npm ci`, npmCmd, npmArgs(['ci', '--no-audit', '--no-fund']), { cwd: dir, env });
      sh(`${tag}: unsigned release build`, process.execPath, [path.join(dir, 'scripts', 'android-build.mjs'), '--release'], { cwd: dir, env });
      const apk = path.join(dir, 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release-unsigned.apk');
      if (!existsSync(apk)) throw new Error(`${tag}: no unsigned APK at ${apk}`);
      apks[tag] = readFileSync(apk);
      wwwHashes[tag] = treeHashes(path.join(dir, 'mobile', 'www'));
      report.builds[tag] = { apk, bytes: apks[tag].length, sha256: sha256(apks[tag]) };
      console.log(`[android-repro] ${tag}: ${apks[tag].length} bytes, sha256 ${report.builds[tag].sha256}`);
    }

    if (signed) {
      const sb = readFileSync(path.resolve(signed));
      const stripped = stripSigningBlock(sb);
      report.signed = { apk: path.resolve(signed), bytes: sb.length, hasSigningBlock: !!stripped };
      if (stripped) {
        report.signed.strippedSha256 = sha256(stripped);
        report.signed.matchesBuildA = report.signed.strippedSha256 === report.builds.a.sha256;
        if (!report.signed.matchesBuildA) {
          const d = diffListings(listZip(stripped), listZip(apks.a));
          report.signed.diff = { onlyInSigned: d.onlyA, onlyInBuild: d.onlyB, changed: d.changed.map((c) => ({ name: c.name, why: c.why, cause: classify(c.name) })) };
        }
      }
      console.log(`[android-repro] signed APK minus signing block ${report.signed.matchesBuildA ? 'MATCHES' : 'does NOT match'} build a`);
    }
    const same = report.builds.a.sha256 === report.builds.b.sha256;
    report.result = same ? 'identical' : 'different';
    if (!same) {
      const la = listZip(apks.a);
      const lb = listZip(apks.b);
      const d = diffListings(la, lb);
      const byName = new Map(lb.map((e) => [e.name, e]));
      report.entries = { a: la.length, b: lb.length, onlyA: d.onlyA, onlyB: d.onlyB };
      report.changed = d.changed.map((c) => {
        const row = { ...c, cause: classify(c.name) };
        if (c.why.includes('content') && /\.(js|css|json|html|xml|txt|properties|version)$/i.test(c.name)) {
          try { row.firstDiff = firstTextDiff(readEntry(apks.a, la.find((e) => e.name === c.name)), readEntry(apks.b, byName.get(c.name))); } catch { /* binary xml etc. */ }
        }
        return row;
      });
      // Web bundle before packaging: separates Vite output from Gradle/aapt2/R8 output.
      const wa = wwwHashes.a;
      const wb = wwwHashes.b;
      report.www = {
        files: Object.keys(wa).length,
        differ: Object.keys({ ...wa, ...wb }).filter((k) => wa[k] !== wb[k]).sort(),
      };
      const analyzer = path.join(sdkRoot, 'cmdline-tools', 'latest', 'bin', process.platform === 'win32' ? 'apkanalyzer.bat' : 'apkanalyzer');
      if (existsSync(analyzer)) {
        const args = ['apk', 'compare', '--different-only', report.builds.a.apk, report.builds.b.apk];
        const r = process.platform === 'win32'
          ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${analyzer}" ${args.map((x) => `"${x}"`).join(' ')}"`], { encoding: 'utf8', env: toolEnv(), windowsVerbatimArguments: true, maxBuffer: 64 * 1024 * 1024 })
          : spawnSync(analyzer, args, { encoding: 'utf8', env: toolEnv(), maxBuffer: 64 * 1024 * 1024 });
        report.apkanalyzer = { status: r.status, out: (r.stdout || '').split(/\r?\n/).filter(Boolean).slice(0, 200), err: (r.stderr || '').trim().slice(0, 2000) };
      }
    }
  } catch (err) {
    report.result = 'error';
    report.error = err.message;
    console.error(`[android-repro] ${err.message}`);
  } finally {
    report.minutes = +((Date.now() - t0) / 60000).toFixed(1);
    if (!keep) report.cleanedUp = rmTree(base);
    else console.log(`[android-repro] --keep: clones left in ${base}`);
  }

  const json = JSON.stringify(report, null, 2);
  if (reportPath) { writeFileSync(reportPath, json); console.log(`[android-repro] report: ${reportPath}`); }
  console.log('[android-repro] ---');
  console.log(`[android-repro] result: ${report.result}${report.error ? ` (${report.error})` : ''}`);
  if (report.builds.a && report.builds.b) {
    console.log(`  a: ${report.builds.a.sha256}  ${report.builds.a.bytes} bytes`);
    console.log(`  b: ${report.builds.b.sha256}  ${report.builds.b.bytes} bytes`);
  }
  if (report.signed) console.log(`  signed ${path.basename(report.signed.apk)}: ${report.signed.hasSigningBlock ? (report.signed.matchesBuildA ? 'same bytes as build a once the signing block is removed' : `differs from build a (${report.signed.diff.changed.length} changed, ${report.signed.diff.onlyInSigned.length}/${report.signed.diff.onlyInBuild.length} only in signed/build)`) : 'no v2/v3 signing block found'}`);
  if (report.changed) {
    console.log(`  entries: ${report.entries.a} vs ${report.entries.b}; only in a: ${report.entries.onlyA.length}; only in b: ${report.entries.onlyB.length}; changed: ${report.changed.length}`);
    for (const c of report.changed.slice(0, 40)) console.log(`  - ${c.name}  [${c.why.join(', ')}]  ${c.cause}`);
    console.log(`  web bundle (mobile/www): ${report.www.differ.length} of ${report.www.files} files differ${report.www.differ.length ? `: ${report.www.differ.slice(0, 10).join(', ')}` : ''}`);
  }
  process.exit(report.result === 'identical' ? 0 : report.result === 'different' ? 1 : 2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
