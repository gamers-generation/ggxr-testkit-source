// SPDX-License-Identifier: GPL-3.0-only
// Shootout screen (P4): playlists, editor, and the runner. The runner starts each step with lanSyncRun, so every device
// (and the local window when there are no peers) does the same step on the same frame.
import type { DisplayDescriptor, GgxrApi } from '../../app/shared';
import type { Playlist, PlaylistStep } from '../types';
import { isSuite, type RegistryEntry } from '../runner/loader';
import { defaultParams } from '../runner/params';
import { slateTotalMs } from '../runner/overlay';
import { friendlyName } from '../../app/display-name';
import { icon } from './icons';
import { btn, checkbox, debounce, h, labelled, numInput, select, textInput } from './dom';
import { renderParams } from './params';
import {
  PRESET_ID, copyPlaylist, isPreset, newBlankPlaylist, presetPlaylist, shootoutDefaults, stepTitle,
} from './playlist';
import { PlaylistRunner, remainingSec, type RunnerState, type StartedRun } from './playlist-runner';
import { searchResults } from './order';

export interface ShootoutDeps {
  api: GgxrApi;
  root: HTMLElement;
  entries: RegistryEntry[];
  displays(): DisplayDescriptor[];
  selectedDisplay(): number | null;
  /** Called on every runner / selection change (the panel republishes the remote state). */
  onChange(): void;
  /** The run closed or moved the test window: the panel's Open / Close buttons follow. */
  onRunning(running: boolean): void;
}

export interface Shootout {
  show(): void;
  runner: PlaylistRunner;
  /** Start the selected playlist (or the one with this id). */
  start(id?: string): void;
  stop(): void;
  next(): void;
  windowClosed(): void;
  selected(): Playlist;
  /** Panel state for the remote: title, step, steps, running, remaining seconds. */
  remote(): { title: string; step: number; steps: number; running: boolean; remainingSec?: number } | null;
  /** QA: run the preset with these durations (see app/qa.ts). */
  qaRun(stepSec: number, countdownSec: number): void;
  /** QA: select the first user playlist (and open its editor). */
  qaSelect(userFirst: boolean, edit: boolean): Promise<void>;
}

export function initShootout(d: ShootoutDeps): Shootout {
  const { api, root } = d;
  const byId = new Map(d.entries.map((e) => [e.manifest.id, e]));
  const titleOf = (testId: string, view?: string): string => {
    const t = byId.get(view ?? testId) ?? byId.get(testId);
    return t?.manifest.title ?? testId;
  };

  let user: Playlist[] = [];
  const preset = presetPlaylist();
  let selectedId = PRESET_ID;
  let editing = false;
  let pickerText = '';
  const openParams = new Set<number>();
  const openMore = new Set<number>();
  let runSeq = 0;
  let lastLog = '';
  let tick: number | undefined;

  const all = (): Playlist[] => [preset, ...user];
  const current = (): Playlist => all().find((p) => p.id === selectedId) ?? preset;
  const save = debounce(() => { void api.playlistsSave(user).catch(() => undefined); }, 400);

  const displayLabel = (): string => {
    const disp = d.displays().find((x) => x.id === d.selectedDisplay());
    return disp ? friendlyName(disp.label, disp.identity) : '';
  };

  const runner = new PlaylistRunner({
    start: async (run): Promise<StartedRun | null> => {
      const displayId = d.selectedDisplay();
      const r = await api.lanSyncRun(run, displayId !== null ? { displayId } : {});
      const host = r.peers.find((p) => p.id === 'host') ?? r.peers[0];
      return {
        startAtWallMs: r.startAtHostWallMs,
        ...(host?.revealWallMs !== undefined ? { revealWallMs: host.revealWallMs } : {}),
        ...(host?.errorMs !== undefined ? { errorMs: host.errorMs } : {}),
        spreadMs: r.spreadMs,
      };
    },
    stop: () => { api.lanStopRun(); api.closeTest(); },
    now: () => performance.timeOrigin + performance.now(),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (hnd) => window.clearTimeout(hnd as number),
    nextRunId: () => `pl-${Date.now().toString(36)}-${++runSeq}`,
    titleOf,
    fallbackDeviceLabel: displayLabel,
    onChange: (s) => { d.onRunning(s.running); schedule(); render(); d.onChange(); },
    onStepStarted: (l) => {
      lastLog = `Step ${l.index + 1} started${l.revealWallMs !== undefined ? `, revealed ${l.revealWallMs - l.startAtWallMs >= 0 ? '+' : ''}${(l.revealWallMs - l.startAtWallMs).toFixed(1)} ms after the scheduled time` : ''}${l.spreadMs !== undefined && l.spreadMs > 0 ? `, spread ${l.spreadMs.toFixed(1)} ms` : ''}`;
      api.log('qa-step', { index: l.index, testId: l.testId, label: l.label, startAtWallMs: l.startAtWallMs, revealWallMs: l.revealWallMs ?? null, errorMs: l.errorMs ?? null, spreadMs: l.spreadMs ?? null });
    },
  });

  /** Re-render once a second while running (time left). */
  function schedule(): void {
    const on = runner.state.running;
    if (on && tick === undefined) tick = window.setInterval(() => { render(); d.onChange(); }, 1000);
    if (!on && tick !== undefined) { window.clearInterval(tick); tick = undefined; }
  }

  // ---- editing --------------------------------------------------------------------------------------------------------
  function edit(fn: (p: Playlist) => void): void {
    const p = user.find((x) => x.id === selectedId);
    if (!p) return;
    fn(p);
    save();
    render();
  }

  function addStep(testId: string, picked?: string, params?: Record<string, unknown>): void {
    const view = picked ?? byId.get(testId)?.manifest.views?.[0];
    const step: PlaylistStep = { testId, durationSec: 15, slate: true, ...(view ? { view } : {}), ...(params ? { params: { ...params } } : {}) };
    edit((p) => { p.steps.push(step); });
  }

  function move(i: number, delta: -1 | 1): void {
    edit((p) => {
      const j = i + delta;
      if (j < 0 || j >= p.steps.length) return;
      [p.steps[i], p.steps[j]] = [p.steps[j], p.steps[i]];
      const a = openParams.has(i), b = openParams.has(j);
      openParams.delete(i); openParams.delete(j);
      if (a) openParams.add(j);
      if (b) openParams.add(i);
    });
  }

  function newPlaylist(copyOf?: Playlist): void {
    const p = copyOf ? copyPlaylist(copyOf) : newBlankPlaylist();
    user.push(p);
    selectedId = p.id;
    editing = true;
    save();
    render();
  }

  // ---- rendering --------------------------------------------------------------------------------------------------------
  function paramsBlock(step: PlaylistStep, i: number, readOnly: boolean): HTMLElement {
    const box = h('div', 'step-params');
    const base = byId.get(step.testId);
    if (!base) { box.append(h('div', 'warn small', `Test "${step.testId}" is not in this build`)); return box; }
    const target = step.view ? byId.get(step.view) ?? base : base;
    const specs = target.manifest.params ?? [];
    if (specs.length === 0) { box.append(h('div', 'muted small', 'This test has no settings')); return box; }
    const defaults = { ...defaultParams(specs), ...shootoutDefaults(step.testId) };
    const vals = { ...defaults, ...(step.params ?? {}) };
    const form = h('div');
    renderParams(form, readOnly ? [] : specs, vals, (key, value) => edit((p) => { p.steps[i].params = { ...(p.steps[i].params ?? {}), [key]: value }; }), { defaults, actions: false, open: openMore.has(i), onToggle: (open) => { if (open) openMore.add(i); else openMore.delete(i); } });
    if (readOnly) box.append(h('div', 'muted small', specs.map((s) => `${s.label}: ${String(vals[s.key])}`).join(' · ')));
    else box.append(form);
    return box;
  }

  function stepRow(pl: Playlist, step: PlaylistStep, i: number, ro: boolean): HTMLElement {
    const st = runner.state;
    const isCur = st.playlistId === pl.id && (st.running || st.finished) && st.index === i;
    const done = st.playlistId === pl.id && (st.running || st.finished) && (st.index > i || (st.finished && st.index === i));
    const wrap = h('div', 'step-wrap');
    const row = h('div', 'step' + (isCur ? ' cur' : '') + (done && !isCur ? ' done' : ''));
    const mark = h('span', 'step-mark');
    if (isCur) mark.append(icon(st.starting ? 'loader' : 'play')); else if (done) mark.append(icon('check')); else mark.textContent = String(i + 1);
    row.append(mark);
    const entry = byId.get(step.testId);
    const title = stepTitle(step, titleOf);
    if (ro) {
      const name = h('span', 'step-name', title);
      const sub = h('span', 'step-sub muted', subTitle(step));
      row.append(name, sub);
      const dur = step.durationSec > 0 ? `${step.durationSec} s` : 'wait';
      row.append(h('span', 'step-dur', dur + (step.slate === false ? '' : ' + slate')));
      if (isCur && st.running && !st.starting) {
        const left = remainingSec(st, performance.timeOrigin + performance.now());
        row.append(h('span', 'step-left', left === undefined ? 'waiting for Next' : `${left} s left`));
      } else if (isCur && st.starting) row.append(h('span', 'step-left', 'starting'));
      // read-only rows can still show their settings
      const pb = btn(openParams.has(i) ? 'Hide' : 'Settings', () => { if (openParams.has(i)) openParams.delete(i); else openParams.add(i); render(); }, 'mini');
      row.append(pb);
      wrap.append(row);
      if (openParams.has(i)) wrap.append(paramsBlock(step, i, true));
      return wrap;
    }
    const label = textInput(step.label ?? '', (v) => edit2((p) => { p.steps[i].label = v.trim() ? v : undefined; }), { placeholder: titleOf(step.testId, step.view), size: 22, maxLength: 80 });
    label.className = 'step-label';
    row.append(label);
    if (entry && isSuite(entry)) {
      const views = (entry.manifest.views ?? []).map((v) => ({ value: v, label: titleOf(v) }));
      row.append(select(views, step.view ?? views[0]?.value ?? '', (v) => edit((p) => { p.steps[i].view = v; p.steps[i].params = {}; })));
    } else row.append(h('span', 'step-sub muted', titleOf(step.testId)));
    const dur = numInput(step.durationSec, (v) => edit2((p) => { p.steps[i].durationSec = Math.max(0, v ?? 0); }), { min: 0, max: 3600, step: 1, width: 62 });
    dur.title = 'Seconds (0 = wait for Next)';
    row.append(dur, h('span', 'muted small', 's'));
    const sl = checkbox(step.slate !== false, (v) => edit2((p) => { p.steps[i].slate = v; }));
    const sll = h('label', 'step-slate');
    sll.title = 'Play the sync slate before this step';
    sll.append(sl, h('span', '', 'Slate'));
    row.append(sll);
    row.append(
      iconBtn('arrow-up', () => move(i, -1), 'Move up'), iconBtn('arrow-down', () => move(i, 1), 'Move down'),
      btn(openParams.has(i) ? 'Hide' : 'Settings', () => { if (openParams.has(i)) openParams.delete(i); else openParams.add(i); render(); }, 'mini'),
      iconBtn('x', () => edit((p) => { p.steps.splice(i, 1); openParams.clear(); }), 'Remove step'),
    );
    wrap.append(row);
    if (openParams.has(i)) wrap.append(paramsBlock(step, i, false));
    return wrap;
  }

  function iconBtn(name: Parameters<typeof icon>[0], onClick: () => void, title: string): HTMLButtonElement {
    const b = btn('', onClick, 'mini', title);
    b.setAttribute('aria-label', title);
    b.append(icon(name));
    return b;
  }

  function subTitle(step: PlaylistStep): string {
    const a = titleOf(step.testId);
    const b = step.view ? titleOf(step.testId, step.view) : '';
    return b && b !== a ? `${a}, ${b}` : a;
  }

  /** Edit without re-rendering (typing in a text or number field). */
  function edit2(fn: (p: Playlist) => void): void {
    const p = user.find((x) => x.id === selectedId);
    if (!p) return;
    fn(p);
    save();
    renderStatus();
  }

  let statusEl: HTMLElement | null = null;
  function statusText(): string {
    const st = runner.state;
    const pl = current();
    if (st.running && st.playlistId === pl.id) {
      const left = remainingSec(st, performance.timeOrigin + performance.now());
      const t = st.starting ? 'starting' : left === undefined ? 'waiting for Next' : `${left} s left`;
      return `Step ${st.index + 1} of ${st.total}: ${st.stepLabel} · ${t}`;
    }
    if (st.error) return st.error;
    if (st.finished && st.playlistId === pl.id) return `Finished. ${lastLog}`;
    const slateS = slateTotalMs({ flash: true, beep: true, countdownSec: pl.slate.countdownSec, label: '' }) / 1000;
    const total = pl.steps.reduce((acc, x) => acc + x.durationSec + (x.slate === false ? 0 : slateS) + 2, 0);
    const mins = Math.max(1, Math.round(total / 60));
    return `${pl.steps.length} step${pl.steps.length === 1 ? '' : 's'}, about ${mins} min with slates and gaps`;
  }
  function renderStatus(): void { if (statusEl) statusEl.textContent = statusText(); }

  function settingsBlock(pl: Playlist): HTMLElement {
    const box = h('div', 'pl-settings');
    const ov = h('fieldset', 'pl-set');
    ov.append(h('legend', '', 'Overlay on the test window'));
    ov.append(
      (() => { const l = h('label', 'inline'); l.append(checkbox(pl.overlay.show, (v) => edit((p) => { p.overlay.show = v; })), h('span', '', 'Show label')); return l; })(),
      labelled('Corner', select([{ value: 'tl', label: 'Top left' }, { value: 'tr', label: 'Top right' }, { value: 'bl', label: 'Bottom left' }, { value: 'br', label: 'Bottom right' }], pl.overlay.corner, (v) => edit((p) => { p.overlay.corner = v as Playlist['overlay']['corner']; }))),
      labelled('Device label', textInput(pl.overlay.deviceLabel, (v) => edit2((p) => { p.overlay.deviceLabel = v; }), { placeholder: displayLabel() || 'Display model', size: 22, maxLength: 60 })),
      (() => { const l = h('label', 'inline'); l.append(checkbox(pl.overlay.showClock, (v) => edit((p) => { p.overlay.showClock = v; })), h('span', '', 'Clock (mm:ss.t)')); return l; })(),
    );
    const sl = h('fieldset', 'pl-set');
    sl.append(h('legend', '', 'Sync slate'));
    sl.append(
      (() => { const l = h('label', 'inline'); l.append(checkbox(pl.slate.flash, (v) => edit((p) => { p.slate.flash = v; })), h('span', '', 'White flash (2 frames)')); return l; })(),
      (() => { const l = h('label', 'inline'); l.append(checkbox(pl.slate.beep, (v) => edit((p) => { p.slate.beep = v; })), h('span', '', '1 kHz beep')); return l; })(),
      labelled('Countdown (s)', numInput(pl.slate.countdownSec, (v) => edit2((p) => { p.slate.countdownSec = Math.max(0, Math.min(10, Math.round(v ?? 3))); }), { min: 0, max: 10, step: 1, width: 60 })),
    );
    box.append(ov, sl);
    return box;
  }

  function picker(): HTMLElement {
    const box = h('div', 'picker');
    const inp = textInput(pickerText, (v) => { pickerText = v; renderPickerResults(); }, { placeholder: 'Add a test', size: 28 });
    inp.id = 'pl-picker';
    const res = h('div', 'picker-results');
    box.append(inp, res);
    function renderPickerResults(): void {
      res.replaceChildren();
      const q = pickerText.trim();
      if (!q) return;
      const rs = searchResults(d.entries, q).slice(0, 12);
      if (rs.length === 0) res.append(h('div', 'muted small', 'No match'));
      for (const r of rs) {
        res.append(btn(`${r.title}${r.viewTitle ? `, ${r.viewTitle}` : ''}`, () => { addStep(r.id, r.view, r.params); }, 'pick'));
      }
    }
    renderPickerResults();
    return box;
  }

  function render(): void {
    if (root.hidden) return;
    const focusId = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement.id : '';
    const pl = current();
    const ro = isPreset(pl);
    const st = runner.state;
    const mine = st.playlistId === pl.id;
    root.replaceChildren();

    root.classList.add('so');
    const head = h('div', 'so-head');
    head.append(h('h2', 'screen-title', 'Shootout'));
    const sel = select(all().map((p) => ({ value: p.id, label: p.title })), pl.id, (v) => { selectedId = v; editing = false; openParams.clear(); render(); d.onChange(); });
    sel.className = 'pl-select';
    sel.disabled = st.running;
    head.append(sel, btn('Copy', () => newPlaylist(pl), '', 'Make an editable copy'), btn('New', () => newPlaylist(), ''));
    if (!ro) {
      head.append(btn(editing ? 'Done' : 'Edit', () => { editing = !editing; render(); }, editing ? 'primary' : ''));
      head.append(btn('Delete', () => { user = user.filter((p) => p.id !== pl.id); selectedId = PRESET_ID; editing = false; save(); render(); d.onChange(); }, ''));
    }
    const top = h('div', 'sec');
    top.append(head);
    root.append(top);
    if (ro) top.append(h('div', 'muted small', 'Built-in preset, read-only. Copy it to change it'));
    else if (editing) {
      const t = textInput(pl.title, (v) => edit2((p) => { p.title = v || 'Untitled playlist'; }), { size: 28, maxLength: 80 });
      t.id = 'pl-title';
      top.append(labelled('Name', t));
    }

    const ctl = h('div', 'sec');
    root.append(ctl);
    const bar = h('div', 'run-bar');
    const running = st.running;
    const startBtn = btn('Start', () => start(), 'primary');
    startBtn.disabled = running || pl.steps.length === 0 || d.selectedDisplay() === null;
    const stopBtn = btn('Stop', () => stop());
    stopBtn.disabled = !running;
    const prevBtn = btn('Previous', () => runner.previous());
    prevBtn.prepend(icon('chevron-left'));
    prevBtn.disabled = !running || !mine;
    const nextBtn = btn('Next', () => runner.next());
    nextBtn.append(icon('chevron-right'));
    nextBtn.disabled = !running || !mine;
    statusEl = h('span', 'run-status');
    bar.append(startBtn, stopBtn, prevBtn, nextBtn, statusEl);
    ctl.append(bar);
    renderStatus();
    const dispName = displayLabel();
    ctl.append(h('div', 'muted small', `Runs on ${dispName || 'the target display'}. Each step starts together on every connected device (LAN sync), or alone when none is connected.`));

    if (editing && !ro) root.append(settingsBlock(pl));
    else {
      ctl.append(h('div', 'muted small so-sum', `Overlay: ${pl.overlay.show ? `on, ${{ tl: 'top left', tr: 'top right', bl: 'bottom left', br: 'bottom right' }[pl.overlay.corner]}${pl.overlay.showClock ? ', clock' : ''}` : 'off'} · Slate: ${pl.slate.flash ? 'flash' : 'no flash'}, ${pl.slate.beep ? 'beep' : 'no beep'}, ${pl.slate.countdownSec} s countdown`));
    }

    const list = h('div', 'steps');
    if (pl.steps.length === 0) list.append(h('div', 'muted', 'No steps yet. Search for a test below to add one'));
    pl.steps.forEach((s, i) => list.append(stepRow(pl, s, i, !(editing && !ro))));
    root.append(list);
    if (editing && !ro) root.append(picker());
    if (runner.log.length && (mine || st.finished)) {
      const lg = h('details', 'run-log');
      lg.open = !running;
      lg.append(h('summary', '', `Step starts (${runner.log.length})`));
      for (const l of runner.log) {
        const t = new Date(l.startAtWallMs).toLocaleTimeString();
        lg.append(h('div', 'muted small mono', `${String(l.index + 1).padStart(2, '0')}  ${t}  ${l.label}${l.errorMs !== undefined ? `  reveal ${l.errorMs >= 0 ? '+' : ''}${l.errorMs.toFixed(1)} ms` : ''}${l.spreadMs ? `  spread ${l.spreadMs.toFixed(1)} ms` : ''}`));
      }
      root.append(lg);
    }
    if (focusId) (document.getElementById(focusId) as HTMLElement | null)?.focus();
  }

  function start(id?: string): void {
    if (id && all().some((p) => p.id === id)) selectedId = id;
    const pl = current();
    if (runner.state.running) runner.stop();
    runner.start(pl);
    render();
  }
  function stop(): void { runner.stop(); render(); }

  const ready = api.playlistsLoad().then((list) => { user = list; if (!all().some((p) => p.id === selectedId)) selectedId = PRESET_ID; render(); d.onChange(); }).catch(() => undefined);

  return {
    show() { render(); },
    runner,
    start,
    stop,
    next: () => runner.next(),
    windowClosed: () => runner.windowClosed(),
    selected: current,
    remote() {
      const st = runner.state;
      if (!st.running && !st.finished) return { title: current().title, step: 0, steps: current().steps.length, running: false };
      return {
        title: st.title, step: Math.max(0, st.index) + 1, steps: st.total, running: st.running,
        ...(remainingSec(st, performance.timeOrigin + performance.now()) !== undefined ? { remainingSec: remainingSec(st, performance.timeOrigin + performance.now()) } : {}),
      };
    },
    async qaSelect(userFirst, edit) {
      await ready;
      if (userFirst && user[0]) { selectedId = user[0].id; editing = edit; if (edit) openParams.add(1); render(); }
    },
    qaRun(stepSec, countdownSec) {
      const p = presetPlaylist();
      p.steps = p.steps.map((s) => ({ ...s, durationSec: stepSec }));
      p.slate.countdownSec = countdownSec;
      p.overlay.deviceLabel = 'QA device';
      runner.start(p);
      const watch = window.setInterval(() => {
        const s = runner.state;
        if (s.finished || (!s.running && !s.starting && s.index >= 0)) {
          window.clearInterval(watch);
          api.log('qa-done', { finished: s.finished, error: s.error, steps: runner.log.length });
        }
      }, 500);
    },
  };
}

