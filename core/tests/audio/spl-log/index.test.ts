// SPDX-License-Identifier: GPL-3.0-only
import { describe, it, expect } from 'vitest';
import mod from './index';
import manifest from './manifest.json';
import { installFakeMediaDom, type FakeEl } from '../../media/_shared/fakedom';
import { STORAGE_KEY } from './spl';

const byId = (root: FakeEl, id: string) => root.find((e) => e.id === id)[0];
const btn = (root: FakeEl, text: string) => root.find((e) => e.tag === 'button' && e.textContent === text)[0];

describe('spl-log form', () => {
  it('manifest: audio category, no needs (it plays nothing)', () => {
    expect(manifest.category).toBe('audio');
    expect(manifest).not.toHaveProperty('needs');
  });

  it('prefills the device, saves with Enter, persists, lists and exports CSV', () => {
    const env = installFakeMediaDom([], {}, { identity: { model: 'Luma Ultra', productCode: 'VIT0120' } });
    try {
      mod.mount(env.el as any, env.ctx);
      const device = byId(env.el, 'spl-device');
      expect(device.value).toBe('Luma Ultra');
      expect(mod.key!({ key: 'Tab' } as KeyboardEvent)).toBe(false); // form keeps the keyboard
      // Tab order = DOM order
      const order = env.el.find((e) => ['input', 'select', 'button'].includes(e.tag)).filter((e) => e.id || e.tag === 'button').map((e) => e.id || e.textContent);
      expect(order.slice(0, 9)).toEqual(['spl-device', 'spl-signal', 'spl-custom', 'spl-weighting', 'spl-distance', 'spl-db', 'spl-notes', 'Save reading', 'Export CSV']);

      // invalid first: no reading, error shown
      env.el.children[0].fire('keydown', { key: 'Enter', target: device });
      expect(env.el.text).toContain('Reading must be a number');
      expect(env.store.has(STORAGE_KEY)).toBe(false);

      byId(env.el, 'spl-db').value = '71.5';
      byId(env.el, 'spl-weighting').value = 'C';
      byId(env.el, 'spl-notes').value = '=bad';
      env.el.children[0].fire('keydown', { key: 'Enter', target: byId(env.el, 'spl-db') });
      const saved = JSON.parse(env.store.get(STORAGE_KEY)!);
      expect(Object.keys(saved)).toEqual(['luma ultra']);
      expect(saved['luma ultra'][0]).toMatchObject({ device: 'Luma Ultra', db: 71.5, weighting: 'C', signal: 'Pink noise -20 dBFS', distanceCm: 10 });
      expect(env.el.text).toContain('Saved 71.5 dBC for Luma Ultra');
      expect(byId(env.el, 'spl-db').value).toBe('');
      expect(env.el.find((e) => e.tag === 'tr').length).toBe(2); // header + 1 row
      expect(env.huds.at(-1)).toBe('SPL log: 1 reading');

      // button save works too
      byId(env.el, 'spl-db').value = '68';
      btn(env.el, 'Save reading').click();
      expect(env.el.find((e) => e.tag === 'tr').length).toBe(3);

      // export
      btn(env.el, 'Export CSV').click();
      expect(env.blobs).toHaveLength(1);
      const csv = (env.blobs[0] as any).parts[0] as string;
      expect(csv.split('\n')[0]).toBe('timestamp,device,signal,weighting,distance_cm,reading_db,notes');
      expect(csv).toContain("'=bad");
      expect(csv.trim().split('\n')).toHaveLength(3);
      const a = env.created.find((e) => e.tag === 'a')!;
      expect(a.download).toBe('ggxr-spl-log.csv');
      expect(a.clicked).toBe(1);
      mod.unmount();
      expect(env.el.children.length).toBe(0);
    } finally { env.restore(); }
  });

  it('loads earlier readings and deletes one', () => {
    const env = installFakeMediaDom([], {});
    try {
      env.store.set(STORAGE_KEY, JSON.stringify({ x: [{ id: 'a', ts: '2026-01-01T00:00:00.000Z', device: 'X', signal: 'Music', weighting: 'A', distanceCm: 50, db: 80, notes: '' }] }));
      mod.mount(env.el as any, env.ctx);
      expect(byId(env.el, 'spl-device').value).toBe('');
      expect(env.el.text).toContain('2026-01-01 00:00:00');
      const del = env.el.find((e) => e.tag === 'button' && e.textContent === 'x')[0];
      del.click();
      expect(env.el.find((e) => e.tag === 'tr').length).toBe(1);
      expect(JSON.parse(env.store.get(STORAGE_KEY)!)).toEqual({});
      mod.unmount();
    } finally { env.restore(); }
  });
});
