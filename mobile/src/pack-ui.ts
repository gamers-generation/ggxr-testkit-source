// SPDX-License-Identifier: GPL-3.0-only
// "Public media pack" in the Media tab: what it is and how big, then download, cancel, update, remove.
import { btn, h } from '../../core/ui/dom';
import { fmtSize } from '../../core/ui/packs';
import type { PackManager, PackView } from './dist';

export const PACK_TEXT = 'The full set of public clips, including 4K60 and HDR films. The app itself comes with only a few of them.';
export const PACK_NOTICE = 'The files come from GitHub, and the app uploads nothing. Use Wi-Fi and keep the app open. If the download stops, the next try continues where it left off. New clips show up in the tests by themselves.';

/** What the button says and what is said about the pack, for each state. */
export function packLines(v: PackView): { state: string; action: string | null } {
  if (v.busy === 'asking') return { state: 'Asking GitHub for the newest pack', action: null };
  if (v.busy) return { state: v.progress ? `${fmtSize(v.progress.done)} of ${fmtSize(v.progress.total)}` : 'Starting', action: null };
  const size = v.latest ?? v.hint;
  if (!v.installed) {
    const part = v.partial > 0 ? `${fmtSize(v.partial)} of ${fmtSize(size.bytes)} downloaded so far` : `Not downloaded. ${fmtSize(size.bytes)}`;
    return { state: part, action: v.partial > 0 ? 'Continue download' : `Download (${fmtSize(size.bytes)})` };
  }
  const s = `Installed: ${v.installed.items} items, ${fmtSize(v.installed.bytes)}, version ${v.installed.version}`;
  return { state: v.latest && v.latest.version === v.installed.version ? `${s}. This is the newest pack.` : s, action: v.partial > 0 ? 'Continue update' : 'Check for a newer pack' };
}

export function initPackUi(root: HTMLElement, pack: PackManager, confirm: (t: string) => boolean): { render(): void } {
  let key = '';
  const bar = h('div', 'pack-bar');
  const fill = h('i');
  bar.append(fill);
  const state = h('p', 'm');
  function render(): void {
    const v = pack.view();
    const t = packLines(v);
    state.textContent = t.state;
    fill.style.width = `${v.progress && v.progress.total > 0 ? Math.min(100, (v.progress.done / v.progress.total) * 100).toFixed(1) : 0}%`;
    // Only the numbers change while it runs: keep the buttons, so the controller's focus stays on Cancel.
    const k = JSON.stringify([!!v.busy, t.action, v.error, !!v.installed, v.partial > 0]);
    if (k === key && root.childElementCount) return;
    key = k;
    const row = h('div', 'row');
    if (v.busy) row.append(btn('Cancel', () => pack.cancel(), 'btn alt'));
    else {
      if (t.action) row.append(btn(t.action, () => { void pack.install(); }, 'btn'));
      if (v.installed || v.partial > 0) row.append(btn('Remove', () => { if (confirm('Delete the downloaded public media pack from this device? You can download it again.')) void pack.remove(); }, 'btn alt'));
    }
    root.replaceChildren(h('h2', '', 'Public media pack'), h('p', 'm', PACK_TEXT), state, ...(v.busy ? [bar] : []), ...(v.error ? [h('p', 'pack-err', v.error)] : []), row, h('p', 'm', PACK_NOTICE));
  }
  return { render };
}
