// SPDX-License-Identifier: GPL-3.0-only
// The "My media" section: Add files, Open folder, Rescan, Remove, copy progress, what each file is and whether this
// device plays it, and the help text. Used by the desktop Media popover and the Android Media tab.
import './mymedia.css';
import {
  fmtSize, HDR_ADVICE, limitText, MY_MEDIA, PRIVACY_NOTE, RIGHTS_NOTE, SUPPORTED,
  type CopyProgress, type MyMediaApi, type MyMediaEntry, type MyMediaState,
} from '../media/mymedia';
import { checkPlayable, describeProbe, pageDecodeEnv } from '../media/playability';

export interface MyMediaSection { refresh(): Promise<void> }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
function button(text: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', 'mm-btn', text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function helpBlock(state: MyMediaState): HTMLElement {
  const d = el('div', 'mm-help');
  d.hidden = true;
  const lines = [
    state.dir
      ? `The folder: ${state.dir} (video\\ and music\\). Press "Add files" to copy files in, or drop them there and press "Rescan". "Remove" deletes the file after you confirm.`
      : 'The files live in this app\'s private storage (my-media/video and my-media/music), which other apps and file managers can\'t open. Press "Add files" to copy them in; they stay after a restart and go when the app is uninstalled. "Remove" deletes after you confirm.',
    `Formats: ${SUPPORTED}. The codec inside decides whether this device plays a file; nothing is converted.`,
    `${limitText(state.limits)}${state.dir ? ' Files you drop into the folder yourself, and folders added below, have no limit.' : ''}`,
    HDR_ADVICE,
    PRIVACY_NOTE,
    RIGHTS_NOTE,
  ];
  for (const l of lines) d.append(el('p', '', l));
  return d;
}

export function initMyMedia(api: MyMediaApi, root: HTMLElement, changed: () => void = () => {}): MyMediaSection {
  let state: MyMediaState | null = null;
  let busy = false;
  let helpOpen = false;
  let messages: string[] = [];
  const env = pageDecodeEnv();
  root.classList.add('mm');

  const progress = el('div', 'mm-progress');
  const bar = el('progress');
  bar.max = 1;
  const progressText = el('span', 'mm-muted');
  progress.append(bar, progressText, button('Cancel', () => api.myMediaCancel()));
  progress.hidden = true;
  api.onMyMediaProgress((p: CopyProgress) => {
    if (!busy) return;
    progress.hidden = false;
    bar.value = p.total > 0 ? p.done / p.total : 0;
    progressText.textContent = `Copying ${p.index + 1} of ${p.count}: ${p.name} (${fmtSize(p.done)} of ${fmtSize(p.total)})`;
  });

  function row(e: MyMediaEntry): HTMLElement {
    const li = el('li', 'mm-row');
    const info = el('div', 'mm-info');
    const verdict = el('div', 'mm-verdict', 'Checking...');
    info.append(el('div', 'mm-title', e.title), el('div', 'mm-muted', `${e.kind === 'video' ? 'Video' : 'Music'}, ${fmtSize(e.bytes)}. ${describeProbe(e.probe, e.kind)}`), verdict);
    void checkPlayable(e.probe, env).then((r) => { verdict.textContent = r.text; verdict.classList.add(`mm-${r.level}`); });
    li.append(info, button('Remove', () => { void api.myMediaRemove(e.id).then((done) => { if (done) { changed(); void refresh(); } }); }));
    return li;
  }

  function render(): void {
    if (!state) return;
    const s = state;
    const help = helpBlock(s);
    help.hidden = !helpOpen;
    const q = button('?', () => { helpOpen = !helpOpen; help.hidden = !helpOpen; q.setAttribute('aria-expanded', String(helpOpen)); });
    q.classList.add('mm-q');
    q.title = 'About My media';
    q.setAttribute('aria-label', 'Help: My media');
    q.setAttribute('aria-expanded', String(helpOpen));

    const add = button('Add files', () => { void addFiles(); });
    const rescan = button('Rescan', () => { void api.myMediaRescan().then((n) => { state = n; messages = []; render(); changed(); }); });
    add.disabled = busy;
    rescan.disabled = busy;
    const bar2 = el('div', 'mm-buttons');
    bar2.append(add);
    if (api.myMediaOpenFolder && s.dir) bar2.append(button('Open folder', () => api.myMediaOpenFolder?.()));
    bar2.append(rescan, q);

    const out: HTMLElement[] = [
      bar2,
      el('p', 'mm-muted', `${limitText(s.limits)} In use: ${fmtSize(s.usedBytes)}.${s.dir ? '' : ` Files are kept in the app's own storage, so there is no folder to open.`}`),
      help, progress,
    ];
    for (const m of messages) out.push(el('p', 'mm-verdict mm-bad', m));
    if (s.entries.length === 0) out.push(el('p', 'mm-muted', `Nothing in ${MY_MEDIA} yet. ${RIGHTS_NOTE}`));
    else {
      const ul = el('ul', 'mm-list');
      ul.append(...s.entries.map(row));
      out.push(ul);
    }
    root.replaceChildren(...out);
  }

  async function addFiles(): Promise<void> {
    busy = true;
    messages = [];
    render();
    try {
      const r = await api.myMediaAdd();
      messages = r.errors;
    } catch (err) {
      messages = [String(err instanceof Error ? err.message : err)];
    }
    busy = false;
    progress.hidden = true;
    await refresh();
    changed();
  }

  async function refresh(): Promise<void> {
    try {
      const n = await api.myMediaState();
      if (n) { state = n; render(); }
    } catch { /* no media service (shot mode without a fixture) */ }
  }

  return { refresh };
}
