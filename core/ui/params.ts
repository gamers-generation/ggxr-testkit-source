// SPDX-License-Identifier: GPL-3.0-only
import type { ParamSpec } from '../types';

/** Build form controls from ParamSpecs. `onChange` fires for each edit with the key and new value. */
export function renderParams(
  container: HTMLElement,
  specs: readonly ParamSpec[],
  values: Record<string, unknown>,
  onChange: (key: string, value: unknown) => void,
): void {
  container.replaceChildren();
  for (const spec of specs) {
    const row = document.createElement('div');
    row.className = 'param';
    const label = document.createElement('label');
    label.textContent = spec.label;
    const ctl = document.createElement('div');
    ctl.className = 'ctl';
    const id = `param-${spec.key}`;
    label.htmlFor = id;
    const cur = values[spec.key] ?? spec.default;

    switch (spec.type) {
      case 'number': {
        const num = document.createElement('input');
        num.type = 'number';
        num.id = id;
        if (spec.min !== undefined) num.min = String(spec.min);
        if (spec.max !== undefined) num.max = String(spec.max);
        if (spec.step !== undefined) num.step = String(spec.step);
        num.value = String(cur);
        const emit = (v: string) => {
          const n = Number(v);
          if (Number.isFinite(n)) { values[spec.key] = n; onChange(spec.key, n); }
        };
        if (spec.min !== undefined && spec.max !== undefined) {
          const range = document.createElement('input');
          range.type = 'range';
          range.min = String(spec.min);
          range.max = String(spec.max);
          if (spec.step !== undefined) range.step = String(spec.step);
          range.value = String(cur);
          range.addEventListener('input', () => { num.value = range.value; emit(range.value); });
          num.addEventListener('input', () => { range.value = num.value; emit(num.value); });
          ctl.append(range, num);
        } else {
          num.addEventListener('input', () => emit(num.value));
          ctl.append(num);
        }
        break;
      }
      case 'boolean': {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.id = id;
        cb.checked = Boolean(cur);
        cb.addEventListener('change', () => { values[spec.key] = cb.checked; onChange(spec.key, cb.checked); });
        ctl.append(cb);
        break;
      }
      case 'color': {
        const c = document.createElement('input');
        c.type = 'color';
        c.id = id;
        c.value = String(cur);
        const hex = document.createElement('input');
        hex.type = 'text';
        hex.value = String(cur);
        hex.size = 8;
        c.addEventListener('input', () => { hex.value = c.value; values[spec.key] = c.value; onChange(spec.key, c.value); });
        hex.addEventListener('input', () => {
          if (/^#[0-9a-fA-F]{6}$/.test(hex.value)) {
            c.value = hex.value.toLowerCase();
            values[spec.key] = c.value;
            onChange(spec.key, c.value);
          }
        });
        ctl.append(c, hex);
        break;
      }
      case 'select': {
        const sel = document.createElement('select');
        sel.id = id;
        for (const o of spec.options) {
          const opt = document.createElement('option');
          opt.value = o.value;
          opt.textContent = o.label;
          sel.append(opt);
        }
        sel.value = String(cur);
        sel.addEventListener('change', () => { values[spec.key] = sel.value; onChange(spec.key, sel.value); });
        ctl.append(sel);
        break;
      }
      case 'text': {
        const t = document.createElement('input');
        t.type = 'text';
        t.id = id;
        t.value = String(cur);
        t.addEventListener('input', () => { values[spec.key] = t.value; onChange(spec.key, t.value); });
        ctl.append(t);
        break;
      }
    }
    row.append(label, ctl);
    container.append(row);
  }
}
