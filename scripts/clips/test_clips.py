"""Synthetic clip regressions (python3 -B -m unittest discover -s scripts/clips)."""
import fcntl
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
import warnings
from contextlib import contextmanager, redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image

from review_io import review_lock


def load_clip_tools(root, *, autopublish=False):
    """Load fresh CLI settings for a temporary media root."""
    (root / 'index').mkdir()
    spec = spec_from_file_location('clips', Path(__file__).with_name('clips.py'))
    module = module_from_spec(spec)
    with patch.dict(os.environ, ANGELOOCANA_MEDIA=str(root), REVIEW_AUTOPUBLISH='1' if autopublish else '0'):
        spec.loader.exec_module(module)
    return module


class ClipLinkTest(unittest.TestCase):
    def fixtures(self, videos, posts, *, autopublish=False):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.clips = load_clip_tools(root, autopublish=autopublish)
        self.public = root / 'app' / 'content' / 'clips.json'
        self.public.parent.mkdir(parents=True)
        self.queue = root / 'work' / 'review-queue.json'
        self.enterContext(patch.multiple(self.clips, REPO=str(root), CLIPS_JSON=str(self.public)))
        items = [{'id': name, 'src': f'{name}.mp4', 'ts': ts, 'source': source} for name, ts, source in videos]
        (root / 'index' / 'items.json').write_text(json.dumps(items), encoding='utf-8')
        (root / 'index' / 'ig-posts.json').write_text(json.dumps([
            {'kind': kind, 'code': code, 'ts': ts} for kind, code, ts in posts
        ]), encoding='utf-8')
        return {it['id']: {'id': self.clips.clip_id(it)} for it in items}

    def test_only_matches_within_an_hour_and_leaves_unmatched_links_alone(self):
        clips = self.fixtures([
            ('inside', 6401, 'Instagram posts'),
            ('edge', 13600, 'Instagram posts'),
            ('outside', 6399, 'Instagram posts'),
            ('story', 10000, 'Instagram stories'),
        ], [('p', 'WithinHour', 10000)])
        clips['edge']['ig'] = '/p/Previous/'
        self.public.write_text(json.dumps(list(clips.values())), encoding='utf-8')

        with warnings.catch_warnings(record=True, action='always', category=ResourceWarning) as seen:
            self.clips.links()
        self.assertEqual([str(w.message) for w in seen if issubclass(w.category, ResourceWarning)], [])

        clips['inside']['ig'] = '/p/WithinHour/'
        self.assertEqual(json.loads(self.public.read_bytes()), list(clips.values()))
        self.assertFalse(self.queue.exists())

    def test_closest_pair_wins_and_only_posts_can_link_multiple_videos(self):
        clips = self.fixtures([
            ('farther-reel', 10060, 'Instagram reels'),
            ('closer-reel', 10010, 'Instagram reels'),
            ('first-post-video', 20100, 'Instagram posts'),
            ('second-post-video', 20110, 'Instagram posts'),
        ], [('reel', 'OneVideo', 10000), ('p', 'FartherPost', 20000), ('p', 'SharedPost', 20100)])
        self.public.write_text(json.dumps(list(clips.values())), encoding='utf-8')

        self.clips.links()

        clips['closer-reel']['ig'] = '/reel/OneVideo/'
        clips['first-post-video']['ig'] = clips['second-post-video']['ig'] = '/p/SharedPost/'
        self.assertEqual(json.loads(self.public.read_bytes()), list(clips.values()))

    def test_autopublish_writes_links_to_the_private_queue_not_clips_json(self):
        clips = self.fixtures([('video', 10000, 'Instagram reels')], [('reel', 'Queued', 10000)], autopublish=True)
        before = json.dumps(list(clips.values())).encode()
        self.public.write_bytes(before)

        # Supply a synthetic HEAD snapshot for the first private revision.
        with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, stdout=before)):
            self.clips.links()

        self.assertEqual(self.public.read_bytes(), before)
        queue = json.loads(self.queue.read_bytes())
        self.assertEqual(queue['base'], json.loads(before))
        clips['video']['ig'] = '/reel/Queued/'
        self.assertEqual(queue['clips'], list(clips.values()))


class ClipCutTest(unittest.TestCase):
    def fixtures(self, *, autopublish=False, source='Phone', **fields):
        self.root = root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.clips = load_clip_tools(root, autopublish=autopublish)
        self.public = root / 'app' / 'content' / 'clips.json'
        self.public.parent.mkdir(parents=True)
        self.before = b'[]\n'
        self.public.write_bytes(self.before)
        self.enterContext(patch.multiple(self.clips, REPO=str(root), CLIPS_JSON=str(self.public)))
        self.item = {'id': 'v900', 'src': 'source.mp4', 'path': 'source.mp4', 'source': source, **fields}
        self.cid = self.clips.clip_id(self.item)
        (root / 'index' / 'items.json').write_text(json.dumps([self.item]), encoding='utf-8')

    def video(self):
        self.clips.ffmpeg('-f', 'lavfi', '-i', 'color=blue:s=36x64:r=30:d=1',
                          '-c:v', 'libx264', str(self.root / self.item['path']))

    def assert_no_cut(self):
        self.assertEqual(self.public.read_bytes(), self.before)
        for path in (self.clips.OUT, self.clips.RECIPES, self.clips.REVIEW_QUEUE):
            self.assertFalse(Path(path).exists(), path)

    def test_new_cut_requires_category_and_each_caption_before_rendering(self):
        self.fixtures()
        for missing in ('cat', 'en', 'pt'):
            args = {'cat': 'ice', 'en': 'Cold swim', 'pt': 'Banho gelado'}
            del args[missing]
            with self.subTest(missing=missing), patch.object(self.clips, 'render_clip') as render:
                with self.assertRaisesRegex(SystemExit, 'pass a category and EN and PT captions'):
                    self.clips.cut('v900', '0.25', **args)
                render.assert_not_called()
                self.assert_no_cut()

    def test_private_intake_refuses_before_rendering(self):
        self.fixtures(privateFor='c12345678')
        with patch.object(self.clips, 'render_clip') as render:
            with self.assertRaisesRegex(self.clips.StaleCut, 'must be previewed and approved'):
                self.clips.cut('v900', '0.25', 'ice', 'Cold swim', 'Banho gelado')
        render.assert_not_called()
        self.assert_no_cut()

    def test_new_cut_registers_and_promotes_in_manual_and_autopublish_modes(self):
        for autopublish, source in ((False, 'Phone'), (True, 'Instagram · reel')):
            with self.subTest(autopublish=autopublish):
                self.fixtures(autopublish=autopublish, source=source)
                self.video()
                queue = Path(self.clips.REVIEW_QUEUE)
                if autopublish:
                    # The first queue revision reads its base from HEAD. Give it a synthetic checkout.
                    git = ['git', '-C', str(self.root)]
                    subprocess.run([*git, 'init', '-q', '--template='], check=True)
                    subprocess.run([*git, 'add', '--force', 'app/content/clips.json'], check=True)
                    subprocess.run([*git, '-c', 'user.name=Clip test', '-c', 'user.email=clips@example.test',
                                    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false',
                                    'commit', '-qm', 'Synthetic catalogue'], check=True)

                self.clips.cut('v900', '0.25', 'ice', 'Cold swim', 'Banho gelado', length='0.25')

                expected = {'id': self.cid, 'cat': 'ice', 'label': {'en': 'Cold swim', 'pt': 'Banho gelado'},
                            'star': 0, 'score': 3, 'rejected': False, 'source': 'phone'}
                if autopublish:
                    expected.update(source='instagram', igKind='reel')
                    self.assertEqual(self.public.read_bytes(), self.before)
                    queued = json.loads(queue.read_bytes())
                    self.assertEqual(queued['base'], [])
                    registered = queued['clips']
                else:
                    self.assertFalse(queue.exists())
                    registered = json.loads(self.public.read_bytes())
                self.assertEqual(registered, [expected])
                self.assertIs(registered[0]['rejected'], False)
                self.assertEqual(json.loads(Path(self.clips.RECIPES).read_bytes()),
                                 {'clips': {self.cid: [['vid', 'source.mp4', 0.25, 0.25, 0.5]]}})
                for ext in ('mp4', 'jpg'):
                    self.assertGreater((Path(self.clips.OUT) / f'{self.cid}.{ext}').stat().st_size, 0)

    def test_recut_without_captions_keeps_review_fields(self):
        self.fixtures()
        self.video()
        before = json.dumps([{'id': self.cid, 'cat': 'ice', 'label': {'en': 'Cold swim', 'pt': 'Banho gelado'},
                              'star': 1, 'score': 5, 'rejected': True, 'source': 'phone'}]).encode()
        self.public.write_bytes(before)
        self.clips.save_recipe(self.cid, [['vid', 'source.mp4', 0.0, 0.25, 0.5]])

        self.clips.cut('v900', '0.5', length='0.25')

        self.assertEqual(self.public.read_bytes(), before)
        self.assertEqual(self.clips.recipes()[self.cid], [['vid', 'source.mp4', 0.5, 0.25, 0.5]])

    def test_new_cut_preserves_a_review_edit_during_render(self):
        self.fixtures()
        self.video()
        existing = {'id': 'c12345678', 'star': 0}
        self.clips.write_json_atomic(self.public, [existing])
        render = self.clips.render_clip

        @contextmanager
        def interleave(pieces):
            with render(pieces) as staged:
                # A separate review write lands before this cut takes the lock to promote its render.
                with review_lock(self.root):
                    self.clips.write_json_atomic(self.public, [{**existing, 'star': 1}])
                yield staged

        with patch.object(self.clips, 'render_clip', interleave):
            self.clips.cut('v900', '0.25', 'ice', 'Cold swim', 'Banho gelado', length='0.25')

        self.assertEqual({c['id']: c['star'] for c in json.loads(self.public.read_bytes())},
                         {existing['id']: 1, self.cid: 0})


class ClipPieceTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.clips = load_clip_tools(root)

    def test_full_fills_video_defaults_and_normalizes_image_zoom(self):
        full = self.clips.full
        self.assertEqual(full(['vid', 'source.mp4', 0.25, 0.5, 0.4]),
                         ['vid', 'source.mp4', 0.25, 0.5, 0.4, 1.0, 0.5])
        for zoom_in, expected in ((2, 1), (False, 0)):
            with self.subTest(zoom_in=zoom_in):
                self.assertEqual(full(['img', 'still.jpg', 0.25, 0.4, zoom_in]),
                                 ['img', 'still.jpg', 0.25, 0.4, expected])

    def test_joined_merges_only_nearby_pieces_with_the_same_source_and_framing(self):
        joined = self.clips.joined
        first = ['vid', 'source.mp4', 0.25, 0.5, 0.4, 1.0, 0.5]
        next_piece = ['vid', 'source.mp4', 0.75, 0.25, 0.4, 1.0, 0.5]
        for start, length in ((0.75, 0.75), (0.79, 0.79)):
            with self.subTest(start=start):
                self.assertEqual(joined([first, [*next_piece[:2], start, *next_piece[3:]]]),
                                 [['vid', 'source.mp4', 0.25, length, 0.4, 1.0, 0.5]])

        for field, value in ((1, 'other.mp4'), (2, 0.85), (4, 0.6), (5, 1.5), (6, 0.3)):
            with self.subTest(field=field, value=value):
                separate = next_piece.copy()
                separate[field] = value
                self.assertEqual(joined([first, separate]), [first, separate])

        photo = ['img', 'still.jpg', 0.25, 0.4, 1]
        self.assertEqual(joined([first, photo, photo, next_piece]), [first, photo, photo, next_piece])

    def test_source_stays_inside_the_media_folder_and_the_export_media(self):
        media = Path(self.clips.MEDIA)
        config = media / 'index' / 'config.json'
        config.write_text(json.dumps({'instagram_export': str(media.parent / 'export')}), encoding='utf-8')
        self.assertEqual(self.clips.source('ig:reels/x.mp4'), str(media.parent / 'export' / 'media' / 'reels' / 'x.mp4'))
        self.assertEqual(self.clips.source('phone.mp4'), str(media / 'phone.mp4'))
        self.assertEqual(self.clips.source('/elsewhere.mp4'), '/elsewhere.mp4')
        for path in ('ig:../../secret', 'ig:reels/../../../secret', '../outside.mp4', 'sub/../../outside.mp4'):
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.clips.source(path)
        config.write_text('{}', encoding='utf-8')
        with self.assertRaises(ValueError):
            self.clips.source('ig:reels/x.mp4')


class ClipMomentsTest(unittest.TestCase):
    fps = 6

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.clips = load_clip_tools(self.root)

    def register(self, vid, dur):
        item = {'id': vid, 'path': f'{vid}.mp4', 'dur': dur}
        (self.root / 'index' / 'items.json').write_text(json.dumps([item]), encoding='utf-8')
        return self.clips.items()[vid]

    def video(self, vid, *shots):
        item = self.register(vid, sum(dur for _, dur in shots))
        inputs = []
        for color, dur in shots:
            inputs.extend(['-f', 'lavfi', '-i', f'color=c={color}:s=32x64:r={self.fps}:d={dur}'])
        self.clips.ffmpeg(*inputs, '-filter_complex', f'concat=n={len(shots)}:v=1:a=0',
                          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(self.root / item['path']))
        return item

    def assert_shot_starts(self, moments, expected):
        starts = [m['s'] for m in moments if m['shot']]
        self.assertEqual(len(starts), len(expected), f'Shot starts: {starts}')
        for start, cut in zip(starts, expected):
            self.assertAlmostEqual(start, cut, delta=1 / self.fps)

    def test_hard_cuts_partition_video_and_write_moments_and_sheet(self):
        # The last shot spans enough moments for the sheet to wrap to a second row.
        item = self.video('v900', ('red', 3), ('blue', 4), ('yellow', 20))
        self.clips.find_moments(item)

        output = self.root / 'work' / 'moments'
        self.assertEqual({p.name for p in output.iterdir()}, {'v900.json', 'v900.jpg'})
        self.assertFalse((self.root / 'media').exists())
        data = json.loads((output / 'v900.json').read_bytes())
        self.assertEqual((data['version'], data['id'], data['dur']),
                         (self.clips.MOMENTS_VERSION, item['id'], item['dur']))
        moments = data['moments']
        self.assert_shot_starts(moments, [0, 3, 7])
        self.assertEqual([m['s'] for m in moments], [0, *(m['e'] for m in moments[:-1])])
        self.assertEqual(moments[-1]['e'], item['dur'])
        # Cuts can leave shorter pieces where a shot must divide into equal moments.
        lengths = [round(m['e'] - m['s'], 2) for m in moments]
        self.assertTrue(all(abs(d - 2.5) <= 0.6 for d in lengths), f'Moment lengths: {lengths}')

        w, h, cols = data['w'], data['h'], data['cols']
        self.assertEqual(h, 2 * w)  # The thumbnail keeps the source aspect ratio.
        self.assertEqual(cols, 10)  # The cut editor lays out the sheet in ten columns.
        rows = (len(moments) + cols - 1) // cols
        self.assertGreater(rows, 1)
        with Image.open(output / 'v900.jpg') as sheet:
            self.assertEqual(sheet.format, 'JPEG')
            self.assertEqual(sheet.size, (cols * w, rows * h))

    def test_short_flash_joins_preceding_shot(self):
        item = self.video('v901', ('red', 3), ('white', 0.5), ('blue', 3))
        moments = self.clips.find_moments(item)['moments']
        self.assert_shot_starts(moments, [0, 3.5])
        before, after = next((prev, m) for prev, m in zip(moments, moments[1:]) if m['shot'])
        self.assertLess(before['s'], 3.0)
        self.assertEqual(before['e'], after['s'])

    def test_source_without_video_frames_raises_without_writing_moments(self):
        item = self.register('v902', 0.2)
        self.clips.ffmpeg('-f', 'lavfi', '-i', 'anullsrc=r=8000', '-t', '0.2', str(self.root / item['path']))
        with self.assertRaises(subprocess.CalledProcessError):
            self.clips.find_moments(item)
        self.assertFalse((self.root / 'work').exists())


class ClipRecipeTest(unittest.TestCase):
    start = 5.0
    length = 2.0
    fps = 30

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.clips = load_clip_tools(self.root)
        self.item = self.video('v900', 'testsrc2')
        self.src = self.clips.source(self.item['path'])
        self.clip = self.clip_path(self.item)
        with self.clips.render_clip([['vid', self.item['path'], self.start, self.length, 0.5]]) as (mp4, _):
            Path(mp4).rename(self.clip)

    def video(self, vid, pattern):
        path = f'{vid}.mp4'
        self.clips.ffmpeg('-f', 'lavfi', '-i', f'{pattern}=size=128x96:rate={self.fps}', '-t', '12',
                          '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', str(self.root / path))
        return {'id': vid, 'path': path, 'src': path}

    def clip_path(self, item):
        return Path(self.clips.OUT) / f'{self.clips.clip_id(item)}.mp4'

    def test_match_with_no_hint_a_near_hint_and_a_far_hint(self):
        for hint, searches in [(None, [()]), (5.5, [(2.5, 7.5)]), (11, [(8.0, 7.5), ()])]:
            with self.subTest(hint=hint), patch.object(self.clips, 'gray_frames', wraps=self.clips.gray_frames) as decode:
                start, error = self.clips.match_start(np, str(self.clip), self.src, hint)
                self.assertAlmostEqual(start, self.start, delta=1 / self.fps)
                self.assertLess(error, 4)
                self.assertEqual([call.args[2:] for call in decode.call_args_list if call.args[1] == self.src], searches)

    def test_find_recipes_writes_only_the_new_match_under_the_review_lock(self):
        other = self.video('v901', 'testsrc')
        self.clip_path(other).write_bytes(self.clip.read_bytes())  # This clip is not from its registered source.
        kept = {'id': 'v902', 'src': 'kept.mp4', 'path': 'kept.mp4'}
        matched_id, wrong_id, kept_id = map(self.clips.clip_id, (self.item, other, kept))
        index = self.root / 'index'
        (index / 'items.json').write_text(json.dumps([self.item, other, kept]), encoding='utf-8')
        catalogue = self.root / 'clips.json'
        entries = json.dumps([{'id': cid} for cid in (matched_id, wrong_id, kept_id)])
        catalogue.write_text(entries, encoding='utf-8')
        self.enterContext(patch.multiple(self.clips, REPO=str(self.root), CLIPS_JSON=str(catalogue)))
        recipe_path = index / 'montages.json'
        kept_recipe = [['vid', kept['path'], 2.0, 6.0, 0.5]]
        # No MP4 for the existing recipe: attempting to match it would fail.
        recipe_path.write_text(json.dumps({'clips': {kept_id: kept_recipe}}), encoding='utf-8')

        write = self.clips.write_json_atomic

        def write_under_lock(path, data):
            with (self.root / 'work' / 'review-data.lock').open() as lock, self.assertRaises(BlockingIOError):
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.assertEqual(Path(path), recipe_path)
            write(path, data)

        output = io.StringIO()
        with patch.object(self.clips, 'write_json_atomic', side_effect=write_under_lock), redirect_stdout(output):
            self.clips.find_recipes()

        diagnostic = re.search(rf'{wrong_id} \(v901\): no match \(off by (\d+\.\d+)\), skipped', output.getvalue())
        self.assertIsNotNone(diagnostic, output.getvalue())
        self.assertGreater(float(diagnostic[1]), 12)
        recipes = json.loads(recipe_path.read_bytes())['clips']
        self.assertEqual(set(recipes), {matched_id, kept_id})
        self.assertEqual(recipes[kept_id], kept_recipe)
        (kind, path, start, length, cx), = recipes[matched_id]
        self.assertEqual((kind, path, length, cx), ('vid', self.item['path'], self.length, 0.5))
        self.assertAlmostEqual(start, self.start, delta=1 / self.fps)
        self.assertEqual(catalogue.read_text(encoding='utf-8'), entries)


class ClipRenderTest(unittest.TestCase):
    def test_short_clip_and_failed_poster_keeps_previous_pair(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        clips = load_clip_tools(root)
        out = Path(clips.OUT)
        clip = 'short'
        mp4, jpg = out / 'short.mp4', out / 'short.jpg'
        clips.ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=96x160:rate=30', '-t', '1', str(root / 'source.mp4'))
        clips.save_recipe(clip, [['vid', 'source.mp4', 0, 0.3, 0.5]])
        clips.build(clip)
        for path in (mp4, jpg):
            self.assertGreater(path.stat().st_size, 0)
            clips.ffmpeg('-xerror', '-i', str(path), '-f', 'null', '-')
        before = (mp4.read_bytes(), jpg.read_bytes())

        # ffmpeg has produced the replacement video, but poster generation then fails.
        with patch.object(clips, 'poster', side_effect=RuntimeError('poster failed')):
            with self.assertRaisesRegex(RuntimeError, 'poster failed'):
                clips.build(clip)
        self.assertEqual((mp4.read_bytes(), jpg.read_bytes()), before)
        self.assertEqual(set(out.iterdir()), {mp4, jpg})

    def test_rendered_clip_drops_source_metadata_audio_and_chapters(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        clips = load_clip_tools(root)
        meta = root / 'meta.txt'
        meta.write_text(';FFMETADATA1\nlocation=+12.3456+012.3456/\ncomment=private source note\n'
                        '[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=500\ntitle=Secret chapter\n', encoding='utf-8')
        source = root / 'source.mp4'
        clips.ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=96x160:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440',
                     '-i', str(meta), '-map', '0:v', '-map', '1:a', '-map_metadata', '2', '-map_chapters', '2', '-t', '1',
                     '-movflags', '+use_metadata_tags', str(source))

        def probe(path):
            out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format_tags:stream=codec_type:stream_tags:chapter',
                                  '-of', 'json', str(path)], check=True, capture_output=True, text=True).stdout
            info = json.loads(out)
            tags = [info.get('format', {}).get('tags', {}), *(s.get('tags', {}) for s in info['streams'])]
            return info, ' '.join(f'{k}={v}' for t in tags for k, v in t.items())

        # The fixture really carries what the render must drop.
        info, tags = probe(source)
        self.assertIn('audio', [s['codec_type'] for s in info['streams']])
        self.assertTrue(info['chapters'])
        self.assertIn('+12.3456', tags)
        self.assertIn('private source note', tags)

        with clips.render_clip([['vid', 'source.mp4', 0, 0.6, 0.5]]) as (mp4, jpg):
            info, tags = probe(mp4)
            self.assertEqual([s['codec_type'] for s in info['streams']], ['video'])
            self.assertEqual(info.get('chapters'), [])
            self.assertNotIn('location', tags)
            self.assertNotIn('+12.3456', tags)
            self.assertNotIn('comment', tags)
            self.assertNotIn('private source note', tags)
            self.assertNotIn('Secret chapter', tags)
            _, poster_tags = probe(jpg)
            self.assertNotIn('private source note', poster_tags)

    def test_next_lock_recovers_pair_after_interrupted_promotion_and_recovery(self):
        child = '''
import os
import sys
from pathlib import Path
from unittest.mock import patch
from review_io import promote_clip, review_lock

root, phase = Path(sys.argv[1]), sys.argv[2]
out = root / 'media' / 'clips'
mp4, jpg = out / 'clip.mp4', out / 'clip.jpg'
replace = os.replace

def exit_after_mp4(source, destination):
    replace(source, destination)
    if Path(destination) == mp4:
        os._exit(71)

if phase == 'promote':
    with review_lock(root), patch('os.replace', exit_after_mp4):
        promote_clip(root, 'clip', root / 'next.mp4', root / 'next.jpg')
elif phase == 'recover':
    with patch('os.replace', exit_after_mp4), review_lock(root):
        raise AssertionError('Interrupted recovery should not grant the lock')
else:
    with review_lock(root):
        assert mp4.read_bytes() == b'old-video'
        assert jpg.read_bytes() == b'old-poster'
'''
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            out = root / 'media' / 'clips'
            out.mkdir(parents=True)
            mp4, jpg = out / 'clip.mp4', out / 'clip.jpg'
            journal = out / '.review-promotion'
            mp4.write_bytes(b'old-video')
            jpg.write_bytes(b'old-poster')
            (root / 'next.mp4').write_bytes(b'next-video')
            (root / 'next.jpg').write_bytes(b'next-poster')

            def run(phase, status):
                result = subprocess.run([sys.executable, '-B', '-c', child, tmp, phase],
                                        cwd=Path(__file__).resolve().parent, capture_output=True, timeout=10)
                self.assertEqual(result.returncode, status, result.stderr.decode())

            run('promote', 71)
            self.assertEqual((mp4.read_bytes(), jpg.read_bytes()), (b'next-video', b'old-poster'))
            self.assertTrue(journal.is_dir())
            run('recover', 71)
            self.assertTrue(journal.is_dir())
            run('snapshot', 0)
            self.assertFalse(journal.exists())

    def test_rebuild_rolls_back_pair_and_metadata_together(self):
        job = '''
import os
import sys
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch
import clips
import review_io

phase = sys.argv[1]
queue = Path(clips.REVIEW_QUEUE)
kill_at = queue if clips.AUTOPUBLISH else Path(clips.RECIPES)
replace = os.replace
sync = review_io._sync_path

@contextmanager
def render(pieces):
    yield Path(clips.MEDIA) / 'next.mp4', Path(clips.MEDIA) / 'next.jpg'

def before_replace(source, destination):
    if phase == 'kill' and Path(destination) == kill_at:
        os._exit(71)
    replace(source, destination)

def before_sync(path):
    if phase == 'sync' and path == queue:
        assert clips.read_json(queue, None)['revision'] != 'previous'
        raise OSError('queue sync failed')
    sync(path)

with patch.object(clips, 'render_clip', render), patch('os.replace', before_replace), patch.object(review_io, '_sync_path', before_sync):
    try:
        clips.rebuild('clip')
    except OSError as error:
        if str(error) != 'queue sync failed':
            raise
        sys.exit(72)
'''
        for autopublish in (True, False):
            with self.subTest(autopublish=autopublish), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                out = root / 'media' / 'clips'
                out.mkdir(parents=True)
                (root / 'work').mkdir()
                (root / 'index').mkdir()
                mp4, jpg = out / 'clip.mp4', out / 'clip.jpg'
                recipe, drafts, checks = (root / 'index' / name for name in
                                          ('montages.json', 'cut-drafts.json', 'cut-checks.json'))
                queue = root / 'work' / 'review-queue.json'
                before = {
                    mp4: b'old-video', jpg: b'old-poster', recipe: b'{"clips":{"clip":[]}}',
                    drafts: b'{"clip":[["vid","source.mp4",0.2,0.3,0.5]]}',
                    checks: b'{"clip":{"state":"kept"}}',
                }
                env = dict(os.environ, ANGELOOCANA_MEDIA=tmp)
                if autopublish:
                    before[queue] = b'{"revision":"previous","base":[],"clips":[],"changedAt":1}'
                    env['REVIEW_AUTOPUBLISH'] = '1'
                else:
                    env.pop('REVIEW_AUTOPUBLISH', None)
                for path, data in before.items():
                    path.write_bytes(data)

                def run(phase, status):
                    (root / 'next.mp4').write_bytes(b'next-video')
                    (root / 'next.jpg').write_bytes(b'next-poster')
                    result = subprocess.run([sys.executable, '-B', '-c', job, phase],
                                            cwd=Path(__file__).resolve().parent, capture_output=True, timeout=10,
                                            env=env)
                    self.assertEqual(result.returncode, status, result.stderr.decode())

                run('kill', 71)
                self.assertEqual((mp4.read_bytes(), jpg.read_bytes()), (b'next-video', b'next-poster'))
                if autopublish:
                    self.assertEqual(json.loads(drafts.read_bytes()), {})
                    self.assertEqual(queue.read_bytes(), before[queue])
                else:
                    self.assertEqual(recipe.read_bytes(), before[recipe])
                with review_lock(root):
                    self.assertEqual({path: path.read_bytes() for path in before}, before)

                if autopublish:
                    run('sync', 72)
                    self.assertEqual({path: path.read_bytes() for path in before}, before)
                    self.assertFalse((out / '.review-promotion').exists())

                run('commit', 0)
                self.assertEqual((mp4.read_bytes(), jpg.read_bytes()), (b'next-video', b'next-poster'))
                self.assertEqual(json.loads(drafts.read_bytes()), {})
                self.assertEqual(json.loads(checks.read_bytes())['clip']['state'], 'edited')
                self.assertEqual(json.loads(recipe.read_bytes())['clips']['clip'], json.loads(before[drafts])['clip'])
                if autopublish:
                    self.assertNotEqual(json.loads(queue.read_bytes())['revision'], 'previous')
                else:
                    self.assertFalse(queue.exists())


class CutRebuildTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.clips = clips = load_clip_tools(root)
        self.out = Path(clips.OUT)
        self.recipe = Path(clips.RECIPES)
        self.drafts = Path(clips.DRAFTS)
        self.checks = Path(clips.CHECKS)
        clips.ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=96x160:rate=30', '-t', '1', str(root / 'source.mp4'))
        self.base = [['vid', 'source.mp4', 0, 0.3, 0.5]]
        self.draft = [['vid', 'source.mp4', 0.2, 0.3, 0.5]]
        self.new = [['vid', 'source.mp4', 0.4, 0.3, 0.5]]
        clips.save_recipe('clip', self.base)
        clips.write_json_atomic(self.drafts, {'clip': self.draft})
        clips.write_json_atomic(self.checks, {'clip': {'state': 'kept', 'at': '2026-01-01T00:00:00Z'}})
        clips.build('clip')

    def snapshot(self):
        files = [self.out / 'clip.mp4', self.out / 'clip.jpg', self.recipe, self.drafts, self.checks]
        return tuple(path.read_bytes() for path in files)

    def test_web_rebuild_refuses_inputs_replaced_before_read(self):
        clips = self.clips
        expected = json.dumps({'draft': self.draft, 'recipe': self.base})
        for changed in ('draft', 'recipe'):
            with self.subTest(changed=changed):
                with clips.review_lock(clips.MEDIA):
                    clips.save_recipe('clip', self.new if changed == 'recipe' else self.base)
                    clips.write_json_atomic(self.drafts, {'clip': self.new if changed == 'draft' else self.draft})
                before = self.snapshot()
                with patch('sys.stdin', io.StringIO(expected)), patch.object(clips, 'render_clip') as render:
                    with self.assertRaisesRegex(clips.StaleCut, 'cut changed;.*rebuild again'):
                        clips.rebuild_expected('clip')
                    render.assert_not_called()
                self.assertEqual(self.snapshot(), before)

    def test_slow_cli_rebuild_cannot_overwrite_newer_edit(self):
        clips = self.clips
        render = clips.render_clip
        before_first = self.snapshot()
        newer = None

        @contextmanager
        def interleave(pieces):
            nonlocal newer
            self.assertEqual(pieces, self.draft)
            with render(pieces) as staged:
                # A later rebuild finishes while the first job is still rendering (outside the flock).
                with clips.review_lock(clips.MEDIA):
                    clips.write_json_atomic(self.drafts, {'clip': self.new})
                with patch.object(clips, 'render_clip', render):
                    clips.rebuild('clip')
                newer = self.snapshot()
                yield staged

        with patch.object(clips, 'render_clip', interleave):
            with self.assertRaisesRegex(clips.StaleCut, 'cut changed;.*rebuild again'):
                clips.rebuild()
        self.assertEqual(self.snapshot(), newer)
        self.assertNotEqual(newer[:2], before_first[:2])
        self.assertEqual(clips.recipes()['clip'], self.new)
        self.assertEqual(clips.read_json(self.drafts, {}), {})
        self.assertEqual(clips.read_json(self.checks, {})['clip']['state'], 'edited')
        self.assertEqual({p.name for p in self.out.iterdir()}, {'clip.mp4', 'clip.jpg'})

    def assert_new_recipe_wins(self, build, error, message):
        clips = self.clips
        render = clips.render_clip
        newer = None

        @contextmanager
        def interleave(pieces):
            nonlocal newer
            with render(pieces) as staged:
                # Finish the newer build while the older pair is staged but not yet promoted.
                with clips.review_lock(clips.MEDIA):
                    clips.save_recipe('clip', self.new)
                with patch.object(clips, 'render_clip', render):
                    clips.build('clip')
                newer = self.snapshot()
                yield staged

        with patch.object(clips, 'render_clip', interleave):
            with self.assertRaisesRegex(error, message):
                build()
        self.assertEqual(self.snapshot(), newer)
        return newer

    def test_slow_manual_build_cannot_overwrite_newer_recipe(self):
        clips = self.clips
        root = Path(clips.MEDIA)
        paths = set(root.rglob('*'))
        before = self.snapshot()

        newer = self.assert_new_recipe_wins(lambda: clips.build('clip'), RuntimeError,
                                            'recipe changed while rendering; rebuild again')

        for kind, old, new in zip(('MP4', 'poster'), before[:2], newer[:2]):
            with self.subTest(kind=kind):
                self.assertNotEqual(old, new)
        self.assertEqual(clips.recipes()['clip'], self.new)
        self.assertEqual(newer[3:], before[3:])  # Both builds leave the draft and checks alone.
        self.assertEqual(set(root.rglob('*')), paths)

    def test_web_rebuild_preserves_draft_when_only_recipe_changes_during_render(self):
        clips = self.clips
        expected = json.dumps({'draft': self.draft, 'recipe': self.base})
        with patch('sys.stdin', io.StringIO(expected)):
            self.assert_new_recipe_wins(lambda: clips.rebuild_expected('clip'), clips.StaleCut,
                                        'cut changed;.*rebuild again')
        self.assertEqual(clips.read_json(self.drafts, {}), {'clip': self.draft})
