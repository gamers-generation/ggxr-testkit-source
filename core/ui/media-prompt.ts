// SPDX-License-Identifier: GPL-3.0-only
// First-run media prompt (Lite build): shown once when a public build starts without a media pack.
// Nothing reaches the network until the user picks "Download now"; "Later" leaves the pattern and motion tests usable.
import type { FirstRunPrompt, GgxrApi, PackSettings } from '../../app/shared';
import { btn, h } from './dom';
import { fmtSize } from './packs';

export interface MediaPromptDeps {
  api: GgxrApi;
  modal: HTMLElement;
  body: HTMLElement;
  /** Opens the Media popover so the download progress is visible. */
  showPacks(): void;
  /** Re-reads the media state after a pack arrives. */
  onMediaChanged(): void;
}

export const promptLines = (p: FirstRunPrompt): string[] => [
  'The video, HDR and music tests need the public media pack. Pattern and motion tests work without it.',
  `Size: ${fmtSize(p.bytes)} (pack ${p.version})`,
  `Saved to: ${p.installDir}`,
  `Downloaded from: ${p.source}`,
];

export function initMediaPrompt(d: MediaPromptDeps): { maybeShow(s?: PackSettings): Promise<boolean> } {
  let note: HTMLElement | null = null;

  const close = (): void => { d.modal.hidden = true; };
  const answered = async (): Promise<void> => { try { await d.api.packsFirstRunDone(); } catch { /* older main */ } };

  function render(p: FirstRunPrompt): void {
    d.body.replaceChildren();
    const lines = promptLines(p);
    d.body.append(h('p', 'small', lines[0]));
    const facts = h('div', 'prompt-facts');
    for (const l of lines.slice(1)) facts.append(h('div', l.startsWith('Saved') ? 'path' : '', l));
    d.body.append(facts);
    const row = h('div', 'row prompt-actions');
    const dl = btn('Download now', () => { void download(); }, 'primary');
    const folder = btn('Use a folder I already have', () => { void fromFolder(); });
    const later = btn('Later', () => { void answered().then(close); });
    later.dataset.padBack = '';
    row.append(dl, folder, later);
    d.body.append(row);
    note = h('div', 'pack-note muted', 'You can download it later from Menu, Media.');
    d.body.append(note);
  }

  async function download(): Promise<void> {
    // Saying yes here is the consent: it turns on downloads (the same setting as Media > Turn on downloads).
    await d.api.packsSetDownloads(true);
    await answered();
    close();
    d.showPacks();
    void d.api.packInstall('public').finally(() => d.onMediaChanged());
  }

  async function fromFolder(): Promise<void> {
    const r = await d.api.packCopyFromFolder();
    if (r.cancelled) return;
    if (r.ok) { await answered(); close(); d.onMediaChanged(); return; }
    if (note) { note.className = 'pack-note bad'; note.textContent = r.error ?? "The copy didn't finish"; }
  }

  return {
    async maybeShow(s?: PackSettings): Promise<boolean> {
      let settings = s;
      try { settings ??= await d.api.packsSettings(); } catch { return false; } // no pack service (shot harness)
      if (!settings?.firstRun) return false;
      render(settings.firstRun);
      d.modal.hidden = false;
      return true;
    },
  };
}
