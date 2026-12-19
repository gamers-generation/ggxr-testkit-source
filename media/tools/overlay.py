# SPDX-License-Identifier: GPL-3.0-only
"""Shared loader for the media sources and the optional private overlay.

Public tree:   media/sources.json, media/LICENSES.json, and the public flavour's build state and report
Private overlay (same layout under private/media/, absent in a public checkout):
               sources.json (extra entries + optional pathOverrides), LICENSES.json, analysis/, source-root.json,
               and the private flavour's build state and report (flavor_state_path)

Source root, first hit wins: env GGXR_SOURCE_ROOT, private/media/source-root.json, media/source-root.local.json.
"""
import json, os

HERE = os.path.dirname(os.path.abspath(__file__))
MEDIA = os.path.dirname(HERE)
REPO = os.path.dirname(MEDIA)


def overlay_dir(repo=None):
    return os.path.join(repo or REPO, 'private', 'media')


def _read(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def merge_sources(public_doc, overlay_doc=None):
    """Public entries first, then overlay entries (an overlay entry never replaces a public id). pathOverrides come from the overlay."""
    doc = dict(public_doc)
    srcs = list(public_doc.get('sources', []))
    seen = {s['id'] for s in srcs}
    over = dict((overlay_doc or {}).get('pathOverrides') or {})
    for s in (overlay_doc or {}).get('sources', []):
        if s['id'] in seen:
            raise ValueError(f"overlay source id {s['id']!r} duplicates a public source id")
        srcs.append(s)
    doc['sources'] = srcs
    doc['pathOverrides'] = over
    return doc


def load_sources(media=None, overlay=None):
    media = media or MEDIA
    overlay = overlay if overlay is not None else overlay_dir(os.path.dirname(media))
    pub = _read(os.path.join(media, 'sources.json'))
    op = os.path.join(overlay, 'sources.json')
    return merge_sources(pub, _read(op) if os.path.exists(op) else None)


def source_root(media=None, overlay=None, env=None):
    media = media or MEDIA
    overlay = overlay if overlay is not None else overlay_dir(os.path.dirname(media))
    env = os.environ if env is None else env
    if env.get('GGXR_SOURCE_ROOT'):
        return env['GGXR_SOURCE_ROOT']
    for p in (os.path.join(overlay, 'source-root.json'), os.path.join(media, 'source-root.local.json')):
        if os.path.exists(p):
            r = _read(p).get('root')
            if r:
                return r
    return None


def source_path(doc, root, s):
    """Absolute path of a source entry (root + path, or the overlay's pathOverrides entry). None when there is no root."""
    if not root:
        return None
    rel = (doc.get('pathOverrides') or {}).get(s['id'], s['path'])
    return os.path.join(root, rel)


def flavor_state_path(flavor, media=None, overlay=None):
    """Private flavour state/report live in the overlay, public ones in media/."""
    media = media or MEDIA
    overlay = overlay if overlay is not None else overlay_dir(os.path.dirname(media))
    base = overlay if flavor == 'private' else media
    return (os.path.join(base, '.build-state', f'{flavor}.json'), os.path.join(base, 'reports', f'build-{flavor}.json'))


def ledger_path(flavor, media=None, overlay=None):
    media = media or MEDIA
    overlay = overlay if overlay is not None else overlay_dir(os.path.dirname(media))
    return os.path.join(overlay if flavor == 'private' else media, 'LICENSES.json')


def analysis_dir(media=None, overlay=None):
    return os.path.join(overlay if overlay is not None else overlay_dir(os.path.dirname(media or MEDIA)), 'analysis')
