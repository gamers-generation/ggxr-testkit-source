// SPDX-License-Identifier: GPL-3.0-only
// The transfer characteristic from an HEVC sequence parameter set (ITU-T H.265 7.3.2.2 and E.2.1). Many HDR10 encodes
// say "PQ" only here, not in the container. Everything before the VUI has to be walked bit by bit to get there.

class Bits {
  private pos = 0;
  constructor(private readonly b: Uint8Array) {}
  u(n: number): number {
    if (this.pos + n > this.b.length * 8) throw new Error('short');
    let v = 0;
    for (let i = 0; i < n; i++, this.pos++) v = v * 2 + ((this.b[this.pos >> 3] >> (7 - (this.pos & 7))) & 1);
    return v;
  }
  /** Exp-Golomb. */
  ue(): number {
    let zeros = 0;
    while (this.u(1) === 0) if (++zeros > 31) throw new Error('bad');
    return 2 ** zeros - 1 + this.u(zeros);
  }
  skipUe(n: number): void { for (let i = 0; i < n; i++) this.ue(); }
}

/** NAL payload without the 2-byte header and the emulation prevention bytes (00 00 03). */
function payload(nal: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 2, zeros = 0; i < nal.length; i++) {
    if (zeros >= 2 && nal[i] === 3) { zeros = 0; continue; }
    zeros = nal[i] === 0 ? zeros + 1 : 0;
    out.push(nal[i]);
  }
  return Uint8Array.from(out);
}

/** H.273 transfer characteristic, or undefined when the SPS carries no colour description or cannot be read. */
export function spsTransfer(nal: Uint8Array): number | undefined {
  try {
    const r = new Bits(payload(nal));
    r.u(4);
    const sub = r.u(3);
    r.u(1);
    // profile_tier_level
    r.u(32); r.u(32); r.u(32);
    const present: [number, number][] = [];
    for (let i = 0; i < sub; i++) present.push([r.u(1), r.u(1)]);
    if (sub > 0) r.u((8 - sub) * 2);
    for (const [profile, level] of present) {
      if (profile) { r.u(32); r.u(32); r.u(24); }
      if (level) r.u(8);
    }
    r.ue();
    if (r.ue() === 3) r.u(1); // chroma format
    r.skipUe(2); // size
    if (r.u(1)) r.skipUe(4); // conformance window
    r.skipUe(2); // bit depths
    const pocBits = r.ue() + 4;
    const ordering = r.u(1);
    r.skipUe(3 * (ordering ? sub + 1 : 1));
    r.skipUe(6);
    if (r.u(1) && r.u(1)) { // scaling lists
      for (let size = 0; size < 4; size++) {
        for (let m = 0; m < 6; m += size === 3 ? 3 : 1) {
          if (!r.u(1)) r.ue();
          else r.skipUe(Math.min(64, 1 << (4 + (size << 1))) + (size > 1 ? 1 : 0));
        }
      }
    }
    r.u(2);
    if (r.u(1)) { r.u(8); r.skipUe(2); r.u(1); } // PCM
    const sets = r.ue();
    if (sets > 64) return undefined;
    let deltas = 0;
    for (let i = 0; i < sets; i++) {
      if (i > 0 && r.u(1)) { // predicted from the previous set
        r.u(1); r.ue();
        let next = 0;
        for (let j = 0; j <= deltas; j++) if (r.u(1) || r.u(1)) next++;
        deltas = next;
      } else {
        const negative = r.ue();
        const positive = r.ue();
        deltas = negative + positive;
        if (deltas > 32) return undefined;
        for (let j = 0; j < deltas; j++) { r.ue(); r.u(1); }
      }
    }
    if (r.u(1)) { // long-term pictures
      const n = r.ue();
      if (n > 32) return undefined;
      for (let i = 0; i < n; i++) r.u(pocBits + 1);
    }
    r.u(2);
    if (!r.u(1)) return undefined; // no VUI
    if (r.u(1) && r.u(8) === 255) r.u(32); // aspect ratio
    if (r.u(1)) r.u(1); // overscan
    if (!r.u(1)) return undefined; // no video signal type
    r.u(4);
    if (!r.u(1)) return undefined; // no colour description
    r.u(8);
    return r.u(8);
  } catch {
    return undefined;
  }
}

/** The first SPS inside an 'hvcC' record. */
export function hvccTransfer(c: Uint8Array): number | undefined {
  let o = 23;
  for (let a = 0; a < (c[22] ?? 0) && o + 3 <= c.length; a++) {
    const type = c[o] & 0x3f;
    const count = (c[o + 1] << 8) | c[o + 2];
    o += 3;
    for (let n = 0; n < count && o + 2 <= c.length; n++) {
      const len = (c[o] << 8) | c[o + 1];
      if (type === 33 && o + 2 + len <= c.length) return spsTransfer(c.subarray(o + 2, o + 2 + len));
      o += 2 + len;
    }
  }
  return undefined;
}
