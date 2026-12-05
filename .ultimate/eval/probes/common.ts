import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

export const BUILD = 'build'
// ultimate-eval reads this point from its own acceptance command, not from checks.
export const PROJECT_TESTS = 'project tests'

export type Check = { name: string; pass: boolean; detail?: string }
export type Acceptance = { checks: Check[]; consoleErrors: string[]; screenshots: string[] }

export function result(): Acceptance {
  return { checks: [], consoleErrors: [], screenshots: [] }
}

export async function check({ checks }: Acceptance, name: string, run: () => Promise<string | void>) {
  try {
    const detail = await run()
    checks.push({ name, pass: true, ...(detail ? { detail } : {}) })
    return true
  } catch (error) {
    checks.push({ name, pass: false, detail: error instanceof Error ? error.message : String(error) })
    return false
  }
}

export async function build(acceptance: Acceptance, checkout: string, signal: AbortSignal) {
  return check(acceptance, BUILD, async () => {
    try {
      const { stdout } = await promisify(execFile)('npm', ['run', 'build'], {
        cwd: checkout,
        env: { PATH: process.env.PATH, HOME: checkout },
        signal,
        timeout: 120_000,
      })
      return stdout.trim().split('\n').at(-1)
    } catch (error) {
      const failure = error as Error & { stderr?: string }
      throw new Error(failure.stderr?.trim() || failure.message)
    }
  })
}
