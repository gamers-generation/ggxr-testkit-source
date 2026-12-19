# scripts

## `npm run dist:zip` / `npm run dist:zip:public` (one zip per build)

These run the normal dist, then `scripts/zip.mjs`. The output is `release/<flavor>/<productName> <version>.zip`.
- Inside the zip are the `win-unpacked` contents with the exe at the root, so it runs directly with no portable self-extract, plus `media\` next to the exe. The app finds `media\packs\<flavor>` from the exe's own folder.
- The zip also has `portable.flag` at its root (added to the zip only, never to `win-unpacked`). With it, the app keeps settings, devices, window state, playlists, scorecards and the browser cache in `data\` next to the exe, and Quick check reports in `data\reports`. If that folder can't be written (for example under Program Files), it falls back to `%APPDATA%` and `Documents\GGXR Reports` and logs why. The Setup install has no flag and uses the usual locations. See `app/portable.ts`.
- App files use fast deflate and the media is stored, because it's already compressed.
- The zip step needs 7-Zip: `C:\Program Files\7-Zip\7z.exe`, or set `SEVENZIP` to its path.
- `npm run zip` / `npm run zip:public` re-zip an existing dist without rebuilding.
- The public zip refuses to build if any of these checks fail: the licence audit on the copied pack, an entry under `packs/local` or `packs/private`, or an entry name containing a marker (`PRIVATE_MARKERS` in `media/tools/license-audit.mjs`).

## `npm run timing` (QA: measure a test on a real display)

Run `npm run build` first (the harness launches the built app).

```
npm run timing -- --test <id> --display <index|id|auto> --seconds N [--params '{...}'] [--accept-flash] --out qa-shots/timing/<name>.json
```

- It opens one real, visible, borderless fullscreen test window on the chosen display (no control panel), so it takes over that display for N seconds. Do not touch the keyboard or mouse during the run (Esc aborts and the run fails).
- `--display`: `auto` uses the app's default pick (known XR glasses, else first non-primary); a small integer is the index in Electron's `screen.getAllDisplays()` order, and a larger one is a display id. The chosen display is printed and written to the JSON.
- `--accept-flash` pre-accepts the photosensitivity gate for `needs: ["flash"]` tests; without it such a test fails fast (exit 3). Use it only when you are ready for flashing on that display.
- Exit 0 on success; non-zero with a message on stderr otherwise (2 usage/timeout/unknown test or display, 3 flash gate refused, 4 mount error, 5 window closed early).
- JSON: `display` (id, label, size, scaleFactor, displayFrequency, identity), `window` (actual bounds / fullscreen / focused), `test`, `params`, `seconds`, `events` (every `ctx.log`: name, data, `tMs` since test start, `iso`), and `summary` `{ hz, periodMs, jitterMs, missed, samples, ... }`.
- `summary` comes from the harness's own rAF clock in the test window (`frameclock.ts`, first 30 frames discarded), independent of the test. Compare `summary.hz` with `display.displayFrequency` (active OS mode) rather than the EDID native mode, which can differ (the S90D's EDID preferred mode is 4K60 but it runs 4K120).
- `summary.pacingMismatch` is `{ measuredHz, displayHz }` when the measured rAF rate differs from the display's OS refresh by more than 2%, else `null`. The run also prints a warning.

### Known issue: frame pacing follows another display (Windows, multi-monitor)
On the S90D (120 Hz, primary) + Owl3D Shift (60 Hz, secondary) setup, a window fullscreen on the Owl3D still gets rAF at about 120 Hz (119.99 Hz measured), so motion tests there are wrong. The app detects this (measured vs OS `displayFrequency`, more than 2% after about 2 s) and shows a warning in the panel, a one-off HUD message in the test window (only for tests that declare `needs: ["motion"]`, never in shots), and `pacingMismatch` in the timing JSON.

Tried on `--display 1`, 5 s each, all still 119.99 to 120.00 Hz (none helped, none kept): `--disable-gpu-vsync`, `--use-angle=d3d11`, `--disable-features=CalculateNativeWinOcclusion`, `--disable-gpu-compositing`.

Workaround: make the display under test the main display in Windows Settings > Display, or set both displays to the same refresh rate, then re-run `npm run timing` and check that `pacingMismatch` is null. Not verified here, because the Windows settings were not changed.

## `npm run shot` (headless QA captures)

Offscreen PNG capture, no window on screen. Run `npm run build` first. Common flags: `--size WxH` (default 1920x1080), `--out file.png`, `--dpr N`, `--timeout ms`.

| What | Command |
|---|---|
| A test | `npm run shot -- --test solid-color --params '{"color":"#ff0000"}' --out qa-shots/x.png` (also `--view <id>` for a suite, `--accept-flash` for flashing tests) |
| The control panel | `npm run shot -- --panel [--select <testId>] [--popover or --media-popover]` |
| Shootout screen | `npm run shot -- --screen shootout [--pl-user [--pl-edit]]`: fixture data; `--pl-user` selects the fixture "Glasses A vs B" playlist and `--pl-edit` opens its editor |
| Scorecard screen | `npm run shot -- --screen scorecard`: two fixture devices with every kind of entry |
| LAN popover | `npm run shot -- --screen lan`: LAN on, PIN, QR and three fixture peers |
| Quick check summary | `npm run shot -- --screen quick --quick-fixture scripts/fixtures/quick-1080p60.json`: renders the summary modal from a fixture. The file is `{ "input": QuickInput, "saved": { dir, htmlPath, jsonPath } or null }` (see `core/ui/quickcheck.ts`) |
| Quick check running screen | `npm run shot -- --screen quick --quick-step 3`: the panel at that step (0 = measuring; there is no test window) |
| Quick check prompt | `npm run shot -- --test text-clarity --prompt '{"id":"t","step":"Question 5 of 7","question":"Rate text clarity, 1 to 5.","kind":"rating","options":[{"key":"1","label":"1"}],"canBack":true}'`: the question strip at the bottom of the test window |
| FOV photo dialog | `npm run shot -- --screen fov --fov-tab measure (or calibrate) --fov-photo <png> [--fov-dist <mm>]`: opens the dialog and loads the photo as if it was dropped (calibrate uses a 33 mm square and `--fov-dist`) |
| Playlist overlay | `npm run shot -- --test pursuit --overlay '{"text":"VITURE Beast · Pursuit","corner":"tl","showClock":true}'`: the burned-in label (corner: tl, tr, bl or br); the clock counts from the test start, the capture is 1.5 s after it |
| Slate at a time | `npm run shot -- --test solid-color --slate '{"countdownSec":3,"flash":true,"beep":false,"label":"A"}' --slate-at 2.5`: capture 2.5 s after the slate starts (countdown 3 s, flash at 3.0 s, then the frame counter). Without `--slate-at` it waits for the slate to finish and captures the test 1.5 s after it; the run logs `slate-trace` with `whiteFrames` (must be 2) |

`--overlay` and `--slate` can be combined; they use a timed start (the cover comes off 1.5 s after launch), like a playlist step.

Synthetic FOV method B photos for the dialog: `node scripts/make-fov-photo.mjs [--out dir] [--focal 1300] [--k1 -0.1]` writes `board.png`, `measure.png` and `truth.json` (square size, distance, true H/V FOV) to `qa-shots/p4/fov`.

### Full runs through the real app (offscreen)

```
npm run shot -- --qa-playlist --out qa-shots/playlist/run.json [--step-sec 2] [--countdown 1]
npm run shot -- --qa-quick --out qa-shots/quick/run.json
```

- `--qa-playlist` runs the "Shootout standard" preset with the real panel, runner, main process and test host, with no peers and offscreen windows (1280x720 unless `--size`), using its own user-data folder (`...\GGXR Test Kit\qa-run`). Every step is started with `lanSyncRun`. The JSON has `steps` (index, test, scheduled start, reveal time, error ms, spread) and `slateTraces` (`whiteFrames` is the number of slate frames painted white: it must be 2 for every step), plus every event.
- `--qa-quick` runs the guided Quick check with scripted answers (n, y, 4, y, 5, n, n), saves the report under `qa-run\reports` and adds the scorecard entry. The JSON has `quick` (headline, summary, answers, measured, saved paths).

## `npm run lan-sim` (LAN sync simulator)

Fake peers (random 0..20 ms one-way latency, clock skew up to 1 h) use the real server, coordinator and client modules over real WebSockets on localhost. It writes `qa-shots/sync/lan-sim.json`: clock-offset error and the true scheduled-reveal error (real reveal time minus scheduled start, host time). Options: `--peers 3 --runs 8 --jitter 20 --seed 1`.

## `npm run sync-check` (two real windows on this PC)

Run `npm run build` first. It launches the built app twice (`--instance=sync-host` and `--instance=sync-client`, headless via `--ggxr-lan-auto`), each with a borderless fullscreen test window on its own display, and runs N synced starts. Do not touch the keyboard or mouse.

```
npm run sync-check -- [--test solid-color] [--runs 10] [--displays 0,1] [--name x] [--client app|browser] [--params '{}']
```

- `--displays host,client`: index / display id / `auto`, as in `npm run timing`.
- `--client browser`: the second device is a plain Chromium window on `/client` instead of a second app.
- Output `qa-shots/sync/<name>.json`: per-run reveal times of both windows in host wall ms, their difference, and `withinOneFrame` against the host display's refresh rate. Exit 1 when a run differs by more than one frame.
- If the OS runs the displays at a low rate (or the known pacing-follows-primary issue applies) the frame period is large and the reveal times are only as close as that frame period.
