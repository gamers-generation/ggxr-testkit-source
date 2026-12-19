// SPDX-License-Identifier: GPL-3.0-only
// FOV method B dialog (P4): calibrate a camera from a photo of the board view, then measure the FOV from a photo of the
// marker view. The maths is in core/fov and core/ui/fovphoto.ts; this file decodes images, draws and handles clicks.
import type { DisplayDescriptor, GgxrApi } from '../../app/shared';
import type { FovResult } from '../types';
import type { CameraProfile, PhotoImage, Pt, ScreenCorners } from '../fov';
import { btn, h, labelled, numInput, select, textInput } from './dom';
import {
  CORNER_LABEL, CORNER_NAMES, boardSquarePx, calibrateFromPhoto, cornersLookValid, decodeScale, detectScreen, measureFromCorners,
  profileForPhoto, profileLabel, snapCorner, upsertProfile, type CornerName,
} from './fovphoto';
import { newEntryId } from './scorecard';

interface Loaded { photo: PhotoImage; bitmap: ImageBitmap; name: string; scaled: boolean; origW: number; origH: number }

/** Decode a file to RGBA pixels, honouring the EXIF orientation. Photos beyond ~40 megapixels are scaled down first. */
export async function decodePhoto(file: File): Promise<Loaded> {
  const probe = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = decodeScale(probe.width, probe.height);
  const origW = probe.width, origH = probe.height;
  let bitmap = probe;
  if (scale < 1) {
    probe.close();
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image', resizeWidth: Math.round(origW * scale), resizeHeight: Math.round(origH * scale), resizeQuality: 'high' });
  }
  const c = document.createElement('canvas');
  c.width = bitmap.width;
  c.height = bitmap.height;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) throw new Error('2D canvas is not available');
  g.drawImage(bitmap, 0, 0);
  const data = g.getImageData(0, 0, c.width, c.height);
  return { photo: { width: data.width, height: data.height, data: data.data }, bitmap, name: file.name, scaled: scale < 1, origW, origH };
}

export interface FovDialogDeps {
  api: GgxrApi;
  modal: HTMLElement;
  body: HTMLElement;
  displays(): DisplayDescriptor[];
  selectedDisplay(): number | null;
  /** Called after a result is saved to the scorecard. */
  onSaved(): void;
}

export interface FovDialog {
  open(tab?: 'measure' | 'calibrate'): void;
  close(): void;
  /** QA: load a photo as if it was dropped (calibrate needs the form values). */
  qaLoad(tab: 'measure' | 'calibrate', file: File, form?: { name: string; squareMm: number; distanceMm: number }): Promise<void>;
}

const COLOURS: Record<CornerName, string> = { tl: '#e06c6c', tr: '#d9a441', bl: '#5cbf8a', br: '#8a9cf0' };

/** Photo on a canvas with the four corners drawn; corners can be dragged or placed by clicking. */
class CornerCanvas {
  readonly el = h('canvas', 'fov-canvas');
  corners: Partial<Record<CornerName, Pt>> = {};
  private view = 1;
  private drag: CornerName | null = null;
  /** Manual placement: the next corner to click (null = off). */
  placing: number | null = null;
  onChange: () => void = () => undefined;
  onPlaceStep: () => void = () => undefined;

  constructor(private readonly loaded: Loaded, private readonly maxW = 860) {
    const p = loaded.photo;
    this.view = Math.min(1, maxW / p.width);
    this.el.width = Math.round(p.width * this.view);
    this.el.height = Math.round(p.height * this.view);
    this.el.addEventListener('pointerdown', (e) => this.down(e));
    this.el.addEventListener('pointermove', (e) => this.move(e));
    this.el.addEventListener('pointerup', (e) => this.up(e));
    this.draw();
  }

  private toImage(e: PointerEvent): Pt {
    const r = this.el.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * this.loaded.photo.width, y: ((e.clientY - r.top) / r.height) * this.loaded.photo.height };
  }

  private down(e: PointerEvent): void {
    const pt = this.toImage(e);
    if (this.placing !== null) {
      const name = CORNER_NAMES[this.placing];
      this.corners[name] = snapCorner(this.loaded.photo, pt, name);
      this.placing++;
      if (this.placing >= CORNER_NAMES.length) this.placing = null;
      this.draw();
      this.onPlaceStep();
      if (this.placing === null) this.onChange();
      return;
    }
    let best: CornerName | null = null, bd = 18 / this.view;
    for (const n of CORNER_NAMES) {
      const c = this.corners[n];
      if (!c) continue;
      const dd = Math.hypot(c.x - pt.x, c.y - pt.y);
      if (dd < bd) { bd = dd; best = n; }
    }
    if (best) { this.drag = best; this.el.setPointerCapture(e.pointerId); }
  }

  private move(e: PointerEvent): void {
    if (!this.drag) return;
    this.corners[this.drag] = this.toImage(e);
    this.draw();
  }

  private up(e: PointerEvent): void {
    if (!this.drag) return;
    const n = this.drag;
    this.drag = null;
    this.corners[n] = snapCorner(this.loaded.photo, this.toImage(e), n); // snaps to the marker corner when one is near
    this.draw();
    this.onChange();
  }

  complete(): ScreenCorners | null {
    const c = this.corners;
    if (!c.tl || !c.tr || !c.bl || !c.br) return null;
    return { tl: c.tl, tr: c.tr, bl: c.bl, br: c.br, ...(this.centre ? { centre: this.centre } : {}) };
  }
  centre: Pt | undefined;

  draw(extra?: Pt[]): void {
    const g = this.el.getContext('2d');
    if (!g) return;
    g.drawImage(this.loaded.bitmap, 0, 0, this.el.width, this.el.height);
    const s = this.view;
    if (extra) {
      g.fillStyle = 'rgba(138,156,240,.9)';
      for (const p of extra) { g.beginPath(); g.arc(p.x * s, p.y * s, 3, 0, Math.PI * 2); g.fill(); }
    }
    const c = this.corners;
    if (c.tl && c.tr && c.br && c.bl) {
      g.strokeStyle = 'rgba(255,255,255,.75)';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(c.tl.x * s, c.tl.y * s); g.lineTo(c.tr.x * s, c.tr.y * s); g.lineTo(c.br.x * s, c.br.y * s); g.lineTo(c.bl.x * s, c.bl.y * s); g.closePath();
      g.stroke();
    }
    g.font = '12px "Segoe UI", system-ui, sans-serif';
    for (const n of CORNER_NAMES) {
      const p = c[n];
      if (!p) continue;
      g.strokeStyle = COLOURS[n];
      g.lineWidth = 2;
      g.beginPath(); g.arc(p.x * s, p.y * s, 9, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.moveTo(p.x * s - 14, p.y * s); g.lineTo(p.x * s + 14, p.y * s); g.moveTo(p.x * s, p.y * s - 14); g.lineTo(p.x * s, p.y * s + 14); g.stroke();
      g.fillStyle = COLOURS[n];
      g.fillText(n.toUpperCase(), p.x * s + 12, p.y * s - 10);
    }
  }
}

function dropZone(onFile: (f: File) => void, label: string): HTMLElement {
  const z = h('div', 'drop');
  const input = h('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.hidden = true;
  input.addEventListener('change', () => { const f = input.files?.[0]; if (f) onFile(f); input.value = ''; });
  z.append(h('span', '', label), btn('Choose a photo', () => input.click()), input);
  z.addEventListener('dragover', (e) => { e.preventDefault(); z.classList.add('over'); });
  z.addEventListener('dragleave', () => z.classList.remove('over'));
  z.addEventListener('drop', (e) => {
    e.preventDefault();
    z.classList.remove('over');
    const f = e.dataTransfer?.files?.[0];
    if (f) onFile(f);
  });
  return z;
}

export function initFovDialog(d: FovDialogDeps): FovDialog {
  const { api } = d;
  let tab: 'measure' | 'calibrate' = 'measure';
  let profiles: CameraProfile[] = [];
  let profileKey = '';
  // calibrate form
  let calName = '';
  let calSquare: number | undefined;
  let calDist: number | undefined;
  let calCols = 9;
  let calRows = 6;
  let calMsg = '';
  let calResult: { profile: CameraProfile; hFovDeg: number; corners: Pt[] } | null = null;
  let calLoaded: Loaded | null = null;
  // measure state
  let mLoaded: Loaded | null = null;
  let mCanvas: CornerCanvas | null = null;
  let mMsg = '';
  let mResult: FovResult | null = null;
  let mSaved = '';
  let scrW: number | undefined;
  let scrH: number | undefined;

  const target = (): DisplayDescriptor | undefined => d.displays().find((x) => x.id === d.selectedDisplay());

  function screenPx(): { w: number; h: number } | null {
    const t = target();
    const w = scrW ?? t?.pixels.width, hh = scrH ?? t?.pixels.height;
    return w && hh ? { w, h: hh } : null;
  }

  function profileSel(): CameraProfile | undefined { return profiles.find((p) => profileLabel(p) === profileKey) ?? profiles[0]; }

  function showResult(r: FovResult, saved: string): HTMLElement {
    const box = h('div', 'fov-result');
    const big = (t: string): HTMLElement => h('div', 'fov-big', t);
    box.append(big(`H ${r.hDeg.toFixed(1)}°   V ${r.vDeg.toFixed(1)}°   D ${r.dDeg.toFixed(1)}°`), big(`${r.ppd.toFixed(1)} pixels per degree`));
    const lines: string[] = [];
    if (r.perEdgeDeg) lines.push(`From the camera axis: left ${r.perEdgeDeg.left.toFixed(1)}°, right ${r.perEdgeDeg.right.toFixed(1)}°, top ${r.perEdgeDeg.top.toFixed(1)}°, bottom ${r.perEdgeDeg.bottom.toFixed(1)}°`);
    if (r.equivalentScreen) lines.push(`Like a ${Math.round(r.equivalentScreen.diagIn)}" screen at ${r.equivalentScreen.atM} m`);
    if (r.residualDeg !== undefined) lines.push(`Centre check: ${r.residualDeg.toFixed(2)}° off${r.residualDeg > 0.5 ? ' (check the corners)' : ''}`);
    lines.push(`Screen: ${r.screenPx.w} × ${r.screenPx.h} px${r.cameraProfile ? `, camera "${r.cameraProfile}"` : ''}`);
    for (const l of lines) box.append(h('div', 'muted small', l));
    if (saved) box.append(h('div', 'ok small', saved));
    return box;
  }

  function renderCalibrate(root: HTMLElement): void {
    root.append(h('p', 'muted small', 'Do this once per camera and zoom setting. Show the "Calibration board" view of the FOV (camera) test on any screen, measure one square with a ruler, and photograph the board straight on from a known distance.'));
    const t = target();
    const hint = t ? `On ${t.pixels.width}×${t.pixels.height} the test draws squares of ${boardSquarePx(t.pixels.width, t.pixels.height, calCols, calRows)} px. Measure a square on the screen you used for the photo.` : '';
    if (hint) root.append(h('p', 'muted small', hint));
    const form = h('div', 'fov-form');
    form.append(
      labelled('Camera name', textInput(calName, (v) => { calName = v; }, { placeholder: 'Osmo Pocket 3 wide', size: 26, maxLength: 80 })),
      labelled('One square (mm)', numInput(calSquare, (v) => { calSquare = v; }, { min: 1, max: 500, step: 0.1, width: 90 })),
      labelled('Lens to screen (mm)', numInput(calDist, (v) => { calDist = v; }, { min: 20, max: 20000, step: 1, width: 90 })),
      labelled('Board corners across', numInput(calCols, (v) => { calCols = Math.round(v ?? 9); }, { min: 4, max: 20, step: 1, width: 64 })),
      labelled('down', numInput(calRows, (v) => { calRows = Math.round(v ?? 6); }, { min: 3, max: 14, step: 1, width: 64 })),
    );
    root.append(form);
    root.append(dropZone((f) => { void runCalibrate(f); }, 'Drop the board photo here, or'));
    if (calMsg) root.append(h('div', calResult ? 'ok small' : 'warn small', calMsg));
    if (calLoaded && calResult) {
      const cv = new CornerCanvas(calLoaded, 760);
      cv.draw(calResult.corners);
      const p = calResult.profile;
      const box = h('div', 'fov-result');
      box.append(h('div', 'fov-big', `Focal length ${p.focalPx.toFixed(0)} px`), h('div', 'muted small', `Lens distortion k1 ${p.k1.toFixed(3)}, residual ${p.residualPx.toFixed(2)} px. The camera sees ${calResult.hFovDeg.toFixed(1)}° across the photo (${p.imageW}×${p.imageH}).`));
      const save = btn('Save camera profile', () => {
        profiles = upsertProfile(profiles, p);
        void api.cameraProfilesSave(profiles).then((l) => { profiles = l; profileKey = profileLabel(p); calMsg = `Saved "${p.name}"`; tab = 'measure'; render(); });
      }, 'primary');
      box.append(save);
      root.append(box, cv.el);
    }
  }

  async function runCalibrate(file: File): Promise<void> {
    calMsg = 'Reading the photo';
    calResult = null;
    render();
    try {
      calLoaded = await decodePhoto(file);
    } catch (err) { calMsg = `Could not read that image: ${String(err)}`; render(); return; }
    const r = calibrateFromPhoto(calLoaded.photo, { cols: calCols, rows: calRows, squareMm: calSquare ?? 0, distanceMm: calDist ?? 0, name: calName });
    if (!r.ok) { calMsg = r.reason; calLoaded = null; render(); return; }
    calResult = { profile: r.profile, hFovDeg: r.hFovDeg, corners: r.corners };
    calMsg = `Found the ${calCols} × ${calRows} corners. Check the result, then save it.`;
    render();
  }

  function recompute(): void {
    mResult = null;
    mSaved = '';
    const cv = mCanvas, prof = profileSel(), sp = screenPx();
    if (!cv || !mLoaded) return;
    if (!prof) { mMsg = 'Calibrate a camera first, in the Calibrate tab'; return; }
    if (!sp) { mMsg = 'No target display. Pick one in the top bar'; return; }
    const corners = cv.complete();
    if (!corners) return;
    const bad = cornersLookValid(corners, mLoaded.photo.width, mLoaded.photo.height);
    if (bad) { mMsg = bad; return; }
    const pp = profileForPhoto(prof, mLoaded.photo.width, mLoaded.photo.height);
    if (!pp.ok) { mMsg = pp.reason; return; }
    try {
      mResult = measureFromCorners(pp.profile, corners, sp);
      mResult.cameraProfile = prof.name;
      mMsg = pp.scaled ? 'Photo size differs from the profile, so the profile was scaled to match' : '';
    } catch (err) { mMsg = `Could not compute the FOV: ${String(err instanceof Error ? err.message : err)}`; }
  }

  async function loadMeasure(file: File): Promise<void> {
    mMsg = 'Reading the photo';
    mResult = null; mSaved = ''; mCanvas = null;
    render();
    try { mLoaded = await decodePhoto(file); } catch (err) { mMsg = `Could not read that image: ${String(err)}`; mLoaded = null; render(); return; }
    const cv = new CornerCanvas(mLoaded);
    mCanvas = cv;
    cv.onChange = () => { recompute(); render(true); };
    cv.onPlaceStep = () => { mMsg = cv.placing === null ? '' : `Click the ${CORNER_LABEL[CORNER_NAMES[cv.placing]]} corner of the screen`; updateMsg(); };
    const det = detectScreen(mLoaded.photo);
    if (det.ok) {
      cv.corners = { tl: det.corners.tl, tr: det.corners.tr, bl: det.corners.bl, br: det.corners.br };
      cv.centre = det.corners.centre;
      mMsg = 'Found the four corner markers. Drag a corner if one is off, and it snaps to the marker';
      recompute();
    } else {
      mMsg = `${det.reason} Place the corners by hand: click each corner of the screen.`;
      cv.placing = 0;
      cv.corners = {};
      mMsg += ` Click the ${CORNER_LABEL.tl} corner.`;
    }
    cv.draw();
    render(true);
  }

  let msgEl: HTMLElement | null = null;
  function updateMsg(): void { if (msgEl) msgEl.textContent = mMsg; }

  function renderMeasure(root: HTMLElement): void {
    if (profiles.length === 0) {
      root.append(h('div', 'warn', 'No camera profile yet'), btn('Calibrate a camera', () => { tab = 'calibrate'; render(); }, 'primary'));
      return;
    }
    const t = target();
    const row = h('div', 'fov-form');
    const sel = select(profiles.map((p) => ({ value: profileLabel(p), label: profileLabel(p) })), profileLabel(profileSel() ?? profiles[0]), (v) => { profileKey = v; recompute(); render(true); });
    row.append(labelled('Camera profile', sel));
    row.append(labelled('Screen width (px)', numInput(scrW ?? t?.pixels.width, (v) => { scrW = v; recompute(); render(true); }, { min: 100, max: 20000, width: 80 })));
    row.append(labelled('height', numInput(scrH ?? t?.pixels.height, (v) => { scrH = v; recompute(); render(true); }, { min: 100, max: 20000, width: 80 })));
    root.append(row);
    root.append(h('p', 'muted small', `Show the "Measure (corner markers)" view of the FOV (camera) test on ${t ? `${t.label}` : 'the glasses'}, hold the camera lens where your eye goes, and take one photo. The screen should fill at least 60% of the photo width.`));
    root.append(dropZone((f) => { void loadMeasure(f); }, 'Drop the marker photo here, or'));
    msgEl = h('div', mResult ? 'ok small' : 'warn small', mMsg);
    root.append(msgEl);
    if (mResult) {
      root.append(showResult(mResult, mSaved));
      root.append(btn('Save to scorecard', () => {
        if (!mResult) return;
        const data = { ...mResult } as unknown as Record<string, unknown>;
        void api.scorecardAddEntry(d.selectedDisplay(), { id: newEntryId(), at: new Date().toISOString(), kind: 'fov', testId: 'fov-camera', data }).then(() => { mSaved = 'Saved to the scorecard'; d.onSaved(); render(true); });
      }, 'primary'));
    }
    if (mCanvas && mLoaded) {
      const bar = h('div', 'row');
      bar.append(btn('Place corners by hand', () => { if (!mCanvas) return; mCanvas.corners = {}; mCanvas.placing = 0; mResult = null; mMsg = `Click the ${CORNER_LABEL.tl} corner of the screen.`; mCanvas.draw(); render(true); }),
        btn('Detect again', () => { if (!mLoaded || !mCanvas) return; const det = detectScreen(mLoaded.photo); if (det.ok) { mCanvas.corners = { tl: det.corners.tl, tr: det.corners.tr, bl: det.corners.bl, br: det.corners.br }; mCanvas.centre = det.corners.centre; mCanvas.placing = null; mMsg = 'Corners found'; recompute(); } else mMsg = det.reason; mCanvas.draw(); render(true); }));
      root.append(bar);
      root.append(mCanvas.el);
      if (mLoaded.scaled) root.append(h('div', 'muted small', `The photo (${mLoaded.origW}×${mLoaded.origH}) was scaled down to ${mLoaded.photo.width}×${mLoaded.photo.height} to save memory`));
    }
  }

  function render(_keep = false): void {
    const root = d.body;
    root.replaceChildren();
    const tabs = h('div', 'fov-tabs');
    for (const [id, label] of [['measure', 'Measure'], ['calibrate', 'Calibrate camera']] as const) {
      tabs.append(btn(label, () => { tab = id; render(); }, 'view-tab' + (tab === id ? ' active' : '')));
    }
    root.append(tabs);
    if (tab === 'measure') renderMeasure(root); else renderCalibrate(root);
  }

  function open(which: 'measure' | 'calibrate' = 'measure'): void {
    tab = which;
    d.modal.hidden = false;
    void api.cameraProfilesLoad().then((l) => { profiles = l; if (profiles.length === 0 && which === 'measure') tab = 'calibrate'; render(); }).catch(() => { profiles = []; tab = 'calibrate'; render(); });
    render();
  }
  async function qaLoad(which: 'measure' | 'calibrate', file: File, form?: { name: string; squareMm: number; distanceMm: number }): Promise<void> {
    open(which);
    await new Promise((r) => setTimeout(r, 200));
    tab = which;
    if (which === 'calibrate') {
      if (form) { calName = form.name; calSquare = form.squareMm; calDist = form.distanceMm; }
      await runCalibrate(file);
    } else {
      if (profiles.length === 0) profiles = await api.cameraProfilesLoad();
      render();
      await loadMeasure(file);
    }
  }
  function close(): void { d.modal.hidden = true; mLoaded?.bitmap.close?.(); calLoaded?.bitmap.close?.(); mLoaded = null; calLoaded = null; mCanvas = null; mResult = null; }
  return { open, close, qaLoad };
}
