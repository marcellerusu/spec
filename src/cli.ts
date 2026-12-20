// usage: tsx src/cli.ts <app.spec> <app.html> [--walks N] [--steps N] [--seed N] [--debug]

import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { openDebugger, openRunner } from './browser.ts'
import { compile } from './lang/compile.ts'
import type { FailureReport, Result } from './run.ts'

const USAGE = 'usage: tsx src/cli.ts <app.spec> <app.html> [--walks N] [--steps N] [--seed N] [--debug]'
const DEFAULT = { walks: 20, steps: 20 }
let args
try {
  args = parseArgs({
    allowPositionals: true,
    options: { walks: { type: 'string', default: String(DEFAULT.walks) }, steps: { type: 'string', default: String(DEFAULT.steps) }, seed: { type: 'string' }, debug: { type: 'boolean' } },
  })
} catch (e) {
  console.error(`${(e as Error).message}\n${USAGE}`)
  process.exit(2)
}
const { values, positionals } = args
const [spec, app] = positionals
const walks = Number(values.walks)
const steps = Number(values.steps)
// a new one each time, unless it's given to run some walks again
const seed = values.seed === undefined ? Math.floor(Math.random() * 2 ** 31) : Number(values.seed)
if (!spec || !app || !(walks > 0) || !(steps > 0) || !(Number.isInteger(seed) && seed >= 0)) {
  console.error(USAGE)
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

// the walk with this seed, as `rerun` runs it, in a browser to step through. It ignores `--walks`
if (values.debug) {
  console.log(`debugging the walk with seed ${seed}. Close the window to stop`)
  await openDebugger(src, spec, html, seed, steps)
  process.exit(0)
}

const runner = await openRunner()
const { results, steps: taken } = await runner.run(src, spec, html, { walks, steps, seed })
await runner.close()

/** The command that runs one walk again: with its seed, it does and shrinks the same */
function rerun(seed: number) {
  const arg = (a: string) => (/^[\w./:@%+=-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`)
  const extra = steps === DEFAULT.steps ? [] : ['--steps', String(steps)]
  return ['npx tsx src/cli.ts', arg(spec), arg(app), '--seed', String(seed), '--walks', '1', ...extra].join(' ')
}

type Mark = '✓' | '✗' | '?'
const mark = (r: Result): Mark => (r.failures.length ? '✗' : r.passed ? '✓' : '?')

/** One line for each declaration: the worst of its results, when its enum inputs gave it several, and how often it held or got to its end, so a rare one stands out. */
function list(title: string, kind: Result['kind']) {
  const marks = new Map<string, Mark[]>()
  for (const r of results) if (r.kind === kind) marks.set(r.decl, [...(marks.get(r.decl) ?? []), mark(r)])
  if (!marks.size) return
  console.log(title)
  const times = new Map<string, number>()
  for (const r of results) if (r.kind === kind) times.set(r.decl, (times.get(r.decl) ?? 0) + r.passed)
  for (const [name, all] of marks) console.log(`  ${(['✗', '?'] as const).find((m) => all.includes(m)) ?? '✓'} ${name} ×${times.get(name)}`)
  console.log()
}
list('invariants', 'invariant')
list('behaviours', 'behaviour')

// the same failure usually happens in many walks and behaviours: the one with the fewest steps, then the fewest calls inside its last, is enough
const failures = new Map<string, FailureReport>()
const shorter = (a: FailureReport, b: FailureReport) => a.walk.calls.length - b.walk.calls.length || a.steps.length - b.steps.length
for (const f of results.flatMap((r) => r.failures)) {
  const key = `${f.where.line} ${f.message}`
  const shown = failures.get(key)
  if (!shown || shorter(f, shown) < 0) failures.set(key, f)
}
if (failures.size) {
  console.log('failed')
  for (const f of failures.values()) {
    console.log(`  ${f.message}\n    at ${f.where.file}:${f.where.line}: ${f.where.code}`)
    for (const s of f.steps) console.log(`    in ${s.name} with ${JSON.stringify(s.values)}`)
    for (const e of f.errors) console.log(`    page error: ${e}`)
    if (f.readsHover) console.log(`    note: the app's script looked for \`:hover\`, which the runner can't set. It has to use mouse or pointer events`)
    const { calls, from } = f.walk
    if (calls.length) {
      const shrunk = calls.length < from ? `, shrunk from ${from}` : ''
      console.log(`    after ${calls.length} ${calls.length === 1 ? 'step' : 'steps'}${shrunk}. The last one fails:`)
      for (const c of calls) console.log(`      ${c}`)
    }
    console.log(`    rerun: ${rerun(f.walk.seed)}`)
  }
  console.log()
}

const unchecked = results.filter((r) => mark(r) === '?')
if (unchecked.length) {
  console.log('never checked')
  for (const r of unchecked) console.log(`  ? ${r.name}`)
  console.log()
}

console.log(`${walks} ${walks === 1 ? 'walk' : 'walks'}, ${taken} ${taken === 1 ? 'step' : 'steps'}, seed ${seed}`)
process.exit(results.every((r) => mark(r) === '✓') ? 0 : 1)
