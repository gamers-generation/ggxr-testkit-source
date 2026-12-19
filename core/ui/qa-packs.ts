// SPDX-License-Identifier: GPL-3.0-only
// QA packs runner: drives the real pack manager UI in the Media popover by clicking its buttons, so the run goes through the
// real renderer, IPC and the main-process PackManager. Started by panel.ts for `?qa=packs` (see app/qa.ts). Offscreen only.
import type { Flavor, PackStatus } from '../types';
import type { GgxrApi } from '../../app/shared';

export interface PacksQaOptions { steps: string[]; pack: Flavor; openMedia(): void }

interface StepResult { index: number; step: string; startedMs: number; ms: number; ok: boolean; expected?: string; result: Record<string, unknown>; before: PackStatus | null; after: PackStatus | null; error?: string }
interface Sample { t: number; step: string; state: string; doneBytes: number; totalBytes: number; bytesPerSec: number; file?: string }

const sleep = (ms: number): Promise<void> => new Promise((r) => window.setTimeout(r, ms));
const NAMES: Record<Flavor, string> = { public: 'Public pack', local: 'Local pack' };
const busy = (s: PackStatus | null): boolean => !!s && (s.state === 'downloading' || s.state === 'verifying');

export async function runPacksQa(api: GgxrApi, o: PacksQaOptions): Promise<void> {
  const t0 = performance.now();
  const results: StepResult[] = [];
  const samples: Sample[] = [];
  const errors: string[] = [];
  let step = '';
  let lastSample = 0;
  let lastState = '';
  let sawBusy = false;

  api.onPackProgress((s) => {
    if (s.pack !== o.pack) return;
    if (busy(s)) sawBusy = true;
    const now = performance.now();
    if (s.progress && (s.state !== lastState || now - lastSample >= 300) && samples.length < 2000) {
      samples.push({ t: Math.round(now - t0), step, state: s.state, ...s.progress });
      lastSample = now;
    }
    lastState = s.state;
    if (s.error && !errors.includes(s.error)) errors.push(s.error);
  });

  const status = async (): Promise<PackStatus | null> => (await api.packsStatus()).find((s) => s.pack === o.pack) ?? null;
  const box = (): HTMLElement => document.getElementById('packs-box') as HTMLElement;
  const card = (): HTMLElement | null => [...box().querySelectorAll<HTMLElement>('.pack-card')].find((c) => c.querySelector('.pack-name')?.textContent === NAMES[o.pack]) ?? null;
  const buttons = (scope: ParentNode | null): HTMLButtonElement[] => (scope ? [...scope.querySelectorAll<HTMLButtonElement>('button')] : []);
  const find = (scope: ParentNode | null, label: string): HTMLButtonElement | undefined => buttons(scope).find((b) => (b.textContent ?? '').trim() === label);
  const press = (scope: ParentNode | null, ...labels: string[]): string | null => {
    for (const l of labels) { const b = find(scope, l); if (b && !b.disabled) { b.click(); return l; } }
    return null;
  };
  async function waitFor(cond: () => boolean | Promise<boolean>, ms: number, every = 100): Promise<boolean> {
    const end = performance.now() + ms;
    while (performance.now() < end) { if (await cond()) return true; await sleep(every); }
    return false;
  }
  /** After a click that starts a job: wait until it started and then finished. */
  async function jobDone(maxMs: number): Promise<string | null> {
    if (!(await waitFor(async () => sawBusy || busy(await status()), 6000, 50))) {
      const s = await status();
      if (!s?.error) return null; // finished too fast to be seen; the caller checks the end state
    }
    if (!(await waitFor(async () => !busy(await status()) && !find(card(), 'Cancel'), maxMs, 200))) return 'timed out waiting for the job to finish';
    return null;
  }

  let expectBad = false;
  const plan = o.steps.filter(Boolean);
  for (let i = 0; i < plan.length; i++) {
    step = plan[i];
    const started = performance.now();
    const before = await status();
    const result: Record<string, unknown> = {};
    let err: string | undefined;
    let expected: string | undefined;
    sawBusy = false;
    try {
      if (i === 0 || document.getElementById('media-pop')?.hidden) o.openMedia();
      await waitFor(() => box().childElementCount > 0, 8000);
      switch (step) {
        case 'firstrun': {
          // Lite first run: the prompt must show by itself with downloads still off, then "Download now" installs the pack.
          const m = document.getElementById('media-prompt');
          if (!(await waitFor(() => !!m && !m.hidden, 10_000))) { err = 'the first-run prompt did not show'; break; }
          result.prompt = [...(m?.querySelectorAll('.modal-body p, .prompt-facts div') ?? [])].map((x) => x.textContent ?? '');
          result.downloadsBefore = (await api.packsSettings()).downloadsEnabled;
          if (result.downloadsBefore) { err = 'downloads were on before the user said yes'; break; }
          result.clicked = press(m, 'Download now');
          if (!result.clicked) { err = 'no Download now button'; break; }
          if (!(await waitFor(() => !!m?.hidden, 4000))) { err = 'the prompt did not close'; break; }
          const e = await jobDone(30 * 60_000);
          if (e) err = e;
          const after = await status();
          const st = await api.packsSettings();
          result.downloadsAfter = st.downloadsEnabled;
          result.promptAfter = st.firstRun;
          if (after?.error) err = after.error;
          else if (!after?.installed) err = 'the pack is not installed after Download now';
          else if (st.firstRun) err = 'the prompt would show again';
          break;
        }
        case 'enable': {
          if (!(await api.packsSettings()).downloadsEnabled) {
            result.clicked = press(box(), 'Turn on downloads');
            await sleep(150);
            if (box().querySelector('.pack-notice')) { result.notice = box().querySelector('.pack-notice')?.textContent ?? ''; press(box(), 'Turn on downloads'); }
            if (!(await waitFor(async () => (await api.packsSettings()).downloadsEnabled, 8000))) err = 'downloads did not turn on';
          } else result.alreadyOn = true;
          await waitFor(() => !find(box(), 'Checking'), 60_000);
          break;
        }
        case 'check': {
          await waitFor(() => !find(box(), 'Checking'), 120_000); // the automatic check after enabling may still be running
          const l = press(box(), 'Check for packs');
          result.clicked = l;
          if (!l) { err = 'no Check for packs button (downloads off or not set up)'; break; }
          await waitFor(() => !!find(box(), 'Checking'), 2000, 20);
          await waitFor(() => !find(box(), 'Checking'), 120_000);
          break;
        }
        case 'install':
        case 'update': {
          if (step === 'update') {
            press(box(), 'Check for packs');
            await sleep(200);
            await waitFor(() => !find(box(), 'Checking'), 120_000);
          }
          const labels = step === 'update' ? ['Update'] : ['Install', 'Update', 'Try again'];
          const c = card();
          const l = press(c, ...labels);
          result.clicked = l;
          if (!l) {
            if (step === 'update') { result.skipped = 'no update is offered'; break; }
            err = `no ${labels.join(' or ')} button on the ${o.pack} card`;
            break;
          }
          const e = await jobDone(30 * 60_000);
          if (e) err = e;
          const after = await status();
          if (after?.error) err = after.error;
          else if (!after?.installed) err = 'the pack is not installed after the job';
          break;
        }
        case 'verify': {
          const l = press(card(), 'Verify');
          result.clicked = l;
          if (!l) { err = 'no Verify button on the card'; break; }
          const e = await jobDone(10 * 60_000);
          if (e) err = e;
          await sleep(250);
          const note = card()?.querySelector('.pack-note');
          result.note = note?.textContent ?? '';
          result.noteKind = note ? [...note.classList].find((c) => c === 'ok' || c === 'bad') ?? '' : '';
          if (expectBad) {
            expected = 'verify reports the tampered file';
            if (result.noteKind !== 'bad') err = 'verify did not report the tampered file';
          } else if (result.noteKind !== 'ok') err = `verify did not pass: ${String(result.note)}`;
          break;
        }
        case 'tamper': {
          const r = await api.qaTamper(o.pack);
          Object.assign(result, r);
          if (!r.ok) err = r.error ?? 'tamper failed';
          break;
        }
        case 'remove': {
          const l = press(card(), 'Remove');
          result.clicked = l;
          if (!l) { err = 'no Remove button on the card'; break; }
          await sleep(150);
          result.confirmed = press(card(), 'Click again to remove');
          if (!(await waitFor(async () => !(await status())?.installed, 30_000))) err = 'the pack is still installed after Remove';
          break;
        }
        default: err = `unknown step ${step}`;
      }
      if (['install', 'update', 'remove', 'verify'].includes(step)) {
        // What media discovery finds right now, i.e. what the app would play.
        const mi = await api.mediaInfo();
        result.discovery = { packFound: mi.packs.some((p) => p.name === o.pack), packItems: mi.packItems, packs: mi.packs.map((p) => ({ name: p.name, items: p.items, bytes: p.bytes, source: p.source, dir: p.dir })) };
      }
      const pe = card()?.querySelector('.pack-err')?.textContent;
      if (pe) { result.panelError = pe; if (!errors.includes(pe)) errors.push(pe); }
    } catch (e) { err = String((e as Error).message ?? e); }
    expectBad = step === 'tamper';
    const after = await status();
    if (after?.error && !errors.includes(after.error)) errors.push(after.error);
    if (err) errors.push(`${step}: ${err}`);
    results.push({ index: i, step, startedMs: Math.round(started - t0), ms: Math.round(performance.now() - started), ok: !err, ...(expected ? { expected } : {}), result, before, after, ...(err ? { error: err } : {}) });
  }
  api.log('qa-packs-done', { ok: results.every((r) => r.ok), pack: o.pack, steps: results, progress: samples, errors, totalMs: Math.round(performance.now() - t0) });
}
