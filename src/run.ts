// Runs a spec. This is the browser's side: `browser.ts` calls `runSpec`.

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
  /** how many times it was checked and held. (a behaviour: how many times it got to its end) */
  passed: number
  /** only runs are skipped, so it's 0 for an invariant */
  skipped: number
  failures: FailureReport[]
}
export type FailureReport = { message: string; where: Where; steps: Step[]; errors: string[]; readsHover: boolean }
/** Something the run was in the middle of: a behaviour, a `for`, a `pick`, a `within` or an invariant. */
type Step = { name: string; values: Values }

/** The app is wrong. */
class Failure extends Error {
  constructor(message: string, readonly where: Where) {
    super(message)
  }
}
/** This run can't happen, e.g. there's nothing to pick. */
class Skip extends Error {}

/** Runs every behaviour `runs` times, for each combination of its enum inputs, each time in a fresh app. The invariants' results come first. */
export function runSpec(src: string, file: string, html: string, runs: number): Result[] {
  const decls: (Behaviour | Invariant)[] = Object.values(compile(src, file))
  const invariants = decls.filter((d) => d.kind === 'invariant')
  const results = new Map<string, Result>()
  // counts an invariant each time it holds, and a behaviour each time it gets to its end, also when another one called it
  const passed = (name: string) => results.get(name)!.passed++

  const variants = decls.filter((d) => d.kind === 'behaviour').flatMap((b) => b.cases.map((inputs) => ({ b, inputs, name: nameOf(b, inputs) })))
  const add = (kind: Result['kind'], decl: string, name: string) => results.set(name, { kind, decl, name, passed: 0, skipped: 0, failures: [] })
  for (const { name } of invariants) add('invariant', name, name)
  for (const { b, name } of variants) add('behaviour', b.name, name)
  for (const { b, inputs, name } of variants)
    for (let i = 0; i < runs; i++) {
      const run = new Run(app.open(html), invariants, passed)
      try {
        // words first: the report shows the first failure, so it only has odd characters if they matter
        run.start(b, inputs, i === 0)
      } catch (e) {
        if (e instanceof Skip) results.get(name)!.skipped++
        else if (e instanceof Failure) {
          const report = { message: e.message, where: e.where, steps: run.steps, errors: run.app.errors, readsHover: run.app.readsHover }
          results.get(name)!.failures.push(report)
          if (run.checking) results.get(run.checking)!.failures.push(report) // the invariant that broke
        } else throw e // a bug in the runner
      } finally {
        run.app.close()
      }
    }
  return [...results.values()]
}

/** One run of one behaviour. */
class Run {
  /** what it's in the middle of, outermost first. A failure leaves this as it was */
  steps: Step[] = []
  /** whether the page is no longer as it loaded */
  acted = false
  /** the invariant it's checking. A failure leaves this as it was */
  checking?: string
  /** the patterns of the `within`s it's in, outermost first */
  scope: PNode[] = []

  constructor(readonly app: app.App, readonly invariants: Invariant[], readonly passed: (name: string) => void) {}

  /** Runs `b` with values from the page, picked at random from those its `where` allows. */
  start(b: Behaviour, inputs: Values, words: boolean) {
    this.checkInvariants('on page load')
    const values = shuffle(findAll(this.app.doc, b.node))
      .map((found) => ({ ...found, ...inputs, ...generate(b.generated, words) }))
      .find((values) => this.allows(b, values))
    if (!values) throw new Skip()
    this.behaviour(b, values)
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
        const values = shuffle(findAll(root(), cmd.node)).find((values) => cmd.guard(values).every((cond) => this.holds(cond, root)))
        if (!values) throw new Skip()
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

function shuffle<T>(list: T[]): T[] {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[list[i], list[j]] = [list[j], list[i]]
  }
  return list
}
