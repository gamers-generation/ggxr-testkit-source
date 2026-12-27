// SPDX-License-Identifier: GPL-3.0-only
// Scorecard screen (P4): one card per device, claimed values next to measured ones, manual entries, export.
import type { DisplayDescriptor, GgxrApi } from '../../app/shared';
import type { DeviceScorecard, ScoreEntry } from '../types';
import { friendlyName } from '../../app/display-name';
import { icon } from './icons';
import { btn, checkbox, debounce, h, labelled, numInput, select, textInput } from './dom';
import { CLASS_LABEL, KIND_LABEL, addEntry, classOfEntry, classOfKind, defaultDeviceName, deleteEntry, deviceKeyOf, entrySummary, measuredOf, newEntryId, type TargetInfo } from './scorecard';
import { renderHistory, setDayTag } from './history';
import { renderCompare, subjectOf, type CompareState, type Subject } from './compare';
import { GRAPHIC_PX, compareModel, exportGraphic, singleModel, type GraphicModel, type GraphicSize } from './score-graphic';
import type { ValueClass } from '../types';
import './power.css';
import { windowsBattery } from '../power/readings';
import { powerLatest, powerReport } from '../power/data';
import { initPowerSection } from './power-ui';

export interface ScorecardDeps {
  api: GgxrApi;
  root: HTMLElement;
  displays(): DisplayDescriptor[];
  selectedDisplay(): number | null;
  /** Re-reads the connected displays. */
  refreshDisplays(): Promise<void>;
  /** Opens the FOV photo dialog (method B) for the selected display. */
  openFovDialog(): void;
}

export interface ScorecardScreen { show(): void; reload(): Promise<void>; cards(): DeviceScorecard[]; qaSelectFirst(): void;
  /** A power measurement covers the screens; the controller can only stop it. */
  powerRunning(): boolean; powerCancel(): void; powerInProgress(): boolean;
  /** Controller LB / RB: previous / next of Card, History and Compare. */
  stepView(delta: -1 | 1): void }

const targetOf = (d: DisplayDescriptor): TargetInfo => ({ label: d.label, pixels: d.pixels, ...(d.identity ? { identity: d.identity } : {}), name: friendlyName(d.label, d.identity) });

export function initScorecard(d: ScorecardDeps): ScorecardScreen {
  const { api, root } = d;
  let cards: DeviceScorecard[] = [];
  let key = '';
  let msg = '';
  let nits = { peak: undefined as number | undefined, full: undefined as number | undefined };
  let colour = { deAvg: undefined as number | undefined, deMax: undefined as number | undefined, gamut: undefined as number | undefined, space: 'sRGB' };
  let note = '';
  let view: 'card' | 'history' | 'compare' = 'card';
  let gsize: GraphicSize = 'hd';
  const cmp: CompareState = { aKey: '', aDay: '', bKey: '', bDay: '' };
  const save = debounce(() => { void api.scorecardSave(cards).catch(() => undefined); }, 400);

  // ---- estimated power (off by default) ----
  let powerOn = false;
  /** Displays seen, so a result can still be filed after the glasses were unplugged. */
  const seen = new Map<string, TargetInfo>();
  let offEvents: (() => void) | null = null;
  const papi = typeof api.power === 'object' ? api.power : undefined;
  const power = papi ? initPowerSection({
    platform: 'windows',
    pattern: 'Mid grey, full screen',
    async check() { const c = await papi.check(); return c.raw ? { reading: windowsBattery(c.raw.battery) } : { error: c.error ?? 'The battery could not be read.' }; },
    async start(_step, onSample, onStop) {
      offEvents?.();
      offEvents = papi.onEvent((e) => {
        if (e.type === 'sample') onSample({ t: e.raw.t, battery: windowsBattery(e.raw.battery), brightness: e.raw.brightness });
        else onStop(e.type === 'cancel' ? 'cancel' : 'ended');
      });
      return papi.start(true);
    },
    async stop() { offEvents?.(); offEvents = null; await papi.stop(); },
    gpu: () => papi.gpu(),
    refreshDisplays: () => d.refreshDisplays(),
    displays: () => d.displays().map((x) => {
      seen.set(String(x.id), targetOf(x));
      return { id: String(x.id), name: friendlyName(x.label, x.identity), mode: `${x.pixels.width}x${x.pixels.height}@${x.refreshRate}` };
    }),
    save(data, display) {
      const t = display ? seen.get(display.id) : undefined;
      if (!t) { addManual('power', { ...data }); return; }
      cards = addEntry(cards, t, { id: newEntryId(), at: new Date().toISOString(), kind: 'power', data: { ...data } });
      msg = `Saved to ${t.name ?? t.label}`;
      void api.scorecardSave(cards).then((c) => { cards = c; render(); }).catch(() => undefined);
      render();
    },
  }) : null;

  async function setPower(on: boolean): Promise<void> {
    if (!papi || !power) return;
    if (!on) power.reset();
    try {
      await api.scorecardSave(cards); // nothing typed just before the switch gets lost
      powerOn = await papi.setEnabled(on);
    } catch { /* keeps the old state */ }
    await reload();
  }

  /** Devices to pick from: saved cards plus the attached displays that have none yet. */
  function options(): { key: string; name: string; target?: TargetInfo }[] {
    const out: { key: string; name: string; target?: TargetInfo }[] = cards.map((c) => ({ key: c.deviceKey, name: c.deviceName }));
    for (const disp of d.displays()) {
      const t = targetOf(disp);
      const k = deviceKeyOf(t);
      if (!out.some((o) => o.key === k)) out.push({ key: k, name: `${defaultDeviceName(t)} (no results yet)`, target: t });
    }
    return out;
  }

  function ensureSelection(): void {
    const opts = options();
    if (opts.some((o) => o.key === key)) return;
    const disp = d.displays().find((x) => x.id === d.selectedDisplay());
    const wanted = disp ? deviceKeyOf(targetOf(disp)) : '';
    key = opts.some((o) => o.key === wanted) ? wanted : opts[0]?.key ?? '';
  }

  /** The card for `key`, created from the attached display when it has no results yet. */
  function ensureCard(): DeviceScorecard | null {
    const have = cards.find((c) => c.deviceKey === key);
    if (have) return have;
    const o = options().find((x) => x.key === key);
    if (!o?.target) return null;
    const card: DeviceScorecard = { deviceKey: key, deviceName: defaultDeviceName(o.target), ...(o.target.identity ? { identity: o.target.identity } : {}), entries: [] };
    cards = [...cards, card];
    return card;
  }

  function addManual(kind: ScoreEntry['kind'], data: Record<string, unknown>): void {
    const card = ensureCard();
    if (!card) return;
    const entry: ScoreEntry = { id: newEntryId(), at: new Date().toISOString(), kind, data };
    cards = cards.map((c) => (c.deviceKey === key ? { ...c, entries: [...c.entries, entry] } : c));
    void api.scorecardSave(cards).then((c) => { cards = c; render(); }).catch(() => undefined);
    render();
  }

  /** One table row: the label, the claimed value (muted), and the measured value (mono, stale dot while it is a saved result). */
  function claimedRow(label: string, claimed: HTMLElement, measured: string | null, cls?: ValueClass): HTMLElement {
    const r = h('div', 'sc-row');
    const m = h('span', measured === null ? 'sc-m none' : 'sc-m');
    if (measured !== null) { m.append(h('span', 'live-dot stale'), measured); if (cls) m.append(h('span', `val-class ${cls}`, CLASS_LABEL[cls])); }
    else m.textContent = '-';
    r.append(h('span', 'sc-l', label), claimed, m);
    return r;
  }
  const claimedNone = (text: string): HTMLElement => h('span', 'sc-c', text);

  /** Export a graphic through the save dialog; the result (or the failure) shows in the message line. */
  function doExport(model: GraphicModel): void {
    void exportGraphic(api, model, gsize)
      .then((p) => { msg = p ? `Saved ${p}` : ''; render(); })
      .catch((e: unknown) => { msg = `Export failed: ${e instanceof Error ? e.message : 'unknown error'}`; render(); });
  }
  const exportSubject = (sub: Subject): void => doExport(singleModel(sub));

  function render(): void {
    if (root.hidden) return;
    const focusId = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement.id : '';
    draw();
    if (focusId) (document.getElementById(focusId) as HTMLElement | null)?.focus();
  }

  function draw(): void {
    ensureSelection();
    root.replaceChildren();
    const head = h('div', 'so-head');
    head.append(h('h2', 'screen-title', 'Scorecard'));
    const opts = options();
    const sel = select(opts.map((o) => ({ value: o.key, label: o.name })), key, (v) => { key = v; render(); });
    sel.className = 'pl-select';
    sel.id = 'sc-device';
    head.append(sel);
    const exp = select([{ value: '', label: 'Export' }, { value: 'devices-csv', label: 'CSV, one row per device' }, { value: 'entries-csv', label: 'CSV, every entry' }, { value: 'json', label: 'JSON, all devices' }], '', (v) => {
      if (!v) return;
      void api.scorecardExport(v as 'devices-csv').then((r) => { msg = r.ok ? `Saved ${r.path}` : r.cancelled ? '' : `Export failed: ${r.error ?? 'unknown error'}`; render(); });
    });
    exp.className = 'sc-export';
    head.append(exp, btn('Import JSON', () => {
      void api.scorecardImport().then((r) => { if (r.ok) { cards = r.cards; msg = `Imported ${r.added ?? 0} new entr${r.added === 1 ? 'y' : 'ies'}`; } else if (!r.cancelled) msg = r.error ?? 'Import failed'; render(); });
    }), btn('FOV from photo', () => d.openFovDialog(), '', 'FOV method B: measure the field of view from a photo taken through the lens'));
    root.append(head);
    const tabs = h('div', 'sc-views');
    for (const [v, label] of [['card', 'Card'], ['history', 'History'], ['compare', 'Compare']] as const) {
      const b = btn(label, () => { view = v; render(); }, view === v ? 'sc-tab on' : 'sc-tab');
      b.id = `sc-tab-${v}`;
      b.setAttribute('aria-pressed', String(view === v));
      tabs.append(b);
    }
    const gs = select((Object.keys(GRAPHIC_PX) as GraphicSize[]).map((k) => ({ value: k, label: `${GRAPHIC_PX[k].w}×${GRAPHIC_PX[k].h}` })), gsize, (v) => { gsize = v as GraphicSize; });
    gs.className = 'sc-export';
    gs.setAttribute('aria-label', 'Graphic size');
    if (power) {
      const on = checkbox(powerOn, (v) => { void setPower(v); });
      on.id = 'pw-on';
      const l = h('label', 'pw-toggle');
      l.append(on, h('span', '', 'Estimated power'));
      tabs.append(l); // next to the tabs, so the D-pad reaches it from them
    }
    tabs.append(h('span', 'sc-spacer'), gs);
    root.append(tabs);
    if (msg) root.append(h('div', 'muted small', msg));

    if (view === 'compare') {
      root.append(renderCompare({ cards: () => cards, exportGraphic: (a, b) => doExport(compareModel(a, b)) }, cmp, render));
      return;
    }
    const card = cards.find((c) => c.deviceKey === key);
    const virtual = !card;
    const opt = opts.find((o) => o.key === key);
    if (!opt) { root.append(h('div', 'muted', 'No devices yet. Connect the glasses and run a test, or open a Quick check')); return; }
    const m = card ? measuredOf(card) : measuredOf({ deviceKey: key, deviceName: '', entries: [] });
    const claimed = card?.claimed ?? {};
    const setClaimed = (patch: Partial<NonNullable<DeviceScorecard['claimed']>>): void => {
      const c = ensureCard();
      if (!c) return;
      cards = cards.map((x) => (x.deviceKey === key ? { ...x, claimed: { ...(x.claimed ?? {}), ...patch } } : x));
      save();
    };

    const who = h('div', 'sec');
    const name = textInput(card?.deviceName ?? (opt.target ? defaultDeviceName(opt.target) : ''), (v) => {
      const c = ensureCard();
      if (!c) return;
      cards = cards.map((x) => (x.deviceKey === key ? { ...x, deviceName: v || x.deviceKey } : x));
      save();
    }, { size: 30, maxLength: 120 });
    name.id = 'sc-name';
    who.append(labelled('Device name', name));
    const id = card?.identity ?? opt.target?.identity;
    if (id) who.append(h('div', 'sc-who', [id.makerName ?? id.makerCode, id.model, id.productCode, id.serialMasked ? `serial ${id.serialMasked}` : '', id.nativeMode ? `native ${id.nativeMode.width}×${id.nativeMode.height} @ ${id.nativeMode.hz} Hz` : ''].filter(Boolean).join(' · ')));
    else who.append(h('div', 'sc-who', `Key: ${key}`));
    root.append(who);

    // claimed and measured
    const grid = h('div', 'sc-grid');
    const hd = h('div', 'sc-row sc-hd');
    hd.append(h('span', 'sc-l', ''), h('span', '', 'Claimed'), h('span', 'sc-m', 'Measured'));
    grid.append(hd);
    const fov = m.fov;
    const fx = (n: number | undefined, dig = 1): string => (n === undefined ? '-' : n.toFixed(dig));
    grid.append(
      claimedRow('FOV (°, diagonal or as listed)', numInput(claimed.fovDeg, (v) => setClaimed({ fovDeg: v }), { min: 0, max: 200, step: 0.5, width: 120 }),
        fov ? `H ${fx(fov.hDeg)}° · V ${fx(fov.vDeg)}° · D ${fx(fov.dDeg)}° (method ${fov.method}${fov.residualDeg !== undefined ? `, residual ${fx(fov.residualDeg)}°` : ''})` : null, classOfKind('fov', { method: fov?.method })),
      claimedRow('PPD (pixels per degree)', numInput(claimed.ppd, (v) => setClaimed({ ppd: v }), { min: 0, max: 200, step: 0.5, width: 120 }), fov ? `${fx(fov.ppd)} PPD` : null, classOfKind('fov', { method: fov?.method })),
      claimedRow('Brightness (nits)', numInput(claimed.nits, (v) => setClaimed({ nits: v }), { min: 0, max: 100000, step: 10, width: 120 }),
        m.nitsPeak !== undefined || m.nitsFull !== undefined ? `peak ${fx(m.nitsPeak, 0)} · full-field ${fx(m.nitsFull, 0)} nits` : null, 'measured'),
      claimedRow('Refresh (Hz)', numInput(claimed.hz, (v) => setClaimed({ hz: v }), { min: 0, max: 1000, step: 1, width: 120 }), m.hz !== undefined ? `${fx(m.hz)} Hz${m.missed !== undefined ? `, ${m.missed} skipped` : ''}` : null, 'measured'),
      claimedRow('Sound level', claimedNone('not claimed'), m.splReadings.length ? m.splReadings.map((s) => `${fx(s.db)} dB${s.weighting}${s.signal ? ` (${s.signal})` : ''}`).join(', ') : null, 'measured'),
      claimedRow('Quick check', claimedNone(''), m.quickIssues !== undefined ? `${m.quickIssues} issue${m.quickIssues === 1 ? '' : 's'} (${m.quickAt?.slice(0, 10)})` : null, 'observed'),
      claimedRow('Colour', claimedNone(''), m.deAvg !== undefined || m.gamutPct !== undefined ? `ΔE avg ${fx(m.deAvg)} / max ${fx(m.deMax)}, gamut ${fx(m.gamutPct)}% ${m.gamutSpace ?? ''}`.trim() : null, 'measured'),
    );
    if (m.link) grid.append(claimedRow('Video link', claimedNone(''), `${m.link.output} ${m.link.width}×${m.link.height} @ ${fx(m.link.hz)} Hz, ${m.link.bitsPerColor} bit, ${m.link.hdr ? 'HDR' : 'SDR'}${m.link.sdrWhiteNits !== undefined ? `, SDR white ${fx(m.link.sdrWhiteNits, 0)} nits` : ''}`, 'measured'));
    if (m.mode) grid.append(claimedRow('Last mode change', claimedNone(''), `${m.mode.from.w}×${m.mode.from.h} @ ${fx(m.mode.from.hz)} to ${m.mode.to.w}×${m.mode.to.h} @ ${fx(m.mode.to.hz)}, ${m.mode.kept ? 'kept' : 'reverted'}`, classOfKind('mode', { ...(m.mode.measuredHz !== undefined ? { measuredHz: m.mode.measuredHz } : {}) })));
    if (m.retention) grid.append(claimedRow('Image retention', claimedNone(''), `burn ${m.retention.burnSec} s, ${m.retention.matches.length} match${m.retention.matches.length === 1 ? '' : 'es'}, ${m.retention.ghostGoneSec === null ? 'not gone' : `gone after ${fx(m.retention.ghostGoneSec, 0)} s`}`, 'observed'));
    if (m.touch) grid.append(claimedRow('Touchscreen', claimedNone(''), [m.touch.coveragePct !== undefined ? `${m.touch.coveragePct}% of the screen reached` : '', m.touch.maxTouches !== undefined ? `most touches at once ${m.touch.maxTouches}` : ''].filter(Boolean).join(', '), 'observed'));
    const gridSec = h('div', 'sec');
    gridSec.append(grid);
    const notes = h('textarea', 'sc-notes');
    notes.rows = 2;
    notes.placeholder = 'Notes: spec sheet source, what you saw';
    notes.value = claimed.notes ?? '';
    notes.addEventListener('input', () => setClaimed({ notes: notes.value }));
    gridSec.append(notes);
    root.append(gridSec);
    if (power && powerOn && view === 'card') {
      const p = powerLatest(card ?? { entries: [] });
      if (p) {
        const rep = powerReport(p);
        const box = h('div', 'sec');
        box.append(h('h2', 'sub-h', 'Power results on this card'));
        for (const x of rep.rows) {
          const r = h('div', 'pw-saved');
          const l = h('div', 'sc-l', x.label);
          if (x.detail) l.append(h('div', 'muted small', x.detail));
          r.append(l, h('span', 'sc-m', x.value), h('span', `val-class ${x.cls}`, CLASS_LABEL[x.cls]), h('span', 'muted small', x.at.slice(0, 10)));
          box.append(r);
        }
        for (const n of rep.notes) box.append(h('div', 'muted small', n));
        root.append(box);
      }
      root.append(power.el);
    }

    // manual entries
    const add = h('div', 'sec');
    add.append(h('h2', 'sub-h', 'Add a reading by hand'));
    const mrow = (title: string, ...kids: HTMLElement[]): HTMLElement => { const r = h('div', 'sc-add'); r.append(h('span', 'sc-l', title), ...kids); return r; };
    add.append(
      mrow('Brightness', labelled('Peak (nits)', numInput(nits.peak, (v) => { nits.peak = v; }, { min: 0, step: 10, width: 96 })), labelled('Full-field (nits)', numInput(nits.full, (v) => { nits.full = v; }, { min: 0, step: 10, width: 96 })),
        btn('Add', () => {
          if (nits.peak === undefined && nits.full === undefined) { msg = 'Enter at least one brightness value'; render(); return; }
          addManual('nits', { ...(nits.peak !== undefined ? { peak: nits.peak } : {}), ...(nits.full !== undefined ? { fullField: nits.full } : {}) });
          nits = { peak: undefined, full: undefined };
        })),
      mrow('Colour', labelled('ΔE avg', numInput(colour.deAvg, (v) => { colour.deAvg = v; }, { min: 0, step: 0.1, width: 80 })), labelled('ΔE max', numInput(colour.deMax, (v) => { colour.deMax = v; }, { min: 0, step: 0.1, width: 80 })),
        labelled('Gamut %', numInput(colour.gamut, (v) => { colour.gamut = v; }, { min: 0, max: 300, step: 1, width: 80 })),
        labelled('of', select(['sRGB', 'DCI-P3', 'Rec.2020', 'Adobe RGB'].map((x) => ({ value: x, label: x })), colour.space, (v) => { colour.space = v; })),
        btn('Add', () => {
          if (colour.deAvg === undefined && colour.deMax === undefined && colour.gamut === undefined) { msg = 'Enter at least one colour value'; render(); return; }
          addManual('colour', { ...(colour.deAvg !== undefined ? { deAvg: colour.deAvg } : {}), ...(colour.deMax !== undefined ? { deMax: colour.deMax } : {}), ...(colour.gamut !== undefined ? { gamutPct: colour.gamut } : {}), gamutSpace: colour.space });
          colour = { deAvg: undefined, deMax: undefined, gamut: undefined, space: colour.space };
        })),
      mrow('Note', (() => { const t = textInput(note, (v) => { note = v; }, { size: 44, maxLength: 500, placeholder: 'Note' }); t.id = 'sc-note'; return t; })(),
        btn('Add', () => { if (!note.trim()) return; addManual('note', { text: note.trim() }); note = ''; })),
    );
    root.append(add);

    if (view === 'history') {
      if (card) {
        root.append(renderHistory({
          card,
          onTag: (day, tag) => { cards = setDayTag(cards, key, day, tag); save(); },
          onDelete: (id) => { cards = deleteEntry(cards, key, id); void api.scorecardSave(cards).then((c) => { cards = c; render(); }); render(); },
          onExportDay: (day) => exportSubject(subjectOf(card, day)),
        }));
      } else root.append(h('div', 'muted small', 'Nothing recorded for this device yet'));
      return;
    }
    root.append(btn('Export graphic', () => { if (card) exportSubject(subjectOf(card)); }, '', 'Save this device summary as a transparent PNG for the video editor'));

    // entries
    const list = card?.entries ?? [];
    const ent = h('div', 'sec');
    ent.append(h('h2', 'sub-h', `Entries ${list.length}`));
    if (virtual || list.length === 0) ent.append(h('div', 'muted small', 'Nothing recorded for this device yet. Results from tests (FOV, SPL, Quick check) land here'));
    const box = h('div', 'sc-entries');
    for (const e of [...list].sort((a, b) => b.at.localeCompare(a.at))) {
      const row = h('div', 'sc-entry');
      const del = btn('', () => { cards = deleteEntry(cards, key, e.id); void api.scorecardSave(cards).then((c) => { cards = c; render(); }); render(); }, 'mini', 'Delete this entry');
      del.setAttribute('aria-label', 'Delete this entry');
      del.append(icon('x'));
      row.append(h('span', 'sc-when mono', e.at.slice(0, 16).replace('T', ' ')), h('span', `sc-kind k-${e.kind}`, KIND_LABEL[e.kind] ?? e.kind), h('span', 'sc-sum', entrySummary(e)), h('span', `val-class ${classOfEntry(e)}`, CLASS_LABEL[classOfEntry(e)]), del);
      box.append(row);
    }
    ent.append(box);
    root.append(ent);
  }

  api.onScorecardChanged((c) => { cards = c; render(); });
  async function reload(): Promise<void> {
    try { powerOn = papi ? await papi.enabled() : false; } catch { powerOn = false; }
    try { cards = await api.scorecardLoad(); } catch { cards = []; }
    render();
  }
  void reload();
  return { show() { void reload(); }, reload, cards: () => cards, qaSelectFirst() { if (cards[0]) { key = cards[0].deviceKey; render(); } },
    powerRunning: () => !!power?.running(), powerCancel: () => power?.cancel(), powerInProgress: () => !!power?.inProgress(),
    stepView(delta) { const v = ['card', 'history', 'compare'] as const; view = v[(v.indexOf(view) + delta + v.length) % v.length]; render(); } };
}

