import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from 'playwright'
import { display, varsOf, type Base, type Pattern, type PNode } from './pattern.ts'

export const ENGINE = readFileSync(new URL('./engine.js', import.meta.url), 'utf8')

const QUIET_MS = 100
const TIMEOUT_MS = 5000

// ---- current page (set by the runner) ---------------------------------------

let current: Page | undefined
export const setPage = (page: Page | undefined) => (current = page)
const page = () => {
  if (!current) throw new Error('behaviours can only run while the runner has a page open')
  return current
}

// ---- outcomes ---------------------------------------------------------------

export type Where = { file: string; line: number; code: string }

/** This run can't happen (nothing to pick, or an assume doesn't hold): skipped, not failed. */
export class Skip extends Error {}

/** A failed `assert` (or an action that couldn't happen): the app is wrong. */
export class Failure extends Error {
  trail: { name: string; c: unknown }[] = []
  constructor(message: string, readonly where?: Where) {
    super(message)
  }
}

const LIB = fileURLToPath(new URL('.', import.meta.url))
const sources = new Map<string, string[]>()

// the first stack frame outside this library: the spec line that built the command
function caller(): Where | undefined {
  for (const line of new Error().stack!.split('\n').slice(1)) {
    const m = line.match(/(file:\/\/[^\s)]+|\/[^\s)]+):(\d+):\d+\)?$/)
    if (!m) continue
    const file = m[1].startsWith('file://') ? fileURLToPath(m[1]) : m[1]
    if (file.startsWith(LIB) || file.includes('node_modules')) continue
    const n = Number(m[2])
    if (!sources.has(file)) sources.set(file, readFileSync(file, 'utf8').split('\n'))
    const code = sources.get(file)![n - 1]?.trim() ?? ''
    return { file: relative(process.cwd(), file), line: n, code }
  }
}

// ---- conditions (data) ------------------------------------------------------

/** A yes/no question about the page. Evaluated by the interpreter when it's reached. */
export type Cond = { kind: 'some' | 'none'; node: PNode }

/** Some element matches `p`. */
export const some = (p: Base<any>): Cond => ({ kind: 'some', node: p.node })
/** No element matches `p`. */
export const none = (p: Base<any>): Cond => ({ kind: 'none', node: p.node })

const showCond = (c: Cond) => `${c.kind}(${display(c.node)})`

// ---- commands (data) --------------------------------------------------------

export type Command =
  | { kind: 'assume'; cond: Cond; where?: Where }
  | { kind: 'assert'; cond: Cond; message: string; where?: Where }
  | { kind: 'press'; name: 'click' | 'rightClick'; node: PNode; wait?: number; where?: Where }
  | { kind: 'forAll'; node: PNode; body: (b: any) => Commands; where?: Where }
  | { kind: 'when'; cond: Cond; body: Command[] }
  | { kind: 'call'; behaviour: Behaviour<any>; c?: unknown; where?: Where }

/** A command, or (nested) lists of them. */
export type Commands = Command | readonly Commands[]

const flat = (cs: Commands): Command[] => (Array.isArray(cs) ? cs.flatMap(flat) : [cs as Command])

/** Only allowed at the start of a behaviour. The runner only picks values for which every one holds. */
export const assume = (cond: Cond): Command => ({ kind: 'assume', cond, where: caller() })

export const assert = (cond: Cond, message = 'assert failed'): Command => ({ kind: 'assert', cond, message, where: caller() })

export const click = (p: Base<{}>, options: { wait?: number } = {}): Command => press('click', p, options)

/** Like `click`, with the right mouse button (fires `contextmenu`, e.g. to flag a cell). */
export const rightClick = (p: Base<{}>, options: { wait?: number } = {}): Command => press('rightClick', p, options)

function press(name: 'click' | 'rightClick', p: Base<{}>, options: { wait?: number }): Command {
  if (varsOf(p.node).length) throw new Error(`${name}: pattern has free variables, fill them first: ${display(p.node)}`)
  return { kind: 'press', name, node: p.node, wait: options.wait, where: caller() }
}

/** For every binding of `p`'s variables on the page (read when this is reached), run `body`. */
export const forAll = <V>(p: Base<V>, body: (v: V) => Commands): Command => ({ kind: 'forAll', node: p.node, body, where: caller() })

/** Run `body` only if `cond` holds (checked when this is reached). */
export const when = (cond: Cond, ...body: Commands[]): Command => ({ kind: 'when', cond, body: flat(body) })

// ---- behaviours -------------------------------------------------------------

const BEHAVIOUR = Symbol.for('spec.behaviour')

/** Calling a behaviour builds a `call` command; with no value, the runner picks one. */
export type Behaviour<V> = ((c?: V) => Command) & {
  [BEHAVIOUR]: true
  specName: string
  node: PNode
  apply(c: V): Base<any>
  build(c: V): Command[]
}

export const isBehaviour = (x: unknown): x is Behaviour<unknown> => typeof x === 'function' && BEHAVIOUR in x

export function pre<V>(p: Pattern<V>, body: (c: V) => Commands): Behaviour<V> {
  const behaviour: Behaviour<V> = Object.assign((c?: V): Command => ({ kind: 'call', behaviour, c, where: caller() }), {
    [BEHAVIOUR]: true as const,
    specName: '(anonymous)',
    node: p.node,
    apply: (c: V): Base<any> => (typeof p === 'function' ? (p as any)(c) : p),
    build(c: V): Command[] {
      const cmds = flat(body(c))
      const start = cmds.findIndex((cmd) => cmd.kind !== 'assume')
      for (const cmd of start < 0 ? [] : cmds.slice(start))
        if (cmd.kind === 'assume') throw misplaced(cmd)
      return cmds
    },
  })
  return behaviour
}

const misplaced = (cmd: Command & { kind: 'assume' }) =>
  new Failure(`assume is only allowed at the start of a behaviour, before any other command`, cmd.where)

// ---- interpreter ------------------------------------------------------------

/** Runs a behaviour as the runner does: picks values from the page, then runs it. */
export const start = (b: Behaviour<any>) => enter(b, undefined, false)

/** Runs commands directly (no behaviour around them). */
export const perform = (...cmds: Commands[]) => execAll(flat(cmds), false)

export async function findAll<V>(p: Base<V>): Promise<V[]> {
  return page().evaluate(`(${ENGINE}).findAll(${JSON.stringify(p.node)})`)
}

export async function find(p: Base<any>): Promise<boolean> {
  return (await holds([some(p)]))[0]
}

// evaluates many conditions in one round trip
async function holds(conds: Cond[]): Promise<boolean[]> {
  if (!conds.length) return []
  return page().evaluate(`(${ENGINE}).check(${JSON.stringify(conds)})`)
}

type Guard = { cond: Cond; where?: Where }

// What must hold before `b` can start with `c`, without running anything:
// its pattern (when `c` was given by a caller), its leading assumes, and, if it
// starts by calling another behaviour with given values, that behaviour's guard.
function guardOf(b: Behaviour<any>, c: unknown, given: boolean, where?: Where): Guard[] {
  const out: Guard[] = given ? [{ cond: some(b.apply(c)), where }] : []
  const cmds = b.build(c)
  let i = 0
  for (; cmds[i]?.kind === 'assume'; i++) out.push(cmds[i] as Guard)
  const next = cmds[i]
  if (next?.kind === 'call' && next.c !== undefined) out.push(...guardOf(next.behaviour, next.c, true, next.where))
  return out
}

const describe = (g: Guard) => (g.where ? `${g.where.file}:${g.where.line}: ${g.where.code}` : showCond(g.cond))

// every value of `b`'s pattern on the page whose guard holds; picks one at random
async function choose(b: Behaviour<any>): Promise<unknown> {
  const all = await findAll<unknown>({ node: b.node } as Base<unknown>)
  if (!all.length) throw new Skip(`nothing on the page matches ${display(b.node)}`)
  const guards = all.map((c) => guardOf(b, c, false))
  const ok = await holds(guards.flat().map((g) => g.cond))
  const enabled: unknown[] = []
  const failing = new Map<string, number>()
  let k = 0
  guards.forEach((g, i) => {
    const bad = ok.slice(k, (k += g.length)).indexOf(false)
    if (bad < 0) enabled.push(all[i])
    else failing.set(describe(g[bad]), (failing.get(describe(g[bad])) ?? 0) + 1)
  })
  if (!enabled.length) {
    const [worst] = [...failing].sort((a, b) => b[1] - a[1])[0]
    throw new Skip(`no match for ${display(b.node)} passes its assumes, e.g. ${worst}`)
  }
  return enabled[Math.floor(Math.random() * enabled.length)]
}

// `checked`: the guard is already known to hold (so the leading assumes are skipped)
async function enter(b: Behaviour<any>, c: unknown, checked: boolean, where?: Where): Promise<void> {
  if (c === undefined) c = await choose(b)
  else if (!checked) {
    const guard = guardOf(b, c, true, where)
    const bad = (await holds(guard.map((g) => g.cond))).indexOf(false)
    if (bad >= 0) throw new Skip(`assume failed in ${b.specName}: ${describe(guard[bad])}`)
  }
  try {
    await execAll(b.build(c), true)
  } catch (e) {
    if (e instanceof Failure) e.trail.unshift({ name: b.specName, c })
    throw e
  }
}

async function execAll(cmds: Command[], checked: boolean): Promise<void> {
  let i = 0
  if (checked) {
    while (cmds[i]?.kind === 'assume') i++
    const next = cmds[i]
    if (next?.kind === 'call' && next.c !== undefined) await enter(next.behaviour, next.c, true, next.where), i++
  }
  for (; i < cmds.length; i++) await exec(cmds[i])
}

async function exec(cmd: Command): Promise<void> {
  switch (cmd.kind) {
    case 'assume':
      throw misplaced(cmd)
    case 'assert': {
      const [ok] = await holds([cmd.cond])
      if (!ok) throw new Failure(cmd.message, cmd.where)
      return
    }
    case 'press':
      return pressNow(cmd)
    case 'forAll':
      for (const b of await findAll<unknown>({ node: cmd.node } as Base<unknown>))
        try {
          await execAll(flat(cmd.body(b)), false)
        } catch (e) {
          if (e instanceof Failure) e.trail.unshift({ name: `forAll ${display(cmd.node)}`, c: b })
          throw e
        }
      return
    case 'when': {
      const [ok] = await holds([cmd.cond])
      if (ok) await execAll(cmd.body, false)
      return
    }
    case 'call':
      return enter(cmd.behaviour, cmd.c, false, cmd.where)
  }
}

async function pressNow({ name, node, wait, where }: Command & { kind: 'press' }) {
  const target = page().locator(`spec=${encodeURIComponent(JSON.stringify(node))}`)
  const n = await target.count()
  if (n !== 1) throw new Failure(`${name}: expected exactly 1 element matching ${display(node)}, found ${n}`, where)
  await target.click({ button: name === 'click' ? 'left' : 'right', timeout: TIMEOUT_MS })
  await settle(wait ?? QUIET_MS, where)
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
