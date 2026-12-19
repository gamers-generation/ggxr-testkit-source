// SPDX-License-Identifier: GPL-3.0-only
import type { TestContext, TestModule } from '../../../types';
import { startFrameClock, type FrameClock, type FrameSample } from '../../../runner/frameclock';
import { HzMeter, fmtHz, hzMismatch } from '../_timing/hzmeter';
import { createStage, fitFont, font, type Stage } from '../_timing/stage';
import {
  BAR_BITS, BEEP_HZ, BEEP_MS, beepDue, beepEnvelope, dbToGain, expectedFlashPresentMs, frameBits, perfToCtxTime,
  SlateSequencer, type SlateFrame,
} from './slate';

const BG = '#000000';
const FG = '#ffffff';

function num(v: unknown, def: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

export function createSyncSlate(): TestModule {
  let ctx: TestContext | null = null;
  let stage: Stage | null = null;
  let clock: FrameClock | null = null;
  let meter = new HzMeter(600);
  let seq = new SlateSequencer({ countdownSec: 3, holdSec: 1, flash: true });
  let label = 'GGXR';
  let beepOn = true;
  let beepDb = -12;
  let audio: AudioContext | null = null;
  let beepAtCtx: number | null = null;
  let beepScheduled = false;
  let lastPaint = '';
  let lastF: SlateFrame | null = null;

  const reportedHz = (): number => ctx?.display.hz ?? 0;
  const periodMs = (): number => {
    const est = meter.samples >= 30 ? meter.live() : null;
    if (est && est.periodMs > 0) return est.periodMs;
    return reportedHz() > 0 ? 1000 / reportedHz() : 1000 / 60;
  };

  function readParams(p: Record<string, unknown>): void {
    const text = typeof p.label === 'string' ? p.label.trim() : '';
    label = text || ctx?.display.identity?.model || 'GGXR';
    beepOn = p.beep !== false;
    beepDb = Math.min(-3, Math.max(-60, num(p.beepDb, -12)));
  }

  function openAudio(): void {
    if (!beepOn || audio) return;
    const Ctor = (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext;
    if (!Ctor) return;
    try {
      audio = new Ctor({ latencyHint: 'interactive' }) as AudioContext;
      void audio.resume?.().catch(() => {});
    } catch { audio = null; }
  }

  /** Place the beep so it starts at the expected on-screen time of the flash frame. */
  function scheduleBeep(t: number, f: SlateFrame): void {
    beepScheduled = true;
    if (!audio) { ctx?.log('slate-beep', { ok: false, why: 'no audio context' }); return; }
    const presentMs = expectedFlashPresentMs(t, f.flashAtMs, periodMs());
    let map = { contextTime: audio.currentTime, performanceMs: performance.now() };
    const ts = (audio as any).getOutputTimestamp?.();
    if (ts && Number.isFinite(ts.contextTime) && Number.isFinite(ts.performanceTime) && ts.performanceTime > 0) {
      map = { contextTime: ts.contextTime, performanceMs: ts.performanceTime };
    }
    const start = perfToCtxTime(presentMs, map, audio.currentTime + 0.005);
    beepAtCtx = start;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'sine';
    osc.frequency.value = BEEP_HZ;
    const env = beepEnvelope(start, dbToGain(beepDb));
    gain.gain.setValueAtTime(0, 0);
    gain.gain.setValueAtTime(env[0][1], env[0][0]);
    for (let i = 1; i < env.length; i++) gain.gain.linearRampToValueAtTime(env[i][1], env[i][0]);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(start);
    osc.stop(start + BEEP_MS / 1000 + 0.02);
    if (audio.state !== 'running') ctx?.log('slate-beep', { ok: false, why: `audio context ${audio.state}` });
  }

  function drawBlack(s: Stage): void {
    s.g.fillStyle = BG;
    s.g.fillRect(0, 0, s.w, s.h);
  }

  function header(s: Stage, hz: number): void {
    const { g, w, h } = s;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.fillStyle = FG;
    g.font = fitFont(label, w * 0.9, h * 0.07);
    g.fillText(label, w / 2, Math.round(h * 0.09));
    const warn = hzMismatch(hz, reportedHz());
    const hzText = `${fmtHz(hz)} Hz${warn ? ' (differs from reported)' : ''}`;
    g.fillStyle = warn ? '#f1c40f' : '#9a9a9a';
    g.font = fitFont(hzText, w * 0.9, h * 0.04, false);
    g.fillText(hzText, w / 2, Math.round(h * 0.15));
  }

  function paint(f: SlateFrame): void {
    if (!stage || !ctx) return;
    const s = stage;
    const { g, w, h } = s;
    if (f.phase === 'wait' || f.phase === 'done') {
      const key = f.phase;
      if (key !== lastPaint) { drawBlack(s); lastPaint = key; }
      return;
    }
    lastPaint = f.phase;
    if (f.phase === 'flash' && f.white) {
      g.fillStyle = FG;
      g.fillRect(0, 0, w, h);
      return;
    }
    drawBlack(s);
    const hz = meter.samples >= 30 ? meter.live().hz : 0;
    header(s, hz);
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    if (f.phase === 'countdown') {
      const cx = Math.round(w / 2), cy = Math.round(h * 0.52), r = Math.round(Math.min(w, h) * 0.3);
      g.lineWidth = Math.max(2, Math.round(r * 0.04));
      g.strokeStyle = '#3a3a3a';
      g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
      g.strokeStyle = FG;
      g.beginPath(); g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * f.ringFrac); g.stroke();
      g.fillStyle = FG;
      g.font = font(r * 1.3);
      g.fillText(String(f.countdownNumber), cx, cy + Math.round(r * 0.45));
      return;
    }
    // flash with white switched off, or hold: counter, timecode, bar code
    const n = Math.max(0, f.n);
    g.fillStyle = FG;
    g.font = font(h * 0.3);
    g.fillText(String(n), Math.round(w / 2), Math.round(h * 0.45));
    g.font = font(h * 0.07);
    g.fillText(`${f.ms >= 0 ? '+' : ''}${f.ms} ms`, Math.round(w / 2), Math.round(h * 0.55));
    const bits = frameBits(n);
    const bw = Math.floor((w * 0.9) / BAR_BITS), bh = Math.round(h * 0.2);
    const x0 = Math.round((w - bw * BAR_BITS) / 2), y0 = Math.round(h * 0.68);
    for (let i = 0; i < BAR_BITS; i++) {
      g.fillStyle = '#404040';
      g.fillRect(x0 + i * bw, y0, bw, bh);
      g.fillStyle = bits[i] ? FG : BG;
      g.fillRect(x0 + i * bw + 3, y0 + 3, bw - 6, bh - 6);
    }
  }

  function onFrame(s: FrameSample): void {
    if (!ctx || !stage) return;
    meter.push(s.frame, s.dt, s.t);
    const p = periodMs();
    const f = seq.frame(s.t, p);
    lastF = f;
    if (beepOn && beepDue(f, s.t, beepScheduled, seq.wasMissed)) scheduleBeep(s.t, f);
    if (f.missedNow) {
      ctx.log('slate-missed', { t: s.t, flashAtMs: f.flashAtMs, lateMs: Number((s.t - f.flashAtMs).toFixed(2)) });
    }
    if (f.flashStarted) {
      ctx.log('slate', { flashAtMs: s.t, frameMs: Number(p.toFixed(4)), beepAtCtxTime: beepAtCtx });
      ctx.hud(`slate flash at ${s.t.toFixed(2)} ms`);
    }
    paint(f);
  }

  return {
    mount(el, context) {
      ctx = context;
      meter = new HzMeter(600);
      readParams(context.params);
      const cd = Math.max(0, Math.min(10, num(context.params.countdownSec, 3)));
      seq = new SlateSequencer({
        startAtMs: context.startAtMs, countdownSec: cd, holdSec: Math.max(0, num(context.params.holdSec, 1)),
        flash: context.params.flash !== false,
      });
      beepScheduled = false; beepAtCtx = null; lastPaint = ''; lastF = null;
      openAudio();
      stage = createStage(el, context, (s) => { lastPaint = ''; drawBlack(s); if (lastF) paint(lastF); });
      ctx.hud('sync slate');
      clock = startFrameClock(onFrame);
    },
    update(params) { if (ctx) { ctx.params = { ...ctx.params, ...params }; readParams(ctx.params); } },
    unmount() {
      clock?.stop(); clock = null;
      stage?.destroy(); stage = null;
      try { void audio?.close(); } catch { /* ignore */ }
      audio = null; ctx = null;
    },
  };
}

export default createSyncSlate();
