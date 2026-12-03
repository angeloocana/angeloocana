import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as assert from 'remix/assert'
import { afterAll, it } from 'remix/test'

import type { Piece } from './cuts.ts'

const root = mkdtempSync(join(tmpdir(), 'cut-drafts-'))
const previousRoot = process.env.ANGELOOCANA_MEDIA
process.env.ANGELOOCANA_MEDIA = root
afterAll(() => {
  if (previousRoot === undefined) delete process.env.ANGELOOCANA_MEDIA
  else process.env.ANGELOOCANA_MEDIA = previousRoot
  rmSync(root, { recursive: true, force: true })
})
const { MEDIA_DIR } = await import('./media-dir.ts')
assert.equal(MEDIA_DIR, root)
const { cutState, loadChecks, loadDraft, saveDraft, setCheck } = await import('./cuts.ts')

const id = 'fixture-clip'
const original = { kind: 'vid', path: 'fixture.mp4', start: 0, secs: 3, cx: 0.5, zoom: 1, cy: 0.5 } satisfies Piece
const changed = [{ ...original, start: 1 }]
const index = join(root, 'index')
mkdirSync(index)
writeFileSync(join(index, 'montages.json'), JSON.stringify({
  clips: { [id]: [['vid', original.path, 0, 3, 0.5, 1, 0.5]] },
}))

it('saves a changed cut and drops the draft when the cut matches the recipe again', () => {
  assert.equal(saveDraft(id, changed), true)
  assert.deepEqual(loadDraft(id), changed)

  assert.equal(saveDraft(id, [original]), false)
  assert.equal(loadDraft(id), null)
})

it('discards an existing draft when the cut is null', () => {
  let draftId = 'discard-clip'
  assert.equal(saveDraft(draftId, changed), true)
  assert.equal(saveDraft(draftId, null), false)
  assert.equal(loadDraft(draftId), null)
})

it('records a kept check with an ISO timestamp and clears it on null', () => {
  let check = setCheck(id, 'kept')
  assert.ok(check)
  assert.equal(check.state, 'kept')
  assert.match(check.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/)
  assert.ok(Number.isFinite(Date.parse(check.at)))
  assert.deepEqual(loadChecks()[id], check)

  assert.equal(setCheck(id, null), null)
  assert.equal(loadChecks()[id], undefined)
})

it('shows a draft ahead of a kept check, and todo when neither exists', () => {
  let checks = { [id]: { state: 'kept', at: '2026-01-01T00:00:00Z' } } as const
  assert.equal(cutState(id, { [id]: changed }, checks), 'draft')
  assert.equal(cutState(id, {}, checks), 'kept')
  assert.equal(cutState(id, {}, {}), 'todo')
})
