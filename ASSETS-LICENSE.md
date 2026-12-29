# Asset licences

The GPL-3.0-only (`LICENSE`) covers the **code** in this repository. The media files that the Android app bundles live in `media/apk/` and are **not** GPL. Each has its own licence, listed below and in `REUSE.toml` (REUSE 3.x annotations), with the licence texts in `LICENSES/`. The same data, with sha256 hashes, is in `media/apk/LICENSES.json` (machine-readable ledger, checked by `node media/tools/license-audit.mjs --flavor public --public-dir media/apk --ledger media/apk/LICENSES.json`).

| Group | Files | Licence |
|---|---|---|
| Generated test signals (HDR patterns, cadence clips, audio signals) | 22 | CC0-1.0 |
| Cosmos Laundromat clips | 2 | CC-BY-4.0 (attribution below) |
| Sound recordings | 2 | CC0-1.0 |
| Gamers' Generation music | 6 | All rights reserved (`LicenseRef-GGXR-Music`) |

## 1. Music: all rights reserved

Six tracks made for Gamers' Generation on a paid Suno plan are copyright 2026 Gamers' Generation, **all rights reserved**. They may be redistributed **only as part of unmodified HPDL (formerly GGXR Test Kit) builds** (or a byte-identical rebuild from this source). Full terms: `LICENSES/LicenseRef-GGXR-Music.txt`. A fork or modified build must remove these files.

| File | Title | Size | SPDX |
|---|---|---|---|
| `media/apk/music/music-checkpoint-rain.opus` | Checkpoint Rain | 2.86 MB | LicenseRef-GGXR-Music |
| `media/apk/music/music-mossy-save-point.opus` | Mossy Save Point | 3.11 MB | LicenseRef-GGXR-Music |
| `media/apk/music/music-rain-over-mars.opus` | Rain Over Mars | 3.48 MB | LicenseRef-GGXR-Music |
| `media/apk/music/music-ayo-gg.opus` | AYO GG | 0.07 MB | LicenseRef-GGXR-Music |
| `media/apk/music/music-ayo-gg-restyle-inst.opus` | AYO GG! The ReStyle (Instrumental) | 5.09 MB | LicenseRef-GGXR-Music |
| `media/apk/music/music-gg-rangers-theme-inst.opus` | GG Rangers' Theme (Instrumental) | 3.73 MB | LicenseRef-GGXR-Music |

## 2. Cosmos Laundromat: CC-BY-4.0

- `media/apk/video/public/cosmos-laundromat-hdr-02.av1.mp4` (Cosmos Laundromat HDR - loop 2 (dark-scene; 8-bit source, may band), 8.37 MB)
- `media/apk/video/public/cosmos-laundromat-hdr-03.av1.mp4` (Cosmos Laundromat HDR - loop 3 (hdr-highlights; 8-bit source, may band), 4.63 MB)

Attribution: "Cosmos Laundromat" (c) Blender Foundation | gooseberry.blender.org (CC BY). HDR grade by Netflix / Fotokem Keep Me Posted, CC BY 4.0, opencontent.netflix.com.

- Creator: Blender Foundation (Blender Studio, an Open Movie project directed by Mathieu Auvray), https://gooseberry.blender.org/
- Source file: https://download.opencontent.netflix.com/CosmosLaundromat/CosmosLaundromat_2k24p_HDR_P3PQ.mp4 (Netflix Open Content, https://opencontent.netflix.com/)
- Licence: Creative Commons Attribution 4.0 International, https://creativecommons.org/licenses/by/4.0/ (text in `LICENSES/CC-BY-4.0.txt`)
- Changes made: the film was cut into short loops and re-encoded to AV1 (10-bit, HDR10 tags added) by the GGXR media pipeline. The source is an 8-bit file, so the clips can show banding. No endorsement by the Blender Foundation, Netflix or Fotokem is implied.

## 3. Generated test signals: CC0-1.0

Made by the GGXR media pipeline (`media/tools/build-packs.py`), original work with no third-party content, dedicated to the public domain under CC0 1.0 (`LICENSES/CC0-1.0.txt`).

| File | Title | Size | SPDX |
|---|---|---|---|
| `media/apk/video/hdr-patterns/pat-hdr-pq-ramp.hevc.mp4` | PQ ramp 0–10000 nits | 0.12 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-pq-ramp.av1.mp4` | PQ ramp 0–10000 nits | 0.02 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-clip-steps.hevc.mp4` | Clipping steps 100–10000 nits | 0.10 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-clip-steps.av1.mp4` | Clipping steps 100–10000 nits | 0.01 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-window-001.hevc.mp4` | Peak window 1% @ 1000 nits | 0.09 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-window-001.av1.mp4` | Peak window 1% @ 1000 nits | 0.01 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-window-010.hevc.mp4` | Peak window 10% @ 1000 nits | 0.09 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-window-010.av1.mp4` | Peak window 10% @ 1000 nits | 0.01 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-window-025.hevc.mp4` | Peak window 25% @ 1000 nits | 0.10 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-window-025.av1.mp4` | Peak window 25% @ 1000 nits | 0.01 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-window-050.hevc.mp4` | Peak window 50% @ 1000 nits | 0.09 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-window-050.av1.mp4` | Peak window 50% @ 1000 nits | 0.01 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-window-100.hevc.mp4` | Peak window 100% @ 1000 nits | 0.08 MB | CC0-1.0 |
| `media/apk/video/hdr-patterns/pat-hdr-window-100.av1.mp4` | Peak window 100% @ 1000 nits | 0.01 MB | CC0-1.0 |
| `media/apk/video/cadence/pat-cadence-24p.h264.mp4` | Pan cadence 24p (1080p, 600 px/s) | 4.89 MB | CC0-1.0 |
| `media/apk/video/cadence/pat-cadence-25p.h264.mp4` | Pan cadence 25p (1080p, 600 px/s) | 4.70 MB | CC0-1.0 |
| `media/apk/video/cadence/pat-cadence-30p.h264.mp4` | Pan cadence 30p (1080p, 600 px/s) | 4.28 MB | CC0-1.0 |
| `media/apk/audio/signals/sig-lr-center-id.opus` | L / R / C channel ID (clicks + tones) | 0.50 MB | CC0-1.0 |
| `media/apk/audio/signals/sig-sweep-20-20k.opus` | Log sweep 20 Hz - 20 kHz (20 s) | 0.59 MB | CC0-1.0 |
| `media/apk/audio/signals/sig-pink-noise.opus` | Pink noise -20 dBFS RMS (30 s, loops) | 0.66 MB | CC0-1.0 |
| `media/apk/audio/signals/sig-phase-polarity.opus` | Polarity / phase: in-phase vs inverted pink | 0.40 MB | CC0-1.0 |
| `media/apk/audio/signals/sig-rattle-sweep-20-200.opus` | Rattle sweep 20 - 200 Hz (30 s) | 1.22 MB | CC0-1.0 |

### Sound recordings: CC0-1.0

Not made by Gamers' Generation. Both authors dedicated their recordings to the public domain under CC0 1.0. They were shortened, their level was adjusted, and they were converted to Opus.

| File | Title | Size | Original |
|---|---|---|---|
| `media/apk/audio/sounds/snd-church-bells.opus` | Sound: church bells (Notre-Dame) | 0.36 MB | "2011 Christmas bells at Notre-Dame de Paris (excerpt)" by Mxsmanic, https://commons.wikimedia.org/wiki/File:2011_Christmas_bells_at_Notre-Dame_de_Paris_(excerpt).wav |
| `media/apk/audio/sounds/snd-birdsong.opus` | Sound: birdsong | 0.29 MB | "Birds on Vieux Limoilou, Québec ville" by Wilfredo Rodríguez (Wilfredor), https://commons.wikimedia.org/wiki/File:Birds_on_Vieux_Limoilou,_Qu%C3%A9bec_ville.wav |

## 4. Logo and brand: reserved

The GG logo, badge and crown (`core/assets/gg_badge.png`, `core/assets/brand/`, `build/splash.bmp`, the Android icon and splash made from them, and the crown and ship drawings in the motion tests) are not covered by the GPL or by any licence above. They are reserved under `TRADEMARKS.md`. Unmodified official builds may be shared as they are; a fork must remove them.

## 5. Other media

The full desktop media pack is not in this repository; its files keep the licences in `media/LICENSES.json`.
