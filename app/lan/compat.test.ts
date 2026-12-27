// SPDX-License-Identifier: GPL-3.0-only
// LAN sync across versions: 0.1.3 (a snapshot of its parser and test list) against this version, in both directions.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { SyncRun } from '../../core/types';
import { discoverTests, isSuite } from '../../core/runner/loader';
import { ENTRY_VIEWS, LEGACY_TEST_IDS, oldRef, resolveRef, SUITE_ALIASES, TEST_ALIASES, type Params } from '../../core/tests/aliases';
import { appInfo, canOpen, concreteRef, KNOWN_IDS, planFor, UPDATE_MESSAGE } from './compat';
import { LanController, type LocalTest } from './controller';
import { parseMessage as parse013 } from './fixtures/protocol-0.1.3';
import tests013 from './fixtures/tests-0.1.3.json';
import { encode, parseMessage, PROTOCOL_VERSION } from './protocol';

vi.setConfig({ testTimeout: 20000 });

const OLD = tests013 as Record<string, { views?: string[]; params?: Record<string, string[] | string> }>;
const registry = discoverTests('local');

/** Every test id and param value in `ref` exists in 0.1.3. */
function expect013(testId: string, params: Params): void {
  const t = OLD[testId];
  expect(t?.params, `0.1.3 has test ${testId}`).toBeTruthy();
  for (const [k, v] of Object.entries(params)) {
    const spec = t.params![k];
    expect(spec, `0.1.3 ${testId} has ${k}`).toBeTruthy();
    // solid-color took any hex colour
    if (Array.isArray(spec) && !(testId === 'solid-color' && k === 'color')) expect(spec, `${testId}.${k}`).toContain(String(v));
  }
}

describe('the id lists', () => {
  it('match the suites here and the tests of 0.1.3', () => {
    const suites = Object.fromEntries(registry.filter(isSuite).map((e) => [e.manifest.id, e.manifest.views]));
    expect(ENTRY_VIEWS).toEqual(suites);
    expect([...LEGACY_TEST_IDS].sort()).toEqual(Object.keys(OLD).filter((id) => !OLD[id].views).sort());
    expect([...KNOWN_IDS].sort()).toEqual(registry.map((e) => e.manifest.id).sort());
  });
});

describe('0.1.3 parser with the new hello and welcome fields', () => {
  const extras = appInfo();
  it('keeps the frame and drops the extras', () => {
    const hello = encode({ t: 'hello', v: PROTOCOL_VERSION, name: 'x', role: 'app-client', caps: [], ...extras });
    expect(parse013(hello)).toEqual({ t: 'hello', v: 1, name: 'x', role: 'app-client', caps: [] });
    const welcome = encode({ t: 'welcome', v: PROTOCOL_VERSION, peerId: 'p1', hostName: 'PC', flavor: 'public', ...extras });
    expect(parse013(welcome)).toEqual({ t: 'welcome', v: 1, peerId: 'p1', hostName: 'PC', flavor: 'public' });
    expect(parseMessage(hello)).toMatchObject(extras);
    expect(parseMessage(welcome)).toMatchObject(extras);
  });
  it('a malformed extra does not drop the frame here either', () => {
    const m = parseMessage(JSON.stringify({ t: 'hello', v: 1, name: 'x', role: 'remote', caps: [], app: 7, ids: [1] }));
    expect(m).toEqual({ t: 'hello', v: 1, name: 'x', role: 'remote', caps: [] });
  });
});

describe('new reference as 0.1.3 knows it', () => {
  it('every 0.1.3 test goes there and back', () => {
    for (const id of LEGACY_TEST_IDS) {
      // gamut-hdr-info: its text readout is gone, so the view that replaced it has no exact old screen.
      // movie-player: 0.2.0's "All" leaves test patterns out, so the default playlist has no exact old list.
      if (id === 'movie-player') { expect(planFor(undefined, concreteRef({ testId: id }))).toEqual({ ok: false }); continue; }
      if (id === 'gamut-hdr-info') { expect(planFor(undefined, concreteRef({ testId: id }))).toEqual({ ok: false }); continue; }
      const now = concreteRef({ testId: id });
      const old = oldRef(now.testId, now.view, now.params)!;
      expect(old, id).toBeTruthy();
      expect(old.testId).toBe(id);
      expect013(old.testId, old.params);
      expect(concreteRef(old)).toMatchObject({ testId: now.testId, ...(now.view ? { view: now.view } : {}) });
    }
  });
  const cases: [string, string | undefined, Params, string, Params][] = [
    ['pixels', 'dead-pixel-hunt', {}, 'solid-color', { color: '#ffffff' }],
    ['pixels', 'dead-pixel-hunt', { color: '#123', loupe: false }, 'solid-color', { color: '#112233' }],
    ['pixels', 'dead-pixel-hunt', { color: '#FF0000', loupe: true, zoom: '16' }, 'dead-pixel-hunt', { color: '#ff0000', zoom: '16' }],
    ['uniformity-black', 'uniformity', { level: 'red32', zones: false }, 'mura-burnin', { view: 4 }],
    ['uniformity-black', 'uniformity', { level: '20', zones: true }, 'uniformity', { level: '20', zones: true }],
    ['geometry-reflections', 'geometry', { pattern: 'chromatic-aberration', cell: 60, spacing: 96 }, 'chromatic-aberration', { spacing: 96 }],
    ['geometry-reflections', 'reflections', { shape: 'stray', inverse: true, width: 300, height: 100, size: 20 }, 'stray-light', { variant: 'black-on-white', width: 300, height: 100 }],
    ['geometry-reflections', 'reflections', { shape: 'ring', inverse: false, width: 200 }, 'reflections', { shape: 'ring' }],
    ['frame-timing', 'vrr-sweep', {}, 'vrr-sweep', {}],
    ['audio-check', 'spl-log', {}, 'spl-log', {}],
    ['sbs-3d', undefined, {}, 'sbs-3d', {}],
  ];
  it.each(cases)('%s / %s %j -> %s', (testId, view, params, oldId, oldParams) => {
    const old = oldRef(testId, view, params)!;
    expect([old.testId, old.params]).toEqual([oldId, oldParams]);
    expect013(old.testId, old.params);
  });
  it.each([
    ['colour-check', 'wide-colour', {}],
    ['pixels', 'dead-pixel-hunt', { color: '#123456', loupe: true }],
    ['uniformity-black', 'uniformity', { level: 'grey16', zones: true }],
    ['movie-player', undefined, { filter: 'own' }],
    ['audio-check', 'music-player', { syncList: [{ title: 'a', own: true }] }],
    ['some-future-test', undefined, {}],
  ] as [string, string | undefined, Params][])('%s / %s %j has no old screen', (testId, view, params) => {
    expect(oldRef(testId, view, params)).toBeNull();
  });
  it('a peer that sent its ids is asked by them', () => {
    expect(planFor(KNOWN_IDS, concreteRef({ testId: 'colour-check', view: 'wide-colour' }))).toEqual({ ok: true });
    expect(planFor(['colour-check'], concreteRef({ testId: 'colour-check', view: 'wide-colour' }))).toEqual({ ok: false });
  });
});

// ---- over real sockets -------------------------------------------------------------------------------------------

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

const until = async (cond: () => boolean): Promise<void> => vi.waitFor(() => { if (!cond()) throw new Error('not yet'); }, { timeout: 5000, interval: 5 });

interface Seen { kind: string; run?: SyncRun; value?: unknown }

function controller(seen: Seen[]): LanController {
  let lan!: LanController;
  const local: LocalTest = {
    prepare: (run) => { seen.push({ kind: 'prepare', run }); queueMicrotask(() => lan.localReady(run.runId)); return true; },
    start: (runId, at) => { seen.push({ kind: 'start', value: runId }); queueMicrotask(() => lan.localRevealed(runId, at, 16)); },
    stop: () => { seen.push({ kind: 'stop' }); },
    view: (v) => { seen.push({ kind: 'view', value: v }); },
    params: (p) => { seen.push({ kind: 'params', value: p }); },
    gesture: (g) => { seen.push({ kind: 'gesture', value: g }); },
  };
  lan = new LanController({
    flavor: 'local', hostName: 'HOST-PC', webDir: '.', roots: () => ({ packs: new Map(), own: new Map() }), mediaItems: () => [],
    local, displayInfo: () => undefined, forwardRemote: () => undefined, handleRemote: () => true, pushStatus: () => undefined,
  });
  cleanup.push(() => lan.shutdown());
  return lan;
}

type Frame = Record<string, any>;

/** A joined peer; `old` = 0.1.3: its parser reads every frame and its hello has no version. */
async function peer(port: number, name: string, old: boolean): Promise<Frame[]> {
  const got: Frame[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  cleanup.push(() => ws.terminate());
  ws.on('message', (d) => {
    const m = (old ? parse013 : parseMessage)(d.toString()) as Frame | null;
    expect(m, `frame ${d.toString()}`).not.toBeNull();
    got.push(m!);
    if (m!.t === 'prepare') ws.send(JSON.stringify({ t: 'ready', runId: m!.run.runId }));
    if (m!.t === 'start') ws.send(JSON.stringify({ t: 'started', runId: m!.runId, revealWallMs: m!.atHostWallMs, frameMs: 16 }));
  });
  await new Promise((res) => ws.once('open', res));
  ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, pin: '123456', name, role: 'app-client', caps: ['canvas'], ...(old ? {} : appInfo()) }));
  await until(() => got.some((m) => m.t === 'welcome'));
  return got;
}

async function host(): Promise<{ lan: LanController; old: Frame[]; neu: Frame[] }> {
  const lan = controller([]);
  const { port } = await lan.server.enable({ port: 47990, pin: '123456' });
  const old = await peer(port, 'OLD-PC', true);
  const neu = await peer(port, 'NEW-PC', false);
  return { lan, old, neu };
}

/** Frames of the given types received since `from`, after a ping round trip has flushed the socket. */
const since = async (got: Frame[], from: number): Promise<Frame[]> => {
  await new Promise((r) => setTimeout(r, 50));
  return got.slice(from).filter((m) => ['prepare', 'start', 'stop', 'view', 'params', 'gesture', 'error'].includes(m.t));
};

describe('this version hosts, 0.1.3 joins', () => {
  it('a merged test goes out under its old id; a current peer gets it unchanged', async () => {
    const { lan, old, neu } = await host();
    const r = await lan.syncRun({ runId: 'r1', testId: 'uniformity-black', view: 'uniformity', params: { level: 'grey32' } });
    expect(r.peers.map((p) => p.state)).toEqual(['revealed', 'revealed', 'revealed']);
    expect(old.find((m) => m.t === 'prepare')!.run).toEqual({ runId: 'r1', testId: 'mura-burnin', params: { view: 1 } });
    expect(neu.find((m) => m.t === 'prepare')!.run).toEqual({ runId: 'r1', testId: 'uniformity-black', view: 'uniformity', params: { level: 'grey32' } });
    expect(lan.status().error).toBeNull();

    // the same old test: only what changed, in its words
    let n = old.length;
    lan.relay({ t: 'params', params: { level: 'blue64' } });
    expect(await since(old, n)).toEqual([{ t: 'params', params: { view: 9 } }]);

    // another old test: opened again under the same run id
    n = old.length;
    lan.relay({ t: 'params', params: { level: '75' } });
    const again = await since(old, n);
    expect(again.map((m) => m.t)).toEqual(['prepare', 'start']);
    expect(again[0].run).toEqual({ runId: 'r1', testId: 'uniformity', params: { level: '75', zones: false } });

    // a view switch
    n = old.length;
    const nn = neu.length;
    lan.relay({ t: 'view', view: 'near-black-white' });
    expect((await since(old, n))[0].run).toMatchObject({ testId: 'near-black-white', params: {} });
    expect(await since(neu, nn)).toEqual([{ t: 'view', view: 'near-black-white' }]);
  });

  it('no old screen: the old peer is stopped, not started, and both sides are told', async () => {
    const { lan, old, neu } = await host();
    const r = await lan.syncRun({ runId: 'r2', testId: 'colour-check', view: 'wide-colour', params: {} });
    expect(r.peers.map((p) => [p.name, p.state, p.error])).toEqual([
      ['This PC', 'revealed', undefined], ['NEW-PC', 'revealed', undefined], ['OLD-PC', 'failed', UPDATE_MESSAGE],
    ]);
    expect(await since(old, 0)).toEqual([{ t: 'stop' }, { t: 'error', code: 'update', message: UPDATE_MESSAGE }]);
    expect(neu.some((m) => m.t === 'prepare')).toBe(true);
    expect(lan.status().error).toBe(`${UPDATE_MESSAGE}: OLD-PC`);

    // back on a view it has: it joins again and the notice goes
    const n = old.length;
    lan.relay({ t: 'view', view: 'gradients' });
    expect((await since(old, n))[0]).toMatchObject({ t: 'prepare', run: { testId: 'gradients' } });
    expect(lan.status().error).toBeNull();
  });

  it('a stepping gesture that would diverge stops the old peer', async () => {
    const { lan, old, neu } = await host();
    await lan.syncRun({ runId: 'r3', testId: 'uniformity-black', view: 'uniformity', params: {} });
    let n = old.length;
    lan.relay({ t: 'gesture', gesture: 'swipe-up' });
    expect(await since(old, n)).toEqual([{ t: 'gesture', gesture: 'swipe-up' }]);
    n = old.length;
    const nn = neu.length;
    lan.relay({ t: 'gesture', gesture: 'swipe-left' });
    expect((await since(old, n)).map((m) => m.t)).toEqual(['stop', 'error']);
    expect(await since(neu, nn)).toEqual([{ t: 'gesture', gesture: 'swipe-left' }]);
    expect(lan.status().error).toContain('OLD-PC');
  });

  it('after the run is stopped nothing reopens on the old peer', async () => {
    const { lan, old } = await host();
    await lan.syncRun({ runId: 'r4', testId: 'pixels', view: 'dead-pixel-hunt', params: {} });
    lan.stopRun();
    const n = old.length;
    lan.relay({ t: 'params', params: { loupe: true } });
    expect((await since(old, n)).filter((m) => m.t === 'prepare')).toEqual([]);
  });
});

/** A host; `old` = 0.1.3: no version in welcome, frames checked with its parser. */
async function fakeHost(old: boolean): Promise<{ port: number; got: Frame[]; send(m: Frame): void }> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((res) => wss.once('listening', res));
  cleanup.push(() => new Promise((res) => { for (const c of wss.clients) c.terminate(); wss.close(res); }));
  const got: Frame[] = [];
  let sock: WebSocket | null = null;
  wss.on('connection', (ws) => {
    sock = ws;
    ws.on('message', (d) => {
      const m = (old ? parse013 : parseMessage)(d.toString()) as Frame | null;
      expect(m, `frame ${d.toString()}`).not.toBeNull();
      got.push(m!);
      if (m!.t === 'hello') ws.send(JSON.stringify({ t: 'welcome', v: 1, peerId: 'p1', hostName: 'OTHER', flavor: 'public', ...(old ? {} : appInfo()) }));
    });
  });
  return { port: (wss.address() as { port: number }).port, got, send: (m) => sock!.send(JSON.stringify(m)) };
}

describe('0.1.3 hosts, this version joins', () => {
  const sent: [string, string | undefined, Params][] = [
    ...Object.entries(OLD).filter(([, t]) => !t.views).map(([id]): [string, undefined, Params] => [id, undefined, {}]),
    ...Object.entries(OLD).flatMap(([id, t]) => (t.views ?? []).map((v): [string, string, Params] => [id, v, {}])),
  ];

  it('every id and suite view of 0.1.3 opens an entry this version has', () => {
    for (const [testId, view] of sent) {
      const run = { testId, ...(view ? { view } : {}), params: {} };
      expect(canOpen(run), `${testId} ${view ?? ''}`).toBe(true);
      const r = resolveRef(run);
      // The alias tables say where each lives now; ids in neither are unchanged.
      const id = view ?? testId;
      const want = TEST_ALIASES[id] ? [TEST_ALIASES[id].entry, TEST_ALIASES[id].view] : SUITE_ALIASES[id] ? [SUITE_ALIASES[id].entry, SUITE_ALIASES[id].view] : [id, undefined];
      expect([r.testId, r.view], `${testId} ${view ?? ''}`).toEqual(want);
    }
  });

  it('old ids reach the test window and resolve to the entry, view and params', async () => {
    const h = await fakeHost(true);
    const seen: Seen[] = [];
    const lan = controller(seen);
    expect((await lan.join(`127.0.0.1:${h.port}`, '123456', 'NEW')).ok).toBe(true);
    h.send({ t: 'prepare', run: { runId: 'a', testId: 'stray-light', params: { variant: 'black-on-white' } }, provisionalHostWallMs: Date.now() + 2000 });
    await until(() => h.got.some((m) => m.t === 'ready'));
    expect(concreteRef(seen.find((s) => s.kind === 'prepare')!.run!)).toEqual({ testId: 'geometry-reflections', view: 'reflections', params: { shape: 'stray', inverse: true } });
    expect(lan.status().joined?.error).toBeNull();
  });

  it('switching between views that now share settings reopens by the old id, keeping each one\'s settings', async () => {
    const h = await fakeHost(true);
    const seen: Seen[] = [];
    const lan = controller(seen);
    await lan.join(`127.0.0.1:${h.port}`, '123456', 'NEW');
    h.send({ t: 'prepare', run: { runId: 'b', testId: 'glare-reflections', view: 'reflections', params: { shape: 'ring' } }, provisionalHostWallMs: Date.now() + 2000 });
    h.send({ t: 'view', view: 'stray-light' });
    h.send({ t: 'view', view: 'reflections' });
    await until(() => seen.filter((s) => s.kind === 'prepare').length === 3);
    const opened = seen.filter((s) => s.kind === 'prepare').map((s) => concreteRef(s.run!).params);
    expect(opened).toEqual([{ shape: 'ring' }, { shape: 'stray', inverse: false }, { shape: 'ring' }]);
  });

  it('a newer host sending an unknown test or view gets "failed" and this side shows the message', async () => {
    const h = await fakeHost(false);
    const seen: Seen[] = [];
    const lan = controller(seen);
    await lan.join(`127.0.0.1:${h.port}`, '123456', 'NEW');
    h.send({ t: 'prepare', run: { runId: 'c', testId: 'future-test', params: {} }, provisionalHostWallMs: Date.now() + 2000 });
    await until(() => h.got.some((m) => m.t === 'failed'));
    expect(h.got.find((m) => m.t === 'failed')).toMatchObject({ runId: 'c', error: UPDATE_MESSAGE });
    expect(seen.map((s) => s.kind)).toEqual(['stop']);
    expect(lan.status().joined?.error).toBe(UPDATE_MESSAGE);

    h.send({ t: 'view', view: 'future-view' });
    await until(() => seen.length === 2);
    expect(seen[1].kind).toBe('stop');
  });
});
