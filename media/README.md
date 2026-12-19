# GGXR media pipeline

```
media/
  sources.json            source file -> segments (in/out seconds, purpose, tags, title) -> pack (public + both entries only)
  public-sources.json     (written by the sourcing agent) verified-CC downloads in media/downloads/
  LICENSES.json           ledger: every file in packs/public (source, licence, attribution, sha256)
  tools/
    build-packs.py        sources.json (+ public-sources.json) -> packs/<flavor>/ + manifest.json
    analyze-sources.py    ffmpeg analysis (luma/saturation/detail/motion/cuts) -> analysis/*.json, proposes segment times
    overlay.py/.mjs       loads sources.json plus the optional private overlay (see "Private overlay")
    pq.py                 SMPTE ST 2084 helpers (exact 10-bit code values)
    license-audit.mjs     the audit (+ license-audit.test.mjs)
    blocked-media.mjs     hashed list of media that no public output may carry (+ blocked-media.test.mjs)
  reports/                build-public.json: HDR metadata used, sizes, failures
  packs/private|public/   OUTPUT (git-ignored). Each has manifest.json (MediaPackManifest) and LICENSES.json (ledger subset for Credits)
```

Sources are read-only: nothing under the source root is ever moved or modified.

## Private overlay

A public checkout has only the files above. A private build adds an overlay folder, `private/media/` at the repo root, with the same layout: `sources.json` (extra pack=private entries, plus optional `pathOverrides` mapping a public source id to its real relative path), `LICENSES.json` (the private pack's ledger), `analysis/`, the private flavour's build state and report, `source-root.json`, and its own README. Every tool loads `media/sources.json` plus `private/media/sources.json` when it exists; without the overlay they still build the public pack.

Source root (where the source files live), first hit wins: env `GGXR_SOURCE_ROOT`, `private/media/source-root.json` (`{"root": "..."}`), `media/source-root.local.json` (git-ignored, same shape). Source paths in sources.json are relative to it. Public builds that need a source which is not there skip it with a warning.

## Rebuild packs

```
python media/tools/build-packs.py --flavor private     # superset: private-overlay entries + shared items (needs the overlay)
python media/tools/build-packs.py --flavor public      # generated + Kenzo-owned music + verified CC downloads
python media/tools/build-packs.py --flavor both
node   media/tools/license-audit.mjs --flavor public   # must PASS before a public build ships
```

Options: `--jobs N` (parallel encodes, default 2), `--only SUBSTR` (only rebuild items whose id contains it; the manifest is always complete), `--force`, `--dry-run`.

The private pack does not duplicate CC downloads from public-sources.json (the audit only tolerates generated/owned duplicates); the app in a private build should read public items from the public pack or the lead should decide otherwise.

Builds are incremental. Each output has a key = hash of (source path, size, mtime, in/out, encode params, recipe version); state is in `media/.build-state/<flavor>.json` (the private flavour's state lives in the overlay). State files hold only keys, hashes and pack-relative names, never local paths. Unchanged outputs are skipped. Files are written under a hidden temp name and renamed when finished. Shared items (generated, Kenzo's music) are encoded once in the public pack and hard-linked into the private pack. LICENSES.json is merged: entries are updated per file and entries for files no longer in the pack are dropped. The public ledger and the public pack's LICENSES.json/manifest.json never carry `sourcePath` or any local path (the build asserts it); owned media is tied to its sources.json entry by `sourceId`.

## Edit segment times

Open `media/sources.json`. Each loop source has `segments: [{ id, in, out, purpose, tags, title, reason }]` (seconds in the source file). Change `in`/`out` (keep roughly 20-60 s), then rerun `build-packs.py --flavor private`. Only that segment re-encodes. `reason` records why the analysis chose it (mean luma, p99.5 luma, area above ~1000 nit, saturation, detail, motion, cuts); in/out were snapped to hard cuts where the clip has them.

To re-pick automatically: `python media/tools/analyze-sources.py analyse [--id X]` (once, writes analysis/), then `... propose [--id X] [--force]`. `propose` only replaces segments marked `"auto": true` unless `--force`; remove the flag from any you edited by hand. `want` on a source is the list of purposes to pick (`hdr-highlights`, `near-black`, `colour`, `fine-detail`, `dark-scene`, `motion`).

Source modes: `loops` (cut + re-encode), `whole` (remux, no re-encode), `audio-only`, `music` (Opus 160k + the original copied as-is). `pack`: `private` (overlay only), or `both` for Kenzo-owned items (the five Suno tracks). A track whose licence is unknown is `private` and lives in the overlay only; a `music` source with `pack: private` is built into the local pack alone (licence id `unknown`, never linked into the public pack). The overlay may only contain `private` entries; the audit fails otherwise, and fails when a public file comes from a source entry that is not public/both.

## After public downloads land

The sourcing agent writes `media/public-sources.json` and the files in `media/downloads/`. Then:

```
python media/tools/build-packs.py --flavor public
node   media/tools/license-audit.mjs --flavor public
```

Format read by build-packs (`items`, also accepted as `sources`/`files`):

```json
{ "items": [ {
  "id": "bbb-4k", "title": "Big Buck Bunny", "file": "downloads/bbb.mp4",
  "url": "https://download.blender.org/...", "license": "CC-BY-3.0",
  "attribution": "(c) Blender Foundation | peach.blender.org, CC BY 3.0",
  "sha256": "<hash of the downloaded original>",
  "shipUnmodifiedOnly": false, "purpose": "reference", "tags": ["movie"],
  "segments": [ { "in": 60, "out": 90, "title": "...", "purpose": "fine-detail" } ]
} ] }
```

`file` is relative to `media/` (or absolute). `shipUnmodifiedOnly` (NC/ND licences) or no `segments`: the file is copied byte-for-byte to `packs/public/video/public/<id>.<ext>` and the audit checks its sha256 equals `sha256` here. Otherwise each segment is cut like the private loops (HDR sources get HEVC + AV1 + SDR fallback).

## Encoding

- **HDR10 segments** (source `color_transfer=smpte2084`): HEVC Main10 (libx265 medium, CRF 19, `hdr10=1:repeat-headers=1`, bt2020/smpte2084/bt2020nc, mp4 tag `hvc1`), AV1 10-bit (libsvtav1 preset 6, CRF 27, colour OBU + mastering-display + content-light), and an SDR fallback (zscale resize to 1080p, tonemap=hable to BT.709, h264_nvenc CQ 20). Variants are listed best-first: HEVC, AV1, SDR fallback.
- **Mastering display / MaxCLL:** read from the source (`ffprobe -show_frames -read_intervals %+#1`). **None of the private HDR demo clips carry it**, so the defaults are used: P3-D65 primaries, 1000 nit / 0.0001 nit, MaxCLL 1000, MaxFALL 400. The private build report (in the overlay) records `hdrMetadataSource: "default"` per source. Generated patterns carry their exact measured MaxCLL/MaxFALL.
- **SDR loops:** h264_nvenc p7 high, VBR CQ 20 (4K) / 19 (1080p), closed GOP with an IDR at the first frame, AAC 192k with 30 ms audio fades in/out. 4K stays 4K.
- **mime** codec strings are parsed from the hvcC / av1C / avcC box of the produced file (for example `hvc1.2.4.L150.90`, `av01.0.12M.10.0.110.09.16.09.0`). Video codecs only, no audio codec in the string.

## Generated media (licence `generated`, both packs)

PQ code values come from ST 2084, narrow-range 10-bit: `code = round(64 + 876 * E')`, `E' = ((c1 + c2 Y^m1) / (1 + c3 Y^m1))^m2`, `Y = nits / 10000` (see `tools/pq.py`). Chroma is exactly 512 (neutral). Verified by decoding the encoded frames.

| nits | 100 | 200 | 400 | 600 | 800 | 1000 | 1500 | 2000 | 4000 | 10000 |
|---|---|---|---|---|---|---|---|---|---|---|
| code | 509 | 571 | 636 | 674 | 701 | 723 | 761 | 789 | 855 | 940 |

(0 nits = 64. A code decodes to within 0.5 percent of the nominal value, e.g. 723 = 1004 nits.)

- `pat-hdr-pq-ramp`: top 40 percent 0-10,000 nits linear in E'; middle 30 percent 0-1000 nits; bottom 30 percent 33 equal PQ steps.
- `pat-hdr-clip-steps`: ten bars, 100/200/400/600/800/1000/1500/2000/4000/10000 nits, 12 px black gaps.
- `pat-hdr-window-001/010/025/050/100`: centred window of that area (nominal) at code 723 on black, 3840x2160, 24 fps, 10 s, HEVC + AV1.
- `pat-cadence-24p/25p/30p`: 1920x1080 H.264, a procedural high-detail pattern panning at 600 px/s (25/24/20 px per frame), 16 s seamless loop, fixed frame-counter bits and a centre cross.
- Audio, 48 kHz, WAV (24-bit) + Opus 192k: `sig-lr-center-id` (1/2/3 clicks + 500/1000/2000 Hz tone for L/R/C, C = phantom centre), `sig-sweep-20-20k` (log, 20 s, -20 dBFS RMS), `sig-pink-noise` (30 s, uncorrelated L/R, -20 dBFS RMS each, loops seamlessly), `sig-phase-polarity` (10 s in-phase pink, then 10 s with R inverted), `sig-rattle-sweep-20-200` (30 s).

## LICENSES.json (public-pack ledger)

```json
{ "version": 1, "files": { "<pack-relative path>": { ... } } }
```

| field | required | notes |
|---|---|---|
| `source` | yes | original-host URL, `"owned-by-Kenzo"` or `"generated"` |
| `license` | yes | `CC0`, `CC-BY-3.0`, `CC-BY-4.0`, `owned-by-Kenzo`, `generated` |
| `attribution` | yes | non-empty |
| `sha256` | yes (CLI) | must match the file |
| `sourceId` | for non-generated | id of the public/both sources.json entry or public-sources.json item the file comes from; no local paths are allowed in the public ledger |
| `shipUnmodifiedOnly` | no | NC/ND media: must equal the sha256 in public-sources.json |

## Licence audit

```
node media/tools/license-audit.mjs --flavor public|private [--root <dir>] [--ledger <file>] [--no-require-sha256]
```

`private` skips (exit 0). `public` exits 1 on any of: file without a complete ledger entry; disallowed licence; sha256 mismatch or missing; a file whose hash equals a file in `packs/private` unless the private manifest item listing that file is `generated` or `owned-by-Kenzo` and the public ledger licence is the same (collisions with any other private file always fail); manifest item whose file is missing or unlisted, or whose `licenseId` is private; a ledger entry with a local path or `sourcePath`; a non-generated file whose source id is neither a public/both `sources.json` entry nor a `public-sources.json` item; an overlay entry that is not pack=private; a `shipUnmodifiedOnly` file that is not byte-identical to its original; an HDR-flagged variant that does not ffprobe as 10-bit smpte2084 bt2020; a private-only marker in a file name (hashed list in `scripts/private-markers.mjs`); **blocked media** (`tools/blocked-media.mjs`, a hashed list of one track whose licence is unknown) by item id, file name, title or sha256 in any public file, ledger entry, manifest item or public source entry; a licence that is missing, `unknown`, `local` or not on the allowlist (files, manifest items, public sources). The pack-root `LICENSES.json` copy is ignored.

`--blocked-only --public-dir <dir>` runs just the blocked-media rules on any tree (an exported public tree, a pack release folder, the APK web bundle). The public Windows build (`scripts/build.mjs --flavor public`, so `dist`), the zip (`scripts/zip.mjs`), the APK build (`scripts/android-build.mjs`), `scripts/android-media.mjs`, `scripts/public-tree.mjs` (scan and export) and `tools/pack-release.mjs` all run it. The local flavour still passes (`--flavor private` skips).

## media/apk (tracked, bundled by the Android app)

`media/apk/` holds the 29 files (22 items, ~46 MB) that `scripts/android-media.mjs` copies into the APK, byte-identical to the same files in `packs/public`, plus `manifest.json` (variants carry sha256) and `LICENSES.json` (no local paths, SPDX id per file). It is the only media F-Droid or any clean checkout can see, because `packs/` is git-ignored. `android-media.mjs` fails if a file is missing or its hash differs. Licences per file: `ASSETS-LICENSE.md`, `REUSE.toml`, `LICENSES/`.

```
node media/tools/export-apk-media.mjs                 # refresh media/apk from packs/public (after a pack rebuild)
node media/tools/license-audit.mjs --flavor public --public-dir media/apk --ledger media/apk/LICENSES.json
```
