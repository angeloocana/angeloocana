import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as assert from 'remix/assert'
import { afterAll, it } from 'remix/test'

// Which files /review/source may stream: only paths named by the index, a recipe or a draft, and only inside
// the media folder or the Instagram export's media/ (or an indexed absolute path).
const base = mkdtempSync(join(tmpdir(), 'cut-source-'))
const root = join(base, 'media-root')
const exported = join(base, 'export')
const previousRoot = process.env.ANGELOOCANA_MEDIA
process.env.ANGELOOCANA_MEDIA = root
afterAll(() => {
  if (previousRoot === undefined) delete process.env.ANGELOOCANA_MEDIA
  else process.env.ANGELOOCANA_MEDIA = previousRoot
  rmSync(base, { recursive: true, force: true })
})
const { MEDIA_DIR } = await import('./media-dir.ts')
assert.equal(MEDIA_DIR, root)
const { cleanPieces, sourceFile } = await import('./cuts.ts')

const index = join(root, 'index')
mkdirSync(index, { recursive: true })
mkdirSync(join(exported, 'media', 'reels'), { recursive: true })
const absolute = join(base, 'elsewhere.mp4')
for (let file of [join(root, 'unknown.mp4'), join(root, 'phone.mp4'), join(exported, 'media', 'reels', 'x.mp4'), join(base, 'secret'), join(base, 'outside.mp4'), absolute]) {
  writeFileSync(file, '')
}
const item = (id: string, path: string, privateFor?: string) => ({ id, src: path, path, source: 'Phone', ts: 0, dur: 1, w: 9, h: 16, privateFor })
const escapes = ['ig:../../secret', 'ig:reels/../../../secret', '../outside.mp4', 'ig:../media-x/x.mp4', 'sub/../../outside.mp4']
writeFileSync(join(index, 'items.json'), JSON.stringify([
  item('v1', 'phone.mp4'),
  item('v2', 'ig:reels/x.mp4'),
  item('v3', absolute),
  item('v4', 'private.mov', 'c11111111'),
  ...escapes.map((path, i) => item(`e${i}`, path)),
]))
writeFileSync(join(index, 'montages.json'), JSON.stringify({ clips: { a: [['vid', 'recipe.mp4', 0, 1, 0.5], ['vid', null, 0, 1, 0.5], ['vid', 7, 0, 1, 0.5]] } }))
writeFileSync(join(index, 'cut-drafts.json'), JSON.stringify({ b: [['img', 'draft.jpg', 1, 0.5, 1], ['img', { path: 'x' }, 1, 0.5, 1], ['img']] }))
const setExport = (value?: string) => writeFileSync(join(index, 'config.json'), JSON.stringify(value === undefined ? {} : { instagram_export: value }))
setExport(exported)

it('serves nothing that the index, recipes and drafts do not name, even when the file exists', () => {
  assert.equal(sourceFile('unknown.mp4'), undefined)
  assert.equal(sourceFile(join(root, 'unknown.mp4')), undefined)
  assert.equal(sourceFile(join(base, 'secret')), undefined)
  assert.equal(sourceFile('phone.mp4'), join(root, 'phone.mp4'))
  assert.equal(sourceFile('recipe.mp4'), join(root, 'recipe.mp4'))
  assert.equal(sourceFile('draft.jpg'), join(root, 'draft.jpg'))
})

it('resolves an indexed ig: path inside the export media folder', () => {
  assert.equal(sourceFile('ig:reels/x.mp4'), join(exported, 'media', 'reels', 'x.mp4'))
  assert.equal(sourceFile('ig:reels/y.mp4'), undefined)
})

it('refuses indexed paths that climb out of the export media or the media folder', () => {
  for (let path of escapes) assert.equal(sourceFile(path), undefined, path)
})

it('serves an absolute path only when it is indexed', () => {
  assert.equal(sourceFile(absolute), absolute)
  assert.equal(sourceFile(join(exported, 'media', 'reels', 'x.mp4')), undefined)
})

it('gives no ig: path without an Instagram export', () => {
  setExport()
  try {
    assert.equal(sourceFile('ig:reels/x.mp4'), undefined)
    assert.equal(sourceFile('phone.mp4'), join(root, 'phone.mp4'))
  } finally {
    setExport(exported)
  }
})

it('shows a private source only to its own cut', () => {
  assert.equal(sourceFile('private.mov'), undefined)
  assert.equal(sourceFile('private.mov', 'c22222222'), undefined)
  assert.equal(sourceFile('private.mov', 'c11111111'), join(root, 'private.mov'))
})

it('never makes a non-string recipe or draft entry a known path', () => {
  for (let path of ['null', '7', '[object Object]', 'undefined']) {
    assert.equal(sourceFile(path), undefined, path)
    assert.equal(cleanPieces([{ path }]), 'Unknown source video', path)
  }
})
