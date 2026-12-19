// SPDX-License-Identifier: GPL-3.0-only
// LAN pairing: 6-digit PIN, short-lived session tokens, per-IP lockout. Pure (injectable clock), unit-tested.
import crypto from 'node:crypto';

export const MAX_WRONG_PINS = 5;
export const LOCKOUT_MS = 60_000;
export const TOKEN_TTL_MS = 2 * 60 * 60 * 1000;

export function newPin(): string { return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'); }
export function newToken(): string { return crypto.randomBytes(24).toString('base64url'); }

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export type PairResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'locked'; retryAfterSec: number }
  | { ok: false; reason: 'wrong-pin' };

export class Pairing {
  private pin: string;
  private tokens = new Map<string, number>(); // token -> expiry
  private fails = new Map<string, { n: number; until: number }>();

  constructor(private readonly now: () => number = Date.now, pin?: string) { this.pin = pin ?? newPin(); }

  get currentPin(): string { return this.pin; }

  /** New PIN; every existing token and lockout is dropped. */
  regenerate(pin?: string): string {
    this.pin = pin ?? newPin();
    this.tokens.clear();
    this.fails.clear();
    return this.pin;
  }

  lockedFor(ip: string): number {
    const f = this.fails.get(ip);
    if (!f || f.until <= this.now()) return 0;
    return Math.ceil((f.until - this.now()) / 1000);
  }

  /** Check a PIN from `ip`. Wrong PINs count; the 5th one starts a 60 s lockout for that IP. */
  pair(ip: string, pin: unknown): PairResult {
    const locked = this.lockedFor(ip);
    if (locked > 0) return { ok: false, reason: 'locked', retryAfterSec: locked };
    if (typeof pin === 'string' && /^\d{6}$/.test(pin) && safeEqual(pin, this.pin)) {
      this.fails.delete(ip);
      const token = newToken();
      this.tokens.set(token, this.now() + TOKEN_TTL_MS);
      return { ok: true, token };
    }
    const prev = this.fails.get(ip);
    const n = (prev && prev.until <= this.now() && prev.n >= MAX_WRONG_PINS ? 0 : prev?.n ?? 0) + 1;
    if (n >= MAX_WRONG_PINS) {
      this.fails.set(ip, { n, until: this.now() + LOCKOUT_MS });
      return { ok: false, reason: 'locked', retryAfterSec: Math.ceil(LOCKOUT_MS / 1000) };
    }
    this.fails.set(ip, { n, until: 0 });
    return { ok: false, reason: 'wrong-pin' };
  }

  /** Valid token? Slides the expiry. */
  checkToken(token: unknown): boolean {
    if (typeof token !== 'string' || token === '') return false;
    const exp = this.tokens.get(token);
    if (exp === undefined) return false;
    if (exp <= this.now()) { this.tokens.delete(token); return false; }
    this.tokens.set(token, this.now() + TOKEN_TTL_MS);
    return true;
  }

  revoke(token: string): void { this.tokens.delete(token); }
}
