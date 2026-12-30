// SPDX-License-Identifier: GPL-3.0-only
// Android entry. Order matters: ./shim installs window.ggxr when it evaluates, before the test host module runs.
import { defaultDescriptor, onPadNav, onShimState, onSwapRequest, onTestLog, onViewChanged, publicMedia, runTest, setDisplayProvider, shimState, stopTest } from './shim';
import { hostSnapshot, hostSwapBlock, setHintContext, setIdlePadHandler } from '../../core/runner/host';
import { sharedPad } from '../../core/runner/padinput';
import { bindingName } from '../../core/runner/padconfig';
import { padModeOf, stepRepeat, testEffects, type PadMode, type RepeatState } from '../../core/runner/gamepad';
import { PadNav, PAGE_LAYER, isValueControl, type Layer } from '../../core/ui/padfocus';
import { initLayoutQuestion } from '../../core/ui/padlayout';
import '../../core/ui/padmode.css';
import { createPadSettingsView } from '../../core/ui/padsettings';
import { initMyMedia } from '../../core/ui/mymedia';
import { myMediaApi } from './my-media';
import { createUpdates, Dist, PackManager, updatesUnanswered } from './dist';
import { initPackUi } from './pack-ui';
import { initUpdates } from '../../core/ui/updates';
import type { UpdateState } from '../../app/shared';
import pkg from '../../package.json';
import { launcherBack, launcherEffects, launcherPage, launcherTestIds, outputActions, StickSender, stepId } from './launcher-pad';
import { applyView, firstView, readView, saveView, shows, type ViewMode } from '../../core/ui/viewmode';
import '../../core/ui/viewmode.css';
import type { DisplayDescriptor } from '../../app/shared';
import type { Gesture, MediaItem, ModeResult, TestManifest } from '../../core/types';
import { discoverTests, isSuite, type RegistryEntry } from '../../core/runner/loader';
import { CLASS_LABEL, classOfEntry, defaultDeviceName, deviceKeyOf, entrySummary, newEntryId, type TargetInfo } from '../../core/ui/scorecard';
import { renderParams } from '../../core/ui/params';
import { DisplayModes, isNative, modeLabel, sortModes, type ModesInfo, type NativeDisplay, type NativeMode, type SetModeResult } from './display-modes';
import { KeepOrRevert, mustRevert, KEEP_SECONDS } from './keep-revert';
import { LocalScorecard, powerEnabled, savedCards, POWER_ON_KEY } from './scores';
import { BatterySampler, Power, toSample } from './power';
import { initPowerSection } from '../../core/ui/power-ui';
import '../../core/ui/power.css';
import { isPowerData, powerNotes } from '../../core/power/data';
import { median } from '../../core/runner/frameclock';
import { resolveRef } from '../../core/tests/aliases';
import { CATALOG } from '../../core/tests/catalog';
import { ANDROID_TOUCH_NOTE, runsOnHandheld } from '../../core/tests/touch';
import { colourReadout } from '../../core/ui/colour-readout';
import { SecondScreen, USE_OUTPUT_KEY, type OutputStatus } from './second-screen';
import { encodeMsg, endsRun, parseFromOutput, stepView, type ToOutput } from './output-protocol';
import { initFovPhone } from './fov-phone';
import { SplMic } from './spl-mic';
import { renderConnect } from './connect';
import { ExtDisplayPanel } from './ext-display';
import { applyLut, CalibrationStore, displayKey, matchMode, TestModeStore } from './calibration';
import type { KeepRevertOutcome } from './keep-revert';
import { androidBlocks, phoneOnly, type TestSnapshot } from './swap';
import { BLOCKS, planAndroidSwap, type SwapBlock } from '../../app/swap-logic';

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

// View: Simple | Advanced (core/ui/viewmode.ts has the table). The first run of 0.2.0 decides once: an install with
// saved scorecards starts in Advanced (Android has no favourites or playlists).
let viewMode: ViewMode = readView(localStorage) ?? firstView({ scorecards: savedCards(localStorage) });
saveView(localStorage, viewMode);

// Per-display test mode and colour calibration (External display tab). Declared early: onShimState fires during start-up.
const calibration = new CalibrationStore(localStorage);
const testModes = new TestModeStore(localStorage);
let localTestId: string | null = null;
let localView: string | null = null;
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
  if (!$('page-display').hidden) ext.render();
}

// ---- external display output (SecondScreen plugin) -------------------------------------------------------------------
let out: OutputStatus = { showing: false, displayId: null, display: null, candidates: [], reason: 'status' };
let outReady = false;
let outHz = 0;
let useOutput = true;
try { useOutput = localStorage.getItem(USE_OUTPUT_KEY) !== 'off'; } catch { /* default on */ }

interface OutRun { testId: string; title: string; suite: string[] | null; view?: string; values: Record<string, unknown> }
let outRun: OutRun | null = null;
/** Number of the last run message. The output repeats it, so an old "nothing is running" cannot end a test that just started. */
let runNo = 0;

const outputActive = (): boolean => useOutput && out.showing && outReady;
/** Swap displays put the tests on this screen although the external display is there. */
let preferPhone = false;
let outBusy: SwapBlock | null = null;
let gotSnapshot: ((s: TestSnapshot | null) => void) | null = null;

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
    outBusy = null;
    preferPhone = false;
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
  renderSwap();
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
    case 'ready': outReady = true; renderOutPill(); renderDisplay(); renderSwap(); break;
    case 'snapshot': gotSnapshot?.(m.snap); break;
    case 'busy': outBusy = m.block; break;
    case 'state': if (outRun && endsRun(m, runNo)) endOutRun(); break;
    case 'log': if (outRun) scores.push(m.event, m.data, m.testId ?? undefined); break;
    case 'hz': outHz = m.hz; if (outRun) renderControl(); break;
    case 'gate': $('pgate').hidden = !m.shown; break;
    case 'view': if (outRun) { outRun.view = m.view; outRun.values = {}; if (out.display) sendOut({ t: 'cal', lut: calibration.lutFor(displayKey(out.display), isHdrTest(m.view)) }); renderControl(); } break;
    case 'param': if (outRun) { outRun.values[m.key] = m.value; renderControl(); } break;
  }
}).catch(() => undefined);

function startOutRun(asked: string, askedParams: Record<string, unknown> = {}, askedView?: string, extra: Pick<TestSnapshot, 'viewParams' | 'resume'> = {}): void {
  const ref = resolveRef({ testId: asked, params: askedParams, ...(askedView ? { view: askedView } : {}) });
  const id = ref.testId, view = ref.view, params = ref.params ?? {};
  const e = BY_ID.get(id);
  if (!e) return;
  scoreTarget = 'output';
  const display = outDisplayInfo();
  outRun = { testId: id, title: e.manifest.title, suite: isSuite(e) ? [...(e.manifest.views ?? [])] : null, ...(view ? { view } : {}), values: { ...params } };
  if (outRun.suite && !outRun.view) outRun.view = outRun.suite[0];
  sendOut({ t: 'cal', lut: out.display ? calibration.lutFor(displayKey(out.display), isHdrTest(view ?? id)) : null });
  outBusy = null;
  sendOut({ t: 'run', testId: id, params, ...(view ? { view } : {}), ...(display ? { display } : {}), ...extra, run: ++runNo });
  void applyTestMode('output');
  renderControl();
}

function endOutRun(): void {
  if (outRun) void releaseTestMode('output');
  outRun = null;
  outBusy = null;
  scores.flush();
  $('control').hidden = true;
  $('pgate').hidden = true;
}

/** Views whose "More options" row is open in the control panel. */
const ctlMore = new Set<string>();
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
    const id = m?.id ?? r.testId;
    renderParams(pbox, specs, r.values, (k, v) => sendOut({ t: 'params', params: { [k]: v } }), { view: viewMode, open: ctlMore.has(id), onToggle: (open) => { if (open) ctlMore.add(id); else ctlMore.delete(id); } });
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
      sendOut({ t: 'run', testId: 'pixels', view: 'dead-pixel-hunt', params: { color: PATTERN_COLOUR, loupe: false }, ...(display ? { display } : {}) });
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
  const wasHidden = launcher.hidden; // false on the call at registration, before nav exists
  launcher.hidden = s.running;
  if (!s.running) $('swap-float').hidden = true;
  if (!s.running) {
    scores.flush();
    applyLut($('stage'), null);
    void releaseTestMode('local');
    // The launcher is back: on the control it was on, else the tab's default.
    if (wasHidden && sharedPad().connected && !nav.focused() && !nav.restore()) nav.arm();
  }
});

/** Tests go to the external display when one is in use; otherwise they run on this screen (glasses then mirror it).
 *  `where` forces one of them (the calibration preview). */
function startTest(id: string, where?: 'local' | 'output', params: Record<string, unknown> = {}): void {
  unlockAudio();
  if (runsOnHandheld(id)) {
    if (outRun) { sendOut({ t: 'stop' }); endOutRun(); }
    startLocal({ testId: id, params });
    return;
  }
  if (where === 'output' || (where !== 'local' && outputActive() && !preferPhone)) { startOutRun(id, params); return; }
  startLocal({ testId: id, params });
}
function startLocal(asked: TestSnapshot): void {
  const s: TestSnapshot = { ...asked, ...resolveRef(asked), params: resolveRef(asked).params ?? {} };
  scoreTarget = 'local';
  localTestId = s.testId;
  localView = s.view ?? null;
  applyLut($('stage'), modes ? calibration.lutFor(displayKey(modes.display), isHdrTest(s.view ?? s.testId)) : null);
  runTest(s.testId, s.params, s.view, { ...(s.viewParams ? { viewParams: s.viewParams } : {}), ...(s.resume ? { resume: s.resume } : {}) });
  void applyTestMode('local');
  showSwapFloat();
}

// ---- swap displays: the test moves between this screen and the external display (decisions: app/swap-logic.ts) -------------
let swapping = false;
let lastSwapAt = 0;
const localRunning = (): boolean => shimState().running;

function swapPlan(): ReturnType<typeof planAndroidSwap> {
  return planAndroidSwap({
    running: outRun ? 'output' : localRunning() ? 'local' : null,
    external: outputActive(),
    preferPhone,
    blocks: [
      ...androidBlocks({
        modePending: !!keepRun,
        powerRunning: power.inProgress(),
        gateUp: !$('pgate').hidden || (localRunning() && !$('gate').hidden),
        dialogOpen: !$('fovmodal').hidden,
        testBusy: outRun ? outBusy : localRunning() ? hostSwapBlock() : null,
      }),
      ...(swapping ? [BLOCKS.busy] : []),
    ],
  });
}

/** The external display's test as it is now; what this panel knows when the output does not answer. */
function outputSnapshot(r: OutRun): Promise<TestSnapshot> {
  const known: TestSnapshot = { testId: r.testId, params: r.values, ...(r.view ? { view: r.view } : {}) };
  return new Promise((resolve) => {
    const done = (s: TestSnapshot | null): void => { gotSnapshot = null; clearTimeout(timer); resolve(s && s.testId === r.testId ? s : known); };
    const timer = setTimeout(() => done(null), 1500);
    gotSnapshot = done;
    sendOut({ t: 'snapshot' });
  });
}

/** The second screen is there but its test page is not up (just plugged in, or Android closed it): bring it back. */
async function wakeOutput(): Promise<void> {
  if (outputActive() || !useOutput || !(out.showing || out.candidates.length)) return;
  swapping = true;
  try {
    if (!out.showing) await showOutput();
    for (let i = 0; i < 30 && out.showing && !outReady; i++) await new Promise((r) => setTimeout(r, 100));
  } finally { swapping = false; }
}

/** Why there is no screen to swap with. */
function noOutputBlock(): SwapBlock {
  if (!useOutput && (out.showing || out.candidates.length)) return BLOCKS.outputOff;
  return modes && !modes.display.isDefault ? BLOCKS.onSecond : BLOCKS.noExternal;
}

async function swapDisplays(): Promise<void> {
  if (swapping || Date.now() - lastSwapAt < 800) return; // a bouncing button must not swap there and back
  await wakeOutput();
  if (!outputActive()) { toast(`Cannot swap displays: ${noOutputBlock().reason}.`, 4000); return; }
  const plan = swapPlan();
  if (!plan.ok) { if (plan.block !== BLOCKS.busy) toast(`Cannot swap displays: ${plan.block.reason}.`, 4000); return; }
  swapping = true;
  try {
    if (!plan.move) {
      preferPhone = plan.to === 'local';
      toast(preferPhone ? 'Tests now start on this screen.' : `Tests now start on ${out.display?.name ?? 'the external display'}.`, 3000);
    } else if (plan.to === 'local' && outRun) {
      const snap = await outputSnapshot(outRun);
      if (!outRun) return; // stopped or unplugged meanwhile
      preferPhone = true;
      sendOut({ t: 'stop' });
      endOutRun(); // files what was measured there, under the external display
      startLocal(snap);
    } else {
      // Pressed while the test is still loading: start it over there as it was asked for.
      const snap: TestSnapshot | null = hostSnapshot() ?? (localTestId ? { testId: localTestId, params: {}, ...(localView ? { view: localView } : {}) } : null);
      if (!snap) return;
      if (phoneOnly(snap)) { toast(`Cannot swap displays: ${BLOCKS.localFile.reason}.`, 4000); return; }
      preferPhone = false;
      scores.flush(); // readings held back belong to this screen
      stopTest();
      await new Promise((r) => setTimeout(r, 50)); // let the test here unmount first
      if (!outputActive()) { startLocal(snap); return; } // unplugged just now: stay on this screen
      startOutRun(snap.testId, snap.params, snap.view, { ...(snap.viewParams ? { viewParams: snap.viewParams } : {}), ...(snap.resume ? { resume: snap.resume } : {}) });
    }
    lastSwapAt = Date.now();
  } finally {
    swapping = false;
    renderSwap();
  }
}

let floatTimer: ReturnType<typeof setTimeout> | undefined;
/** On this screen the button hides after a few seconds (test patterns stay clean); a touch or a controller brings it back. */
function showSwapFloat(): void {
  const b = $('swap-float');
  clearTimeout(floatTimer);
  if (!localRunning() || !outputActive()) { b.hidden = true; return; }
  const pad = sharedPad(), idx = pad.getSettings().bindings.swap;
  b.textContent = `Swap to external display${idx === null ? '' : ` (${bindingName(pad.layout, idx)})`}`;
  b.hidden = false;
  floatTimer = setTimeout(() => { b.hidden = true; }, 5000);
}
function renderSwap(): void {
  $('swap-top').hidden = !(out.showing || (useOutput && out.candidates.length > 0));
  if (!outputActive()) $('swap-float').hidden = true;
}
for (const id of ['swap-top', 'swap-float', 'ctl-swap']) $(id).addEventListener('click', () => { void swapDisplays(); });
window.addEventListener('pointerdown', () => { if (localRunning()) showSwapFloat(); }, true);
onSwapRequest(() => { showSwapFloat(); void swapDisplays(); });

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
  if (shimState().running && localTestId && modes) applyLut($('stage'), calibration.lutFor(displayKey(modes.display), isHdrTest(localView ?? localTestId)));
  if (outRun && out.display) sendOut({ t: 'cal', lut: calibration.lutFor(displayKey(out.display), isHdrTest(outRun.view ?? outRun.testId)) });
}
/** An entry's views differ: the HDR video view takes another calibration than the SDR patterns beside it. */
onViewChanged((_suite, view) => { localView = view; calibrationChanged(); });

const PREVIEW_TESTS = ['gradients', 'gamma-check', 'near-black-white'];

// Android back button (MainActivity calls this): the same as Y on a controller. It never closes the app.
function goBack(): void {
  const step = launcherBack({
    powerRunning: power.running(), keepOpen: !!keepRun, gate: !$('pgate').hidden, engaged: !!nav.engaged, layoutQuestion: !!layoutQ.el(),
    fov: !$('fovmodal').hidden, testRunning: outRun ? 'output' : shimState().running ? 'local' : null, tab: currentTab(),
  });
  switch (step) {
    case 'stop-power': power.cancel(); break;
    case 'revert-mode': keepRun?.revertNow(); break;
    case 'cancel-gate': $('pgate-cancel').click(); break;
    case 'leave-control': nav.leave(); break;
    case 'skip-question': layoutQ.skip(); break;
    case 'stop-output': sendOut({ t: 'stop' }); endOutRun(); break;
    case 'stop-local': stopTest(); break;
    case 'close-fov': fov.close(); break;
    case 'tests-tab': showTab('tests'); break;
    case 'none': break;
  }
}
(window as unknown as { __ggxrBack?: () => boolean }).__ggxrBack = () => { goBack(); return true; };

// ---- tabs ------------------------------------------------------------------------------------------------------------
let extOpen = false;
/** Five tabs: Tests, Display (this screen and External display), Results (Scorecard, Measure), Media, More. */
function showTab(name: string): void {
  if (extOpen && name !== 'display') { extOpen = false; ext.close(); }
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('#tabs button'))) b.classList.toggle('on', b.dataset.tab === name);
  for (const s of Array.from(document.querySelectorAll<HTMLElement>('#launcher main .page'))) s.hidden = s.id !== `page-${name}`;
  if (name === 'more') padView.render();
  if (name === 'display') {
    if (!extOpen) { extOpen = true; void refreshModes().then(() => ext.open()); } else void refreshModes();
  }
  if (name === 'results') { renderScores(); renderMeasure(); } // displays connected since; restarts the meter
  if (name !== 'results' || !shows(viewMode, 'measure')) spl?.stop();
}
for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('#tabs button'))) b.addEventListener('click', () => showTab(b.dataset.tab ?? 'tests'));

// ---- controller (Android handhelds, BT pads): launcher navigation, control panel, remap tab -----------------------------------
const padView = createPadSettingsView(sharedPad(), $('tab-controller'));
const TAB_ORDER = (): string[] => Array.from(document.querySelectorAll<HTMLButtonElement>('#tabs button')).map((b) => b.dataset.tab ?? 'tests');
const orderedTestIds = (current?: string | null): string[] => launcherTestIds((id) => BY_ID.has(id), viewMode, current);
const stick = new StickSender();
let lsY: RepeatState | null = null;
/** The mapping of the test on the external display (the current view of a suite). */
const outMode = (): PadMode => padModeOf(outRun?.view ?? outRun?.testId);
const currentTab = (): string => document.querySelector<HTMLButtonElement>('#tabs button.on')?.dataset.tab ?? 'tests';
const layoutQ = initLayoutQuestion(sharedPad(), document.body);
function padLayer(): Layer {
  if (!$('keep').hidden) return { key: 'keep', root: $('keep') };
  if (!$('fovmodal').hidden) return { key: 'fovmodal', root: $('fovmodal') };
  return { key: PAGE_LAYER, root: $('launcher') };
}
const nav = new PadNav(padLayer, document, () => launcherPage(currentTab(), !!outRun, $));
setHintContext(() => (outRun ? (outMode() === 'movie' ? 'movie' : outMode() === 'player' ? 'media' : 'test') : 'launcher'), () => {
  if (outRun) return { views: (outRun.suite?.length ?? 0) > 1 };
  const el = nav.focused();
  return { kind: nav.engaged ? 'engaged' : !el ? 'none' : isValueControl(el) ? 'value' : 'button', back: currentTab() !== 'tests', swap: outputActive() };
});
let padWasOn = false;
sharedPad().onChange(() => {
  const on = sharedPad().connected;
  document.documentElement.classList.toggle('pad-on', on);
  if (on && !padWasOn) nav.arm();
  padWasOn = on;
});

function stepOutTest(delta: -1 | 1): void {
  const next = stepId(orderedTestIds(outRun?.testId), outRun?.testId, delta);
  if (next) startTest(next, 'output');
}

/** The controller drives the test on the external display: no menu, dialog or measurement of this screen is up. */
const outputHasPad = (): boolean => !!outRun && !keepRun && $('fovmodal').hidden && $('pgate').hidden && !power.running();

/** Controller frames while no test runs on this screen: the launcher, a dialog, or a test on the external display. */
setIdlePadHandler({
  pollOpts: () => {
    const media = !!outRun && outMode() !== 'test' && !keepRun;
    return { sticksAsDirs: !media, media, menu: !outputHasPad() };
  },
  frame(f, t) {
    const acts = f.actions;
    const stopKey = acts.some((a) => a === 'back' || a === 'y' || a === 'close');
    nav.sync();
    layoutQ.maybeAsk();
    if (layoutQ.el()) return; // the question takes the next button itself
    if (power.running()) { if (stopKey) power.cancel(); return; } // the pattern covers the launcher
    // Dialogs first. The flash gate can only be cancelled (never passed) here.
    if (!$('pgate').hidden) { if (stopKey) $('pgate-cancel').click(); return; }
    if (outRun && outputHasPad()) {
      const msg = stick.next(f.analog, t);
      if (msg) sendOut(msg);
      const st = outRun;
      for (const a of outputActions(testEffects(acts, false, outMode()), { suite: st.suite, view: st.view, stepView })) {
        if (a.kind === 'swap') void swapDisplays();
        else if (a.kind === 'send') sendOut(a.msg);
        else if (a.kind === 'stop') { sendOut({ t: 'stop' }); endOutRun(); }
        else stepOutTest(a.delta);
      }
      return;
    }
    // Launcher and its dialogs
    const y = stepRepeat(lsY, -f.analog.ry, t); lsY = y.state;
    nav.adjust(y.steps);
    const dialog = padLayer().key !== PAGE_LAYER;
    for (const fx of launcherEffects(acts)) {
      nav.sync();
      switch (fx.kind) {
        case 'focus': nav.move(fx.dir); break;
        case 'activate': nav.activate(); break;
        case 'back': goBack(); break;
        case 'tab': {
          if (dialog) break;
          const n = stepId(TAB_ORDER(), currentTab(), fx.delta);
          if (n) showTab(n);
          break;
        }
        case 'goto': if (!dialog) showTab(fx.tab); break;
        case 'swap': void swapDisplays(); break;
      }
    }
  },
});
// Test on this screen: Start / LB / RB reach the launcher through the host's padNav (see shim.ts).
onPadNav((delta) => {
  if (!shimState().running) return;
  if (delta === 0) { stopTest(); return; }
  const next = stepId(orderedTestIds(localTestId), localTestId, delta);
  if (next) startTest(next, 'local');
});

// ---- Tests tab -------------------------------------------------------------------------------------------------------
function renderTests(): void {
  const root = $('tab-tests');
  root.replaceChildren();
  const shown = new Set(orderedTestIds());
  for (const group of CATALOG) {
    const list = group.ids.filter((id) => shown.has(id)).map((id) => BY_ID.get(id)!);
    if (!list.length) continue;
    root.append(h('h2', {}, group.title));
    const g = h('div', { cls: 'grid' });
    for (const e of list) {
      const first = !root.querySelector('.tile') && !g.childElementCount; // the controller starts on a test, not on the update line
      const notes: string[] = [];
      if (isSuite(e)) notes.push(`${e.manifest.views?.length ?? 0} views`);
      if (e.manifest.needs?.includes('flash')) notes.push('flashing, warning first');
      if (e.manifest.needs?.includes('pack')) notes.push('uses media');
      const where = runsOnHandheld(e.manifest.id) ? ANDROID_TOUCH_NOTE : '';
      const t = tile(e.manifest.id, e.manifest.title, [notes.join(', '), where].filter(Boolean).join('. '));
      if (first) t.setAttribute('data-pad-default', '');
      g.append(t);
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

// ---- View switch (top of the More tab) -------------------------------------------------------------------------------
function showView(mode: ViewMode): void {
  viewMode = mode;
  saveView(localStorage, mode);
  applyView(document, mode);
  renderTests();
  renderControl();
}
for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-view]'))) {
  b.addEventListener('click', () => showView(b.dataset.view as ViewMode));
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
  // The browser's own gamut and HDR queries, for this screen.
  const colour = colourReadout(descriptor(), null);
  const ct = h('table', { cls: 'kv' });
  for (const r of [...colour.display, ...colour.screen]) row(ct, r.label, r.value);
  root.append(h('h2', {}, 'Gamut and HDR'), ct, h('p', { cls: 'm' }, 'This app on Android may show colours only in sRGB, so these rows do not prove the display is sRGB-only.'));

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
  const items = await publicMedia();
  root.replaceChildren(packBox);
  packUi.render();
  root.append(h('h2', {}, 'My media'), h('div', { cls: 'row' },
    button('Play my videos', () => startTest('movie-player', undefined, { filter: 'own' }), 'btn alt'),
    button('Play my music', () => startTest('music-player', undefined, { filter: 'own' }), 'btn alt')), myMediaBox);
  root.append(h('h2', {}, `Public clips and music (${items.length})`), mediaList(items));
  void myMedia.refresh();
}

// The public media pack: downloaded from GitHub when the user asks for it.
const packBox = h('div', { id: 'pack-box' });
let packItemsShown = '';
const pack = new PackManager({
  native: Dist,
  storage: { setItem: (k, v) => localStorage.setItem(k, v), removeItem: (k) => localStorage.removeItem(k) },
  origin: () => location.origin,
  readJson: async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(String(r.status)); return r.json() as Promise<unknown>; },
  changed: (v) => {
    packUi.render();
    // Another pack than the list below was drawn with: draw it again.
    const now = v.installed ? `${v.installed.version}|${v.installed.items}` : '';
    if (now !== packItemsShown) { packItemsShown = now; void renderMedia(); }
  },
});
const packUi = initPackUi(packBox, pack, (t) => window.confirm(t));

// Built once, so a running copy keeps its progress bar while the tabs change.
const myMediaBox = h('div');
const myMedia = initMyMedia(myMediaApi, myMediaBox);

function mediaList(items: readonly MediaItem[]): HTMLElement {
  const ul = h('ul', { cls: 'entries' });
  for (const it of items) ul.append(h('li', {}, h('span', { cls: 't' }, it.kind), h('span', { cls: 's' }, it.title + (it.attribution ? `. ${it.attribution}` : ''))));
  return ul;
}

// ---- Updates (More tab, and a line on the Tests tab) --------------------------------------------------------------------
const updateListeners = new Set<(s: UpdateState) => void>();
const updates = createUpdates(Dist, localStorage, pkg.version, (s) => { for (const f of updateListeners) f(s); renderUpdateBar(s); });
const updatesUi = initUpdates({
  updatesState: async () => updates.state(),
  updatesSetEnabled: async (on) => updates.setEnabled(on),
  updatesCheck: () => updates.check(),
  updatesDownload: async () => updates.state(),
  updatesInstall: () => undefined,
  updatesOpenPage: async () => updates.openPage(),
  onUpdatesState: (cb) => { updateListeners.add(cb); return () => { updateListeners.delete(cb); }; },
}, $('tab-updates'));

/** Top of the Tests tab: asks once about the check at start, and later says when there is a newer version. */
function renderUpdateBar(s: UpdateState): void {
  const bar = $('update-bar');
  if (s.info && s.status === 'available') {
    bar.replaceChildren(h('span', {}, `Version ${s.info.version} is available.`), button('Open release page', () => { updates.openPage(); }, 'btn'));
  } else if (updatesUnanswered(localStorage)) {
    bar.replaceChildren(
      h('span', {}, 'Look for a new version when the app starts? It asks GitHub (api.github.com) and uploads nothing.'),
      button('Yes', () => { updates.setEnabled(true); void updates.check(); }, 'btn'),
      button('No', () => { updates.setEnabled(false); }, 'btn alt'));
  } else { bar.replaceChildren(); bar.hidden = true; return; }
  bar.hidden = false;
}

// ---- About tab -------------------------------------------------------------------------------------------------------
function renderAbout(): void {
  const root = $('tab-about');
  root.replaceChildren(
    h('h2', {}, 'Handheld & Portable Display Lab for Android (preview)'),
    h('p', { cls: 'm' }, 'HPDL for short. Called GGXR Test Kit up to version 0.2.0.'),
    h('p', { cls: 'm' }, 'The same pattern, motion, media and audio tests as the Windows app. Connect USB-C glasses or a monitor and the tests run there, with this screen as the control panel.'),
    h('h2', {}, 'Permissions'),
    h('p', { cls: 'm' }, 'Camera: used when you take a FOV photo or scan a QR code.'),
    h('p', { cls: 'm' }, 'Microphone: used when you start the loudness meter.'),
    h('p', { cls: 'm' }, 'Internet: GitHub, for update checks and the public media pack, and only after you turn on or press one of them.'),
    h('p', { cls: 'm' }, 'Local network: your PC, when you use Connect to PC. The display helper connects to this device only (127.0.0.1).'),
    h('h2', {}, 'Not available on Android'),
    h('ul', { cls: 'entries' },
      h('li', {}, h('span', { cls: 's' }, 'Full EDID (primaries, reported size). Maker, model and year show in External display on Android 12 and newer.')),
      h('li', {}, h('span', { cls: 's' }, 'Quick check, playlists and hosting LAN sync. These need the Windows app.'))),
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

applyView(document, viewMode);
renderTests();
renderScores();
renderAbout();
renderMeasure();
renderConnect($('tab-connect'));
void renderMedia();
void pack.refresh();
void updatesUi.refresh();
renderUpdateBar(updates.state());
setTimeout(() => { void updates.autoCheck(); }, 4000);
void refreshModes();
void DisplayModes.addListener('displaysChanged', (e) => { displays = e.displays; renderDisplay(); if (!$('page-results').hidden && !power.running()) renderScores(); if (extOpen) ext.render(); }).catch(() => undefined);
void SecondScreen.status().then(applyOutStatus).catch(() => undefined);
