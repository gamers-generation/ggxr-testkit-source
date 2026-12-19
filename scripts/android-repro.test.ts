// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
// @ts-expect-error plain .mjs script without types
import { classify, diffListings, listZip, readEntry } from './android-repro.mjs';

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}

/** Minimal zip writer for the tests: [name, content, deflate?, dosTime]. */
function makeZip(entries: Array<[string, string, boolean?, number?]>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let off = 0;
  for (const [name, text, deflate = false, time = 0] of entries) {
    const data = Buffer.from(text);
    const body = deflate ? deflateRawSync(data) : data;
    const n = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(deflate ? 8 : 0, 8); lh.writeUInt16LE(time, 10);
    lh.writeUInt32LE(crc32(data), 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(deflate ? 8 : 0, 10); ch.writeUInt16LE(time, 12);
    ch.writeUInt32LE(crc32(data), 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(off, 42);
    locals.push(lh, n, body);
    centrals.push(ch, n);
    off += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

describe('android-repro zip helpers', () => {
  it('lists and reads stored and deflated entries', () => {
    const z = makeZip([['a.txt', 'hello'], ['classes.dex', 'x'.repeat(500), true]]);
    const l = listZip(z);
    expect(l.map((e: { name: string }) => e.name)).toEqual(['a.txt', 'classes.dex']);
    expect(readEntry(z, l[0]).toString()).toBe('hello');
    expect(readEntry(z, l[1]).toString()).toBe('x'.repeat(500));
  });

  it('identical zips have no differences', () => {
    const a = listZip(makeZip([['a', '1'], ['b', '2']]));
    const b = listZip(makeZip([['a', '1'], ['b', '2']]));
    expect(diffListings(a, b)).toEqual({ onlyA: [], onlyB: [], changed: [] });
  });

  it('reports content, timestamp, order and missing entries', () => {
    const a = listZip(makeZip([['assets/public/assets/index-abc.js', 'one'], ['res/x.xml', 'same', false, 1], ['only-a', 'z']]));
    const b = listZip(makeZip([['res/x.xml', 'same', false, 2], ['assets/public/assets/index-abc.js', 'two']]));
    const d = diffListings(a, b);
    expect(d.onlyA).toEqual(['only-a']);
    expect(d.onlyB).toEqual([]);
    const js = d.changed.find((c: { name: string }) => c.name.endsWith('.js'));
    expect(js.why).toContain('content');
    expect(js.why).toContain('order');
    expect(d.changed.find((c: { name: string }) => c.name === 'res/x.xml').why).toEqual(['timestamp', 'order']);
  });

  it('classifies entries by likely cause', () => {
    expect(classify('classes2.dex')).toBe('dex (R8/D8 output)');
    expect(classify('assets/dexopt/baseline.prof')).toBe('ART baseline profile');
    expect(classify('assets/public/assets/index-Dk3.js')).toBe('Vite bundle');
    expect(classify('assets/public/media/public/x.opus')).toBe('media subset');
    expect(classify('resources.arsc')).toBe('aapt2 resources');
  });
});
