// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { FULL, h, MONO } from '../../media/_shared/dom';
import {
  addReading, allReadings, parseStore, prefillDevice, readingsToCsv, removeReading, scorePayload, SIGNAL_CHOICES, STORAGE_KEY,
  validate, WEIGHTINGS, type SplForm, type Store,
} from './spl';

let ctx: TestContext | null = null;
let root: HTMLElement | null = null;
let store: Store = {};
let f: {
  device: HTMLInputElement; signal: HTMLSelectElement; custom: HTMLInputElement; weighting: HTMLSelectElement;
  distance: HTMLInputElement; db: HTMLInputElement; notes: HTMLInputElement;
  msg: HTMLElement; tbody: HTMLElement;
} | null = null;

function load(): void {
  try { store = parseStore(localStorage.getItem(STORAGE_KEY)); } catch { store = {}; }
}
function persist(): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(store)); } catch { /* storage unavailable */ }
}

function formValues(): SplForm {
  return {
    device: f!.device.value, signal: f!.signal.value, customSignal: f!.custom.value, weighting: f!.weighting.value,
    distanceCm: f!.distance.value, db: f!.db.value, notes: f!.notes.value,
  };
}

function renderTable(): void {
  if (!f) return;
  const rows = allReadings(store).map((r) => {
    const tr = h('tr');
    const cells = [r.ts.replace('T', ' ').slice(0, 19), r.device, r.signal, r.weighting, String(r.distanceCm), String(r.db), r.notes];
    for (const c of cells) tr.appendChild(h('td', 'padding:4px 10px;border-bottom:1px solid #333', c));
    const del = h('button', 'background:#422;color:#fcc;border:1px solid #633;cursor:pointer', 'x');
    del.title = 'Delete this reading';
    del.addEventListener('click', () => { store = removeReading(store, r.id); persist(); renderTable(); });
    const td = h('td', 'padding:4px 10px;border-bottom:1px solid #333');
    td.appendChild(del);
    tr.appendChild(td);
    return tr;
  });
  f.tbody.replaceChildren(...rows);
  ctx?.hud(`SPL log: ${rows.length} reading${rows.length === 1 ? '' : 's'}`);
}

function save(): boolean {
  if (!f) return false;
  const v = validate(formValues());
  if (!v.ok) { f.msg.textContent = v.errors.join('. '); f.msg.style.color = '#f88'; return true; }
  store = addReading(store, v.reading);
  persist();
  f.msg.textContent = `Saved ${v.reading.db} dB${v.reading.weighting} for ${v.reading.device}`;
  f.msg.style.color = '#8f8';
  f.db.value = ''; f.notes.value = '';
  f.db.focus();
  renderTable();
  ctx?.log('spl', { device: v.reading.device, signal: v.reading.signal, db: v.reading.db, weighting: v.reading.weighting });
  ctx?.log('score:spl', scorePayload(v.reading));
  return true;
}

function exportCsv(): void {
  const csv = readingsToCsv(allReadings(store));
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = h('a');
  a.href = url; a.download = 'ggxr-spl-log.csv';
  root?.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  if (f) { f.msg.textContent = `Exported ${allReadings(store).length} readings to ggxr-spl-log.csv`; f.msg.style.color = '#8f8'; }
}

const INPUT = 'background:#181818;color:#eee;border:1px solid #555;padding:8px;font-size:18px;border-radius:4px;width:100%;box-sizing:border-box';

function field(label: string, control: HTMLElement, id: string): HTMLElement {
  const wrap = h('div', 'display:flex;flex-direction:column;gap:4px;min-width:150px;flex:1');
  const l = h('label', 'font-size:14px;color:#aaa', label);
  l.htmlFor = id; control.id = id;
  wrap.append(l, control);
  return wrap;
}

const mod: TestModule = {
  mount(el, context) {
    ctx = context;
    load();
    root = h('div', `${FULL}overflow:auto;background:#0b0b0b;color:#eee;font-family:system-ui,sans-serif;padding:24px`);
    const title = h('div', 'font-size:28px;font-weight:700;margin-bottom:6px', 'SPL log');
    const hint = h('div', 'font-size:15px;color:#aaa;margin-bottom:14px',
      'Play a signal in Audio signals, read the SPL meter, and record it here. Tab between fields, Enter saves.');
    const device = h('input', INPUT); device.type = 'text';
    device.value = prefillDevice(context.display.identity);
    device.placeholder = 'e.g. VITURE Luma Ultra';
    const signal = h('select', INPUT);
    for (const s of SIGNAL_CHOICES) { const o = h('option'); o.value = s.value; o.textContent = s.label; signal.appendChild(o); }
    signal.value = SIGNAL_CHOICES[0].value;
    const custom = h('input', INPUT); custom.type = 'text'; custom.placeholder = 'only for Custom';
    const weighting = h('select', INPUT);
    for (const w of WEIGHTINGS) { const o = h('option'); o.value = w; o.textContent = `${w}-weighted`; weighting.appendChild(o); }
    weighting.value = WEIGHTINGS[0];
    const distance = h('input', INPUT); distance.type = 'text'; distance.value = '10';
    const db = h('input', INPUT); db.type = 'text'; db.placeholder = 'dB';
    const notes = h('input', INPUT); notes.type = 'text';
    const row = h('div', 'display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end');
    row.append(
      field('Device', device, 'spl-device'), field('Signal', signal, 'spl-signal'), field('Custom signal', custom, 'spl-custom'),
      field('Weighting', weighting, 'spl-weighting'), field('Distance (cm)', distance, 'spl-distance'),
      field('Reading (dB)', db, 'spl-db'), field('Notes', notes, 'spl-notes'),
    );
    const btns = h('div', 'display:flex;gap:12px;margin:14px 0');
    const saveBtn = h('button', 'font-size:18px;padding:10px 20px;background:#2a6;color:#fff;border:0;border-radius:4px;cursor:pointer', 'Save reading');
    const csvBtn = h('button', 'font-size:18px;padding:10px 20px;background:#335;color:#fff;border:0;border-radius:4px;cursor:pointer', 'Export CSV');
    saveBtn.addEventListener('click', () => { save(); });
    csvBtn.addEventListener('click', exportCsv);
    btns.append(saveBtn, csvBtn);
    const msg = h('div', `min-height:24px;font-size:16px;${MONO}`);
    const table = h('table', 'border-collapse:collapse;font-size:15px;margin-top:10px');
    const head = h('tr');
    for (const c of ['Time', 'Device', 'Signal', 'Wt', 'cm', 'dB', 'Notes', '']) head.appendChild(h('th', 'text-align:left;padding:4px 10px;border-bottom:2px solid #555;color:#9fd', c));
    const thead = h('thead'); thead.appendChild(head);
    const tbody = h('tbody');
    table.append(thead, tbody);
    root.append(title, hint, row, btns, msg, table);
    // Enter in any text field saves (select and buttons keep their native Enter behaviour).
    root.addEventListener('keydown', (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement | null;
      if (e.key === 'Enter' && tgt && tgt.tagName === 'INPUT') { e.preventDefault(); save(); }
    });
    el.appendChild(root);
    f = { device, signal, custom, weighting, distance, db, notes, msg, tbody };
    renderTable();
    (device.value ? db : device).focus();
  },

  // The form owns the keyboard: let Tab/Enter/typing reach the inputs.
  key() { return false; },

  unmount() {
    root?.remove();
    root = null; f = null; ctx = null; store = {};
  },
};

export default mod;
