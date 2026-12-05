import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import * as assert from 'remix/assert'
import { it } from 'remix/test'

const deploy: string = JSON.parse(readFileSync('package.json', 'utf8')).scripts.deploy
const guard = 'scripts/require-current-master.sh'

// No inherited repository, index or user/system config may reach the fixture or the guard.
const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
Object.assign(env, { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' })

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${devNull}`, ...args], {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function commit(cwd: string, file: string) {
  writeFileSync(join(cwd, file), `${file}\n`)
  git(cwd, 'add', '.')
  git(cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--quiet', '-m', file)
}

/** A clean master clone of a bare origin, and fake npm/npx that only log what deploy asked for. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'deploy-guard-test-'))
  const remote = join(root, 'origin.git')
  const site = join(root, 'site')
  const bin = join(root, 'bin')
  const log = join(root, 'deploy.log')
  git(root, 'init', '--bare', '--quiet', '--initial-branch=master', remote)
  git(root, 'clone', '--quiet', remote, site)
  mkdirSync(join(site, 'scripts'))
  copyFileSync(guard, join(site, guard))
  chmodSync(join(site, guard), 0o755)
  commit(site, 'site.txt')
  git(site, 'push', '--quiet', 'origin', 'master')
  mkdirSync(bin)
  for (const tool of ['npm', 'npx']) {
    writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${log}"\n`)
    chmodSync(join(bin, tool), 0o755)
  }
  const run = (extra: NodeJS.ProcessEnv = {}) => spawnSync('sh', ['-c', deploy], {
    cwd: site, encoding: 'utf8', env: { ...env, ...extra, PATH: `${bin}:${process.env.PATH}` },
  })
  const ran = () => existsSync(log) ? readFileSync(log, 'utf8') : ''
  return { root, remote, site, run, ran, close: () => rmSync(root, { recursive: true, force: true }) }
}

function refused(f: ReturnType<typeof fixture>, reason: RegExp, extra?: NodeJS.ProcessEnv) {
  const result = f.run(extra)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /^Deploy refused: .*\n$/m)
  assert.match(result.stderr, reason)
  assert.equal(f.ran(), '', 'nothing may build or deploy')
}

it('deploys a clean master at origin/master: the guard runs before the build', () => {
  const f = fixture()
  try {
    assert.match(deploy, new RegExp(`^${guard} && npm run build && `))
    const result = f.run()
    assert.equal(result.status, 0, result.stderr)
    assert.equal(f.ran(), 'npm run build\nnpx wrangler@4.151.1 deploy\n')
  } finally { f.close() }
})

it('refuses a dirty checkout, edited or untracked', () => {
  const f = fixture()
  try {
    writeFileSync(join(f.site, 'site.txt'), 'edited\n')
    refused(f, /uncommitted or untracked/)
    git(f.site, 'checkout', '--', 'site.txt')
    writeFileSync(join(f.site, 'new.txt'), 'untracked\n')
    refused(f, /uncommitted or untracked/)
    rmSync(join(f.site, 'new.txt'))
    writeFileSync(join(f.site, '.git/index'), 'corrupt')
    refused(f, /could not read the checkout status/)
  } finally { f.close() }
})

it('checks the checkout it builds, not one inherited Git variables point at', () => {
  const f = fixture()
  try {
    const clean = join(f.root, 'clean')
    git(f.root, 'clone', '--quiet', f.remote, clean)
    git(f.site, 'switch', '--quiet', '-c', 'old-feature')
    refused(f, /on branch old-feature/, { GIT_DIR: join(clean, '.git'), GIT_WORK_TREE: clean })
  } finally { f.close() }
})

it('refuses another branch and a detached HEAD', () => {
  const f = fixture()
  try {
    git(f.site, 'switch', '--quiet', '-c', 'old-feature')
    refused(f, /on branch old-feature/)
    git(f.site, 'switch', '--quiet', '--detach', 'master')
    refused(f, /detached/)
  } finally { f.close() }
})

it('refuses master behind or ahead of freshly fetched origin/master', () => {
  const f = fixture()
  try {
    const upstream = join(f.root, 'upstream')
    git(f.root, 'clone', '--quiet', f.remote, upstream)
    commit(upstream, 'newer.txt')
    git(upstream, 'push', '--quiet', 'origin', 'master')
    refused(f, /is not origin\/master/) // behind: the stale remote-tracking ref would have looked current
    git(f.site, 'pull', '--quiet', '--ff-only')
    commit(f.site, 'unpushed.txt')
    refused(f, /is not origin\/master/)
  } finally { f.close() }
})

it('refuses when origin/master cannot be fetched', () => {
  const f = fixture()
  try {
    git(f.site, 'remote', 'set-url', 'origin', join(f.root, 'missing.git'))
    refused(f, /could not fetch origin\/master/)
    // A tag named master at HEAD is not origin's master branch.
    git(f.site, 'remote', 'set-url', 'origin', f.remote)
    git(f.site, 'push', '--quiet', 'origin', 'HEAD:refs/tags/master')
    git(f.remote, 'symbolic-ref', 'HEAD', 'refs/heads/other')
    git(f.site, 'push', '--quiet', 'origin', 'HEAD:refs/heads/other', ':refs/heads/master')
    refused(f, /could not fetch origin\/master/)
  } finally { f.close() }
})
