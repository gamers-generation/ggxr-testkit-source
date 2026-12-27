// SPDX-License-Identifier: GPL-3.0-only
import type { ParamSpec } from '../types';
import { defaultParams, isShown, moreState, resetParams } from '../runner/params';
import { moreRowShown, type ViewMode } from './viewmode';
import './params.css';

export interface RenderParamsOpts {
  /** "More options" is open (closed by default); `onToggle` lets the caller keep that across a re-render. */
  open?: boolean;
  onToggle?(open: boolean): void;
  /** What "Reset" and the changed mark compare with, when it is not the manifest's defaults. */
  defaults?: Record<string, unknown>;
  /** false: no action buttons (the playlist editor: nothing is running to act on). */
  actions?: boolean;
  /** Simple view: "More options" is only there when one of its values differs from its default. */
  view?: ViewMode;
}

/** Build form controls from ParamSpecs. `onChange` fires for each edit with the key and new value. */
export function renderParams(
  container: HTMLElement,
  specs: readonly ParamSpec[],
  values: Record<string, unknown>,
  onEdit: (key: string, value: unknown) => void,
  opts: RenderParamsOpts = {},
): void {
  container.replaceChildren();
  const defaults = opts.defaults ?? defaultParams(specs);
  const rows: [ParamSpec, HTMLElement][] = [];
  const more = document.createElement('details');
  more.className = 'more-options';
  more.open = !!opts.open;
  const summary = document.createElement('summary');
  more.append(summary);
  more.addEventListener('toggle', () => opts.onToggle?.(more.open));
  // Once shown it stays until the form is drawn again, so it never vanishes from under the control being changed.
  let kept = false;
  const refresh = (): void => {
    for (const [spec, row] of rows) row.hidden = !isShown(spec, specs, values);
    const m = moreState(specs.filter((s) => opts.actions !== false || s.type !== 'action'), values, defaults);
    kept = m.count > 0 && (kept || moreRowShown(opts.view ?? 'advanced', m));
    more.hidden = !kept;
    summary.textContent = `More options (${m.count})${m.changed ? ' \u00b7 changed' : ''}`;
    summary.classList.toggle('changed', m.changed);
  };
  const onChange = (key: string, value: unknown): void => { onEdit(key, value); refresh(); };

  for (const spec of specs) {
    if (spec.type === 'action' && opts.actions === false) continue;
    const row = document.createElement('div');
    row.className = 'param';
    const label = document.createElement('label');
    label.textContent = spec.label;
    const ctl = document.createElement('div');
    ctl.className = 'ctl';
    const id = `param-${spec.key}`;
    label.htmlFor = id;
    const cur = spec.type === 'action' ? undefined : (values[spec.key] ?? spec.default);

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
      case 'action': {
        const b = document.createElement('button');
        b.type = 'button';
        b.id = id;
        b.textContent = spec.label;
        // A press, not a state: the running test acts on the change to true.
        b.addEventListener('click', () => { onEdit(spec.key, true); onEdit(spec.key, false); });
        ctl.append(b);
        label.textContent = '';
        label.removeAttribute('for');
        break;
      }
    }
    row.append(label, ctl);
    rows.push([spec, row]);
    (spec.advanced ? more : container).append(row);
  }
  if (rows.some(([s]) => s.advanced)) {
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'reset-params';
    reset.textContent = 'Reset';
    reset.title = 'Put these settings back to their defaults';
    reset.addEventListener('click', () => {
      for (const key of resetParams(specs, values, defaults)) onEdit(key, values[key]);
      renderParams(container, specs, values, onEdit, { ...opts, open: true });
      // In Simple the row goes with the last changed value: the focus moves to the first setting then.
      const row = container.querySelector<HTMLElement>('.more-options');
      (row && !row.hidden ? row.querySelector<HTMLElement>('.reset-params') : container.querySelector<HTMLElement>('.param:not([hidden]) :is(input, select, button)'))?.focus();
    });
    more.append(reset);
    container.append(more);
  }
  refresh();
}
