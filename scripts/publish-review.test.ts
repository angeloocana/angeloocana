import * as assert from 'remix/assert'
import { it } from 'remix/test'

import { checkDeployment } from './publish-review.ts'

const origin = 'https://github.com/owner/repo'
const sha = 'abcdef0123'.repeat(4)
const workers = { id: 2, name: 'Workers Builds: repo', status: 'completed', conclusion: 'success' }
const dependabot = { id: 3, name: 'Dependabot', status: 'completed', conclusion: 'failure' }
const response = (...checks: object[]) => ({ status: 0, stdout: JSON.stringify({ check_runs: checks }) })
const runs = (...checks: object[]) => () => response(...checks)

it('rejects an unrecognized origin or invalid SHA before calling gh', async () => {
  let gh = () => assert.fail('gh must not run for invalid input')
  for (let [url, commit] of [
    ['https://gitlab.com/owner/repo', sha],
    [origin, sha.slice(1)],
    [origin, `g${sha.slice(1)}`],
  ]) {
    await assert.rejects(() => checkDeployment(commit, { origin: url, gh }), /Cannot identify the Workers Builds check on GitHub\./)
  }
})

it('reports a gh command failure before parsing its output', async () => {
  let gh = () => ({ status: 1, stdout: '' })
  await assert.rejects(() => checkDeployment(sha, { origin, gh }), /Could not read Workers Builds from GitHub/)
})

it('rejects malformed JSON and a non-array check_runs result', async () => {
  for (let stdout of ['{', '{"check_runs":{}}']) {
    let gh = () => ({ status: 0, stdout })
    await assert.rejects(() => checkDeployment(sha, { origin, gh }), /Could not read the Workers Builds result/)
  }
})

it('waits when Workers Builds is absent or still running', async () => {
  assert.deepEqual(await checkDeployment(sha, { origin, gh: runs(dependabot) }), { state: 'pending' })
  let gh = runs({ ...workers, status: 'in_progress', conclusion: null })
  assert.deepEqual(await checkDeployment(sha, { origin, gh }), { state: 'pending' })
})

for (let [url, commit] of [
  ['git@github.com:owner/repo.git', sha],
  [origin, sha],
  ['https://user@github.com/owner/repo.git', 'abcd0123'.repeat(8)],
]) {
  it(`confirms a successful deployment for ${url}`, async () => {
    let gh = (args: string[]) => {
      assert.deepEqual(args, ['api', `repos/owner/repo/commits/${commit}/check-runs?filter=latest&per_page=100`])
      return response(workers)
    }
    assert.deepEqual(await checkDeployment(commit, { origin: url, gh }), { state: 'live' })
  })
}

it('ignores a newer failing check from Dependabot', async () => {
  let gh = runs(dependabot, workers)
  assert.deepEqual(await checkDeployment(sha, { origin, gh }), { state: 'live' })
})

for (let conclusion of ['cancelled', 'skipped']) {
  it(`treats a ${conclusion} deployment as superseded`, async () => {
    let gh = runs({ ...workers, conclusion })
    assert.deepEqual(await checkDeployment(sha, { origin, gh }), { state: 'superseded' })
  })
}

it('reports a failed deployment with a link to its checks', async () => {
  let gh = runs({ ...workers, conclusion: 'failure' })
  let result = await checkDeployment(sha, { origin, gh })
  assert.ok(result.state === 'failed')
  assert.ok(result.message.includes(`https://github.com/owner/repo/commit/${sha}/checks`))
})

it('uses the newest Workers Builds run whether it appears first or last', async () => {
  let older = { ...workers, id: 1, conclusion: 'failure' }
  for (let checks of [[workers, older], [older, workers]]) {
    assert.deepEqual(await checkDeployment(sha, { origin, gh: runs(...checks) }), { state: 'live' })
  }
})
