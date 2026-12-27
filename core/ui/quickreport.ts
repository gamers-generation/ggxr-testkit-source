// SPDX-License-Identifier: GPL-3.0-only
// Quick check report: self-contained HTML (inline CSS, no external resources, masked serial only) and JSON.
import { ASKED_STEPS, fmtHz, summaryText, type Issue, type QuickInput, type QuickResult } from './quickcheck';
import { CLASS_LABEL } from './scorecard';
import type { PowerReport } from '../power/data';
import type { ColourReadout } from './colour-readout';
import tokensCss from './tokens.css?raw';
import badge48 from '../assets/brand/gg_badge_48.png?inline';

export const esc = (s: unknown): string =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** The GG badge at 48 px as a data: URI (about 5 kB), so the report stays one self-contained file. */
export const BADGE_DATA_URI: string = badge48;

/** Issue severity to the dot class (info is a note, not a pass). */
export const DOT_CLASS: Record<Issue['severity'], string> = { bad: 'bad', warn: 'warn', info: 'info' };

export interface BenchRow { label: string; /** What was measured; null when it was not. */ measured: string | null; /** Native or claimed value, '' when there is none. */ reference: string }

/** The bench sheet block: measured values against the display's native or claimed ones. */
export function benchRows(input: QuickInput): BenchRow[] {
  const d = input.display;
  const m = input.measured;
  const nat = d.identity?.nativeMode;
  const mode = (w: number, h: number, hz: number): string => `${w}×${h}${hz > 0 ? ` @ ${fmtHz(hz)} Hz` : ''}`;
  return [
    { label: 'Mode (OS setting)', measured: mode(d.pixels.width, d.pixels.height, d.refreshRate), reference: nat ? mode(nat.width, nat.height, nat.hz) : '' },
    { label: 'Refresh', measured: m ? `${m.hz.toFixed(2)} Hz` : null, reference: nat ? `${fmtHz(nat.hz)} Hz` : d.refreshRate > 0 ? `${fmtHz(d.refreshRate)} Hz` : '' },
    { label: 'Jitter', measured: m ? `${m.jitterMs.toFixed(2)} ms` : null, reference: '' },
    { label: 'Missed frames', measured: m ? String(m.missed) : null, reference: m ? '0' : '' },
    { label: 'Windows scaling', measured: `${Math.round(d.scaleFactor * 100)}%`, reference: '100%' },
    { label: 'Colour depth', measured: d.colorDepth > 0 ? `${d.colorDepth} bit` : null, reference: '' },
  ];
}

const BENCH_HIDE = new Set(['Windows scaling', 'Colour depth', 'Measured refresh', 'Jitter', 'Missed frames']);

export interface ReportMeta {
  /** ISO time of the run. */
  at: string;
  appVersion?: string;
  flavor?: string;
  /** The Estimated power section; left out while that section is turned off. */
  power?: PowerReport;
  /** Gamut, HDR and EDID text readout of the display. */
  colour?: ColourReadout;
}

/** File name stem: "2026-11-21 1430 VITURE Beast" with characters Windows does not allow removed. */
export function reportStem(at: Date, deviceName: string): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())} ${p(at.getHours())}${p(at.getMinutes())}`;
  const dev = deviceName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'display';
  return `${stamp} ${dev}`;
}

export function reportJson(input: QuickInput, result: QuickResult, meta: ReportMeta): Record<string, unknown> {
  const d = input.display;
  return {
    kind: 'ggxr-quick-check',
    version: 1,
    at: meta.at,
    ...(meta.appVersion ? { appVersion: meta.appVersion } : {}),
    ...(meta.flavor ? { flavor: meta.flavor } : {}),
    completed: input.completed,
    display: {
      name: d.name, pixels: d.pixels, refreshRate: d.refreshRate, scaleFactor: d.scaleFactor, colorDepth: d.colorDepth, primary: d.primary, hdr: d.hdr,
      identity: d.identity ? {
        makerName: d.identity.makerName, makerCode: d.identity.makerCode, model: d.identity.model, productCode: d.identity.productCode,
        serialMasked: d.identity.serialMasked, year: d.identity.year, reportedSizeCm: d.identity.reportedSizeCm, nativeMode: d.identity.nativeMode,
      } : null,
    },
    measured: input.measured,
    answers: input.answers,
    summary: result.sentences,
    issueCount: result.issueCount,
    issues: result.issues,
    facts: result.facts,
    ...(meta.colour ? { colour: meta.colour } : {}),
    ...(meta.power ? { power: meta.power } : {}),
  };
}

const localDay = (at: string): string => { const d = new Date(at); return Number.isNaN(d.getTime()) ? at : d.toLocaleString(); };

export function reportHtml(input: QuickInput, result: QuickResult, meta: ReportMeta): string {
  const d = input.display;
  const when = new Date(meta.at);
  const whenText = Number.isNaN(when.getTime()) ? meta.at : when.toLocaleString();
  const issues = result.issues.length
    ? result.issues.map((i) => `<li><span class="dot ${DOT_CLASS[i.severity]}"></span><div><div class="t">${esc(i.title)}</div><div class="adv">${esc(i.detail)}</div>${i.fix ? `<div class="fix">${esc(i.fix)}</div>` : ''}</div></li>`).join('')
    : '<li class="none"><span class="dot ok"></span><div class="t">Nothing to report</div></li>';
  const bench = benchRows(input).map((r) => `<tr><th>${esc(r.label)}</th><td class="m">${r.measured === null ? '<span class="na">not measured</span>' : `<i class="live-dot stale"></i>${esc(r.measured)}`}</td><td class="c">${esc(r.reference)}</td></tr>`).join('');
  const facts = result.facts.filter((f) => !BENCH_HIDE.has(f.label)).map((f) => `<tr><th>${esc(f.label)}</th><td class="v">${esc(f.value)}</td></tr>`).join('');
  const answers = ASKED_STEPS.map((s) => {
    const a = input.answers[s.id];
    const text = a === undefined ? (Object.prototype.hasOwnProperty.call(input.answers, s.id) ? 'skipped' : 'not reached') : typeof a === 'number' ? `${a} of 5` : a ? 'yes' : 'no';
    return `<tr><th>${esc(s.question)}</th><td class="v">${esc(text)}</td></tr>`;
  }).join('');
  const cr = meta.colour;
  const colour = cr ? `<h2>Gamut, HDR and EDID</h2><table>${[...cr.display, ...cr.screen].map((r) => `<tr><th>${esc(r.label)}</th><td class="v">${esc(r.value)}</td></tr>`).join('')}</table>${cr.note ? `<p class="adv">${esc(cr.note)}</p>` : ''}` : '';
  const pw = meta.power;
  const power = pw ? `<h2>Estimated power</h2><table>${pw.rows.length
    ? pw.rows.map((r) => `<tr><th>${esc(r.label)}${r.detail ? `<div class="adv">${esc(r.detail)}</div>` : ''}</th><td class="v">${esc(r.value)}</td><td class="v">${esc(CLASS_LABEL[r.cls])}</td><td class="v">${esc(localDay(r.at))}</td></tr>`).join('')
    : '<tr><th>Nothing measured for this display yet</th></tr>'}</table>${pw.notes.map((n) => `<p class="adv">${esc(n)}</p>`).join('')}` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Quick check, ${esc(d.name)}</title>
<style>
${tokensCss}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:400 14px/20px var(--font-ui)}
main{max-width:760px;margin:0 auto;padding:48px 24px}
.head{display:flex;align-items:center;gap:16px;padding-bottom:24px;border-bottom:1px solid var(--hairline-strong)}
.head img{width:48px;height:48px;display:block}
.head .who{flex:1;min-width:0}
.head h1{margin:0;font-size:20px;line-height:28px;font-weight:500}
.head .when{font:400 13px/16px var(--font-mono);color:var(--text-3);font-variant-numeric:tabular-nums}
.head .app{font-size:13px;color:var(--text-3);text-align:right}
h2{font-size:13px;line-height:20px;font-weight:500;color:var(--text-2);margin:32px 0 8px}
.sum{background:var(--surface-2);border:1px solid var(--hairline);border-radius:12px;padding:16px;margin-top:24px;color:var(--text-2)}
.sum .hl{font-size:16px;line-height:24px;font-weight:500;color:var(--text);margin:0 0 4px}
table{border-collapse:collapse;width:100%}
th,td{text-align:left;padding:0 8px 0 0;height:32px;border-bottom:1px solid var(--hairline);vertical-align:middle;font-weight:400}
th{color:var(--text-2)}
thead th{color:var(--text-3);font-size:12px;border-bottom-color:var(--hairline-strong)}
.bench{border-top:1px solid var(--hairline-strong)}
thead th.r{font-family:var(--font-ui);font-size:12px;text-align:right}
td.m,td.c,td.v{font-family:var(--font-mono);font-size:13px;font-variant-numeric:tabular-nums;text-align:right}
td.m{color:var(--text);padding-right:16px;white-space:nowrap}
td.c{color:var(--text-2);white-space:nowrap;padding-right:0}
td.v{color:var(--text);padding-right:0}
.na{color:var(--text-3);font-family:var(--font-ui)}
.live-dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--ok);margin-right:8px;vertical-align:middle}
.live-dot.stale{background:var(--text-3)}
ul{list-style:none;margin:0;padding:0}
li{display:flex;gap:12px;padding:12px 0;border-top:1px solid var(--hairline)}
li:first-child{border-top:0}
.dot{flex:none;width:8px;height:8px;border-radius:50%;margin-top:6px}
.dot.bad{background:var(--bad)}.dot.warn{background:var(--warn)}.dot.info{background:var(--text-3)}.dot.ok{background:var(--ok)}
.t{font-size:14px;color:var(--text)}
.adv{font-size:13px;color:var(--text-2)}
.fix{font-size:13px;color:var(--text)}
li.none{align-items:center}
footer{margin-top:48px;color:var(--text-3);font-size:12px}
</style></head><body><main>
<div class="head"><img src="${BADGE_DATA_URI}" width="48" height="48" alt="GG"><div class="who"><h1>${esc(d.name)}</h1><div class="when">${esc(whenText)}</div></div><div class="app">Quick check${meta.appVersion ? `<br>GGXR Test Kit ${esc(meta.appVersion)}` : ''}</div></div>
<div class="sum"><p class="hl">${esc(result.headline)}</p>${esc(summaryText(result))}</div>
<h2>Measured against native</h2>
<table class="bench"><thead><tr><th></th><th class="r">Measured</th><th class="r">Native or claimed</th></tr></thead><tbody>${bench}</tbody></table>
<h2>Issues</h2><ul>${issues}</ul>
<h2>Details</h2><table>${facts}</table>
${colour}
${power}
<h2>Your answers</h2><table>${answers}</table>
<footer>Saved by GGXR Test Kit. The serial number, when known, is masked.</footer>
</main></body></html>
`;
}
