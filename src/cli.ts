// usage: tsx src/cli.ts <app.spec> <app.html> [--runs N]

import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { openRunner } from './browser.ts'
import { compile } from './lang/compile.ts'
import type { Result } from './run.ts'

const { values, positionals } = parseArgs({ allowPositionals: true, options: { runs: { type: 'string', default: '20' } } })
const [spec, app] = positionals
const runs = Number(values.runs)
if (!spec || !app || !(runs > 0)) {
  console.error('usage: tsx src/cli.ts <app.spec> <app.html> [--runs N]')
  process.exit(2)
}
const src = readFileSync(spec, 'utf8')
const html = readFileSync(app, 'utf8')
try {
  compile(src, spec) // the browser does it again: this is to report mistakes in the spec
} catch (e) {
  console.error((e as Error).message)
  process.exit(2)
}

const runner = await openRunner()
const results = await runner.run(src, spec, html, runs)
await runner.close()

const ok = (r: Result) => r.passed > 0 && !r.failures.length
for (const r of results) {
  console.log(`${ok(r) ? '✓' : r.failures.length ? '✗' : '?'} ${r.name}: ${r.passed} passed, ${r.skipped} skipped, ${r.failures.length} failed`)
  if (!r.passed && !r.failures.length) console.log('    never checked: every run was skipped')
  // the same failure usually happens in many runs: one of each is enough
  for (const f of new Map(r.failures.map((f) => [f.message + f.where.line, f])).values()) {
    console.log(`    ${f.message}\n      at ${f.where.file}:${f.where.line}: ${f.where.code}`)
    for (const s of f.steps) console.log(`      in ${s.name} with ${JSON.stringify(s.values)}`)
    for (const e of f.errors) console.log(`      page error: ${e}`)
    if (f.readsHover) console.log(`      note: the app's script looked for \`:hover\`, which the runner can't set. It has to use mouse or pointer events`)
  }
}
process.exit(results.every(ok) ? 0 : 1)
