// SPDX-License-Identifier: GPL-3.0-only
// Tiny DOM helpers + the empty-pack screen shared by the media/ and audio/ tests.
import { EMPTY_PACK_MESSAGE } from './playlist';

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, css = '', text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (css) e.style.cssText = css;
  if (text !== undefined) e.textContent = text;
  return e;
}

export const FULL = 'position:fixed;inset:0;width:100vw;height:100vh;margin:0;box-sizing:border-box;';
export const MONO = 'font-family:Consolas,Menlo,monospace;';

/** Full-screen "no pack" notice. Returns the element so the caller can remove it. */
export function emptyPackScreen(host: HTMLElement): HTMLElement {
  const e = h('div',
    `${FULL}display:flex;align-items:center;justify-content:center;text-align:center;background:#000;color:#ddd;` +
    'font:600 32px system-ui,sans-serif;padding:48px');
  e.setAttribute('data-empty-pack', '1');
  e.textContent = EMPTY_PACK_MESSAGE;
  host.appendChild(e);
  return e;
}

/** Stop and release a media element so the decoder and file handle are freed. */
export function releaseMedia(m: HTMLMediaElement | null): void {
  if (!m) return;
  try { m.pause(); } catch { /* ignore */ }
  try { m.removeAttribute('src'); m.src = ''; m.load(); } catch { /* ignore */ }
  m.remove();
}
