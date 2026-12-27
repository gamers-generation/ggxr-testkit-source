// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { allowedFromPeer, encode, parseMessage, parseRemoteState, PROTOCOL_VERSION } from './protocol';

const hello = { t: 'hello', v: PROTOCOL_VERSION, pin: '123456', name: 'Phone', role: 'browser-client', caps: ['canvas'], display: { w: 1, h: 2, hz: 60, dpr: 2 } };

describe('protocol validation', () => {
  it('accepts a good hello and round-trips', () => {
    const m = parseMessage(JSON.stringify(hello));
    expect(m).toMatchObject({ t: 'hello', role: 'browser-client', pin: '123456' });
    expect(parseMessage(encode(m!))).toEqual(m);
  });
  it("welcome: 'local' and the older 'private' both read as local", () => {
    const w = (flavor: string) => parseMessage(JSON.stringify({ t: 'welcome', v: PROTOCOL_VERSION, peerId: 'abcdef12', hostName: 'PC', flavor }));
    expect(w('local')).toMatchObject({ flavor: 'local' });
    expect(w('private')).toMatchObject({ flavor: 'local' });
    expect(w('public')).toMatchObject({ flavor: 'public' });
    expect(w('other')).toBeNull();
  });
  it('rejects bad hellos', () => {
    for (const bad of [
      { ...hello, v: 2 }, { ...hello, role: 'admin' }, { ...hello, pin: '12345' }, { ...hello, pin: 123456 }, { ...hello, name: '' },
      { ...hello, caps: 'x' }, { ...hello, display: { w: 'a' } },
    ]) expect(parseMessage(JSON.stringify(bad)), JSON.stringify(bad)).toBeNull();
  });
  it('rejects garbage, unknown types and oversized frames', () => {
    expect(parseMessage('not json')).toBeNull();
    expect(parseMessage('[]')).toBeNull();
    expect(parseMessage('{"t":"drop-tables"}')).toBeNull();
    expect(parseMessage(JSON.stringify({ t: 'ping', t0: 'x' }))).toBeNull();
    expect(parseMessage(JSON.stringify({ t: 'ping', t0: 1, pad: 'x'.repeat(300_000) }))).toBeNull();
  });
  it('validates a prepare with a SyncRun', () => {
    const run = { runId: 'r1', testId: 'solid-color', params: { color: '#fff' }, overlay: { text: 'A', corner: 'tl', showClock: true } };
    expect(parseMessage(JSON.stringify({ t: 'prepare', run, provisionalHostWallMs: 5 }))).toMatchObject({ t: 'prepare' });
    expect(parseMessage(JSON.stringify({ t: 'prepare', run: { ...run, runId: '../x' }, provisionalHostWallMs: 5 }))).toBeNull();
    expect(parseMessage(JSON.stringify({ t: 'prepare', run: { ...run, overlay: { ...run.overlay, corner: 'zz' } }, provisionalHostWallMs: 5 }))).toBeNull();
    expect(parseMessage(JSON.stringify({ t: 'prepare', run, provisionalHostWallMs: 'soon' }))).toBeNull();
  });
  it('validates started / start / stop / gesture / remote', () => {
    expect(parseMessage(JSON.stringify({ t: 'started', runId: 'r1', revealWallMs: 10, frameMs: 8.3 }))).toMatchObject({ t: 'started' });
    expect(parseMessage(JSON.stringify({ t: 'started', runId: 'r1', revealWallMs: null, frameMs: 8.3 }))).toBeNull();
    expect(parseMessage(JSON.stringify({ t: 'start', runId: 'r1', atHostWallMs: 1 }))).toMatchObject({ t: 'start' });
    expect(parseMessage(JSON.stringify({ t: 'stop' }))).toEqual({ t: 'stop' });
    expect(parseMessage(JSON.stringify({ t: 'gesture', gesture: 'swipe-left' }))).toMatchObject({ gesture: 'swipe-left' });
    expect(parseMessage(JSON.stringify({ t: 'gesture', gesture: 'shake' }))).toBeNull();
    expect(parseMessage(JSON.stringify({ t: 'remote', cmd: 'open', args: { testId: 'a' } }))).toMatchObject({ cmd: 'open' });
    expect(parseMessage(JSON.stringify({ t: 'remote', cmd: 'rm -rf' }))).toBeNull();
  });
  it('validates RemoteState', () => {
    const ok = { tests: [{ id: 'a', title: 'A', group: 'g' }], current: { testId: 'a', title: 'A', views: [{ id: 'v', title: 'V' }] }, playlist: { title: 'P', step: 1, steps: 3, running: true }, quick: { question: 'Q?', options: [{ key: 'y', label: 'Yes' }] } };
    expect(parseRemoteState(ok)).toEqual(ok);
    expect(parseRemoteState({ tests: [{ id: 'a' }] })).toBeNull();
    expect(parseRemoteState({ tests: [], quick: { question: 'Q', options: 'x' } })).toBeNull();
  });
  it('limits what each role may send', () => {
    expect(allowedFromPeer('remote', 'remote')).toBe(true);
    expect(allowedFromPeer('remote', 'started')).toBe(false);
    expect(allowedFromPeer('browser-client', 'started')).toBe(true);
    expect(allowedFromPeer('browser-client', 'remote')).toBe(false);
    expect(allowedFromPeer('app-client', 'ping')).toBe(true);
  });
});

describe('swap displays over the remote', () => {
  it('is a remote command and carries the button state', () => {
    expect(parseRemoteState({ tests: [], swap: { ok: false, reason: 'one display' } })?.swap).toEqual({ ok: false, reason: 'one display' });
    expect(parseRemoteState({ tests: [], swap: { ok: 'yes' } })).toBeNull();
    expect(parseMessage(encode({ t: 'remote', cmd: 'swap-displays' } as never))).not.toBeNull();
  });
});
