// SPDX-License-Identifier: GPL-3.0-only
// The "Estimated power" section: device power on battery, GPU power, the guided two-step added draw, and a USB-C meter
// reading. Shared by the desktop scorecard and the Android Scorecard tab; everything platform specific is in PowerHost.
// The element is made once and keeps its state while the screen around it is redrawn. It only exists while the toggle is on.
import type { GpuResult } from '../../app/shared';
import { BATTERY_TEXT, type BatteryReading } from '../power/readings';
import { ADDED_DRAW_NOTE, METER_MAX_W, POWER_LABEL, SERIES_CELL_NOTE, classOfPower, powerValue, wattsText, type PowerData, type PowerPlatform } from '../power/data';
import { PowerRun, RUN_TEXT, type PowerSample, type RunDisplay, type RunTiming } from '../power/run';
import { CLASS_LABEL } from './scorecard';
import { btn, h, labelled, numInput } from './dom';

export interface PowerHost {
  platform: PowerPlatform;
  /** Name of the pattern shown during the measurement. */
  pattern: string;
  check(): Promise<{ reading?: BatteryReading; error?: string }>;
  /** Shows the pattern and starts the readings of one step. Resolves to an error text, or null when started. */
  start(step: 1 | 2, onSample: (s: PowerSample) => void, onStop: (why: 'ended' | 'cancel') => void): Promise<string | null>;
  stop(): Promise<void>;
  gpu?(): Promise<GpuResult>;
  refreshDisplays(): Promise<void>;
  /** The connected displays right now. */
  displays(): RunDisplay[];
  /** Files a result; `display` is the glasses found in step 2, otherwise it goes to the selected device. */
  save(data: PowerData, display?: RunDisplay): void;
  /** Conditions the host itself could not meet. */
  warnings?(): string[];
}

export interface PowerSection {
  el: HTMLElement;
  /** A measurement step is running and the pattern is up. */
  running(): boolean;
  /** A measurement is under way: a step running, or the wait between the two steps of the added draw. */
  inProgress(): boolean;
  cancel(): void;
  /** Forgets everything (toggle turned off). */
  reset(): void;
  /** QA captures only: shows a finished result. */
  demo(data: PowerData): void;
}

/** No reading for this long means the sensor helper is stuck: the pattern must not stay up. */
const STALL_MS = 30_000;

export function initPowerSection(host: PowerHost, timing?: RunTiming): PowerSection {
  const el = h('div', 'sec pw');
  let busy: 'check' | 'gpu' | null = null;
  let run: PowerRun | null = null;
  let device: { text: string; data?: PowerData } = { text: 'Not measured' };
  let added: { text: string; data?: PowerData; display?: RunDisplay } = { text: 'Not measured' };
  let gpus: GpuResult | null = null;
  let meter: number | undefined;
  let meterMsg = '';
  const saved = new Set<PowerData>();
  let watchdog: ReturnType<typeof setInterval> | undefined;
  let lastSampleAt = 0;
  /** Goes up whenever pending answers must be ignored (cancel, reset). */
  let gen = 0;

  const locked = (): boolean => busy !== null || run !== null;

  function endSampling(): void {
    clearInterval(watchdog);
    watchdog = undefined;
    void host.stop().catch(() => undefined);
  }

  /** Puts the state of a finished or failed run on screen. */
  function settleRun(): void {
    const r = run;
    if (!r || r.active) return;
    endSampling();
    if (r.phase === 'swap') { render(); return; }
    const slot = r.phase === 'done' && r.result ? { text: '', data: r.result as PowerData, ...(r.glasses ? { display: r.glasses } : {}) } : { text: r.message };
    if (r.kind === 'battery') device = slot; else added = slot;
    run = null;
    render();
  }

  async function startStep(step: 1 | 2): Promise<void> {
    const r = run;
    const g = gen;
    if (!r) return;
    lastSampleAt = Date.now();
    let err: string | null;
    try {
      err = await host.start(step, (s) => {
        if (run !== r || !r.active) return;
        lastSampleAt = Date.now();
        r.tick(s, host.displays());
        if (r.active) updateProgress(); else settleRun();
      }, (why) => {
        if (run !== r || !r.active) return;
        r.fail(why === 'cancel' ? 'Stopped. Nothing was saved.' : 'The battery readings stopped before the measurement was complete. Start again.');
        settleRun();
      });
    } catch { err = 'The measurement could not start.'; }
    if (g !== gen) { if (!run) void host.stop().catch(() => undefined); return; }
    if (err) { r.fail(err); settleRun(); return; }
    for (const w of host.warnings?.() ?? []) r.warnings.add(w);
    watchdog = setInterval(() => { if (run === r && r.active && Date.now() - lastSampleAt > STALL_MS) { r.fail(RUN_TEXT.gap); settleRun(); } }, 1000);
    render();
  }

  async function measure(kind: 'battery' | 'added-draw'): Promise<void> {
    if (locked()) return;
    const g = ++gen;
    const set = (text: string): void => { if (kind === 'battery') device = { text }; else added = { text }; };
    busy = 'check';
    set('Checking the battery');
    render();
    let c: Awaited<ReturnType<PowerHost['check']>>;
    try { c = await host.check(); await host.refreshDisplays(); } catch { c = { error: 'The battery could not be read.' }; }
    if (g !== gen) return;
    busy = null;
    const st = c.reading?.state;
    // One missing reading is not a verdict (gauges skip some); every other state cannot give a number.
    if (!st || (st !== 'ok' && st !== 'not-reported')) { set(st ? `${BATTERY_TEXT[st]}.` : c.error ?? 'The battery could not be read.'); render(); return; }
    set('Measuring');
    run = new PowerRun(kind, host.platform, host.pattern, host.displays(), timing);
    await startStep(1);
  }

  async function second(): Promise<void> {
    const r = run;
    if (!r || r.phase !== 'swap') return;
    await host.refreshDisplays().catch(() => undefined);
    if (run !== r) return;
    const p = r.secondStepProblem(host.displays());
    if (p) { added = { text: p }; render(); return; }
    if (!r.beginSecond(host.displays())) return;
    added = { text: 'Measuring' };
    await startStep(2);
  }

  async function checkNow(): Promise<void> {
    if (locked()) return;
    const g = ++gen;
    busy = 'check';
    device = { text: 'Checking the battery' };
    render();
    let text: string;
    try {
      const c = await host.check();
      const b = c.reading;
      text = !b ? c.error ?? 'The battery could not be read.' : b.state === 'ok' ? `${wattsText(b.watts ?? 0)} right now. One reading only, so it cannot be saved.` : `${BATTERY_TEXT[b.state]}.`;
    } catch { text = 'The battery could not be read.'; }
    if (g !== gen) return;
    busy = null;
    device = { text };
    render();
  }

  async function readGpu(): Promise<void> {
    if (locked() || !host.gpu) return;
    const g = ++gen;
    busy = 'gpu';
    render();
    let r: GpuResult;
    try { r = await host.gpu(); } catch { r = { ok: false, error: 'The GPU could not be read.', gpus: [] }; }
    if (g !== gen) return;
    busy = null;
    gpus = r;
    render();
  }

  function cancel(): void {
    if (!run) return;
    gen++;
    const r = run;
    r.fail('Stopped. Nothing was saved.');
    settleRun();
  }

  // ---- drawing ----------------------------------------------------------------------------------------------------------
  let progress: HTMLElement | null = null;
  const progressText = (r: PowerRun): string => `${r.kind === 'added-draw' ? `Step ${r.step} of 2: ` : ''}${r.phase === 'settle' ? 'letting the draw settle' : 'measuring'}, ${r.secondsLeft()} s left`;
  function updateProgress(): void { if (run && progress) progress.textContent = progressText(run); }

  const button = (id: string, label: string, fn: () => void, disabled = false): HTMLButtonElement => {
    const b = btn(label, fn, host.platform === 'android' ? 'btn alt' : '');
    b.id = id;
    b.disabled = disabled;
    return b;
  };

  function resultLine(id: string, d: PowerData, onSave: () => void): HTMLElement {
    const line = h('div', 'pw-result');
    const cls = classOfPower({ ...d });
    line.append(h('span', 'pw-value', powerValue(d)), h('span', `val-class ${cls}`, CLASS_LABEL[cls]));
    if (saved.has(d)) line.append(h('span', 'muted small', 'Saved to the scorecard'));
    else line.append(button(id, 'Save to scorecard', () => { onSave(); saved.add(d); render(); }));
    return line;
  }

  const card = (title: string, help: string): HTMLElement => {
    const c = h('div', 'pw-row');
    c.append(h('h3', 'pw-h', title), h('div', 'muted small', help));
    return c;
  };
  const buttons = (...b: HTMLElement[]): HTMLElement => { const r = h('div', 'pw-btns'); r.append(...b); return r; };
  const status = (text: string): HTMLElement => { const s = h('div', 'pw-status', text); s.setAttribute('role', 'status'); return s; };

  function render(): void {
    const act = document.activeElement;
    const focusId = act instanceof HTMLElement && el.contains(act) ? act.id : '';
    progress = null;
    el.replaceChildren(h('h2', 'sub-h', 'Estimated power'),
      h('div', 'muted small', 'These numbers come from sensors inside this device, so treat them as estimates. Nothing is read until you press a button.'));
    const r = run;
    const runBox = (): HTMLElement[] => { progress = status(r ? progressText(r) : ''); return [progress, buttons(button('pw-stop', 'Stop', cancel))]; };

    const a = card(POWER_LABEL.battery, 'The whole device, with the same grey pattern on every screen. Works only on battery.');
    if (r?.kind === 'battery') a.append(...runBox());
    else {
      a.append(device.data ? resultLine('pw-save-battery', device.data, () => host.save(device.data as PowerData)) : status(device.text));
      a.append(buttons(button('pw-check', 'Check battery', () => { void checkNow(); }, locked()), button('pw-device', 'Measure device power', () => { void measure('battery'); }, locked())));
    }
    el.append(a);

    if (host.gpu) {
      const g = card(POWER_LABEL.gpu, 'Read from the graphics driver. Not read during a battery measurement, because that can raise the draw.');
      if (busy === 'gpu') g.append(status('Reading the GPU, about 10 s'));
      else if (!gpus) g.append(status('Not measured'));
      else if (!gpus.ok) g.append(status(gpus.error ?? 'Not available'));
      else if (gpus.gpus.length === 0) g.append(status('Not available'));
      else {
        gpus.gpus.forEach((x, i) => {
          const line = h('div', 'pw-gpu');
          line.append(h('span', 'pw-name', x.name));
          if (x.watts === undefined || x.plusMinus === undefined) line.append(h('span', 'muted', 'Not available'));
          else {
            const data = gpuData(i);
            line.append(resultLine(`pw-save-gpu-${i}`, data, () => host.save(data)));
          }
          g.append(line);
        });
      }
      g.append(buttons(button('pw-gpu', 'Read GPU power', () => { void readGpu(); }, locked())));
      el.append(g);
    }

    const d = card(POWER_LABEL['added-draw'], ADDED_DRAW_NOTE);
    if (r?.kind === 'added-draw') {
      if (r.phase === 'swap') {
        d.append(status('Step 1 is done. Plug in the glasses, wait until they show a picture, leave the brightness alone, then start step 2.'));
        if (added.text !== 'Measuring') d.append(h('div', 'warn small', added.text));
        d.append(buttons(button('pw-second', 'Start step 2, glasses plugged in', () => { void second(); }), button('pw-stop', 'Stop', cancel)));
      } else d.append(...runBox());
    } else {
      if (added.data) {
        d.append(resultLine('pw-save-added', added.data, () => host.save(added.data as PowerData, added.display)));
        if (added.data.source === 'added-draw') {
          const x = added.data;
          d.append(h('div', 'muted small', `Unplugged ${wattsText(x.without.watts, x.without.plusMinus)}, plugged in ${wattsText(x.with.watts, x.with.plusMinus)}${added.display ? `, ${added.display.name}` : ''}`));
          for (const w of x.warnings) d.append(h('div', 'warn small', w));
        }
      } else d.append(status(added.text));
      d.append(h('div', 'muted small', 'Unplug the charger and the glasses, turn automatic brightness off, and close other apps. Each step takes a little over 2 minutes.'));
      d.append(buttons(button('pw-first', 'Start step 1, glasses unplugged', () => { void measure('added-draw'); }, locked())));
    }
    el.append(d);

    const m = card(POWER_LABEL.meter, 'Optional. Type what a USB-C power meter shows. It is kept apart from the estimates.');
    const inp = numInput(meter, (v) => { meter = v; }, { min: 0, max: METER_MAX_W, step: 0.1, width: 120 });
    inp.id = 'pw-meter';
    m.append(buttons(labelled('Reading (W)', inp), button('pw-meter-add', 'Add', () => {
      if (meter === undefined || !(meter > 0) || meter > METER_MAX_W) meterMsg = `Enter a reading above 0 and up to ${METER_MAX_W} W`;
      else { host.save({ source: 'meter', watts: meter }); meterMsg = `${wattsText(meter)} saved to the scorecard`; meter = undefined; }
      render();
    })));
    if (meterMsg) m.append(status(meterMsg));
    el.append(m);
    if (host.platform === 'android') el.append(h('div', 'muted small', SERIES_CELL_NOTE));

    if (focusId || (r && act === document.body)) (el.querySelector<HTMLElement>(`#${focusId || 'pw-stop'}`) ?? el.querySelector<HTMLElement>('button:not(:disabled)'))?.focus({ preventScroll: true });
  }

  /** One object per GPU result, so "saved" sticks to it across redraws. */
  const gpuCache = new WeakMap<object, PowerData>();
  function gpuData(i: number): PowerData {
    const x = (gpus as GpuResult).gpus[i];
    let d = gpuCache.get(x);
    if (!d) { d = { source: 'gpu', platform: host.platform, gpu: x.name, watts: x.watts as number, plusMinus: x.plusMinus as number, updates: x.updates ?? 0, seconds: x.seconds ?? 0 }; gpuCache.set(x, d); }
    return d;
  }

  render();
  return {
    el,
    running: () => !!run?.active,
    inProgress: () => !!run && (run.active || run.phase === 'swap'),
    cancel,
    reset() {
      gen++;
      if (run) { run = null; endSampling(); }
      busy = null;
      device = { text: 'Not measured' };
      added = { text: 'Not measured' };
      gpus = null;
      meter = undefined;
      meterMsg = '';
      render();
    },
    demo(data) { if (data.source === 'added-draw') added = { text: '', data }; else if (data.source === 'battery') device = { text: '', data }; render(); },
  };
}
