import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from 'playwright'
import { display, varsOf, type Base, type Pattern } from './pattern.ts'

export const ENGINE = readFileSync(new URL('./engine.js', import.meta.url), 'utf8')

const QUIET_MS = 100
const TIMEOUT_MS = 5000

// ---- current page (set by the runner) ---------------------------------------

let current: Page | undefined
export const setPage = (page: Page | undefined) => (current = page)
const page = () => {
  if (!current) throw new Error('find/findAll/click can only be used while a behaviour is running')
  return current
}

// ---- outcomes ---------------------------------------------------------------

export type Where = { file: string; line: number; code: string }

/** A failed `assume`: this run is skipped, including every parent behaviour. */
export class Skip extends Error {}

/** A failed `assert` (or an action that couldn't happen): the app is wrong. */
export class Failure extends Error {
  trail: { name: string; c: unknown }[] = []
  constructor(message: string, readonly where?: Where) {
    super(message)
  }
}

const LIB = fileURLToPath(new URL('.', import.meta.url))

// the first stack frame outside this library: the spec line that called us
function caller(): Where | undefined {
  for (const line of new Error().stack!.split('\n').slice(1)) {
    const m = line.match(/(file:\/\/[^\s)]+|\/[^\s)]+):(\d+):\d+\)?$/)
    if (!m) continue
    const file = m[1].startsWith('file://') ? fileURLToPath(m[1]) : m[1]
    if (file.startsWith(LIB) || file.includes('node_modules')) continue
    const n = Number(m[2])
    const code = readFileSync(file, 'utf8').split('\n')[n - 1]?.trim() ?? ''
    return { file: relative(process.cwd(), file), line: n, code }
  }
}

export function assume(condition: boolean): void {
  if (!condition) throw new Skip('assume failed')
}

export function assert(condition: boolean, message = 'assert failed'): void {
  if (!condition) throw new Failure(message, caller())
}

// ---- queries ----------------------------------------------------------------

export async function findAll<V>(p: Base<V>): Promise<V[]> {
  return page().evaluate(`(${ENGINE}).findAll(${JSON.stringify(p.node)})`)
}

export async function find(p: Base<any>): Promise<boolean> {
  return (await findAll(p)).length > 0
}

// ---- actions ----------------------------------------------------------------

export async function click(p: Base<{}>, options: { wait?: number } = {}): Promise<void> {
  await press('click', 'left', p, options, caller())
}

/** Like `click`, with the right mouse button (fires `contextmenu`, e.g. to flag a cell). */
export async function rightClick(p: Base<{}>, options: { wait?: number } = {}): Promise<void> {
  await press('rightClick', 'right', p, options, caller())
}

async function press(name: string, button: 'left' | 'right', p: Base<{}>, options: { wait?: number }, where?: Where) {
  if (varsOf(p.node).length) throw new Error(`${name}: pattern has free variables, fill them first: ${display(p.node)}`)
  const target = page().locator(`spec=${encodeURIComponent(JSON.stringify(p.node))}`)
  const n = await target.count()
  if (n !== 1) throw new Failure(`${name}: expected exactly 1 element matching ${display(p.node)}, found ${n}`, where)
  await target.click({ button, timeout: TIMEOUT_MS })
  await settle(options.wait ?? QUIET_MS, where)
}

// resolves once the DOM has gone `quiet` ms without a mutation.
// (A string, not a function: the TS transpiler would rewrite a function in ways
// that break once it's sent to the page.)
async function settle(quiet: number, where?: Where): Promise<void> {
  const settled = await page().evaluate(`new Promise((resolve) => {
    let timer
    const finish = (ok) => { observer.disconnect(); clearTimeout(timer); clearTimeout(limit); resolve(ok) }
    const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(() => finish(true), ${quiet}) })
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
    timer = setTimeout(() => finish(true), ${quiet})
    const limit = setTimeout(() => finish(false), ${TIMEOUT_MS})
  })`)
  if (!settled) throw new Failure(`page kept changing for ${TIMEOUT_MS}ms after the action`, where)
}

// ---- behaviours -------------------------------------------------------------

const BEHAVIOUR = Symbol.for('spec.behaviour')

export type Behaviour<V> = ((c?: V) => Promise<void>) & { [BEHAVIOUR]: true; specName: string }

export const isBehaviour = (x: unknown): x is Behaviour<unknown> => typeof x === 'function' && BEHAVIOUR in x

export function pre<V>(p: Pattern<V>, body: (c: V) => Promise<void>): Behaviour<V> {
  const apply = (c: V): Base<any> => (typeof p === 'function' ? (p as any)(c) : p)

  const behaviour: Behaviour<V> = Object.assign(async (c?: V) => {
    if (c === undefined) {
      const all = await findAll(p)
      if (!all.length) throw new Skip(`nothing on the page matches ${display(p.node)}`)
      c = all[Math.floor(Math.random() * all.length)]
    } else {
      assume(await find(apply(c)))
    }
    try {
      await body(c)
    } catch (e) {
      if (e instanceof Failure) e.trail.unshift({ name: behaviour.specName, c })
      throw e
    }
  }, { [BEHAVIOUR]: true as const, specName: '(anonymous)' })
  return behaviour
}
