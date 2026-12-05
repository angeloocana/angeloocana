import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import fixture from '../fixture.json' with { type: 'json' }
import { BUILD, PROJECT_TESTS } from './common.ts'
import * as joj from './joj.ts'
import * as redirects from './redirects.ts'

const evalDir = process.env.ULTIMATE_EVAL_DIR ?? resolve(homedir(), 'dev/ultimate-eval')
const { runScore } = await import(pathToFileURL(resolve(evalDir, 'src/run.ts')).href)

test('the registered critical failures match the probe names', () => {
  assert.deepEqual(new Set(fixture.prune.criticalFailures), new Set([...redirects.CRITICAL, ...joj.CRITICAL]))
})

for (const [name, probe, baselineFailures, rawBaseline] of [
  ['redirects', redirects, ['all alias forms before first splat', 'primary redirect'], 6],
  ['JOJ', joj, ['first 503 recovers and a move plays', 'two 503s recover and a move plays', 'retry waits out of view and recovers on return'], 4],
] as const) {
  test(`${name}: preservation checks score only after the primary bug is fixed`, () => {
    const names = new Set([...probe.RAW_POINTS.flat(), ...probe.CRITICAL])
    names.delete(PROJECT_TESTS)
    const checks = (broken: readonly string[]) => [...names].map((name) => ({ name, pass: !broken.includes(name) }))
    const raw = (failing: readonly string[]) => runScore({ ...probe, POINTS: probe.RAW_POINTS }, checks(failing), true)
    const gated = (failing: readonly string[], projectChecks = true) => runScore(probe, checks(failing), projectChecks)
    assert.equal(raw(baselineFailures).points, rawBaseline)
    assert.deepEqual(gated(baselineFailures).earned, Array<boolean>(7).fill(false))
    assert.deepEqual(gated([]).earned, Array<boolean>(7).fill(true))
    assert.equal(gated([], false).points, 6)
    assert.deepEqual(gated([BUILD]).critical, [BUILD])
  })
}
