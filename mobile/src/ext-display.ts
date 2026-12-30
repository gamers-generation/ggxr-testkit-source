// SPDX-License-Identifier: GPL-3.0-only
// "External display" tab: every display with its modes, HDR and EDID identity; per-app settings (test mode, colour
// calibration) that need no setup; and system-level settings through the app's own shell-user helper (pairing with
// Wireless debugging, an allowlist of display operations, keep-or-revert on every change, and Reset display).
import type { KeepRevertOutcome } from './keep-revert';
import { modeLabel, sortModes, type NativeDisplay, type NativeMode } from './display-modes';
import { CalibrationStore, displayKey, IDENTITY, LIMITS, type Calibration, type TestModeStore } from './calibration';
import { SystemDisplay, type SystemCaps } from './system-display';
import {
  capabilityRows, changeWithKeep, describe, Journal, parseProbe, resetAll, SETTING_INFO, type Probe, type RunFn, type SysValue,
} from './sysdisplay';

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
const kv = (rows: [string, string][]): HTMLTableElement => {
  const t = h('table', { cls: 'kv' });
  for (const [k, v] of rows) t.append(h('tr', {}, h('td', {}, k), h('td', {}, v)));
  return t;
};
const errText = (e: unknown): string => String(e instanceof Error ? e.message : e);
const num = (v: number | undefined, unit: string): string => (v === undefined ? 'not reported' : `${Math.round(v * 10) / 10} ${unit}`);

export interface ExtDeps {
  displays(): NativeDisplay[];
  /** The display this app's window is on, and the one the test output is on (null when none). */
  activityId(): number | null;
  outputId(): number | null;
  /** Try a mode for this app's window (or its output) on `d`, with the 15 s keep-or-revert. Resolves true when kept. */
  trialAppMode(d: NativeDisplay, m: NativeMode): Promise<boolean>;
  /** The keep-or-revert dialog for a system change. No answer resolves 'reverted'. */
  confirmKeep(text: string): Promise<KeepRevertOutcome>;
  /** Show a grey ramp with the calibration on `d`. */
  preview(d: NativeDisplay): void;
  calibrationChanged(): void;
  toast(text: string, ms?: number): void;
  refreshDisplays(): Promise<void>;
}

export class ExtDisplayPanel {
  private caps: SystemCaps | null = null;
  private probe: Probe | null = null;
  private running = false;
  private busy = '';
  private dump = '';
  private sysDisplay: number | null = null;
  private calDisplay: string | null = null;
  private pickTestMode: number | null = null;
  private code = '';
  private pairPort = '';
  private connectPort = '';
  private forcePair = false;
  readonly journal: Journal;

  constructor(private readonly root: HTMLElement, private readonly d: ExtDeps, private readonly cal: CalibrationStore, private readonly testModes: TestModeStore, storage: Storage) {
    this.journal = new Journal(storage);
    void SystemDisplay.addListener('helperState', (s) => {
      const was = this.running;
      this.running = s.running;
      if (!s.running) this.probe = null;
      if (was && !s.running && s.reason === 'closed') this.d.toast('The display helper stopped (Wireless debugging turned off or the connection dropped).');
      if (this.isOpen()) this.render();
    }).catch(() => undefined);
  }

  private isOpen(): boolean { return !this.root.hidden; }

  /** Called when the tab opens. */
  async open(): Promise<void> {
    try { this.caps = await SystemDisplay.capabilities(); this.running = this.caps.helperRunning; } catch { this.caps = null; }
    if (this.caps?.connectPort) this.connectPort = String(this.caps.connectPort);
    this.render();
  }

  /** Called when the tab closes: the helper exits with it. */
  close(): void {
    if (this.running) void SystemDisplay.stop().catch(() => undefined);
    this.running = false;
    this.probe = null;
  }

  private run: RunFn = async (op, args) => SystemDisplay.run({ op, args: args ?? {} });

  private async task(label: string, fn: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = label;
    this.render();
    try { await fn(); } catch (e) { this.d.toast(errText(e), 9000); }
    this.busy = '';
    try { this.caps = await SystemDisplay.capabilities(); this.running = this.caps.helperRunning; } catch { /* keep */ }
    this.render();
  }

  render(): void {
    const root = this.root;
    root.replaceChildren();
    const displays = this.d.displays();
    this.renderDisplays(root, displays);
    this.renderPerApp(root, displays);
    this.renderSystem(root, displays);
  }

  // ---- 1. every display --------------------------------------------------------------------------------------------------
  private renderDisplays(root: HTMLElement, displays: NativeDisplay[]): void {
    root.append(h('h2', {}, `Displays (${displays.length})`));
    if (!displays.length) { root.append(h('p', { cls: 'na' }, 'None reported.')); return; }
    for (const x of displays) {
      const tags = [x.isDefault ? 'built-in' : 'external', x.displayId === this.d.activityId() ? 'this app' : '', x.displayId === this.d.outputId() ? 'test output' : '', x.isPresentation ? 'presentation' : '', x.state].filter(Boolean).join(', ');
      const card = h('div', { cls: 'card' }, h('h3', {}, `${x.name} (id ${x.displayId})`), h('p', { cls: 'm' }, tags));
      const p = x.product;
      const rows: [string, string][] = [['Current mode', modeLabel(x.current)]];
      if (x.densityDpi) rows.push(['Density', `${x.densityDpi} dpi`]);
      if (p) {
        rows.push(['Maker (EDID)', p.manufacturerPnpId || 'not reported']);
        rows.push(['Model (EDID)', [p.name, p.productId ? `product ${p.productId}` : ''].filter(Boolean).join(', ') || 'not reported']);
        const year = p.modelYear ? `model year ${p.modelYear}` : p.manufactureYear ? `made ${p.manufactureYear}${p.manufactureWeek ? `, week ${p.manufactureWeek}` : ''}` : 'not reported';
        rows.push(['Year (EDID)', year]);
        rows.push(['Connection', p.connection]);
      } else {
        rows.push(['EDID identity', 'not reported (needs Android 12; most built-in screens have none)']);
      }
      rows.push(['HDR', x.hdrTypes.length ? x.hdrTypes.join(', ') : 'none reported']);
      if (x.hdrTypes.length) {
        rows.push(['HDR peak', num(x.hdr?.maxLuminance, 'cd/m²')]);
        rows.push(['HDR full-frame average', num(x.hdr?.maxAverageLuminance, 'cd/m²')]);
        rows.push(['HDR black', num(x.hdr?.minLuminance, 'cd/m²')]);
      }
      rows.push(['Wide colour gamut', x.wideColorGamut ? 'yes' : 'no']);
      card.append(kv(rows));
      const ul = h('ul', { cls: 'modes' });
      for (const m of sortModes(x.modes)) {
        const extra = [
          m.modeId === x.current.modeId ? 'current' : '',
          m.alternativeRefreshRates?.length ? `seamless ${m.alternativeRefreshRates.map((r) => r.toFixed(0)).join('/')} Hz` : '',
          m.hdrTypes?.length ? `HDR: ${m.hdrTypes.join(', ')}` : '',
        ].filter(Boolean).join(', ');
        ul.append(h('li', {}, `${modeLabel(m)}`, h('small', {}, ` mode ${m.modeId}${extra ? `, ${extra}` : ''}`)));
      }
      card.append(h('p', { cls: 'm' }, `All modes (${x.modes.length})`), ul);
      root.append(card);
    }
  }

  // ---- 2. per-app settings (no setup) ---------------------------------------------------------------------------------
  private renderPerApp(root: HTMLElement, displays: NativeDisplay[]): void {
    root.append(h('h2', {}, 'This app only (no setup)'));
    root.append(h('p', { cls: 'm' }, 'These change only what this app shows. Android and other apps are not touched, and nothing stays when the app closes.'));
    const usable = displays.filter((x) => x.displayId === this.d.activityId() || x.displayId === this.d.outputId());

    // Test mode
    root.append(h('h3', {}, 'Display mode while a test shows'));
    root.append(h('p', { cls: 'm' }, 'The app asks Android for this mode on that display while a test is on screen, and lets go when the test stops. Pick a mode to try it first: you get 15 s to keep it.'));
    for (const x of usable) {
      const key = displayKey(x);
      const want = this.testModes.get(key);
      const row = h('div', { cls: 'row' }, h('span', { cls: 'lbl' }, `${x.name}: ${want ? `${want.width}×${want.height} @ ${want.refreshRate.toFixed(want.refreshRate % 1 ? 2 : 0)} Hz` : 'system default'}`));
      row.append(button(this.pickTestMode === x.displayId ? 'Close' : 'Choose a mode', () => { this.pickTestMode = this.pickTestMode === x.displayId ? null : x.displayId; this.render(); }, 'btn alt'));
      if (want) row.append(button('Use the system default', () => { this.testModes.set(key, null); this.render(); }, 'btn alt'));
      root.append(row);
      if (this.pickTestMode === x.displayId) {
        const g = h('div', { cls: 'grid' });
        for (const m of sortModes(x.modes)) {
          const b = button(modeLabel(m), () => {
            void this.d.trialAppMode(x, m).then((kept) => {
              if (kept) { this.testModes.set(key, { width: m.width, height: m.height, refreshRate: m.refreshRate }); this.pickTestMode = null; this.d.toast(`Tests on ${x.name} now use ${modeLabel(m)}.`); }
              this.render();
            });
          }, `tile mode${m.modeId === x.current.modeId ? ' cur' : ''}`);
          g.append(b);
        }
        root.append(g);
      }
    }
    if (!usable.length) root.append(h('p', { cls: 'na' }, 'No display to set.'));
    const others = displays.filter((x) => !usable.includes(x));
    if (others.length) root.append(h('p', { cls: 'na' }, `${others.map((x) => x.name).join(', ')}: an app can ask for a mode only on a display it draws on. Use the system-wide setting below.`));

    // Calibration
    root.append(h('h3', {}, 'Colour calibration for tests'));
    root.append(h('p', { cls: 'm' }, 'Gamma, brightness and white point applied to this app\'s test output on the chosen display, saved per display. Use it to match glasses to a reference, or to see what a correction would do. It is a lookup table on the test image, not a change to the display.'));
    if (!usable.length) return;
    const keyOf = new Map(usable.map((x) => [displayKey(x), x]));
    if (!this.calDisplay || !keyOf.has(this.calDisplay)) this.calDisplay = displayKey(usable.find((x) => x.displayId === this.d.outputId()) ?? usable[0]);
    const sel = h('select');
    for (const [k, x] of keyOf) sel.append(h('option', { value: k }, x.name));
    sel.value = this.calDisplay;
    sel.addEventListener('change', () => { this.calDisplay = sel.value; this.render(); });
    root.append(h('div', { cls: 'fov-form' }, h('label', { cls: 'fld' }, h('span', { cls: 'fld-l' }, 'Display'), sel)));
    const key = this.calDisplay;
    const c: Calibration = { ...this.cal.get(key) };
    const slider = (label: string, k: keyof Calibration, lo: number, hi: number, step: number, fmt: (v: number) => string): HTMLElement => {
      const out = h('span', { cls: 'val' }, fmt(c[k]));
      const inp = h('input', { type: 'range', min: String(lo), max: String(hi), step: String(step), value: String(c[k]) });
      inp.addEventListener('input', () => {
        c[k] = Number(inp.value);
        out.textContent = fmt(c[k]);
        this.cal.set(key, c);
        this.d.calibrationChanged();
      });
      return h('label', { cls: 'slider' }, h('span', { cls: 'fld-l' }, label), inp, out);
    };
    const pct = (v: number): string => `${Math.round(v * 100)} %`;
    root.append(h('div', { cls: 'sliders' },
      slider('Gamma (1.00 = none; higher darkens mid-tones)', 'gamma', LIMITS.gamma[0], LIMITS.gamma[1], 0.01, (v) => v.toFixed(2)),
      slider('Brightness', 'brightness', LIMITS.brightness[0], LIMITS.brightness[1], 0.01, pct),
      slider('Red', 'red', LIMITS.channel[0], LIMITS.channel[1], 0.005, pct),
      slider('Green', 'green', LIMITS.channel[0], LIMITS.channel[1], 0.005, pct),
      slider('Blue', 'blue', LIMITS.channel[0], LIMITS.channel[1], 0.005, pct)));
    const skip = h('input', { type: 'checkbox', checked: this.cal.skipHdr });
    skip.addEventListener('change', () => { this.cal.skipHdr = skip.checked; this.d.calibrationChanged(); });
    root.append(h('label', { cls: 'check' }, skip, 'Leave HDR tests uncalibrated (a filter can force HDR video to SDR)'));
    const target = keyOf.get(key);
    root.append(h('div', { cls: 'row' },
      button('Preview on this display', () => { if (target) this.d.preview(target); }),
      button('Reset calibration', () => { this.cal.set(key, IDENTITY); this.d.calibrationChanged(); this.render(); }, 'btn alt')));
  }

  // ---- 3. system level, through the helper ----------------------------------------------------------------------------
  private renderSystem(root: HTMLElement, displays: NativeDisplay[]): void {
    root.append(h('h2', {}, 'System display settings (advanced)'));
    root.append(h('div', { cls: 'warnbox' },
      h('p', {}, 'These change Android itself, for every app, and stay until you press Reset display, also after the app closes or the phone restarts.'),
      h('p', {}, 'A wrong mode or resolution can black out the external display. This phone\'s screen stays usable, so the way back is always here: every change asks you to keep it within 15 s, and no answer puts the old value back.'),
      h('p', {}, 'Uninstalling the app does not undo changes. Press Reset display first.')));

    const caps = this.caps;
    if (caps) {
      const rows = capabilityRows({ ...caps, helperRunning: this.running }, this.running ? this.probe : null);
      const t = h('table', { cls: 'kv caps' });
      for (const r of rows) t.append(h('tr', {}, h('td', {}, r.control), h('td', { cls: `st-${r.state}` }, r.state === 'yes' ? 'Works' : r.state === 'no' ? 'Not available' : 'Unknown'), h('td', {}, r.why)));
      root.append(h('h3', {}, 'What works on this phone'), t);
    }

    // Reset display: always reachable while anything is recorded.
    const entries = this.journal.entries();
    if (entries.length) {
      root.append(h('h3', {}, `Changes to undo (${entries.length})`));
      const ul = h('ul', { cls: 'entries' });
      for (const e of entries) ul.append(h('li', {}, h('span', { cls: 's' }, `Back to: ${describe(e.original)}`), h('span', { cls: 't' }, e.at.slice(0, 16).replace('T', ' '))));
      root.append(ul, h('div', { cls: 'row' }, button('Reset display', () => { void this.task('Resetting', () => this.reset()); }, 'btn danger')));
    }

    if (this.busy) root.append(h('p', { cls: 'm busy' }, `${this.busy}...`));
    if (!caps?.wirelessDebuggingSupported) {
      root.append(h('p', { cls: 'na' }, 'Needs Android 11 or newer with Wireless debugging. The per-app settings above work on every phone.'));
      return;
    }
    if (!this.running) { this.renderSetup(root, caps); return; }
    this.renderControls(root, displays);
  }

  private renderSetup(root: HTMLElement, caps: SystemCaps): void {
    root.append(h('h3', {}, caps.hasKey ? 'Start the helper' : 'Set up once'));
    const steps = h('ol', { cls: 'steps' });
    steps.append(
      h('li', {}, 'Connect to any Wi-Fi network (no internet needed). Wireless debugging only runs on Wi-Fi.'),
      h('li', {}, 'Settings, System, Developer options: turn on Wireless debugging. (Developer options: Settings, About phone, tap Build number 7 times.)'));
    if (!caps.hasKey) {
      steps.append(
        h('li', {}, 'Put Settings and this app side by side (split screen or a pop-up window): the pairing code disappears when Settings leaves the screen.'),
        h('li', {}, 'In Wireless debugging, tap Pair device with pairing code. Type the 6-digit code below and tap Pair. The port is found by itself; if not, type the port shown after the colon.'));
    }
    steps.append(h('li', {}, 'Tap Start helper. It runs only while this tab is open.'));
    root.append(steps);

    const field = (label: string, value: string, set: (v: string) => void, opts: Partial<HTMLInputElement> = {}): HTMLElement => {
      const inp = h('input', { type: 'text', value, ...opts });
      inp.addEventListener('input', () => set(inp.value.trim()));
      return h('label', { cls: 'fld' }, h('span', { cls: 'fld-l' }, label), inp);
    };
    if (!caps.hasKey || this.forcePair) {
      root.append(h('div', { cls: 'fov-form' },
        field('Pairing code', this.code, (v) => { this.code = v; }, { inputMode: 'numeric', maxLength: 6, autocomplete: 'off', placeholder: '6 digits' }),
        field('Pairing port (optional)', this.pairPort, (v) => { this.pairPort = v; }, { inputMode: 'numeric', maxLength: 5, placeholder: 'found automatically' }),
        button('Pair', () => { void this.task('Pairing', () => this.pair()); })));
    }
    root.append(h('div', { cls: 'fov-form' },
      field('Wireless debugging port (optional)', this.connectPort, (v) => { this.connectPort = v; }, { inputMode: 'numeric', maxLength: 5, placeholder: 'found automatically' }),
      button('Start helper', () => { void this.task('Starting the helper', () => this.start()); }, caps.hasKey ? 'btn' : 'btn alt')));
    const r = h('div', { cls: 'row' });
    if (caps.hasKey && !this.forcePair) r.append(button('Pair again', () => { this.forcePair = true; this.render(); }, 'btn alt'));
    if (caps.hasKey) r.append(button('Forget this app\'s key', () => { void this.task('Forgetting the key', async () => { await SystemDisplay.forgetKey(); this.d.toast('Key deleted. Also tap Forget on ggxr-test-kit under Paired devices in Wireless debugging.'); }); }, 'btn alt'));
    root.append(r);
    root.append(h('p', { cls: 'm' }, caps.sdkInt >= 33
      ? 'Android 13 or newer: pairing is kept across restarts. After a restart, switch Wireless debugging on again and tap Start helper; no new code is needed.'
      : 'Android 11 and 12: Wireless debugging switches off at every restart and when Wi-Fi changes. The pairing is normally kept, but some Android 11 and 12 phones forget it; then pair again.'));
    root.append(h('p', { cls: 'na' }, 'Android removes pairings that have not been used for 7 days, unless Disable adb authorization timeout is on in Developer options. The helper is part of this app: it connects to this phone only (127.0.0.1), runs as the shell user, and accepts only the display operations listed on this page.'));
  }

  private renderControls(root: HTMLElement, displays: NativeDisplay[]): void {
    const p = this.probe;
    root.append(h('div', { cls: 'row' },
      h('span', { cls: 'lbl' }, `Helper running (uid ${this.caps?.helper?.uid ?? '?'}${this.caps?.connectPort ? `, port ${this.caps.connectPort}` : ''})`),
      button('Stop helper', () => { void this.task('Stopping', async () => { await SystemDisplay.stop(); this.running = false; this.probe = null; }); }, 'btn alt')));
    if (!p) { root.append(h('p', { cls: 'm' }, 'Checking what this phone supports...')); return; }

    if (this.sysDisplay === null || !displays.some((x) => x.displayId === this.sysDisplay)) {
      this.sysDisplay = (displays.find((x) => !x.isDefault) ?? displays[0])?.displayId ?? 0;
    }
    const sel = h('select');
    for (const x of displays) sel.append(h('option', { value: String(x.displayId) }, `${x.name} (id ${x.displayId}${x.isDefault ? ', this phone' : ''})`));
    sel.value = String(this.sysDisplay);
    sel.addEventListener('change', () => { this.sysDisplay = Number(sel.value); this.render(); });
    root.append(h('div', { cls: 'fov-form' }, h('label', { cls: 'fld' }, h('span', { cls: 'fld-l' }, 'Display'), sel)));
    const x = displays.find((y) => y.displayId === this.sysDisplay);
    if (!x) return;
    if (x.isDefault) root.append(h('p', { cls: 'warn-inline' }, 'This is the phone\'s own screen. A bad change here is harder to undo: if the screen goes wrong, wait 15 s and it reverts.'));

    const change = (v: SysValue): void => {
      void this.task('Applying', async () => {
        const r = await changeWithKeep(v, this.journal, { run: this.run, confirm: (t) => this.d.confirmKeep(t) });
        if (r.outcome === 'failed') this.d.toast(`Not changed: ${r.message}`, 9000);
        else if (r.outcome === 'reverted') this.d.toast('Put back.');
        else if (r.outcome === 'unchanged') this.d.toast('Already set.');
        await this.loadProbe();
        await this.d.refreshDisplays();
      });
    };

    // System-wide preferred mode
    root.append(h('h3', {}, 'Preferred display mode (system wide)'));
    if (p.userMode) {
      root.append(h('p', { cls: 'm' }, 'Android uses this mode for the display for every app, and keeps it after a restart. Apps that ask for their own mode can still override it.'));
      const g = h('div', { cls: 'grid' });
      for (const m of sortModes(x.modes)) g.append(button(modeLabel(m), () => change({ kind: 'user-mode', display: x.displayId, mode: { width: m.width, height: m.height, refresh: m.refreshRate } }), `tile mode${m.modeId === x.current.modeId ? ' cur' : ''}`));
      root.append(g, h('div', { cls: 'row' }, button('Back to the system default', () => change({ kind: 'user-mode', display: x.displayId, mode: null }), 'btn alt')));
    } else root.append(h('p', { cls: 'na' }, 'Not available on this phone (needs Android 13).'));

    // wm size / density
    root.append(h('h3', {}, 'Resolution and density override'));
    if (p.wmSize && p.wmPerDisplay) {
      root.append(h('p', { cls: 'm' }, 'Renders the display\'s content at another size and scales it to the panel (wm size), or changes how big things are drawn (wm density). The panel\'s real mode does not change.'));
      const sizes = [...new Set(sortModes(x.modes).map((m) => `${m.width}x${m.height}`))];
      let size = sizes[0] ?? '1920x1080';
      const sizeIn = h('input', { type: 'text', value: size, inputMode: 'text', maxLength: 11 });
      sizeIn.addEventListener('input', () => { size = sizeIn.value.trim(); });
      const dens = h('input', { type: 'text', value: String(x.densityDpi || 320), inputMode: 'numeric', maxLength: 4 });
      root.append(h('div', { cls: 'fov-form' },
        h('label', { cls: 'fld' }, h('span', { cls: 'fld-l' }, 'Size (width x height)'), sizeIn),
        button('Apply size', () => { if (/^\d{3,5}x\d{3,5}$/.test(size)) change({ kind: 'wm-size', display: x.displayId, size }); else this.d.toast('Type the size as 1920x1080.'); }),
        button('Default size', () => change({ kind: 'wm-size', display: x.displayId, size: null }), 'btn alt')));
      if (p.wmDensity) {
        root.append(h('div', { cls: 'fov-form' },
          h('label', { cls: 'fld' }, h('span', { cls: 'fld-l' }, 'Density (dpi, 72 to 1000)'), dens),
          button('Apply density', () => { const v = Number(dens.value); if (Number.isInteger(v) && v >= 72 && v <= 1000) change({ kind: 'wm-density', display: x.displayId, density: v }); else this.d.toast('Density is a whole number from 72 to 1000.'); }),
          button('Default density', () => change({ kind: 'wm-density', display: x.displayId, density: null }), 'btn alt')));
      }
    } else root.append(h('p', { cls: 'na' }, 'Not available on this phone (wm has no per-display size here).'));

    // Settings
    root.append(h('h3', {}, 'Desktop and window settings'));
    for (const [key, info] of Object.entries(SETTING_INFO)) {
      const cur = p.settings[key];
      if (p.sdk < info.minSdk || (info.onlyIfPresent && cur === null)) continue;
      const on = cur === '1';
      root.append(h('div', { cls: 'row' },
        h('span', { cls: 'lbl' }, `${info.label}: ${on ? 'on' : cur === null ? 'not set (off)' : 'off'}`),
        button(on ? 'Turn off' : 'Turn on', () => change({ kind: 'setting', key, value: on ? '0' : '1' }), 'btn alt')));
      root.append(h('p', { cls: 'na' }, `${info.note}${info.needsReboot ? ' Takes effect after a restart; Reset display also needs a restart to take effect.' : ''}`));
    }

    root.append(h('h3', {}, 'Display service report'));
    const ta = h('textarea', { cls: 'out', readOnly: true, value: this.dump });
    root.append(h('div', { cls: 'row' }, button('Read dumpsys display', () => {
      void this.task('Reading', async () => {
        const r = await this.run('dumpsys-display');
        this.dump = r.results?.[0]?.out ?? r.error ?? '';
      });
    }, 'btn alt')), ta);
  }

  // ---- actions -----------------------------------------------------------------------------------------------------------
  private async pair(): Promise<void> {
    if (!/^\d{6}$/.test(this.code)) throw new Error('The pairing code is the 6 digits shown on the phone.');
    const port = this.pairPort ? Number(this.pairPort) : undefined;
    if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error('The port is the number after the colon, for example 37123.');
    await SystemDisplay.pair({ code: this.code, ...(port ? { port } : {}) });
    this.code = '';
    this.pairPort = '';
    this.forcePair = false;
    this.d.toast('Paired. Now tap Start helper.');
  }

  private async start(): Promise<void> {
    const port = this.connectPort ? Number(this.connectPort) : undefined;
    if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error('The port is the number after the colon on the Wireless debugging screen.');
    const s = await SystemDisplay.start(port ? { port } : {});
    this.running = s.running;
    if (s.connectPort) this.connectPort = String(s.connectPort);
    await this.loadProbe();
  }

  private async loadProbe(): Promise<void> {
    const r = await this.run('probe');
    if (!r.ok || !r.results) throw new Error(r.error ?? 'The helper could not check this phone.');
    this.probe = parseProbe(r.results);
  }

  private async reset(): Promise<void> {
    if (!this.running) await this.start();
    const out = await resetAll(this.journal, this.run);
    if (out.failed.length) this.d.toast(`Could not undo: ${out.failed.join('; ')}. Try Reset display again.`, 10000);
    else this.d.toast(`Display reset (${out.restored.length} change${out.restored.length === 1 ? '' : 's'} undone).`);
    if (this.running) await this.loadProbe();
    await this.d.refreshDisplays();
  }
}
