// SPDX-License-Identifier: GPL-3.0-only
// Pack manager inside the Media popover: install, update, remove and verify media packs, and (local-media build) copy a pack from a folder.
import type { Flavor, PackStatus } from '../types';
import type { GgxrApi, PackSettings } from '../../app/shared';
import { btn, h } from './dom';
import { icon, type IconName } from './icons';

export const NOTICE = 'The app will connect to GitHub (api.github.com, github.com and release-assets.githubusercontent.com) to list and download packs. It uploads nothing.';

export const fmtSize = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(0, Math.round(n / 1e3))} kB`);
export const fmtSpeed = (n: number): string => `${(n / 1e6).toFixed(1)} MB/s`;

const PACK_NAME: Record<Flavor, string> = { public: 'Public pack', local: 'Local pack' };
const STATE_TEXT: Record<PackStatus['state'], string> = {
  none: 'Not installed', installed: 'Installed', update: 'Update available', downloading: 'Downloading', verifying: 'Checking files', error: 'Failed',
};
const SOURCE_TEXT = { download: 'Downloaded', folder: 'Copied from a folder', bundled: 'Included with the app or your own folder' } as const;
const CHECK_EVERY_MS = 10 * 60 * 1000;

interface Note { kind: 'ok' | 'bad' | 'muted'; text: string }

export interface PacksHandle { refresh(): Promise<void>; /** For the shot harness and tests: render given data without calling the API. */ show(settings: PackSettings, statuses: PackStatus[]): void }

export function initPacks(api: GgxrApi, root: HTMLElement, onMediaChanged: () => void): PacksHandle {
  let settings: PackSettings | null = null;
  let statuses: PackStatus[] = [];
  const notes = new Map<Flavor, Note>();
  let copyNote: Note | null = null;
  let askNotice = false;
  let confirmRemove: Flavor | null = null;
  let confirmTimer: number | undefined;
  let checking = false;
  let lastCheck = 0;

  const busy = (s: PackStatus): boolean => s.state === 'downloading' || s.state === 'verifying';
  const anyBusy = (): boolean => statuses.some(busy);

  function set(list: PackStatus[]): void { statuses = list; render(); }

  function actionBtn(label: string, ic: IconName, onClick: () => void, cls = ''): HTMLButtonElement {
    const b = btn('', onClick, `mini ${cls}`.trim());
    b.append(icon(ic, { size: 14 }), document.createTextNode(label));
    return b;
  }

  async function run(pack: Flavor, job: () => Promise<{ statuses: PackStatus[] }>): Promise<void> {
    notes.delete(pack);
    try { set((await job()).statuses); } catch (e) { notes.set(pack, { kind: 'bad', text: String((e as Error).message ?? e) }); render(); }
    onMediaChanged();
  }

  async function turnOn(): Promise<void> {
    askNotice = false;
    settings = await api.packsSetDownloads(true);
    render();
    await refresh();
  }

  async function check(): Promise<void> {
    if (!settings?.downloadsEnabled || !settings.configured || checking || anyBusy()) return;
    checking = true;
    render();
    try { statuses = await api.packsCheck(); lastCheck = Date.now(); } finally { checking = false; render(); }
  }

  function controls(): HTMLElement {
    const box = h('div', 'pack-top');
    if (!settings) return box;
    if (!settings.downloadsEnabled) {
      box.append(h('div', 'muted', 'Downloads are off. Packs that come with the app or sit in your pack folder keep working.'));
      if (askNotice) {
        box.append(h('div', 'pack-notice', NOTICE));
        const row = h('div', 'row');
        row.append(btn('Turn on downloads', () => { void turnOn(); }), btn('Cancel', () => { askNotice = false; render(); }));
        box.append(row);
      } else {
        const row = h('div', 'row');
        row.append(btn('Turn on downloads', () => { if (settings?.noticeSeen) void turnOn(); else { askNotice = true; render(); } }));
        box.append(row);
      }
      return box;
    }
    const row = h('div', 'row');
    row.append(h('span', 'muted', 'Downloads are on'));
    if (settings.configured) row.append(actionBtn(checking ? 'Checking' : 'Check for packs', 'refresh-cw', () => { void check(); }));
    row.append(btn('Turn off', () => { void api.packsSetDownloads(false).then((s) => { settings = s; render(); }); }, 'mini link'));
    box.append(row);
    if (!settings.configured) box.append(h('div', 'warn', 'This build has no download source set'));
    return box;
  }

  function card(s: PackStatus): HTMLElement {
    const el = h('div', 'pack-card');
    const head = h('div', 'pack-head');
    head.append(h('span', 'pack-name', PACK_NAME[s.pack]), h('span', `pack-state ${s.state}`, STATE_TEXT[s.state]));
    el.append(head);

    const meta = h('div', 'pack-meta');
    if (s.installed) {
      meta.append(...(s.installed.version === 'unknown' ? [] : [h('span', 'mono', `v${s.installed.version}`)]), h('span', 'mono', fmtSize(s.installed.bytes)), h('span', '', SOURCE_TEXT[s.installed.source]));
    } else meta.append(h('span', '', 'Not installed'));
    el.append(meta);
    if (s.available && (!s.installed || s.state === 'update')) {
      const a = h('div', 'pack-meta');
      a.append(h('span', '', 'Available'), h('span', 'mono', `v${s.available.version}`), h('span', 'mono', fmtSize(s.available.totalBytes)));
      el.append(a);
    }
    if (s.installed) el.append(h('div', 'path', s.installed.dir));

    if (s.progress && busy(s)) {
      const p = s.progress;
      const pct = p.totalBytes > 0 ? Math.min(100, (p.doneBytes / p.totalBytes) * 100) : 0;
      const bar = h('div', 'pack-bar');
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-valuenow', String(Math.round(pct)));
      const fill = h('i');
      fill.style.width = `${pct.toFixed(1)}%`;
      bar.append(fill);
      el.append(bar);
      const parts = [`${fmtSize(p.doneBytes)} of ${fmtSize(p.totalBytes)}`];
      if (s.state === 'downloading' && p.bytesPerSec > 0) parts.push(fmtSpeed(p.bytesPerSec));
      const line = h('div', 'pack-prog');
      line.append(h('span', 'mono', parts.join(' · ')));
      if (p.file) line.append(h('span', 'path pack-file', p.file));
      el.append(line);
    } else if (busy(s)) el.append(h('div', 'muted', s.state === 'verifying' ? 'Checking files' : 'Starting the download'));

    if (s.error) el.append(h('div', 'pack-err', s.error));
    const note = notes.get(s.pack);
    if (note) el.append(h('div', `pack-note ${note.kind}`, note.text));

    const acts = h('div', 'pack-actions');
    if (busy(s)) acts.append(actionBtn('Cancel', 'x', () => api.packCancel(s.pack)));
    else {
      const online = !!settings?.downloadsEnabled && !!settings.configured;
      if (online && s.state === 'update') acts.append(actionBtn('Update', 'download', () => { void run(s.pack, () => api.packInstall(s.pack)); }, 'primary'));
      else if (online && !s.installed) acts.append(actionBtn('Install', 'download', () => { void run(s.pack, () => api.packInstall(s.pack)); }, 'primary'));
      else if (online && s.state === 'error') acts.append(actionBtn('Try again', 'refresh-cw', () => { void run(s.pack, () => api.packInstall(s.pack)); }));
      if (s.installed) {
        acts.append(actionBtn('Verify', 'shield-check', () => {
          void run(s.pack, async () => {
            const r = await api.packVerify(s.pack);
            if (r.cancelled) return r;
            if (r.error) notes.set(s.pack, { kind: 'bad', text: r.error });
            else if (r.ok) notes.set(s.pack, { kind: 'ok', text: `All ${r.checked} files match` });
            else {
              const names = r.bad.slice(0, 4).map((b) => `${b.path} (${b.reason === 'missing' ? 'missing' : b.reason === 'size' ? 'wrong size' : 'changed'})`).join(', ');
              notes.set(s.pack, { kind: 'bad', text: `${r.bad.length} file${r.bad.length === 1 ? '' : 's'} failed the check: ${names}${r.bad.length > 4 ? ', and more' : ''}` });
            }
            return r;
          });
        }));
        if (s.installed.source !== 'bundled') {
          const sure = confirmRemove === s.pack;
          acts.append(actionBtn(sure ? 'Click again to remove' : 'Remove', 'trash-2', () => {
            window.clearTimeout(confirmTimer);
            if (!sure) { confirmRemove = s.pack; confirmTimer = window.setTimeout(() => { confirmRemove = null; render(); }, 4000); render(); return; }
            confirmRemove = null;
            void run(s.pack, () => api.packRemove(s.pack));
          }));
        }
      }
    }
    if (acts.childElementCount) el.append(acts);
    return el;
  }

  function render(): void {
    root.replaceChildren();
    if (!settings) return;
    root.append(controls());
    for (const s of statuses) root.append(card(s));
    if (settings.canCopyFromFolder) {
      const row = h('div', 'row');
      const b = actionBtn('Copy from folder', 'folder-open', () => {
        copyNote = null;
        void (async () => {
          try {
            const r = await api.packCopyFromFolder();
            set(r.statuses);
            if (r.cancelled) return;
            copyNote = r.ok ? { kind: 'ok', text: r.pack ? `Copied the ${r.pack} pack and checked every file` : 'Copied the pack and checked every file' } : { kind: 'bad', text: r.error ?? "The copy didn't finish" };
          } catch (e) { copyNote = { kind: 'bad', text: String((e as Error).message ?? e) }; }
          render();
          onMediaChanged();
        })();
      });
      b.disabled = anyBusy();
      b.title = 'Copies a pack from a local or network folder into the install folder and checks every file';
      row.append(b);
      root.append(row);
      if (copyNote) root.append(h('div', `pack-note ${copyNote.kind}`, copyNote.text));
    }
    root.append(h('div', 'path muted', `Packs install to ${settings.installDir}`));
  }

  async function refresh(): Promise<void> {
    try {
      settings = await api.packsSettings();
      statuses = await api.packsStatus();
    } catch { return; } // no pack service (older shot harness)
    render();
    if (settings.downloadsEnabled && settings.configured && Date.now() - lastCheck > CHECK_EVERY_MS) await check();
  }

  api.onPackProgress((s) => {
    const i = statuses.findIndex((x) => x.pack === s.pack);
    const wasBusy = i >= 0 && busy(statuses[i]);
    if (i >= 0) statuses[i] = s; else statuses.push(s);
    render();
    if (wasBusy && !busy(s)) onMediaChanged();
  });

  return { refresh, show(s, list) { settings = s; statuses = list; render(); } };
}
