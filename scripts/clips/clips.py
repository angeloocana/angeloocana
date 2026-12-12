"""Tools for the home page's video row. Needs python3 and ffmpeg, plus numpy and Pillow for `moments` and
`recipes`. See scripts/clips/README.md.

    python3 scripts/clips/clips.py sheet v226               contact sheet of a source video, to pick a moment
    python3 scripts/clips/clips.py sheet v226 0 24 1        ...from second 0, 24 seconds long, one frame a second
    python3 scripts/clips/clips.py cut v226 9.8 ice "Butterfly in the ice pool" "Borboleta na piscina de gelo"
    python3 scripts/clips/clips.py build h-wood             rebuild a clip from its recipe (index/montages.json)
    python3 scripts/clips/clips.py rebuild                  rebuild every clip whose cut was changed on /review/cut
    python3 scripts/clips/clips.py rebuild ca94616f1        ...just this one
    python3 scripts/clips/clips.py preview-intake <clipId>  render a staged upload privately (expected cut on stdin)
    python3 scripts/clips/clips.py approve-intake <clipId>  queue the verified pair (revision and public clip on stdin)
    python3 scripts/clips/clips.py moments v226             split a source video into short moments, for /review/cut
    python3 scripts/clips/clips.py moments all              ...every source video (skips the ones already done)
    python3 scripts/clips/clips.py recipes                  find the recipe of clips cut before recipes were kept
    python3 scripts/clips/clips.py links                    match Instagram post links (needs index/ig-posts.json)

Everything reads and writes the shared media folder (~/dev/angeloocana-media or $ANGELOOCANA_MEDIA), never
the repo, except app/content/clips.json. Output has no audio and no metadata (no GPS, no camera info).
"""
import hashlib
import io
import json
import math
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from contextlib import contextmanager

# Keep the CLI from creating an untracked __pycache__ in the checkout.
sys.dont_write_bytecode = True
if __name__ == '__main__' and sys.flags.isolated:
    # Python -I omits the script directory, where the bundled review_io lives.
    sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from review_io import promote_clip, review_lock, write_json_atomic

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MEDIA = os.environ.get('ANGELOOCANA_MEDIA') or os.path.expanduser('~/dev/angeloocana-media')
CLIPS_JSON = os.path.join(REPO, 'app', 'content', 'clips.json')
OUT = os.path.join(MEDIA, 'media', 'clips')
WORK = os.path.join(MEDIA, 'work')
REVIEW_QUEUE = os.path.join(WORK, 'review-queue.json')
AUTOPUBLISH = os.environ.get('REVIEW_AUTOPUBLISH') == '1'
# How every clip is made: {"clips": {clip id: [piece, …]}}. The name is from when only montages had one.
RECIPES = os.path.join(MEDIA, 'index', 'montages.json')
# Cuts changed on /review/cut that have not been rebuilt yet: {clip id: [piece, …]}.
DRAFTS = os.path.join(MEDIA, 'index', 'cut-drafts.json')
# Clips whose cut was checked on /review/cut: {clip id: {"state": "edited" | "kept", "at": time}}.
# A rebuild from a draft marks the clip edited; "Keep this cut" marks it kept.
CHECKS = os.path.join(MEDIA, 'index', 'cut-checks.json')
# Each source video split into short moments (v226.json) and a sheet of their thumbnails (v226.jpg).
# Kept in work/, not media/, so they are never deployed.
MOMENTS = os.path.join(WORK, 'moments')
MOMENTS_VERSION = 1
FPS = 30
SCALE = 'scale=720:1280:force_original_aspect_ratio=increase:flags=lanczos'
# The page shows clips at most ~540px wide, so they go out at 540x960, capped at 700 kbit/s: about 40%
# lighter than 720p at CRF 28, and the same to the eye at card size.
WEB = ['-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-maxrate', '700k', '-bufsize', '1400k',
       '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']


def read_json(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def config():
    return read_json(os.path.join(MEDIA, 'index', 'config.json'), {})


def source(path):
    """Index paths are 'ig:reels/…' (inside the Instagram export) or relative to the media folder."""
    if path.startswith('ig:'):
        export = config().get('instagram_export')
        if not export:
            raise ValueError(f'no instagram_export for {path}')
        return inside(os.path.join(os.path.expanduser(export), 'media'), path[3:])
    return path if os.path.isabs(path) else inside(MEDIA, path)


def inside(root, path):
    """`path` under `root`; refuses one that climbs out."""
    file = os.path.abspath(os.path.join(root, path))
    if not file.startswith(os.path.abspath(root) + os.sep):
        raise ValueError(f'{path} is outside {root}')
    return file


def items_path():
    return os.path.join(MEDIA, 'index', 'items.json')


def items():
    with open(items_path(), encoding='utf-8') as f:
        return {it['id']: it for it in json.load(f)}


def clip_id(item):
    return 'c' + hashlib.sha1(item['src'].encode()).hexdigest()[:8]


def ffmpeg(*args, quiet=False, timeout=None):
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', *args], check=True, timeout=timeout,
                   stderr=subprocess.DEVNULL if quiet else None)


def poster(mp4, jpg, *, quiet=False):
    # Pick a frame near the start, even when the video ends before frame 12.
    ffmpeg('-xerror', '-i', mp4, '-map_metadata', '-1', '-vf', 'thumbnail=13,scale=540:-2', '-frames:v', '1', '-q:v', '4', jpg,
           quiet=quiet)


def load_clips():
    queue = read_json(REVIEW_QUEUE, None) if AUTOPUBLISH else None
    if queue is not None:
        return queue['clips']
    with open(CLIPS_JSON, encoding='utf-8') as f:
        return json.load(f)


def next_review_queue(clips=None):
    """Prepare the private revision under the review lock without rewriting the checkout."""
    queue = read_json(REVIEW_QUEUE, None)
    if queue is None:
        base = subprocess.run(['git', 'show', 'HEAD:app/content/clips.json'], cwd=REPO,
                              capture_output=True, check=True).stdout
        queue = {'base': json.loads(base), 'clips': load_clips()}
    if clips is not None:
        queue['clips'] = clips
    queue.update(revision=str(uuid.uuid4()), changedAt=time.time_ns() // 1_000_000)
    return queue


def save_clips(clips):
    if AUTOPUBLISH:
        write_json_atomic(REVIEW_QUEUE, next_review_queue(clips))
    else:
        write_json_atomic(CLIPS_JSON, clips)


def recipes():
    return read_json(RECIPES, {'clips': {}})['clips']


def next_recipes(name, pieces):
    data = read_json(RECIPES, {'clips': {}})
    data['clips'][name] = pieces
    return data


def save_recipe(name, pieces):
    write_json_atomic(RECIPES, next_recipes(name, pieces))


def finish_render(name, staged, updates, clips=None):
    if AUTOPUBLISH:
        updates = {**updates, REVIEW_QUEUE: next_review_queue(clips)}
    mp4 = promote_clip(MEDIA, name, *staged, review_updates=updates)
    if not AUTOPUBLISH and clips is not None:
        save_clips(clips)  # First-time manual cuts register in the checkout, outside the media journal.
    return mp4


def sheet(item_id, start='0', length=None, step=None):
    """A strip of frames, 10 per row, saved in the media folder's work/ (not in the repo)."""
    it = items()[item_id]
    length = float(length or it['dur'])
    step = float(step or max(1, length / 30))
    os.makedirs(WORK, exist_ok=True)
    out = os.path.join(WORK, f'{item_id}_{start}.jpg')
    ffmpeg('-ss', str(start), '-t', str(length), '-i', source(it['path']),
           '-vf', f'fps=1/{step},scale=-2:220,tile=10x{max(1, int(length / step / 10) + 1)}:padding=3', '-frames:v', '1', out)
    print(out)


def cut(item_id, start, cat=None, en=None, pt=None, length='6'):
    """A 6-second 9:16 loop starting at `start` seconds. Adds the clip to clips.json if it is new."""
    it = items()[item_id]
    if it.get('privateFor'):
        raise StaleCut('Intake cuts must be previewed and approved before publishing')
    cid = clip_id(it)

    def is_new(clips):
        new = not any(c['id'] == cid for c in clips)
        if new and not (cat and en and pt):
            sys.exit(f'{cid} is new: pass a category and EN and PT captions')
        return new

    with review_lock(MEDIA):
        is_new(load_clips())
    pieces = [['vid', it['path'], float(start), float(length), 0.5]]
    with render_clip(pieces) as staged, review_lock(MEDIA):
        clips = load_clips()  # Preserve review edits made while ffmpeg was running.
        new = is_new(clips)
        if new:
            source_kind = 'instagram' if it['source'].startswith('Instagram') else 'phone'
            clip = {'id': cid, 'cat': cat, 'label': {'en': en, 'pt': pt}, 'star': 0, 'rejected': False, 'score': 3, 'source': source_kind}
            if source_kind == 'instagram':
                clip['igKind'] = it['source'].split('·')[-1].strip()
            clips.append(clip)
        mp4 = finish_render(cid, staged, {RECIPES: next_recipes(cid, pieces)}, clips if new else None)
    print(mp4)


def full(p):
    """A piece with every field filled in.
    ["vid", path, start, seconds, cx, zoom, cy]: cx/cy place the 9:16 crop (0 = left/top, 1 = right/bottom),
    zoom > 1 crops closer. ["img", path, seconds, cx, zoom_in]: a photo with a slow zoom in (1) or out (0)."""
    if p[0] == 'img':
        return ['img', p[1], float(p[2]), float(p[3]), 1 if p[4] else 0]
    rest = list(p[5:])
    return ['vid', p[1], float(p[2]), float(p[3]), float(p[4]), float(rest[0]) if rest else 1.0, float(rest[1]) if len(rest) > 1 else 0.5]


def joined(pieces):
    """Back-to-back pieces of the same video with the same framing play as one, without a seam."""
    out = []
    for p in map(full, pieces):
        q = out[-1] if out else None
        if q and p[0] == q[0] == 'vid' and p[1] == q[1] and p[4:] == q[4:] and abs(q[2] + q[3] - p[2]) < 0.05:
            q[3] = round(p[2] + p[3] - q[2], 3)
        else:
            out.append(p)
    return out


def upload_input(path):
    return ['-f', 'mov', '-protocol_whitelist', 'file', '-enable_drefs', '0', '-use_absolute_path', '0', '-threads', '2'] if path.startswith('sources/uploads/') else []


@contextmanager
def render_clip(pieces, *, private_dir=None):
    """Crop and join the pieces in one pass; stage a complete pair without the review lock."""
    pieces = joined(pieces)
    inputs, chains = [], []
    for i, p in enumerate(pieces):
        if p[0] == 'img':
            _, path, secs, cx, zoom_in = p
            n = max(1, round(secs * FPS))
            z = f'1+0.07*on/{n}' if zoom_in else f'1.07-0.07*on/{n}'
            inputs += ['-i', source(path)]
            chains.append(f'[{i}:v]scale=1440:2560:force_original_aspect_ratio=increase,crop=1440:2560:(iw-1440)*{cx}:(ih-2560)/2,setsar=1,'
                          f"zoompan=z='{z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={n}:s=720x1280:fps={FPS},setpts=PTS-STARTPTS,format=yuv420p[p{i}]")
        else:
            _, path, start, secs, cx, zoom, cy = p
            pre = f'crop=iw/{zoom}:ih/{zoom}:(iw-iw/{zoom})*{cx}:(ih-ih/{zoom})*{cy},' if zoom != 1 else ''
            inputs += [*upload_input(path), '-ss', f'{start:.3f}', '-t', f'{secs:.3f}', '-i', source(path)]
            chains.append(f'[{i}:v]setpts=PTS-STARTPTS,{pre}{SCALE},crop=720:1280:(iw-720)*{cx}:(ih-1280)/2,setsar=1,fps={FPS},format=yuv420p[p{i}]')
    graph = ';'.join(chains) + ';' + ''.join(f'[p{i}]' for i in range(len(pieces))) + f'concat=n={len(pieces)}:v=1:a=0[out]'
    out = private_dir if private_dir is not None else OUT
    os.makedirs(out, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out, prefix='.render-') as scratch:
        mp4, jpg = os.path.join(scratch, 'clip.mp4'), os.path.join(scratch, 'clip.jpg')
        quiet = private_dir is not None  # ffmpeg diagnostics can name the uploaded original.
        limits = ['-max_alloc', '134217728', '-filter_complex_threads', '2'] if quiet else []
        ffmpeg('-xerror', *limits, *inputs, '-filter_complex', graph + ';[out]scale=540:960:flags=lanczos[web]', '-map', '[web]', '-an',
               '-map_metadata', '-1', '-map_chapters', '-1', *WEB, mp4, quiet=quiet, timeout=120 if quiet else None)
        # Decoding to a poster also rejects video containers that were written without any frames.
        poster(mp4, jpg, quiet=quiet)
        if not all(os.path.isfile(path) and os.path.getsize(path) > 0 for path in (mp4, jpg)):
            raise RuntimeError('Render did not produce a video and poster')
        yield mp4, jpg


def build(name):
    """Render the recorded recipe and promote the finished pair."""
    with review_lock(MEDIA):
        pieces = recipes()[name]
    with render_clip(pieces) as staged, review_lock(MEDIA):
        if recipes().get(name) != pieces:
            raise RuntimeError(f'{name}: recipe changed while rendering; rebuild again')
        return finish_render(name, staged, {})


def montage(name):
    """The old name for `build`."""
    print(build(name))


class StaleCut(RuntimeError):
    pass


def cut_inputs(name, drafts):
    return {'draft': drafts.get(name), 'recipe': recipes().get(name)}


def require_cut(name, expected, actual):
    def identity(value):
        # Compare raw pieces, without filling defaults or joining. JS can re-encode numbers,
        # so 1.0 equals 1, but Python must not also consider true equal to 1.
        if isinstance(value, list):
            return tuple(map(identity, value))
        return type(value) is bool, value

    if any(identity(expected[key]) != identity(actual[key]) for key in ('draft', 'recipe')):
        raise StaleCut(f'{name}: cut changed; review it and rebuild again')


def rebuild_expected(name):
    """The web action supplies its snapshot on stdin; never echo those private inputs."""
    try:
        expected = json.load(sys.stdin)
    except ValueError:
        sys.exit('Invalid expected cut')
    if not isinstance(expected, dict) or expected.keys() != {'draft', 'recipe'}:
        sys.exit('Invalid expected cut')
    rebuild(name, expected=expected)


def pending_intakes():
    return {item['privateFor'] for item in read_json(items_path(), []) if item.get('privateFor')}


def read_intake_request(name, keys):
    data = json.load(sys.stdin)
    if not re.fullmatch(r'c[0-9a-f]{8}', name) or not isinstance(data, dict) or data.keys() != keys:
        raise ValueError('Invalid intake request')
    return data


def intake_file(path):
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        raise StaleCut('Intake source or preview is no longer available') from None
    if not stat.S_ISREG(info.st_mode) or not info.st_size:
        raise StaleCut('Intake source or preview is no longer available')
    return info


def intake_inputs(name, expected, previous_item=None):
    """Under the review lock, match the exact draft and the still-pending catalogue entry."""
    drafts = read_json(DRAFTS, {})
    require_cut(name, expected, cut_inputs(name, drafts))
    catalogue = read_json(items_path(), [])
    matches = [item for item in catalogue if item.get('privateFor') == name]
    if len(matches) != 1:
        raise StaleCut('Intake is no longer pending')
    item = matches[0]
    path = item['path']
    if not re.fullmatch(r'v[0-9]{3,}', item['id']) or not re.fullmatch(r'sources/uploads/[A-Za-z0-9_-]+\.(?:mp4|mov)', path):
        raise ValueError('Invalid intake source')
    info = intake_file(source(path))
    # The original stays put. Bind the receipt to the catalogue row and detect a replaced or edited original.
    fingerprint = json.dumps([item, info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns], sort_keys=True)
    digest = hashlib.sha256(fingerprint.encode()).hexdigest()
    if previous_item is not None and digest != previous_item:
        raise StaleCut('Intake source changed; preview it again')
    draft = expected['draft']
    if not isinstance(draft, list) or not draft or any(
            not isinstance(piece, list) or not 5 <= len(piece) <= 7 or piece[:2] != ['vid', path] for piece in draft):
        raise ValueError('Invalid intake draft')
    return drafts, catalogue, item, digest


def intake_pair_hashes(pair):
    hashes = []
    for path in pair:
        intake_file(path)
        digest = hashlib.sha256()
        with open(path, 'rb') as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b''):
                digest.update(chunk)
        hashes.append(digest.hexdigest())
    return hashes


def preview_intake(name):
    try:
        expected = read_intake_request(name, {'draft', 'recipe'})
        if expected['recipe'] is not None or not isinstance(expected['draft'], list) or not expected['draft']:
            raise ValueError('Invalid expected intake cut')
        with review_lock(MEDIA):
            _, _, _, original = intake_inputs(name, expected)
        directory = os.path.join(WORK, 'intake', name)
        revision = str(uuid.uuid4())
        with render_clip(expected['draft'], private_dir=directory) as staged, review_lock(MEDIA):
            intake_inputs(name, expected, original)
            hashes = intake_pair_hashes(staged)
            # Activate this revision only once both finished files are in place.
            os.rename(os.path.dirname(staged[0]), os.path.join(directory, revision))
            write_json_atomic(os.path.join(directory, 'preview.json'), {
                'revision': revision, 'draft': expected['draft'], 'item': original, 'hashes': hashes,
            })
            for old in os.listdir(directory):
                if old != revision and re.fullmatch(r'[0-9a-f-]{36}', old):
                    shutil.rmtree(os.path.join(directory, old), ignore_errors=True)
    except StaleCut:
        raise
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, subprocess.SubprocessError):
        sys.exit('Intake preview could not be completed')


def approve_intake(name):
    if not AUTOPUBLISH:
        sys.exit('Intake approval requires active review publishing')
    try:
        data = read_intake_request(name, {'revision', 'clip'})
        revision, clip = data['revision'], data['clip']
        if (not isinstance(revision, str) or str(uuid.UUID(revision)) != revision
                or not isinstance(clip, dict) or clip.get('id') != name or clip.get('rejected') is not False):
            raise ValueError('Invalid intake approval')
        # A standalone invocation must enforce the same public schema as the review endpoint.
        subprocess.run(['node', os.path.join(REPO, 'scripts', 'check-intake-clip.ts')],
                       input=json.dumps(clip), text=True, capture_output=True, timeout=10, check=True)
        directory = os.path.join(WORK, 'intake', name)
        with review_lock(MEDIA):
            receipt = read_json(os.path.join(directory, 'preview.json'), {})
            if not isinstance(receipt, dict) or receipt.get('revision') != revision:
                raise StaleCut('Intake preview changed; preview it again')
            draft = receipt['draft']
            if not isinstance(receipt.get('item'), str):
                raise ValueError('Invalid intake receipt')
            drafts, catalogue, item, _ = intake_inputs(name, {'draft': draft, 'recipe': None}, receipt['item'])
            pair = [os.path.join(directory, revision, f'clip.{ext}') for ext in ('mp4', 'jpg')]
            if receipt.get('hashes') != intake_pair_hashes(pair):
                raise StaleCut('Intake preview changed; preview it again')
            queue = next_review_queue()
            if (any(c['id'] == name for c in [*queue['clips'], *queue['base'], *read_json(CLIPS_JSON, [])])
                    or any(os.path.lexists(os.path.join(OUT, f'{name}.{ext}')) for ext in ('mp4', 'jpg'))):
                raise StaleCut('Intake clip already exists')
            del item['privateFor']
            del drafts[name]
            checks = read_json(CHECKS, {})
            checks[name] = {'state': 'edited', 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
            queue['clips'].append(clip)
            os.makedirs(OUT, exist_ok=True)
            # The journal consumes the staged pair. Keep the verified private preview retryable if it rolls back.
            with tempfile.TemporaryDirectory(dir=directory, prefix='.approve-') as scratch:
                staged = [shutil.copyfile(path, os.path.join(scratch, os.path.basename(path))) for path in pair]
                promote_clip(MEDIA, name, *staged, review_updates={
                    RECIPES: next_recipes(name, draft), DRAFTS: drafts, CHECKS: checks,
                    items_path(): catalogue, REVIEW_QUEUE: queue,
                })
            shutil.rmtree(os.path.join(directory, revision), ignore_errors=True)
    except StaleCut:
        raise
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, subprocess.SubprocessError):
        sys.exit('Intake approval could not be completed')


def rebuild(*names, expected=None):
    """Apply the cuts saved on /review/cut: render each one, then make it the clip's recipe."""
    todo = names
    if not todo:
        with review_lock(MEDIA):
            pending = pending_intakes()
            todo = [name for name in read_json(DRAFTS, {}) if name not in pending]
        if not todo:
            print('No changed cuts to rebuild')
    for name in todo:
        with review_lock(MEDIA):
            if name in pending_intakes():
                raise StaleCut('Intake cuts must be previewed and approved before publishing')
            cut = cut_inputs(name, read_json(DRAFTS, {}))
            if expected is not None:
                require_cut(name, expected, cut)
            draft = cut['draft']
            if draft is None and not names:
                continue
            pieces = draft if draft is not None else cut['recipe']
            if pieces is None:
                raise RuntimeError(f'{name}: no recorded cut')
        with render_clip(pieces) as staged, review_lock(MEDIA):
            drafts = read_json(DRAFTS, {})
            require_cut(name, cut, cut_inputs(name, drafts))
            if name in pending_intakes():
                raise StaleCut('Intake cuts must be previewed and approved before publishing')
            updates = {}
            if draft is not None:
                del drafts[name]
                checks = read_json(CHECKS, {})
                checks[name] = {'state': 'edited', 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
                updates = {RECIPES: next_recipes(name, draft), DRAFTS: drafts, CHECKS: checks}
            mp4 = finish_render(name, staged, updates)
        print(mp4, flush=True)


# ---- moments: every source video split into short pieces to choose from on /review/cut ----

THUMB_H = 160
SHEET_COLS = 10


def find_moments(it):
    """Split a video into moments of about 2.5 seconds, cutting at the camera's cuts, with a thumbnail and
    a motion and sharpness score each. Saves work/moments/<id>.json and <id>.jpg."""
    import numpy as np
    from PIL import Image

    src = source(it['path'])
    source_opts = upload_input(it['path'])
    cmd = ['ffmpeg', '-nostdin', '-v', 'error', *source_opts, '-i', src]
    scale = f"scale='min(320,iw)':{THUMB_H}:force_original_aspect_ratio=decrease:force_divisible_by=2" if source_opts else f'scale=-2:{THUMB_H}'
    timeout = 60 if source_opts else None
    first = subprocess.run([*cmd, '-frames:v', '1', '-vf', scale,
                            '-f', 'image2pipe', '-vcodec', 'png', '-'], capture_output=True, check=True, timeout=timeout).stdout
    tw, th = Image.open(io.BytesIO(first)).size
    dur = float(it['dur'])
    rate = min(6.0, (480 if source_opts else 1800) / dur)  # long videos get fewer samples
    limit = ['-frames:v', '480'] if source_opts else []
    raw = subprocess.run([*cmd, '-an', '-vf', f'fps={rate:.4f},scale={tw}:{th}', *limit,
                          '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True, check=True, timeout=timeout).stdout
    frames = np.frombuffer(raw, np.uint8).reshape(-1, th, tw, 3)
    n = len(frames)
    if not n:
        raise RuntimeError(f'{it["id"]}: no frames')

    # how much changes from one frame to the next: in the pixels (motion) and in the colours (cuts)
    small = frames[:, ::4, ::4].mean(axis=3)
    diff = np.zeros(n)
    diff[1:] = np.abs(small[1:] - small[:-1]).mean(axis=(1, 2)) / 255
    quant = frames[:, ::2, ::2] >> 5
    hist = np.stack([np.concatenate([np.bincount(f[..., c].ravel(), minlength=8) for c in range(3)]) for f in quant]).astype(float)
    hist /= hist[:, :8].sum(axis=1, keepdims=True)
    hdiff = np.zeros(n)
    hdiff[1:] = np.abs(hist[1:] - hist[:-1]).sum(axis=1) / 6
    # a cut is a jump much bigger than the frames around it (a pan changes every frame, a cut just one),
    # or a big change of colours
    around = np.array([np.median(np.concatenate([diff[max(1, i - 4):i], diff[i + 1:i + 5]])) if n > 2 else 0 for i in range(n)])
    cut = ((diff > 0.07) & (diff > 3 * np.maximum(around, 0.01))) | (hdiff > 0.3)
    cut[0] = True

    # shots between cuts; a flash shorter than 0.8 s joins the shot before it
    starts = [0.0] + [round((i - 0.5) / rate, 2) for i in range(1, n) if cut[i]]
    shots = []
    for a, b in zip(starts, starts[1:] + [dur]):
        if shots and b - a < 0.8:
            shots[-1][1] = b
        else:
            shots.append([a, b])
    target = 2.5 if dur <= 180 else 4

    gray = lambda f: f.mean(axis=2)
    sharpness = lambda g: float((4 * g[1:-1, 1:-1] - g[:-2, 1:-1] - g[2:, 1:-1] - g[1:-1, :-2] - g[1:-1, 2:]).var())
    moments, thumbs = [], []
    for a, b in shots:
        k = max(1, round((b - a) / target))
        for j in range(k):
            s, e = a + (b - a) * j / k, a + (b - a) * (j + 1) / k
            idx = list(range(min(n - 1, math.ceil(s * rate)), min(n, max(math.ceil(e * rate), math.ceil(s * rate) + 1))))
            inner = [i for i in idx if not cut[i]]
            # the thumbnail is the sharpest frame from the middle half of the moment
            mid = idx[len(idx) // 4: max(len(idx) // 4 + 1, 3 * len(idx) // 4)]
            sharp = {i: sharpness(gray(frames[i].astype(float))) for i in mid}
            best = max(sharp, key=sharp.get)
            moments.append({'s': round(s, 2), 'e': round(e, 2), 'shot': j == 0,
                            'motion': round(float(diff[inner].mean()) if inner else 0.0, 4), 'sharp': round(sharp[best], 1)})
            thumbs.append(frames[best])

    rows = math.ceil(len(thumbs) / SHEET_COLS)
    cols = min(SHEET_COLS, len(thumbs))
    sheet_img = Image.new('RGB', (cols * tw, rows * th))
    for i, f in enumerate(thumbs):
        sheet_img.paste(Image.fromarray(f), ((i % SHEET_COLS) * tw, (i // SHEET_COLS) * th))
    os.makedirs(MOMENTS, exist_ok=True)
    jpg = os.path.join(MOMENTS, f'{it["id"]}.jpg')
    data = {'version': MOMENTS_VERSION, 'id': it['id'], 'dur': round(dur, 2), 'w': tw, 'h': th, 'cols': cols, 'moments': moments}
    with tempfile.TemporaryDirectory(dir=MOMENTS, prefix='.moments-') as scratch:
        image = os.path.join(scratch, 'sheet.jpg')
        sheet_img.save(image, 'JPEG', quality=72)
        with review_lock(MEDIA):
            os.replace(image, jpg)
            write_json_atomic(os.path.join(MOMENTS, f'{it["id"]}.json'), data)
    return data


def moments(which, force=None):
    all_items = items()
    if which != 'all':
        data = find_moments(all_items[which])
        print(f'{which}: {len(data["moments"])} moments')
        return
    todo = [vid for vid in sorted(all_items)
            if force or read_json(os.path.join(MOMENTS, f'{vid}.json'), {}).get('version') != MOMENTS_VERSION]
    for n, vid in enumerate(todo):
        try:
            data = find_moments(all_items[vid])
            print(f'{n + 1}/{len(todo)} {vid}: {len(data["moments"])} moments', flush=True)
        except Exception as error:  # one unreadable video should not stop the rest
            print(f'{n + 1}/{len(todo)} {vid}: failed ({error})', flush=True)


# ---- recipes: clips cut before recipes were kept get one by finding where they start in the source ----

def gray_frames(np, path, start=None, length=None):
    """Frames at 30 fps, cropped to 9:16 like a clip, shrunk to 36×64 grey."""
    pre = (['-ss', f'{start:.3f}'] if start else []) + (['-t', f'{length:.3f}'] if length else [])
    raw = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', *pre, '-i', path, '-an', '-vf',
                          f'{SCALE},crop=720:1280,fps={FPS},scale=36:64:flags=area,format=gray', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, 64, 36).astype(np.float32)


def match_start(np, clip, src, hint=None):
    """The second in `src` where `clip` starts, and how far off the best match is (0 = identical)."""
    steps = [0, 10, 20, 30]
    probe = gray_frames(np, clip, length=1.2)[steps]

    def best(frames, origin):
        count = len(frames) - steps[-1]
        if count <= 0:
            return None, float('inf')
        errors = np.mean([np.abs(frames[d:d + count] - probe[k]).mean(axis=(1, 2)) for k, d in enumerate(steps)], axis=0)
        o = int(errors.argmin())
        return round(origin + o / FPS, 3), float(errors[o])

    if hint is not None:
        a = max(0.0, float(hint) - 3)
        found = best(gray_frames(np, src, a, 7.5), a)
        if found[1] < 4:
            return found
    return best(gray_frames(np, src), 0.0)


def find_recipes():
    import numpy as np

    by_clip = {clip_id(it): it for it in items().values()}
    hints = {r['id']: r.get('start') for r in read_json(os.path.join(MEDIA, 'index', 'reviews.json'), [])}
    with review_lock(MEDIA):
        have = recipes()
        clips = load_clips()
    for c in clips:
        it = by_clip.get(c['id'])
        if c['id'] in have or not it:
            continue
        mp4 = os.path.join(OUT, f"{c['id']}.mp4")
        length = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4],
                                      capture_output=True, text=True, check=True).stdout)
        start, error = match_start(np, mp4, source(it['path']), hints.get(it['id']))
        if start is None or error > 12:
            print(f"{c['id']} ({it['id']}): no match (off by {error:.1f}), skipped", flush=True)
            continue
        with review_lock(MEDIA):
            # A rebuild may have recorded the recipe while this match was running.
            if c['id'] in recipes():
                continue
            save_recipe(c['id'], [['vid', it['path'], start, round(length, 2), 0.5]])
        print(f"{c['id']} ({it['id']}): starts at {start}s, {length:.2f}s long (off by {error:.1f})", flush=True)


def links():
    """Instagram posts and reels get a link to the public post, matched by time: a post's ID encodes when it
    was posted, and the export gives each video's time. index/ig-posts.json is [{kind, code, ts}], collected
    from the profile page (see README). Stories expire, so they get no link."""
    with open(os.path.join(MEDIA, 'index', 'ig-posts.json'), encoding='utf-8') as f:
        posts = json.load(f)
    videos = [it for it in items().values() if it['source'].startswith('Instagram') and 'stories' not in it['source']]
    pairs = sorted((abs(p['ts'] - it['ts']), it['id'], i) for it in videos for i, p in enumerate(posts) if abs(p['ts'] - it['ts']) < 3600)
    used, got = set(), {}
    for _, vid, i in pairs:
        if vid in got or (posts[i]['kind'] != 'p' and i in used):
            continue  # a reel is one video; a post (kind p) can hold several
        got[vid] = i
        used.add(i)
    by_clip = {clip_id(it): it['id'] for it in videos}
    with review_lock(MEDIA):
        clips = load_clips()
        n = 0
        for c in clips:
            vid = by_clip.get(c['id'])
            if vid in got:
                p = posts[got[vid]]
                c['ig'] = f"/{p['kind']}/{p['code']}/"
                n += 1
        save_clips(clips)
    print(f'{n} clips linked')


if __name__ == '__main__':
    commands = {'sheet': sheet, 'cut': cut, 'build': lambda name: print(build(name)), 'montage': montage, 'rebuild': rebuild,
                'rebuild-expected': rebuild_expected, 'preview-intake': preview_intake, 'approve-intake': approve_intake,
                'moments': moments, 'recipes': find_recipes, 'links': links}
    if len(sys.argv) < 2 or sys.argv[1] not in commands:
        sys.exit(__doc__)
    try:
        commands[sys.argv[1]](*sys.argv[2:])
    except StaleCut as error:
        print(error, file=sys.stderr)
        sys.exit(3)  # The web action maps this retryable conflict to HTTP 409.
