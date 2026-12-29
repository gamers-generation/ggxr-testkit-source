# HPDL: Handheld & Portable Display Lab

Called **GGXR Test Kit** up to version 0.2.0. The repository names, the app IDs and the settings folder keep the old name, so existing installs update normally and keep their settings.

A display and XR-glasses test kit for Windows and Android, made by Gamers' Generation for filmed comparisons of monitors, handhelds and XR glasses. The laptop drives exact test patterns on the screen under test and logs what was measured.

It has:

- Static patterns: solid colours, stuck-pixel fixer, uniformity, black and white clipping, gradients, gamma, a native-resolution clarity chart, edge-to-edge sharpness, chromatic aberration, 3D side-by-side.
- Motion and timing: pursuit and ghosting, refresh-rate meter, frame-skip grid, 24p cadence, VRR sweep, latency flash, a pursuit-camera sync slate.
- HDR test videos, audio test signals, a colour patch sequencer for a meter, an FOV estimate from a photo, a scorecard and a quick-check report.
- LAN sync between two PCs and a phone remote.
- Estimated power (off by default): device power on battery, NVIDIA GPU power on Windows, and a guided estimate of what plugging in glasses adds. These are sensor estimates, kept apart from readings you type in from a USB-C meter.
- Controller support (Xbox, Switch Pro, DualSense and Android handhelds' built-in controls) with a remap screen.
- Swap displays: one press trades the control panel and the test window (Ctrl+Shift+S, the View / - / Create button on a controller, or the phone remote). On Android it moves the test between the phone and the external display. The running test keeps going; on Android it starts again with the same view, settings and media position.
- An Android app (`mobile/`): the same tests on the phone or on glasses plugged into it, display modes, HDR and EDID info, colour calibration, and an optional helper for system display settings over Wireless debugging.

The source code is at [gamers-generation/ggxr-testkit-source](https://github.com/gamers-generation/ggxr-testkit-source). Ready-to-run builds for Windows, and the Android APK, are on the [releases page of gamers-generation/ggxr-testkit](https://github.com/gamers-generation/ggxr-testkit/releases). The media packs (test videos and audio) are released at [gamers-generation/ggxr-media](https://github.com/gamers-generation/ggxr-media). The app downloads them only when you turn downloads on.

Some tests flash. Anything that flashes faster than 3 times a second sits behind a photosensitivity warning.

## View: Simple or Advanced

The switch is at the top of **Menu** (Windows) and at the top of the **More** tab (Android). It applies at once and is saved on each device. A new install starts in Simple; one that already has favourites, saved playlists or saved scorecards starts in Advanced.

Simple hides favourites, the filming tools (colour patches, latency flash, sync slate), "More options" under a test's settings, Shootout and LAN sync, and on Android also Measure and Connect to PC. It only hides: nothing is deleted or reset. A changed option stays on its page, Shootout and LAN sync stay while they are in use, search still finds the filming tools, and links, playlists and the phone remote work the same in both.

## Controller

A does, Y goes back, everywhere. A controller can never accept the photosensitivity warning: A does nothing there, B and Y cancel. The first time a controller is seen the app asks you to press the button marked A, which picks the Xbox or Nintendo layout (you can skip it).

**Players** (Movie player, Music player, HDR patterns)

| Input | Action |
|---|---|
| A | Play / pause |
| B / X | Next / previous item |
| Y | Back |
| Either stick left / right | Seek 1 s; hold to repeat, speeding up |
| Either stick up / down | Seek +10 s / -10 s; hold to repeat |
| D-pad left / right | Seek 1 s |
| D-pad up / down | Volume |
| LB / RB | Previous / next view in Audio, previous / next playlist in the Movie player |
| View / Select / - / Create | Swap displays |
| RT / R2 / ZR | Playback info |
| Menu / Start | Test list |
| Select + Start | Close |

Synced playback (LAN sync, playlists) cannot be sought on one device.

**Everywhere else**

| Where | A | B | X | Y | LB / RB | LT | RT | View / Select |
|---|---|---|---|---|---|---|---|---|
| Test running | Tap / start | Next pattern | Previous pattern | Back | View, else test | Alternate view | Info (HUD) | Swap displays |
| Panel and launcher | Select | Back | Favourite (panel, Advanced view) | Back | View tabs (panel), tabs (launcher) | | Info (panel), More tab (launcher) | Swap displays |
| Dialogs, menus | Select | Back | | Back | | | | |
| Quick check question | Yes / pick | No | Skip | Back one question | | | | |

In the panel and the launcher the D-pad and left stick move the focus. A engages a slider or list, left and right change it, A or Y leaves. The right stick changes the focused value.

## My media

Your own videos and music play in the Movie player and the Music player under the "My media" playlist.

**Where the files are**

| Build | Folder |
|---|---|
| Windows zip and Lite | `data\my-media` next to the exe |
| Windows installer | `%APPDATA%\GGXR Test Kit\my-media` |
| Android | the app's private storage (`my-media/video` and `my-media/music`). Other apps and file managers can't open it, and uninstalling the app deletes it |

On Windows the folder has `video`, `music` and a `README.txt`. Drop files in and press **Rescan**, or press **Add files** to copy them in. **Open folder** shows it. On Android, **Add files** opens the system file picker and copies what you choose; the app asks for no storage permission. **Remove** deletes the file after you confirm. These buttons are under Media > My media on Windows and on the Media tab on Android.

**Formats:** mp4, mkv, webm, mov, m4a, mp3, wav, flac, opus. The codec inside decides whether a device plays a file. The app reads codec, size, frame rate, length and HDR from the file and says when the device can't play it. It never converts anything, and shows "unknown" for what the file does not say.

**Limits for copied files**

| | Per file | In total |
|---|---|---|
| Windows | 500 MB | 4 GB |
| Android | 200 MB | 1 GB |

Files you drop into the Windows folder yourself have no limit. Neither does **Add a media folder** (Windows), which reads a folder where it is and copies nothing.

**HDR:** use 10-bit HEVC or AV1 with the PQ transfer. SDR H.264 plays everywhere.

**Privacy:** these files are never uploaded, served over the network or put into packs. In a LAN sync run only their titles are sent: every device needs its own copy (in the app, not the browser page), and one without it shows which title is missing.

Only add files you have the right to use.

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

To also make the Lite downloads (no media inside: `HPDL-Lite-<version>.zip` and the single-file `HPDL-Lite-<version>.exe`, which offer the pack download on first run):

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

The GPL doesn't cover the HPDL and GGXR names, the GG logo or the crown: a fork must use its own name and remove them (see `TRADEMARKS.md`). Media in the packs keeps its own licences, listed per file in each pack's `LICENSES.json`. Contributions are covered in `CONTRIBUTING.md`.
