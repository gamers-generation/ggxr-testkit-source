// SPDX-License-Identifier: GPL-3.0-only
// Shared types of the camera FOV library (pure, no DOM).

/** Point in continuous image coordinates: pixel (i, j) covers [i, i+1) x [j, j+1), its centre is (i+.5, j+.5). x right, y down. */
export interface Pt { x: number; y: number }

/** Input photo. `data` is RGBA (length w*h*4) or grayscale (length w*h). */
export interface PhotoImage { width: number; height: number; data: Uint8ClampedArray | Uint8Array }

/** Corner points of the screen as seen in the photo (image px, continuous coordinates). */
export interface ScreenCorners { tl: Pt; tr: Pt; bl: Pt; br: Pt; centre?: Pt }

/** Camera profile: pinhole + one radial term, k1 applied to normalised coordinates:
 *  x_d = x_u * (1 + k1 * |x_u|^2) with x = (px - cx) / focalPx. */
export interface CameraProfile {
  name?: string;
  imageW: number; imageH: number;
  cx: number; cy: number;
  focalPx: number;
  k1: number;
  /** RMS reprojection error of the calibration in image px. */
  residualPx: number;
}
