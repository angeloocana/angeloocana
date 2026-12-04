import * as assert from 'remix/assert'
import { it } from 'remix/test'

import type { Piece } from '../../content/cuts.ts'
import { addRange, editPiece, movePiece, removePiece, removeRange, uses } from './cut-editor-pieces.ts'

const path = 'source.mp4'
const vid = (start: number, secs = 1, source = path) => ({ kind: 'vid' as const, path: source, start, secs, cx: 0.5, zoom: 1, cy: 0.5 })
const photo = { kind: 'img', path: 'still.jpg', secs: 2, cx: 0.5, zoomIn: false } satisfies Piece

it('merges both touching pieces at the first one in the cut and keeps its framing', () => {
  let first = { ...vid(4), cx: 0.25, zoom: 2, cy: 0.75 }
  let other = vid(2, 2, 'other.mp4')
  let pieces = Object.freeze([photo, first, other, vid(1)])
  assert.deepEqual(addRange(pieces, [], path, 2, 4), {
    pieces: [photo, { ...first, start: 1, secs: 4 }, other], focus: 1,
  })
})

it('merges across 0.05 second gaps but leaves 0.06 second gaps separate', () => {
  let pieces = Object.freeze([vid(0, 0.5), vid(1)])
  assert.deepEqual(addRange(pieces, [], path, 0.55, 0.95), { pieces: [vid(0, 2)], focus: 0 })
  assert.deepEqual(addRange(pieces, [], path, 0.56, 0.94), { pieces: [pieces[0], vid(0.56, 0.38), pieces[1]], focus: 1 })
})

it('inserts after the last earlier piece, or before the first later piece', () => {
  let pieces = [vid(0), photo, vid(2), vid(8)]
  assert.deepEqual(addRange(pieces, [], path, 4, 5), { pieces: [vid(0), photo, vid(2), vid(4), vid(8)], focus: 3 })
  assert.deepEqual(addRange([photo, vid(2), vid(8)], [], path, 0, 1), { pieces: [photo, vid(0), vid(2), vid(8)], focus: 1 })
})

it('appends a video new to the draft and takes framing from the nearest matching piece in the current cut', () => {
  let current = [vid(0), { ...vid(8), cx: 0.2, zoom: 1.7, cy: 0.8 }, vid(6, 1, 'other.mp4')]
  let added = { ...current[1], start: 6.12, secs: 0.56 }
  assert.deepEqual(addRange([photo], current, path, 6.124, 6.68), { pieces: [photo, added], focus: 1 })
})

it('reports one-based piece numbers and clipped fractions, with at least 0.15 seconds of overlap', () => {
  let pieces = [vid(0, 0.14), vid(0, 0.15), photo, vid(0, 2, 'other.mp4'), vid(1, 2)]
  assert.deepEqual(uses(pieces, path, { s: 0, e: 2 }), { numbers: [2, 5], parts: [[0, 0.075], [0.5, 1]] })
})

it('drops a 0.39 second remainder and keeps a 0.4 second remainder', () => {
  assert.deepEqual(removeRange([vid(0)], 0, path, 0.39, 0.6), { pieces: [vid(0.6, 0.4)], focus: 0 })
})

it('splits a piece around the unpicked moment and keeps focus on the untouched piece', () => {
  let other = vid(0, 2, 'other.mp4')
  assert.deepEqual(removeRange([vid(0, 2), other], 1, path, 0.5, 1.5), {
    pieces: [vid(0, 0.5), vid(1.5, 0.5), other], focus: 2,
  })
})

it('clamps video start, length and zoom and rounds the times to hundredths', () => {
  let p = Object.freeze(vid(2))
  assert.deepEqual(editPiece(p, { start: -1, secs: 0.1, zoom: 0.5 }, 10), vid(0, 0.3))
  assert.deepEqual(editPiece(p, { start: 20, secs: 9, zoom: 4 }, 10), { ...vid(9.7, 0.3), zoom: 3 })
  assert.deepEqual(editPiece(p, { start: 7, secs: 9 }, 10), vid(7, 3))
  assert.deepEqual(editPiece(p, { start: 2.234, secs: 1.236, zoom: 1.236 }, 10), { ...vid(2.23, 1.24), zoom: 1.236 })
})

it('clamps and rounds photo length without changing how its zoom toggle works', () => {
  assert.deepEqual(editPiece(photo, { secs: 0, zoomIn: true }, 1), { ...photo, secs: 0.3, zoomIn: true })
  assert.deepEqual(editPiece(photo, { secs: 11 }, 1), { ...photo, secs: 10 })
  assert.deepEqual(editPiece(photo, { secs: 3.456 }, 1), { ...photo, secs: 3.46 })
})

it('moves focus along with either swapped piece and refuses moves past either end', () => {
  let video = vid(0)
  let pieces = Object.freeze([photo, video])
  assert.deepEqual(movePiece(pieces, 0, 0, 1), { pieces: [video, photo], focus: 1 })
  assert.deepEqual(movePiece(pieces, 1, 0, 1), { pieces: [video, photo], focus: 0 })
  assert.equal(movePiece(pieces, 0, 0, -1), undefined)
  assert.equal(movePiece(pieces, 1, 1, 1), undefined)
})

it('keeps focus in range after deleting a piece and clears it when the cut is empty', () => {
  assert.deepEqual(removePiece(Object.freeze([vid(0), photo]), 1, 1), { pieces: [vid(0)], focus: 0 })
  assert.deepEqual(removePiece([photo], 0, 0), { pieces: [], focus: -1 })
})
