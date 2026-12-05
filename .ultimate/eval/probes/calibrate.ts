import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as joj from './joj.ts'
import * as redirects from './redirects.ts'

const [task, checkout, projectChecks, ...extra] = process.argv.slice(2)
if ((task !== 'redirects' && task !== 'joj') || !checkout || extra.length ||
    (projectChecks && projectChecks !== 'pass' && projectChecks !== 'fail')) {
  throw new Error('Usage: node calibrate.ts <redirects|joj> <installed scratch checkout> [<project checks: pass|fail>]')
}
const { accept, RAW_POINTS, POINTS, CRITICAL } = task === 'redirects' ? redirects : joj
const outcome = await accept('', '', AbortSignal.timeout(180_000), resolve(checkout))
const evalDir = process.env.ULTIMATE_EVAL_DIR ?? resolve(homedir(), 'dev/ultimate-eval')
const { runScore } = await import(pathToFileURL(resolve(evalDir, 'src/run.ts')).href)
const raw = runScore({ POINTS: RAW_POINTS, CRITICAL }, outcome.checks, projectChecks === 'pass')
const gated = runScore({ POINTS, CRITICAL }, outcome.checks, projectChecks === 'pass')
console.log(JSON.stringify({ ...outcome, projectChecks: projectChecks ?? 'not run (no point)', raw, gated, RAW_POINTS, POINTS, CRITICAL }, null, 2))
