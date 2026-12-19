// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { SyncRun } from '../../core/types';
import { alignToFrames, Coordinator, type Participant } from './coordinator';
import type { HostToPeer } from './protocol';

/** Manual clock and timers. */
function harness() {
  let now = 100_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      now = Math.max(now, next[1].at);
      next[1].fn();
    }
    now = end;
  };
  const c = new Coordinator({
    now: () => now,
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (h) => { timers.delete(h as number); },
  });
  const sent: Record<string, HostToPeer[]> = {};
  const add = (id: string): Participant => {
    sent[id] = [];
    const p: Participant = { id, name: id, role: 'app-client', send: (m) => { sent[id].push(m); } };
    c.setParticipant(p);
    return p;
  };
  return { c, add, sent, advance, now: () => now };
}
const run: SyncRun = { runId: 'r1', testId: 'solid-color', params: {} };

describe('coordinator', () => {
  it('starts at the provisional time when everyone is ready early', async () => {
    const h = harness();
    h.add('host'); h.add('p1');
    const t0 = h.now();
    const p = h.c.run(run);
    expect(h.sent.p1[0]).toMatchObject({ t: 'prepare', provisionalHostWallMs: t0 + 2500 });
    h.advance(300);
    h.c.onMessage('host', { t: 'ready', runId: 'r1' });
    h.c.onMessage('p1', { t: 'ready', runId: 'r1' });
    expect(h.sent.p1.find((m) => m.t === 'start')).toMatchObject({ atHostWallMs: t0 + 2500 });
    h.advance(2300);
    h.c.onMessage('host', { t: 'started', runId: 'r1', revealWallMs: t0 + 2500 + 4, frameMs: 8 });
    h.c.onMessage('p1', { t: 'started', runId: 'r1', revealWallMs: t0 + 2500 + 9, frameMs: 8 });
    const r = await p;
    expect(r.stragglers).toEqual([]);
    expect(r.spreadMs).toBe(5);
    expect(r.peers.find((x) => x.id === 'p1')?.errorMs).toBe(9);
  });
  it('uses now + 1.5 s when ready late, and starts without a straggler after 5 s', async () => {
    const h = harness();
    h.add('host'); h.add('slow');
    const t0 = h.now();
    const p = h.c.run(run);
    h.c.onMessage('host', { t: 'ready', runId: 'r1' });
    h.advance(5000);
    const start = h.sent.host.find((m) => m.t === 'start') as { atHostWallMs: number };
    expect(start.atHostWallMs).toBe(t0 + 5000 + 1500);
    expect(h.sent.slow.some((m) => m.t === 'start')).toBe(false);
    h.advance(1500);
    h.c.onMessage('host', { t: 'started', runId: 'r1', revealWallMs: t0 + 6500, frameMs: 8 });
    const r = await p;
    expect(r.stragglers).toEqual(['slow']);
    expect(r.peers.find((x) => x.id === 'slow')?.state).toBe('straggler');
    expect(r.peers.find((x) => x.id === 'host')?.state).toBe('revealed');
  });
  it('a failed peer does not hold the start; messages for other runs are ignored', async () => {
    const h = harness();
    h.add('host'); h.add('bad');
    const p = h.c.run(run);
    h.c.onMessage('bad', { t: 'ready', runId: 'other' });
    h.c.onMessage('bad', { t: 'failed', runId: 'r1', error: 'no webgl' });
    h.c.onMessage('host', { t: 'ready', runId: 'r1' });
    expect(h.sent.host.some((m) => m.t === 'start')).toBe(true);
    h.advance(3000);
    h.c.onMessage('host', { t: 'started', runId: 'r1', revealWallMs: h.now(), frameMs: 8 });
    const r = await p;
    expect(r.peers.find((x) => x.id === 'bad')).toMatchObject({ state: 'failed', error: 'no webgl' });
  });
  it('resolves after the grace period when a reveal never arrives', async () => {
    const h = harness();
    h.add('host');
    const p = h.c.run(run);
    h.c.onMessage('host', { t: 'ready', runId: 'r1' });
    h.advance(2500 + 3000);
    const r = await p;
    expect(r.peers[0].state).toBe('straggler');
  });
  it('a disconnect during prepare unblocks the run', async () => {
    const h = harness();
    h.add('host'); h.add('gone');
    const p = h.c.run(run);
    h.c.onMessage('host', { t: 'ready', runId: 'r1' });
    h.c.removeParticipant('gone');
    expect(h.sent.host.some((m) => m.t === 'start')).toBe(true);
    h.advance(3000);
    h.c.onMessage('host', { t: 'started', runId: 'r1', revealWallMs: h.now(), frameMs: 8 });
    expect((await p).peers.find((x) => x.id === 'gone')?.state).toBe('straggler');
  });
  it('works with no participants and stop() sends stop', async () => {
    const h = harness();
    expect((await h.c.run(run)).peers).toEqual([]);
    h.add('p1');
    h.c.stop(['p1']);
    expect(h.sent.p1[0]).toEqual({ t: 'stop' });
  });
});

describe('phase alignment to the host window frame timeline', () => {
  it('rounds up onto lastRaf + k*frameMs, and leaves the target alone without a usable report', () => {
    const f = { rafWallMs: 5000, frameMs: 33.3333 };
    for (const target of [101_000, 101_016.7, 101_033.3, 101_040.1]) {
      const a = alignToFrames(target, f);
      expect(a).toBeGreaterThanOrEqual(target - 1e-6);
      expect(a - target).toBeLessThan(33.3334);
      const k = (a - f.rafWallMs) / f.frameMs;
      expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-6);
    }
    expect(alignToFrames(101_000, undefined)).toBe(101_000);
    expect(alignToFrames(101_000, { rafWallMs: 5000, frameMs: 0 })).toBe(101_000);
    expect(alignToFrames(101_000, { rafWallMs: NaN, frameMs: 16 })).toBe(101_000);
  });
  it('the coordinator aligns the start to the host window only; peers and missing reports keep the plain time', () => {
    const h = harness();
    h.c.setParticipant({ id: 'host', name: 'host', role: 'host', send: (m) => { (h.sent.host ??= []).push(m); } });
    h.add('p1');
    const t0 = h.now();
    void h.c.run(run);
    h.advance(300);
    // a frame grid whose phase puts the plain start (t0 + 2500) almost exactly half a frame between two frames
    h.c.onMessage('host', { t: 'ready', runId: 'r1', rafWallMs: t0 + 2500 - 16.6 + 33.3333 * -10, frameMs: 33.3333 } as never);
    h.c.onMessage('p1', { t: 'ready', runId: 'r1' });
    const st = h.sent.p1.find((m) => m.t === 'start') as { atHostWallMs: number };
    const f = { rafWallMs: t0 + 2500 - 16.6 - 333.333, frameMs: 33.3333 };
    expect(st.atHostWallMs).toBeCloseTo(alignToFrames(t0 + 2500, f), 6);
    const k = (st.atHostWallMs - f.rafWallMs) / f.frameMs;
    expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-6);
    expect(st.atHostWallMs - (t0 + 2500)).toBeGreaterThan(16);
    // no report: unchanged
    const h2 = harness();
    h2.c.setParticipant({ id: 'host', name: 'host', role: 'host', send: (m) => { (h2.sent.host ??= []).push(m); } });
    const u0 = h2.now();
    void h2.c.run(run);
    h2.advance(300);
    h2.c.onMessage('host', { t: 'ready', runId: 'r1' });
    expect((h2.sent.host.find((m) => m.t === 'start') as { atHostWallMs: number }).atHostWallMs).toBe(u0 + 2500);
  });
});
