// SPDX-License-Identifier: GPL-3.0-only
// Guided Quick check (P4): runs QUICK_STEPS on the target display, asks the questions in the test window, the panel and
// the phone remote, then shows the summary and saves the report. The logic is in core/ui/quickcheck.ts.
import type { DisplayDescriptor, GgxrApi, MeasuredHz, QuickPrompt } from '../../app/shared';
import type { RemoteState } from '../../app/shared';
import { friendlyName } from '../../app/display-name';
import type { ColourReadout } from './colour-readout';
import { btn, h } from './dom';
import {
  ASKED_STEPS, QUICK_STEPS, analyse, applyKey, freshTarget, promptFor, scoreData, summaryText,
  type Answers, type QuickDisplay, type QuickInput, type QuickMeasured, type QuickResult, type QuickStep,
} from './quickcheck';
import { BADGE_DATA_URI, DOT_CLASS, benchRows, reportHtml, reportJson, reportStem } from './quickreport';
import { CLASS_LABEL, deviceKeyOf, newEntryId } from './scorecard';
import { powerLatest, powerReport, type PowerReport } from '../power/data';

export interface QuickDeps {
  api: GgxrApi;
  /** The right-pane screen. */
  screen: HTMLElement;
  modal: HTMLElement;
  modalBody: HTMLElement;
  display(): DisplayDescriptor | null;
  showScreen(): void;
  /** The run started / ended (the panel updates Open / Close and the remote). */
  onRunning(running: boolean): void;
  onChange(): void;
  appVersion?: string;
  /** Gamut, HDR and EDID readout for the report. */
  colour?(d: DisplayDescriptor): ColourReadout;
}

export interface QuickCheck {
  start(): void;
  /** An answer key from the panel buttons or the remote. */
  answer(key: string): void;
  end(): void;
  running(): boolean;
  /** For the remote state. */
  remote(): RemoteState['quick'] | null;
  /** Show the summary modal for a saved fixture (QA). */
  showFixture(input: QuickInput, saved: { dir: string; htmlPath: string; jsonPath: string } | null): void;
  /** The test window was closed (Esc). */
  windowClosed(): void;
  /** Redraw the right-pane screen. */
  render(): void;
  /** QA: start and jump to this step (the test window is not needed). */
  qaStart(step: number): void;
}

export function toQuickDisplay(d: DisplayDescriptor, hdr: boolean | null): QuickDisplay {
  return {
    name: friendlyName(d.label, d.identity), pixels: d.pixels, refreshRate: d.refreshRate, scaleFactor: d.scaleFactor,
    colorDepth: d.colorDepth, primary: d.primary, hdr, ...(d.identity ? { identity: d.identity } : {}),
  };
}

export function initQuickCheck(q: QuickDeps): QuickCheck {
  const { api } = q;
  let on = false;
  let closing = false;
  let idx = 0;
  let display: DisplayDescriptor | null = null;
  let answers: Answers = {};
  let hdr: boolean | null = null;
  let reports: MeasuredHz[] = [];
  let timer: number | undefined;
  let colorTimer: number | undefined;
  let colorIdx = 0;
  let startedAt = 0;
  let tickTimer: number | undefined;
  let runStartedAt = 0;
  const unsubs: (() => void)[] = [];

  const step = (): QuickStep => QUICK_STEPS[Math.min(idx, QUICK_STEPS.length - 1)];
  const askedNumber = (): number => ASKED_STEPS.findIndex((s) => s.id === step().id) + 1;

  function prompt(): QuickPrompt | null {
    const s = step();
    if (!on || s.kind === 'timing') return null;
    const v = promptFor(s);
    return {
      id: s.id, step: `Question ${askedNumber()} of ${ASKED_STEPS.length}: ${s.title}`, question: v.question, ...(v.hint ? { hint: v.hint } : {}),
      kind: v.kind, options: v.options, canBack: askedNumber() > 1,
    };
  }

  function clearTimers(): void {
    window.clearTimeout(timer); timer = undefined;
    window.clearInterval(colorTimer); colorTimer = undefined;
  }

  function open(s: QuickStep): void {
    if (!display) return;
    const views = s.view ? { view: s.view } : undefined;
    void api.openTest(display.id, s.testId, { ...(s.params ?? {}) }, views);
  }

  function runStep(i: number): void {
    clearTimers();
    idx = i;
    const s = step();
    api.testPrompt(null);
    open(s);
    if (s.kind === 'timing') {
      reports = [];
      startedAt = Date.now();
      // Warm-up (about 2 s) plus the measurement.
      timer = window.setTimeout(() => runStep(1), ((s.seconds ?? 10) + 3) * 1000);
    } else {
      // Give the window a moment to mount before the question appears.
      timer = window.setTimeout(() => { api.testPrompt(prompt()); publish(); }, 700);
      if (s.kind === 'colors' && s.colors) {
        colorIdx = 0;
        colorTimer = window.setInterval(() => {
          colorIdx = (colorIdx + 1) % s.colors!.length;
          api.updateParams({ color: s.colors![colorIdx] });
          render();
        }, (s.secondsEach ?? 3) * 1000);
      }
    }
    render();
    publish();
  }

  function publish(): void { q.onChange(); }

  function measured(): QuickMeasured | null {
    const rs = reports.filter((r) => r.hz > 0);
    if (rs.length === 0) return null;
    const hzs = rs.map((r) => r.hz).sort((a, b) => a - b);
    const mismatch = [...rs].reverse().find((r) => r.pacingMismatch)?.pacingMismatch ?? null;
    return {
      hz: hzs[Math.floor(hzs.length / 2)],
      jitterMs: Math.max(...rs.map((r) => r.jitterMs)),
      missed: Math.max(...rs.map((r) => r.missed)),
      pacingMismatch: mismatch,
      seconds: QUICK_STEPS[0].seconds ?? 10,
    };
  }

  function onKey(key: string): void {
    if (!on) return;
    const s = step();
    if (s.kind === 'timing') return;
    const r = applyKey(s, key);
    if (!r) return;
    if (r.kind === 'back') {
      if (askedNumber() > 1) { runStep(idx - 1); }
      return;
    }
    if (r.kind === 'answer') answers = { ...answers, [s.id]: r.value };
    else answers = { ...answers, [s.id]: undefined };
    if (idx + 1 >= QUICK_STEPS.length) { void finish(true); return; }
    runStep(idx + 1);
  }

  function input(completed: boolean): QuickInput {
    return { display: toQuickDisplay(display!, hdr), measured: measured(), answers, completed };
  }

  async function finish(completed: boolean): Promise<void> {
    if (!on) return;
    const disp = display;
    clearTimers();
    closing = true;
    api.testPrompt(null);
    api.closeTest();
    on = false;
    unsub();
    q.onRunning(false);
    publish();
    if (!disp) return;
    // Re-read the descriptor now: the identity may have arrived during the run.
    display = await freshTarget(api, disp);
    const inp = input(completed);
    const res = analyse(inp);
    const at = new Date();
    const pw = await powerOf(display);
    const meta = { ...(pw ? { power: pw } : {}), ...(q.colour ? { colour: q.colour(display) } : {}), at: at.toISOString(), ...(q.appVersion ? { appVersion: q.appVersion } : {}), flavor: __GGXR_FLAVOR__ };
    let saved: { dir: string; htmlPath: string; jsonPath: string } | null = null;
    try {
      const r = await api.reportSave({ deviceName: inp.display.name, stem: reportStem(at, inp.display.name), html: reportHtml(inp, res, meta), json: JSON.stringify(reportJson(inp, res, meta), null, 2) });
      if (r.ok && r.dir && r.htmlPath && r.jsonPath) saved = { dir: r.dir, htmlPath: r.htmlPath, jsonPath: r.jsonPath };
    } catch { /* shown as "not saved" below */ }
    try {
      await api.scorecardAddEntry(disp.id, { id: newEntryId(at), at: at.toISOString(), kind: 'quick-check', data: scoreData(inp, res, saved ? { reportPath: saved.htmlPath } : {}) });
    } catch { /* the scorecard is a bonus */ }
    closing = false;
    renderModal(inp, res, saved, pw);
    render();
    api.log('quick-done', { completed, issues: res.issueCount, headline: res.headline, summary: summaryText(res), saved, answers: inp.answers, measured: inp.measured, elapsedS: Math.round((Date.now() - runStartedAt) / 1000) });
  }

  /** Saved power results of this display, only while Estimated power is turned on. */
  async function powerOf(disp: DisplayDescriptor): Promise<PowerReport | undefined> {
    try {
      if (typeof api.power !== 'object' || !(await api.power.enabled())) return undefined;
      const key = deviceKeyOf({ label: disp.label, pixels: disp.pixels, ...(disp.identity ? { identity: disp.identity } : {}) });
      return powerReport(powerLatest((await api.scorecardLoad()).find((c) => c.deviceKey === key) ?? { entries: [] }));
    } catch { return undefined; }
  }

  function unsub(): void { while (unsubs.length) unsubs.pop()!(); }

  // ---- screen ---------------------------------------------------------------------------------------------------------
  function render(): void {
    const root = q.screen;
    root.replaceChildren();
    root.append(h('h2', 'screen-title', 'Quick check'));
    if (!on) { root.append(h('div', 'muted', 'Not running'), btn('Start the Quick check', () => start(), 'primary')); return; }
    const s = step();
    const total = QUICK_STEPS.length;
    const bar = h('div', 'qc-progress');
    const fill = h('div', 'qc-fill');
    fill.style.width = `${Math.round((idx / total) * 100)}%`;
    bar.append(fill);
    root.append(bar, h('div', 'muted small', s.kind === 'timing' ? `Step 1 of ${total}: ${s.title}` : `Step ${idx + 1} of ${total}: ${s.title}`));
    if (s.kind === 'timing') {
      const left = Math.max(0, Math.round(((s.seconds ?? 10) + 3) - (Date.now() - startedAt) / 1000));
      root.append(h('div', 'qc-q', 'Measuring the frame rate'), h('div', 'muted', `${left} s. Nothing to do, just watch the screen.`));
    } else {
      const v = promptFor(s);
      root.append(h('div', 'qc-q', v.question));
      if (v.hint) root.append(h('div', 'muted', v.hint));
      if (s.kind === 'colors' && s.colors) root.append(h('div', 'muted small', `Showing colour ${colorIdx + 1} of ${s.colors.length}, changes every ${s.secondsEach ?? 3} s`));
      const opts = h('div', 'qc-opts');
      for (const o of v.options) opts.append(btn(o.label, () => onKey(o.key), 'qc-opt'));
      root.append(opts);
      const nav = h('div', 'row');
      const back = btn('Back', () => onKey('back'));
      back.disabled = askedNumber() <= 1;
      nav.append(back, btn('Skip', () => onKey('skip')));
      root.append(nav);
      root.append(h('div', 'muted small', 'In the test window: Y or N, or 1 to 5. S skips and Backspace goes back. Controller: A is yes, B is no, X skips, Y goes back one question; for 1 to 5 use the D-pad, then A.'));
    }
    root.append(h('div', 'row'));
    (root.lastElementChild as HTMLElement).append(btn('End now', () => { void finish(false); }));
    root.append(h('div', 'muted small', 'Esc in the test window also ends the check. The summary covers what was done.'));
  }

  function renderModal(inp: QuickInput, res: QuickResult, saved: { dir: string; htmlPath: string; jsonPath: string } | null, pw?: PowerReport): void {
    const body = q.modalBody;
    body.replaceChildren();
    const sheet = h('div', 'sheet');
    const head = h('div', 'sheet-head');
    const logo = h('img');
    logo.src = BADGE_DATA_URI;
    logo.alt = 'GG';
    logo.width = 32;
    logo.height = 32;
    const who = h('div', 'who');
    const at = new Date();
    who.append(h('div', 'dev', inp.display.name), h('div', 'when', at.toLocaleString()));
    head.append(logo, who);
    sheet.append(head);

    const sum = h('div', 'sec');
    sum.append(h('div', 'qm-head', res.headline), h('p', 'qm-sum', summaryText(res)));
    sheet.append(sum);

    const bench = h('div', 'bench');
    bench.append(h('div', 'h', ''), h('div', 'h r', 'Measured'), h('div', 'h r', 'Native or claimed'));
    for (const r of benchRows(inp)) {
      const m = h('div', 'm');
      if (r.measured === null) { m.textContent = 'not measured'; m.style.color = 'var(--text-3)'; } else m.append(h('span', 'live-dot stale'), r.measured);
      bench.append(h('div', 'l', r.label), m, h('div', 'c', r.reference));
    }
    sheet.append(bench);

    const list = h('ul', 'qm-issues');
    if (res.issues.length === 0) {
      const li = h('li', 'none');
      li.append(h('span', 'dot ok'), h('div', 't', 'Nothing to report'));
      list.append(li);
    }
    for (const i of res.issues) {
      const li = h('li');
      const dot = h('span', `dot ${DOT_CLASS[i.severity]}`);
      dot.title = i.severity === 'bad' ? 'Problem' : i.severity === 'warn' ? 'Worth a look' : 'Note';
      const txt = h('div');
      txt.append(h('div', 't', i.title), h('div', 'qm-adv', i.detail));
      if (i.fix) txt.append(h('div', 'qm-fix', i.fix));
      li.append(dot, txt);
      list.append(li);
    }
    sheet.append(list);

    if (pw) {
      const box = h('div', 'sec');
      box.append(h('div', 'qm-head', 'Estimated power'));
      if (pw.rows.length === 0) box.append(h('div', 'muted', 'Nothing measured for this display yet. Open the Scorecard to measure it'));
      for (const r of pw.rows) {
        const line = h('div', 'pw-result');
        line.append(h('span', '', r.label), h('span', 'mono', r.value), h('span', `val-class ${r.cls}`, CLASS_LABEL[r.cls]), h('span', 'muted small', r.detail));
        box.append(line);
      }
      for (const n of pw.notes) box.append(h('div', 'muted small', n));
      sheet.append(box);
    }

    const foot = h('div', 'qm-saved');
    if (saved) {
      foot.append(h('div', 'muted small', 'Saved report'), h('div', 'path', saved.htmlPath));
      const row = h('div', 'row');
      row.style.marginTop = '0';
      row.append(btn('Open folder', () => { void api.showInFolder(saved.htmlPath); }, 'primary'));
      foot.append(row);
    } else foot.append(h('div', 'warn', 'The report could not be saved'));
    sheet.append(foot);
    body.append(sheet);
    q.modal.hidden = false;
  }

  function start(): void { void startAsync(); }

  async function startAsync(): Promise<void> {
    const cached = q.display();
    if (!cached || on) return;
    // Fresh display data (the EDID identity can arrive after the panel first listed the displays).
    const d = await freshTarget(api, cached);
    if (on) return;
    display = d;
    runStartedAt = Date.now();
    answers = {};
    hdr = null;
    reports = [];
    on = true;
    closing = false;
    q.onRunning(true);
    q.showScreen();
    unsub();
    unsubs.push(
      api.onPromptAnswer((k) => onKey(k)),
      api.onMeasuredHz((m) => { if (on && step().kind === 'timing' && m && m.displayId === display?.id) { reports.push(m); render(); } }),
      api.onTestLog((e) => {
        if (!on || e.event !== 'mounted' || hdr !== null) return;
        const dd = (e.data as { display?: { hdr?: boolean } } | undefined)?.display;
        if (dd && typeof dd.hdr === 'boolean') hdr = dd.hdr;
      }),
    );
    runStep(0);
    window.clearInterval(tickTimer);
    tickTimer = window.setInterval(() => { if (!on) { window.clearInterval(tickTimer); return; } if (step().kind === 'timing') render(); }, 1000);
  }

  return {
    start,
    answer: onKey,
    end() { void finish(false); },
    running: () => on,
    remote() {
      const p = prompt();
      return p ? { question: `${p.step}. ${p.question}`, options: p.options.map((o) => ({ key: o.key, label: o.label })).concat([{ key: 'skip', label: 'Skip' }]) } : null;
    },
    showFixture(inp, saved) { renderModal(inp, analyse(inp), saved); },
    windowClosed() { if (on && !closing) void finish(false); },
    render,
    qaStart(i) { void startAsync().then(() => { window.clearTimeout(timer); runStep(Math.max(0, Math.min(QUICK_STEPS.length - 1, i))); }); },
  };
}
