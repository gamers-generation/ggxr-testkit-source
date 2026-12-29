#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""GGXR media pipeline: sources.json (+ public-sources.json, + the private overlay's sources.json when present)
-> media/packs/<flavor>/ + manifest.json (+ LICENSES.json).

usage:
  python media/tools/build-packs.py --flavor private|public|both [--only SUBSTR ...] [--jobs 2] [--force] [--dry-run]

Incremental: every output has a key (source path/size/mtime + segment times + encode params + recipe version).
State lives in media/.build-state/<flavor>.json (the private flavour: private/media/.build-state/, see overlay.py);
an output whose key matches and whose file exists is skipped.
The source root comes from env GGXR_SOURCE_ROOT, else private/media/source-root.json, else media/source-root.local.json.
Sources are only ever read. Outputs are written to a hidden temp name and renamed when complete.
"""
import argparse, concurrent.futures as cf, hashlib, json, math, os, re, shutil, subprocess, sys, tempfile, threading, time
from fractions import Fraction
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import pq  # noqa: E402
import overlay  # noqa: E402

MEDIA = os.path.dirname(HERE)
PACKS = os.path.join(MEDIA, 'packs')
LEDGER = os.path.join(MEDIA, 'LICENSES.json')  # public ledger (the private flavour writes overlay.ledger_path('private'))
PUBLIC_SOURCES = os.path.join(MEDIA, 'public-sources.json')

# ---- recipe versions: bump to force a re-encode of that family ----
V_LOOP_SDR = 1
V_LOOP_HDR = 1
V_GEN = 1
V_AUDIO = 1
V_MISC = 1

# ---- encode parameters (part of the incremental key) ----
P = dict(
    sdr_nvenc=dict(preset='p7', cq_4k=20, cq_hd=19, audio='aac192k', fade=0.03, gop=96),
    hevc=dict(preset='medium', crf=19, keyint=120, audio='aac192k'),
    av1=dict(preset=6, crf=27, keyint=120, audio='aac192k'),
    fallback=dict(w=1920, h=1080, tonemap='hable', cq=20, audio='aac192k'),
    gen_hevc=dict(preset='slow', crf=8),
    gen_av1=dict(preset=5, crf=10),
    gen_cad=dict(preset='slow', crf=14),
    opus_bitrate='160k',
)

# Defaults used ONLY when a source has no mastering-display / MaxCLL metadata (recorded in the build report).
DEFAULT_MD = dict(G=(0.265, 0.690), B=(0.150, 0.060), R=(0.680, 0.320), WP=(0.3127, 0.3290),
                  Lmax=1000.0, Lmin=0.0001, maxcll=1000, maxfall=400)

_state_lock = threading.Lock()
LOG = []


def log(*a):
    print(*a, flush=True)


# ---------------------------------------------------------------- generic helpers
def run(cmd, input_bytes=None):
    r = subprocess.run(cmd, input=input_bytes, capture_output=True)
    if r.returncode != 0:
        tail = r.stderr.decode('utf-8', 'replace')[-1500:]
        raise RuntimeError(f"command failed ({r.returncode}): {' '.join(map(str, cmd))[:400]}\n{tail}")
    return r


def ffprobe(path):
    r = run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', path])
    return json.loads(r.stdout)


def _cache_name(path):
    """Cache key name: relative to media/ for pack files, so the state file carries no local path."""
    try:
        rel = os.path.relpath(path, MEDIA)
    except ValueError:  # other drive
        rel = '..'
    if rel.startswith('..') or os.path.isabs(rel):
        return hashlib.sha256(path.encode('utf-8')).hexdigest()[:16]
    return rel.replace(os.sep, '/')


def sha256_file(path, cache=None):
    st = os.stat(path)
    k = f'{_cache_name(path)}|{st.st_size}|{st.st_mtime_ns}'
    if cache is not None and k in cache:
        return cache[k]
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        while True:
            b = f.read(1 << 20)
            if not b:
                break
            h.update(b)
    d = h.hexdigest()
    if cache is not None:
        cache[k] = d
    return d


def key_of(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, default=str).encode('utf-8')).hexdigest()[:24]


def src_sig(path):
    st = os.stat(path)
    return dict(path=path, size=st.st_size, mtime=st.st_mtime_ns)


def fmt_rate(s):
    try:
        n, d = s.split('/')
        return float(n) / float(d) if float(d) else 0.0
    except Exception:
        return 0.0


# ---------------------------------------------------------------- HDR metadata
def md_x265(md):
    c = lambda v: int(round(v / 0.00002))
    return (f"G({c(md['G'][0])},{c(md['G'][1])})B({c(md['B'][0])},{c(md['B'][1])})R({c(md['R'][0])},{c(md['R'][1])})"
            f"WP({c(md['WP'][0])},{c(md['WP'][1])})L({int(round(md['Lmax'] * 10000))},{int(round(md['Lmin'] * 10000))})")


def md_svt(md):
    f = lambda v: ('%.5f' % v).rstrip('0').rstrip('.')
    return (f"G({f(md['G'][0])},{f(md['G'][1])})B({f(md['B'][0])},{f(md['B'][1])})R({f(md['R'][0])},{f(md['R'][1])})"
            f"WP({f(md['WP'][0])},{f(md['WP'][1])})L({f(md['Lmax'])},{f(md['Lmin'])})")


def read_hdr_meta(src):
    """Mastering display + CLL from the first frame's side data; defaults (flagged) if absent."""
    try:
        r = run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-read_intervals', '%+#1', '-show_frames',
                 '-show_entries', 'frame=side_data_list', '-of', 'json', src])
        frames = json.loads(r.stdout).get('frames', [])
        sd = frames[0].get('side_data_list', []) if frames else []
        md = dict(DEFAULT_MD)
        got_md = got_cll = False
        for d in sd:
            if d.get('side_data_type') == 'Mastering display metadata':
                fr = lambda k: float(Fraction(d[k]))
                md.update(G=(fr('green_x'), fr('green_y')), B=(fr('blue_x'), fr('blue_y')), R=(fr('red_x'), fr('red_y')),
                          WP=(fr('white_point_x'), fr('white_point_y')), Lmax=fr('max_luminance'), Lmin=fr('min_luminance'))
                got_md = True
            if d.get('side_data_type') == 'Content light level metadata':
                md.update(maxcll=int(d['max_content']), maxfall=int(d['max_average']))
                got_cll = True
        md['_source'] = 'source' if (got_md and got_cll) else ('source-partial' if (got_md or got_cll) else 'default')
        return md
    except Exception:
        d = dict(DEFAULT_MD)
        d['_source'] = 'default'
        return d


# ---------------------------------------------------------------- codec strings from the actual output
def _find_box(path, fourcc):
    with open(path, 'rb') as f:
        head = f.read(8 << 20)
        i = head.find(fourcc)
        if i < 0:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - (8 << 20)))
            head = f.read()
            i = head.find(fourcc)
            if i < 0:
                return None
    return head[i + 4:i + 4 + 64]


def codec_string(path, vstream):
    c = vstream.get('codec_name')
    if c == 'hevc':
        b = _find_box(path, b'hvcC')
        if not b:
            return None
        space, tier, prof = b[1] >> 6, (b[1] >> 5) & 1, b[1] & 31
        compat = int.from_bytes(b[2:6], 'big')
        rev = int('{:032b}'.format(compat)[::-1], 2)
        cons = list(b[6:12])
        while len(cons) > 1 and cons[-1] == 0:
            cons.pop()
        s = 'hvc1.' + ('', 'A', 'B', 'C')[space] + str(prof) + '.' + format(rev, 'x').upper() + '.' + ('H' if tier else 'L') + str(b[12])
        return s + ''.join('.' + format(x, 'X') for x in cons)
    if c == 'av1':
        b = _find_box(path, b'av1C')
        if not b:
            return None
        prof, lvl = b[1] >> 5, b[1] & 31
        tier = 'H' if (b[2] >> 7) & 1 else 'M'
        hbd, twelve, mono = (b[2] >> 6) & 1, (b[2] >> 5) & 1, (b[2] >> 4) & 1
        sx, sy, pos = (b[2] >> 3) & 1, (b[2] >> 2) & 1, b[2] & 3
        depth = 12 if twelve else (10 if hbd else 8)
        cp = {'bt709': 1, 'bt2020': 9, 'smpte432': 12}.get(vstream.get('color_primaries'), 2)
        tc = {'bt709': 1, 'smpte2084': 16, 'arib-std-b67': 18, 'iec61966-2-1': 13}.get(vstream.get('color_transfer'), 2)
        mc = {'bt709': 1, 'bt2020nc': 9}.get(vstream.get('color_space'), 2)
        rng = 1 if vstream.get('color_range') == 'pc' else 0
        return f'av01.{prof}.{lvl:02d}{tier}.{depth:02d}.{mono}.{sx}{sy}{pos}.{cp:02d}.{tc:02d}.{mc:02d}.{rng}'
    if c == 'h264':
        b = _find_box(path, b'avcC')
        if not b:
            return None
        return 'avc1.%02X%02X%02X' % (b[1], b[2], b[3])
    return None


def describe(path, rel, hdr=None):
    """ffprobe the produced file -> MediaVariant dict (+ duration)."""
    info = ffprobe(path)
    st = info['streams']
    v = next((s for s in st if s['codec_type'] == 'video' and s.get('codec_name') not in ('mjpeg', 'png', 'bmp')), None)
    a = next((s for s in st if s['codec_type'] == 'audio'), None)
    ext = os.path.splitext(path)[1].lower()
    dur = float(info['format'].get('duration') or 0)
    out = dict(file=rel.replace('\\', '/'), bytes=os.path.getsize(path))
    if v:
        codec = {'hevc': 'hevc', 'av1': 'av1', 'h264': 'h264', 'vp9': 'vp9'}.get(v['codec_name'], v['codec_name'])
        cs = codec_string(path, v)
        container = {'.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime'}.get(ext, 'video/mp4')
        pf = v.get('pix_fmt', '')
        depth = 10 if '10' in pf else (12 if '12' in pf else int(v.get('bits_per_raw_sample') or 8))
        is_hdr = (v.get('color_transfer') == 'smpte2084' and depth >= 10) if hdr is None else hdr
        out.update(codec=codec, mime=f'{container}; codecs="{cs}"' if cs else container, hdr=bool(is_hdr),
                   width=int(v['width']), height=int(v['height']), fps=round(fmt_rate(v.get('avg_frame_rate') or v.get('r_frame_rate', '0/1')), 3), bitDepth=depth)
        if out['fps'] == 0:
            out.pop('fps')
    else:
        cn = a['codec_name']
        if cn.startswith('pcm'):
            out.update(codec='pcm', mime='audio/wav', bitDepth=int(cn[5:7]) if cn[5:7].isdigit() else 16)
        elif cn == 'opus':
            out.update(codec='opus', mime='audio/ogg; codecs="opus"')
        elif cn == 'mp3':
            out.update(codec='mp3', mime='audio/mpeg')
        elif cn == 'aac':
            out.update(codec='aac', mime='audio/mp4; codecs="mp4a.40.2"')
        else:
            out.update(codec=cn, mime='audio/' + cn)
        out['hdr'] = False
    if a:
        out['sampleRate'] = int(a.get('sample_rate', 0)) or None
        out['channels'] = a.get('channels')
        out = {k: x for k, x in out.items() if x is not None}
    return out, dur


# ---------------------------------------------------------------- job model
class Job:
    def __init__(self, out, key, fn, desc):
        self.out, self.key, self.fn, self.desc = out, key, fn, desc  # out: pack-relative path


def tmp_name(path):
    d, b = os.path.split(path)
    return os.path.join(d, '.tmp-' + b)


# ---------------------------------------------------------------- ffmpeg recipes
def audio_args(src_has_audio, dur, fade, ac=2, br='192k'):
    if not src_has_audio:
        return ['-an']
    af = f'afade=t=in:st=0:d={fade},afade=t=out:st={max(0.0, dur - fade):.3f}:d={fade}'
    return ['-map', '0:a:0', '-c:a', 'aac', '-b:a', br, '-ac', str(ac), '-af', af]


def cut_in(src, tin, dur):
    # accurate input seek (re-encoding) then -t on output
    return ['-ss', f'{tin:.4f}', '-i', src]


def recipe_sdr_loop(src, tin, tout, width, has_audio):
    dur = tout - tin
    p = P['sdr_nvenc']
    cq = p['cq_4k'] if width >= 3000 else p['cq_hd']

    def fn(dst):
        run(['ffmpeg', '-y', '-v', 'error', '-nostdin', *cut_in(src, tin, dur), '-t', f'{dur:.4f}', '-map', '0:v:0',
             '-c:v', 'h264_nvenc', '-preset', p['preset'], '-tune', 'hq', '-rc', 'vbr', '-cq', str(cq), '-b:v', '0',
             '-multipass', 'fullres', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-bf', '3', '-g', str(p['gop']),
             '-forced-idr', '1', '-spatial-aq', '1', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
             '-color_range', 'tv', *audio_args(has_audio, dur, p['fade']), '-movflags', '+faststart', '-tag:v', 'avc1', dst])
    return fn, dict(p=p, cq=cq)


def hdr_flags(md):
    return md


def recipe_hevc(src, tin, tout, md, has_audio):
    dur = tout - tin
    p = P['hevc']
    xp = (f"hdr10=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:range=limited:"
          f"master-display={md_x265(md)}:max-cll={md['maxcll']},{md['maxfall']}:keyint={p['keyint']}:min-keyint={p['keyint']}:"
          f"open-gop=0:log-level=error")

    def fn(dst):
        run(['ffmpeg', '-y', '-v', 'error', '-nostdin', *cut_in(src, tin, dur), '-t', f'{dur:.4f}', '-map', '0:v:0',
             '-c:v', 'libx265', '-preset', p['preset'], '-crf', str(p['crf']), '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1',
             '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', '-color_range', 'tv',
             '-x265-params', xp, *audio_args(has_audio, dur, P['sdr_nvenc']['fade']), '-movflags', '+faststart', dst])
    return fn, dict(p=p, xp=xp)


def svt_params(md, keyint):
    return (f"color-primaries=9:transfer-characteristics=16:matrix-coefficients=9:color-range=0:"
            f"mastering-display={md_svt(md)}:content-light={md['maxcll']},{md['maxfall']}")


def recipe_av1(src, tin, tout, md, has_audio):
    dur = tout - tin
    p = P['av1']
    sp = svt_params(md, p['keyint'])

    def fn(dst):
        run(['ffmpeg', '-y', '-v', 'error', '-nostdin', *cut_in(src, tin, dur), '-t', f'{dur:.4f}', '-map', '0:v:0',
             '-c:v', 'libsvtav1', '-preset', str(p['preset']), '-crf', str(p['crf']), '-g', str(p['keyint']), '-pix_fmt', 'yuv420p10le',
             '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', '-color_range', 'tv',
             '-svtav1-params', sp, *audio_args(has_audio, dur, P['sdr_nvenc']['fade']), '-movflags', '+faststart', dst])
    return fn, dict(p=p, sp=sp)


def recipe_fallback(src, tin, tout, has_audio):
    dur = tout - tin
    p = P['fallback']
    vf = (f"zscale=w={p['w']}:h={p['h']}:f=spline36,zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,"
          f"tonemap=tonemap={p['tonemap']}:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p")

    def fn(dst):
        run(['ffmpeg', '-y', '-v', 'error', '-nostdin', *cut_in(src, tin, dur), '-t', f'{dur:.4f}', '-map', '0:v:0', '-vf', vf,
             '-c:v', 'h264_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', str(p['cq']), '-b:v', '0', '-profile:v', 'high',
             '-pix_fmt', 'yuv420p', '-bf', '3', '-g', '120', '-forced-idr', '1', '-color_primaries', 'bt709', '-color_trc', 'bt709',
             '-colorspace', 'bt709', '-color_range', 'tv', *audio_args(has_audio, dur, P['sdr_nvenc']['fade']),
             '-movflags', '+faststart', '-tag:v', 'avc1', dst])
    return fn, dict(p=p, vf=vf)


# ---------------------------------------------------------------- generated: video patterns
W4, H4 = 3840, 2160


def yuv_frame_bytes(y, w, h):
    uv = np.full((h // 2, w // 2), 512, dtype='<u2')
    return y.astype('<u2').tobytes() + uv.tobytes() + uv.tobytes()


def pat_ramp():
    y = np.full((H4, W4), 64, dtype=np.int64)
    x = np.arange(W4)
    # band A (0-40%): continuous PQ ramp, 0 -> 10,000 nits across the width (E' linear in x)
    ea = x / (W4 - 1)
    y[0:864, :] = np.rint(64 + 876 * ea)[None, :]
    # band B (40-70%): luminance ramp 0 -> 1000 nits across the width (finer steps in the range that matters)
    nb = x / (W4 - 1) * 1000.0
    y[864:1512, :] = pq.code10(nb)[None, :]
    # band C (70-100%): 33 equal-E' steps, 0 -> 100 % PQ (code 64..940 in steps of 876/32)
    step = np.minimum((x * 33) // W4, 32)
    y[1512:, :] = np.rint(64 + 876 * step / 32)[None, :]
    return y


STEP_NITS = [100, 200, 400, 600, 800, 1000, 1500, 2000, 4000, 10000]


def pat_clip_steps():
    y = np.full((H4, W4), pq.code10(0), dtype=np.int64)
    n = len(STEP_NITS)
    gap = 12
    bw = (W4 - gap * (n + 1)) // n
    x0 = gap
    for nit in STEP_NITS:
        y[gap:H4 - gap, x0:x0 + bw] = pq.code10(nit)
        x0 += bw + gap
    return y


def pat_window(pct):
    y = np.full((H4, W4), 64, dtype=np.int64)
    s = math.sqrt(pct / 100.0)
    w = int(round(W4 * s / 2) * 2)
    h = int(round(H4 * s / 2) * 2)
    x0, y0 = (W4 - w) // 2, (H4 - h) // 2
    y[y0:y0 + h, x0:x0 + w] = int(pq.code10(1000))
    return y


def hdr_stats(y):
    n = pq.nits_of_code10(y)
    return int(round(float(n.max()))), int(round(float(n.mean())))


def encode_static_hdr(y, md, dst_hevc=None, dst_av1=None, seconds=10, fps=24):
    """Encode a constant frame. Raw 10-bit YCbCr (Cb=Cr=512 grey) -> HEVC Main10 / AV1 10-bit with HDR10 metadata."""
    with tempfile.TemporaryDirectory() as td:
        raw = os.path.join(td, 'f.yuv')
        with open(raw, 'wb') as f:
            f.write(yuv_frame_bytes(y, W4, H4))
        base = ['ffmpeg', '-y', '-v', 'error', '-nostdin', '-stream_loop', '-1', '-f', 'rawvideo', '-pix_fmt', 'yuv420p10le',
                '-video_size', f'{W4}x{H4}', '-framerate', str(fps), '-i', raw, '-t', str(seconds), '-an']
        color = ['-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', '-color_range', 'tv']
        if dst_hevc:
            g = P['gen_hevc']
            xp = (f"hdr10=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:range=limited:"
                  f"master-display={md_x265(md)}:max-cll={md['maxcll']},{md['maxfall']}:keyint={fps * 2}:min-keyint={fps * 2}:"
                  f"open-gop=0:no-sao=1:no-deblock=1:aq-mode=0:log-level=error")
            run([*base, '-c:v', 'libx265', '-preset', g['preset'], '-crf', str(g['crf']), '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1',
                 *color, '-x265-params', xp, '-movflags', '+faststart', dst_hevc])
        if dst_av1:
            g = P['gen_av1']
            run([*base, '-c:v', 'libsvtav1', '-preset', str(g['preset']), '-crf', str(g['crf']), '-g', str(fps * 2), '-pix_fmt', 'yuv420p10le',
                 *color, '-svtav1-params', svt_params(md, fps * 2), '-movflags', '+faststart', dst_av1])


def md_for(lmax_nits, maxcll, maxfall):
    m = dict(DEFAULT_MD)
    m.update(Lmax=float(lmax_nits), maxcll=int(maxcll), maxfall=int(maxfall))
    return m


def cadence_texture():
    H, Wd = 1080, 1920
    rng = np.random.default_rng(20261117)
    tex = np.zeros((H, Wd, 3), np.uint8)
    bh = H // 6
    x = np.arange(Wd)
    y = np.arange(H)[:, None]
    # band 0: 1/2/4/8-px line gratings (period 2,4,8,16 px) in 4 horizontal segments
    seg = np.zeros(Wd, np.uint8)
    for i, per in enumerate((2, 4, 8, 16)):
        xs = np.arange(i * 480, (i + 1) * 480)
        seg[xs] = np.where(((xs - i * 480) // (per // 2)) % 2 == 0, 255, 0)
    tex[0:bh] = seg[None, :, None]
    # band 1: 2x2 random grey blocks
    nz = rng.integers(0, 256, size=(bh // 2, Wd // 2), dtype=np.uint8)
    tex[bh:2 * bh] = np.kron(nz, np.ones((2, 2), np.uint8))[:, :, None]
    # band 2: 8 colour bars (white yellow cyan green magenta red blue black) over a hard-edged sawtooth ramp
    cols = np.array([[255, 255, 255], [255, 255, 0], [0, 255, 255], [0, 255, 0], [255, 0, 255], [255, 0, 0], [0, 0, 255], [16, 16, 16]], np.uint8)
    top = cols[(x // 240) % 8]
    tex[2 * bh:2 * bh + bh // 2] = top[None]
    saw = ((x * 256) // Wd).astype(np.uint8)
    tex[2 * bh + bh // 2:3 * bh] = saw[None, :, None]
    # band 3: sine gratings of period 3,4,6,8,12,16,32,64 px, 240 px each
    per = np.array([3, 4, 6, 8, 12, 16, 32, 64])[(x // 240) % 8]
    sine = (127.5 + 127.5 * np.sin(2 * np.pi * x / per)).astype(np.uint8)
    tex[3 * bh:4 * bh] = sine[None, :, None]
    # band 4: 45-degree stripes (12 px period)
    yy = np.arange(bh)[:, None]
    diag = np.where(((x[None, :] + yy) // 6) % 2 == 0, 255, 24).astype(np.uint8)
    tex[4 * bh:5 * bh] = diag[:, :, None]
    # band 5: 8 px checker on the left half, 60 px colour bars on the right half
    chk = np.where(((x[None, :] // 8) + (yy // 8)) % 2 == 0, 255, 0).astype(np.uint8)
    bars = cols[(x // 60) % 8]
    row = np.where((x < 960)[None, :, None], chk[:, :, None].repeat(3, axis=2), bars[None])
    tex[5 * bh:6 * bh] = row
    return tex


def cadence_frames(fps, px_per_frame, nframes):
    tex = cadence_texture()
    H, Wd = tex.shape[:2]
    for n in range(nframes):
        fr = np.roll(tex, -(px_per_frame * n) % Wd, axis=1).copy()
        # fixed overlay (does not pan): frame counter bits (8 x 24 px squares) bottom-left, centre reference box
        bits = n % 256
        for b in range(8):
            v = 255 if (bits >> (7 - b)) & 1 else 0
            fr[H - 28:H - 4, 4 + b * 28:4 + b * 28 + 24] = v
        fr[H // 2 - 60:H // 2 + 60, Wd // 2 - 2:Wd // 2 + 2] = (255, 0, 0)
        fr[H // 2 - 2:H // 2 + 2, Wd // 2 - 60:Wd // 2 + 60] = (255, 0, 0)
        yield fr


CADENCE = {24: dict(px=25, frames=384), 25: dict(px=24, frames=400), 30: dict(px=20, frames=480)}  # 600 px/s, 16 s seamless loop


def encode_cadence(dst, fps):
    c = CADENCE[fps]
    g = P['gen_cad']
    cmd = ['ffmpeg', '-y', '-v', 'error', '-nostdin', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-video_size', '1920x1080', '-framerate', str(fps),
           '-i', '-', '-an', '-vf', 'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int+bitexact,format=yuv420p',
           '-c:v', 'libx264', '-preset', g['preset'], '-crf', str(g['crf']), '-profile:v', 'high', '-g', str(fps * 2), '-bf', '0',
           '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv', '-movflags', '+faststart', '-tag:v', 'avc1', dst]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        for fr in cadence_frames(fps, c['px'], c['frames']):
            p.stdin.write(fr.tobytes())
        p.stdin.close()
    except BrokenPipeError:
        pass
    err = p.stderr.read().decode('utf-8', 'replace')
    if p.wait() != 0:
        raise RuntimeError('cadence encode failed: ' + err[-800:])


# ---------------------------------------------------------------- generated: audio
SR = 48000


def db(x):
    return 10 ** (x / 20.0)


def fade_edges(sig, ms=10):
    n = int(SR * ms / 1000)
    w = np.ones(len(sig))
    r = 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, n))
    w[:n] = r
    w[-n:] = r[::-1]
    return sig * w


def tone(freq, sec, level_peak_db=-20):
    t = np.arange(int(SR * sec)) / SR
    return fade_edges(db(level_peak_db) * np.sin(2 * np.pi * freq * t), 10)


def click(level_peak_db=-12):
    n = int(SR * 0.002)
    t = np.arange(n) / SR
    return db(level_peak_db) * np.hanning(n) * np.sin(2 * np.pi * 3000 * t)


def silence(sec):
    return np.zeros(int(SR * sec))


def gen_lrc():
    """L / R / C (phantom centre = both channels at -3 dB) identification: N clicks (1/2/3) then a distinct tone, x3 rounds."""
    def burst(n_clicks, freq):
        parts = []
        for _ in range(n_clicks):
            parts += [click(), silence(0.25)]
        parts += [silence(0.2), tone(freq, 1.5), silence(0.8)]
        return np.concatenate(parts)
    L, R = burst(1, 500), burst(2, 1000)
    C = burst(3, 2000) * db(-3)
    blk = lambda s, ch: np.stack([s if ch in 'LC' else np.zeros_like(s), s if ch in 'RC' else np.zeros_like(s)], axis=1)
    one = np.concatenate([blk(L, 'L'), blk(R, 'R'), blk(C, 'C')])
    return np.concatenate([one, one, one])  # 3 rounds


def log_sweep(f0, f1, sec, rms_db=-20, fade_ms=50):
    n = int(SR * sec)
    t = np.arange(n) / SR
    k = (f1 / f0) ** (1 / sec)
    phase = 2 * np.pi * f0 * (k ** t - 1) / math.log(k)
    s = np.sin(phase)
    s = fade_edges(s, fade_ms)
    s *= db(rms_db) / math.sqrt(np.mean(s ** 2) )
    return s


def pink(sec, seed, rms_db=-20):
    n = int(SR * sec)
    rng = np.random.default_rng(seed)
    X = np.fft.rfft(rng.standard_normal(n))
    f = np.fft.rfftfreq(n, 1 / SR)
    g = 1 / np.sqrt(np.maximum(f, 20.0))
    g[f < 10] *= (f[f < 10] / 10) ** 2
    g[f > 20500] = 0
    x = np.fft.irfft(X * g, n)
    return x * (db(rms_db) / math.sqrt(np.mean(x ** 2)))


def gen_pink_stereo():
    return np.stack([pink(30, 101), pink(30, 202)], axis=1)  # uncorrelated L/R, each -20 dBFS RMS


def gen_phase():
    p = pink(10, 303)
    beep = lambda n: np.concatenate([np.concatenate([tone(1000, 0.2, -20), silence(0.2)]) for _ in range(n)])
    inph = np.stack([p, p], axis=1)
    outph = np.stack([p, -p], axis=1)
    st = lambda m: np.stack([m, m], axis=1)
    return np.concatenate([st(beep(1)), st(silence(0.5)), inph, st(silence(1.5)), st(beep(2)), st(silence(0.5)), outph, st(silence(1.0))])


def gen_rattle():
    s = log_sweep(20, 200, 30, rms_db=-20, fade_ms=100)
    return np.stack([s, s], axis=1)


def gen_sweep():
    s = log_sweep(20, 20000, 20, rms_db=-20, fade_ms=50)
    return np.stack([s, s], axis=1)


def write_wav_opus(sig, dst_wav, dst_opus, tmpdir):
    sig = np.asarray(sig, dtype=np.float32)
    ch = 1 if sig.ndim == 1 else sig.shape[1]
    peak = float(np.max(np.abs(sig)))
    assert peak < 0.999, 'clipping'
    raw = sig.astype('<f4').tobytes()
    run(['ffmpeg', '-y', '-v', 'error', '-nostdin', '-f', 'f32le', '-ar', str(SR), '-ac', str(ch), '-i', '-', '-c:a', 'pcm_s24le', dst_wav], raw)
    run(['ffmpeg', '-y', '-v', 'error', '-nostdin', '-i', dst_wav, '-c:a', 'libopus', '-b:a', '192k', '-application', 'audio', '-ar', '48000', dst_opus])


def measure_rms_db(path):
    """Per-channel RMS (dBFS) of a file as decoded by ffmpeg (astats Overall RMS level)."""
    r = subprocess.run(['ffmpeg', '-nostdin', '-hide_banner', '-i', path, '-af', 'astats=metadata=0:reset=0', '-f', 'null', '-'], capture_output=True)
    txt = r.stderr.decode('utf-8', 'replace')
    out = []
    cur = None
    for line in txt.splitlines():
        if 'Channel:' in line:
            cur = line.split('Channel:')[-1].strip()
        if 'RMS level dB' in line and cur is not None:
            out.append((cur, float(line.split(':')[-1])))
    return out


# ---------------------------------------------------------------- item collection
def vspec(rel, job, hdr=None):
    return dict(rel=rel, job=job, hdr=hdr)


GROUP_TAG = {'mv': 'mv', 'hdr-demo': 'demo', 'trailer': 'movie'}
PURPOSE_TAGS = {'dark-scene': ['near-black'], 'hdr-highlights': ['hdr-highlights'], 'near-black': ['near-black'],
                'fine-detail': ['fine-detail'], 'colour': ['colour'], 'skin-tones': ['skin-tones'], 'motion': ['motion']}


def loop_tags(base, purpose, group, hdr):
    t = [x for x in base if x != 'trailer']
    t += [GROUP_TAG.get(group, group), 'hdr' if hdr else 'sdr', purpose] + PURPOSE_TAGS.get(purpose, [])
    return list(dict.fromkeys(t))


def collect(flavor, only):
    """Return list of item specs. spec: id,title,kind,purpose,tags,loop,licenseId,attribution,sourceUrl,sourcePath,pack(public-ok),variants[]"""
    doc = overlay.load_sources()
    root = overlay.source_root()
    items = []
    reports = {}

    def want(i):
        return not only or any(o in i for o in only)

    def gj(out, key, fn, desc):
        return Job(out, key, fn, desc)

    # ---- sources.json ----
    for s in doc['sources']:
        pk = s.get('pack', 'private')
        if flavor == 'public' and pk not in ('public', 'both'):
            continue
        src = overlay.source_path(doc, root, s)
        if not src or not os.path.exists(src):
            log(f"WARN missing source {src or s['id'] + ' (no source root: set GGXR_SOURCE_ROOT)'}")
            continue
        if s['mode'] == 'loops':
            info = ffprobe(src)
            vs = next(x for x in info['streams'] if x['codec_type'] == 'video')
            has_audio = any(x['codec_type'] == 'audio' for x in info['streams'])
            width = int(vs['width'])
            sig = src_sig(src)
            hdr_src = vs.get('color_transfer') == 'smpte2084'
            md = read_hdr_meta(src) if hdr_src else None
            if md:
                reports[s['id']] = dict(hdrMetadataSource=md['_source'], masterDisplay=md_x265(md), maxCLL=md['maxcll'], maxFALL=md['maxfall'])
            for g in s['segments']:
                if not want(g['id']):
                    continue
                tin, tout = float(g['in']), float(g['out'])
                variants = []
                grp = s.get('group', 'misc')
                base = f"video/{grp}/{g['id']}"
                if hdr_src:
                    for name, rec, ver in (('hevc', lambda: recipe_hevc(src, tin, tout, md, has_audio), V_LOOP_HDR),
                                           ('av1', lambda: recipe_av1(src, tin, tout, md, has_audio), V_LOOP_HDR)):
                        fn, prm = rec()
                        key = key_of(dict(sig=sig, tin=tin, tout=tout, prm=prm, v=ver, md=md, k=name))
                        variants.append(vspec(f'{base}.{name}.mp4', gj(f'{base}.{name}.mp4', key, fn, f"{g['id']} {name}"), True))
                    fn, prm = recipe_fallback(src, tin, tout, has_audio)
                    key = key_of(dict(sig=sig, tin=tin, tout=tout, prm=prm, v=V_LOOP_HDR, k='sdr'))
                    variants.append(vspec(f'{base}.sdr-h264.mp4', gj(f'{base}.sdr-h264.mp4', key, fn, f"{g['id']} sdr fallback"), False))
                else:
                    fn, prm = recipe_sdr_loop(src, tin, tout, width, has_audio)
                    key = key_of(dict(sig=sig, tin=tin, tout=tout, prm=prm, v=V_LOOP_SDR))
                    variants.append(vspec(f'{base}.h264.mp4', gj(f'{base}.h264.mp4', key, fn, f"{g['id']} h264"), False))
                items.append(dict(id=g['id'], title=g.get('title', g['id']), kind='video', purpose=g['purpose'],
                                  tags=loop_tags(g.get('tags', []), g['purpose'], grp, hdr_src), loop=True,
                                  licenseId='private', sourcePath=src, variants=variants, pack='private'))
        elif s['mode'] == 'whole':
            if not want(s['id']):
                continue
            sig = src_sig(src)
            rel = f"video/{s.get('group', 'misc')}/{s['id']}.mp4"

            def fn(dst, src=src):
                run(['ffmpeg', '-y', '-v', 'error', '-nostdin', '-i', src, '-map', '0', '-c', 'copy', '-movflags', '+faststart', dst])
            items.append(dict(id=s['id'], title=s['title'], kind='video', purpose=s.get('purpose', 'reference'), tags=list(dict.fromkeys(['movie', 'reference', 'sdr'] + [x for x in s.get('tags', []) if x != 'trailer'])), loop=False,
                              licenseId='private', sourcePath=src, pack='private',
                              variants=[vspec(rel, gj(rel, key_of(dict(sig=sig, v=V_MISC, k='remux')), fn, f"{s['id']} remux"))]))
        elif s['mode'] == 'audio-only':
            if not want(s['id']):
                continue
            sig = src_sig(src)
            wav, opus = f"audio/{s.get('group', 'misc')}/{s['id']}.wav", f"audio/{s.get('group', 'misc')}/{s['id']}.opus"

            def fw(dst, src=src):
                run(['ffmpeg', '-y', '-v', 'error', '-nostdin', '-i', src, '-vn', '-map', '0:a:0', '-c:a', 'pcm_s16le', dst])

            def fo(dst, src=src):
                run(['ffmpeg', '-y', '-v', 'error', '-nostdin', '-i', src, '-vn', '-map', '0:a:0', '-c:a', 'libopus', '-b:a', P['opus_bitrate'], dst])
            items.append(dict(id=s['id'], title=s['title'], kind='audio', purpose=s.get('purpose', 'sfx'), tags=['sfx'], loop=False,
                              licenseId='private', sourcePath=src, pack='private',
                              variants=[vspec(wav, gj(wav, key_of(dict(sig=sig, v=V_MISC, k='wav')), fw, s['id'] + ' wav')),
                                        vspec(opus, gj(opus, key_of(dict(sig=sig, v=V_MISC, k='opus', b=P['opus_bitrate'])), fo, s['id'] + ' opus'))]))
        elif s['mode'] == 'sound':
            # short sound sample with an open licence: in both packs, trimmed to in/out with a fixed gain and short fades
            if not want(s['id']):
                continue
            sig = src_sig(src)
            wav, opus = f"audio/sounds/{s['id']}.wav", f"audio/sounds/{s['id']}.opus"
            t0, dur, gain = float(s['in']), float(s['out']) - float(s['in']), float(s.get('gainDb', 0))
            af = f"volume={gain}dB,afade=t=in:d=0.05,afade=t=out:st={dur - 0.5:.3f}:d=0.5"

            def fs(dst, codec, src=src, t0=t0, dur=dur, af=af):
                run(['ffmpeg', '-y', '-v', 'error', '-nostdin', '-ss', str(t0), '-t', str(dur), '-i', src, '-vn', '-map', '0:a:0', '-af', af, '-map_metadata', '-1', '-ar', '48000'] + codec + [dst])
            k = dict(sig=sig, v=V_MISC, t0=t0, dur=dur, af=af)
            items.append(dict(id=s['id'], title=s['title'], kind='audio', purpose=s['purpose'], tags=s['tags'], loop=False,
                              licenseId=s['license'], attribution=s['attribution'], sourcePath=src, sourceUrl=s['source'], pack='both', shared=True,
                              variants=[vspec(wav, gj(wav, key_of(dict(k, k='wav')), lambda dst, fs=fs: fs(dst, ['-c:a', 'pcm_s16le']), s['id'] + ' wav')),
                                        vspec(opus, gj(opus, key_of(dict(k, k='opus', b=P['opus_bitrate'])), lambda dst, fs=fs: fs(dst, ['-c:a', 'libopus', '-b:a', P['opus_bitrate']]), s['id'] + ' opus'))]))
        elif s['mode'] == 'music':
            if not want(s['id']):
                continue
            sig = src_sig(src)
            opus = f"music/{s['id']}.opus"
            if s.get('audioFromVideo'):
                orig = f"music/{s['id']}.m4a"

                def fcopy(dst, src=src):
                    run(['ffmpeg', '-y', '-v', 'error', '-nostdin', '-i', src, '-vn', '-map', '0:a:0', '-c:a', 'copy', '-f', 'ipod', dst])
            else:
                orig = f"music/{s['id']}{os.path.splitext(src)[1].lower()}"

                def fcopy(dst, src=src):
                    shutil.copyfile(src, dst)

            def fo(dst, src=src):
                run(['ffmpeg', '-y', '-v', 'error', '-nostdin', '-i', src, '-vn', '-map', '0:a:0', '-c:a', 'libopus', '-b:a', P['opus_bitrate'], dst])
            # pack 'both' = Kenzo-owned, built once and shared. pack 'private' (overlay only) = licence unknown: local pack only,
            # never shared with or linked into the public pack, licence recorded as given (unknown) in the local ledger.
            local_only = pk == 'private'
            items.append(dict(id=s['id'], title=s['title'], kind='audio', purpose=s.get('purpose', 'music'), tags=['music'], loop=False,
                              licenseId=s.get('license', 'unknown' if local_only else 'owned-by-Kenzo'), attribution=s.get('attribution'), sourcePath=src,
                              sourceUrl=s.get('source', 'unknown' if local_only else 'owned-by-Kenzo'), pack='private' if local_only else 'both', shared=not local_only,
                              variants=[vspec(orig, gj(orig, key_of(dict(sig=sig, v=V_MISC, k='orig')), fcopy, s['id'] + ' original')),
                                        vspec(opus, gj(opus, key_of(dict(sig=sig, v=V_MISC, k='opus', b=P['opus_bitrate'])), fo, s['id'] + ' opus'))]))

    # ---- generated (both packs) ----
    GEN = dict(licenseId='generated', sourceUrl='generated', attribution='Generated by the HPDL media pipeline (original work, no third-party content).',
               pack='both', shared=True, sourcePath=None)

    def gen_hdr_item(id_, title, purpose, tags, y, lmax, nits_tag):
        mcll, mfall = hdr_stats(y)
        md = md_for(lmax, mcll, mfall)
        rh, ra = f'video/hdr-patterns/{id_}.hevc.mp4', f'video/hdr-patterns/{id_}.av1.mp4'
        hevc_p, av1_p = P['gen_hevc'], P['gen_av1']
        ysig = hashlib.sha256(y.astype('<u2').tobytes()).hexdigest()[:16]
        holder = {}

        def mk(which):
            def fn(dst):
                encode_static_hdr(y, md, **({'dst_hevc': dst} if which == 'hevc' else {'dst_av1': dst}))
            return fn
        reports.setdefault('_generated', {})[id_] = dict(maxCLL=mcll, maxFALL=mfall, masterDisplay=md_x265(md))
        return dict(id=id_, title=title, kind='video', purpose=purpose, tags=['pattern', 'hdr', f'nits:{nits_tag}'] + tags, loop=True, **GEN,
                    variants=[vspec(rh, gj(rh, key_of(dict(y=ysig, md=md, p=hevc_p, v=V_GEN, k='hevc')), mk('hevc'), id_ + ' hevc'), True),
                              vspec(ra, gj(ra, key_of(dict(y=ysig, md=md, p=av1_p, v=V_GEN, k='av1')), mk('av1'), id_ + ' av1'), True)])

    gen = []
    if want('pat-hdr-pq-ramp'):
        gen.append(gen_hdr_item('pat-hdr-pq-ramp', 'PQ ramp 0–10000 nits', 'pq-ramp', ['ramp'], pat_ramp(), 10000, 10000))
    if want('pat-hdr-clip-steps'):
        gen.append(gen_hdr_item('pat-hdr-clip-steps', 'Clipping steps 100–10000 nits', 'clipping-steps', ['clipping'], pat_clip_steps(), 10000, 10000))
    for pct in (1, 10, 25, 50, 100):
        if want(f'pat-hdr-window-{pct:03d}'):
            gen.append(gen_hdr_item(f'pat-hdr-window-{pct:03d}', f'Peak window {pct}% @ 1000 nits', 'peak-window', ['peak-window', f'window-{pct}pct'], pat_window(pct), 1000, 1000))
    for fps in (24, 25, 30):
        iid = f'pat-cadence-{fps}p'
        if not want(iid):
            continue
        rel = f'video/cadence/{iid}.h264.mp4'
        gen.append(dict(id=iid, title=f'Pan cadence {fps}p (1080p, 600 px/s)', kind='video', purpose='cadence-pan', tags=['pattern', 'cadence', f'{fps}p'], loop=True, **GEN,
                        variants=[vspec(rel, gj(rel, key_of(dict(fps=fps, c=CADENCE[fps], p=P['gen_cad'], v=V_GEN)), (lambda dst, fps=fps: encode_cadence(dst, fps)), iid), False)]))
    # audio
    def aud(id_, title, purpose, tags, sigfn, loop=False):
        tags = ['signal'] + tags
        wav, opus = f'audio/signals/{id_}.wav', f'audio/signals/{id_}.opus'
        cache = {}

        def make_both(dst_main, which):
            # generate once per build, both files from the same samples
            if 'sig' not in cache:
                cache['sig'] = sigfn()
            with tempfile.TemporaryDirectory() as td:
                w, o = os.path.join(td, 'a.wav'), os.path.join(td, 'a.opus')
                write_wav_opus(cache['sig'], w, o, td)
                shutil.copyfile(w if which == 'wav' else o, dst_main)
        return dict(id=id_, title=title, kind='audio', purpose=purpose, tags=tags, loop=loop, **GEN,
                    variants=[vspec(wav, gj(wav, key_of(dict(id=id_, v=V_AUDIO, k='wav')), (lambda dst: make_both(dst, 'wav')), id_ + ' wav')),
                              vspec(opus, gj(opus, key_of(dict(id=id_, v=V_AUDIO, k='opus')), (lambda dst: make_both(dst, 'opus')), id_ + ' opus'))])
    for spec in (
        ('sig-lr-center-id', 'L / R / C channel ID (clicks + tones)', 'channel-id', ['lrc'], gen_lrc, False),
        ('sig-sweep-20-20k', 'Log sweep 20 Hz - 20 kHz (20 s)', 'sweep', ['sweep'], gen_sweep, False),
        ('sig-pink-noise', 'Pink noise -20 dBFS RMS (30 s, loops)', 'pink-noise', ['pink'], gen_pink_stereo, True),
        ('sig-phase-polarity', 'Polarity / phase: in-phase vs inverted pink', 'phase-polarity', ['polarity'], gen_phase, False),
        ('sig-rattle-sweep-20-200', 'Rattle sweep 20 - 200 Hz (30 s)', 'rattle-sweep', ['rattle'], gen_rattle, False),
    ):
        if want(spec[0]):
            gen.append(aud(*spec))
    items += gen

    # ---- public downloads (public-sources.json) ----
    items += collect_public(want, reports)
    return items, reports


PUBLIC_INCLUDE = {'bbb-2160p60', 'sintel-1080p', 'tos-1080p', 'cosmos-laundromat-hdr'}  # lead decision 2026-11-17; meridian-hdr / sparks-sdr excluded


def _load_analyzer():
    import importlib.util
    sp = importlib.util.spec_from_file_location('analyze_sources', os.path.join(HERE, 'analyze-sources.py'))
    m = importlib.util.module_from_spec(sp)
    sp.loader.exec_module(m)
    return m


def snap_segment(src, fps, tin, tout):
    """Snap in/out to the nearest hard cut within +-2 s (frame-accurate); keep original if none found."""
    try:
        an = _load_analyzer()
        a = an.refine_cut(src, fps, tin, span=2.0)
        b = an.refine_cut(src, fps, tout, span=2.0)
    except Exception:
        return tin, tout, False
    if a is not None and b is not None and 24 <= b - a <= 38:
        return a, b, True
    return tin, tout, False


def measure_pq8(src, tin, tout):
    """Robust MaxCLL / MaxFALL (nits) of an 8-bit PQ signal over a segment, from full-resolution decoded luma (Y').
    MaxCLL = max over frames of the per-frame 99.9th percentile; MaxFALL = highest per-frame mean (nits). Also returns the absolute max.
    (A per-pixel max(R,G,B) measure was tried first but is unreliable here: the untagged source's saturated reds clip the
    YCbCr->RGB conversion at code 255 for ~8 percent of pixels, whichever matrix is assumed.)"""
    info = ffprobe(src)
    vs = next(x for x in info['streams'] if x['codec_type'] == 'video')
    w, h = int(vs['width']), int(vs['height'])
    cmd = ['ffmpeg', '-v', 'error', '-nostdin', '-ss', f'{tin:.3f}', '-t', f'{tout - tin:.3f}', '-i', src, '-an', '-vf', 'format=gray', '-f', 'rawvideo', '-']
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, bufsize=w * h * 4)
    lut = pq.pq_decode((np.clip(np.arange(256) - 16, 0, 219)) / 219.0)
    cll = fall = absmax = 0.0
    while True:
        b = p.stdout.read(w * h)
        if len(b) < w * h:
            break
        hist = np.bincount(np.frombuffer(b, np.uint8), minlength=256)
        cum = np.cumsum(hist) / hist.sum()
        cll = max(cll, float(lut[min(255, int(np.searchsorted(cum, 0.999)))]))
        fall = max(fall, float((hist * lut).sum() / hist.sum()))
        absmax = max(absmax, float(lut[int(np.nonzero(hist)[0].max())]))
    p.wait()
    return int(math.ceil(min(cll, 10000))), int(math.ceil(fall)), int(math.ceil(absmax))


def recipe_pq8_hdr(src, tin, tout, md, has_audio, codec):
    """8-bit untagged PQ/P3 source -> tagged 10-bit HDR10 (P3 primaries converted to BT.2020 by zscale)."""
    dur = tout - tin
    vf = 'zscale=pin=smpte432:tin=smpte2084:min=bt709:rin=tv:p=bt2020:t=smpte2084:m=bt2020nc:r=tv:dither=error_diffusion,format=yuv420p10le'
    color = ['-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', '-color_range', 'tv']
    if codec == 'hevc':
        p = P['hevc']
        xp = (f"hdr10=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:range=limited:"
              f"master-display={md_x265(md)}:max-cll={md['maxcll']},{md['maxfall']}:keyint={p['keyint']}:min-keyint={p['keyint']}:open-gop=0:log-level=error")
        enc = ['-c:v', 'libx265', '-preset', p['preset'], '-crf', str(p['crf']), '-tag:v', 'hvc1', '-x265-params', xp]
        prm = dict(p=p, xp=xp, vf=vf)
    else:
        p = P['av1']
        sp = svt_params(md, p['keyint'])
        enc = ['-c:v', 'libsvtav1', '-preset', str(p['preset']), '-crf', str(p['crf']), '-g', str(p['keyint']), '-svtav1-params', sp]
        prm = dict(p=p, sp=sp, vf=vf)

    def fn(dst):
        run(['ffmpeg', '-y', '-v', 'error', '-nostdin', *cut_in(src, tin, dur), '-t', f'{dur:.4f}', '-map', '0:v:0', '-vf', vf, *enc,
             '-pix_fmt', 'yuv420p10le', *color, *audio_args(has_audio, dur, P['sdr_nvenc']['fade']), '-movflags', '+faststart', dst])
    return fn, prm


def recipe_pq8_fallback(src, tin, tout, has_audio):
    dur = tout - tin
    vf = ('zscale=pin=smpte432:tin=smpte2084:min=bt709:rin=tv:p=bt709:t=linear:npl=100,format=gbrpf32le,'
          'tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p')

    def fn(dst):
        run(['ffmpeg', '-y', '-v', 'error', '-nostdin', *cut_in(src, tin, dur), '-t', f'{dur:.4f}', '-map', '0:v:0', '-vf', vf,
             '-c:v', 'h264_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', '20', '-b:v', '0', '-profile:v', 'high',
             '-pix_fmt', 'yuv420p', '-bf', '3', '-g', '120', '-forced-idr', '1', '-color_primaries', 'bt709', '-color_trc', 'bt709',
             '-colorspace', 'bt709', '-color_range', 'tv', *audio_args(has_audio, dur, P['sdr_nvenc']['fade']), '-movflags', '+faststart', '-tag:v', 'avc1', dst])
    return fn, dict(vf=vf, cq=20)


def collect_public(want, reports):
    if not os.path.exists(PUBLIC_SOURCES):
        return []
    with open(PUBLIC_SOURCES, encoding='utf-8') as f:
        doc = json.load(f)
    entries = doc if isinstance(doc, list) else (doc.get('items') or doc.get('sources') or doc.get('files') or [])
    out = []
    for e in entries:
        iid = e.get('id')
        if not iid or iid not in PUBLIC_INCLUDE:
            continue  # not approved for packing (excluded, needs-approval, rejected)
        if e.get('status', 'downloaded') != 'downloaded':
            continue
        fpath = e.get('file') or e.get('path') or e.get('localPath')
        src = fpath if os.path.isabs(fpath) else os.path.join(MEDIA, fpath)
        if not os.path.exists(src):
            log(f'WARN public source file missing, skipped: {src}')
            continue
        lic = e.get('license') or e.get('licenseId')
        url = e.get('url') or e.get('sourceUrl') or e.get('source')
        attr = e.get('attribution') or e.get('attributionText') or ''
        unmod = bool(e.get('shipUnmodifiedOnly'))
        info = ffprobe(src)
        vs = next((x for x in info['streams'] if x['codec_type'] == 'video'), None)
        has_audio = any(x['codec_type'] == 'audio' for x in info['streams'])
        sig = src_sig(src)
        segs = e.get('segments') or e.get('suggestedSegments') or []
        common = dict(licenseId=lic, attribution=attr, sourceUrl=url, sourcePath=src, pack='public', shared=False, public=True,
                      shipUnmodifiedOnly=unmod, sourceId=iid, originalSha256=e.get('sha256'))
        ext = os.path.splitext(src)[1].lower()
        if unmod or not segs or not vs:
            rel = f"{'video' if vs else 'audio'}/public/{iid}{ext}"

            def fcopy(dst, src=src):
                try:
                    os.link(src, dst)
                except OSError:
                    shutil.copyfile(src, dst)
            out.append(dict(id=iid, title=e.get('title', iid), kind='video' if vs else 'audio', purpose=e.get('purpose', 'reference'),
                            tags=['movie', 'sdr', 'public'], loop=False, **common,
                            variants=[vspec(rel, Job(rel, key_of(dict(sig=sig, k='copy', v=V_MISC)), fcopy, iid + ' copy'))]))
            continue
        untagged_hdr = bool(e.get('hdr')) and not e.get('hdrTagged', True)
        hdr_src = vs.get('color_transfer') == 'smpte2084' or untagged_hdr
        fps_src = fmt_rate(vs.get('avg_frame_rate') or vs.get('r_frame_rate', '0/1')) or 24.0
        short = e.get('title', iid).split(' (')[0].split(',')[0]
        k = 0
        for g in segs:
            k += 1
            sid = g.get('id') or f'{iid}-{k:02d}'
            tin, tout = float(g['in']), float(g['out'])
            tin, tout, snapped = snap_segment(src, fps_src, tin, tout)
            purpose = g.get('purpose', 'fine-detail')
            base = f'video/public/{sid}'
            variants = []
            title = f"{short} - loop {k} ({purpose})"
            extra = []
            if untagged_hdr:
                md = dict(DEFAULT_MD)  # conservative: P3-D65, 1000 / 0.0001 nit; MaxCLL / MaxFALL measured
                cll, fall, absmax = measure_pq8(src, tin, tout)
                if cll > 1100:  # robust peak clearly above 1000 nits: master at 4000
                    md.update(Lmax=4000.0)
                cll = min(cll, int(md['Lmax']))
                fall = min(fall, cll)
                md.update(maxcll=cll, maxfall=fall, _source='measured-robust-peaks+default-display')
                reports[sid] = dict(hdrMetadataSource=md['_source'], masterDisplay=md_x265(md), maxCLL=cll, maxFALL=fall, absoluteMaxNits=absmax,
                                    maxCLLRule='max over frames of the per-frame 99.9th percentile of luma nits, clamped to mastering max', snapped=snapped, source=[tin, tout],
                                    note='8-bit untagged PQ/P3 source: zscale pin=smpte432 tin=smpte2084 min=bt709 -> bt2020/smpte2084/bt2020nc 10-bit')
                for name in ('hevc', 'av1'):
                    fn, prm = recipe_pq8_hdr(src, tin, tout, md, has_audio, name)
                    variants.append(vspec(f'{base}.{name}.mp4', Job(f'{base}.{name}.mp4', key_of(dict(sig=sig, tin=tin, tout=tout, prm=prm, md=md, v=V_LOOP_HDR, k='pq8' + name)), fn, sid + ' ' + name), True))
                fn, prm = recipe_pq8_fallback(src, tin, tout, has_audio)
                variants.append(vspec(f'{base}.sdr-h264.mp4', Job(f'{base}.sdr-h264.mp4', key_of(dict(sig=sig, tin=tin, tout=tout, prm=prm, v=V_LOOP_HDR, k='pq8sdr')), fn, sid + ' sdr'), False))
                title = f"{short} HDR - loop {k} ({purpose}; 8-bit source, may band)"
                extra = ['8bit-source']
            elif hdr_src:
                md = read_hdr_meta(src)
                for name, rec in (('hevc', recipe_hevc), ('av1', recipe_av1)):
                    fn, prm = rec(src, tin, tout, md, has_audio)
                    variants.append(vspec(f'{base}.{name}.mp4', Job(f'{base}.{name}.mp4', key_of(dict(sig=sig, tin=tin, tout=tout, prm=prm, md=md, v=V_LOOP_HDR, k=name)), fn, sid + ' ' + name), True))
                fn, prm = recipe_fallback(src, tin, tout, has_audio)
                variants.append(vspec(f'{base}.sdr-h264.mp4', Job(f'{base}.sdr-h264.mp4', key_of(dict(sig=sig, tin=tin, tout=tout, prm=prm, v=V_LOOP_HDR, k='sdr')), fn, sid + ' sdr'), False))
            else:
                fn, prm = recipe_sdr_loop(src, tin, tout, int(vs['width']), has_audio)
                variants.append(vspec(f'{base}.h264.mp4', Job(f'{base}.h264.mp4', key_of(dict(sig=sig, tin=tin, tout=tout, prm=prm, v=V_LOOP_SDR)), fn, sid + ' h264'), False))
            ptags = [t for t in g.get('tags', []) if t != 'dark']
            out.append(dict(id=sid, title=title, kind='video', purpose=purpose,
                            tags=loop_tags(['public'] + ptags + extra, purpose, 'movie', hdr_src), loop=True, **common, variants=variants))
    return out


# ---------------------------------------------------------------- build
def reuse_public(j, dst):
    """Shared items (generated / owned / CC) already built for the public pack are linked into the private pack."""
    pp = overlay.flavor_state_path('public')[0]
    src = os.path.join(PACKS, 'public', j.out.replace('/', os.sep))
    if not (os.path.exists(pp) and os.path.exists(src)):
        return False
    if json.load(open(pp))['keys'].get(j.out) != j.key:
        return False
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if os.path.exists(dst):
        os.remove(dst)
    try:
        os.link(src, dst)
    except OSError:
        shutil.copyfile(src, dst)
    log('   reused from public pack:', j.out)
    return True


_LOCAL_PATH = re.compile(r'^(?:[A-Za-z]:[\\/]|\\\\|/(?:Users|home|mnt|media|Volumes)/)')


def ledger_entry(it, sha, flavor):
    """One LICENSES.json entry. Only the private flavour's ledger may carry the local sourcePath; the public one never does
    (items that come from a source entry are referenced by sourceId instead)."""
    e = dict(source=it['sourceUrl'], license=it['licenseId'], attribution=it.get('attribution') or "Gamers' Generation / HPDL",
             sha256=sha, itemId=it['id'])
    if it.get('sourcePath') and not it.get('public') and flavor != 'public':
        e['sourcePath'] = it['sourcePath'].replace('\\', '/')
    if it.get('shipUnmodifiedOnly'):
        e['shipUnmodifiedOnly'] = True
        e['sourceId'] = it['sourceId']
    elif it.get('public'):
        e['sourceId'] = it['sourceId']
    elif it.get('sourcePath') and it['licenseId'] != 'generated':
        e['sourceId'] = it['id']  # owned media: the id of its sources.json entry
    return e


def assert_no_local_paths(obj, what='json'):
    """Raises when a public document carries a sourcePath key or a string that looks like a local filesystem path."""
    def walk(o, trail):
        if isinstance(o, dict):
            for k, v in o.items():
                if k == 'sourcePath':
                    raise ValueError(f'{what}: sourcePath at {trail}')
                walk(v, f'{trail}.{k}')
        elif isinstance(o, list):
            for i, v in enumerate(o):
                walk(v, f'{trail}[{i}]')
        elif isinstance(o, str) and _LOCAL_PATH.match(o):
            raise ValueError(f'{what}: local path {o!r} at {trail}')
    walk(obj, '$')


def build_flavor(flavor, args):
    t0 = time.time()
    outdir = os.path.join(PACKS, flavor)
    os.makedirs(outdir, exist_ok=True)
    sp, report_path = overlay.flavor_state_path(flavor)
    os.makedirs(os.path.dirname(sp), exist_ok=True)
    state = json.load(open(sp)) if os.path.exists(sp) else {'keys': {}, 'sha': {}}
    items, reports = collect(flavor, None)  # --only filters jobs, never the manifest
    if flavor == 'public':
        items = [i for i in items if i['pack'] in ('public', 'both')]
    else:
        # CC downloads (public-sources) are not duplicated into the private pack: the audit only allows generated/owned duplicates
        items = [i for i in items if i['pack'] in ('private', 'both') and not i.get('public')]
    jobs = []
    for it in items:
        if args.only and not any(o in it['id'] for o in args.only):
            continue
        for v in it['variants']:
            j = v['job']
            dst = os.path.join(outdir, j.out.replace('/', os.sep))
            if args.force or state['keys'].get(j.out) != j.key or not os.path.exists(dst):
                if flavor != 'public' and it.get('shared') and reuse_public(j, dst):
                    state['keys'][j.out] = j.key
                    continue
                jobs.append((j, dst))
    log(f"[{flavor}] {len(items)} items, {sum(len(i['variants']) for i in items)} files, {len(jobs)} to (re)build")
    if args.dry_run:
        for j, _ in jobs:
            log('   would build', j.out)
        return None

    def work(j, dst):
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        tmp = tmp_name(dst)
        if os.path.exists(tmp):
            os.remove(tmp)
        t = time.time()
        j.fn(tmp)
        if os.path.exists(dst):
            os.remove(dst)
        os.replace(tmp, dst)
        with _state_lock:
            state['keys'][j.out] = j.key
            json.dump(state, open(sp, 'w'))
        log(f"   built {j.out} ({os.path.getsize(dst) / 1e6:.1f} MB, {time.time() - t:.0f}s)")

    # CPU-heavy (x265/svt/x264 pipes) and NVENC jobs share one pool; --jobs controls width.
    failures = []
    with cf.ThreadPoolExecutor(args.jobs) as ex:
        futs = {ex.submit(work, j, d): j for j, d in jobs}
        for f in cf.as_completed(futs):
            try:
                f.result()
            except Exception as e:  # keep going, report at end
                failures.append((futs[f].out, str(e)))
                log('   FAILED', futs[f].out, str(e)[:600])
    # remove files not in the manifest (stale), keep hidden
    wanted = {v['job'].out for it in items for v in it['variants']}
    # ---- manifest ----
    man_items = []
    ledger_new = {}
    for it in items:
        vs = []
        dur = None
        ok = True
        for v in it['variants']:
            p = os.path.join(outdir, v['job'].out.replace('/', os.sep))
            if not os.path.exists(p):
                ok = False
                continue
            d, du = describe(p, v['job'].out, v['hdr'])
            for k in ('sampleRate', 'channels'):
                d.pop(k, None)
            vs.append(d)
            dur = dur or du
        if not ok and not vs:
            continue
        mi = dict(id=it['id'], title=it['title'], kind=it['kind'], purpose=it['purpose'], tags=it['tags'])
        if dur:
            mi['durationSec'] = round(dur, 3)
        mi.update(loop=it['loop'], variants=vs, licenseId=it['licenseId'] if flavor == 'public' or it['licenseId'] != 'private' else 'private')
        if it.get('attribution'):
            mi['attribution'] = it['attribution']
        man_items.append(mi)
        if it['licenseId'] != 'private':
            for v in vs:
                p = os.path.join(outdir, v['file'].replace('/', os.sep))
                ledger_new[v['file']] = ledger_entry(it, sha256_file(p, state['sha']), flavor)
    manifest = dict(version=1, flavor=flavor, generated=time.strftime('%Y-%m-%dT%H:%M:%S%z') or '', items=man_items)
    manifest['generated'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    pack_ledger = dict(version=1, files=ledger_new)
    if flavor == 'public':  # nothing local may reach the public pack
        assert_no_local_paths(manifest, 'manifest.json')
        assert_no_local_paths(pack_ledger, 'LICENSES.json')
    json.dump(manifest, open(os.path.join(outdir, 'manifest.json'), 'w', encoding='utf-8'), indent=2, ensure_ascii=False)
    json.dump(state, open(sp, 'w'))
    json.dump(pack_ledger, open(os.path.join(outdir, 'LICENSES.json'), 'w', encoding='utf-8'), indent=2, ensure_ascii=False)
    led_file = LEDGER if flavor == 'public' else overlay.ledger_path(flavor)
    # public ledger in the public tree; the private flavour's ledger (may keep sourcePath) in the overlay
    led = json.load(open(led_file, encoding='utf-8')) if os.path.exists(led_file) else {'version': 1, 'files': {}}
    led.setdefault('files', {}).update(ledger_new)
    led['version'] = 1
    orphans = [k for k in led['files'] if not os.path.exists(os.path.join(outdir, k))]
    for k in orphans:  # the ledger lists only files that ship in this flavour's pack
        del led['files'][k]
    if orphans:
        log(f'   note: pruned {len(orphans)} ledger entries with no file in the pack: {orphans[:5]}')
    if flavor == 'public':
        assert_no_local_paths(led, 'LICENSES.json (public tree)')
    os.makedirs(os.path.dirname(led_file), exist_ok=True)
    json.dump(led, open(led_file, 'w', encoding='utf-8'), indent=2, ensure_ascii=False)
    os.makedirs(os.path.dirname(report_path), exist_ok=True)
    total = 0
    cnt = 0
    for r, _, fs in os.walk(outdir):
        for f in fs:
            if not f.startswith('.'):
                total += os.path.getsize(os.path.join(r, f))
                cnt += 1
    reports['_summary'] = dict(flavor=flavor, files=cnt, bytes=total, failures=failures, seconds=round(time.time() - t0))
    json.dump(reports, open(report_path, 'w'), indent=2, default=str)
    log(f"[{flavor}] done: {cnt} files, {total / 1e6:.1f} MB, {len(failures)} failure(s), {time.time() - t0:.0f}s")
    return failures


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--flavor', required=True, choices=['private', 'public', 'both'])
    ap.add_argument('--only', action='append', help='only items whose id contains this substring (repeatable)')
    ap.add_argument('--jobs', type=int, default=2)
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    bad = []
    for fl in (['private', 'public'] if args.flavor == 'both' else [args.flavor]):
        r = build_flavor(fl, args)
        bad += r or []
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
