// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest';
import { encodeMsg, endsRun, parseFromOutput, parseToOutput, stepView, type FromOutput } from './output-protocol';

describe('phone -> output messages', () => {
  it('round-trips every message type', () => {
    const msgs = [
      { t: 'run', testId: 'solid-color', params: { color: '#ff0000' }, view: 'v1', display: { label: 'VITURE', width: 1920, height: 1080, hz: 60 } },
      { t: 'stop' }, { t: 'params', params: { a: 1 } }, { t: 'view', view: 'gamma-check' }, { t: 'gesture', gesture: 'swipe-left' }, { t: 'gate', ok: true },
      { t: 'hud' }, { t: 'key', key: 't', code: 'KeyT' }, { t: 'pad', lx: 0.5, ly: 0, rx: -1, ry: 0.25, dtSec: 0.033 },
    ] as const;
    for (const m of msgs) expect(parseToOutput(encodeMsg(m))).toEqual(m);
  });
  it('rejects bad input', () => {
    for (const raw of ['', 'x', '[]', '{"t":"run"}', '{"t":"run","testId":"a b","params":{}}', '{"t":"run","testId":"a","params":{},"display":{"label":"x","width":-1,"height":1,"hz":60}}',
      '{"t":"gesture","gesture":"two-finger-hold"}', '{"t":"gate","ok":"yes"}', '{"t":"pad","lx":2,"ly":0,"rx":0,"ry":0,"dtSec":0.1}', '{"t":"pad","lx":0,"ly":0,"rx":0,"ry":0}', '{"t":"key","key":"","code":"x"}', '{"t":"key","key":"t"}', '{"t":"nope"}', 42, null]) {
      expect(parseToOutput(raw)).toBeNull();
    }
    expect(parseToOutput('x'.repeat(70_000))).toBeNull();
  });
});

describe('output -> phone messages', () => {
  it('round-trips', () => {
    const msgs = [
      { t: 'ready', w: 1920, h: 1080, dpr: 1 }, { t: 'state', running: true, testId: 'refresh-meter' }, { t: 'state', running: false, testId: null },
      { t: 'log', event: 'score:fov', data: { hDeg: 40 }, testId: 'fov-camera' }, { t: 'hz', hz: 59.9 }, { t: 'gate', shown: true }, { t: 'view', suite: 's', view: 'v' },
      { t: 'param', key: 'level', value: 0.5 }, { t: 'param', key: 'mode', value: 'grid' }, { t: 'param', key: 'on', value: true },
    ] as const;
    for (const m of msgs) expect(parseFromOutput(encodeMsg(m))).toEqual(m);
  });
  it('rejects bad input', () => {
    for (const raw of ['{"t":"ready","w":0,"h":1,"dpr":1}', '{"t":"hz","hz":5000}', '{"t":"log","event":"","data":1,"testId":null}', '{"t":"state","running":1,"testId":null}',
      '{"t":"param","key":"a b","value":1}', '{"t":"param","key":"k","value":{}}', '{"t":"param","key":"k"}']) {
      expect(parseFromOutput(raw)).toBeNull();
    }
  });
});

describe('stepView', () => {
  it('wraps both ways', () => {
    expect(stepView(['a', 'b', 'c'], 'a', 1)).toBe('b');
    expect(stepView(['a', 'b', 'c'], 'a', -1)).toBe('c');
    expect(stepView(['a', 'b', 'c'], 'c', 1)).toBe('a');
    expect(stepView(['a', 'b', 'c'], undefined, 1)).toBe('b');
    expect(stepView(['a', 'b', 'c'], 'zz', 1)).toBe('a');
    expect(stepView(['a'], 'a', 1)).toBeNull();
  });
});

describe('the end of a run', () => {
  it('a state sent before the new test arrived does not end it', () => {
    const st = (o: object) => parseFromOutput(JSON.stringify({ t: 'state', running: false, testId: null, ...o })) as Extract<FromOutput, { t: 'state' }>;
    expect(endsRun(st({}), 1)).toBe(false);        // the output page has not run anything yet
    expect(endsRun(st({ run: 1 }), 2)).toBe(false); // the previous test's end, late
    expect(endsRun(st({ run: 2 }), 2)).toBe(true);
    expect(endsRun(st({ run: 2, running: true, testId: 'pixels' }), 2)).toBe(false);
    expect(parseToOutput(JSON.stringify({ t: 'run', testId: 'pixels', params: {}, run: 7 }))).toMatchObject({ run: 7 });
  });
});
