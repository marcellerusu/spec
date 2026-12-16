import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import fc from 'fast-check'
import type { Locator, Page } from 'playwright'
import { display, type PNode } from './pattern.ts'

export const ENGINE = readFileSync(new URL('./engine.js', import.meta.url), 'utf8')
const SETTLE = readFileSync(new URL('./settle.js', import.meta.url), 'utf8')

const QUIET_MS = 1000 / 30 // once no timers or requests are pending, two frames (at 60fps) with no DOM changes
const TIMEOUT_MS = 5000
const DRAG_STEPS = 5 // mouse moves in a drag: many apps only start one once the mouse has moved a few pixels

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

// ---- conditions (data) ------------------------------------------------------

/** A yes/no question about the page. Evaluated by the interpreter when it's reached. */
export type Cond =
  | { kind: 'some' | 'none'; node: PNode }
  | { kind: 'fits'; node: PNode; read: PNode }
  | { kind: 'count'; l: PNode | number; r: PNode | number } // l == r, a pattern being how many elements match it
  | { kind: 'known'; ok: boolean } // a comparison of values, which doesn't depend on the page
  | { kind: 'invalid'; message: string; where: Where } // a value had the wrong type: fails the run when it's reached

// ---- commands (data) --------------------------------------------------------

export type Command =
  | { kind: 'assume'; cond: Cond; where: Where } // only at the start of a behaviour: the rest of its `where`
  | { kind: 'assert'; cond: Cond; message: string; where: Where }
  | { kind: 'press'; name: 'click' | 'right click' | 'hover'; node: PNode; where: Where }
  | { kind: 'drag'; node: PNode; to: PNode; where: Where }
  | { kind: 'type'; text: string; node: PNode; where: Where } // replaces what's in the field
  | { kind: 'keypress'; key: Key; where: Where }
  | { kind: 'forAll'; node: PNode; body: (b: Values) => Command[]; where: Where; label: string }
  | { kind: 'pick'; node: PNode; guard: (b: Values) => Cond[]; body: (b: Values) => Command[]; where: Where; label: string }
  | { kind: 'when'; cond: Cond; body: Command[] }
  | { kind: 'call'; behaviour: Behaviour; c: Values; where: Where }

/** Values by name, for parameters or the names in a `for` or `pick`. */
export type Values = Record<string, unknown>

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

// ---- behaviours -------------------------------------------------------------

/** The values a run can get for a parameter that isn't read from the page. */
export const GENERATORS = {
  nat: fc.nat(),
  bool: fc.boolean(),
  // text as a page shows it, or it couldn't be found again: not empty, and no spaces to drop.
  // longer than fast-check's default, which rarely finds an app that doesn't escape its HTML
  string: fc
    .string({ minLength: 1, size: 'medium' })
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s !== ''),
}

export type Generated = { name: string; type: keyof typeof GENERATORS }

const generate = (params: Generated[]): Values =>
  Object.fromEntries(params.map(({ name, type }) => [name, fc.sample<unknown>(GENERATORS[type], 1)[0]]))

export type Behaviour = {
  kind: 'behaviour'
  name: string
  /** lists the candidates on the page: its variables are the behaviour's values */
  node: PNode
  /** the line `node` comes from */
  where: Where
  /** every combination of its enum inputs (one empty combination if it has none) */
  cases: Record<string, string>[]
  /** its other inputs: each run gets a random value for them */
  generated: Generated[]
  /** `node` with its variables filled in */
  apply(c: Values): PNode
  build(c: Values): Command[]
}

/** A behaviour's name in the report, with the inputs it ran with: `chord(input: .mouse)`. */
export function nameOf(b: Behaviour, c: Values): string {
  const inputs = Object.keys(b.cases[0])
  return inputs.length ? `${b.name}(${inputs.map((k) => `${k}: .${c[k]}`).join(', ')})` : b.name
}

// ---- invariants -------------------------------------------------------------

/**
 * Something that's true of the page whenever it's settled: on load and after every action.
 * Unlike a behaviour, it's checked for every match of `node` that passes `guard`, not one picked at random.
 */
export type Invariant = {
  kind: 'invariant'
  name: string
  node: PNode
  /** the line `node` comes from */
  where: Where
  /** `body` may only contain commands that read the page */
  build(c: Values): { guard: Cond[]; body: Command[] }
}

// checks every invariant of the current run against the page as it is now
async function checkInvariants(when: string): Promise<void> {
  const { invariants, checks } = current()
  if (!invariants.length) return
  const matches = await findEach(invariants.map((inv) => inv.node))
  const bindings = matches.map((r) => ('found' in r ? r.found : []))
  const built = invariants.map((inv, n) => bindings[n].map((c) => ({ c, ...inv.build(c) })))
  // a `for` has to read the page before its conditions are known, so a body with one runs on its own
  const batched = (body: Command[]) => (body.every(reads) ? condsOf(body) : [])
  const ok = await holds(built.flat().flatMap(({ guard, body }) => [...guard, ...batched(body)]))
  const broken: Violation['broken'] = []
  let k = 0
  for (const [n, inv] of invariants.entries()) {
    let applied = false
    let failure: Failure | undefined
    for (const { c, guard, body } of built[n]) {
      const guards = ok.slice(k, (k += guard.length))
      const results = ok.slice(k, (k += batched(body).length))
      if (failure) continue
      try {
        if (!allPass(guard, guards)) continue
        applied = true
        if (body.every(reads)) replay(body, results)
        else await execAll(body)
      } catch (e) {
        if (!(e instanceof Failure)) throw e
        failure = new Failure(`${e.message} ${when}`, e.where)
        failure.trail.push({ name: inv.name, c }, ...e.trail)
      }
    }
    const read = matches[n]
    if ('ambiguous' in read) {
      const e = ambiguous(read, inv.node, inv.where)
      failure = new Failure(`${e.message} ${when}`, e.where)
      failure.trail.push({ name: inv.name, c: {} })
    }
    if (failure) broken.push({ invariant: inv, failure })
    else checks.push({ invariant: inv, applied })
  }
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
export const start = (b: Behaviour, run = newRun(), inputs?: Record<string, string>) => runs.run(run, async () => {
  await checkInvariants('on page load')
  await enter(b, await choose(b, inputs && [inputs]))
})

export const findAll = async (node: PNode, where?: Where): Promise<Values[]> => {
  const [read] = await findEach([node])
  if ('ambiguous' in read) throw ambiguous(read, node, where)
  return read.found
}

type Ambiguous = { ambiguous: { name: string; values: unknown[] } }
const ambiguous = ({ ambiguous: { name, values } }: Ambiguous, node: PNode, where?: Where) =>
  new Failure(`\`${name}\` could be ${values.map((v) => JSON.stringify(v)).join(' or ')} in one element matching ${display(node)}: make the pattern more specific`, where)

// what `findAll` reads, for several patterns in one round trip
const findEach = (nodes: PNode[]): Promise<({ found: Values[] } | Ambiguous)[]> => page().evaluate(`${JSON.stringify(nodes)}.map((${ENGINE}).findAll)`)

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

type Guard = { cond: Cond; where: Where }

// What must hold before `b` can start with `c`, without running anything:
// its pattern (when `c` was given by a `call`), its leading assumes, and, if it
// starts by calling another behaviour, that behaviour's guard.
function guardOf(b: Behaviour, c: Values, call?: Where): Guard[] {
  const out: Guard[] = call ? [{ cond: { kind: 'some', node: b.apply(c) }, where: call }] : []
  for (const cmd of b.build(c)) {
    if (cmd.kind === 'call') out.push(...guardOf(cmd.behaviour, cmd.c, cmd.where))
    if (cmd.kind !== 'assume') break
    out.push(cmd)
  }
  return out
}

const describe = ({ where }: Guard) => `${where.file}:${where.line}: ${where.code}`

// every value of `b`'s pattern on the page (with generated values for what it doesn't read)
// whose guard holds; picks one at random
async function choose(b: Behaviour, cases = b.cases): Promise<Values> {
  const found = await findAll(b.node, b.where)
  if (!found.length) throw new Skip(`nothing on the page matches ${display(b.node)}`)
  const all = found.flatMap((c) => cases.map((inputs) => ({ ...c, ...inputs, ...generate(b.generated) })))
  const guards = all.map((c) => guardOf(b, c))
  const ok = await holds(guards.flat().map((g) => g.cond))
  const enabled: Values[] = []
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

// runs `b` with values given by another behaviour, if its guard holds for them
async function call({ behaviour: b, c, where }: Command & { kind: 'call' }): Promise<void> {
  const guard = guardOf(b, c, where)
  const bad = (await holds(guard.map((g) => g.cond))).indexOf(false)
  if (bad >= 0) {
    passes(guard[bad].cond, false)
    const why = `the \`where\` of ${b.name} doesn't hold: ${describe(guard[bad])}`
    // before any action it's only a bad pick; after one, the page isn't in the state the spec led it to
    throw current().acted ? new Failure(why, where) : new Skip(why)
  }
  await enter(b, c)
}

// runs `b`, whose guard is already known to hold
async function enter(b: Behaviour, c: Values): Promise<void> {
  const { stack, calls } = current()
  const caller = stack.at(-1)
  const name = nameOf(b, c)
  const done = (ok: boolean) => caller !== undefined && calls.push({ caller, name, ok })
  stack.push(name)
  try {
    const cmds = b.build(c)
    let i = 0
    while (cmds[i]?.kind === 'assume') i++
    const first = cmds[i]
    // its guard was part of this one's
    if (first?.kind === 'call') await enter(first.behaviour, first.c), i++
    await execAll(cmds.slice(i))
    done(true)
  } catch (e) {
    addTrail(e, { name: b.name, c })
    if (!(e instanceof Skip || e instanceof Violation)) done(false)
    throw e
  } finally {
    stack.pop()
  }
}

async function execAll(cmds: Command[]): Promise<void> {
  let i = 0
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

// the one element an action is for
async function only(action: string, node: PNode, where: Where): Promise<Locator> {
  const target = page().locator(`spec=${encodeURIComponent(JSON.stringify(node))}`)
  const n = await target.count()
  if (n !== 1) throw new Failure(`${action}: expected exactly 1 element matching ${display(node)}, found ${n}`, where)
  return target
}

// Runs in the browser: whether a user could type text into `el`. Playwright's `isEditable`
// doesn't say: it's true for a checkbox.
const typeable = (el: any): boolean =>
  el.isContentEditable ||
  (el.matches('textarea, input') && !el.matches(':disabled') && !el.readOnly &&
    (el.localName === 'textarea' || ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(el.type)))

async function exec(cmd: Command): Promise<void> {
  switch (cmd.kind) {
    case 'assume':
      throw new Error('unreachable: enter() handles assume')
    case 'assert': {
      const [ok] = await holds([cmd.cond])
      if (!passes(cmd.cond, ok)) throw new Failure(cmd.message, cmd.where)
      return
    }
    case 'press': {
      const { name, node, where } = cmd
      const target = await only(name, node, where)
      return act(name, where, () =>
        name === 'hover' ? target.hover({ timeout: TIMEOUT_MS }) : target.click({ button: name === 'click' ? 'left' : 'right', timeout: TIMEOUT_MS }),
      )
    }
    case 'drag': {
      const { node, to, where } = cmd
      const from = await only('drag', node, where)
      const target = await only('drag to', to, where)
      return act('drag', where, () => from.dragTo(target, { steps: DRAG_STEPS, timeout: TIMEOUT_MS }))
    }
    case 'type': {
      const { text, node, where } = cmd
      const target = await only('type', node, where)
      if (!(await target.evaluate(typeable))) throw new Failure(`type: ${display(node)} isn't something you can type into`, where)
      return act('type', where, async () => {
        await target.click({ timeout: TIMEOUT_MS })
        await target.selectText({ timeout: TIMEOUT_MS })
        // typing replaces the selection, and nothing to type means deleting it
        if (text) await page().keyboard.type(text)
        else await page().keyboard.press(KEYS.backspace)
      })
    }
    case 'keypress':
      return act(`keypress .${cmd.key}`, cmd.where, () => page().keyboard.press(KEYS[cmd.key]))
    case 'forAll': {
      const bindings = await findAll(cmd.node, cmd.where)
      const bodies = bindings.map((b) => cmd.body(b))
      const inside = <T>(b: Values, f: () => T): T => {
        try {
          return f()
        } catch (e) {
          addTrail(e, { name: cmd.label, c: b })
          throw e
        }
      }
      if (bodies.every((body) => body.every(reads))) {
        const ok = await holds(bodies.flatMap(condsOf))
        let k = 0
        bodies.forEach((body, n) => (k = inside(bindings[n], () => replay(body, ok, k))))
        return
      }
      for (const [n, body] of bodies.entries()) await inside(bindings[n], () => execAll(body))
      return
    }
    case 'pick': {
      const bindings = await findAll(cmd.node, cmd.where)
      const guards = bindings.map((b) => cmd.guard(b))
      const ok = await holds(guards.flat())
      let k = 0
      const enabled = bindings.filter((_, n) => allPass(guards[n], ok.slice(k, (k += guards[n].length))))
      if (!enabled.length) throw new Skip(`nothing to pick: ${cmd.where.file}:${cmd.where.line}: ${cmd.label}`)
      const b = enabled[Math.floor(Math.random() * enabled.length)]
      try {
        await execAll(cmd.body(b))
      } catch (e) {
        addTrail(e, { name: cmd.label, c: b })
        throw e
      }
      return
    }
    case 'when': {
      const [ok] = await holds([cmd.cond])
      if (passes(cmd.cond, ok)) await execAll(cmd.body)
      return
    }
    case 'call':
      return call(cmd)
  }
}

// does something to the page, waits for it to settle, then checks the invariants
async function act(name: string, where: Where, action: () => Promise<void>) {
  current().acted = true
  // armed before the action, so the work it starts (timers, requests) is seen
  await page().evaluate(`(${SETTLE}).arm()`)
  await action()
  const why = await page().evaluate(`(${SETTLE}).wait(${QUIET_MS}, ${TIMEOUT_MS})`)
  if (why) throw new Failure(`page didn't settle within ${TIMEOUT_MS}ms after the action: ${why}`, where)
  await checkInvariants(`after ${name} in ${current().stack.at(-1)} (${where.file}:${where.line}: ${where.code})`)
}
