import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { GITHUB_REPO } from './receipt.ts'
import type { Receipt } from './receipt.ts'

const exec = promisify(execFile)
const SITE = 'https://angeloocana.com'
const CHECK = 'Workers Builds: angeloocana'
const CLOUDFLARE_WORKERS_APP_ID = 85455
const HOME_ROUTES = ['/', '/pt/']
export const isCommit = (sha: string) => /^[0-9a-f]{40}$/.test(sha)

const readGh = async (endpoint: string, signal: AbortSignal) =>
  (await exec('gh', ['api', '--method', 'GET', endpoint], { signal })).stdout

export type Stage = 'push' | 'build' | 'site'
type Probe = { receipt: Receipt; next?: Stage }
const waiting = (detail: string): Receipt => ({ state: 'waiting', detail })
const passed = (detail: string): Receipt => ({ state: 'build passed', detail })
export const checking: Receipt = {
  state: 'checking',
  detail: 'Looking for the commit on origin/master.',
}

export function releaseProbe(fetchPage = fetch, gh = readGh) {
  return async function probe(sha: string, stage: Stage, signal: AbortSignal): Promise<Probe> {
    if (!isCommit(sha)) throw new Error('Expected a full commit SHA.')
    try {
      switch (stage) {
        case 'push': {
          // Page 2 omits the diff files and still reports the ancestry of the two refs.
          const url = `https://api.github.com/repos/${GITHUB_REPO}/compare/${sha}...master?per_page=1&page=2`
          const response = await fetchPage(url, { signal })
          if (response.status === 404) {
            await response.body?.cancel()
            return {
              receipt: { state: 'not pushed', detail: 'The commit is not on origin/master.' },
            }
          }
          if (!response.ok) throw new Error(`GitHub compare: ${response.status}`)
          const { status } = (await response.json()) as { status?: string }
          if (status === 'ahead' || status === 'identical') {
            return {
              receipt: waiting('The commit is on origin/master. Waiting for Workers Builds.'),
              next: 'build',
            }
          }
          if (status === 'behind' || status === 'diverged') {
            return {
              receipt: { state: 'not pushed', detail: 'The commit is not on origin/master.' },
            }
          }
          throw new Error('Unknown GitHub compare status.')
        }
        case 'build': {
          const endpoint = `repos/${GITHUB_REPO}/commits/${sha}/check-runs?filter=latest&per_page=100`
          type Check = {
            id: number
            name: string
            status: string
            conclusion: string | null
            app?: { id: number } | null
          }
          const { check_runs } = JSON.parse(await gh(endpoint, signal)) as { check_runs: Check[] }
          const check = check_runs
            .filter((run) => run.name === CHECK && run.app?.id === CLOUDFLARE_WORKERS_APP_ID)
            .sort((a, b) => b.id - a.id)[0]
          if (!check || check.status !== 'completed') {
            return { receipt: waiting('Waiting for Workers Builds.'), next: 'build' }
          }
          if (check.conclusion === 'success') {
            return { receipt: passed('Waiting for the commit on / and /pt/.'), next: 'site' }
          }
          return {
            receipt: {
              state: 'build failed',
              detail: `Workers Builds finished with ${check.conclusion ?? 'no result'}.`,
            },
          }
        }
        case 'site': {
          const nonce = randomUUID()
          const results = await Promise.all(
            HOME_ROUTES.map(async (path) => {
              const url = new URL(path, SITE)
              url.searchParams.set('release', nonce)
              try {
                const response = await fetchPage(url, {
                  headers: { 'Cache-Control': 'no-cache' },
                  redirect: 'manual',
                  signal,
                })
                if (response.status !== 200) {
                  await response.body?.cancel()
                  return `${path} returned ${response.status}`
                }
                const head = (await response.text()).match(/<head>([^]*?)<\/head>/)?.[1]
                if (!head?.includes(`<meta name="build-commit" content="${sha}">`)) {
                  return `${path} does not show this commit`
                }
              } catch {
                return `could not read ${path}`
              }
            }),
          )
          const pending = results.filter(Boolean)
          return pending.length
            ? { receipt: passed(`Not confirmed: ${pending.join('; ')}.`), next: 'site' }
            : {
                receipt: {
                  state: 'live',
                  detail: '/ and /pt/ returned 200 and showed this commit.',
                },
              }
        }
      }
    } catch {
      return stage === 'push'
        ? {
            receipt: { state: 'checking', detail: 'Could not check origin/master on GitHub.' },
            next: 'push',
          }
        : { receipt: waiting('Could not read Workers Builds from GitHub.'), next: 'build' }
    }
  }
}
