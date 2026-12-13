import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from 'playwright'
import { display, varsOf, type Base, type Pattern, type PNode } from './pattern.ts'

export const ENGINE = readFileSync(new URL('./engine.js', import.meta.url), 'utf8')
const SETTLE = readFileSync(new URL('./settle.js', import.meta.url), 'utf8')

const QUIET_MS = 1000 / 30 // once no timers or requests are pending, two frames (at 60fps) with no DOM changes
const TIMEOUT_MS = 5000

// ---- current page (set by the runner) ---------------------------------------

// `withPage` scopes a page to one async call tree, so the runner can run several
// pages at once; `setPage` sets a fallback for code outside any `withPage` (tests).
let fallback: Page | undefined
const scoped = new AsyncLocalStorage<Page>()
export const setPage = (page: Page | undefined) => (fallback = page)
export const withPage = <T>(page: Page, f: () => Promise<T>): Promise<T> => scoped.run(page, f)
const page = () => {
  const current = scoped.getStore() ?? fallback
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

/** Invariants that don't hold: the run stops, and they're what failed, not the behaviour that was running. */
export class Violation extends Error {
  constructor(readonly broken: { invariant: Invariant; failure: Failure }[]) {
    super('an invariant failed')
  }
}

function addTrail(e: unknown, step: Failure['trail'][number]) {
  if (e instanceof Failure) e.trail.unshift(step)
  if (e instanceof Violation) for (const { failure } of e.broken) failure.trail.unshift(step)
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
export type Cond =
  | { kind: 'some' | 'none'; node: PNode }
  | { kind: 'fits'; node: PNode; read: PNode }
  | { kind: 'count'; l: PNode | number; r: PNode | number } // l == r, a pattern being how many elements match it
  | { kind: 'invalid'; message: string; where: Where } // a value had the wrong type: fails the run when it's reached

/** Some element matches `p`. */
export const some = (p: Base<any>): Cond => ({ kind: 'some', node: p.node })
/** No element matches `p`. */
export const none = (p: Base<any>): Cond => ({ kind: 'none', node: p.node })

const showCount = (n: PNode | number) => (typeof n === 'number' ? String(n) : `len(${display(n)})`)
const showCond = (c: Cond) =>
  c.kind === 'fits' ? `every ${display(c.node)} fits ${display(c.read)}`
  : c.kind === 'count' ? `${showCount(c.l)} == ${showCount(c.r)}`
  : c.kind === 'invalid' ? c.message
  : `${c.kind}(${display(c.node)})`

// ---- commands (data) --------------------------------------------------------

export type Command =
  | { kind: 'assume'; cond: Cond; where?: Where }
  | { kind: 'assert'; cond: Cond; message: string; where?: Where }
  | { kind: 'press'; name: 'click' | 'rightClick' | 'hover'; node: PNode; wait?: number; where?: Where }
  | { kind: 'keypress'; key: Key; wait?: number; where?: Where }
  | { kind: 'forAll'; node: PNode; body: (b: any) => Commands; where?: Where; label?: string }
  | { kind: 'pick'; node: PNode; guard: (b: any) => Cond[]; body: (b: any) => Commands; where?: Where; label: string }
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

function press(name: 'click' | 'rightClick' | 'hover', p: Base<{}>, options: { wait?: number }): Command {
  if (varsOf(p.node).length) throw new Error(`${name}: pattern has free variables, fill them first: ${display(p.node)}`)
  return { kind: 'press', name, node: p.node, wait: options.wait, where: caller() }
}

/** Move the mouse over the one element matching `p`. It stays there until something else moves it. */
export const hover = (p: Base<{}>, options: { wait?: number } = {}): Command => press('hover', p, options)

/** The keys a spec can press, and what the browser calls them. */
export const KEYS = {
  space: ' ',
  enter: 'Enter',
  escape: 'Escape',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
} as const
export type Key = keyof typeof KEYS
export const isKey = (name: string): name is Key => Object.hasOwn(KEYS, name)

/** Press and release `key`. It goes to the page: which element it's about is up to the app. */
export const keypress = (key: Key, options: { wait?: number } = {}): Command => ({ kind: 'keypress', key, wait: options.wait, where: caller() })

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
  /** every combination of the values that don't come from the page (one empty combination if they all do) */
  cases: Record<string, string>[]
  apply(c: V): Base<any>
  build(c: V): Command[]
}

export const isBehaviour = (x: unknown): x is Behaviour<unknown> => typeof x === 'function' && BEHAVIOUR in x

export function pre<V>(p: Pattern<V>, body: (c: V) => Commands): Behaviour<V> {
  return behaviour(p.node, (c) => (typeof p === 'function' ? (p as any)(c) : p).node, body)
}

/**
 * A behaviour from parts: `node` lists the candidates on the page (its variables
 * are the behaviour's values), `apply` fills them in, `body` builds the commands.
 * `cases` are the values that can't be read from the page: the runner runs each of them.
 * `pre` and the spec language both build behaviours this way.
 */
export function behaviour<V>(node: PNode, apply: (c: V) => PNode, body: (c: V) => Commands, cases: Behaviour<V>['cases'] = [{}]): Behaviour<V> {
  const behaviour: Behaviour<V> = Object.assign((c?: V): Command => ({ kind: 'call', behaviour, c, where: caller() }), {
    [BEHAVIOUR]: true as const,
    specName: '(anonymous)',
    node,
    cases,
    apply: (c: V): Base<any> => ({ node: apply(c) }) as Base<any>,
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

/** A behaviour's name in the report, with the inputs it ran with: `chord(input: .mouse)`. */
export function nameOf(b: Behaviour<any>, c: unknown): string {
  const inputs = Object.keys(b.cases[0])
  return inputs.length ? `${b.specName}(${inputs.map((k) => `${k}: .${(c as Record<string, unknown>)[k]}`).join(', ')})` : b.specName
}

const misplaced = (cmd: Command & { kind: 'assume' }) =>
  new Failure(`assume is only allowed at the start of a behaviour, before any other command`, cmd.where)

// ---- invariants -------------------------------------------------------------

const INVARIANT = Symbol.for('spec.invariant')

/**
 * Something that's true of the page whenever it's settled: on load and after every action.
 * Unlike a behaviour, it's checked for every match of `node` that passes `guard`, not one picked at random.
 */
export type Invariant = {
  [INVARIANT]: true
  specName: string
  node: PNode
  /** `body` may only contain commands that read the page */
  build(c: any): { guard: Cond[]; body: Command[] }
}

export const isInvariant = (x: unknown): x is Invariant => typeof x === 'object' && x !== null && INVARIANT in x

export const invariant = (node: PNode, build: Invariant['build']): Invariant => ({ [INVARIANT]: true, specName: '(anonymous)', node, build })

// checks every invariant of the current run against the page as it is now
async function checkInvariants(when: string): Promise<void> {
  const { invariants, checks } = current()
  if (!invariants.length) return
  const bindings = await findEach(invariants.map((inv) => inv.node))
  const built = invariants.map((inv, n) => bindings[n].map((c) => ({ c, ...inv.build(c) })))
  const ok = await holds(built.flat().flatMap(({ guard, body }) => [...guard, ...condsOf(body)]))
  const broken: Violation['broken'] = []
  let k = 0
  invariants.forEach((inv, n) => {
    let applied = false
    let failure: Failure | undefined
    for (const { c, guard, body } of built[n]) {
      const guards = ok.slice(k, (k += guard.length))
      const results = ok.slice(k, (k += condsOf(body).length))
      if (failure) continue
      try {
        if (!allPass(guard, guards)) continue
        applied = true
        replay(body, results)
      } catch (e) {
        if (!(e instanceof Failure)) throw e
        failure = new Failure(`${e.message} ${when}`, e.where)
        failure.trail.push({ name: inv.specName, c })
      }
    }
    if (failure) broken.push({ invariant: inv, failure })
    else checks.push({ invariant: inv, applied })
  })
  if (broken.length) throw new Violation(broken)
}

// ---- interpreter ------------------------------------------------------------

/** What has happened so far in one run. */
export type Run = {
  /** an action was performed, so the page is no longer as it loaded */
  acted: boolean
  /** the behaviours being run, outermost first */
  stack: string[]
  /** calls from one behaviour to another that ran to an end (skipped ones aren't listed) */
  calls: { caller: string; name: string; ok: boolean }[]
  /** checked on load and after every action */
  invariants: Invariant[]
  /** each time an invariant held; `applied` is false when nothing on the page matched it */
  checks: { invariant: Invariant; applied: boolean }[]
}
export const newRun = (invariants: Invariant[] = []): Run => ({ acted: false, stack: [], calls: [], invariants, checks: [] })
const runs = new AsyncLocalStorage<Run>()
const current = () => runs.getStore()!

/** Runs a behaviour as the runner does: picks values from the page, then runs it. Without `inputs`, any of its cases can be picked. */
export const start = (b: Behaviour<any>, run = newRun(), inputs?: Record<string, string>) => runs.run(run, async () => {
  await checkInvariants('on page load')
  await enter(b, await choose(b, inputs && [inputs]), true)
})

/** Runs commands directly (no behaviour around them). */
export const perform = (...cmds: Commands[]) => runs.run(newRun(), () => execAll(flat(cmds), false))

export async function findAll<V>(p: Base<V>): Promise<V[]> {
  return page().evaluate(`(${ENGINE}).findAll(${JSON.stringify(p.node)})`)
}

// `findAll` for several patterns, in one round trip
const findEach = (nodes: PNode[]): Promise<unknown[][]> => page().evaluate(`${JSON.stringify(nodes)}.map((${ENGINE}).findAll)`)

export async function find(p: Base<any>): Promise<boolean> {
  return (await holds([some(p)]))[0]
}

// evaluates many conditions in one round trip
async function holds(conds: Cond[]): Promise<boolean[]> {
  if (!conds.length) return []
  return page().evaluate(`(${ENGINE}).check(${JSON.stringify(conds)})`)
}

// `ok` is what `holds` said about `cond`: a condition that couldn't be checked isn't just false
function passes(cond: Cond, ok: boolean): boolean {
  if (cond.kind === 'invalid') throw new Failure(cond.message, cond.where)
  return ok
}

// whether all of `conds` hold, stopping at the first that doesn't
const allPass = (conds: Cond[], ok: boolean[]) => conds.every((c, i) => passes(c, ok[i]))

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
async function choose(b: Behaviour<any>, cases = b.cases): Promise<unknown> {
  const found = await findAll<object>({ node: b.node } as Base<object>)
  if (!found.length) throw new Skip(`nothing on the page matches ${display(b.node)}`)
  const all = found.flatMap((c) => cases.map((inputs) => ({ ...c, ...inputs })))
  const guards = all.map((c) => guardOf(b, c, false))
  const ok = await holds(guards.flat().map((g) => g.cond))
  const enabled: unknown[] = []
  const failing = new Map<string, number>()
  let k = 0
  guards.forEach((g, i) => {
    const bad = ok.slice(k, (k += g.length)).indexOf(false)
    if (bad >= 0) passes(g[bad].cond, false)
    if (bad < 0) enabled.push(all[i])
    else failing.set(describe(g[bad]), (failing.get(describe(g[bad])) ?? 0) + 1)
  })
  if (!enabled.length) {
    const [worst] = [...failing].sort((a, b) => b[1] - a[1])[0]
    throw new Skip(`no match for ${display(b.node)} passes its \`where\`, e.g. ${worst}`)
  }
  return enabled[Math.floor(Math.random() * enabled.length)]
}

// `checked`: the guard is already known to hold (so the leading assumes are skipped)
async function enter(b: Behaviour<any>, c: unknown, checked: boolean, where?: Where): Promise<void> {
  if (c === undefined) c = await choose(b)
  else if (!checked) {
    const guard = guardOf(b, c, true, where)
    const bad = (await holds(guard.map((g) => g.cond))).indexOf(false)
    if (bad >= 0) {
      passes(guard[bad].cond, false)
      const why = `the \`where\` of ${b.specName} doesn't hold: ${describe(guard[bad])}`
      // before any action it's only a bad pick; after one, the page isn't in the state the spec led it to
      throw current().acted ? new Failure(why, where) : new Skip(why)
    }
  }
  const { stack, calls } = current()
  const caller = stack.at(-1)
  const name = nameOf(b, c)
  const done = (ok: boolean) => caller !== undefined && calls.push({ caller, name, ok })
  stack.push(name)
  try {
    await execAll(b.build(c), true)
    done(true)
  } catch (e) {
    addTrail(e, { name: b.specName, c })
    if (!(e instanceof Skip || e instanceof Violation)) done(false)
    throw e
  } finally {
    stack.pop()
  }
}

async function execAll(cmds: Command[], checked: boolean): Promise<void> {
  let i = 0
  if (checked) {
    while (cmds[i]?.kind === 'assume') i++
    const next = cmds[i]
    if (next?.kind === 'call' && next.c !== undefined) await enter(next.behaviour, next.c, true, next.where), i++
  }
  while (i < cmds.length) {
    if (!reads(cmds[i])) {
      await exec(cmds[i++])
      continue
    }
    let j = i
    while (j < cmds.length && reads(cmds[j])) j++
    const run = cmds.slice(i, j)
    replay(run, await holds(condsOf(run)))
    i = j
  }
}

// ---- reads, batched ----------------------------------------------------------
// Commands that only read the page can't change it, so all of their conditions
// are checked in one round trip, then replayed in order: the first assert that
// fails is the one reported, and a `when` that doesn't hold skips its body.

const reads = (cmd: Command): boolean => cmd.kind === 'assert' || (cmd.kind === 'when' && cmd.body.every(reads))

// in the order `replay` consumes them (a `when`'s body counts even if it won't run)
const condsOf = (cmds: Command[]): Cond[] =>
  cmds.flatMap((c) => (c.kind === 'when' ? [c.cond, ...condsOf(c.body)] : c.kind === 'assert' ? [c.cond] : []))

// returns the index of the first result it didn't consume
function replay(cmds: Command[], ok: boolean[], k = 0): number {
  for (const cmd of cmds)
    if (cmd.kind === 'assert') {
      if (!passes(cmd.cond, ok[k++])) throw new Failure(cmd.message, cmd.where)
    } else if (cmd.kind === 'when') {
      if (passes(cmd.cond, ok[k++])) k = replay(cmd.body, ok, k)
      else k += condsOf(cmd.body).length
    }
  return k
}

async function exec(cmd: Command): Promise<void> {
  switch (cmd.kind) {
    case 'assume':
      throw misplaced(cmd)
    case 'assert': {
      const [ok] = await holds([cmd.cond])
      if (!passes(cmd.cond, ok)) throw new Failure(cmd.message, cmd.where)
      return
    }
    case 'press': {
      const { name, node, where } = cmd
      const target = page().locator(`spec=${encodeURIComponent(JSON.stringify(node))}`)
      const n = await target.count()
      if (n !== 1) throw new Failure(`${name}: expected exactly 1 element matching ${display(node)}, found ${n}`, where)
      return act(name, cmd, () =>
        name === 'hover' ? target.hover({ timeout: TIMEOUT_MS }) : target.click({ button: name === 'click' ? 'left' : 'right', timeout: TIMEOUT_MS }),
      )
    }
    case 'keypress':
      return act(`keypress .${cmd.key}`, cmd, () => page().keyboard.press(KEYS[cmd.key]))
    case 'forAll': {
      const bindings = await findAll<unknown>({ node: cmd.node } as Base<unknown>)
      const bodies = bindings.map((b) => flat(cmd.body(b)))
      const inside = <T>(b: unknown, f: () => T): T => {
        try {
          return f()
        } catch (e) {
          addTrail(e, { name: cmd.label ?? `forAll ${display(cmd.node)}`, c: b })
          throw e
        }
      }
      if (bodies.every((body) => body.every(reads))) {
        const ok = await holds(bodies.flatMap(condsOf))
        let k = 0
        bodies.forEach((body, n) => (k = inside(bindings[n], () => replay(body, ok, k))))
        return
      }
      for (const [n, body] of bodies.entries()) await inside(bindings[n], () => execAll(body, false))
      return
    }
    case 'pick': {
      const bindings = await findAll<unknown>({ node: cmd.node } as Base<unknown>)
      const guards = bindings.map((b) => cmd.guard(b))
      const ok = await holds(guards.flat())
      let k = 0
      const enabled = bindings.filter((_, n) => allPass(guards[n], ok.slice(k, (k += guards[n].length))))
      if (!enabled.length) throw new Skip(`nothing to pick: ${cmd.where ? `${cmd.where.file}:${cmd.where.line}: ` : ''}${cmd.label}`)
      const b = enabled[Math.floor(Math.random() * enabled.length)]
      try {
        await execAll(flat(cmd.body(b)), false)
      } catch (e) {
        addTrail(e, { name: cmd.label, c: b })
        throw e
      }
      return
    }
    case 'when': {
      const [ok] = await holds([cmd.cond])
      if (passes(cmd.cond, ok)) await execAll(cmd.body, false)
      return
    }
    case 'call':
      return enter(cmd.behaviour, cmd.c, false, cmd.where)
  }
}

// does something to the page, waits for it to settle, then checks the invariants
async function act(name: string, { wait, where }: { wait?: number; where?: Where }, action: () => Promise<void>) {
  current().acted = true
  // armed before the action, so the work it starts (timers, requests) is seen
  await page().evaluate(`(${SETTLE}).arm()`)
  await action()
  const why = await page().evaluate(`(${SETTLE}).wait(${wait ?? QUIET_MS}, ${TIMEOUT_MS})`)
  if (why) throw new Failure(`page didn't settle within ${TIMEOUT_MS}ms after the action: ${why}`, where)
  const at = where ? ` (${where.file}:${where.line}: ${where.code})` : ''
  await checkInvariants(`after ${name} in ${current().stack.at(-1) ?? 'the run'}${at}`)
}
