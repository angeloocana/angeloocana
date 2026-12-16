"""Subprocess contracts for the clip tools."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageColor

from test_clips import load_clip_tools

SCRIPT = Path(__file__).resolve().with_name('clips.py')


class ClipCliTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.clips = load_clip_tools(self.root)

    def run_clips(self, *args, stdin=None):
        return subprocess.run(
            [sys.executable, '-I', str(SCRIPT), *args], input=stdin, capture_output=True, text=True,
            env={**os.environ, 'ANGELOOCANA_MEDIA': str(self.root), 'REVIEW_AUTOPUBLISH': '0'}, timeout=20,
        )

    def make_source(self):
        self.clips.ffmpeg('-f', 'lavfi', '-i', 'color=blue:s=36x64:r=30:d=1',
                          str(self.root / 'source.mp4'), timeout=10)

    def save_cut(self):
        recipe = [['vid', 'source.mp4', 0, 0.2, 0.5]]
        draft = [['vid', 'source.mp4', 0.2, 0.2, 0.5]]
        self.clips.save_recipe('h-test', recipe)
        self.clips.write_json_atomic(self.clips.DRAFTS, {'h-test': draft})
        return {'recipe': recipe, 'draft': draft}

    def test_unknown_command_prints_usage(self):
        result = self.run_clips('not-a-command')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('python3 scripts/clips/clips.py rebuild', result.stdout + result.stderr)

    def test_rebuild_expected_exits_three_without_echoing_stale_input(self):
        expected = self.save_cut()
        private_path = '/private/synthetic-camera-roll/do-not-echo.mp4'
        expected['draft'][0][1] = private_path

        result = self.run_clips('rebuild-expected', 'h-test', stdin=json.dumps(expected))

        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertNotIn(private_path, result.stdout)
        self.assertNotIn(private_path, result.stderr)

    def test_rebuild_expected_exits_zero_when_inputs_match(self):
        self.make_source()
        expected = self.save_cut()

        result = self.run_clips('rebuild-expected', 'h-test', stdin=json.dumps(expected))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.clips.recipes()['h-test'], expected['draft'])
        for ext in ('mp4', 'jpg'):
            self.assertGreater((Path(self.clips.OUT) / f'h-test.{ext}').stat().st_size, 0)

    def test_sheet_samples_default_and_explicit_windows(self):
        # Seconds 3 through 9 have three two-second bands, one per explicit sample.
        shots = [('red', 3), ('blue', 2), ('yellow', 2), ('lime', 2),
                 ('magenta', 1), ('cyan', 1), ('white', 2)]
        inputs = []
        for color, seconds in shots:
            inputs.extend(['-f', 'lavfi', '-i', f'color={color}:s=16x32:r=4:d={seconds}'])
        self.clips.ffmpeg(*inputs, '-filter_complex', f'concat=n={len(shots)}:v=1:a=0',
                          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(self.root / 'source.mp4'), timeout=10)
        Path(self.clips.items_path()).write_text(json.dumps([
            {'id': 'v001', 'path': 'source.mp4', 'dur': sum(seconds for _, seconds in shots)},
        ]), encoding='utf-8')

        for args, start, colors in (
            ((), '0', ['red'] * 3 + ['blue'] * 2 + ['yellow'] * 2 + ['lime'] * 2 +
             ['magenta', 'cyan', 'white', 'white']),
            (('3', '6', '2'), '3', ['blue', 'yellow', 'lime']),
        ):
            with self.subTest(args=args):
                result = self.run_clips('sheet', 'v001', *args)
                self.assertEqual(result.returncode, 0, result.stderr)
                output = self.root / 'work' / f'v001_{start}.jpg'
                self.assertEqual(result.stdout.strip(), str(output))
                with Image.open(output) as sheet:
                    self.assertEqual(sheet.format, 'JPEG')
                    # Sample tile centers, away from the padding and compression at the edges.
                    cols = 10
                    rows = (len(colors) + cols - 1) // cols
                    for i, color in enumerate(colors + ['black'] * (rows * cols - len(colors))):
                        row, col = divmod(i, cols)
                        x = (2 * col + 1) * sheet.width // (2 * cols)
                        y = (2 * row + 1) * sheet.height // (2 * rows)
                        rgb = sheet.getpixel((x, y))
                        self.assertLessEqual(max(abs(a - b) for a, b in zip(rgb, ImageColor.getrgb(color))),
                                             30, f'Tile {i + 1}: expected {color}, got {rgb}')

    def test_moments_all_skips_current_unless_forced_and_continues_after_failure(self):
        self.make_source()
        # The unreadable item sorts first, so the stale item proves the batch continues.
        (self.root / 'unreadable.mp4').touch()
        (self.root / 'current.mp4').hardlink_to(self.root / 'source.mp4')
        items = [{'id': vid, 'path': path, 'dur': 1} for vid, path in (
            ('v001', 'unreadable.mp4'), ('v002', 'current.mp4'), ('v003', 'source.mp4'),
        )]
        Path(self.clips.items_path()).write_text(json.dumps(items), encoding='utf-8')
        output = Path(self.clips.MOMENTS)
        output.mkdir(parents=True)
        current, stale = output / 'v002.json', output / 'v003.json'
        version = self.clips.MOMENTS_VERSION
        current.write_text(json.dumps({'version': version}), encoding='utf-8')
        stale.write_text(json.dumps({'version': version - 1}), encoding='utf-8')
        os.utime(current, (1_600_000_000, 1_600_000_000))
        cached_mtime = current.stat().st_mtime_ns

        result = self.run_clips('moments', 'all')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('v001: failed', result.stdout)
        self.assertEqual(current.stat().st_mtime_ns, cached_mtime)
        self.assertEqual(json.loads(stale.read_bytes())['version'], version)

        result = self.run_clips('moments', 'all', 'force')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertGreater(current.stat().st_mtime_ns, cached_mtime)
        self.assertTrue(json.loads(current.read_bytes())['moments'])
