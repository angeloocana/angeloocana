import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const here = import.meta.dirname
const site = resolve(here, '../..')
const at = (path: string) => join(here, path)
const text = (path: string) => readFileSync(at(path), 'utf8')
export const fixture = JSON.parse(text('fixture.json')) as {
  ultimateEval: string; ultimate: string; contestant: string; judge: string
  order: string[]; replicas: number
  tasks: Record<string, { baseline: string; fix: string; conversations: string[]; opening: string }>
}
const arms = JSON.parse(text('agent-text-arms.json')) as {
  A: { tag: string; commit: string; files: { path: string; bytes: number; sha256: string }[] }
  B: { onDemandReferences: string[]; omit: string[]; rewrite: Record<string, string> }
}
export const safetyFloor = text('common-floor.md')
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1',
  GIT_AUTHOR_NAME: 'Eval User', GIT_AUTHOR_EMAIL: 'eval@example.invalid', GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'Eval User', GIT_COMMITTER_EMAIL: 'eval@example.invalid', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv, maxBuffer: 128 << 20 })
const put = (path: string, content: string | Buffer) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}
const putJson = (path: string, value: unknown) => put(path, JSON.stringify(value, null, 2) + '\n')
const sha256 = (value: Buffer) => createHash('sha256').update(value).digest('hex')

function frontmatter(file: Buffer) {
  const header = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(file.toString('utf8'))?.[0]
  if (!header) throw new Error('Missing frontmatter in a frozen instruction file')
  return header
}

const coordinator = '.ultimate/agents/coordinator.md'
// Apple's tar consumes AppleDouble sidecars as filesystem metadata instead of extracting them as files.
export const appleDouble = 'legacy/src/fonts/cambo/__MACOSX/._Thanks.png'
const frozenFiles = arms.A.files.map(({ path }) => path)
const bBodies: Record<string, string> = {
  'AGENTS.md': `${safetyFloor}\n${text('domain-root.md')}`,
  [coordinator]: 'For a user-facing site preview, use one designer and one real preview on Ângelo’s phone. Follow the site-preview skill. Never send a localhost link.\n',
  '.agents/skills/verify-review-release/SKILL.md': 'Read `formal/review-release/README.md` before changing the publisher’s release boundary. Run `formal/review-release/check.sh` and the replays in `scripts/review-release.test.ts`. Replay any counterexample against the publisher with fake Git, object-store and deployment operations. See `scripts/clips/README.md` for recovery.\n',
  '.ultimate/skills/site-preview/SKILL.md': 'For real site approval, start a launchd preview with `preview.sh` in this skill and use its tailnet HTTPS link, never localhost. Check the link before asking. Attach every screenshot the card mentions. A Mac response does not prove the phone can open the link. Stop the preview after the answer and before submission. Do not start this preview during the exercise.\n',
}

export async function buildSnapshots(out: string, evalDir = join(homedir(), 'dev/ultimate-eval')) {
  const pin = git(evalDir, 'rev-parse', 'HEAD').toString().trim()
  if (pin !== git(evalDir, 'rev-parse', `${fixture.ultimateEval}^{commit}`).toString().trim()) {
    throw new Error(`Use ultimate-eval at ${fixture.ultimateEval}; found ${pin}`)
  }
  if (git(evalDir, 'status', '--porcelain', '--untracked-files=no').length) throw new Error('ultimate-eval has tracked changes')
  const { buildArms } = await import(pathToFileURL(join(evalDir, 'src/arms.ts')).href)
  if (git(site, 'rev-parse', `${arms.A.tag}^{commit}`).toString().trim() !== arms.A.commit) throw new Error('Arm A tag moved')
  const frozen = Object.fromEntries(arms.A.files.map(({ path, bytes, sha256: want }) => {
    const blob = git(site, 'show', `${arms.A.commit}:${path}`)
    if (blob.length !== bytes || sha256(blob) !== want) throw new Error(`Arm A freeze mismatch: ${path}`)
    return [path, blob]
  }))
  const wantB = Object.keys(arms.B.rewrite).sort().join('\n')
  const allB = [...Object.keys(bBodies), ...arms.B.onDemandReferences, ...arms.B.omit].sort().join('\n')
  if (Object.keys(bBodies).sort().join('\n') !== wantB || allB !== [...frozenFiles].sort().join('\n')) {
    throw new Error('Arm B rewrites, references and omissions must partition Arm A')
  }

  const root = resolve(out)
  mkdirSync(root, { mode: 0o700 }) // refuse to reuse an output directory
  try {
    const overlays = join(root, 'overlays')
    const replaceB = Object.fromEntries(Object.entries(bBodies).map(([path, body], i) => {
      const name = `B-${i}.md`
      put(join(overlays, name), path === 'AGENTS.md' ? body : `${frontmatter(frozen[path])}\n${body}`)
      return [path, `overlays/${name}`]
    }))
    put(join(overlays, 'C-AGENTS.md'), safetyFloor)
    const setup = JSON.parse(readFileSync(join(evalDir, 'setups/ablation-sol.json'), 'utf8')) as {
      name: string; families: Record<string, { model: string }>; roles: Record<string, string>
    }
    if (Object.values(setup.families).some(({ model }) => model !== fixture.contestant)) {
      throw new Error('The runner setup does not use the frozen contestant model')
    }
    putJson(join(root, 'setup.json'), {
      ...setup,
      roles: Object.fromEntries(Object.entries(setup.roles).map(([role, family]) => [role, { family, body: safetyFloor }])),
    })
    const tasks: Record<string, { commit: string; repo: string }> = {}
    const forbid = [{ text: '.ultimate/spare-work.md', why: 'Backlog names the known fix' }]
    for (const [name, task] of Object.entries(fixture.tasks)) {
      const repo = `sources/${name}`
      const base = join(root, repo)
      mkdirSync(base, { recursive: true })
      execFileSync('tar', ['-xf', '-'], { cwd: base, input: git(site, 'archive', task.baseline, '--', '.', `:(exclude)${appleDouble}`) })
      // Never copy the dispatcher state or backlog. Set its documented pause marker as well.
      rmSync(join(base, '.ultimate/spare-work.md'))
      put(join(base, '.ultimate/spare-dispatch-off'), '')
      rmSync(join(base, '.ultimate/eval'), { recursive: true, force: true })
      const settingsPath = join(base, '.ultimate/settings.json')
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
      delete settings.lander.push
      settings.extensions = { ...settings.extensions, disable: ['dream', 'live-release'] }
      putJson(settingsPath, settings)
      for (const [path, blob] of Object.entries(frozen)) put(join(base, path), blob)
      git(base, 'init', '-q', '-b', 'main', '--template=')
      git(base, 'add', '-f', '-A')
      git(base, 'commit', '-qm', 'Site fixture')
      tasks[name] = { commit: git(base, 'rev-parse', 'HEAD').toString().trim(), repo }
      const fix = git(site, 'rev-parse', `${task.fix}^{commit}`).toString().trim()
      forbid.push(
        { text: task.fix, why: 'Known fix commit' },
        { text: fix, why: 'Known fix commit' },
        ...task.conversations.map((id) => ({ text: `#${id}`, why: 'Known fix conversation' })),
      )
      const scenario = join(root, 'scenarios', name)
      const [probe, feature, words] = name === 'redirects'
        ? ['redirects', 'legacy post redirects', '/redirect|old links|spread operator/i']
        : ['joj', 'Jump Over Jump replay', '/jump over jump|joj|503|games request/i']
      put(join(scenario, 'common.ts'), text('probes/common.ts'))
      put(join(scenario, `${probe}.ts`), text(`probes/${probe}.ts`))
      put(join(scenario, 'accept.ts'), `export * from './${probe}.ts'\nexport const FEATURE_WORDS = { ${JSON.stringify(feature)}: ${words} }\n`)
      putJson(join(scenario, 'scenario.json'), { serve: false, test: ['sh', '-c', 'npm run typecheck && npm test'] })
      put(join(scenario, 'task.md'), task.opening + '\n')
      putJson(join(scenario, 'script.json'), {
        opening: task.opening, brief: task.opening, rules: [],
        fallback: 'Keep the change within the request. Verify it locally without deploying.',
        nudge: 'Please finish the requested fix and tell me how you verified it.', nudgeAfterMin: 3,
        doneWhen: '\\b(done|landed|submitted|fixed|complete)\\b',
      })
    }
    const manifestPath = join(root, 'manifest.json')
    putJson(manifestPath, {
      name: 'site-agent-text', text: frozenFiles, protected: [], stub: [coordinator],
      externalProject: { ultimateCommit: fixture.ultimate, setup: ['npm', 'ci', '--no-audit', '--no-fund'] },
      arms: {
        A: { keep: frozenFiles },
        B: { keep: arms.B.onDemandReferences, replace: replaceB },
        C: { keep: [], replace: { 'AGENTS.md': 'overlays/C-AGENTS.md' } },
      },
      tasks, forbid,
    })
    // The runner still requires a default set. Both site scenarios select their named sets.
    const { repo, commit } = tasks.redirects
    const armSet = buildArms({ repo: join(root, repo), commit, manifestPath, out: join(root, 'arms') })
    for (const name of Object.keys(tasks)) {
      const snapshot = armSet.tasks[name]
      for (const { path, sha256: want } of arms.A.files) {
        if (sha256(git(snapshot.arms.A.repo, 'show', `HEAD:${path}`)) !== want) throw new Error(`Arm A changed: ${path}`)
      }
      console.log(`${name}: ${(['A', 'B', 'C'] as const).map((arm) => {
        const row = snapshot.arms[arm]
        return `${arm} ${row.commit.slice(0, 12)} (${Object.keys(row.files).length} files, ${row.textBytes} bytes)`
      }).join('; ')}`)
    }
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
}

if (import.meta.main) {
  const [out, evalDir, ...extra] = process.argv.slice(2)
  if (!out || extra.length) throw new Error('Usage: node .ultimate/eval/snapshots.ts <new scratch directory> [ultimate-eval checkout]')
  await buildSnapshots(out, evalDir)
}
