// SPDX-License-Identifier: GPL-3.0-only
// FOV method B with the phone as the camera. The desktop dialog (core/ui/fovdialog.ts) and its maths (core/ui/fovphoto.ts,
// core/fov) are used as they are; this file gives it an on-device API (camera profiles in localStorage, results into the
// on-device scorecard) and adds a "Take a photo" button next to each "Choose a photo" that opens the camera directly
// (capture=environment). Android asks for the camera permission the first time that button is used, not before.
import type { DisplayDescriptor, GgxrApi } from '../../app/shared';
import type { CameraProfile } from '../../core/fov';
import type { ScoreEntry } from '../../core/types';
import { initFovDialog, type FovDialog } from '../../core/ui/fovdialog';
import { parseProfiles } from '../../core/ui/fovphoto';
import type { KV } from './scores';

export const PROFILES_KEY = 'ggxr.android.camera-profiles.v1';

/** Camera profiles on the device (same shape and checks as the desktop's camera-profiles.json). */
export class ProfileStore {
  constructor(private readonly kv: KV) {}
  load(): CameraProfile[] {
    try { return parseProfiles(this.kv.getItem(PROFILES_KEY) ?? '[]'); } catch { return []; }
  }
  save(list: readonly CameraProfile[]): CameraProfile[] {
    const clean = parseProfiles([...list]);
    try { this.kv.setItem(PROFILES_KEY, JSON.stringify(clean)); } catch { /* storage full: keep in memory for this session */ }
    return clean;
  }
}

export interface FovPhoneDeps {
  modal: HTMLElement;
  body: HTMLElement;
  /** The screen being measured (its pixel size is the default for the dialog's width and height fields). */
  target(): DisplayDescriptor;
  /** File a finished 'fov' entry (method 'B') into the scorecard. */
  file(entry: ScoreEntry): void;
  onSaved(): void;
}

export function initFovPhone(d: FovPhoneDeps): FovDialog {
  const store = new ProfileStore(localStorage);
  const api: Partial<GgxrApi> = {
    cameraProfilesLoad: async () => store.load(),
    cameraProfilesSave: async (list) => store.save(list),
    scorecardAddEntry: async (_displayId, entry) => { d.file(entry); return []; },
  };
  const dlg = initFovDialog({
    api: api as GgxrApi, modal: d.modal, body: d.body,
    displays: () => [d.target()], selectedDisplay: () => d.target().id, onSaved: d.onSaved,
  });
  addCameraButtons(d.body);
  return dlg;
}

/** After every render of the dialog: a camera button in each photo drop zone. The photo is handed to the dialog's own file
 *  input (DataTransfer), so it goes through exactly the same decode and detection path as a picked file. */
function addCameraButtons(body: HTMLElement): void {
  const cam = document.createElement('input');
  cam.type = 'file';
  cam.accept = 'image/*';
  cam.setAttribute('capture', 'environment');
  cam.hidden = true;
  let into: HTMLInputElement | null = null;
  cam.addEventListener('change', () => {
    const f = cam.files?.[0];
    cam.value = '';
    if (!f || !into) return;
    const dt = new DataTransfer();
    dt.items.add(f);
    into.files = dt.files;
    into.dispatchEvent(new Event('change'));
  });
  body.after(cam);
  const patch = (): void => {
    for (const zone of Array.from(body.querySelectorAll<HTMLElement>('.drop'))) {
      if (zone.dataset.cam) continue;
      const input = zone.querySelector<HTMLInputElement>('input[type=file]');
      if (!input) continue;
      zone.dataset.cam = '1';
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'primary';
      b.textContent = 'Take a photo';
      b.addEventListener('click', () => { into = input; cam.click(); });
      zone.prepend(b);
      // "Drop the photo here, or" reads oddly on a phone: there is nothing to drop onto.
      const label = zone.querySelector('span');
      if (label) label.textContent = 'or';
    }
  };
  new MutationObserver(patch).observe(body, { childList: true, subtree: true });
  patch();
}
