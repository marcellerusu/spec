import { availableParallelism } from 'node:os'
import { chromium, selectors, type Page } from 'playwright'
import { ENGINE, Failure, Skip, Violation, isBehaviour, isInvariant, nameOf, newRun, start, withPage, type Behaviour, type Invariant, type Run, type Where } from './runtime.ts'

export type FailureReport = {
  message: string
  where?: Where
  trail: { name: string; c: unknown }[]
  pageErrors: string[]
  count: number
}

/** For an invariant, what's counted is checks, not runs: `skipped` ones had nothing on the page to check. */
export type Result = {
  kind: 'behaviour' | 'invariant'
  name: string
  passed: number
  skipped: number
  failed: number
  /** runs of a behaviour cut short because an invariant failed (reported under the invariant) */
  stopped: number
  failures: FailureReport[]
  /** why runs were skipped, with how many runs each */
  skips: { reason: string; count: number }[]
  /** calls made to it by other behaviours, whatever the outcome of the run they were part of */
  calledBy: { name: string; passed: number; failed: number }[]
}

let registered = false

/**
 * Runs every behaviour in `module` against the app at `url`, reloading the page for each run.
 * One with inputs (see `cases`) is run, and reported, once for each combination of them.
 * Invariants in `module` are checked during all of them, on load and after every action.
 * Runs are independent, so up to `concurrency` of them go at once, each on its own page.
 */
export async function run(
  module: Record<string, unknown>,
  url: string,
  { runs = 20, concurrency = Math.min(8, availableParallelism()) } = {},
): Promise<Result[]> {
  if (!registered) await selectors.register('spec', { content: ENGINE })
  registered = true

  const behaviours = Object.entries(module).filter((e): e is [string, Behaviour<unknown>] => isBehaviour(e[1]))
  for (const [name, b] of behaviours) b.specName = name

  const invariants = Object.entries(module).filter((e): e is [string, Invariant] => isInvariant(e[1]))
  for (const [name, inv] of invariants) inv.specName = name

  const empty = (kind: Result['kind'], name: string): Result =>
    ({ kind, name, passed: 0, skipped: 0, failed: 0, stopped: 0, failures: [], skips: [], calledBy: [] })
  const variants = behaviours.flatMap(([, behaviour]) => behaviour.cases.map((inputs) => ({ behaviour, inputs })))
  const results = variants.map(({ behaviour, inputs }) => empty('behaviour', nameOf(behaviour, inputs)))
  const held = new Map(invariants.map(([name, inv]) => [inv, empty('invariant', name)]))
  const jobs = variants.flatMap((_, b) => Array.from({ length: runs }, () => b))

  const browser = await chromium.launch()
  try {
    const worker = async () => {
      const page = await browser.newPage()
      let pageErrors: string[] = []
      page.on('pageerror', (e) => pageErrors.push(e.message))
      for (let b = jobs.shift(); b !== undefined; b = jobs.shift()) {
        pageErrors = []
        await page.goto(url)
        const run = newRun([...held.keys()])
        const e = await outcome(page, variants[b], run)
        for (const { invariant, applied } of run.checks) held.get(invariant)![applied ? 'passed' : 'skipped']++
        if (e instanceof Violation) {
          results[b].stopped++
          for (const { invariant, failure } of e.broken) record(held.get(invariant)!, failure, pageErrors)
        } else record(results[b], e, pageErrors)
        recordCalls(results, run)
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, jobs.length)) }, worker))
  } finally {
    await browser.close()
  }
  return [...results, ...held.values()]
}

const outcome = (page: Page, { behaviour, inputs }: { behaviour: Behaviour<unknown>; inputs: Record<string, string> }, run: Run): Promise<unknown> =>
  withPage(page, () => start(behaviour, run, inputs)).then(
    () => undefined,
    (e) => e,
  )

function record(result: Result, e: unknown, pageErrors: string[]) {
  if (e === undefined) {
    result.passed++
    return
  }
  if (e instanceof Skip) {
    result.skipped++
    const same = result.skips.find((s) => s.reason === e.message)
    if (same) same.count++
    else result.skips.push({ reason: e.message, count: 1 })
    return
  }
  result.failed++
  const f = e instanceof Failure ? e : new Failure(e instanceof Error ? e.message : String(e))
  const same = result.failures.find((r) => r.message === f.message && r.where?.line === f.where?.line)
  if (same) same.count++
  else result.failures.push({ message: f.message, where: f.where, trail: f.trail, pageErrors, count: 1 })
}

function recordCalls(results: Result[], run: Run) {
  for (const { caller, name, ok } of run.calls) {
    const result = results.find((r) => r.name === name)
    if (!result) continue // not exported, so it has no line in the report
    let by = result.calledBy.find((c) => c.name === caller)
    if (!by) result.calledBy.push((by = { name: caller, passed: 0, failed: 0 }))
    if (ok) by.passed++
    else by.failed++
  }
}

/** `?`: never checked, neither in its own runs nor when called by another behaviour. Only `✓` is a success. */
export function verdict(r: Result): '✓' | '✗' | '?' {
  if (r.failed || r.calledBy.some((c) => c.failed)) return '✗'
  return r.passed || r.calledBy.some((c) => c.passed) ? '✓' : '?'
}

export function report(results: Result[]): string {
  const out: string[] = []
  for (const r of results) {
    const mark = verdict(r)
    if (r.kind === 'invariant') {
      out.push(`${mark} ${r.name} (invariant): ${r.passed} checks passed, ${r.failed} failed`)
      if (r.skipped) out.push(`    nothing on the page to check it on: ${r.skipped} checks`)
      else if (mark === '?') out.push(`    never checked: no behaviour ran`)
    } else {
      out.push(`${mark} ${r.name}: ${r.passed} passed, ${r.skipped} skipped, ${r.failed} failed${r.stopped ? `, ${r.stopped} stopped by a failed invariant` : ''}`)
    }
    for (const c of r.calledBy) out.push(`    called by ${c.name}: ${c.passed} passed, ${c.failed} failed`)
    if (r.kind === 'behaviour' && mark === '?') out.push(`    every run was ${r.stopped ? 'stopped or ' : ''}skipped, so nothing was checked`)
    for (const s of r.skips) out.push(`    skipped: ${s.reason}${s.count > 1 ? ` (${s.count} runs)` : ''}`)
    for (const f of r.failures) {
      out.push(`    ${f.message}${f.count > 1 ? ` (${f.count} runs)` : ''}`)
      if (f.where) out.push(`      at ${f.where.file}:${f.where.line}`, `        ${f.where.code}`)
      for (const t of f.trail) out.push(`      in ${t.name} with ${JSON.stringify(t.c)}`)
      for (const e of f.pageErrors) out.push(`      page error: ${e}`)
    }
  }
  return out.join('\n')
}
