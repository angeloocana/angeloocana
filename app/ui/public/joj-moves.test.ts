import * as assert from 'remix/assert'
import { it } from 'remix/test'

import { movesFor } from './joj-demo-game.ts'

// Each move as "from>to>to…", sorted, so a test reads the whole list at a glance.
const routes = (pieces: { x: number; y: number }[], from: { x: number; y: number }) =>
  movesFor(pieces, from).map((m) => [m.from, ...m.path].map((p) => `${p.x},${p.y}`).join('>')).sort()

it('steps one square in all 8 directions on an open board', () => {
  let at = { x: 3, y: 3 }
  assert.deepEqual(routes([at], at), ['3,3>2,2', '3,3>2,3', '3,3>2,4', '3,3>3,2', '3,3>3,4', '3,3>4,2', '3,3>4,3', '3,3>4,4'])
})

it('jumps over a neighbour to the empty square beyond it', () => {
  let at = { x: 3, y: 3 }
  let moves = routes([at, { x: 4, y: 3 }], at)
  assert.ok(moves.includes('3,3>5,3'))
  assert.ok(!moves.includes('3,3>4,3'))
  assert.equal(moves.length, 8)
})

it('lists a two-jump chain with its full path', () => {
  let at = { x: 1, y: 1 }
  let moves = routes([at, { x: 2, y: 1 }, { x: 4, y: 2 }], at)
  assert.ok(moves.includes('1,1>3,1'))
  assert.ok(moves.includes('1,1>3,1>5,3'))
})

it('cannot jump onto an occupied square', () => {
  let at = { x: 3, y: 3 }
  let moves = routes([at, { x: 4, y: 3 }, { x: 5, y: 3 }], at)
  assert.ok(!moves.some((m) => m.startsWith('3,3>5,3')))
})

it('never lands a chain back on its start square', () => {
  // A ring of pieces around (3,3)-(5,5): jumping round it would come back to (3,3).
  let at = { x: 3, y: 3 }
  let moves = routes([at, { x: 4, y: 3 }, { x: 5, y: 4 }, { x: 4, y: 5 }, { x: 3, y: 4 }], at)
  assert.ok(moves.length > 0)
  for (let m of moves) assert.ok(!m.split('>').slice(1).includes('3,3'), m)
  assert.equal(new Set(moves).size, moves.length)
})

it('never leaves the board from a corner or an edge', () => {
  let corner = { x: 0, y: 0 }
  assert.deepEqual(routes([corner, { x: 1, y: 0 }], corner), ['0,0>0,1', '0,0>1,1', '0,0>2,0'])
  let edge = { x: 7, y: 4 }
  assert.deepEqual(routes([edge, { x: 7, y: 5 }], edge), ['7,4>6,3', '7,4>6,4', '7,4>6,5', '7,4>7,3', '7,4>7,6'])
  // A neighbour on the rim leaves no square beyond it to jump to.
  let nextToEdge = { x: 6, y: 4 }
  assert.equal(routes([nextToEdge, { x: 7, y: 4 }], nextToEdge).length, 7)
})
