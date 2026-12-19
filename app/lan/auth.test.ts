// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { LOCKOUT_MS, Pairing, TOKEN_TTL_MS } from './auth';

describe('pairing', () => {
  it('makes 6-digit PINs and a new one on regenerate', () => {
    const p = new Pairing();
    expect(p.currentPin).toMatch(/^\d{6}$/);
    const seen = new Set([p.currentPin]);
    for (let i = 0; i < 20; i++) seen.add(p.regenerate());
    expect(seen.size).toBeGreaterThan(15);
  });
  it('accepts the PIN and issues a token', () => {
    const p = new Pairing(() => 0, '123456');
    const r = p.pair('1.1.1.1', '123456');
    expect(r.ok).toBe(true);
    expect(p.checkToken((r as { token: string }).token)).toBe(true);
    expect(p.checkToken('nope')).toBe(false);
    expect(p.checkToken(undefined)).toBe(false);
  });
  it('rejects non-string and short PINs', () => {
    const p = new Pairing(() => 0, '123456');
    expect(p.pair('a', 123456).ok).toBe(false);
    expect(p.pair('a', '12345').ok).toBe(false);
  });
  it('locks an IP out for 60 s after 5 wrong PINs, even for the right PIN', () => {
    let now = 1000;
    const p = new Pairing(() => now, '123456');
    for (let i = 0; i < 4; i++) expect(p.pair('9.9.9.9', '000000')).toEqual({ ok: false, reason: 'wrong-pin' });
    expect(p.pair('9.9.9.9', '000000')).toMatchObject({ ok: false, reason: 'locked' });
    expect(p.pair('9.9.9.9', '123456')).toMatchObject({ ok: false, reason: 'locked' });
    expect(p.pair('8.8.8.8', '123456').ok).toBe(true); // other IPs are not affected
    now += LOCKOUT_MS - 1;
    expect(p.pair('9.9.9.9', '123456')).toMatchObject({ ok: false, reason: 'locked' });
    now += 2;
    expect(p.pair('9.9.9.9', '123456').ok).toBe(true);
  });
  it('a right PIN resets the wrong-PIN count', () => {
    const p = new Pairing(() => 0, '123456');
    for (let i = 0; i < 4; i++) p.pair('x', '000000');
    expect(p.pair('x', '123456').ok).toBe(true);
    for (let i = 0; i < 4; i++) expect(p.pair('x', '000000').ok).toBe(false);
    expect(p.lockedFor('x')).toBe(0);
  });
  it('tokens expire and regenerate() revokes them', () => {
    let now = 0;
    const p = new Pairing(() => now, '123456');
    const t = (p.pair('a', '123456') as { token: string }).token;
    now += TOKEN_TTL_MS - 1;
    expect(p.checkToken(t)).toBe(true); // slides
    now += TOKEN_TTL_MS - 1;
    expect(p.checkToken(t)).toBe(true);
    now += TOKEN_TTL_MS + 1;
    expect(p.checkToken(t)).toBe(false);
    const t2 = (p.pair('a', '123456') as { token: string }).token;
    p.regenerate('654321');
    expect(p.checkToken(t2)).toBe(false);
  });
});
