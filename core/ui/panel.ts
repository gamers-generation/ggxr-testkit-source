// SPDX-License-Identifier: GPL-3.0-only
import './panel.css';
import './scorecard.css';
import './viewmode.css';
import { applyView, firstView, isAdvancedTest, pageHidden, readView, saveView, shows, stepOrder, visibleGroups, type ViewMode } from './viewmode';
import { initMyMedia } from './mymedia';
import type { CreditRow, DisplayDescriptor, MediaInfo, MeasuredHz, RemoteCommand, RemoteState } from '../../app/shared';
import type { Gesture } from '../types';
import { pacingMessage } from '../../app/pacing';
import { formatReportedSize, pickerName } from '../../app/display-name';
import { GestureRecognizer } from '../runner/gestures';
import { panelEffects, stepRepeat, type PadAction, type PanelEffect, type RepeatState } from '../runner/gamepad';
import { bindingName, type HintFocus } from '../runner/padconfig';
import { sharedPad } from '../runner/padinput';
import { PadNav, PAGE_LAYER, isValueControl, type Layer } from './padfocus';
import { panelPage } from './paddefault';
import { backStep } from './padback';
import { initLayoutQuestion } from './padlayout';
import './padmode.css';
import { PadHints } from './padhints';
import { initPadSettings } from './padsettings';
import { wrapIndex } from '../runner/padadjust';
import { discoverTests, isSuite, type RegistryEntry } from '../runner/loader';
import { defaultParams } from '../runner/params';
import { renderParams } from './params';
import { entryIdOf, migrateIds, resolveRef } from '../tests/aliases';
import { QUICK_CHECK, buildGroups, groupOfId, mapToListed, navOrder, parseIdList, pushRecent, searchResults, splitDescription, toggleFavourite } from './order';
import { displayAt, showTouchpad } from './touchpad';
import type { TouchEnv } from '../tests/touch';
import { colourReadout } from './colour-readout';
import { btn } from './dom';
import { hydrateIcons, icon } from './icons';
import { initLan } from './lanpanel';
import { initPacks } from './packs';
import { initUpdates } from './updates';
import { runPacksQa } from './qa-packs';
import { initMediaPrompt } from './media-prompt';
import { initShootout } from './shootout';
import { initScorecard } from './scorecard-ui';
import { initFovDialog } from './fovdialog';
import { initQuickCheck } from './quickcheck-ui';
import { initModes } from './modes';
import { BLOCKS, type SwapBlock } from '../../app/swap-logic';
import { SWAP_SHORTCUT } from '../../app/shared';
import type { QuickInput } from './quickcheck';

const api = window.ggxr;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const flavor = __GGXR_FLAVOR__;
const flavorLabel = flavor === 'local' ? 'local-media' : flavor; // shown in the UI
document.title = `HPDL, ${flavorLabel} build`;
hydrateIcons();
const flavorEl = $('flavor');
flavorEl.textContent = `${flavorLabel} build`;
flavorEl.classList.add(flavor);

const entries: RegistryEntry[] = discoverTests();
const byId = new Map(entries.map((t) => [t.manifest.id, t]));
const listed = entries.filter((t) => !t.hidden);
const urlParams = new URLSearchParams(location.search);

let displays: DisplayDescriptor[] = [];
let selectedDisplay: number | null = null;
let selectedTest: RegistryEntry | null = null;
let activeView: string | null = null;
const viewValues = new Map<string, Record<string, unknown>>();
const lastView = new Map<string, string>();
/** Views whose "More options" row is open (closed by default). */
const openMore = new Set<string>();
let isOpen = false;
let measured: MeasuredHz | null = null;
let searchText = '';
let listReady = false; // set once the first test list is drawn (displays can arrive before it)
/** The display the test window was opened on (null = no test open). */
let openDisplay: number | null = null;

// --- favourites / recent (localStorage may be unavailable: always guarded) ---------------------------------------
const FAV_KEY = 'ggxr.favourites';
const RECENT_KEY = 'ggxr.recent';
function loadList(key: string): string[] {
  try { return migrateIds(parseIdList(localStorage.getItem(key))); } catch { return []; }
}
function saveList(key: string, list: string[]): void {
  try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* storage unavailable: keep in memory only */ }
}
let favourites = loadList(FAV_KEY);
let recent = loadList(RECENT_KEY);

// --- View: Simple | Advanced (core/ui/viewmode.ts has the table) -------------------------------------------------
const storedView = readView(localStorage);
let viewMode: ViewMode = storedView ?? firstView({ favourites: favourites.length });
/** False until the first run has looked at the saved playlists and scorecards (or the user has picked a side). */
let viewDecided = storedView !== null || viewMode === 'advanced';
if (storedView === null && viewDecided) saveView(localStorage, viewMode);

const displaySelect = $<HTMLSelectElement>('display-select');
const displayInfo = $('display-info');
const testList = $('test-list');
const btnOpen = $<HTMLButtonElement>('btn-open');
const statusEl = $('status');
const searchEl = $<HTMLInputElement>('search');
const displayBtn = $<HTMLButtonElement>('display-btn');
const displayPop = $('display-pop');

function describeLine(d: DisplayDescriptor): string {
  const px = `${d.pixels.width}x${d.pixels.height}`;
  const hz = d.refreshRate ? `${d.refreshRate} Hz` : 'Hz unknown';
  return `${pickerName(d.label, d.identity)}${d.primary ? ' (primary)' : ''}: ${px} @ ${hz}`;
}

function line(text: string, cls?: string): HTMLDivElement {
  const el = document.createElement('div');
  el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

const fmtHz = (hz: number): string => (Number.isInteger(hz) ? String(hz) : String(Math.round(hz * 1000) / 1000));

// --- top bar: target display line, measured Hz, pacing warning -----------------------------------------------------
const span = (cls: string, text: string): HTMLSpanElement => { const el = document.createElement('span'); el.className = cls; el.textContent = text; return el; };
const liveDot = (stale = false): HTMLSpanElement => span('live-dot' + (stale ? ' stale' : ''), '');
const isLive = (d: DisplayDescriptor): boolean => !!(measured && measured.displayId === d.id && measured.hz > 0);

function renderTopbar(): void {
  const d = displays.find((x) => x.id === selectedDisplay);
  const line1 = $('display-line');
  line1.replaceChildren();
  if (!d) {
    line1.textContent = 'No display found';
    displayBtn.title = '';
  } else {
    const hz = d.refreshRate ? `${fmtHz(d.refreshRate)} Hz` : 'Hz unknown';
    line1.append(span('rd-name', pickerName(d.label, d.identity)), span('rd-fig mono', `${d.pixels.width}×${d.pixels.height} · ${hz}`));
    displayBtn.title = describeLine(d);
  }
  const chip = $('measured-chip');
  const pacing = $('pacing-bar');
  if (d && measured && isLive(d)) {
    chip.hidden = false;
    chip.replaceChildren(liveDot(), span('mono', `${measured.hz.toFixed(2)} Hz`));
    chip.title = `Jitter ${measured.jitterMs.toFixed(2)} ms, missed ${measured.missed}${d.identity?.nativeMode ? `, EDID native ${fmtHz(d.identity.nativeMode.hz)} Hz` : ''}`;
    if (measured.pacingMismatch) {
      pacing.hidden = false;
      pacing.replaceChildren(icon('triangle-alert'), span('', pacingMessage(measured.pacingMismatch)));
    } else pacing.hidden = true;
  } else {
    chip.hidden = true;
    pacing.hidden = true;
  }
  const sd = $('start-display');
  sd.replaceChildren();
  if (!d) sd.textContent = 'No display found';
  else {
    sd.append(`${pickerName(d.label, d.identity)} · ${d.pixels.width}×${d.pixels.height} · ${d.refreshRate ? `${fmtHz(d.refreshRate)} Hz` : 'Hz unknown'}`);
    if (isLive(d) && measured) sd.append(' · ', liveDot(), `${measured.hz.toFixed(2)} Hz`);
  }
}

/** One label and value row for the target details. */
function kv(label: string, value: string | Node, cls = ''): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'kv';
  const v = span('v' + (cls ? ` ${cls}` : ''), '');
  v.append(value);
  row.append(span('k', label), v);
  return row;
}

/** Detail rows for one display (the selected display, and every display in the expandable list). Measured values are mono with a live dot; spec values sit beside them in muted text. */
function detailNodes(d: DisplayDescriptor, withTitle: boolean): HTMLElement[] {
  const id = d.identity;
  const out: HTMLElement[] = [];
  if (withTitle) {
    const t = line(pickerName(d.label, id), 'title');
    if (id?.isKnownXrGlasses) t.append(span('xr-tag', 'XR glasses'));
    out.push(t);
  }
  out.push(
    kv('Resolution', `${d.pixels.width} × ${d.pixels.height} px (${d.bounds.width} × ${d.bounds.height} DIP)`),
    kv('Scale', `${d.scaleFactor}×`),
    kv('Refresh (OS)', d.refreshRate ? `${fmtHz(d.refreshRate)} Hz` : 'unknown', 'claimed'),
  );
  if (isLive(d) && measured) {
    const v = document.createDocumentFragment();
    v.append(liveDot(), `${measured.hz.toFixed(2)} Hz`);
    out.push(kv('Refresh (measured)', v));
  }
  out.push(
    kv('Colour depth', `${d.colorDepth} bit`),
    kv('Position', `${d.bounds.x}, ${d.bounds.y}${d.internal ? ' · internal' : ''}${d.primary ? ' · primary' : ''}`),
  );
  if (!id) { out.push(kv('EDID', 'not available for this display', 'plain claimed')); return out; }
  const who = [id.makerName ? `${id.makerName} (${id.makerCode})` : id.makerCode, id.model].filter(Boolean).join(' ');
  if (who) out.push(kv('Maker and model', who, 'plain'));
  if (id.productCode) out.push(kv('Product code', `${id.productCode}${id.year ? ` · year ${id.year}` : ''}${id.serialMasked ? ` · serial ${id.serialMasked}` : ''}`));
  if (id.nativeMode) out.push(kv('Native mode', `${id.nativeMode.width} × ${id.nativeMode.height} @ ${fmtHz(id.nativeMode.hz)} Hz`, 'claimed'));
  if (id.reportedSizeCm) out.push(kv('Reported size', formatReportedSize(id.reportedSizeCm), 'claimed'));
  if (id.primaries) {
    const q = (v: [number, number]) => `(${v[0].toFixed(4)}, ${v[1].toFixed(4)})`;
    const pr = id.primaries;
    out.push(kv('Primaries xy', `R ${q(pr.r)}  G ${q(pr.g)}  B ${q(pr.b)}  White ${q(pr.white)}`, 'claimed'));
  }
  if (id.hdr) {
    const h = id.hdr;
    const parts = [
      h.eotfs?.length ? h.eotfs.join('/') : '',
      h.maxLuminance ? `max ${h.maxLuminance} nits` : '',
      h.maxFrameAvg ? `frame avg ${h.maxFrameAvg} nits` : '',
      h.minLuminance ? `min ${h.minLuminance} nits` : '',
    ].filter(Boolean);
    out.push(kv('HDR', parts.join(' · ') || 'declared, no luminance data', 'claimed'));
  }
  if (id.modes?.length) {
    const det = document.createElement('details');
    const sum = document.createElement('summary');
    sum.textContent = `All modes (${id.modes.length})`;
    const list = line(id.modes.map((m) => `${m.width}×${m.height} @ ${fmtHz(m.hz)} Hz`).join('\n'), 'modes');
    list.style.whiteSpace = 'pre';
    det.append(sum, list);
    out.push(det);
  }
  return out;
}

/** Touch facts of the display the test goes to (the Touchscreen entry shows only when it has touch). */
function touchEnv(): TouchEnv {
  const t = displays.find((d) => d.id === selectedDisplay);
  return { maxTouchPoints: navigator.maxTouchPoints ?? 0, ...(t?.touch !== undefined ? { displayTouch: t.touch } : {}), ...(t?.identity?.isKnownXrGlasses ? { glasses: true } : {}) };
}

function renderDisplays(): void {
  displaySelect.replaceChildren();
  for (const d of displays) {
    const o = document.createElement('option');
    o.value = String(d.id);
    o.textContent = describeLine(d);
    displaySelect.append(o);
  }
  if (selectedDisplay !== null) displaySelect.value = String(selectedDisplay);
  renderDisplayInfo();
  $('all-displays').replaceChildren(...displays.map((d) => {
    const card = document.createElement('div');
    card.className = 'disp-card';
    card.append(...detailNodes(d, true));
    return card;
  }));
  renderTopbar();
  if (listReady) renderTestList();
}

function renderDisplayInfo(): void {
  const d = displays.find((x) => x.id === selectedDisplay);
  if (!d) { displayInfo.textContent = 'No display found'; return; }
  displayInfo.replaceChildren(...detailNodes(d, false), ...colourNodes(d));
}

/** The display this window is on (null before the list is known). */
function panelDisplay(): DisplayDescriptor | null {
  const id = displayAt(displays, window.screenX + window.outerWidth / 2, window.screenY + window.outerHeight / 2);
  return displays.find((d) => d.id === id) ?? null;
}

/** Gamut and HDR text rows. Maker, primaries and HDR metadata are already in the rows above. */
function colourNodes(d: DisplayDescriptor): HTMLElement[] {
  const r = colourReadout(d, panelDisplay());
  const repeated = ['EDID display', 'EDID primaries xy (R, G, B, W)', 'EDID HDR metadata'];
  const det = document.createElement('details');
  det.className = 'colour-readout';
  const sum = document.createElement('summary');
  sum.textContent = 'Gamut and HDR';
  det.append(sum, ...[...r.display, ...r.screen].filter((x) => !repeated.includes(x.label)).map((x) => kv(x.label, x.value, 'claimed')));
  if (r.note) det.append(line(r.note, 'muted small'));
  return [det];
}

async function refreshDisplays(): Promise<void> {
  displays = await api.listDisplays();
  if (selectedDisplay === null || !displays.some((d) => d.id === selectedDisplay)) {
    selectedDisplay = await api.defaultDisplayId();
  }
  renderDisplays();
}

const mediaBtn = $<HTMLButtonElement>('media-btn');
const mediaPop = $('media-pop');
const lanBtn = $<HTMLButtonElement>('lan-btn');
const lanPop = $('lan-pop');
const menuBtn = $<HTMLButtonElement>('menu-btn');
const menuPop = $('menu-pop');
const updatesBtn = $<HTMLButtonElement>('updates-btn');
const aboutPop = $('about-pop');
const lanState = $<HTMLButtonElement>('lan-state');
/** Line a popover up under its button, kept inside the window. */
function placePop(pop: HTMLElement, from: HTMLElement): void {
  const w = Math.min(pop.offsetWidth || 660, window.innerWidth - 32);
  pop.style.left = `${Math.max(16, Math.min(from.getBoundingClientRect().left, window.innerWidth - w - 16))}px`;
}
type Popover = 'menu' | 'display' | 'media' | 'lan' | 'about';
function setPopover(open: boolean, which: Popover = 'display', from?: HTMLElement): void {
  const pops: Record<Popover, [HTMLElement, HTMLElement]> = {
    menu: [menuPop, menuBtn], display: [displayPop, displayBtn], media: [mediaPop, menuBtn], lan: [lanPop, menuBtn], about: [aboutPop, menuBtn],
  };
  for (const [key, [pop]] of Object.entries(pops)) pop.hidden = !(open && key === which);
  menuBtn.setAttribute('aria-expanded', String(open && which === 'menu'));
  displayBtn.setAttribute('aria-expanded', String(open && which === 'display'));
  mediaBtn.setAttribute('aria-expanded', String(open && which === 'media'));
  lanBtn.setAttribute('aria-expanded', String(open && which === 'lan'));
  updatesBtn.setAttribute('aria-expanded', String(open && which === 'about'));
  if (!open) return;
  placePop(pops[which][0], from ?? pops[which][1]);
  if (which === 'display') modes.refresh();
  if (which === 'media') { void refreshMedia(); void packs.refresh(); void myMedia.refresh(); }
  if (which === 'about') void updatesUi.refresh();
  if (which === 'lan') void lan.refresh();
}
const toggles = (b: HTMLElement, pop: HTMLElement, which: Popover): void => {
  b.addEventListener('click', (e) => { e.stopPropagation(); setPopover(pop.hidden === true, which); });
};
toggles(menuBtn, menuPop, 'menu');
toggles(displayBtn, displayPop, 'display');
toggles(mediaBtn, mediaPop, 'media');
toggles(lanBtn, lanPop, 'lan');
toggles(updatesBtn, aboutPop, 'about');
lanState.addEventListener('click', (e) => { e.stopPropagation(); setPopover(lanPop.hidden === true, 'lan', lanState); });
for (const pop of [menuPop, displayPop, mediaPop, lanPop, aboutPop]) pop.addEventListener('click', (e) => e.stopPropagation());
document.addEventListener('click', () => setPopover(false));

// The bar says so only while LAN is on; the LAN panel writes its state on the menu row, which this follows.
function syncLanState(): void {
  const on = lanBtn.classList.contains('on');
  lanState.hidden = !on;
  lanState.textContent = on ? `LAN ${$('lan-line').textContent ?? ''}` : '';
  syncView();
}
new MutationObserver(syncLanState).observe(lanBtn, { attributes: true, attributeFilter: ['class'], childList: true, characterData: true, subtree: true });

// --- media: pack info, folder pickers, credits ---------------------------------------------------------------------
const fmtBytes = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} kB`);
const SOURCE_NAMES: Record<string, string> = { user: 'chosen folder', portable: 'next to the app', downloaded: 'downloaded packs folder', resources: 'app resources', dev: 'development repo' };

/** No pack found: tests that need one get a "media not installed" note in the list. */
let mediaMissing = false;

function renderMedia(m: MediaInfo): void {
  const missing = m.packs.length === 0 && m.ownItems === 0;
  if (missing !== mediaMissing) { mediaMissing = missing; renderTestList(); renderSettings(); }
  $('media-line').textContent = m.packs.length > 0 ? `${m.packItems} item${m.packItems === 1 ? '' : 's'}` : m.ownItems ? `${m.ownItems} in My media` : 'no pack';
  const box = $('media-info');
  box.replaceChildren();
  box.append(line(`Pack: ${m.flavor === 'local' ? 'local-media' : m.flavor} build`));
  if (m.packs.length > 0) {
    const parts = m.packs.map((p) => `${p.name} ${p.items}${p.name === 'public' && m.shared > 0 ? ` (${m.shared} shared)` : ''}`);
    if (m.packs.length > 1) parts.push(`${m.packItems} total`);
    else parts[0] += ` item${m.packs[0].items === 1 ? '' : 's'}`;
    box.append(line(parts.join(' \u00b7 '), 'pack-summary'));
    for (const p of m.packs) {
      box.append(line(p.dir, 'path'), line(`${p.name}: ${fmtBytes(p.bytes)} · found in ${SOURCE_NAMES[p.source] ?? p.source}`, 'muted'));
    }
  } else {
    box.append(line('No media pack found. Tests that need media will say so. Patterns and generated tests still work.', 'muted'));
    if (m.searched.length) {
      const det = document.createElement('details');
      const sum = document.createElement('summary');
      sum.textContent = 'Searched folders';
      const list = line(m.searched.join('\n'), 'path');
      list.style.whiteSpace = 'pre-wrap';
      det.append(sum, list);
      box.append(det);
    }
  }
  if (m.warnings.length) {
    const det = document.createElement('details');
    const sum = document.createElement('summary');
    sum.textContent = `Warnings (${m.warnings.length})`;
    const body = line(m.warnings.join('\n'), 'warn');
    body.style.whiteSpace = 'pre-wrap';
    det.append(sum, body);
    box.append(det);
  }
  $('btn-pack-clear').hidden = !m.userPackDir;
  const own = $('own-list');
  own.replaceChildren();
  if (m.ownFolders.length === 0) own.append(line('No folders added. A folder added here is read where it is: nothing is copied and there is no size limit. Its files are listed under "My media" in the players.', 'muted'));
  for (const f of m.ownFolders) {
    const row = document.createElement('div');
    row.className = 'own-row';
    const p = line(`${f.path} (${f.items} items${f.truncated ? ', truncated' : ''})`, 'path');
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.textContent = 'Remove';
    rm.addEventListener('click', () => { void api.removeOwnFolder(f.path).then(renderMedia); });
    row.append(p, rm);
    own.append(row);
  }
}
const myMedia = initMyMedia(api, $('mymedia-box'), () => { void refreshMedia(); });
/** Open the Media popover at "My media", with the focus on its first control. */
async function showMyMedia(): Promise<void> {
  setPopover(true, 'media');
  await myMedia.refresh();
  const box = $('mymedia-box');
  box.previousElementSibling?.scrollIntoView({ block: 'start' });
  box.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
}
const updatesUi = initUpdates(api, $('about-box'));
// A newer version found by the check at start shows on the Menu button and in its Updates row.
api.onUpdatesState?.((s) => {
  const v = s.info && s.status !== 'current' && s.status !== 'error' ? s.info.version : null;
  $('updates-line').textContent = v ? `new: ${v}` : '';
  menuBtn.classList.toggle('has-update', v !== null);
  menuBtn.title = v ? `Version ${v} is available (Updates)` : '';
});
const packs = initPacks(api, $('packs-box'), () => { void refreshMedia(); });
async function refreshMedia(): Promise<void> { try { renderMedia(await api.mediaInfo()); } catch { /* no media service (shot mode) */ } }
$('btn-pack-folder').addEventListener('click', () => { void api.pickPackFolder().then(renderMedia); });
$('btn-pack-clear').addEventListener('click', () => { void api.clearPackFolder().then(renderMedia); });
$('btn-own-folder').addEventListener('click', () => { void api.addOwnFolder().then(renderMedia); });

const creditsModal = $('credits-modal');
function renderCredits(rows: CreditRow[], flavorName: string): void {
  const body = $('credits-body');
  body.replaceChildren();
  const foot = line('Icons: Lucide (ISC licence)', 'credit-foot');
  if (rows.length === 0) { body.append(line(`No media pack is loaded, so there is nothing to credit (${flavorName} build). Generated tests and patterns need no attribution.`, 'muted')); body.append(foot); return; }
  const add = (title: string, list: CreditRow[]) => {
    if (list.length === 0) return;
    body.append(line(title, 'credit-group'));
    for (const r of list) {
      const el = document.createElement('div');
      el.className = 'credit';
      const lic = line(r.license + (r.shipUnmodifiedOnly ? ' · ship unmodified only' : ''), r.scope === 'local' ? 'lic localmedia' : 'lic');
      el.append(line(r.title, 't'), lic);
      if (r.attribution) el.append(line(r.attribution, 'att'));
      if (r.source) el.append(line(`Source: ${r.source}`, 'src'));
      body.append(el);
    }
  };
  add('Public pack items', rows.filter((r) => r.scope === 'public'));
  add('Local media (not for distribution)', rows.filter((r) => r.scope === 'local'));
  body.append(foot);
}
$('about-btn').addEventListener('click', () => {
  setPopover(false);
  creditsModal.hidden = false;
  void api.credits().then((rows) => renderCredits(rows, flavor));
});
const closeCredits = (): void => { creditsModal.hidden = true; };
$('credits-close').addEventListener('click', closeCredits);
creditsModal.addEventListener('click', (e) => { if (e.target === creditsModal) closeCredits(); });

// --- test list ---------------------------------------------------------------------------------------------------
/** Ids in the order the rows are drawn (used for keyboard / controller movement). */
let visibleIds: string[] = [];
/** Search rows that open a suite on a specific view. */
const rowView = new Map<string, string>();

function itemRow(id: string, title: string, sub?: string, view?: string, params?: Record<string, unknown>): HTMLElement {
  /** A search for an old name also sets what it meant. */
  const pick = (): void => { if (view && params) Object.assign(valuesFor(view), params); };
  const t = byId.get(id)!;
  const row = document.createElement('div');
  row.className = 'item-row';
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'test-item';
  b.dataset.id = id;
  b.textContent = title;
  if (sub) {
    const s = document.createElement('span');
    s.className = 'sub';
    s.textContent = sub;
    b.append(s);
  }
  b.title = id;
  if (mediaMissing && t.manifest.needs?.includes('pack')) {
    const m = document.createElement('span');
    m.className = 'sub media-missing';
    m.textContent = 'media not installed';
    b.append(m);
  }
  if (selectedTest?.manifest.id === id) b.classList.add('selected');
  b.addEventListener('click', () => { pick(); selectTest(t, view); });
  b.addEventListener('dblclick', () => { pick(); selectTest(t, view); void openTest(); });
  if (searchText.trim() && !shows(viewMode, 'filming-tools') && isAdvancedTest(id)) {
    const tag = document.createElement('span');
    tag.className = 'sub adv-tag';
    tag.textContent = 'Advanced';
    b.append(tag);
  }
  row.append(b);
  if (!shows(viewMode, 'favourites')) return row;
  const fav = favourites.includes(id);
  const star = document.createElement('button');
  star.type = 'button';
  star.className = 'star' + (fav ? ' on' : '');
  star.append(icon('star', { filled: fav }));
  star.title = fav ? 'Remove from favourites' : 'Add to favourites';
  star.setAttribute('aria-pressed', String(fav));
  star.addEventListener('click', (e) => {
    e.stopPropagation();
    favourites = toggleFavourite(favourites, id);
    saveList(FAV_KEY, favourites);
    renderTestList();
    renderStart();
  });
  row.append(star);
  return row;
}

/** A list re-render replaces the rows: put the focus back on the same one (the controller and keyboard stay put). */
function renderTestList(): void {
  const act = document.activeElement as HTMLElement | null;
  const spot = act && testList.contains(act) ? listSpot(act) : null;
  drawTestList();
  if (spot) listElements(spot.sel)[spot.n]?.focus({ preventScroll: true });
}
const listElements = (sel: string): HTMLElement[] => Array.from(testList.querySelectorAll<HTMLElement>(sel));
function listSpot(el: HTMLElement): { sel: string; n: number } | null {
  const id = el.closest('.item-row')?.querySelector<HTMLElement>('.test-item')?.dataset.id;
  const sel = id ? (el.classList.contains('star') ? `.test-item[data-id="${id}"] + .star` : `.test-item[data-id="${id}"]`) : null;
  return sel ? { sel, n: Math.max(0, listElements(sel).indexOf(el)) } : null;
}

function drawTestList(): void {
  const scroll = testList.scrollTop;
  testList.replaceChildren();
  visibleIds = [];
  rowView.clear();
  if (listed.length === 0) {
    testList.append(line('No tests found', 'muted empty-list'));
    return;
  }
  if (searchText.trim()) {
    const results = searchResults(entries, searchText, touchEnv());
    for (const r of results) {
      testList.append(itemRow(r.id, r.title, r.viewTitle ? `in ${r.viewTitle}` : undefined, r.view, r.params));
      visibleIds.push(r.id);
      if (r.view) rowView.set(r.id, r.view);
    }
    if (results.length === 0) testList.append(line(`No tests match "${searchText.trim()}"`, 'muted empty-list'));
    testList.scrollTop = scroll;
    return;
  }
  for (const g of visibleGroups(buildGroups(entries, favourites, touchEnv()), viewMode)) {
    const h = document.createElement('div');
    h.className = 'cat';
    h.dataset.group = g.key;
    if (g.key === 'favourites') { const si = document.createElement('span'); si.className = 'cat-ico'; si.append(icon('star')); h.append(si); }
    const name = document.createElement('span');
    name.textContent = g.title;
    h.append(name);
    testList.append(h);
    for (const id of g.ids) {
      const t = byId.get(id);
      if (!t) continue;
      testList.append(itemRow(id, t.manifest.title));
      visibleIds.push(id);
    }
  }
  testList.scrollTop = scroll;
}

function scrollSelectedIntoView(): void {
  testList.querySelector('.test-item.selected')?.scrollIntoView({ block: 'nearest' });
}

/** Select the previous/next visible row (keyboard / controller). */
function moveSelection(delta: -1 | 1): void {
  const current = selectedTest?.manifest.id;
  // A hidden tool (opened from search, a link or the remote) has no row: step from its place in the full order.
  const ids = current && !searchText.trim() && !visibleIds.includes(current) ? stepOrder(navOrder(entries, touchEnv()), viewMode, current) : visibleIds;
  if (ids.length === 0) return;
  const i = current ? ids.indexOf(current) : -1;
  const next = i < 0 ? (delta === 1 ? 0 : ids.length - 1) : Math.min(ids.length - 1, Math.max(0, i + delta));
  const t = byId.get(ids[next]);
  if (t) { selectTest(t, rowView.get(t.manifest.id)); scrollSelectedIntoView(); }
}

// --- selection, views, right pane --------------------------------------------------------------------------------
const viewsOf = (t: RegistryEntry | null): RegistryEntry[] =>
  t && isSuite(t) ? (t.manifest.views ?? []).map((id) => byId.get(id)).filter((e): e is RegistryEntry => !!e) : [];

/** Parameter values are kept per test / per suite view for the whole session. */
function valuesFor(id: string): Record<string, unknown> {
  let v = viewValues.get(id);
  if (!v) { v = defaultParams(byId.get(id)?.manifest.params); viewValues.set(id, v); }
  return v;
}

/** The entry whose settings / keys are shown: the active view of a suite, else the test itself. */
function activeEntry(): RegistryEntry | null {
  if (!selectedTest) return null;
  if (isSuite(selectedTest) && activeView) return byId.get(activeView) ?? selectedTest;
  return selectedTest;
}

function renderViewTabs(): void {
  const tabs = $('view-tabs');
  const views = viewsOf(selectedTest);
  tabs.hidden = views.length < 2;
  tabs.replaceChildren();
  for (const v of views) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'view-tab' + (v.manifest.id === activeView ? ' active' : '');
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(v.manifest.id === activeView));
    b.textContent = v.manifest.title;
    if (v.manifest.needs?.includes('flash')) { const f = document.createElement('span'); f.className = 'flash-mark'; f.append(icon('zap')); f.title = 'Flashing view (warning gate)'; b.append(f); }
    b.addEventListener('click', () => setActiveView(v.manifest.id));
    tabs.append(b);
  }
}

function renderSettings(): void {
  const act = activeEntry();
  const form = $('param-form');
  if (!act) { form.replaceChildren(); return; }
  const id = act.manifest.id;
  renderParams(form, act.manifest.params ?? [], valuesFor(id), (key, value) => {
    if (isOpen) api.updateParams({ [key]: value });
  }, { view: viewMode, open: openMore.has(id), onToggle: (open) => { if (open) openMore.add(id); else openMore.delete(id); } });
  if (act.manifest.needs?.includes('flash')) statusEl.textContent = 'Flashing view: a warning gate is shown first';
  else if (mediaMissing && act.manifest.needs?.includes('pack')) statusEl.textContent = 'Media not installed: get the pack from Menu, Media';
  else if (!isOpen) statusEl.textContent = '';
  renderInfo();
  renderExtra();
}

/** Extra buttons for tests that have a companion dialog (FOV from a photo). */
function renderExtra(): void {
  const box = $('extra-actions');
  box.replaceChildren();
  const act = activeEntry();
  if (act?.manifest.id === 'movie-player' || act?.manifest.id === 'music-player') {
    const add = btn('Add your own files', () => { /* below: the click must not close the popover it opens */ });
    add.addEventListener('click', (e) => { e.stopPropagation(); void showMyMedia(); });
    box.append(add);
  }
  if (act?.manifest.id === 'fov-camera') {
    box.append(btn('Measure from a photo', () => fovDialog.open('measure'), 'primary'), btn('Calibrate camera', () => fovDialog.open('calibrate')));
  }
}

const padHintText = (name: (r: 'select' | 'swap') => string): string[] => [
  'Controller, with the default buttons (change them under Menu, Controller):',
  `In this window: the D-pad and left stick move, A selects, B or Y goes back. LB and RB switch the view tab. The right stick changes the selected value. X adds or removes a favourite in the Advanced view. Start goes Home, ${name('select')} shows this info, ${name('swap')} swaps displays.`,
  `In a test: A taps, B is next, X is previous, Y goes back. LT does what the T key does. LB and RB change the view or test. Start opens the test list, ${name('select')} shows the HUD, and Select with Start closes the test.`,
  'In the players: A plays and pauses, B is next, X is previous. Either stick seeks: left and right by 1 second, up and down by 10. The D-pad seeks by 1 second left and right, and changes the volume up and down.',
  'In a Quick check question: A is yes, B is no, X skips, Y goes back one question.',
];
const KEY_HINTS = 'In the test window: Esc closes, H toggles the HUD (which also shows the view name). Touch: swipe to change, long-press with two fingers to close.';
const VIEW_HINT = 'View (top of Menu): Simple hides favourites, the filming tools, More options, Shootout and LAN sync; Advanced shows them. Search finds the filming tools in both, and a changed option stays on its page.';

/** The (i) panel: full description, keys and controller hints. */
function renderInfo(): void {
  const box = $('info-panel');
  box.replaceChildren();
  const t = selectedTest;
  const act = activeEntry();
  if (!t || !act) return;
  if (t.manifest.description) box.append(line(t.manifest.description, 'info-desc'));
  if (act !== t && act.manifest.description) {
    box.append(line(`${act.manifest.title}: ${act.manifest.description}`, 'info-desc'));
  }
  const keys: string[] = [];
  if (viewsOf(t).length > 1) keys.push('Tab and Shift+Tab: next and previous view');
  if (act.manifest.hotkeys) for (const [k, v] of Object.entries(act.manifest.hotkeys)) if (!k.startsWith('gesture:')) keys.push(`${k}: ${v}`);
  if (keys.length) box.append(line(`Keys: ${keys.join('   ')}`, 'muted small kbd-line'));
  box.append(line(KEY_HINTS, 'muted small'), ...padHintText((r) => bindingName(gpad.layout, gpad.getSettings().bindings[r])).map((t) => line(t, 'muted small')), line(VIEW_HINT, 'muted small'));
}

function setActiveView(id: string, fromHost = false): void {
  if (!selectedTest || !isSuite(selectedTest)) return;
  activeView = id;
  lastView.set(selectedTest.manifest.id, id);
  renderViewTabs();
  renderSettings();
  if (isOpen && !fromHost) api.setView(id);
}

type Screen = 'start' | 'test' | 'shootout' | 'scorecard' | 'quick';
let screenNow: Screen = 'start';
function showScreen(sc: Screen): void {
  screenNow = sc;
  $('start').hidden = sc !== 'start';
  $('detail-body').hidden = sc !== 'test';
  for (const n of ['shootout', 'scorecard', 'quick'] as const) $(`screen-${n}`).hidden = sc !== n;
  $('shootout-btn').setAttribute('aria-pressed', String(sc === 'shootout'));
  $('scorecard-btn').setAttribute('aria-pressed', String(sc === 'scorecard'));
  if (sc === 'shootout') shootout.show();
  if (sc === 'scorecard') scorecard.show();
  if (sc === 'quick') quick.render();
  if (sc !== 'test') for (const el of testList.querySelectorAll('.test-item')) el.classList.remove('selected');
  publishSoon();
}
function showStartScreen(show: boolean): void { showScreen(show ? 'start' : 'test'); }

function selectTest(t: RegistryEntry, view?: string): void {
  selectedTest = t;
  const views = viewsOf(t);
  activeView = views.length ? (view && views.some((v) => v.manifest.id === view) ? view : (lastView.get(t.manifest.id) ?? views[0].manifest.id)) : null;
  if (activeView) lastView.set(t.manifest.id, activeView);
  for (const el of testList.querySelectorAll('.test-item')) {
    el.classList.toggle('selected', (el as HTMLElement).dataset.id === t.manifest.id);
  }
  showStartScreen(false);
  $('test-title').textContent = t.manifest.title;
  $('test-desc').textContent = t.manifest.summary ?? splitDescription(t.manifest.description ?? '').short;
  $('info-panel').hidden = true;
  $('info-btn').setAttribute('aria-expanded', 'false');
  renderViewTabs();
  renderSettings();
  if (isOpen) void openTest(); // switching tests while a window is open re-targets it
}

async function openTest(): Promise<void> {
  if (!selectedTest || selectedDisplay === null) return;
  const t = selectedTest;
  if (shootout.runner.state.running) shootout.windowClosed();
  if (quick.running()) quick.end();
  const views = viewsOf(t);
  const act = activeEntry() ?? t;
  const extra = views.length
    ? { view: activeView ?? views[0].manifest.id, viewParams: Object.fromEntries(views.map((v) => [v.manifest.id, { ...valuesFor(v.manifest.id) }])) }
    : undefined;
  const ok = await api.openTest(selectedDisplay, t.manifest.id, { ...valuesFor(act.manifest.id) }, extra);
  setOpen(ok);
  if (ok) {
    recent = pushRecent(recent, t.manifest.id);
    saveList(RECENT_KEY, recent);
    renderTestList();
    renderStart();
  }
}

/** The touch pad is there while a test is open on a screen other than the one this window is on. */
function syncTouchpad(): void {
  $('touchpad-wrap').hidden = !showTouchpad(openDisplay, panelDisplay()?.id ?? null);
}
window.addEventListener('resize', syncTouchpad);

function setOpen(open: boolean): void {
  isOpen = open;
  openDisplay = open ? selectedDisplay : null;
  syncTouchpad();
  btnOpen.textContent = open ? 'Close test' : 'Open test';
  btnOpen.classList.toggle('primary', !open);
  if (open) statusEl.textContent = 'Test window open';
  else if (!statusEl.textContent?.startsWith('Flashing')) statusEl.textContent = '';
}

// --- start screen ------------------------------------------------------------------------------------------------
function renderStart(): void {
  const quick = QUICK_CHECK.find((id) => listed.some((t) => t.manifest.id === id));
  const last = mapToListed(recent, entries, touchEnv())[0];
  const favs = mapToListed(favourites, entries, touchEnv());
  const title = (id: string | undefined) => (id ? byId.get(id)?.manifest.title ?? '' : '');
  const qb = $<HTMLButtonElement>('start-quick');
  const lb = $<HTMLButtonElement>('start-last');
  const fb = $<HTMLButtonElement>('start-fav');
  qb.disabled = !quick;
  $('start-quick-sub').textContent = quick ? 'Guided check, about 3 minutes' : 'No tests found';
  lb.disabled = !last;
  $('start-last-sub').textContent = last ? title(last) : 'Nothing opened yet';
  fb.disabled = favs.length === 0;
  $('start-fav-sub').textContent = favs.length ? `${favs.length} pinned` : 'Pin a test with its star';
}

function goHome(): void {
  selectedTest = null;
  activeView = null;
  for (const el of testList.querySelectorAll('.test-item')) el.classList.remove('selected');
  showStartScreen(true);
  renderStart();
  setPopover(false);
}

$('home-btn').addEventListener('click', goHome);
$('start-quick').addEventListener('click', () => {
  if (shootout.runner.state.running) shootout.stop();
  quickCheck.start();
});
$('start-last').addEventListener('click', () => {
  const id = mapToListed(recent, entries, touchEnv())[0];
  const t = id ? byId.get(id) : undefined;
  if (t) { selectTest(t); scrollSelectedIntoView(); void openTest(); }
});
$('start-fav').addEventListener('click', () => {
  searchEl.value = '';
  searchText = '';
  renderTestList();
  const head = testList.querySelector('[data-group="favourites"]') as HTMLElement | null;
  head?.scrollIntoView({ block: 'start' });
  (head?.nextElementSibling?.querySelector('.test-item') as HTMLElement | null)?.focus();
});

// --- right pane controls -----------------------------------------------------------------------------------------
$('info-btn').addEventListener('click', () => {
  const box = $('info-panel');
  box.hidden = !box.hidden;
  $('info-btn').setAttribute('aria-expanded', String(!box.hidden));
});

displaySelect.addEventListener('change', () => {
  selectedDisplay = Number(displaySelect.value);
  renderDisplayInfo();
  renderTestList();
  renderTopbar();
  modes.refresh();
  reportSwap();
});
$('btn-refresh').addEventListener('click', () => { void refreshDisplays(); modes.refresh(); });
btnOpen.addEventListener('click', () => { if (isOpen) api.closeTest(); else void openTest(); });

searchEl.addEventListener('input', () => { searchText = searchEl.value; renderTestList(); });
searchEl.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { searchEl.value = ''; searchText = ''; renderTestList(); searchEl.blur(); e.stopPropagation(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); moveSelection(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); moveSelection(-1); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    const sel = selectedTest && visibleIds.includes(selectedTest.manifest.id) ? selectedTest : byId.get(visibleIds[0] ?? '');
    if (sel) { selectTest(sel, rowView.get(sel.manifest.id)); scrollSelectedIntoView(); }
  }
});
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPopover(false); searchEl.focus(); searchEl.select(); }
  else if (e.key === 'Escape') { if (!creditsModal.hidden) closeCredits(); else setPopover(false); }
});

api.onDisplaysChanged((list) => {
  displays = list;
  if (selectedDisplay === null || !displays.some((d) => d.id === selectedDisplay)) {
    void api.defaultDisplayId().then((id) => { selectedDisplay = id; renderDisplays(); });
  } else renderDisplays();
});
api.onTestClosed(() => { setOpen(false); measured = null; renderTopbar(); shootout.windowClosed(); quickCheck.windowClosed(); publishSoon(); });
api.onMeasuredHz((m) => { measured = m; modes.noteMeasured(m); renderTopbar(); });

// The test window switched the suite's view (Tab / controller): follow it.
api.onViewChanged(({ suite, view }) => {
  if (selectedTest?.manifest.id === suite) setActiveView(view, true);
});

// --- touch pad: same recogniser as the test window, relayed to it over IPC ---
const pad = $('touchpad');
const sendG = (g: Gesture): void => {
  api.sendGesture(g);
  pad.classList.add('flash');
  window.setTimeout(() => pad.classList.remove('flash'), 120);
};
const padRec = new GestureRecognizer(
  { shortSide: () => Math.min(pad.clientWidth, pad.clientHeight) || 190 },
  (g) => { if (g === 'two-finger-hold') api.closeTest(); else sendG(g); },
);
let padTimer: number | undefined;
const padStop = (): void => {
  if (padTimer !== undefined && !padRec.active) { window.clearInterval(padTimer); padTimer = undefined; }
};
pad.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  pad.setPointerCapture(e.pointerId);
  padRec.pointerDown(e.pointerId, e.clientX, e.clientY, e.timeStamp);
  if (padTimer === undefined) padTimer = window.setInterval(() => { padRec.tick(performance.now()); padStop(); }, 40);
});
pad.addEventListener('pointermove', (e) => padRec.pointerMove(e.pointerId, e.clientX, e.clientY));
pad.addEventListener('pointerup', (e) => { padRec.pointerUp(e.pointerId, e.clientX, e.clientY, e.timeStamp); padStop(); });
pad.addEventListener('pointercancel', (e) => { padRec.pointerCancel(e.pointerId); padStop(); });
$('pad-prev').addEventListener('click', () => sendG('swipe-right'));
$('pad-next').addEventListener('click', () => sendG('swipe-left'));

// --- controller in the panel: polled on rAF only while a gamepad is connected ---------------------------------------
const gpad = sharedPad();
const padChip = $('pad-chip');
const padChipText = $('pad-chip-text');
const padHints = new PadHints(document.body, gpad, () => 'panel', { dock: true, focus: () => hintFocus() });
const padUi = initPadSettings({ pad: gpad, modal: $('pad-modal'), body: $('pad-body'), openBtn: padChip });
padChip.addEventListener('click', () => setPopover(false));
const layoutQ = initLayoutQuestion(gpad, document.body);
let padRaf = 0;
let rsX: RepeatState | null = null;
let rsY: RepeatState | null = null;

/** Dialogs and menus, top-most first: the controller stays inside the first one that is open. */
const DIALOGS = ['mode-modal', 'media-prompt', 'quick-modal', 'credits-modal', 'fov-modal', 'pad-modal'];
const MENUS = ['menu-pop', 'display-pop', 'media-pop', 'lan-pop', 'about-pop'];
const openDialog = (): HTMLElement | null => layoutQ.el() ?? DIALOGS.map((id) => $(id)).find((el) => !el.hidden) ?? null;
const openMenu = (): HTMLElement | null => MENUS.map((id) => $(id)).find((el) => !el.hidden) ?? null;
function padLayer(): Layer {
  const d = openDialog() ?? openMenu();
  return d ? { key: d.id || d.className, root: d } : { key: PAGE_LAYER, root: document.body };
}
const nav = new PadNav(padLayer, document, () => panelPage({ screen: screenNow, quickRunning: quickCheck.running() }, $));

function focusedRow(): string | null {
  return nav.focused()?.closest('.item-row')?.querySelector<HTMLElement>('.test-item')?.dataset.id ?? null;
}
function hintFocus(): HintFocus {
  const el = nav.focused();
  const kind = nav.engaged ? 'engaged' : !el ? 'none' : focusedRow() ? 'row' : el.closest('#start') ? 'open' : isValueControl(el) ? 'value' : 'button';
  return { kind, back: screenNow !== 'start' || !!openDialog() || !!openMenu(), views: viewsOf(selectedTest).length > 1 || screenNow === 'scorecard', favourite: shows(viewMode, 'favourites'), swap: !($('swap-btn') as HTMLButtonElement).disabled };
}

function focusSelectedRow(): void {
  const row = testList.querySelector<HTMLElement>('.test-item.selected') ?? testList.querySelector<HTMLElement>('.test-item');
  row?.focus();
  row?.scrollIntoView({ block: 'nearest' });
}

/** Close the open dialog the way its own "no" would. */
function closeDialog(el: HTMLElement): void {
  const back = el.querySelector<HTMLElement>('[data-pad-back]');
  if (el === layoutQ.el()) layoutQ.skip();
  else if (back) back.click();
  else if (el.id === 'mode-modal') modes.padActions(['y']);
  else if (el.id === 'pad-modal') padUi.close();
  else if (el.id === 'fov-modal') fovDialog.close();
  else if (el.id === 'credits-modal') closeCredits();
  else el.hidden = true;
}

function padBack(): void {
  const dialog = openDialog();
  const step = backStep({
    powerRunning: scorecard.powerRunning(), engaged: !!nav.engaged, dialog: !!dialog, menu: !!openMenu(), screen: screenNow,
    focusInList: testList.contains(nav.focused()), search: searchText.trim() !== '',
  });
  switch (step) {
    case 'stop-power': scorecard.powerCancel(); break;
    case 'leave-control': nav.leave(); break;
    case 'close-dialog': closeDialog(dialog!); break;
    case 'close-menu': setPopover(false); break;
    case 'focus-list': focusSelectedRow(); break;
    case 'clear-search': searchEl.value = ''; searchText = ''; renderTestList(); break;
    case 'home': goHome(); break;
    case 'none': break;
  }
  nav.sync();
}

function padFavourite(): void {
  if (!shows(viewMode, 'favourites')) return;
  const id = focusedRow() ?? (screenNow === 'test' ? selectedTest?.manifest.id : undefined);
  if (!id) return;
  favourites = toggleFavourite(favourites, id);
  saveList(FAV_KEY, favourites);
  renderTestList();
  renderStart();
}

function padActivate(): void {
  const row = nav.focused()?.classList.contains('test-item') === true;
  if (!nav.activate()) return;
  // Opening a row's page moves on to its main button; Back returns to the row.
  if (row && screenNow === 'test') btnOpen.focus();
}

/** A quick check question on screen: the same answers as in the test window (A yes or pick, B no, X skip, Y back). */
function quickPad(a: PadAction): boolean {
  if (screenNow !== 'quick' || openDialog() || openMenu() || !quickCheck.remote()) return false;
  if (a === 'back') quickCheck.answer('n');
  else if (a === 'x') quickCheck.answer('skip');
  else if (a === 'y') quickCheck.answer('back');
  else if (a === 'ok' && !nav.focused()) quickCheck.answer('y');
  else return false;
  return true;
}

function padFrame(t: number): void {
  padRaf = 0;
  if (!gpad.connected) return;
  nav.sync();
  const f = gpad.poll(t, { menu: true });
  layoutQ.maybeAsk();
  const x = stepRepeat(rsX, f.analog.rx, t); rsX = x.state;
  const y = stepRepeat(rsY, -f.analog.ry, t); rsY = y.state;
  if (scorecard.powerRunning()) {
    // The pattern covers the screens: only stopping works.
    if (f.actions.some((a) => a === 'back' || a === 'y' || a === 'close')) scorecard.powerCancel();
  } else {
    if (x.steps !== 0) nav.move(x.steps > 0 ? 'right' : 'left');
    nav.adjust(y.steps);
    for (const a of f.actions) {
      if (quickPad(a)) continue;
      for (const fx of panelEffects([a])) applyPanelEffect(fx);
    }
  }
  padHints.refresh(t);
  padRaf = requestAnimationFrame(padFrame);
}
function applyPanelEffect(fx: PanelEffect): void {
  nav.sync(); // a press may have opened or closed something a moment ago
  switch (fx.kind) {
    case 'focus': nav.move(fx.dir); break;
    case 'activate': padActivate(); break;
    case 'back': padBack(); break;
    case 'favourite': if (!openDialog() && !openMenu()) padFavourite(); break;
    case 'view': {
      if (openDialog() || openMenu()) break;
      if (screenNow === 'scorecard') { scorecard.stepView(fx.delta); break; }
      const vs = viewsOf(selectedTest);
      if (vs.length > 1) setActiveView(vs[wrapIndex(vs.findIndex((v) => v.manifest.id === activeView), fx.delta, vs.length)].manifest.id);
      break;
    }
    case 'home': if (!openDialog()) goHome(); break;
    case 'info': if (!openDialog() && !openMenu()) { if (screenNow === 'start') showScreen('scorecard'); else if (screenNow === 'test') $('info-btn').click(); } break;
    case 'close': if (padUi.isOpen()) padUi.close(); else api.closeTest(); break;
    case 'swap': if (!openDialog()) requestSwap(); break;
  }
}
let padWasOn = false;
function padSync(): void {
  if (gpad.connected && !padWasOn) nav.arm();
  padWasOn = gpad.connected;
  padChip.classList.toggle('on', gpad.connected);
  padChipText.textContent = gpad.connected ? 'Controller connected' : 'Controller';
  document.documentElement.classList.toggle('pad-on', gpad.connected);
  padHints.refresh();
  if (gpad.connected && !padRaf) padRaf = requestAnimationFrame(padFrame);
  if (!gpad.connected && padRaf) { cancelAnimationFrame(padRaf); padRaf = 0; nav.leave(); }
}
gpad.onChange(padSync);
// The test window's Start button asks for the list: move focus there; LB / RB there select the previous / next test.
api.onPadNav?.((delta) => {
  if (delta === 0) { padUi.close(); scrollSelectedIntoView(); focusSelectedRow(); } else moveSelection(delta);
});
const padDemo = urlParams.get('padDemo');
if (padDemo === 'xbox' || padDemo === 'nintendo' || padDemo === 'playstation') gpad.setDemo(padDemo); // QA captures only
if (urlParams.get('padRemap')) window.setTimeout(() => padUi.open(), 400);

// --- P4: LAN, shootout, scorecard, quick check, FOV photo dialog ---------------------------------------------------
const modes = initModes({ api, modeBox: $('mode-box'), linkBox: $('link-box'), modal: $('mode-modal'), modalBody: $('mode-body'), selectedDisplay: () => selectedDisplay });
const lan = initLan({ api, button: lanBtn, line: $('lan-line'), pop: lanPop, displays: () => displays, selectedDisplay: () => selectedDisplay, titleOf: (id) => byId.get(id)?.manifest.title ?? id });

const fovModal = $('fov-modal');
const fovDialog = initFovDialog({ api, modal: fovModal, body: $('fov-body'), displays: () => displays, selectedDisplay: () => selectedDisplay, onSaved: () => { void scorecard.reload(); } });
$('fov-close').addEventListener('click', () => fovDialog.close());
const mediaPrompt = initMediaPrompt({
  api, modal: $('media-prompt'), body: $('media-prompt-body'),
  showPacks: () => setPopover(true, 'media'),
  onMediaChanged: () => { void refreshMedia(); void packs.refresh(); },
});
fovModal.addEventListener('click', (e) => { if (e.target === fovModal) fovDialog.close(); });

const shootout = initShootout({
  api, root: $('screen-shootout'), entries, displays: () => displays, selectedDisplay: () => selectedDisplay,
  onChange: () => { syncView(); publishSoon(); },
  onRunning: (running) => { setOpen(running); },
});
const scorecard = initScorecard({ api, root: $('screen-scorecard'), displays: () => displays, selectedDisplay: () => selectedDisplay, refreshDisplays: async () => { await refreshDisplays(); }, openFovDialog: () => fovDialog.open('measure') });

const quickModal = $('quick-modal');
const quickCheck = initQuickCheck({
  api, screen: $('screen-quick'), modal: quickModal, modalBody: $('quick-body'),
  display: () => displays.find((x) => x.id === selectedDisplay) ?? null,
  colour: (d) => colourReadout(d, panelDisplay()),
  showScreen: () => showScreen('quick'),
  onRunning: (running) => { setOpen(running); if (!running && screenNow === 'quick') quickCheck.render(); },
  onChange: () => { if (screenNow === 'quick') quickCheck.render(); publishSoon(); },
});
const quick = quickCheck;
$('quick-close').addEventListener('click', () => { quickModal.hidden = true; });
quickModal.addEventListener('click', (e) => { if (e.target === quickModal) quickModal.hidden = true; });

$('shootout-btn').addEventListener('click', (e) => { e.stopPropagation(); setPopover(false); showScreen(screenNow === 'shootout' ? 'start' : 'shootout'); });
$('scorecard-btn').addEventListener('click', () => { setPopover(false); showScreen(screenNow === 'scorecard' ? 'start' : 'scorecard'); });

// --- View switch -------------------------------------------------------------------------------------------------
const playlistRunning = (): boolean => shootout.runner.state.running || shootout.runner.state.starting;
/** Marked-up parts follow the view; what is running or on right now stays. */
function syncView(): void {
  applyView(document, viewMode, { 'lan-sync': lanBtn.classList.contains('on'), shootout: playlistRunning() });
}
/** Redraw what the view changes. A hidden open page or focused control: Home, with a visible focus. */
function showView(mode: ViewMode): void {
  if (mode === viewMode) return;
  viewMode = mode;
  // Only a control that is on screen now can be hidden by the switch.
  const at = document.activeElement;
  const had = at instanceof HTMLElement && at !== document.body && at.checkVisibility() ? at : null;
  const hadId = had?.id ?? '';
  syncView();
  renderTestList();
  renderStart();
  renderSettings();
  if (had && !had.isConnected && hadId) document.getElementById(hadId)?.focus({ preventScroll: true });
  const now = document.activeElement;
  const focusGone = !!had && !(now instanceof HTMLElement && now !== document.body && now.checkVisibility());
  if (focusGone || pageHidden(mode, { screen: screenNow, testId: selectedTest?.manifest.id, playlistRunning: playlistRunning() })) {
    goHome();
    $('start-quick').focus({ preventScroll: true, focusVisible: true } as FocusOptions);
  }
  padHints.refresh();
}
for (const side of ['simple', 'advanced'] as const) {
  $(`view-${side}`).addEventListener('click', () => {
    viewDecided = true;
    saveView(localStorage, side);
    showView(side);
  });
}
/** First run of 0.2.0 without favourites: saved playlists or scorecards also mean an existing install. */
async function decideView(): Promise<void> {
  if (viewDecided) return;
  try {
    const [playlists, cards] = await Promise.all([api.playlistsLoad(), api.scorecardLoad()]);
    if (viewDecided) return;
    viewDecided = true;
    const mode = firstView({ playlists: playlists.length, scorecards: cards.length });
    saveView(localStorage, mode);
    showView(mode);
  } catch { /* not readable now: Simple for this run, decided on the next one */ }
}

// The controller starts here: its hints and Back read the screens created above.
padSync();

// --- remote state for the phone ----------------------------------------------------------------------------------------
const remoteTests = buildGroups(entries, []).flatMap((g) => g.ids).map((id) => ({ id, title: byId.get(id)!.manifest.title.slice(0, 120), group: groupOfId(id).title }));
let lastRemote = '';
let remoteTimer: number | undefined;
function buildRemote(): RemoteState {
  const st: RemoteState = { tests: remoteTests };
  if (isOpen && selectedTest) {
    const views = viewsOf(selectedTest);
    st.current = {
      testId: selectedTest.manifest.id, title: selectedTest.manifest.title,
      ...(activeView ? { view: activeView } : {}),
      ...(views.length > 1 ? { views: views.map((v) => ({ id: v.manifest.id, title: v.manifest.title })) } : {}),
    };
  }
  const pl = shootout.remote();
  if (pl) st.playlist = pl;
  const q = quickCheck.remote();
  if (q) st.quick = q;
  if (swapState) st.swap = swapState.block ? { ok: false, reason: swapState.block.reason } : { ok: true };
  return st;
}
function publishRemote(): void {
  remoteTimer = undefined;
  const st = buildRemote();
  const key = JSON.stringify(st);
  if (key === lastRemote) return;
  lastRemote = key;
  api.lanPublishState(st);
}
function publishSoon(): void {
  if (remoteTimer !== undefined) return;
  remoteTimer = window.setTimeout(publishRemote, 150);
}

api.onRemoteCommand((c: RemoteCommand) => {
  const a = c.args ?? {};
  switch (c.cmd) {
    case 'open': {
      const id = typeof a.testId === 'string' ? a.testId : '';
      // A remote page from an older version sends old ids: the entry, view and params they mean now.
      const ref = resolveRef({ testId: id });
      const t = byId.get(ref.testId);
      if (!t) return;
      if (shootout.runner.state.running) shootout.stop();
      showScreen('test');
      // Only an old id picks a view or settings; a current entry id keeps what was last used.
      const old = ref.testId !== id;
      if (old && ref.view && ref.params) Object.assign(valuesFor(ref.view), ref.params);
      selectTest(t, old ? ref.view : undefined);
      scrollSelectedIntoView();
      void openTest();
      break;
    }
    case 'playlist-start': shootout.start(typeof a.id === 'string' ? a.id : undefined); break;
    case 'playlist-stop': shootout.stop(); break;
    case 'playlist-next': shootout.next(); break;
    case 'quick-answer': if (typeof a.key === 'string') quickCheck.answer(a.key); break;
    default: break;
  }
});

// --- swap displays ---------------------------------------------------------------------------------------------------
const swapBtn = $<HTMLButtonElement>('swap-btn');
let swapState: { block: SwapBlock | null } | null = null;
let swapReported = '';
function swapBlocks(): SwapBlock[] {
  const out: SwapBlock[] = [];
  if (quickCheck.running()) out.push(BLOCKS.quick);
  if (scorecard.powerInProgress()) out.push(BLOCKS.power);
  if (shootout.runner.state.starting) out.push(BLOCKS.countdown);
  if (!fovModal.hidden) out.push(BLOCKS.dialog);
  return out;
}
function reportSwap(): void {
  if (!api.swap) return;
  const s = { target: selectedDisplay, blocks: swapBlocks() };
  const key = JSON.stringify(s);
  if (key === swapReported) return;
  swapReported = key;
  api.swap.report(s);
}
function renderSwap(s: { block: SwapBlock | null }): void {
  swapState = s;
  swapBtn.disabled = !!s.block;
  const why = $('swap-why');
  why.hidden = !s.block;
  why.textContent = s.block?.short ?? '';
  const title = s.block ? `Swap displays is not possible now: ${s.block.reason}` : `Swap the control panel and the test window (${SWAP_SHORTCUT})`;
  $('swap-wrap').title = title;
  swapBtn.title = title;
  publishSoon();
}
let swapNoteTimer: number | undefined;
function swapNote(text: string): void {
  const el = $('swap-note');
  el.textContent = text;
  el.hidden = false;
  window.clearTimeout(swapNoteTimer);
  swapNoteTimer = window.setTimeout(() => { el.hidden = true; }, 4000);
}
function requestSwap(): void {
  reportSwap();
  void api.swap?.request();
}
swapBtn.addEventListener('click', () => { setPopover(false); requestSwap(); });
api.swap?.onStatus(renderSwap);
api.swap?.onNotice(swapNote);
api.swap?.onMoved(({ target }) => {
  selectedDisplay = target;
  if (isOpen) openDisplay = target;
  measured = null;
  void refreshDisplays().then(() => { renderTopbar(); modes.refresh(); reportSwap(); syncTouchpad(); });
});
// The states that block a swap change in several places (timers, dialogs): look a few times a second.
window.setInterval(() => { reportSwap(); syncTouchpad(); }, 250);

// --- start -------------------------------------------------------------------------------------------------------
renderTestList();
listReady = true;
renderStart();
syncView();
void decideView();
void refreshMedia();
void refreshDisplays().then(() => {
  reportSwap();
  // QA capture helpers: ?select=<id> pre-selects a test (?view=<viewId> for a suite), ?popover=display|media opens a popover.
  const sel = urlParams.get('select');
  const ref = sel ? resolveRef({ testId: sel }) : undefined;
  const target = ref ? byId.get(ref.testId) : undefined;
  if (target) {
    const view = entryIdOf(sel!) === sel ? (urlParams.get('view') ?? undefined) : ref!.view;
    selectTest(target, view);
    renderTestList();
    scrollSelectedIntoView();
  }
  // First-run media prompt (public build without a pack). Not in headless QA runs, except the packs QA that tests it (shot fixtures have no prompt).
  if (!urlParams.get('qa') || urlParams.get('qa') === 'packs') void mediaPrompt.maybeShow();
  const pop = urlParams.get('popover');
  if (pop === 'menu' || pop === 'display' || pop === 'media' || pop === 'lan' || pop === 'about') setPopover(true, pop);
  // QA capture helpers (npm run shot): ?screen=shootout|scorecard|quick, ?quickFixture=<json>, ?qa=playlist
  const scr = urlParams.get('screen');
  if (scr === 'shootout' || scr === 'scorecard') showScreen(scr);
  if (scr === 'scorecard') window.setTimeout(() => scorecard.qaSelectFirst(), 300);
  const fx = urlParams.get('quickFixture');
  if (fx) {
    try {
      const f = JSON.parse(fx) as { input: QuickInput; saved?: { dir: string; htmlPath: string; jsonPath: string } | null };
      quickCheck.showFixture(f.input, f.saved ?? null);
    } catch (err) { console.warn('bad quick fixture', err); }
  }
  if (urlParams.get('quickStep')) window.setTimeout(() => quickCheck.qaStart(Number(urlParams.get('quickStep')) || 0), 300);
  if (urlParams.get('plUser')) void shootout.qaSelect(true, urlParams.get('plEdit') === '1');
  if (urlParams.has('screen')) {
    // QA hook used by npm run shot (--screen fov): open the FOV dialog, optionally with a photo (base64 PNG).
    (window as unknown as { __ggxrQa: unknown }).__ggxrQa = {
      fov: async (tab: 'measure' | 'calibrate', b64: string) => {
        if (!b64) { fovDialog.open(tab); return; }
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        await fovDialog.qaLoad(tab, new File([bytes], 'photo.png', { type: 'image/png' }), tab === 'calibrate' ? { name: 'Test camera', squareMm: 33, distanceMm: Number(urlParams.get('dist')) || 400 } : undefined);
      },
    };
  }
  if (urlParams.get('qa') === 'quick') {
    // QA: the guided Quick check with scripted answers (the real flow, offscreen windows).
    const script = ['n', 'y', '4', 'y', '5', 'n', 'n'];
    quickCheck.start();
    let n = 0;
    const iv = window.setInterval(() => {
      if (!quickCheck.running()) { window.clearInterval(iv); return; }
      const ans = quickCheck.remote();
      if (ans && n < script.length) quickCheck.answer(script[n++]);
    }, 1800);
  }
  if (urlParams.get('qa') === 'packs') {
    // QA: drive the real pack manager UI (Media popover buttons) through the real IPC and main-process PackManager.
    window.setTimeout(() => { void runPacksQa(api, { steps: (urlParams.get('steps') ?? '').split(','), pack: urlParams.get('pack') === 'local' || urlParams.get('pack') === 'private' ? 'local' : 'public', openMedia: () => mediaBtn.click() }); }, 800);
  }
  if (urlParams.get('qa') === 'playlist') {
    showScreen('shootout');
    window.setTimeout(() => shootout.qaRun(Number(urlParams.get('stepSec')) || 2, Number(urlParams.get('countdown')) || 1), 600);
  }
  publishSoon();
});
