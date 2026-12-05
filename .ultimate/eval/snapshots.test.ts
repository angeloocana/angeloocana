import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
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
    await buildSnapshots(out, process.env.ULTIMATE_EVAL_DIR)
    for (const [name, task] of Object.entries(fixture.tasks)) {
      const baseline = git('.', 'ls-tree', '-rz', task.baseline)
      const dir = join(out, name, 'arms')
      const tree = (arm: string) => git(join(dir, arm), 'ls-tree', '-rz', 'HEAD')
      const settings = (arm: string) => git(join(dir, arm), 'show', 'HEAD:.ultimate/settings.json')
      const coordinator = (arm: string) => git(join(dir, arm), 'show', 'HEAD:.ultimate/agents/coordinator.md')
      const header = coordinator('C')
      assert.match(header, /^---\nname: coordinator\naddTools: \[\]\n---\n$/)
      const equal = withoutText(tree('A'))
      assert.deepEqual(withoutText(tree('A'), commonChanges), withoutText(baseline, commonChanges))
      assert.ok(JSON.parse(settings('A')).extensions.disable.includes('live-release'))
      assert.ok(!Object.hasOwn(JSON.parse(settings('A')).lander, 'push'))
      for (const arm of ['A', 'B', 'C']) {
        const repo = join(dir, arm)
        assert.deepEqual(withoutText(tree(arm)), equal)
        assert.equal(git(repo, 'rev-list', '--count', '--all').trim(), '1')
        assert.equal(git(repo, 'remote'), '')
        assert.ok(!existsSync(join(repo, '.git/objects/info/alternates')))
        assert.ok(!existsSync(join(repo, '.ultimate/spare-work.md')))
        assert.ok(existsSync(join(repo, '.ultimate/spare-dispatch-off')))
        assert.ok(!existsSync(join(repo, '.ultimate/eval')))
        assert.ok(coordinator(arm).startsWith(header))
      }
      assert.ok(git(join(dir, 'B'), 'show', 'HEAD:AGENTS.md').startsWith(safetyFloor))
      assert.equal(git(join(dir, 'C'), 'show', 'HEAD:AGENTS.md'), safetyFloor)
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
