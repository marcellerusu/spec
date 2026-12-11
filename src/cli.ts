// usage: tsx src/cli.ts <spec.tsx> <app.html> [--runs N]
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { report, run } from './run.ts'

const args = process.argv.slice(2)
const runsFlag = args.indexOf('--runs')
const runs = runsFlag >= 0 ? Number(args.splice(runsFlag, 2)[1]) : 20
const [spec, app] = args
if (!spec || !app) {
  console.error('usage: tsx src/cli.ts <spec.tsx> <app.html> [--runs N]')
  process.exit(2)
}

const module = await import(pathToFileURL(resolve(spec)).href)
const results = await run(module, pathToFileURL(resolve(app)).href, { runs })
console.log(report(results))
process.exit(results.some((r) => r.failed) ? 1 : 0)
