#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Analyse source videos and propose loop segments for media/sources.json (and private/media/sources.json when present).

Step 1 (analyse):  decode each source once at 320x180 (native fps), compute per-frame stats
                   (luma percentiles, saturation, detail, motion, hard cuts) -> private/media/analysis/<id>.json for private sources (media/analysis/ for public ones)
Step 2 (propose):  slide a 30 s window over the stats, score it for each wanted purpose
                   ("hdr-highlights", "near-black", "colour", "fine-detail", "dark-scene", "motion"),
                   avoid black/blank frames, snap the in/out to hard cuts, and write the chosen
                   times plus the numeric reason into the sources.json the entry came from.

usage:
  python media/tools/analyze-sources.py analyse [--id ID ...] [--jobs 3]
  python media/tools/analyze-sources.py propose [--id ID ...] [--force]   # keeps hand-edited segments unless --force
Segments written by 'propose' carry "auto": true. Delete that flag (or just edit in/out) to protect your edits.
"""
import argparse, json, os, subprocess, sys, concurrent.futures as cf
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
MEDIA = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import overlay  # noqa: E402
SOURCES = os.path.join(MEDIA, 'sources.json')
OVERLAY_SOURCES = os.path.join(overlay.overlay_dir(), 'sources.json')
ANALYSIS = overlay.analysis_dir()  # private sources
ANALYSIS_PUBLIC = os.path.join(MEDIA, 'analysis')  # public/both sources


def analysis_dir_for(s):
    return ANALYSIS if s.get('pack', 'private') == 'private' else ANALYSIS_PUBLIC
W, H = 320, 180
STEP = 0.5  # seconds per stored sample


def load_sources():
    """Merged doc; entries are the same objects as in the per-file docs kept in doc['_parts'] (so 'propose' can write them back)."""
    parts = []
    for p in (SOURCES, OVERLAY_SOURCES):
        if os.path.exists(p):
            with open(p, encoding='utf-8') as f:
                parts.append((p, json.load(f)))
    doc = overlay.merge_sources(parts[0][1], parts[1][1] if len(parts) > 1 else None)
    doc['_parts'] = parts
    doc['_root'] = overlay.source_root()
    return doc


def src_path(doc, s):
    p = overlay.source_path(doc, doc['_root'], s)
    if not p:
        sys.exit('no source root: set GGXR_SOURCE_ROOT (or private/media/source-root.json, or media/source-root.local.json)')
    return p


def probe(path):
    out = subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                                   'stream=avg_frame_rate,r_frame_rate:format=duration', '-of', 'json', path])
    j = json.loads(out)
    n, d = j['streams'][0]['r_frame_rate'].split('/')
    return float(n) / float(d), float(j['format']['duration'])


def analyse_one(doc, s):
    path = src_path(doc, s)
    fps, dur = probe(path)
    cmd = ['ffmpeg', '-v', 'error', '-nostdin', '-threads', '8', '-i', path, '-an', '-sn',
           '-vf', f'scale={W}:{H}:flags=fast_bilinear,format=rgb24', '-f', 'rawvideo', '-']
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, bufsize=W * H * 3 * 4)
    fsz = W * H * 3
    per = max(1, round(fps * STEP))
    y0, y1, x0, x1 = int(H * .2), int(H * .8), int(W * .1), int(W * .9)
    rec = {k: [] for k in ('t', 'mean', 'p1', 'p995', 'bright', 'sat', 'detail', 'motion')}
    cuts = []
    prev = None
    diffs = []
    acc_motion = []
    idx = 0
    while True:
        buf = p.stdout.read(fsz)
        if len(buf) < fsz:
            break
        fr = np.frombuffer(buf, np.uint8).reshape(H, W, 3)
        # tiny gray for diff/cuts (80x45 block mean over the whole frame)
        g = (fr[..., 0] * 0.2126 + fr[..., 1] * 0.7152 + fr[..., 2] * 0.0722).astype(np.float32)
        small = g.reshape(45, 4, 80, 4).mean(axis=(1, 3))
        if prev is not None:
            d = float(np.abs(small - prev).mean())
            recent = diffs[-6:]
            if d > 22 and (not recent or d > 3.0 * float(np.median(recent)) + 6):
                cuts.append(round(idx / fps, 3))
            diffs.append(d)
            acc_motion.append(d)
        prev = small
        if idx % per == 0:
            c = fr[y0:y1, x0:x1].astype(np.float32)
            gy = g[y0:y1, x0:x1]
            hist = np.bincount(gy.astype(np.uint8).ravel(), minlength=256)
            cum = np.cumsum(hist) / hist.sum()
            rec['t'].append(round(idx / fps, 3))
            rec['mean'].append(round(float(gy.mean()), 2))
            rec['p1'].append(int(np.searchsorted(cum, 0.01)))
            rec['p995'].append(int(np.searchsorted(cum, 0.995)))
            rec['bright'].append(round(float(hist[191:].sum() / hist.sum()), 5))
            mx = c.max(axis=2)
            mn = c.min(axis=2)
            m = mx > 50
            rec['sat'].append(round(float(((mx - mn)[m] / mx[m]).mean()) if m.any() else 0.0, 4))
            gx = np.abs(np.diff(gy, axis=1))[:-1, :]
            gyy = np.abs(np.diff(gy, axis=0))[:, :-1]
            rec['detail'].append(round(float((gx + gyy).mean()), 3))
            rec['motion'].append(round(float(np.mean([a for a in acc_motion if a < 22] or [0.0])), 3))
            acc_motion = []
        idx += 1
    p.wait()
    out = dict(id=s['id'], path=s['path'], fps=fps, duration=dur, step=STEP, frames=idx, samples=rec, cuts=cuts)
    os.makedirs(analysis_dir_for(s), exist_ok=True)
    with open(os.path.join(analysis_dir_for(s), s['id'] + '.json'), 'w', encoding='utf-8') as f:
        json.dump(out, f, separators=(',', ':'))
    return s['id'], idx, len(cuts)


# ---------------------------------------------------------------- propose
SEG = 30.0


def window_stats(a, i0, n):
    r = a['samples']
    sl = slice(i0, i0 + n)
    g = lambda k: np.array(r[k][sl], dtype=np.float64)
    t0 = r['t'][i0]
    cuts = [c for c in a['cuts'] if t0 <= c < t0 + n * a['step']]
    return dict(mean=g('mean'), p1=g('p1'), p995=g('p995'), bright=g('bright'), sat=g('sat'),
                detail=g('detail'), motion=g('motion'), cuts=len(cuts))


def score(purpose, w, hdr):
    cutpen = 0.01 * max(0, w['cuts'] - 6)
    blank_thr = 60 if hdr else 70  # p99.5 below this = nothing visible
    if purpose in ('hdr-highlights',):
        if (w['p995'] < blank_thr).mean() > 0.02:
            return None
        return float(w['p995'].mean() / 255 + 3 * w['bright'].mean()) - cutpen
    if purpose in ('near-black', 'dark-scene'):
        if (w['p995'] < blank_thr).mean() > 0.05 or w['p995'].mean() < blank_thr + 10:
            return None
        return -float(w['mean'].mean()) / 255 - cutpen
    if purpose == 'colour':
        if (w['p995'] < blank_thr).mean() > 0.02 or not (28 < w["mean"].mean() < 190):
            return None
        return float(w['sat'].mean()) - cutpen
    if purpose in ('fine-detail', 'skin-tones'):
        if (w['p995'] < blank_thr).mean() > 0.02 or w['mean'].mean() < 40:
            return None
        return float(w['detail'].mean()) / 20 - cutpen
    if purpose == 'motion':
        if (w['p995'] < blank_thr).mean() > 0.02 or w['mean'].mean() < 40:
            return None
        return float(w['motion'].mean()) / 20 - cutpen
    raise SystemExit('unknown purpose ' + purpose)


def reason_text(purpose, w, a_in, a_out, snapped):
    base = (f"{purpose}: mean luma {w['mean'].mean():.0f}/255, p99.5 {w['p995'].mean():.0f}, "
            f"area>=1000nit-ish(Y>=191) {100 * w['bright'].mean():.2f}%, saturation {w['sat'].mean():.2f}, "
            f"detail {w['detail'].mean():.1f}, motion {w['motion'].mean():.1f}, {w['cuts']} cuts")
    return base + ('; in/out snapped to hard cuts' if snapped else '; in/out on analysis grid')


def refine_cut(path, fps, t, span=1.0):
    """Find the exact first frame of the shot nearest to t (frame-accurate) within +-span s. Returns time or None."""
    t0 = max(0.0, t - span)
    cmd = ['ffmpeg', '-v', 'error', '-nostdin', '-ss', f'{t0:.3f}', '-t', f'{2 * span:.3f}', '-i', path, '-an',
           '-vf', 'scale=80:45:flags=fast_bilinear,format=gray', '-f', 'rawvideo', '-']
    raw = subprocess.run(cmd, capture_output=True).stdout
    n = len(raw) // (80 * 45)
    if n < 3:
        return None
    fr = np.frombuffer(raw[:n * 3600], np.uint8).reshape(n, 45, 80).astype(np.float32)
    d = np.abs(np.diff(fr, axis=0)).mean(axis=(1, 2))
    k = int(d.argmax())
    if d[k] < 15:
        return None
    return round(t0 + (k + 1) / fps, 4)


def propose_one(doc, s, force):
    ap = os.path.join(analysis_dir_for(s), s['id'] + '.json')
    if not os.path.exists(ap):
        print(f"{s['id']}: no analysis, run 'analyse' first")
        return False
    with open(ap, encoding='utf-8') as f:
        a = json.load(f)
    hdr = bool(s.get('hdr'))
    dur = a['duration']
    t = a['samples']['t']
    n = int(SEG / a['step'])
    head = s.get('skipHead', 8.0)
    tail = s.get('skipTail', 15.0)
    existing = s.get('segments', [])
    keep = [] if force else [g for g in existing if not g.get('auto')]
    taken = [(g['in'], g['out']) for g in keep]
    segs = list(keep)
    have = {g['purpose'] for g in keep}
    path = src_path(doc, s)
    k = len(segs)
    for purpose in s['want']:
        if purpose in have:
            continue
        cands = []
        for i0 in range(len(t) - n):
            st = t[i0]
            if st < head or st + SEG > dur - tail:
                continue
            if any(st < b + s.get('gap', 6) and st + SEG > b0 - s.get('gap', 6) for b0, b in taken):
                continue
            w = window_stats(a, i0, n)
            sc = score(purpose, w, hdr)
            if sc is not None:
                cands.append((sc, i0, w))
        if not cands:
            print(f"{s['id']}: no window for {purpose}")
            continue
        cands.sort(key=lambda c: -c[0])
        sc, i0, w = cands[0]
        a_in, a_out = t[i0], t[i0] + SEG
        snapped = False
        r_in = refine_cut(path, a['fps'], a_in)
        r_out = refine_cut(path, a['fps'], a_out)
        if r_in is not None and r_out is not None and 24 <= r_out - r_in <= 38:
            a_in, a_out, snapped = r_in, r_out, True
        k += 1
        seg = dict(id=f"{s['id']}-{k:02d}", title=f"{s['title']} - loop {k}", purpose=purpose,
                   tags=[purpose] + s.get('tags', []), **{'in': round(a_in, 3), 'out': round(a_out, 3)},
                   auto=True, score=round(sc, 4), reason=reason_text(purpose, w, a_in, a_out, snapped))
        segs.append(seg)
        taken.append((a_in, a_out))
        print(f"{s['id']}: {purpose} {a_in:.2f}-{a_out:.2f} snapped={snapped} score={sc:.3f}")
    s['segments'] = segs
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['analyse', 'propose'])
    ap.add_argument('--id', action='append')
    ap.add_argument('--jobs', type=int, default=3)
    ap.add_argument('--force', action='store_true')
    args = ap.parse_args()
    doc = load_sources()
    todo = [s for s in doc['sources'] if s.get('mode') == 'loops' and (not args.id or s['id'] in args.id)]
    if args.cmd == 'analyse':
        with cf.ThreadPoolExecutor(args.jobs) as ex:
            futs = [ex.submit(analyse_one, doc, s) for s in todo]
            for f in cf.as_completed(futs):
                print('analysed', f.result(), flush=True)
    else:
        for s in todo:
            propose_one(doc, s, args.force)
        for p, part in doc['_parts']:
            with open(p, 'w', encoding='utf-8') as f:
                json.dump(part, f, indent=2, ensure_ascii=False)
                f.write('\n')


if __name__ == '__main__':
    main()
