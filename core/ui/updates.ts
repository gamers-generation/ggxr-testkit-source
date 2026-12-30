// SPDX-License-Identifier: GPL-3.0-only
// "About and updates" in the Media popover: app version, and the opt-in update check. All text is set with textContent (no markup from release notes).
import type { GgxrApi, UpdateState } from '../../app/shared';
import { btn, h } from './dom';
import { icon } from './icons';

export const UPDATE_NOTICE = 'The app will ask GitHub (api.github.com) for the newest version, now and when it starts. It uploads nothing.';

/** The part of the API this section uses (the Android app has its own: mobile/src/dist.ts). */
export type UpdatesApi = Pick<GgxrApi, 'updatesState' | 'updatesSetEnabled' | 'updatesCheck' | 'updatesDownload' | 'updatesInstall' | 'updatesOpenPage' | 'onUpdatesState'>;

export interface UpdatesHandle { refresh(): Promise<void>; show(s: UpdateState): void }

const fmtAgo = (t: number): string => {
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

export function initUpdates(api: UpdatesApi, root: HTMLElement): UpdatesHandle {
  let st: UpdateState | null = null;
  let askNotice = false;

  const set = (s: UpdateState): void => { st = s; render(); };

  function button(label: string, ic: 'refresh-cw' | 'download', onClick: () => void, cls = ''): HTMLButtonElement {
    const b = btn('', onClick, `mini ${cls}`.trim());
    b.append(icon(ic, { size: 14 }), document.createTextNode(label));
    return b;
  }

  function render(): void {
    root.replaceChildren();
    if (!st) return;
    const s = st;
    const head = h('div', 'about-head');
    head.append(h('span', 'mono', `HPDL ${s.version}`), h('span', 'muted', `${s.flavor} build`));
    root.append(head, h('div', 'muted', 'Handheld & Portable Display Lab. Called GGXR Test Kit up to version 0.2.0.'));

    if (s.mode === 'disabled') { root.append(h('div', 'muted', "The local-media build doesn't check for updates")); return; }

    const top = h('div', 'row');
    if (!s.enabled) {
      root.append(h('div', 'muted', 'Update checks are off'));
      if (askNotice) {
        root.append(h('div', 'pack-notice', UPDATE_NOTICE));
        top.append(btn('Turn on update checks', () => { askNotice = false; void api.updatesSetEnabled(true).then((x) => { set(x); void check(); }); }), btn('Cancel', () => { askNotice = false; render(); }));
      } else {
        top.append(btn('Check for updates', () => {
          if (s.noticeSeen) void api.updatesSetEnabled(true).then((x) => { set(x); void check(); });
          else { askNotice = true; render(); }
        }));
      }
      root.append(top);
      return;
    }

    if (!s.configured) {
      root.append(h('div', 'warn', 'This build has no update source set'));
      top.append(btn('Turn off', () => { void api.updatesSetEnabled(false).then(set); }, 'mini link'));
      root.append(top);
      return;
    }

    const busy = s.status === 'checking' || s.status === 'downloading';
    top.append(button(s.status === 'checking' ? 'Checking' : 'Check now', 'refresh-cw', () => { void check(); }));
    (top.lastElementChild as HTMLButtonElement).disabled = busy;
    top.append(btn('Turn off', () => { void api.updatesSetEnabled(false).then(set); }, 'mini link'));
    if (s.lastChecked !== undefined) top.append(h('span', 'muted', `Checked ${fmtAgo(s.lastChecked)}`));
    root.append(top, h('div', 'muted', 'Also checks when the app starts'));

    if (s.status === 'current') root.append(h('div', 'pack-note ok', `Up to date: ${s.version} is the latest version`));
    if (s.status === 'error' && s.error) root.append(h('div', 'pack-err', s.error));
    if (s.info && (s.status === 'available' || s.status === 'downloading' || s.status === 'ready')) {
      const box = h('div', 'pack-card');
      box.append(h('div', 'pack-name', `Version ${s.info.version} is available`));
      if (s.info.name && s.info.name !== `Version ${s.info.version}`) box.append(h('div', 'pack-meta', s.info.name));
      if (s.info.notes.length) box.append(h('div', 'update-notes', s.info.notes.join('\n')));
      if (s.status === 'downloading' && s.progress) {
        const bar = h('div', 'pack-bar');
        const fill = h('i');
        fill.style.width = `${Math.min(100, Math.max(0, s.progress.percent)).toFixed(1)}%`;
        bar.append(fill);
        box.append(bar, h('div', 'pack-prog mono', `${s.progress.percent.toFixed(0)}% · ${(s.progress.bytesPerSec / 1e6).toFixed(1)} MB/s`));
      }
      const acts = h('div', 'pack-actions');
      if (s.mode === 'nsis') {
        if (s.status === 'available') acts.append(button('Download update', 'download', () => { void api.updatesDownload().then(set); }, 'primary'));
        if (s.status === 'ready') acts.append(btn('Restart and install', () => api.updatesInstall(), 'mini primary'));
      } else if (s.info.canOpenPage) {
        acts.append(btn('Open release page', () => { void api.updatesOpenPage(); }, 'mini primary'));
      }
      if (acts.childElementCount) box.append(acts);
      root.append(box);
    }
  }

  async function check(): Promise<void> {
    try { set(await api.updatesCheck()); } catch { /* no update service (shot mode) */ }
  }

  async function refresh(): Promise<void> {
    try { set(await api.updatesState()); } catch { /* no update service */ }
  }

  api.onUpdatesState((s) => set(s));
  return { refresh, show: set };
}
