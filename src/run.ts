// Runs a spec: walks of behaviours, one after another, each from a fresh app. This is the browser's side: `browser.ts` calls `runSpec`.

import { generate, isFiltered, isNumbers, isQuery, nameOf, Snapshot, type Behaviour, type Comprehension, type DeclaredPattern, type Query, type Command, type Cond, type Filtered, type Invariant, type Matches, type Values, type Where } from './commands.ts'
import { compile } from './lang/compile.ts'
import { display, type Pattern } from './pattern.ts'
import * as app from './app.ts'
import { elements, findAll, findAllIn, readings, waysOf } from './dom.ts'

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
/** Something a step was in the middle of: a behaviour, a `for`, a `within` or an invariant. */
type Step = { text: string; values: Values } // `text`: as the spec writes it, `apply_filter(kind: Filter.todo)`

/** The app is wrong. */
class Failure extends Error {
  constructor(message: string, readonly where: Where) {
    super(message)
  }
}
/** This step can't happen: it calls a behaviour whose `where` doesn't hold, before any action. */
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
  scope: Pattern[] = []

  /** `random` is where every choice comes from, so a seed repeats them */
  constructor(readonly app: app.App, readonly invariants: Invariant[], readonly passed: (name: string) => void, readonly random: () => number) {}

  /** Runs `s` as a step, with values from the page picked at random from those its `where` allows. */
  start(s: WalkStep, inputs: Values): Outcome {
    const ranges = s.b.enumerated.reduce<Values[]>((all, { name, values }) => all.flatMap((c) => values.map((v) => ({ ...c, [name]: v }))), [{}])
    const candidates = findAll(this.app.doc, s.b.node).flatMap((found) => ranges.map((r) => ({ ...found, ...r })))
    for (const found of shuffle(candidates, this.random)) {
      // first: if checking its `where` fails (a computed nat was negative), the step has the values that did it
      s.values = { ...found, ...inputs, ...generate(s.b.generated, this.random) }
      if (this.allows(s.b, s.values)) return this.step(s)
    }
    return 'disabled'
  }

  /** Runs `s` as a step, with its values. */
  step(s: WalkStep): Outcome {
    if (!this.canCall(s.b, s.values)) return 'disabled'
    this.acted = false
    this.steps = []
    this.scope = []
    try {
      this.behaviour(s.b, s.values)
      return 'ok'
    } catch (e) {
      if (!(e instanceof Skip)) throw e
      return 'disabled'
    }
  }

  behaviour(b: Behaviour, values: Values) {
    this.onWholePage(() => this.inside(b.show(values), values, () => this.all(b.build(values))))
    this.passed(nameOf(b, values))
  }

  /**
   * Whether `b`'s `where` holds for `values`. If it starts by calling another behaviour, that one's has to as well.
   * With `unknown`, parameters that have no value yet: the parts of `where` that read one are left out, and so is the
   * call, because the body can't be built without them.
   */
  allows(b: Behaviour, values: Values, unknown?: ReadonlySet<string>): boolean {
    for (const cond of b.guard(values, unknown)) if (!this.holds(cond)) return false
    if (unknown?.size) return true
    const [first] = b.build(values)
    return first?.kind !== 'call' || this.canCall(first.behaviour, first.c)
  }
  canCall = (b: Behaviour, values: Values, unknown?: ReadonlySet<string>) =>
    elements(this.app.doc, b.apply(values)).length > 0 && this.allows(b, values, unknown)

  /**
   * Whether `b` can happen now, for the debugger's list: some choice of the values that are chosen from a list (the
   * page's, enum cases, a range's numbers, true or false) passes its `where`. A `string` or `nat` input is typed in
   * the debugger, so it has no value yet, and the parts of `where` that read one are left out. A `where` that fails
   * the run (a computed nat was negative) doesn't pass.
   */
  canRun(b: Behaviour): boolean {
    const unknown = new Set(typedOf(b))
    for (const values of this.listed(b)) if (this.passes(b, values, unknown)) return true
    return false
  }

  /**
   * For the debugger's form: every choice of the values chosen from a list with which `b` can run, given `typed`, the
   * `string` and `nat` inputs typed so far (as `canRun`, leaving out the parts of `where` that read one not typed yet).
   * Each comes with the elements on the page that give its page values.
   */
  choices(b: Behaviour, typed: Values): { values: Values; elements: Element[] }[] {
    const unknown = new Set(typedOf(b).filter((name) => !(name in typed)))
    const fromPage = paramsOf(b).some((p) => p.kind === 'page')
    const found: { values: Values; elements: Element[] }[] = []
    for (const values of this.listed(b))
      if (this.passes(b, { ...values, ...typed }, unknown))
        found.push({ values, elements: fromPage ? elements(this.app.doc, b.apply({ ...values, ...typed })) : [] })
    return found
  }

  /**
   * Whether pattern `p` matches something now, for the debugger's list: some choice of its inputs from a list (an
   * enum's cases, `true` or `false`) gives an element. One with a `string` or `nat` input does: what it matches depends
   * on what's typed, and nothing is yet.
   */
  matchesSomething(p: DeclaredPattern): boolean {
    if (p.params.some((q) => q.kind === 'string' || q.kind === 'nat')) return true
    return inputsOf(p).some((c) => this.els(this.app.doc, p.apply(c)).length > 0)
  }

  /**
   * For the debugger's form of pattern `p`: every choice of its values from a list (those read off the page, its
   * enums' cases, `true` or `false`) that gives an element, given `typed`, its `string` and `nat` inputs. Each comes
   * with the elements it gives. Nothing, until every one of them is typed.
   */
  patternChoices(p: DeclaredPattern, typed: Values): { values: Values; elements: Element[] }[] {
    if (p.params.some((q) => (q.kind === 'string' || q.kind === 'nat') && !(q.name in typed))) return []
    const found: { values: Values; elements: Element[] }[] = []
    for (const inputs of inputsOf(p)) {
      const node = p.apply({ ...inputs, ...typed })
      // what's read off the page, read: each different reading, with the elements that give it
      for (const read of isQuery(node) ? [{}] : findAll(this.app.doc, node)) {
        const elements = this.els(this.app.doc, p.apply({ ...inputs, ...typed, ...read }))
        if (elements.length) found.push({ values: { ...read, ...inputs }, elements })
      }
    }
    return found
  }

  /** Every choice of `b`'s values that are chosen from a list: each candidate on the page, with each enum case, range number and bool. */
  *listed(b: Behaviour): Generator<Values> {
    const lists = [...b.enumerated, ...b.generated.filter((g) => g.type === 'bool').map((g) => ({ name: g.name, values: [true, false] }))]
    const choices = lists.reduce<Values[]>((all, { name, values }) => all.flatMap((c) => values.map((v) => ({ ...c, [name]: v }))), [{}])
    for (const found of findAll(this.app.doc, b.node)) for (const inputs of b.cases) for (const choice of choices) yield { ...found, ...inputs, ...choice }
  }

  /** See `Listed.make`. */
  make(b: Behaviour, chosen: Values, typed: Values): WalkStep | undefined {
    const unknown = typedOf(b).filter((name) => !(name in typed))
    const making = b.generated.filter((g) => unknown.includes(g.name))
    const choices = shuffle([...this.listed(b)].filter((v) => Object.entries(chosen).every(([k, x]) => v[k] === x)), Math.random)
    for (const v of choices)
      // a made-up value can be one the `where` rules out: try a few
      for (let tries = 0; tries < (making.length ? 20 : 1); tries++) {
        const values = { ...v, ...typed, ...generate(making, Math.random) }
        if (this.passes(b, values, new Set())) return { b, name: nameOf(b, values), values }
      }
  }

  /** `canCall`, where a `where` that fails the run doesn't pass. */
  passes(b: Behaviour, values: Values, unknown: ReadonlySet<string>): boolean {
    try {
      return this.canCall(b, values, unknown)
    } catch (e) {
      if (!(e instanceof Failure)) throw e
      return false
    }
  }

  all(cmds: Command[]) {
    for (const cmd of cmds) this.command(cmd)
  }

  command(cmd: Command) {
    const root = () => this.root(cmd.where)
    switch (cmd.kind) {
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
      case 'forAll': {
        const found = cmd.from ? findAllIn(this.els(root(), cmd.from), cmd.node) : findAll(root(), cmd.node)
        for (const values of found) this.inside(cmd.show(values), values, () => this.all(cmd.body(values)))
        return
      }
      case 'remember':
        // * not a final design: a deep copy of each element, which could be slow on a big page (see `Snapshot`)
        cmd.into.els = this.els(root(), cmd.node).map((el) => el.cloneNode(true) as Element)
        return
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
          this.inside(`${inv.show(values)}, ${when}`, values, () => this.all(body))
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
    const count = (m: Matches | number): number =>
      typeof m === 'number' ? m
      : isNumbers(m) ? m.each.filter((conds) => conds.every((cond) => this.holds(cond, root))).length
      : isFiltered(m) ? this.filtered(root(), m)
      : this.els(root(), m).length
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
        if (!Array.isArray(cond.node)) return this.els(root(), cond.node).every((el) => waysOf(el, cond.read).length > 0)
        const read = new Set(elements(root(), cond.read))
        return elements(root(), cond.node).every((el) => read.has(el))
      }
      case 'invalid':
        throw new Failure(cond.message, cond.where)
    }
  }

  /**
   * The elements of a pattern, a query or a snapshot, inside `root`. `expanded`: the calls to a pattern that calls itself
   * that this has already gone into. Each is gone into once, and what it gives is added to the rest, so a cycle of calls
   * ends, with every element they give between them: the flood fill of a `cascade`.
   */
  els(root: ParentNode, m: Pattern | Query | Snapshot, expanded = new Set<string>()): Element[] {
    if (m instanceof Snapshot) return m.els
    if (!isQuery(m)) return elements(root, m)
    if (m.call) {
      if (expanded.has(m.call)) return []
      expanded.add(m.call)
    }
    // what's narrowed starts again: a call it skipped as gone into would be missing from it
    const inner = m.only ? new Set<string>() : expanded
    const found = new Set(elements(root, m.pattern))
    for (const c of m.comps) for (const el of this.gives(root, c, inner)) found.add(el)
    for (const q of m.parts) for (const el of this.els(root, q, inner)) found.add(el)
    return m.only ? [...found].filter((el) => waysOf(el, m.only!).length) : [...found]
  }

  /** For each element of `f.list`, every way of reading it through `f.read`. Each one has to fit. */
  ways(root: ParentNode, f: Filtered): Values[][] {
    if (Array.isArray(f.list)) {
      const read = new Set(elements(root, f.read))
      if (!elements(root, f.list).every((el) => read.has(el))) throw new Failure(`an element in all(...) doesn't fit ${display(f.read)}`, f.at)
      return readings(root, f.node)
    }
    const ways = this.els(root, f.list).map((el) => waysOf(el, f.read))
    if (ways.some((w) => !w.length)) throw new Failure(`an element in ${f.list instanceof Snapshot ? f.list.name : 'all(...)'} doesn't fit ${display(f.read)}`, f.at)
    return ways
  }

  /** Whether values read through `f.read` pass its `where`. */
  kept = (root: ParentNode, f: Filtered, values: Values) => f.where(values).every((cond) => this.holds(cond, () => root))

  /** How many elements `for d in all(p) where cond` has: those with a way of reading `d` that passes `cond`. */
  filtered(root: ParentNode, f: Filtered): number {
    return this.ways(root, f).filter((ways) => ways.some((values) => this.kept(root, f, values))).length
  }

  /** The elements a comprehension gives: what its result matches, for each set of values that passes its `where`. */
  gives(root: ParentNode, c: Comprehension, expanded: Set<string>): Element[] {
    const found = new Set<Element>()
    const seen = new Set<string>() // elements read the same way give the same elements
    for (const ways of this.ways(root, c))
      for (const values of ways) {
        const key = JSON.stringify(values)
        if (seen.has(key)) continue
        seen.add(key)
        if (this.kept(root, c, values)) for (const el of this.els(root, c.result(values), expanded)) found.add(el)
      }
    return [...found]
  }

  /** The one element an action is for. */
  only(node: Pattern, where: Where): HTMLElement {
    return one(this.root(where), node, where)
  }

  inside(text: string, values: Values, f: () => void) {
    this.steps.push({ text, values })
    f()
    this.steps.pop()
  }
}

/** Where a parameter's value comes from: the page, an enum's cases, a range, `true` or `false`, or typed (a `string` or `nat` input). */
export type ParamKind = 'page' | 'enum' | 'range' | 'bool' | 'string' | 'nat'
export function paramsOf(b: Behaviour): { name: string; kind: ParamKind }[] {
  return b.params.map((name) => {
    if (name in b.cases[0]) return { name, kind: 'enum' }
    if (b.enumerated.some((e) => e.name === name)) return { name, kind: 'range' }
    const g = b.generated.find((g) => g.name === name)
    if (!g) return { name, kind: 'page' }
    return { name, kind: g.type === 'bool' ? 'bool' : g.type === 'nat' ? 'nat' : 'string' }
  })
}
/** Every choice of pattern `p`'s inputs from a list: its enums' cases, `true` or `false`. */
function inputsOf(p: DeclaredPattern): Values[] {
  const lists = p.params.flatMap((q): { name: string; values: unknown[] }[] => (q.kind === 'enum' ? [{ name: q.name, values: q.cases! }] : q.kind === 'bool' ? [{ name: q.name, values: [true, false] }] : []))
  return lists.reduce<Values[]>((all, { name, values }) => all.flatMap((c) => values.map((v) => ({ ...c, [name]: v }))), [{}])
}

/** The inputs that are typed in the debugger: `string`s and `nat`s. */
const typedOf = (b: Behaviour) => paramsOf(b).filter((p) => p.kind === 'string' || p.kind === 'nat').map((p) => p.name)

function one(root: ParentNode, node: Pattern, where: Where, what = ''): HTMLElement {
  const found = elements(root, node)
  if (found.length !== 1) throw new Failure(`${what}expected exactly 1 element matching ${display(node)}, found ${found.length}`, where)
  return found[0] as HTMLElement
}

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

/** One step of a walk: a behaviour and its values. */
type WalkStep = { b: Behaviour; name: string; values: Values }

/** What became of a step. 'disabled': its `where` didn't hold, so it did nothing. */
type Outcome = 'ok' | 'disabled'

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
 * Walk `w` has the seed `seed + w`, and a walk depends on nothing else: which behaviour is next, its values, and the
 * app's own `Math.random` all come from it. So one walk is run again, and shrunk the same way, with that seed and
 * `walks` 1.
 */
export function runSpec(src: string, file: string, html: string, { walks, steps, seed, shrink: shrinks = true }: Options): { results: Result[]; steps: number } {
  const { invariants, variants } = prepare(src, file)
  const results = new Map<string, Result>()
  // counts an invariant each time it holds, and a behaviour each time it gets to its end, also when another one called it
  const passed = (name: string) => results.get(name)!.passed++
  const add = (kind: Result['kind'], decl: string, name: string) => results.set(name, { kind, decl, name, passed: 0, failures: [] })
  for (const { name } of invariants) add('invariant', name, name)
  for (const { b, name } of variants) add('behaviour', b.name, name)

  let taken = 0
  const seen = new Set<string>() // failures a walk has dropped steps from: the same one is usually found by many walks
  for (let w = 0; w < walks; w++) {
    const walkSeed = (seed + w) >>> 0
    const { walk, found } = walkOnce(fresh(html, invariants, walkSeed, passed), variants, walkSeed, steps)
    taken += walk.length
    if (!found) continue
    let shown = found
    if (shrinks) {
      shown = shrink(() => fresh(html, invariants, walkSeed), found, !seen.has(keyOf(found)))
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

/** The spec's invariants, every behaviour with each combination of its enum inputs, and its patterns (for the debugger). */
function prepare(src: string, file: string): { invariants: Invariant[]; variants: Variant[]; patterns: DeclaredPattern[] } {
  const decls: (Behaviour | Invariant | DeclaredPattern)[] = Object.values(compile(src, file))
  const invariants = decls.filter((d) => d.kind === 'invariant')
  const variants = decls.filter((d) => d.kind === 'behaviour').flatMap((b) => b.cases.map((inputs) => ({ b, inputs, name: nameOf(b, inputs) })))
  const patterns = decls.filter((d) => d.kind === 'pattern')
  return { invariants, variants, patterns }
}

/** A fresh copy of the app, with walk `walkSeed`'s randomness. Each copy starts the same way, so a replay chooses what the walk did. */
const fresh = (html: string, invariants: Invariant[], walkSeed: number, passed: (name: string) => void = () => {}, pausable = false) =>
  new Run(app.open(html, seeded(walkSeed ^ 0x5bd1e995), pausable), invariants, passed, seeded(walkSeed))

/** One walk in `run`, which it closes: the steps it took, and the failure it found, if it found one. */
function walkOnce(run: Run, variants: Variant[], walkSeed: number, steps: number): { walk: WalkStep[]; found?: Caught } {
  const walk: WalkStep[] = []
  try {
    run.checkInvariants('on page load')
    randomWalk(run, variants, variants[walkSeed % variants.length], walk, steps)
    return { walk }
  } catch (e) {
    if (!(e instanceof Failure)) throw e
    return { walk, found: caught(run, e, walk) }
  } finally {
    run.app.close()
  }
}

// ---- the debugger -------------------------------------------------------------

/** A step, to the debugger: a behaviour and its values. */
export type DebugStep = WalkStep

/**
 * Where the debugger has got to: the app after some steps. `failure` is the shown step's, if it failed; a failure
 * doesn't stop the steps after it, and `failed` says which steps failed, 0 being page load. `behaviours` lists every
 * behaviour, written with its parameters (`toggle_item(desc, checked)`), and whether it can run now. `patterns` lists
 * the spec's patterns, for the patterns tab.
 */
export type Stop = { app: app.App; failure?: Omit<FailureReport, 'walk'>; failed: number[]; problem?: string; behaviours(): Listed[]; patterns(): ListedPattern[] }
/** A behaviour, as the debugger lists it after a step: whether it can run, and for its form, the values it can run with. */
export type Listed = {
  name: string
  can: boolean
  params: { name: string; kind: ParamKind }[]
  /** a value of `param`, as the spec writes it */
  describe(param: string, v: unknown): string
  /** see `Run.choices` */
  choices(typed: Values): { values: Values; elements: Element[] }[]
  /**
   * A step calling it with the values `chosen` and `typed`, and the others (`_`) picked or made up at random, fresh
   * each time: one with which it can run. Undefined if there's none.
   */
  make(chosen: Values, typed: Values): DebugStep | undefined
}

/** A pattern, as the debugger's patterns tab lists it after a step. */
export type ListedPattern = {
  /** written with its parameters: `around(x, y, state, mine)` */
  name: string
  /** see `Run.matchesSomething` */
  matches: boolean
  params: DeclaredPattern['params']
  /** a value of `param`, as the spec writes it */
  describe(param: string, v: unknown): string
  /** see `Run.patternChoices` */
  choices(typed: Values): { values: Values; elements: Element[] }[]
}

/**
 * The walk the report shows for `seed`, as the debugger steps through it: run as `--walks 1` does, then shrunk if it
 * fails. `at(k, plan)` is a fresh app after the first `k` steps of `plan` (the walk's, or an exploration's), kept
 * open: the caller closes it.
 */
export function debugWalk(src: string, file: string, html: string, seed: number, steps: number) {
  const { invariants, variants, patterns: declaredPatterns } = prepare(src, file)
  const walkSeed = seed >>> 0
  const { walk, found } = walkOnce(fresh(html, invariants, walkSeed), variants, walkSeed, steps)
  const plan: DebugStep[] = found ? shrink(() => fresh(html, invariants, walkSeed), found, true).walk : walk
  const declared = [...new Set(variants.map((v) => v.b))] // in the order the spec declares them
  const listedName = (b: Behaviour) => `${b.name}(${b.params.join(', ')})`
  return {
    steps: plan,
    calls: plan.map(call),
    /** a step as a call in the spec's syntax */
    text: call,
    at(k: number, steps: DebugStep[] = plan): Stop {
      const run = fresh(html, invariants, walkSeed, undefined, true)
      const behaviours = (): Listed[] =>
        declared.map((b) => ({
          name: listedName(b),
          can: run.canRun(b),
          params: paramsOf(b),
          describe: b.describe,
          choices: (typed) => run.choices(b, typed),
          make: (chosen, typed) => run.make(b, chosen, typed),
        }))
      const patterns = (): ListedPattern[] =>
        declaredPatterns.map((p) => ({
          name: `${p.name}(${p.params.map((q) => q.name).join(', ')})`,
          matches: run.matchesSomething(p),
          params: p.params,
          describe: p.describe,
          choices: (typed) => run.patternChoices(p, typed),
        }))
      const failed: number[] = []
      let failure: Stop['failure']
      // each step, from page load (0): a failure is kept, and the next step goes on from there
      const attempt = (i: number, f: () => void) => {
        try {
          f()
        } catch (e) {
          if (!(e instanceof Failure)) {
            run.app.close()
            throw e
          }
          failed.push(i)
          if (i === k) {
            const { failure: fail, steps, errors, readsHover } = caught(run, e, [])
            failure = { message: fail.message, where: fail.where, steps, errors, readsHover }
          }
        }
      }
      attempt(0, () => run.checkInvariants('on page load'))
      for (const [i, s] of steps.slice(0, k).entries()) {
        let outcome = 'ok' as Outcome
        attempt(i + 1, () => void (outcome = run.step({ ...s })))
        // a replay of the same steps, from the same seed, does the same: unless the app has randomness that isn't seeded
        if (outcome === 'disabled') return { app: run.app, behaviours, patterns, failed, problem: `step ${i + 1} can't happen this time: its \`where\` doesn't hold` }
      }
      return { app: run.app, behaviours, patterns, failed, failure }
    },
  }
}

/**
 * Adds steps to `walk` until there are `steps` of them, or nothing can happen.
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
      const s: WalkStep = { b: v.b, name: v.name, values: {} }
      walk.push(s) // first, so a failure has it
      const done = run.start(s, v.inputs)
      if (done === 'ok') {
        ran.add(v)
        continue next
      }
      walk.pop()
    }
    return // nothing can happen
  }
}

/**
 * Runs `plan` again in `run`, a fresh copy of the app. A failure comes back with the steps up to it. A step that
 * can't happen any more is left out: without the step that made a card, the steps that used it go too.
 */
function replay(run: Run, plan: WalkStep[]): Caught | 'passes' {
  const walk: WalkStep[] = []
  try {
    run.checkInvariants('on page load')
    for (const s of plan) {
      walk.push({ ...s })
      const done = run.step(walk.at(-1)!)
      if (done === 'disabled') walk.pop()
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
  return plan.map((s) => ({ ...s, values: rename(s.values) }))
}

/** A step as a call in the spec's syntax: `move(title: "title 1", to: Status.done)`. */
const call = (s: WalkStep): string => s.b.show(s.values)
