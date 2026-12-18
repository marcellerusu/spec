// Runs a spec: walks of behaviours, one after another, each from a fresh app. This is the browser's side: `browser.ts` calls `runSpec`.

import { generate, nameOf, type Behaviour, type Command, type Cond, type Invariant, type Values, type Where } from './commands.ts'
import { compile } from './lang/compile.ts'
import { display, type PNode } from './pattern.ts'
import * as app from './app.ts'
import { elements, findAll } from './dom.ts'

/** What happened to an invariant, or to a behaviour with one combination of its enum inputs. */
export type Result = {
  kind: 'behaviour' | 'invariant'
  /** as declared */
  decl: string
  /** `decl`, with the enum inputs if it has any */
  name: string
  /** how many times it was checked and held. (a behaviour: how many times it got to its end, also when called) */
  passed: number
  failures: FailureReport[]
}
export type FailureReport = {
  message: string
  where: Where
  steps: Step[]
  errors: string[]
  readsHover: boolean
  /** the steps that led here, as calls in the spec's syntax, the last one failing; how many there were before shrinking; and the walk's seed */
  walk: { calls: string[]; from: number; seed: number }
}
/** Something a step was in the middle of: a behaviour, a `for`, a `pick`, a `within` or an invariant. */
type Step = { name: string; values: Values }

/** The app is wrong. */
class Failure extends Error {
  constructor(message: string, readonly where: Where) {
    super(message)
  }
}
/** This step can't happen, e.g. there's nothing to pick. */
class Skip extends Error {}

/** One walk, in one copy of the app. */
class Run {
  /** what it's in the middle of, outermost first. A failure leaves this as it was */
  steps: Step[] = []
  /** whether the page is no longer as it loaded */
  acted = false
  /** the invariant it's checking. A failure leaves this as it was */
  checking?: string
  /** the patterns of the `within`s it's in, outermost first */
  scope: PNode[] = []
  /** what each `pick` in the step took, in order */
  picks: Values[] = []
  /** what each `pick` in the step should take, if it's still there: a replay repeats the choices of the walk it replays */
  replay: Values[] = []

  /** `random` is where every choice comes from, so a seed repeats them */
  constructor(readonly app: app.App, readonly invariants: Invariant[], readonly passed: (name: string) => void, readonly random: () => number) {}

  /** Runs `s` as a step, with values from the page picked at random from those its `where` allows. */
  start(s: WalkStep, inputs: Values): Outcome {
    for (const found of shuffle(findAll(this.app.doc, s.b.node), this.random)) {
      // first: if checking its `where` fails (a computed nat was negative), the step has the values that did it
      s.values = { ...found, ...inputs, ...generate(s.b.generated, this.random) }
      if (this.allows(s.b, s.values)) return this.step(s)
    }
    return 'disabled'
  }

  /** Runs `s` as a step, with its values. A `pick` in it takes what it took before, if it's still there, and `s` gets what each one took. */
  step(s: WalkStep): Outcome {
    if (!this.canCall(s.b, s.values)) return 'disabled'
    this.acted = false
    this.steps = []
    this.scope = []
    this.replay = [...s.picks]
    this.picks = []
    try {
      this.behaviour(s.b, s.values)
      return 'ok'
    } catch (e) {
      if (!(e instanceof Skip)) throw e
      return this.acted ? 'stuck' : 'disabled'
    } finally {
      s.picks = this.picks
    }
  }

  behaviour(b: Behaviour, values: Values) {
    this.onWholePage(() => this.inside(b.name, values, () => this.all(b.build(values))))
    this.passed(nameOf(b, values))
  }

  /** Whether `b`'s `where` holds for `values`. If it starts by calling another behaviour, that one's has to as well. */
  allows(b: Behaviour, values: Values): boolean {
    for (const cmd of b.build(values)) {
      if (cmd.kind === 'call') return this.canCall(cmd.behaviour, cmd.c)
      if (cmd.kind !== 'assume') return true
      if (!this.holds(cmd.cond)) return false
    }
    return true
  }
  canCall = (b: Behaviour, values: Values) => elements(this.app.doc, b.apply(values)).length > 0 && this.allows(b, values)

  all(cmds: Command[]) {
    for (const cmd of cmds) this.command(cmd)
  }

  command(cmd: Command) {
    const root = () => this.root(cmd.where)
    switch (cmd.kind) {
      case 'assume': // `allows` checked it
        return
      case 'assert':
        if (!this.holds(cmd.cond, root)) throw new Failure(cmd.message, cmd.where)
        return
      case 'when':
        if (this.holds(cmd.cond, root)) this.all(cmd.body)
        return
      case 'within':
        return this.inside(cmd.label, {}, () => {
          this.scope = [...this.scope, cmd.node]
          root() // it has to be there, whatever the body does
          this.all(cmd.body)
          this.scope = this.scope.slice(0, -1)
        })
      case 'forAll':
        for (const values of findAll(root(), cmd.node)) this.inside(cmd.label, values, () => this.all(cmd.body(values)))
        return
      case 'pick': {
        const passes = (values: Values) => cmd.guard(values).every((cond) => this.holds(cond, root))
        const found = shuffle(findAll(root(), cmd.node), this.random)
        const want = this.replay.shift()
        const values = (want && found.find((values) => same(values, want) && passes(values))) || found.find(passes)
        if (!values) throw new Skip()
        this.picks.push(values)
        return this.inside(cmd.label, values, () => this.all(cmd.body(values)))
      }
      case 'call':
        if (this.canCall(cmd.behaviour, cmd.c)) return this.behaviour(cmd.behaviour, cmd.c)
        // before any action it's only a bad pick; after one, the spec led the page here
        throw this.acted ? new Failure(`the \`where\` of ${cmd.behaviour.name} doesn't hold`, cmd.where) : new Skip()
      case 'press':
        return this.act(cmd.name, cmd.where, () => {
          const problem = app.hover(this.app, this.only(cmd.node, cmd.where))
          if (problem || cmd.name === 'hover') return problem
          // found again, because the app can redraw it when the mouse gets there
          return (cmd.name === 'click' ? app.click : app.rightClick)(this.only(cmd.node, cmd.where))
        })
      case 'type':
        return this.act('type', cmd.where, () => app.type(this.only(cmd.node, cmd.where), cmd.text))
      case 'keypress':
        return this.act(`keypress .${cmd.key}`, cmd.where, () => app.press(this.app.doc, cmd.key))
      case 'drag':
        return this.act('drag', cmd.where, () =>
          app.hover(this.app, this.only(cmd.node, cmd.where)) ?? app.drag(this.app, this.only(cmd.node, cmd.where), this.only(cmd.to, cmd.where)))
    }
  }

  act(name: string, where: Where, action: () => string | void) {
    const problem = action()
    if (problem) throw new Failure(`can't ${name}: ${problem}`, where)
    this.acted = true
    this.checkInvariants(`after ${name} (line ${where.line})`)
  }

  checkInvariants(when: string) {
    this.onWholePage(() => {
      for (const inv of this.invariants) {
        this.checking = inv.name
        for (const values of findAll(this.app.doc, inv.node)) {
          const { guard, body } = inv.build(values)
          if (!guard.every((cond) => this.holds(cond))) continue
          this.inside(`${inv.name}, ${when}`, values, () => this.all(body))
          this.passed(inv.name)
        }
      }
      this.checking = undefined
    })
  }

  /** Runs `f` outside every `within`: a behaviour or an invariant means the same wherever it's reached from. */
  onWholePage(f: () => void) {
    const scope = this.scope
    this.scope = []
    f()
    this.scope = scope
  }

  /** Where to look: the page, or the element of the innermost `within`. Found again each time, because the app can redraw it. */
  root(where: Where): ParentNode {
    return this.scope.reduce<ParentNode>((root, node) => one(root, node, where, 'within: '), this.app.doc)
  }

  holds(cond: Cond, root: () => ParentNode = () => this.app.doc): boolean {
    const count = (p: PNode | number) => (typeof p === 'number' ? p : elements(root(), p).length)
    switch (cond.kind) {
      case 'some':
        return count(cond.node) > 0
      case 'none':
        return count(cond.node) === 0
      case 'count':
        return count(cond.l) === count(cond.r)
      case 'known':
        return cond.ok
      case 'fits': {
        const read = new Set(elements(root(), cond.read))
        return elements(root(), cond.node).every((el) => read.has(el))
      }
      case 'invalid':
        throw new Failure(cond.message, cond.where)
    }
  }

  /** The one element an action is for. */
  only(node: PNode, where: Where): HTMLElement {
    return one(this.root(where), node, where)
  }

  inside(name: string, values: Values, f: () => void) {
    this.steps.push({ name, values })
    f()
    this.steps.pop()
  }
}

function one(root: ParentNode, node: PNode, where: Where, what = ''): HTMLElement {
  const found = elements(root, node)
  if (found.length !== 1) throw new Failure(`${what}expected exactly 1 element matching ${display(node)}, found ${found.length}`, where)
  return found[0] as HTMLElement
}

const same = (a: Values, b: Values) => Object.keys(b).every((k) => a[k] === b[k])

/** A source of random numbers in [0, 1) that `seed` always starts the same way (mulberry32, from a splitmix32 of the seed). */
function seeded(seed: number): () => number {
  let h = (seed + 0x9e3779b9) | 0
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  let a = (h ^ (h >>> 16)) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle<T>(list: T[], random: () => number): T[] {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[list[i], list[j]] = [list[j], list[i]]
  }
  return list
}

// ---- walks --------------------------------------------------------------------

/** A behaviour with one combination of its enum inputs. */
type Variant = { b: Behaviour; inputs: Values; name: string }

/** One step of a walk: a behaviour, its values, and what each `pick` in it took. */
type WalkStep = { b: Behaviour; name: string; values: Values; picks: Values[] }

/**
 * What became of a step. 'disabled': its `where`, or a `pick` before any action, didn't hold, so it did nothing.
 * 'stuck': a `pick` found nothing after an action, so the page is halfway through it.
 */
type Outcome = 'ok' | 'disabled' | 'stuck'

/** A failure, and the walk that led to it. */
type Caught = { failure: Failure; walk: WalkStep[]; steps: Step[]; checking?: string; errors: string[]; readsHover: boolean }
const caught = (run: Run, failure: Failure, walk: WalkStep[]): Caught =>
  ({ failure, walk, steps: run.steps, checking: run.checking, errors: run.app.errors, readsHover: run.app.readsHover })
/** Failures are the same if they're on the same line, with the same message, and in the same invariant if one broke */
const keyOf = (c: Caught) => `${c.checking} ${c.failure.where.line} ${c.failure.message}`

export type Options = {
  walks: number
  /** the most behaviours in a walk */
  steps: number
  seed: number
  /** whether to shrink a failure (default true). Without it, a failure has the walk as it was */
  shrink?: boolean
}

/**
 * Runs `walks` walks. Each opens a fresh app and runs up to `steps` behaviours, one after another, each picked at
 * random from those whose `where` holds. A failure is shrunk, so it's easy to read. The invariants' results come first.
 *
 * Walk `w` has the seed `seed + w`, and a walk depends on nothing else: which behaviour is next, its values, what
 * each `pick` takes, and the app's own `Math.random` all come from it. So one walk is run again, and shrunk the same
 * way, with that seed and `walks` 1.
 */
export function runSpec(src: string, file: string, html: string, { walks, steps, seed, shrink: shrinks = true }: Options): { results: Result[]; steps: number } {
  const decls: (Behaviour | Invariant)[] = Object.values(compile(src, file))
  const invariants = decls.filter((d) => d.kind === 'invariant')
  const results = new Map<string, Result>()
  // counts an invariant each time it holds, and a behaviour each time it gets to its end, also when another one called it
  const passed = (name: string) => results.get(name)!.passed++
  const variants: Variant[] = decls.filter((d) => d.kind === 'behaviour').flatMap((b) => b.cases.map((inputs) => ({ b, inputs, name: nameOf(b, inputs) })))
  const add = (kind: Result['kind'], decl: string, name: string) => results.set(name, { kind, decl, name, passed: 0, failures: [] })
  for (const { name } of invariants) add('invariant', name, name)
  for (const { b, name } of variants) add('behaviour', b.name, name)

  let taken = 0
  const seen = new Set<string>() // failures a walk has dropped steps from: the same one is usually found by many walks
  for (let w = 0; w < walks; w++) {
    const walkSeed = (seed + w) >>> 0
    // a copy of the app, with the walk's randomness. Each copy starts the same way, so a replay chooses what the walk did
    const fresh = (passed: (name: string) => void) => new Run(app.open(html, seeded(walkSeed ^ 0x5bd1e995)), invariants, passed, seeded(walkSeed))
    const run = fresh(passed)
    const walk: WalkStep[] = []
    let found: Caught | undefined
    try {
      run.checkInvariants('on page load')
      randomWalk(run, variants, variants[walkSeed % variants.length], walk, steps)
    } catch (e) {
      if (!(e instanceof Failure)) throw e
      found = caught(run, e, walk)
    } finally {
      run.app.close()
      taken += walk.length
    }
    if (!found) continue
    let shown = found
    if (shrinks) {
      shown = shrink(() => fresh(() => {}), found, !seen.has(keyOf(found)))
      seen.add(keyOf(found))
    }
    const report: FailureReport = {
      message: shown.failure.message,
      where: shown.failure.where,
      steps: shown.steps,
      errors: shown.errors,
      readsHover: shown.readsHover,
      walk: { calls: shown.walk.map(call), from: found.walk.length, seed: walkSeed },
    }
    const last = shown.walk.at(-1)
    if (last) results.get(last.name)!.failures.push(report)
    if (shown.checking) results.get(shown.checking)!.failures.push(report)
  }
  return { results: [...results.values()], steps: taken }
}

/**
 * Adds steps to `walk` until there are `steps` of them, nothing can happen, or a `pick` finds nothing after an action.
 * A case that hasn't run in this walk goes first, so it tries each one it can before it repeats one. Its first step
 * tries `first` before the others: walks have consecutive seeds, so they start with every case in turn.
 */
function randomWalk(run: Run, variants: Variant[], first: Variant | undefined, walk: WalkStep[], steps: number) {
  // a behaviour first, then one of its enum cases, so one with many cases isn't picked more often
  const behaviours = [...new Set(variants.map((v) => v.b))].map((b) => variants.filter((v) => v.b === b))
  const ran = new Set<Variant>()
  next: while (walk.length < steps) {
    const order = shuffle([...behaviours], run.random).flatMap((cases) => shuffle([...cases], run.random))
    const unseen = order.filter((v) => !ran.has(v))
    if (first && !walk.length) unseen.unshift(...unseen.splice(unseen.indexOf(first), 1))
    for (const v of [...unseen, ...order.filter((v) => ran.has(v))]) {
      const s: WalkStep = { b: v.b, name: v.name, values: {}, picks: [] }
      walk.push(s) // first, so a failure has it
      const done = run.start(s, v.inputs)
      if (done === 'ok') {
        ran.add(v)
        continue next
      }
      walk.pop()
      if (done === 'stuck') return
    }
    return // nothing can happen
  }
}

/**
 * Runs `plan` again in `run`, a fresh copy of the app. A failure comes back with the steps up to it. A step that
 * can't happen any more is left out: without the step that made a card, the steps that used it go too.
 */
function replay(run: Run, plan: WalkStep[]): Caught | 'passes' | 'invalid' {
  const walk: WalkStep[] = []
  try {
    run.checkInvariants('on page load')
    for (const s of plan) {
      walk.push({ ...s })
      const done = run.step(walk.at(-1)!)
      if (done === 'disabled') walk.pop()
      if (done === 'stuck') return 'invalid'
    }
    return 'passes'
  } catch (e) {
    if (!(e instanceof Failure)) throw e
    return caught(run, e, walk)
  } finally {
    run.app.close()
  }
}

/**
 * The same failure, with short names for the strings and, with `dropSteps`, the fewest steps that still make it.
 * What replaying doesn't fail in the same way is left as it was.
 */
function shrink(fresh: () => Run, found: Caught, dropSteps: boolean): Caught {
  const again = (plan: WalkStep[]) => {
    const r = replay(fresh(), plan)
    return typeof r === 'object' && keyOf(r) === keyOf(found) ? r : undefined
  }
  let best = found
  // without one step, latest first: a replay stops at the failure, so it can get shorter still
  drop: while (dropSteps) {
    for (let i = best.walk.length - 1; i >= 0; i--) {
      const r = again(best.walk.filter((_, j) => j !== i))
      if (r) {
        best = r
        continue drop
      }
    }
    break
  }
  return again(renamed(best.walk)) ?? best
}

/** `plan` with each generated string named after its parameter: "title 1", "title 2". Read back from the page, it's the same name. */
function renamed(plan: WalkStep[]): WalkStep[] {
  const names = new Map<string, string>()
  const count = new Map<string, number>()
  for (const s of plan)
    for (const g of s.b.generated) {
      const v = s.values[g.name]
      if (typeof v !== 'string' || names.has(v)) continue
      count.set(g.name, (count.get(g.name) ?? 0) + 1)
      names.set(v, `${g.name} ${count.get(g.name)}`)
    }
  const rename = (values: Values) =>
    Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === 'string' ? (names.get(v) ?? v) : v]))
  return plan.map((s) => ({ ...s, values: rename(s.values), picks: s.picks.map(rename) }))
}

/** A step as a call in the spec's syntax: `move(title: "title 1", from: .todo, to: .done)`. */
function call(s: WalkStep): string {
  const value = (kind: string, v: unknown) => (kind === 'enum' ? `.${v}` : kind === 'string' ? JSON.stringify(v) : String(v))
  return `${s.b.name}(${s.b.params.map((p) => `${p.name}: ${value(p.kind, s.values[p.name])}`).join(', ')})`
}
