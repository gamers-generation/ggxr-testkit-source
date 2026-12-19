# SPDX-License-Identifier: GPL-3.0-only
"""Unit tests for the ledger/manifest writers and the overlay loader (no ffmpeg needed)."""
import json, os, sys, tempfile
import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import overlay  # noqa: E402



def _load_bp():
    import importlib.util
    spec = importlib.util.spec_from_file_location('build_packs_mod', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'build-packs.py'))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


@pytest.fixture(scope='module')
def bpm():
    return _load_bp()


OWNED = dict(id='music-a', sourceUrl='owned-by-Kenzo', licenseId='owned-by-Kenzo', attribution='by Kenzo', sourcePath='C:/clips/a.mp3', pack='both')
GEN = dict(id='pat-a', sourceUrl='generated', licenseId='generated', attribution='gen', sourcePath=None, pack='both')
DL = dict(id='dl-a-01', sourceUrl='https://example.org/a', licenseId='CC-BY-4.0', attribution='x', sourcePath='C:/dl/a.mp4', pack='public', public=True, sourceId='dl-a')


def test_public_ledger_entry_has_no_source_path(bpm):
    for it in (OWNED, GEN, DL):
        e = bpm.ledger_entry(it, 'ab' * 32, 'public')
        assert 'sourcePath' not in e
        bpm.assert_no_local_paths(e)
    assert bpm.ledger_entry(OWNED, 'ab', 'public')['sourceId'] == 'music-a'
    assert bpm.ledger_entry(DL, 'ab', 'public')['sourceId'] == 'dl-a'
    assert 'sourceId' not in bpm.ledger_entry(GEN, 'ab', 'public')


def test_private_ledger_entry_may_keep_source_path(bpm):
    assert bpm.ledger_entry(OWNED, 'ab', 'private')['sourcePath'] == 'C:/clips/a.mp3'


def test_assert_no_local_paths(bpm):
    bpm.assert_no_local_paths({'files': {'a/b.mp4': {'source': 'https://example.org/x'}}, 'items': [{'file': 'video/a.mp4'}]})
    for bad in ({'sourcePath': 'x'}, {'a': [{'f': 'D:\\clips\\a.mp4'}]}, {'a': 'C:/x'}, {'a': '/Users/x/y'}, {'a': '\\\\host\\share'}):
        with pytest.raises(ValueError):
            bpm.assert_no_local_paths(bad)


def test_sha_cache_key_has_no_local_path(bpm, tmp_path):
    f = tmp_path / 'f.bin'
    f.write_bytes(b'x')
    cache = {}
    bpm.sha256_file(str(f), cache)
    assert all(not bpm._LOCAL_PATH.match(k) for k in cache)


def test_merge_sources_and_overrides():
    pub = {'sources': [{'id': 'clip-a', 'pack': 'both', 'path': 'a.mp3'}]}
    ov = {'sources': [{'id': 'clip-b', 'pack': 'private', 'path': 'b.mp4'}], 'pathOverrides': {'clip-a': 'sub/a.mp3'}}
    d = overlay.merge_sources(pub, ov)
    assert [s['id'] for s in d['sources']] == ['clip-a', 'clip-b']
    assert overlay.source_path(d, '/root', d['sources'][0]) == os.path.join('/root', 'sub/a.mp3')
    assert overlay.merge_sources(pub)['sources'] == pub['sources']
    with pytest.raises(ValueError):
        overlay.merge_sources(pub, {'sources': [{'id': 'clip-a'}]})


def test_source_root_order(tmp_path):
    media, ov = tmp_path / 'media', tmp_path / 'ov'
    media.mkdir(); ov.mkdir()
    assert overlay.source_root(str(media), str(ov), env={}) is None
    (media / 'source-root.local.json').write_text('{"root": "/local"}')
    assert overlay.source_root(str(media), str(ov), env={}) == '/local'
    (ov / 'source-root.json').write_text('{"root": "/overlay"}')
    assert overlay.source_root(str(media), str(ov), env={}) == '/overlay'
    assert overlay.source_root(str(media), str(ov), env={'GGXR_SOURCE_ROOT': '/env'}) == '/env'


def test_flavor_paths_split_between_tree_and_overlay():
    sp, rp = overlay.flavor_state_path('private', '/m', '/o')
    assert sp.replace('\\', '/').startswith('/o/') and rp.replace('\\', '/').startswith('/o/')
    sp, rp = overlay.flavor_state_path('public', '/m', '/o')
    assert sp.replace('\\', '/').startswith('/m/') and rp.replace('\\', '/').startswith('/m/')
    assert overlay.ledger_path('private', '/m', '/o').replace('\\', '/') == '/o/LICENSES.json'


def test_music_source_with_pack_private_is_local_only(bpm, tmp_path, monkeypatch):
    """A music source in the overlay with pack=private (licence unknown) is never shared and never reaches the public flavour."""
    f = tmp_path / 'trk.mp3'
    f.write_bytes(b'x')
    pub = dict(id='music-pub', path='pub.mp3', pack='both', kind='audio', mode='music', group='music', title='Pub', license='owned-by-Kenzo', attribution='by Kenzo', source='owned-by-Kenzo')
    loc = dict(id='music-loc', path='trk.mp3', pack='private', kind='audio', mode='music', group='music', title='Loc', license='unknown', attribution='unknown licence', source='unknown')
    (tmp_path / 'pub.mp3').write_bytes(b'y')
    doc = dict(sources=[pub, loc], pathOverrides={})
    monkeypatch.setattr(bpm.overlay, 'load_sources', lambda: doc)
    monkeypatch.setattr(bpm.overlay, 'source_root', lambda: str(tmp_path))
    monkeypatch.setattr(bpm.overlay, 'source_path', lambda d, r, s: str(tmp_path / s['path']))
    for flavor, ids in (('public', {'music-pub'}), ('private', {'music-pub', 'music-loc'})):
        items, _ = bpm.collect(flavor, ['music-'])
        got = {i['id']: i for i in items if i['id'].startswith('music-')}
        assert set(got) == ids
    loc_item = got['music-loc']
    assert loc_item['pack'] == 'private' and loc_item['shared'] is False and loc_item['licenseId'] == 'unknown'
    assert got['music-pub']['pack'] == 'both' and got['music-pub']['shared'] is True
    e = bpm.ledger_entry(loc_item, 'ab' * 32, 'private')
    assert e['license'] == 'unknown' and e['source'] == 'unknown' and e['sourceId'] == 'music-loc'
