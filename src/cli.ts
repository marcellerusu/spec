// usage: tsx src/cli.ts <spec.tsx | spec.spec> <app.html> [--runs N] [--concurrency N]
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileFile } from './lang/compile.ts'
import { report, run, verdict } from './run.ts'

const args = process.argv.slice(2)
const flag = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? Number(args.splice(i, 2)[1]) : undefined
}
const runs = flag('--runs') ?? 20
const concurrency = flag('--concurrency')
const [spec, app] = args
if (!spec || !app) {
  console.error('usage: tsx src/cli.ts <spec.tsx | spec.spec> <app.html> [--runs N] [--concurrency N]')
  process.exit(2)
}

let module: Record<string, unknown>
if (spec.endsWith('.spec')) {
  try {
    module = compileFile(resolve(spec))
  } catch (e) {
    console.error((e as Error).message)
    process.exit(2)
  }
} else module = await import(pathToFileURL(resolve(spec)).href)
const results = await run(module, pathToFileURL(resolve(app)).href, { runs, ...(concurrency && { concurrency }) })
console.log(report(results))
process.exit(results.every((r) => verdict(r) === '✓') ? 0 : 1)
