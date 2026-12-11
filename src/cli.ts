// usage: tsx src/cli.ts <spec.tsx> <app.html> [--runs N] [--concurrency N]
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { report, run } from './run.ts'

const args = process.argv.slice(2)
const flag = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? Number(args.splice(i, 2)[1]) : undefined
}
const runs = flag('--runs') ?? 20
const concurrency = flag('--concurrency')
const [spec, app] = args
if (!spec || !app) {
  console.error('usage: tsx src/cli.ts <spec.tsx> <app.html> [--runs N] [--concurrency N]')
  process.exit(2)
}

const module = await import(pathToFileURL(resolve(spec)).href)
const results = await run(module, pathToFileURL(resolve(app)).href, { runs, ...(concurrency && { concurrency }) })
console.log(report(results))
process.exit(results.some((r) => r.failed) ? 1 : 0)
