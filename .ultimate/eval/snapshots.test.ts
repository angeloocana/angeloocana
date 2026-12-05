import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { appleDouble, buildSnapshots, fixture, safetyFloor } from './snapshots.ts'

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
const files = JSON.parse(readFileSync(join(import.meta.dirname, 'agent-text-arms.json'), 'utf8')).A.files as { path: string }[]
const textFiles = new Set(files.map(({ path }) => path))
const commonChanges = new Set(['.ultimate/spare-work.md', '.ultimate/spare-dispatch-off', '.ultimate/settings.json', appleDouble])
const withoutText = (tree: string, extra = new Set<string>()) => tree.split('\0').filter((line) => {
  const path = line.slice(line.indexOf('\t') + 1)
  return line && !textFiles.has(path) && !extra.has(path)
})

test('both tasks keep historical code, change only allowlisted text and use isolated repositories', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'site-eval-snapshots-'))
  const out = join(scratch, 'fixture')
  try {
    const evalDir = process.env.ULTIMATE_EVAL_DIR ?? join(homedir(), 'dev/ultimate-eval')
    await buildSnapshots(out, evalDir)
    const { armsFor } = await import(pathToFileURL(join(evalDir, 'src/ablation.ts')).href)
    const json = (path: string) => JSON.parse(readFileSync(join(out, path), 'utf8'))
    const setup = json('setup.json')
    for (const role of ['ultimate', 'coordinator', 'worker']) assert.equal(setup.roles[role].body, safetyFloor)
    const manifest = json('manifest.json')
    const armSet = json('arms/arms.json')
    assert.deepEqual(Object.keys(armSet.tasks).sort(), Object.keys(fixture.tasks).sort())
    for (const [name, task] of Object.entries(fixture.tasks)) {
      const baseline = git('.', 'ls-tree', '-rz', task.baseline)
      const selected = armsFor(armSet, name)
      assert.equal(selected.commit, manifest.tasks[name].commit)
      assert.equal(selected.externalProject.ultimateCommit, fixture.ultimate)
      assert.deepEqual(selected.externalProject.setup, ['npm', 'ci', '--no-audit', '--no-fund'])
      const repoFor = (arm: string) => selected.arms[arm].repo as string
      const scenario = `scenarios/${name}`
      assert.deepEqual(json(`${scenario}/scenario.json`), { serve: false, test: ['sh', '-c', 'npm run typecheck && npm test'] })
      assert.equal(json(`${scenario}/script.json`).opening, task.opening)
      assert.equal(readFileSync(join(out, scenario, 'task.md'), 'utf8'), task.opening + '\n')
      const probe = await import(pathToFileURL(join(out, scenario, 'accept.ts')).href)
      assert.equal(typeof probe.accept, 'function')
      assert.deepEqual(Object.keys(probe.FEATURE_WORDS), Object.keys(probe.FEATURES))
      assert.equal(probe.POINTS.length, 7)
      assert.equal(probe.RAW_POINTS.length, 7)
      const tree = (arm: string) => git(repoFor(arm), 'ls-tree', '-rz', 'HEAD')
      const settings = (arm: string) => git(repoFor(arm), 'show', 'HEAD:.ultimate/settings.json')
      const coordinator = (arm: string) => git(repoFor(arm), 'show', 'HEAD:.ultimate/agents/coordinator.md')
      const header = coordinator('C')
      assert.match(header, /^---\nname: coordinator\naddTools: \[\]\n---\n$/)
      const equal = withoutText(tree('A'))
      assert.deepEqual(withoutText(tree('A'), commonChanges), withoutText(baseline, commonChanges))
      assert.ok(JSON.parse(settings('A')).extensions.disable.includes('live-release'))
      assert.ok(!Object.hasOwn(JSON.parse(settings('A')).lander, 'push'))
      for (const arm of ['A', 'B', 'C']) {
        const repo = repoFor(arm)
        assert.deepEqual(withoutText(tree(arm)), equal)
        assert.equal(git(repo, 'rev-list', '--count', '--all').trim(), '1')
        assert.equal(git(repo, 'remote'), '')
        assert.ok(!existsSync(join(repo, '.git/objects/info/alternates')))
        assert.ok(!existsSync(join(repo, '.ultimate/spare-work.md')))
        assert.ok(existsSync(join(repo, '.ultimate/spare-dispatch-off')))
        assert.ok(!existsSync(join(repo, '.ultimate/eval')))
        assert.ok(coordinator(arm).startsWith(header))
      }
      const blob = (arm: string, path: string) => readFileSync(join(repoFor(arm), path))
      assert.deepEqual(manifest.arms.A.keep, [...textFiles])
      for (const path of manifest.arms.B.keep) assert.deepEqual(blob('B', path), blob('A', path))
      for (const [path, overlay] of Object.entries(manifest.arms.B.replace) as [string, string][]) {
        assert.deepEqual(blob('B', path), readFileSync(join(out, overlay)))
      }
      for (const path of textFiles) {
        if (!Object.hasOwn(manifest.arms.B.replace, path) && !manifest.arms.B.keep.includes(path)) {
          assert.ok(!existsSync(join(repoFor('B'), path)), `B should omit ${path}`)
        }
        if (path !== 'AGENTS.md' && path !== '.ultimate/agents/coordinator.md') {
          assert.ok(!existsSync(join(repoFor('C'), path)), `C should omit ${path}`)
        }
      }
      assert.ok(blob('B', 'AGENTS.md').toString().startsWith(safetyFloor))
      assert.equal(blob('C', 'AGENTS.md').toString(), safetyFloor)
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
