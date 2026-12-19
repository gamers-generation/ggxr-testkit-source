// SPDX-License-Identifier: GPL-3.0-only
// Speaker loudness with the phone microphone. Readings use the SPL log's own logic (core/tests/audio/spl-log/spl.ts):
// the same validation, the same localStorage store (so they show up in the SPL log test too) and the same 'score:spl'
// payload, plus source / calibration fields. The microphone is opened only when the user taps Start, which is when
// Android asks for the permission.
import {
  addReading, parseStore, scorePayload, SIGNAL_CHOICES, STORAGE_KEY, validate, WEIGHTINGS, type Weighting,
} from '../../core/tests/audio/spl-log/spl';
import {
  CAL_KEY, calibrationLabel, DEFAULT_CAL, LevelMeter, msToDb, offsetFromReference, parseCalibration, splFromDbfs, weightedMeanSquare,
  type MicCalibration,
} from './mic-level';

const BLOCK = 4096;
const POLL_MS = 100;

export interface SplMicDeps {
  /** Default device name (the screen or glasses being tested). */
  deviceName(): string;
  /** A score event, as a test would send it with ctx.log(). */
  push(event: string, data: unknown): void;
}

const f1 = (n: number): string => (Number.isFinite(n) ? n.toFixed(1) : '-');

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function field(label: string, control: HTMLElement): HTMLLabelElement {
  const l = el('label', 'fld');
  l.append(el('span', 'fld-l', label), control);
  return l;
}

export class SplMic {
  readonly root = el('div', 'splmic');
  private cal: MicCalibration = DEFAULT_CAL;
  private weighting: Weighting = 'A';
  private stream: MediaStream | null = null;
  private ac: AudioContext | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly meter = new LevelMeter();
  private liveDbfs = -Infinity;
  private readonly live = el('div', 'fov-big', '-');
  private readonly stats = el('div', 'muted small', '');
  private readonly calText = el('div', 'small', '');
  private readonly msg = el('div', 'small', '');
  private readonly startBtn = el('button', 'btn', 'Start the microphone');

  constructor(private readonly d: SplMicDeps) {
    try { this.cal = parseCalibration(localStorage.getItem(CAL_KEY)); } catch { this.cal = DEFAULT_CAL; }
    this.build();
  }

  private build(): void {
    const r = this.root;
    r.append(el('p', 'm', 'Play a signal through the speakers you are testing (Audio signals on the glasses, the PC or this app), hold this phone where your ear would be, and measure for at least 10 seconds. Phone microphones are not sound level meters: without a calibration the number is only good for comparing devices measured the same way.'));

    const weighting = el('select');
    for (const w of WEIGHTINGS) { const o = el('option', '', `${w}-weighted`); o.value = w; weighting.append(o); }
    weighting.value = this.weighting;
    weighting.addEventListener('change', () => { this.weighting = weighting.value as Weighting; this.meter.reset(); this.render(); });
    this.startBtn.type = 'button';
    this.startBtn.addEventListener('click', () => { if (this.stream) this.stop(); else void this.start(); });
    const reset = el('button', 'btn alt', 'Restart the average');
    reset.type = 'button';
    reset.addEventListener('click', () => { this.meter.reset(); this.render(); });
    const row = el('div', 'row');
    row.append(this.startBtn, reset, field('Weighting', weighting));
    r.append(row, this.live, this.stats, this.calText);

    // Save
    r.append(el('h2', '', 'Save a reading'));
    const device = el('input'); device.type = 'text'; device.value = this.d.deviceName(); device.maxLength = 80;
    const signal = el('select');
    for (const s of SIGNAL_CHOICES.filter((x) => x.value !== 'custom')) { const o = el('option', '', s.label); o.value = s.value; signal.append(o); }
    const distance = el('input'); distance.type = 'number'; distance.value = '10'; distance.min = '1'; distance.inputMode = 'decimal';
    const save = el('button', 'btn', 'Save the average');
    save.type = 'button';
    save.addEventListener('click', () => this.save(device.value, signal.value, distance.value));
    const form = el('div', 'fov-form');
    form.append(field('Device', device), field('Signal', signal), field('Distance (cm)', distance), save);
    r.append(form, this.msg);

    // Calibration
    r.append(el('h2', '', 'Calibration (optional)'));
    r.append(el('p', 'm', 'With a real sound level meter next to the phone, play pink noise, let both settle, and enter what the meter shows. Every later reading is then shifted by the same amount. Calibrate again after changing phone cases or holding the phone differently.'));
    const ref = el('input'); ref.type = 'number'; ref.placeholder = 'dB'; ref.inputMode = 'decimal'; ref.min = '20'; ref.max = '140';
    const calBtn = el('button', 'btn', 'Calibrate to this reading');
    calBtn.type = 'button';
    calBtn.addEventListener('click', () => this.calibrate(Number(ref.value)));
    const clear = el('button', 'btn alt', 'Clear the calibration');
    clear.type = 'button';
    clear.addEventListener('click', () => { this.setCal(DEFAULT_CAL); this.note('Calibration cleared. Readings are uncalibrated again.', false); });
    const crow = el('div', 'fov-form');
    crow.append(field('Reference meter (dB)', ref), calBtn, clear);
    r.append(crow);
    this.render();
  }

  private note(text: string, bad: boolean): void { this.msg.textContent = text; this.msg.className = `small ${bad ? 'warn' : 'ok'}`; }

  private setCal(c: MicCalibration): void {
    this.cal = c;
    try { if (c.calibrated) localStorage.setItem(CAL_KEY, JSON.stringify(c)); else localStorage.removeItem(CAL_KEY); } catch { /* keep in memory */ }
    this.render();
  }

  private calibrate(refDb: number): void {
    const leq = this.meter.leqDbfs();
    if (this.meter.duration < 3) { this.note('Measure the reference sound for a few seconds first (Start the microphone).', true); return; }
    const off = offsetFromReference(refDb, leq);
    if (off === null) { this.note('Enter the reference meter reading in dB (20 to 140).', true); return; }
    this.setCal({ offsetDb: off, calibrated: true, note: `${this.weighting}-weighted reference` });
    this.note(`Calibrated: offset ${off.toFixed(1)} dB.`, false);
  }

  private save(device: string, signal: string, distance: string): void {
    if (this.meter.duration < 3) { this.note('Measure for a few seconds before saving (Start the microphone).', true); return; }
    const db = splFromDbfs(this.meter.leqDbfs(), this.cal);
    const v = validate({ device, signal, customSignal: '', weighting: this.weighting, distanceCm: distance, db: String(db), notes: calibrationLabel(this.cal) });
    if (!v.ok) { this.note(v.errors.join('. '), true); return; }
    try {
      const store = addReading(parseStore(localStorage.getItem(STORAGE_KEY)), v.reading);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch { /* the scorecard entry below still records it */ }
    this.d.push('score:spl', {
      ...scorePayload(v.reading), source: 'phone-mic', calibrated: this.cal.calibrated, offsetDb: this.cal.offsetDb,
      seconds: Math.round(this.meter.duration),
    });
    this.note(`Saved ${db.toFixed(1)} dB${this.weighting} (${calibrationLabel(this.cal)}) for ${v.reading.device}.`, false);
  }

  async start(): Promise<void> {
    if (this.stream) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    } catch (err) {
      this.note(`The microphone could not be opened (${String(err instanceof Error ? err.name : err)}). Allow the microphone for this app in Android settings to use this.`, true);
      return;
    }
    const ac = new AudioContext();
    this.ac = ac;
    const an = ac.createAnalyser();
    an.fftSize = BLOCK;
    an.smoothingTimeConstant = 0;
    ac.createMediaStreamSource(this.stream).connect(an);
    void ac.resume();
    const buf = new Float32Array(BLOCK);
    this.meter.reset();
    this.timer = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      const ms = weightedMeanSquare(buf, ac.sampleRate, this.weighting);
      this.liveDbfs = msToDb(ms);
      this.meter.add(ms, POLL_MS / 1000);
      this.render();
    }, POLL_MS);
    this.note('', false);
    this.render();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    void this.ac?.close().catch(() => undefined);
    this.ac = null;
    this.liveDbfs = -Infinity;
    this.render();
  }

  private render(): void {
    const on = !!this.stream;
    this.startBtn.textContent = on ? 'Stop the microphone' : 'Start the microphone';
    const w = this.weighting;
    this.live.textContent = on ? `${f1(splFromDbfs(this.liveDbfs, this.cal))} dB${w} now` : 'Microphone off';
    this.live.className = on ? 'fov-big' : 'm';
    const leq = this.meter.leqDbfs();
    this.stats.textContent = this.meter.duration > 0
      ? `Average ${f1(splFromDbfs(leq, this.cal))} dB${w} over ${this.meter.duration.toFixed(0)} s, highest ${f1(splFromDbfs(this.meter.maxDbfs(), this.cal))} dB${w}. Full scale is ${f1(this.cal.offsetDb)} dB.`
      : '';
    this.calText.textContent = this.cal.calibrated
      ? `Calibrated: offset ${this.cal.offsetDb.toFixed(1)} dB.`
      : 'Uncalibrated phone microphone: the level uses the Android nominal microphone sensitivity and can be off by 5 dB or more.';
    this.calText.className = `small ${this.cal.calibrated ? 'ok' : 'warn'}`;
  }
}
