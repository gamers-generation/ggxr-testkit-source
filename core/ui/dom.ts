// SPDX-License-Identifier: GPL-3.0-only
// Tiny DOM helpers for the panel screens (no framework).

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function btn(label: string, onClick: () => void, cls = '', title?: string): HTMLButtonElement {
  const b = h('button', cls, label);
  b.type = 'button';
  if (title) b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

export function labelled(label: string, control: HTMLElement, cls = 'fld'): HTMLLabelElement {
  const l = h('label', cls);
  l.append(h('span', 'fld-l', label), control);
  return l;
}

export function textInput(value: string, onInput: (v: string) => void, opts: { placeholder?: string; size?: number; maxLength?: number } = {}): HTMLInputElement {
  const i = h('input');
  i.type = 'text';
  i.value = value;
  if (opts.placeholder) i.placeholder = opts.placeholder;
  if (opts.size) i.size = opts.size;
  if (opts.maxLength) i.maxLength = opts.maxLength;
  i.spellcheck = false;
  i.addEventListener('input', () => onInput(i.value));
  return i;
}

export function numInput(value: number | undefined, onInput: (v: number | undefined) => void, opts: { min?: number; max?: number; step?: number; placeholder?: string; width?: number } = {}): HTMLInputElement {
  const i = h('input');
  i.type = 'number';
  if (value !== undefined && Number.isFinite(value)) i.value = String(value);
  if (opts.min !== undefined) i.min = String(opts.min);
  if (opts.max !== undefined) i.max = String(opts.max);
  if (opts.step !== undefined) i.step = String(opts.step);
  if (opts.placeholder) i.placeholder = opts.placeholder;
  i.style.width = `${opts.width ?? 90}px`;
  i.addEventListener('input', () => {
    const t = i.value.trim();
    if (t === '') { onInput(undefined); return; }
    const n = Number(t);
    if (Number.isFinite(n)) onInput(n);
  });
  return i;
}

export function checkbox(checked: boolean, onChange: (v: boolean) => void): HTMLInputElement {
  const c = h('input');
  c.type = 'checkbox';
  c.checked = checked;
  c.addEventListener('change', () => onChange(c.checked));
  return c;
}

export function select(options: { value: string; label: string }[], value: string, onChange: (v: string) => void): HTMLSelectElement {
  const s = h('select');
  for (const o of options) {
    const op = h('option', '', o.label);
    op.value = o.value;
    s.append(op);
  }
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
}

/** Debounce for store writes. */
export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number): (...a: A) => void {
  let t: number | undefined;
  return (...a: A) => { window.clearTimeout(t); t = window.setTimeout(() => fn(...a), ms); };
}

/** Parse trusted SVG markup (from the main process) into a node without innerHTML. */
export function svgNode(markup: string): Element | null {
  try {
    const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return null;
    return document.importNode(root, true);
  } catch { return null; }
}

export const fmtMs = (n: number | null | undefined, digits = 1): string => (n === null || n === undefined ? '-' : `${n.toFixed(digits)} ms`);
