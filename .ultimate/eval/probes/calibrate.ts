import { resolve } from 'node:path'
import * as joj from './joj.ts'
import * as redirects from './redirects.ts'

const [task, checkout] = process.argv.slice(2)
if ((task !== 'redirects' && task !== 'joj') || !checkout) {
  throw new Error('Usage: node calibrate.ts <redirects|joj> <installed scratch checkout>')
}
const { accept, POINTS, CRITICAL } = task === 'redirects' ? redirects : joj
const outcome = await accept('', '', AbortSignal.timeout(180_000), resolve(checkout))
console.log(JSON.stringify({ ...outcome, POINTS, CRITICAL }, null, 2))
