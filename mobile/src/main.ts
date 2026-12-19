// SPDX-License-Identifier: GPL-3.0-only
// Android entry. Order matters: ./shim installs window.ggxr when it evaluates, before the test host module runs.
import { addOwnFiles, bundledMedia, clearOwnFiles, defaultDescriptor, onPadNav, onShimState, onTestLog, ownMedia, runTest, setDisplayProvider, shimState, stopTest } from './shim';
import { setHintContext, setIdlePadHandler } from '../../core/runner/host';
import { sharedPad } from '../../core/runner/padinput';
import { stepRepeat, testEffects, type RepeatState } from '../../core/runner/gamepad';
import { modePromptPad } from '../../core/runner/modeprompt';
import { adjustControl, moveFocus } from '../../core/ui/padfocus';
import { createPadSettingsView } from '../../core/ui/padsettings';
import { launcherEffects, outputActions, StickSender, stepId } from './launcher-pad';
import type { DisplayDescriptor } from '../../app/shared';
import type { Gesture, MediaItem, ModeResult, TestCategory, TestManifest } from '../../core/types';
import { discoverTests, isSuite, type RegistryEntry } from '../../core/runner/loader';
import { CLASS_LABEL, classOfEntry, defaultDeviceName, deviceKeyOf, entrySummary, newEntryId, type TargetInfo } from '../../core/ui/scorecard';
import { renderParams } from '../../core/ui/params';
import { DisplayModes, isNative, modeLabel, sortModes, type ModesInfo, type NativeDisplay, type NativeMode, type SetModeResult } from './display-modes';
import { KeepOrRevert, mustRevert, KEEP_SECONDS } from './keep-revert';
import { LocalScorecard, powerEnabled, POWER_ON_KEY } from './scores';
import { BatterySampler, Power, toSample } from './power';
import { initPowerSection } from '../../core/ui/power-ui';
import '../../core/ui/power.css';
import { isPowerData, powerNotes } from '../../core/power/data';
import { median } from '../../core/runner/frameclock';
import { SecondScreen, USE_OUTPUT_KEY, type OutputStatus } from './second-screen';
import { encodeMsg, parseFromOutput, stepView, type ToOutput } from './output-protocol';
import { initFovPhone } from './fov-phone';
import { SplMic } from './spl-mic';
import { renderConnect } from './connect';
import { ExtDisplayPanel } from './ext-display';
import { applyLut, CalibrationStore, displayKey, matchMode, TestModeStore } from './calibration';
import type { KeepRevertOutcome } from './keep-revert';

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { cls?: string } = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { cls, ...rest } = props;
  if (cls) el.className = cls;
  Object.assign(el, rest);
  el.append(...kids);
  return el;
}
const button = (text: string, onClick: () => void, cls = 'btn'): HTMLButtonElement => {
  const b = h('button', { type: 'button', cls }, text);
  b.addEventListener('click', onClick);
  return b;
};

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string, ms = 6000): void {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

const ALL = discoverTests();
const BY_ID = new Map<string, RegistryEntry>(ALL.map((e) => [e.manifest.id, e]));

// Per-display test mode and colour calibration (External display tab). Declared early: onShimState fires during start-up.
const calibration = new CalibrationStore(localStorage);
const testModes = new TestModeStore(localStorage);
let localTestId: string | null = null;
const modeApplied = { local: false, output: false };

// ---- display info (native plugin) ------------------------------------------------------------------------------------
let modes: ModesInfo | null = null;
let displays: NativeDisplay[] = [];

function descriptor(): DisplayDescriptor {
  const d = defaultDescriptor();
  const cur = modes?.display.current;
  if (!cur) return d;
  return { ...d, label: modes?.display.name || d.label, pixels: { width: cur.width, height: cur.height }, refreshRate: Math.round(cur.refreshRate) };
}
setDisplayProvider(descriptor);

async function refreshModes(): Promise<void> {
  try { modes = await DisplayModes.getModes(); } catch { modes = null; }
  try { displays = (await DisplayModes.listDisplays()).displays; } catch { displays = []; }
  renderDisplay();
  if (!$('tab-extdisplay').hidden) ext.render();
}

// ---- external display output (SecondScreen plugin) -------------------------------------------------------------------
let out: OutputStatus = { showing: false, displayId: null, display: null, candidates: [], reason: 'status' };
let outReady = false;
let outHz = 0;
let useOutput = true;
try { useOutput = localStorage.getItem(USE_OUTPUT_KEY) !== 'off'; } catch { /* default on */ }

interface OutRun { testId: string; title: string; suite: string[] | null; view?: string; values: Record<string, unknown> }
let outRun: OutRun | null = null;

const outputActive = (): boolean => useOutput && out.showing && outReady;

function sendOut(m: ToOutput): void { void SecondScreen.send({ json: encodeMsg(m) }).catch(() => undefined); }

/** Descriptor of the external display for the output's tests and the scorecard. */
function outDisplayInfo(): { label: string; width: number; height: number; hz: number } | null {
  const d = out.display;
  if (!d) return null;
  return { label: d.name, width: d.current.width, height: d.current.height, hz: d.current.refreshRate };
}

function applyOutStatus(s: OutputStatus): void {
  const wasShowing = out.showing;
  out = s;
  if (!s.showing) {
    outReady = false;
    outHz = 0;
    if (outRun) {
      endOutRun();
      toast('The external display was disconnected, so its test stopped. Tests run on this screen until it is back.');
    }
    $('pgate').hidden = true;
  }
  // Glasses plugged in: put the output on them straight away (unless the user turned that off).
  if (!s.showing && useOutput && s.candidates.length && (s.reason === 'added' || s.reason === 'status')) void showOutput();
  if (s.showing && !wasShowing) toast(`Tests now run on ${s.display?.name ?? 'the external display'}. This screen is the control panel.`);
  renderOutPill();
  renderDisplay();
}

async function showOutput(): Promise<void> {
  try { applyOutStatus(await SecondScreen.show()); } catch (err) { toast(`Could not use the external display: ${String(err instanceof Error ? err.message : err)}`); }
}

function renderOutPill(): void {
  const p = $('out-pill');
  p.hidden = !out.showing;
  p.textContent = out.showing ? `Output: ${out.display?.name ?? 'external display'}${outReady ? '' : ' (starting)'}${useOutput ? '' : ', off'}` : '';
}

void SecondScreen.addListener('outputState', (s) => applyOutStatus(s)).catch(() => undefined);
void SecondScreen.addListener('outputMessage', ({ json }) => {
  const m = parseFromOutput(json);
  if (!m) return;
  switch (m.t) {
    case 'ready': outReady = true; renderOutPill(); renderDisplay(); break;
    case 'state': if (!m.running && outRun) endOutRun(); break;
    case 'log': if (outRun) scores.push(m.event, m.data, m.testId ?? undefined); break;
    case 'hz': outHz = m.hz; if (outRun) renderControl(); break;
    case 'gate': $('pgate').hidden = !m.shown; break;
    case 'view': if (outRun) { outRun.view = m.view; outRun.values = {}; renderControl(); } break;
    case 'param': if (outRun) { outRun.values[m.key] = m.value; renderControl(); } break;
  }
}).catch(() => undefined);

function startOutRun(id: string, params: Record<string, unknown> = {}, view?: string): void {
  const e = BY_ID.get(id);
  if (!e) return;
  scoreTarget = 'output';
  const display = outDisplayInfo();
  outRun = { testId: id, title: e.manifest.title, suite: isSuite(e) ? [...(e.manifest.views ?? [])] : null, ...(view ? { view } : {}), values: { ...params } };
  if (outRun.suite && !outRun.view) outRun.view = outRun.suite[0];
  sendOut({ t: 'cal', lut: out.display ? calibration.lutFor(displayKey(out.display), isHdrTest(id)) : null });
  sendOut({ t: 'run', testId: id, params, ...(view ? { view } : {}), ...(display ? { display } : {}) });
  void applyTestMode('output');
  renderControl();
}

function endOutRun(): void {
  if (outRun) void releaseTestMode('output');
  outRun = null;
  scores.flush();
  $('control').hidden = true;
  $('pgate').hidden = true;
}

/** The manifest whose params the control panel shows: the current view of a suite, else the test itself. */
function controlManifest(r: OutRun): TestManifest | undefined {
  return (r.suite && r.view ? BY_ID.get(r.view) : BY_ID.get(r.testId))?.manifest;
}

function renderControl(): void {
  const r = outRun;
  $('control').hidden = !r;
  if (!r) return;
  const m = controlManifest(r);
  $('ctl-title').textContent = r.suite && m ? `${r.title}: ${m.title}` : r.title;
  $('ctl-sub').textContent = `On ${out.display?.name ?? 'the external display'}${out.display ? `, ${modeLabel(out.display.current)}` : ''}${outHz > 0 ? `, measured ${outHz} Hz` : ''}`;
  const views = $('ctl-views');
  views.replaceChildren();
  if (r.suite) {
    views.append(button('Previous view', () => { const v = stepView(r.suite ?? [], r.view, -1); if (v) sendOut({ t: 'view', view: v }); }, 'btn alt'));
    for (const id of r.suite) {
      const vm = BY_ID.get(id)?.manifest;
      views.append(button(vm?.title ?? id, () => sendOut({ t: 'view', view: id }), `tile chip${id === r.view ? ' cur' : ''}`));
    }
    views.append(button('Next view', () => { const v = stepView(r.suite ?? [], r.view, 1); if (v) sendOut({ t: 'view', view: v }); }, 'btn alt'));
  }
  const pbox = $('ctl-params');
  const specs = m?.params ?? [];
  if (specs.length) {
    renderParams(pbox, specs, r.values, (k, v) => sendOut({ t: 'params', params: { [k]: v } }));
    pbox.prepend(h('h2', {}, 'Settings'));
  } else pbox.replaceChildren();
}
const gesture = (g: Gesture) => (): void => sendOut({ t: 'gesture', gesture: g });
$('ctl-prev').addEventListener('click', gesture('swipe-right'));
$('ctl-next').addEventListener('click', gesture('swipe-left'));
$('ctl-tap').addEventListener('click', gesture('tap'));
$('ctl-stop').addEventListener('click', () => { sendOut({ t: 'stop' }); endOutRun(); });
$('pgate-continue').addEventListener('click', () => { $('pgate').hidden = true; sendOut({ t: 'gate', ok: true }); });
$('pgate-cancel').addEventListener('click', () => { $('pgate').hidden = true; sendOut({ t: 'gate', ok: false }); });

// ---- scorecard -------------------------------------------------------------------------------------------------------
/** Which display a score belongs to: the one the test ran on (this screen or the external display). */
let scoreTarget: 'local' | 'output' = 'local';
function localTarget(): TargetInfo {
  const d = descriptor();
  return { label: d.label, pixels: d.pixels, name: modes?.display.name ? `${modes.display.name} (Android)` : 'This device (Android)' };
}
function outputTarget(): TargetInfo { return out.display ? externalTarget(out.display) : localTarget(); }
function externalTarget(d: NativeDisplay): TargetInfo {
  // Largest mode, not the current one, so a mode change does not start a new device card.
  const big = sortModes(d.modes)[0] ?? d.current;
  return { label: d.name, pixels: { width: big.width, height: big.height }, name: `${d.name} (external display)` };
}
const scores = new LocalScorecard(localStorage, () => (scoreTarget === 'output' ? outputTarget() : localTarget()), () => powerEnabled(localStorage));
onTestLog((event, data, testId) => { if (!outRun) scores.push(event, data, testId ?? undefined); });
scores.onChange(() => renderScores());

// ---- estimated power (off by default; core/ui/power-ui.ts) ---------------------------------------------------------------
const PATTERN_COLOUR = '#808080';
const sampler = new BatterySampler();
let powerTarget = '';
/** Displays seen, so a result can still be filed after the glasses were unplugged. */
const seenTargets = new Map<string, TargetInfo>();
const targetOfDisplay = (d: NativeDisplay): TargetInfo => (d.displayId === (modes?.display.displayId ?? 0) ? localTarget() : externalTarget(d));
function powerTargets(): { key: string; name: string; target: TargetInfo }[] {
  const out2: { key: string; name: string; target: TargetInfo }[] = [];
  for (const t of displays.length ? displays.map(targetOfDisplay) : [localTarget()]) {
    const key = deviceKeyOf(t);
    if (!out2.some((x) => x.key === key)) out2.push({ key, name: scores.all().find((c) => c.deviceKey === key)?.deviceName ?? defaultDeviceName(t), target: t });
  }
  return out2;
}
let patternNote: string[] = [];
let patternOnOutput = false;
const power = initPowerSection({
  platform: 'android',
  pattern: 'Mid grey, full screen',
  check: async () => ({ reading: toSample(await Power.readBattery(), Date.now()).battery }),
  async start(step, onSample, onStop) {
    // The output page opens by itself when glasses are plugged in; it must be ready, or the two steps show different pictures.
    if (useOutput && out.showing && !outReady) return 'The external display is still starting. Wait a moment, then start again.';
    patternNote = step === 2 && !outputActive() ? ['The pattern could not be shown on the glasses by the app'] : [];
    patternOnOutput = outputActive();
    $('pwpattern').hidden = false;
    if (patternOnOutput) {
      const display = outDisplayInfo();
      sendOut({ t: 'cal', lut: null });
      sendOut({ t: 'run', testId: 'solid-color', params: { color: PATTERN_COLOUR }, ...(display ? { display } : {}) });
    }
    stopPattern = () => onStop('cancel');
    sampler.start(onSample, () => onStop('ended'));
    return null;
  },
  async stop() {
    sampler.stop();
    stopPattern = null;
    $('pwpattern').hidden = true;
    if (patternOnOutput) sendOut({ t: 'stop' });
    patternOnOutput = false;
  },
  refreshDisplays: refreshModes,
  displays: () => displays.map((d) => {
    seenTargets.set(String(d.displayId), targetOfDisplay(d));
    return { id: String(d.displayId), name: d.name, mode: `${d.current.width}x${d.current.height}@${Math.round(d.current.refreshRate)}` };
  }),
  warnings: () => patternNote,
  save(data, display) {
    const t = (display ? seenTargets.get(display.id) : undefined) ?? powerTargets().find((x) => x.key === powerTarget)?.target ?? localTarget();
    scores.fileTo(t, { id: newEntryId(), at: new Date().toISOString(), kind: 'power', data: { ...data } });
    toast(`Saved to ${defaultDeviceName(t)}`, 3000);
  },
});
let stopPattern: (() => void) | null = null;
$('pwpattern-stop').addEventListener('click', () => stopPattern?.());

function setPowerOn(on: boolean): void {
  if (!on) power.reset();
  try { localStorage.setItem(POWER_ON_KEY, on ? 'on' : 'off'); } catch { /* stays as it was */ }
  scores.reload();
}

/** The toggle and, while it is on, the section with the device its results go to. */
function powerBlock(): HTMLElement[] {
  const on = powerEnabled(localStorage);
  const c = h('input', { type: 'checkbox', checked: on, id: 'pw-on' });
  c.addEventListener('change', () => setPowerOn(c.checked));
  const label = h('label', { cls: 'check' }, c, 'Estimated power');
  if (!on) return [label];
  const list = powerTargets();
  if (!list.some((x) => x.key === powerTarget)) powerTarget = list[0]?.key ?? '';
  const sel = h('select', { id: 'pw-target' });
  for (const x of list) sel.append(h('option', { value: x.key }, x.name));
  sel.value = powerTarget;
  sel.addEventListener('change', () => { powerTarget = sel.value; });
  return [label, h('label', { cls: 'fld' }, h('span', { cls: 'fld-l' }, 'Save device power and meter readings to'), sel), power.el];
}

// ---- launcher / running state ----------------------------------------------------------------------------------------
const launcher = $('launcher');
let audioUnlocked = false;
function unlockAudio(): void {
  if (audioUnlocked) return;
  audioUnlocked = true;
  try { const ac = new AudioContext(); void ac.resume().then(() => ac.close()); } catch { /* no audio */ }
}

onShimState((s) => {
  launcher.hidden = s.running;
  if (!s.running) {
    scores.flush();
    applyLut($('stage'), null);
    void releaseTestMode('local');
  }
});

/** Tests go to the external display when one is in use; otherwise they run on this screen (glasses then mirror it).
 *  `where` forces one of them (the calibration preview). */
function startTest(id: string, where?: 'local' | 'output'): void {
  unlockAudio();
  if (where === 'output' || (where !== 'local' && outputActive())) { startOutRun(id); return; }
  scoreTarget = 'local';
  localTestId = id;
  applyLut($('stage'), modes ? calibration.lutFor(displayKey(modes.display), isHdrTest(id)) : null);
  runTest(id);
  void applyTestMode('local');
}

// ---- per-display test mode and calibration (External display tab) -----------------------------------------------------

function isHdrTest(id: string): boolean {
  const m = BY_ID.get(id)?.manifest;
  return !!m && (m.category === 'hdr' || !!m.needs?.includes('hdr'));
}

/** While a test shows, ask for the display's saved test mode (per window; Android drops it when the app closes). */
async function applyTestMode(where: 'local' | 'output'): Promise<void> {
  const d = where === 'local' ? modes?.display : out.display;
  if (!d) return;
  const want = testModes.get(displayKey(d));
  const m = want ? matchMode(d.modes, want) : null;
  if (!m || m.modeId === d.current.modeId) return;
  try {
    await (where === 'local' ? DisplayModes.setMode({ modeId: m.modeId }) : SecondScreen.setMode({ modeId: m.modeId }));
    modeApplied[where] = true;
  } catch { /* the display refused: the test runs in the current mode */ }
}

async function releaseTestMode(where: 'local' | 'output'): Promise<void> {
  if (!modeApplied[where]) return;
  modeApplied[where] = false;
  try { await (where === 'local' ? DisplayModes.revertMode() : SecondScreen.revertMode()); } catch { /* unplugged */ }
}

function calibrationChanged(): void {
  if (shimState().running && localTestId && modes) applyLut($('stage'), calibration.lutFor(displayKey(modes.display), isHdrTest(localTestId)));
  if (outRun && out.display) sendOut({ t: 'cal', lut: calibration.lutFor(displayKey(out.display), isHdrTest(outRun.testId)) });
}

const PREVIEW_TESTS = ['gradients', 'gamma-check', 'near-black-white'];

// Android back button (MainActivity calls this; false = let Android close the app).
(window as unknown as { __ggxrBack?: () => boolean }).__ggxrBack = () => {
  if (power.running()) { power.cancel(); return true; }
  if (keepRun) { keepRun.revertNow(); return true; }
  if (!$('pgate').hidden) { $('pgate-cancel').click(); return true; }
  if (outRun) { sendOut({ t: 'stop' }); endOutRun(); return true; }
  if (shimState().running) { stopTest(); return true; }
  if (!$('fovmodal').hidden) { fov.close(); return true; }
  const cur = document.querySelector('#tabs button.on') as HTMLButtonElement | null;
  if (cur && cur.dataset.tab !== 'tests') { showTab('tests'); return true; }
  return false;
};

// ---- tabs ------------------------------------------------------------------------------------------------------------
let extOpen = false;
function showTab(name: string): void {
  if (extOpen && name !== 'extdisplay') { extOpen = false; ext.close(); }
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('#tabs button'))) b.classList.toggle('on', b.dataset.tab === name);
  for (const s of Array.from(document.querySelectorAll<HTMLElement>('#launcher main section'))) s.hidden = s.id !== `tab-${name}`;
  if (name === 'controller') padView.render();
  if (name === 'display') void refreshModes();
  if (name === 'scores') renderScores(); // displays connected since
  if (name === 'extdisplay' && !extOpen) { extOpen = true; void refreshModes().then(() => ext.open()); }
  if (name === 'measure') renderMeasure(); // picks up an external display connected since; restarts the meter
  else spl?.stop();
}
for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('#tabs button'))) b.addEventListener('click', () => showTab(b.dataset.tab ?? 'tests'));

// ---- controller (Android handhelds, BT pads): launcher navigation, control panel, remap tab -----------------------------------
const padView = createPadSettingsView(sharedPad(), $('tab-controller'));
const TAB_ORDER = (): string[] => Array.from(document.querySelectorAll<HTMLButtonElement>('#tabs button')).map((b) => b.dataset.tab ?? 'tests');
/** Every test in the order of the Tests tab (suites first, then by category): what LB / RB step through. */
function orderedTestIds(): string[] {
  const reg = ALL.filter((e) => !e.hidden && e.manifest.id !== 'sync-slate');
  return [...reg.filter(isSuite), ...CAT_ORDER.flatMap((c) => reg.filter((e) => !isSuite(e) && e.manifest.category === c))].map((e) => e.manifest.id);
}
const stick = new StickSender();
let lsY: RepeatState | null = null;
const outIsMedia = (): boolean => !!outRun && BY_ID.get(outRun.testId)?.manifest.category === 'media';
setHintContext(() => (outRun ? (outIsMedia() ? 'media' : 'test') : 'launcher'));

function stepOutTest(delta: -1 | 1): void {
  const next = stepId(orderedTestIds(), outRun?.testId, delta);
  if (next) startOutRun(next);
}

/** Controller frames while no test runs on this screen: the launcher, a dialog, or a test on the external display. */
setIdlePadHandler({
  sticksAsDirs: () => !outIsMedia(),
  frame(f, t) {
    const acts = f.actions;
    if (power.running()) { if (acts.includes('b') || acts.includes('close')) power.cancel(); return; } // the pattern covers the launcher
    // Dialogs first. The keep-or-revert dialog answers with A / B; the flash gate can only be cancelled (never passed) here.
    if (keepRun) { for (const a of modePromptPad(acts)) { if (a === 'keep') keepRun.keep(); else keepRun?.revertNow(); } return; }
    if (!$('pgate').hidden) { if (acts.includes('b') || acts.includes('close')) $('pgate-cancel').click(); return; }
    if (!$('fovmodal').hidden) { if (acts.includes('b') || acts.includes('close')) fov.close(); return; }
    if (outRun) {
      const msg = stick.next(f.analog, t);
      if (msg) sendOut(msg);
      const st = outRun;
      for (const a of outputActions(testEffects(acts, false), { suite: st.suite, view: st.view, stepView })) {
        if (a.kind === 'send') sendOut(a.msg);
        else if (a.kind === 'stop') { sendOut({ t: 'stop' }); endOutRun(); }
        else stepOutTest(a.delta);
      }
      return;
    }
    // Launcher
    const y = stepRepeat(lsY, -f.analog.ry, t); lsY = y.state;
    if (y.steps !== 0 && document.activeElement instanceof HTMLElement) adjustControl(document.activeElement, y.steps);
    for (const fx of launcherEffects(acts)) {
      switch (fx.kind) {
        case 'focus': moveFocus($('launcher'), fx.dir); break;
        case 'activate': { const el = document.activeElement; if (el instanceof HTMLElement && $('launcher').contains(el)) el.click(); else moveFocus($('launcher'), 'down'); break; }
        case 'tab': {
          const tabs = TAB_ORDER();
          const cur = document.querySelector<HTMLButtonElement>('#tabs button.on')?.dataset.tab ?? 'tests';
          const n = stepId(tabs, cur, fx.delta);
          if (n) showTab(n);
          break;
        }
        case 'goto': showTab(fx.tab); break;
      }
    }
  },
});
// Test on this screen: Start / LB / RB reach the launcher through the host's padNav (see shim.ts).
onPadNav((delta) => {
  if (!shimState().running) return;
  if (delta === 0) { stopTest(); return; }
  const next = stepId(orderedTestIds(), localTestId, delta);
  if (next) startTest(next, 'local');
});

// ---- Tests tab -------------------------------------------------------------------------------------------------------
const CAT_LABEL: Record<TestCategory, string> = { pixel: 'Pixels', clarity: 'Clarity', motion: 'Motion', color: 'Colour', hdr: 'HDR', optics: 'Optics', audio: 'Audio', media: 'Media' };
const CAT_ORDER: TestCategory[] = ['pixel', 'clarity', 'color', 'motion', 'optics', 'hdr', 'media', 'audio'];

function renderTests(): void {
  const root = $('tab-tests');
  root.replaceChildren();
  const reg = ALL.filter((e) => !e.hidden && e.manifest.id !== 'sync-slate');
  const suites = reg.filter(isSuite);
  if (suites.length) {
    root.append(h('h2', {}, 'Suites'));
    const g = h('div', { cls: 'grid' });
    for (const e of suites) g.append(tile(e.manifest.id, e.manifest.title, `${e.manifest.views?.length ?? 0} views, Tab or swipe to switch`));
    root.append(g);
  }
  for (const cat of CAT_ORDER) {
    const list = reg.filter((e) => !isSuite(e) && e.manifest.category === cat);
    if (!list.length) continue;
    root.append(h('h2', {}, CAT_LABEL[cat]));
    const g = h('div', { cls: 'grid' });
    for (const e of list) {
      const notes: string[] = [];
      if (e.manifest.needs?.includes('flash')) notes.push('flashing, warning first');
      if (e.manifest.needs?.includes('pack')) notes.push('uses media');
      g.append(tile(e.manifest.id, e.manifest.title, notes.join(', ')));
    }
    root.append(g);
  }
  root.append(h('p', { cls: 'm' }, 'Back, Esc, or a two-finger long-press stops a test. Swipe left or right for the next or previous view. With glasses or a monitor on USB-C, tests run there and this screen becomes the control panel.'));
}

function tile(id: string, title: string, note: string): HTMLButtonElement {
  const b = h('button', { type: 'button', cls: 'tile' }, title);
  if (note) b.append(h('small', {}, note));
  b.addEventListener('click', () => startTest(id));
  return b;
}

// ---- Display tab -----------------------------------------------------------------------------------------------------
let keepRun: KeepOrRevert | null = null;

interface ModeSwitcher { setMode(o: { modeId: number }): Promise<SetModeResult>; revertMode(): Promise<SetModeResult> }

function modeGrid(d: NativeDisplay, sw: ModeSwitcher, measure: boolean): HTMLElement {
  const g = h('div', { cls: 'grid' });
  for (const m of sortModes(d.modes)) {
    const isCur = m.modeId === d.current.modeId;
    const b = h('button', { type: 'button', cls: `tile mode${isCur ? ' cur' : ''}` }, modeLabel(m));
    b.append(h('small', {}, `mode ${m.modeId}${isCur ? ', current' : ''}${m.alternativeRefreshRates?.length ? `, seamless: ${m.alternativeRefreshRates.map((r) => r.toFixed(0)).join('/')} Hz` : ''}`));
    b.addEventListener('click', () => { void trySwitch(d.current, m, sw, measure); });
    g.append(b);
  }
  return g;
}

function renderDisplay(): void {
  const root = $('tab-display');
  root.replaceChildren();
  if (!isNative()) root.append(h('p', { cls: 'na' }, 'Display modes need the Android app; this is a browser preview.'));
  const d = modes?.display;
  root.append(h('h2', {}, 'This screen'));
  const t = h('table', { cls: 'kv' });
  const row = (tbl: HTMLTableElement, k: string, v: string): void => { tbl.append(h('tr', {}, h('td', {}, k), h('td', {}, v))); };
  if (d) {
    row(t, 'Display', `${d.name} (id ${d.displayId})`);
    row(t, 'Current mode', modeLabel(d.current));
    row(t, 'Measured', shimState().hz > 0 ? `${shimState().hz} Hz (last test)` : 'run Refresh-rate meter');
    row(t, 'HDR', d.hdrTypes.length ? d.hdrTypes.join(', ') : 'none reported');
    row(t, 'Wide colour gamut', d.wideColorGamut ? 'yes' : 'no');
    if (modes) row(t, 'Preferred mode id', `${modes.preferredModeId} (0 = system default)`);
  }
  row(t, 'Display identity (EDID)', d?.product ? [d.product.manufacturerPnpId, d.product.name].filter(Boolean).join(' ') || 'reported, no name' : 'see External display (Android 12+)');
  root.append(t);

  if (d && isNative()) {
    root.append(h('h2', {}, `Modes (${d.modes.length})`));
    root.append(h('p', { cls: 'm' }, `Tap a mode to switch this app's window to it. You get ${KEEP_SECONDS} s to keep it; no answer switches back. The mode only applies while the app is open.`));
    root.append(modeGrid(d, DisplayModes, true));
    root.append(h('div', { cls: 'row' }, button('Back to the default mode', () => { void DisplayModes.revertMode().then(refreshModes); }, 'btn alt')));
  }

  // External display (USB-C glasses or a monitor) used as the test output.
  root.append(h('h2', {}, 'External display'));
  const toggle = h('input', { type: 'checkbox', checked: useOutput });
  toggle.addEventListener('change', () => {
    useOutput = toggle.checked;
    try { localStorage.setItem(USE_OUTPUT_KEY, useOutput ? 'on' : 'off'); } catch { /* session only */ }
    if (useOutput && !out.showing && out.candidates.length) void showOutput();
    if (!useOutput && out.showing) { if (outRun) { sendOut({ t: 'stop' }); endOutRun(); } void SecondScreen.hide().then(applyOutStatus); }
    renderOutPill();
  });
  root.append(h('label', { cls: 'check' }, toggle, 'Run tests on the external display when one is connected'));
  const x = out.display;
  if (out.showing && x) {
    const tx = h('table', { cls: 'kv' });
    row(tx, 'Display', `${x.name} (id ${x.displayId})`);
    row(tx, 'Current mode', modeLabel(x.current));
    row(tx, 'Refresh rate', `${x.current.refreshRate.toFixed(2)} Hz reported${outHz > 0 ? `, ${outHz} Hz measured in the last test` : ''}`);
    row(tx, 'HDR', x.hdrTypes.length ? x.hdrTypes.join(', ') : 'none reported');
    row(tx, 'Wide colour gamut', x.wideColorGamut ? 'yes' : 'no');
    row(tx, 'Output', outReady ? 'ready: tests run here' : 'starting');
    root.append(tx);
    if (x.modes.length > 1) {
      root.append(h('p', { cls: 'm' }, `Modes this display offers (${x.modes.length}). Tap one to ask Android for it on the output window, with the same ${KEEP_SECONDS} s keep-or-revert. Many glasses offer only one mode here.`));
      root.append(modeGrid(x, SecondScreen, false));
      root.append(h('div', { cls: 'row' }, button('Back to its default mode', () => { void SecondScreen.revertMode().then(() => SecondScreen.status()).then(applyOutStatus); }, 'btn alt')));
    }
  } else if (out.candidates.length) {
    root.append(h('p', { cls: 'm' }, `${out.candidates.map((c) => `${c.name} (${modeLabel(c.current)})`).join(', ')} connected but not in use.`));
    if (useOutput) root.append(h('div', { cls: 'row' }, button('Use it for tests', () => { void showOutput(); })));
  } else {
    root.append(h('p', { cls: 'na' }, 'No external display. Plug in USB-C glasses or a monitor (the phone must support video over USB-C). Without one, tests run on this screen and anything connected mirrors it.'));
  }

  root.append(h('h2', {}, 'Connected displays'));
  if (!displays.length) root.append(h('p', { cls: 'na' }, 'None reported.'));
  const ul = h('ul', { cls: 'entries' });
  for (const y of displays) {
    const tags = [y.isActivityDisplay ? 'this app' : '', y.isDefault ? 'built-in' : 'external', y.isPresentation ? 'presentation' : '', y.displayId === out.displayId ? 'test output' : '', y.state].filter(Boolean).join(', ');
    ul.append(h('li', {}, h('span', { cls: 's' }, `${y.name}: ${modeLabel(y.current)}, ${y.modes.length} modes`), h('span', { cls: 't' }, tags)));
  }
  root.append(ul);
  root.append(h('p', { cls: 'm' }, 'Some phones (Samsung DeX, Motorola Ready For, Android desktop mode) take an external display over for their own desktop. Turn that off to use the display for tests.'));
}

/** The 15 s keep-or-revert dialog (always on this phone's screen). No answer resolves 'reverted'. */
async function keepDialog(title: string, detail: string, note: string, measure: boolean): Promise<{ outcome: KeepRevertOutcome; measuredHz?: number }> {
  if (keepRun) return { outcome: 'cancelled' };
  const dlg = $('keep');
  $('keep-title').textContent = title;
  $('keep-mode').textContent = detail;
  $('keep-note').textContent = note;
  dlg.hidden = false;
  keepRun = new KeepOrRevert({ setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (x) => clearTimeout(x as ReturnType<typeof setTimeout>), onTick: (s) => { $('keep-left').textContent = String(s); } });
  // Measure the real frame rate while the dialog is up (rAF intervals, median), so the entry says what the panel did.
  // Only for this screen: the dialog is drawn here, not on the external display.
  const dts: number[] = [];
  let last = -1;
  let measuring = measure;
  const tick = (t: number): void => { if (last >= 0) dts.push(t - last); last = t; if (measuring) requestAnimationFrame(tick); };
  if (measure) requestAnimationFrame(tick);
  const outcome = await keepRun.result;
  measuring = false;
  keepRun = null;
  dlg.hidden = true;
  const measuredHz = dts.length >= 30 ? Math.round(10000 / median(dts.slice(10))) / 10 : undefined;
  return { outcome, ...(measuredHz ? { measuredHz } : {}) };
}

async function trySwitch(from: NativeMode, to: NativeMode, sw: ModeSwitcher, measure: boolean): Promise<KeepRevertOutcome | null> {
  if (keepRun) return null;
  if (to.modeId === from.modeId) return 'kept';
  let res;
  try { res = await sw.setMode({ modeId: to.modeId }); } catch (err) { toast(`Could not switch: ${String(err instanceof Error ? err.message : err)}`); return null; }
  const { outcome, measuredHz } = await keepDialog('Keep this display mode?', `${modeLabel(from)}  to  ${modeLabel(res.current)}`, 'No answer puts the old mode back.', measure);
  if (mustRevert(outcome)) { try { await sw.revertMode(); } catch { /* the window is gone or the display unplugged */ } }
  const result: ModeResult = {
    from: { w: from.width, h: from.height, hz: from.refreshRate },
    to: { w: res.current.width, h: res.current.height, hz: res.current.refreshRate },
    kept: outcome === 'kept',
    ...(measuredHz ? { measuredHz } : {}),
  };
  scoreTarget = measure ? 'local' : 'output';
  scores.push('score:mode', { ...result, platform: 'android', outcome });
  if (!measure) { try { applyOutStatus(await SecondScreen.status()); } catch { /* unplugged */ } }
  await refreshModes();
  return outcome;
}
$('keep-yes').addEventListener('click', () => keepRun?.keep());
$('keep-no').addEventListener('click', () => keepRun?.revertNow());

// ---- Measure tab -----------------------------------------------------------------------------------------------------
let measureTarget: 'output' | 'local' = 'output';

function measureDescriptor(): DisplayDescriptor {
  const x = out.display;
  if (measureTarget === 'output' && x) {
    return { ...defaultDescriptor(), id: x.displayId, label: x.name, pixels: { width: x.current.width, height: x.current.height }, refreshRate: Math.round(x.current.refreshRate), internal: false, primary: false };
  }
  return { ...descriptor(), id: 0 };
}

const fov = initFovPhone({
  modal: $('fovmodal'),
  body: $('fov-body'),
  target: measureDescriptor,
  file: (entry) => { scoreTarget = measureTarget === 'output' && out.display ? 'output' : 'local'; scores.file(entry); },
  onSaved: () => toast('Saved to the scorecard.'),
});
$('fov-close').addEventListener('click', () => fov.close());

let spl: SplMic | null = null;

function renderMeasure(): void {
  const root = $('tab-measure');
  root.replaceChildren();
  root.append(h('h2', {}, 'Field of view from a photo (method B)'));
  root.append(h('p', { cls: 'm' }, 'This phone is the camera. Once per phone camera, photograph the calibration board on any screen from a known distance. Then show the corner markers on the glasses, put the phone camera where your eye goes, and take one photo. The result is saved to the scorecard as a measured FOV.'));
  const sel = h('select');
  sel.append(h('option', { value: 'output' }, out.display ? `External display: ${out.display.name}` : 'External display (not connected)'), h('option', { value: 'local' }, 'Other screen (enter its size in the tool)'));
  sel.value = out.display ? measureTarget : 'local';
  measureTarget = sel.value as 'output' | 'local';
  sel.addEventListener('change', () => { measureTarget = sel.value as 'output' | 'local'; });
  const l = h('label', { cls: 'fld' }, h('span', { cls: 'fld-l' }, 'Screen being measured'), sel);
  root.append(h('div', { cls: 'fov-form' }, l));
  const r = h('div', { cls: 'row' });
  r.append(button('Calibrate the camera', () => fov.open('calibrate'), 'btn alt'), button('Measure the FOV', () => fov.open('measure')));
  root.append(r);
  if (outputActive()) {
    root.append(h('div', { cls: 'row' },
      button('Show the markers on the external display', () => startOutRun('fov-camera', { view: 'measure' }), 'btn alt'),
      button('Show the calibration board', () => startOutRun('fov-camera', { view: 'board' }), 'btn alt')));
  } else {
    root.append(h('p', { cls: 'na' }, 'Show the FOV (camera) test on the glasses from the PC app, or connect the glasses to this phone and start it here.'));
  }

  root.append(h('h2', {}, 'Speaker loudness with this phone\'s microphone'));
  spl?.stop();
  spl = new SplMic({
    deviceName: () => (out.display ? out.display.name : localTarget().name ?? 'This device'),
    push: (event, data) => { scoreTarget = out.display ? 'output' : 'local'; scores.push(event, data, 'spl-log'); scores.flush(); },
  });
  root.append(spl.root);
}

// ---- Scorecard tab ---------------------------------------------------------------------------------------------------
function renderScores(): void {
  const root = $('tab-scores');
  const act = document.activeElement;
  const focusId = act instanceof HTMLElement && root.contains(act) ? act.id : '';
  root.replaceChildren(...powerBlock());
  const cards = scores.all();
  if (!cards.some((c) => c.entries.length)) root.append(h('p', { cls: 'm' }, 'No results yet. Tests that measure something (refresh rate, FOV, SPL, mode changes) file their results here.'));
  for (const c of cards) {
    root.append(h('h2', {}, `${c.deviceName} (${c.entries.length})`));
    const ul = h('ul', { cls: 'entries' });
    for (const e of [...c.entries].reverse()) {
      const del = h('button', { type: 'button' }, 'Delete');
      del.addEventListener('click', () => scores.remove(c.deviceKey, e.id));
      const extra = e.kind === 'spl' && e.data.source === 'phone-mic' ? (e.data.calibrated === true ? ', phone mic (calibrated)' : ', phone mic (uncalibrated)') : '';
      ul.append(h('li', {}, h('span', { cls: 't' }, e.at.slice(0, 16).replace('T', ' ')), h('span', { cls: 's' }, entrySummary(e) + extra), h('span', { cls: `val-class ${classOfEntry(e)}` }, CLASS_LABEL[classOfEntry(e)]), del));
    }
    root.append(ul);
  }
  for (const n of powerNotes(cards.flatMap((c) => c.entries.flatMap((e) => (e.kind === 'power' && isPowerData(e.data) ? [e.data] : []))))) root.append(h('p', { cls: 'm' }, n));
  root.append(h('h2', {}, 'Export'));
  const out2 = h('textarea', { cls: 'out', readOnly: true });
  const note = h('p', { cls: 'm' }, 'The JSON matches the desktop scorecard, so it can be imported there.');
  const show = (text: string): void => {
    out2.value = text;
    void navigator.clipboard?.writeText(text).then(() => { note.textContent = 'Copied. Paste it into a file, or import the JSON in the desktop app\'s Scorecard.'; }, () => { note.textContent = 'Select the text below and copy it.'; });
  };
  root.append(h('div', { cls: 'row' },
    button('Copy JSON', () => show(scores.toJson())),
    button('Copy CSV (devices)', () => show(scores.toCsv('devices')), 'btn alt'),
    button('Copy CSV (entries)', () => show(scores.toCsv('entries')), 'btn alt')), note, out2);
  if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
}

// ---- Media tab -------------------------------------------------------------------------------------------------------
async function renderMedia(): Promise<void> {
  const root = $('tab-media');
  root.replaceChildren();
  const items = await bundledMedia();
  root.append(h('h2', {}, `Built in (${items.length})`));
  root.append(h('p', { cls: 'm' }, 'A small public set: HDR patterns, cadence clips, audio signals and short music. The full public pack is too big for the APK.'));
  root.append(mediaList(items));
  root.append(h('h2', {}, `Your files (${ownMedia().length})`));
  root.append(h('p', { cls: 'm' }, 'Pick videos, music or images on this device. They play in place and are never copied or uploaded. They play on this screen only, not on an external display.'));
  const input = h('input', { type: 'file', multiple: true, accept: 'video/*,audio/*,image/*' });
  input.style.display = 'none';
  input.addEventListener('change', () => { if (input.files) addOwnFiles(input.files); void renderMedia(); });
  root.append(input, h('div', { cls: 'row' }, button('Add files', () => input.click()), button('Clear', () => { clearOwnFiles(); void renderMedia(); }, 'btn alt')));
  root.append(mediaList(ownMedia()));
}

function mediaList(items: readonly MediaItem[]): HTMLElement {
  const ul = h('ul', { cls: 'entries' });
  for (const it of items) ul.append(h('li', {}, h('span', { cls: 't' }, it.kind), h('span', { cls: 's' }, it.title + (it.attribution ? `. ${it.attribution}` : ''))));
  return ul;
}

// ---- About tab -------------------------------------------------------------------------------------------------------
function renderAbout(): void {
  const root = $('tab-about');
  root.replaceChildren(
    h('h2', {}, 'GGXR Test Kit for Android (preview)'),
    h('p', { cls: 'm' }, 'The same test patterns, motion, media and audio tests as the desktop app, in landscape with the screen kept on. With USB-C glasses or a monitor connected, tests run full screen on it and this screen is the control panel.'),
    h('h2', {}, 'Permissions'),
    h('p', { cls: 'm' }, 'Camera: only when you take a FOV photo or scan a QR code. Microphone: only when you start the loudness meter. Network: only for Connect to PC, on your local network, and for the display helper, which connects to this phone itself (127.0.0.1) through Wireless debugging.'),
    h('h2', {}, 'Not available on Android'),
    h('ul', { cls: 'entries' },
      h('li', {}, h('span', { cls: 's' }, 'Full EDID (primaries, reported size). Maker, model and year show in External display on Android 12 and newer.')),
      h('li', {}, h('span', { cls: 's' }, 'Quick check, playlists, being a LAN sync host, pack downloads and app updates (desktop panel features)'))),
  );
}

// ---- External display tab ----------------------------------------------------------------------------------------------
const ext = new ExtDisplayPanel($('tab-extdisplay'), {
  displays: () => displays,
  activityId: () => modes?.display.displayId ?? null,
  outputId: () => (out.showing ? out.displayId : null),
  trialAppMode: async (d, m) => {
    if (modes && d.displayId === modes.display.displayId) return (await trySwitch(d.current, m, DisplayModes, true)) === 'kept';
    if (out.showing && d.displayId === out.displayId) return (await trySwitch(d.current, m, SecondScreen, false)) === 'kept';
    toast('The app can ask for a mode only on a display it draws on.');
    return false;
  },
  confirmKeep: async (text) => (await keepDialog('Keep this change?', text, 'No answer puts the old value back. If a display went dark, use this screen.', false)).outcome,
  preview: (d) => {
    const id = PREVIEW_TESTS.find((t) => BY_ID.has(t));
    if (!id) { toast('No preview pattern in this build.'); return; }
    if (out.showing && outReady && d.displayId === out.displayId) startTest(id, 'output');
    else if (modes && d.displayId === modes.display.displayId) startTest(id, 'local');
    else toast('Connect the display as the test output first.');
  },
  calibrationChanged,
  toast,
  refreshDisplays: refreshModes,
}, calibration, testModes, localStorage);

renderTests();
renderScores();
renderAbout();
renderMeasure();
renderConnect($('tab-connect'));
void renderMedia();
void refreshModes();
void DisplayModes.addListener('displaysChanged', (e) => { displays = e.displays; renderDisplay(); if (!$('tab-scores').hidden && !power.running()) renderScores(); if (extOpen) ext.render(); }).catch(() => undefined);
void SecondScreen.status().then(applyOutStatus).catch(() => undefined);
