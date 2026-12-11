import { chromium, selectors } from 'playwright'
import { ENGINE, Failure, Skip, isBehaviour, setPage, start, type Behaviour, type Where } from './runtime.ts'

export type FailureReport = {
  message: string
  where?: Where
  trail: { name: string; c: unknown }[]
  pageErrors: string[]
  count: number
}

export type Result = {
  name: string
  passed: number
  skipped: number
  failed: number
  failures: FailureReport[]
  /** why runs were skipped, with how many runs each */
  skips: { reason: string; count: number }[]
}

let registered = false

/** Runs every behaviour in `module` against the app at `url`, reloading the page for each run. */
export async function run(module: Record<string, unknown>, url: string, { runs = 20 } = {}): Promise<Result[]> {
  if (!registered) await selectors.register('spec', { content: ENGINE })
  registered = true

  const behaviours = Object.entries(module).filter((e): e is [string, Behaviour<unknown>] => isBehaviour(e[1]))
  for (const [name, b] of behaviours) b.specName = name

  const browser = await chromium.launch()
  const page = await browser.newPage()
  let pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))

  const results: Result[] = []
  try {
    for (const [name, behaviour] of behaviours) {
      const result: Result = { name, passed: 0, skipped: 0, failed: 0, failures: [], skips: [] }
      for (let i = 0; i < runs; i++) {
        pageErrors = []
        await page.goto(url)
        setPage(page)
        try {
          await start(behaviour)
          result.passed++
        } catch (e) {
          if (e instanceof Skip) {
            result.skipped++
            const same = result.skips.find((s) => s.reason === e.message)
            if (same) same.count++
            else result.skips.push({ reason: e.message, count: 1 })
            continue
          }
          result.failed++
          const f = e instanceof Failure ? e : new Failure(e instanceof Error ? e.message : String(e))
          const same = result.failures.find((r) => r.message === f.message && r.where?.line === f.where?.line)
          if (same) same.count++
          else result.failures.push({ message: f.message, where: f.where, trail: f.trail, pageErrors, count: 1 })
        } finally {
          setPage(undefined)
        }
      }
      results.push(result)
    }
  } finally {
    await browser.close()
  }
  return results
}

export function report(results: Result[]): string {
  const out: string[] = []
  for (const r of results) {
    const mark = r.failed ? '✗' : r.passed ? '✓' : '?'
    out.push(`${mark} ${r.name}: ${r.passed} passed, ${r.skipped} skipped, ${r.failed} failed`)
    if (!r.failed && !r.passed) out.push(`    every run was skipped, so nothing was checked`)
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
