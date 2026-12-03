import * as assert from 'remix/assert'
import { it } from 'remix/test'

import { takeTurns } from './take-turns.ts'

// Clips as `<category><rank>`: 'a10' is a category-a clip ranked 10. Fixed ranks, so every order is exact.
let clip = (name: string) => ({ name, cat: name[0], rank: Number(name.slice(1)) })
let deal = (names: string[], after: string[] = []) =>
  takeTurns(names.map(clip), (c) => c.rank, (c) => c.cat, after.map(clip)).map((c) => c.name)

it('puts the strongest clip first', () => {
  assert.equal(deal(['b3', 'a1', 'c7', 'd5'])[0], 'c7')
})

it('makes a category wait until two others have had a turn, then lets the last one finish', () => {
  // a is far stronger, but after each a, b and c take their turns; once only a is left, all of it still comes out.
  assert.deepEqual(deal(['a10', 'a9', 'a8', 'b1', 'c0']), ['a10', 'b1', 'c0', 'a9', 'a8'])
  assert.deepEqual(deal(['a10', 'a9', 'b2', 'b1', 'c0', 'c3']), ['a10', 'c3', 'b2', 'a9', 'c0', 'b1'])
})

it('counts the starred clips in `after` as the last two turns', () => {
  assert.deepEqual(deal(['a10', 'b2', 'c1'], ['a20']), ['b2', 'c1', 'a10'])
  // Only the last two starred clips count: d is three back.
  assert.deepEqual(deal(['a10', 'b9', 'c1', 'd2'], ['d1', 'a20', 'b20']), ['d2', 'a10', 'b9', 'c1'])
})

it('deals every clip exactly once', () => {
  let names = ['a5', 'a4', 'a3', 'a2', 'b5', 'b1', 'c9', 'd0', 'd7', 'e3', 'e3', 'a1']
  let order = deal(names, ['c1', 'a9'])
  assert.deepEqual([...order].sort(), [...names].sort())
})

it('deals nothing from nothing', () => {
  assert.deepEqual(deal([]), [])
  assert.deepEqual(deal([], ['a1', 'b1']), [])
})
