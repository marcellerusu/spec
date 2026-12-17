// usage: tsx src/cli.ts <app.spec> <app.html> [--runs N]

import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { openRunner } from './browser.ts'
import { compile } from './lang/compile.ts'
import type { FailureReport, Result } from './run.ts'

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

type Mark = '✓' | '✗' | '?'
const mark = (r: Result): Mark => (r.failures.length ? '✗' : r.passed ? '✓' : '?')

/** One line for each declaration: the worst of its results, when its enum inputs gave it several. */
function list(title: string, kind: Result['kind']) {
  const marks = new Map<string, Mark[]>()
  for (const r of results) if (r.kind === kind) marks.set(r.decl, [...(marks.get(r.decl) ?? []), mark(r)])
  if (!marks.size) return
  console.log(title)
  for (const [name, all] of marks) console.log(`  ${(['✗', '?'] as const).find((m) => all.includes(m)) ?? '✓'} ${name}`)
  console.log()
}
list('invariants', 'invariant')
list('behaviours', 'behaviour')

// the same failure usually happens in many runs and behaviours: the one that took the fewest steps is enough
const failures = new Map<string, FailureReport>()
for (const f of results.flatMap((r) => r.failures)) {
  const key = `${f.where.line} ${f.message}`
  const shown = failures.get(key)
  if (!shown || f.steps.length < shown.steps.length) failures.set(key, f)
}
if (failures.size) {
  console.log('failed')
  for (const f of failures.values()) {
    console.log(`  ${f.message}\n    at ${f.where.file}:${f.where.line}: ${f.where.code}`)
    for (const s of f.steps) console.log(`    in ${s.name} with ${JSON.stringify(s.values)}`)
    for (const e of f.errors) console.log(`    page error: ${e}`)
    if (f.readsHover) console.log(`    note: the app's script looked for \`:hover\`, which the runner can't set. It has to use mouse or pointer events`)
  }
  console.log()
}

const unchecked = results.filter((r) => mark(r) === '?')
if (unchecked.length) {
  console.log('never checked')
  for (const r of unchecked) console.log(`  ? ${r.name}`)
  console.log()
}

// a skipped run did nothing
const ran = results.reduce((sum, r) => sum + (r.kind === 'behaviour' ? runs - r.skipped : 0), 0)
console.log(`${ran} ${ran === 1 ? 'run' : 'runs'}`)
process.exit(results.every((r) => mark(r) === '✓') ? 0 : 1)
