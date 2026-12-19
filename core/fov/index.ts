// SPDX-License-Identifier: GPL-3.0-only
// core/fov: camera-based FOV measurement (PLAN 4.9 method B). Pure TypeScript, no DOM, no OpenCV.
//
// PUBLIC API (units: image coordinates are continuous px with x right / y down, pixel (i, j) covers [i, i+1) x [j, j+1);
// angles are degrees; distances are millimetres unless the name says otherwise)
//
//   Photos            PhotoImage { width, height, data }   data = RGBA (w*h*4) or gray (w*h), Uint8(Clamped)Array
//
//   Markers           detectMarkers(img): DetectResult
//                       -> { ok: true, corners: ScreenCorners {tl,tr,bl,br,centre?}, markers } (sub-pixel, outer marker
//                          corner = screen corner) or { ok: false, reason, markers } with a plain-words reason.
//                     refineCorner(img, approxPt, { expect?: 'tl'|'tr'|'bl'|'br', radiusPx?, maxSnapPx? }): RefineResult
//                       -> snaps a clicked point to the marker corner ({x, y, snapped, movedPx}); unchanged when nothing is near.
//   Checkerboard      detectCheckerboard(img, cols, rows): { ok: true, corners: Pt[] (row-major cols x rows inner corners,
//                       sub-pixel), spacingPx } | { ok: false, reason }
//   Camera            calibrateCamera(corners, { cols, rows, squareMm, distanceMm }, { w, h }, name?): CameraProfile
//                       CameraProfile { name?, imageW, imageH, cx, cy, focalPx, k1, residualPx }  (pinhole + one radial term k1)
//                     pixelToAngle(profile, x, y): { azimuthDeg (right +), elevationDeg (up +) } from the camera axis
//                     degPerPixel(profile), cameraHFovDeg(profile), undistortNormalized(profile, x, y), pixelToRay(profile, x, y)
//   Result            measureFov(profile, corners, { w, h } screen px, { viewDistM = 4, centrePx? }): FovResult (core/types.ts, method 'B')
//                       hDeg/vDeg/dDeg, ppd = w / hDeg, perEdgeDeg {left,right,top,bottom} (half angles from the camera axis,
//                       left + right = hDeg), equivalentScreen {diagIn, atM}, residualDeg (centre check, when a centre point is given)
//   Pattern layout    layoutMeasure(w, h, markerPct), layoutBoard(w, h, cols, rows), paintMeasure/paintBoard (used by the
//                     fov-camera test; same rectangles the synthetic photos use)
//   Test renderer     renderMarkerPhoto(spec), renderBoardPhoto(spec) in ./synth (synthetic photos for unit tests)
//
// Typical flow: calibrate once per camera (board photo -> detectCheckerboard -> calibrateCamera -> save the profile),
// then per measurement (marker photo -> detectMarkers or 4 clicks + refineCorner -> measureFov).
// Photo advice: the screen should fill at least about 60 % of the photo width (each marker >= 25 px), camera lens where
// the eye goes, photo in focus, exposure set so the white markers are not clipped hard.
export type { Pt, PhotoImage, ScreenCorners, CameraProfile } from './types';
export { detectMarkers, refineCorner, type DetectResult, type DetectedMarker, type RefineResult } from './detect';
export { detectCheckerboard, type CheckerResult } from './checker';
export { calibrateCamera, pixelToAngle, pixelToRay, degPerPixel, cameraHFovDeg, undistortNormalized, distortToPixel, type Board } from './camera';
export { measureFov, type MeasureOpts } from './measure';
export { layoutMeasure, layoutBoard, paintMeasure, paintBoard, rasterMeasure, COLOURS, type MeasureLayout, type BoardLayout, type Rect } from './pattern';
export { MARKER_CODES, MARKER_NAMES, markerCells, type MarkerName } from './markers';
