# GGXR Test Kit

A display and XR-glasses test kit for Windows and Android, made by Gamers' Generation for filmed comparisons of monitors, handhelds and XR glasses. The laptop drives exact test patterns on the screen under test and logs what was measured.

It has:

- Static patterns: solid colours, stuck-pixel fixer, uniformity, black and white clipping, gradients, gamma, a native-resolution clarity chart, edge-to-edge sharpness, chromatic aberration, 3D side-by-side.
- Motion and timing: pursuit and ghosting, refresh-rate meter, frame-skip grid, 24p cadence, VRR sweep, latency flash, a pursuit-camera sync slate.
- HDR test videos, audio test signals, a colour patch sequencer for a meter, an FOV estimate from a photo, a scorecard and a quick-check report.
- LAN sync between two PCs and a phone remote.
- Estimated power (off by default): device power on battery, NVIDIA GPU power on Windows, and a guided estimate of what plugging in glasses adds. These are sensor estimates, kept apart from readings you type in from a USB-C meter.
- Controller support (Xbox, Switch Pro, DualSense and Android handhelds' built-in controls) with a remap screen.
- An Android app (`mobile/`): the same tests on the phone or on glasses plugged into it, display modes, HDR and EDID info, colour calibration, and an optional helper for system display settings over Wireless debugging.

The source code is at [gamers-generation/ggxr-testkit-source](https://github.com/gamers-generation/ggxr-testkit-source). Ready-to-run builds for Windows, and the Android APK, are on the [releases page of gamers-generation/ggxr-testkit](https://github.com/gamers-generation/ggxr-testkit/releases). The media packs (test videos and audio) are released at [gamers-generation/ggxr-media](https://github.com/gamers-generation/ggxr-media). The app downloads them only when you turn downloads on.

Some tests flash. Anything that flashes faster than 3 times a second sits behind a photosensitivity warning.

## Build from source

You need Node.js (tested with Node 24) and Windows 10 or 11. Linux targets (AppImage, deb) are configured but untested.

```powershell
npm ci
npm test
npm run build:public
npm start
```

To package a portable zip and an installer into `release/public`:

```powershell
npm run dist:zip:public
```

To also make the Lite downloads (no media inside: `GGXR-Test-Kit-Lite-<version>.zip` and the single-file `GGXR-Test-Kit-Lite-<version>.exe`, which offer the pack download on first run):

```powershell
npm run dist:lite
```

This copy builds the public flavour only. Asking for `--flavor local` (the local-media build; `private` is still accepted as an alias) fails, because the local-media build's settings are not part of this repository.

`npm run dist:zip:public` copies `media/packs/public` next to the build when that folder exists. To build the public pack yourself, see `media/README.md`: the tools download the open films from their original hosts, check each SHA-256, and generate the patterns and signals.

## Layout

- `app/` Electron main process: windows, display picker, media packs and downloads, LAN sync.
- `core/` the renderer: test runner, tests (`core/tests/**`), the control panel.
- `media/` media pipeline: source lists, licence ledger, build and audit tools.
- `web/` the browser client and phone remote.
- `mobile/` the Android app (Capacitor): web launcher in `mobile/src`, native code in `mobile/android`. Build steps: `npm run android:setup`, then `npm run android:build`.
- `scripts/` build, packaging, QA and the public-tree scan.

## Checks

`npm test` runs the unit tests, including `scripts/public-tree.test.ts`, which scans every file in the tree for local paths, keys and tokens, and for names that must stay out of this repository. `node scripts/public-tree.mjs scan` runs the same scan from the command line.

## Licence

The code is licensed under the GNU General Public License v3.0 only (`GPL-3.0-only`, full text in `LICENSE`). Copyright 2026 Gamers' Generation.

The GPL doesn't cover the GGXR name, the GG logo or the crown: a fork must use its own name and remove them (see `TRADEMARKS.md`). Media in the packs keeps its own licences, listed per file in each pack's `LICENSES.json`. Contributions are covered in `CONTRIBUTING.md`.
