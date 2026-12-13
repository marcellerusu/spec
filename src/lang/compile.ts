// Compiles the spec language (see SYNTAX.md) into the runtime's data: patterns
// (PNode), conditions and commands, wrapped as behaviours. The runtime runs
// them exactly as it runs specs written in TS.
//
// Every behaviour is also built once at compile time with stand-in values
// (a "dry run", which also enters every `for` body), so mistakes in names,
// labels, types and expressions are reported before anything runs.

import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { display, varsOf, type Any, type Kind, type OneOf, type PNode, type Value, type Var, type Within } from '../pattern.ts'
import { behaviour as makeBehaviour, invariant as makeInvariant, type Behaviour, type Invariant, type Command, type Cond, type Where } from '../runtime.ts'
import { SpecSyntaxError } from './lexer.ts'
import { parse, type Arg, type Cond as CondAst, type Decl, type Expr, type Jsx, type Param, type Stmt } from './parser.ts'

export class SpecError extends Error {
  constructor(message: string, readonly line: number) {
    super(message)
  }
}

class EnumVal {
  constructor(readonly type: string, readonly name: string) {}
}
type PatVal = { pattern: PNode }
type ListVal = { list: PNode; epoch: number; name: string }
type Val = number | string | boolean | EnumVal | Var | Any | Within | OneOf | PatVal | ListVal

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const isVar = (v: unknown): v is Var => isObj(v) && '$var' in v
const isAny = (v: unknown): v is Any => isObj(v) && '$any' in v
const isPat = (v: unknown): v is PatVal => isObj(v) && 'pattern' in v
const isList = (v: unknown): v is ListVal => isObj(v) && 'list' in v
const isMatcher = (v: unknown): boolean => isObj(v) && ('$within' in v || '$oneOf' in v)

type EnumDecl = Decl & { k: 'enum' }
type PatternDecl = Decl & { k: 'pattern' }
type BehaviourDecl = Decl & { k: 'behaviour' | 'invariant' }

/** What a spec declares, by name: the runner runs the behaviours and checks the invariants as it goes. */
// `any`, not `Behaviour | Invariant`: which one a name is depends on the spec's text
export type Module = Record<string, any>

/** Compiles a `.spec` file into a module, as the runner expects. */
export function compileFile(file: string): Module {
  return compile(readFileSync(file, 'utf8'), relative(process.cwd(), file))
}

export function compile(src: string, file = '<spec>'): Module {
  const lines = src.split('\n')
  try {
    return new Compiler(parse(src), file, lines).run()
  } catch (e) {
    if (e instanceof SpecError) throw new Error(`${file}:${e.line}: ${e.message}\n    ${lines[e.line - 1]?.trim() ?? ''}`)
    if (e instanceof SpecSyntaxError) throw new Error(`${file}:${e.message}\n    ${lines[e.line - 1]?.trim() ?? ''}`)
    throw e
  }
}

// one behaviour's names while its body is built
type Scope = { vars: Map<string, Val>; epoch: { n: number } }

class Compiler {
  enums = new Map<string, EnumDecl>()
  patterns = new Map<string, PatternDecl>()
  decls = new Map<string, BehaviourDecl>()
  behaviours = new Map<string, Behaviour<any>>()
  invariants = new Map<string, Invariant>()
  dry = false

  constructor(
    readonly ast: Decl[],
    readonly file: string,
    readonly lines: string[],
  ) {}

  where = (line: number): Where => ({ file: this.file, line, code: this.lines[line - 1]?.trim() ?? '' })

  run(): Module {
    for (const d of this.ast) {
      if (this.enums.has(d.name) || this.patterns.has(d.name) || this.decls.has(d.name))
        throw new SpecError(`\`${d.name}\` is already defined`, d.line)
      if (d.k === 'enum') {
        if (new Set(d.cases).size !== d.cases.length) throw new SpecError(`enum \`${d.name}\` repeats a case`, d.line)
        this.enums.set(d.name, d)
      } else if (d.k === 'pattern') this.patterns.set(d.name, d)
      else this.decls.set(d.name, d)
    }
    for (const d of [...this.patterns.values(), ...this.decls.values()]) {
      const seen = new Set<string>()
      for (const p of d.params) {
        if (seen.has(p.name)) throw new SpecError(`parameter \`${p.name}\` is declared twice`, p.line)
        seen.add(p.name)
        this.kind(p)
      }
    }
    for (const d of this.decls.values())
      if (d.k === 'invariant') this.invariants.set(d.name, this.invariant(d))
      else this.behaviours.set(d.name, this.behaviour(d))
    this.dry = true
    for (const d of this.decls.values()) (this.behaviours.get(d.name) ?? this.invariants.get(d.name))!.build(this.standIns(d.params))
    this.dry = false
    return Object.fromEntries([...this.behaviours, ...this.invariants])
  }

  // ---- types ----------------------------------------------------------------

  kind(p: Param): { kind: Kind; cases?: string[] } {
    if (p.type === 'nat' || p.type === 'bool') return { kind: p.type }
    const e = this.enums.get(p.type)
    if (e) return { kind: 'enum', cases: e.cases }
    throw new SpecError(`unknown type \`${p.type}\` (expected nat, bool or an enum)`, p.line)
  }

  standIns(params: Param[]): Record<string, unknown> {
    return Object.fromEntries(
      params.map((p) => [p.name, p.type === 'nat' ? 0 : p.type === 'bool' ? false : this.enums.get(p.type)!.cases[0]]),
    )
  }

  // a value read from the page (or given by the runner) as the parameter's type
  fromPage(p: Param, v: unknown): Val {
    return this.enums.has(p.type) ? new EnumVal(p.type, v as string) : (v as Val)
  }

  describe(v: Val): string {
    if (v instanceof EnumVal) return `${v.type}.${v.name}`
    if (isVar(v)) return `a value read from the page`
    if (isAny(v)) return '_'
    if (isPat(v)) return 'a pattern'
    if (isList(v)) return `the list \`${v.name}\``
    if (isMatcher(v)) return 'a matcher'
    return JSON.stringify(v)
  }

  check(v: Val, p: Param, line: number, what: string) {
    const bad = () => new SpecError(`${what}: \`${p.name}\` is a ${p.type}, got ${this.describe(v)}`, line)
    if (isVar(v) || isAny(v)) {
      const k = this.kind(p)
      const vk = isVar(v) ? v.kind : v.$any
      if (vk !== k.kind || JSON.stringify(v.cases) !== JSON.stringify(k.cases)) throw bad()
      return
    }
    if (p.type === 'nat') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw bad()
    } else if (p.type === 'bool') {
      if (typeof v !== 'boolean') throw bad()
    } else if (!(v instanceof EnumVal) || v.type !== p.type) throw bad()
  }

  // ---- expressions ----------------------------------------------------------

  // `expected`: the parameter this value is for, so `.open` knows its enum
  expr(e: Expr, vars: Map<string, Val>, expected?: Param): Val {
    switch (e.k) {
      case 'num':
        return e.v
      case 'str':
        return e.v
      case 'bool':
        return e.v
      case 'any':
        if (!expected) throw new SpecError(`\`_\` can only be a pattern argument`, e.line)
        return { $any: this.kind(expected).kind, cases: this.kind(expected).cases }
      case 'name': {
        const v = vars.get(e.name)
        if (v !== undefined) return v
        const p = this.patterns.get(e.name)
        if (p && !p.params.length) return { pattern: this.pattern(p.body, new Map()) }
        if (p) throw new SpecError(`pattern \`${e.name}\` takes arguments: ${e.name}(${p.params.map((p) => p.name).join(', ')})`, e.line)
        throw new SpecError(`unknown name \`${e.name}\``, e.line)
      }
      case 'case': {
        const type = e.type ?? (expected && this.enums.has(expected.type) ? expected.type : undefined)
        if (!type) throw new SpecError(`\`.${e.name}\` needs a known enum type here: write the enum's name, e.g. State.${e.name}`, e.line)
        const en = this.enums.get(type)
        if (!en) throw new SpecError(`unknown enum \`${type}\``, e.line)
        if (!en.cases.includes(e.name)) throw new SpecError(`\`${type}\` has no case \`${e.name}\` (cases: ${en.cases.join(', ')})`, e.line)
        return new EnumVal(type, e.name)
      }
      case 'neg':
      case 'binary': {
        const num = (x: Expr) => {
          const v = this.expr(x, vars)
          if (typeof v === 'number') return v
          if (isVar(v)) throw new SpecError(`a value read from the page can't be used in an expression: it can't be read back through arithmetic`, e.line)
          throw new SpecError(`arithmetic needs numbers, got ${this.describe(v)}`, e.line)
        }
        if (e.k === 'neg') return -num(e.e)
        return e.op === '+' ? num(e.l) + num(e.r) : num(e.l) - num(e.r)
      }
      case 'within': {
        const lo = this.expr(e.lo, vars)
        const hi = this.expr(e.hi, vars)
        if (typeof lo !== 'number' || typeof hi !== 'number')
          throw new SpecError(`within(...) needs numbers, got ${this.describe(typeof lo !== 'number' ? lo : hi)}`, e.line)
        return { $within: [lo, hi] }
      }
      case 'list':
        return {
          $oneOf: e.items.map((item) => {
            const v = this.expr(item, vars)
            if (typeof v === 'number' || typeof v === 'string') return v
            if (typeof v === 'boolean') return String(v)
            if (v instanceof EnumVal) return v.name
            throw new SpecError(`a list can only hold plain values, got ${this.describe(v)}`, e.line)
          }),
        }
      case 'call':
        return { pattern: this.call(e.name, e.args, vars, e.line) }
      case 'jsx':
        return { pattern: this.jsx(e.el, vars) }
      case 'and':
        return { pattern: this.and(e.parts, vars, e.line) }
    }
  }

  pattern(e: Expr, vars: Map<string, Val>): PNode {
    const v = this.expr(e, vars)
    if (!isPat(v)) throw new SpecError(`expected a pattern, got ${this.describe(v)}`, e.line)
    return v.pattern
  }

  // matches arguments to parameters: in order, all of them, labelled unless the
  // argument is `_` or a name equal to the parameter's
  args(what: string, params: Param[], args: Arg[], line: number): { p: Param; a: Arg }[] {
    const sig = `${what}(${params.map((p) => p.name).join(', ')})`
    if (args.length !== params.length)
      throw new SpecError(`${sig} takes ${params.length} argument${params.length === 1 ? '' : 's'}, got ${args.length}: every parameter needs one (use _ for any value)`, line)
    return params.map((p, i) => {
      const a = args[i]
      if (a.label !== undefined && a.label !== p.name)
        throw new SpecError(`argument ${i + 1} of ${sig} is \`${p.name}\`, but it's labelled \`${a.label}\``, a.line)
      const punned = a.value.k === 'name' && a.value.name === p.name
      if (a.label === undefined && !punned && a.value.k !== 'any')
        throw new SpecError(`argument ${i + 1} of ${sig} needs its label: ${p.name}: ...`, a.line)
      return { p, a }
    })
  }

  call(name: string, args: Arg[], vars: Map<string, Val>, line: number): PNode {
    const d = this.patterns.get(name)
    if (!d) throw new SpecError(this.decls.has(name) ? `\`${name}\` is ${this.decls.get(name)!.k === 'invariant' ? 'an invariant' : 'a behaviour'}, not a pattern` : `unknown pattern \`${name}\``, line)
    const inner = new Map<string, Val>()
    for (const { p, a } of this.args(name, d.params, args, line)) {
      const v = this.expr(a.value, vars, p)
      this.check(v, p, a.line, name)
      inner.set(p.name, v)
    }
    return this.pattern(d.body, inner)
  }

  // one element that matches every part: all their constraints are kept
  and(parts: Expr[], vars: Map<string, Val>, line: number): PNode {
    const nodes = parts.map((p) => this.pattern(p, vars))
    const tags = [...new Set(nodes.flatMap((n) => n.tags))]
    if (tags.length > 1) throw new SpecError(`this can never match: one element can't be both ${tags.map((t) => `<${t}>`).join(' and ')}`, line)
    return { tags, attrs: nodes.flatMap((n) => n.attrs), children: nodes.flatMap((n) => n.children) }
  }

  jsx(el: Jsx, vars: Map<string, Val>): PNode {
    const attrs = new Map<string, Value>()
    for (const a of el.attrs) {
      if (attrs.has(a.name)) throw new SpecError(`attribute \`${a.name}\` is written twice`, a.line)
      attrs.set(a.name, this.attr(this.expr(a.value, vars), a.value.line))
    }
    return { tags: el.tag === 'any' ? [] : [el.tag], attrs: [...attrs], children: el.children.map((c) => this.jsx(c, vars)) }
  }

  attr(v: Val, line: number): Value {
    if (typeof v === 'number' || typeof v === 'string') return v
    if (typeof v === 'boolean') return String(v)
    if (v instanceof EnumVal) return v.name
    if (isVar(v) || isAny(v) || isMatcher(v)) return v as Value
    throw new SpecError(`an attribute value can't be ${this.describe(v)}`, line)
  }

  // ---- behaviours -----------------------------------------------------------

  // where a declaration's parameters come from, and its scope once they have values
  candidates(d: BehaviourDecl) {
    // the `some(...)` in `where` whose pattern reads every parameter lists the candidates
    const asVars = new Map<string, Val>(d.params.map((p) => [p.name, { $var: p.name, ...this.kind(p) }]))
    let source: (CondAst & { k: 'some' | 'none' }) | undefined
    let node: PNode = { tags: [], attrs: [], children: [] }
    for (const c of d.where) {
      if (c.k !== 'some') continue
      let n: PNode
      try {
        n = this.pattern(c.pattern, asVars)
      } catch (e) {
        if (e instanceof SpecError && e.message.startsWith('a value read from the page')) continue
        throw e
      }
      const read = new Set(varsOf(n).map((v) => v.$var))
      if (d.params.every((p) => read.has(p.name))) {
        source = c
        node = n
        break
      }
    }
    if (d.params.length && !source)
      throw new SpecError(
        `${d.k} \`${d.name}\` needs a \`where some(...)\` whose pattern takes every parameter (${d.params.map((p) => p.name).join(', ')}) straight into an attribute, so the runner can find values on the page`,
        d.line,
      )

    const scope = (c: Record<string, unknown>): Scope => ({
      vars: new Map(d.params.map((p) => [p.name, this.fromPage(p, c[p.name])])),
      epoch: { n: 0 },
    })
    return { source, node, scope }
  }

  behaviour(d: BehaviourDecl): Behaviour<any> {
    const { source, node, scope } = this.candidates(d)
    return makeBehaviour(
      node,
      (c) => (source ? this.pattern(source.pattern, scope(c).vars) : node),
      (c) => {
        const s = scope(c)
        const guard: Command[] = d.where
          .filter((w) => w !== source)
          .map((w) => ({ kind: 'assume', cond: this.cond(w, s.vars), where: this.where(w.line) }))
        return [...guard, ...this.block(d.body, s)]
      },
    )
  }

  invariant(d: BehaviourDecl): Invariant {
    this.onlyChecks(d.body)
    const { source, node, scope } = this.candidates(d)
    return makeInvariant(node, (c) => {
      const s = scope(c)
      return { guard: d.where.filter((w) => w !== source).map((w) => this.cond(w, s.vars)), body: this.block(d.body, s) }
    })
  }

  // an invariant only looks at the page, and all of it is checked together
  onlyChecks(stmts: Stmt[]) {
    for (const st of stmts)
      if (st.k === 'if') this.onlyChecks(st.body)
      else if (st.k !== 'assert') throw new SpecError(`an invariant can only contain \`assert\` and \`if\``, st.line)
  }

  cond(c: CondAst, vars: Map<string, Val>): Cond {
    if (c.k !== 'count') return { kind: c.k, node: this.pattern(c.pattern, vars) }
    const l = this.pattern(c.l, vars)
    if (c.r.k === 'len') return { kind: 'count', l, r: this.pattern(c.r.pattern, vars) }
    const r = this.expr(c.r.e, vars)
    if (typeof r !== 'number') throw new SpecError(`len(...) can only be compared to a number or another len(...), got ${this.describe(r)}`, c.line)
    return { kind: 'count', l, r }
  }

  // `when`s nested inside each other, one per condition
  guarded(conds: CondAst[], vars: Map<string, Val>, body: Command[]): Command[] {
    return conds.reduceRight<Command[]>((inner, c) => [{ kind: 'when', cond: this.cond(c, vars), body: inner }], body)
  }

  block(stmts: Stmt[], s: Scope): Command[] {
    // the names a `pick` makes are for the rest of its block, so the rest is its body
    const i = stmts.findIndex((st) => st.k === 'pick')
    const before = stmts.slice(0, i < 0 ? undefined : i).flatMap((st) => this.stmt(st, s))
    return i < 0 ? before : [...before, ...this.pick(stmts[i] as Stmt & { k: 'pick' }, stmts.slice(i + 1), s)]
  }

  define(s: Scope, name: string, v: Val, line: number) {
    if (s.vars.has(name)) throw new SpecError(`\`${name}\` is already defined: reusing a name isn't allowed, pick a new one`, line)
    s.vars.set(name, v)
  }

  stmt(st: Stmt, s: Scope): Command[] {
    const where = this.where(st.line)
    switch (st.k) {
      case 'press':
        s.epoch.n++
        return [{ kind: 'press', name: st.button, node: this.pattern(st.pattern, s.vars), where }]
      case 'assert':
        return st.conds.map((c) => ({ kind: 'assert', cond: this.cond(c, s.vars), message: 'assert failed', where }))
      case 'if': {
        const body = this.block(st.body, s)
        return this.guarded(st.conds, s.vars, body)
      }
      case 'let':
        this.define(s, st.name, { list: this.pattern(st.pattern, s.vars), epoch: s.epoch.n, name: st.name }, st.line)
        return []
      case 'call': {
        const d = this.decls.get(st.name)
        if (d?.k === 'invariant') throw new SpecError(`\`${st.name}\` is an invariant: it's checked after every action, not called`, st.line)
        const b = this.behaviours.get(st.name)
        if (!d || !b) throw new SpecError(this.patterns.has(st.name) ? `\`${st.name}\` is a pattern: use it in click, some(...) or none(...)` : `unknown behaviour \`${st.name}\``, st.line)
        const c: Record<string, unknown> = {}
        for (const { p, a } of this.args(st.name, d.params, st.args, st.line)) {
          if (a.value.k === 'any') throw new SpecError(`a behaviour argument can't be _: pass a value`, a.line)
          const v = this.expr(a.value, s.vars, p)
          this.check(v, p, a.line, st.name)
          c[p.name] = v instanceof EnumVal ? v.name : v
        }
        s.epoch.n++
        return [{ kind: 'call', behaviour: b, c, where }]
      }
      case 'for':
        return this.forIn(st as Stmt & { k: 'for' }, s, where)
      case 'pick':
        throw new Error('unreachable: block() handles pick')
    }
  }

  // whether running the statements can change the page
  touches(stmts: Stmt[]): boolean {
    return stmts.some((x) => x.k === 'press' || x.k === 'call' || ((x.k === 'if' || x.k === 'for') && this.touches(x.body)))
  }

  // `d in list`, after `for` or `pick`: the elements to read, and how to read them through `d`
  readFrom(st: Stmt & { k: 'for' | 'pick' }, s: Scope, where: Where) {
    let list: PNode
    if (st.list.k === 'all') list = this.pattern(st.list.pattern, s.vars)
    else {
      const v = s.vars.get(st.list.name)
      if (!isList(v)) throw new SpecError(v === undefined ? `unknown name \`${st.list.name}\`` : `\`${st.list.name}\` is not a list`, st.line)
      if (v.epoch !== s.epoch.n)
        throw new SpecError(`\`${st.list.name}\` was read before an action: reading a list after an action isn't supported yet, move \`${st.list.name} := all(...)\` after the action`, st.line)
      list = v.list
    }

    // the pattern after `for`: only new names and _
    const r = st.read
    if (r.k !== 'call') throw new SpecError(`expected a pattern call after \`${st.k}\`, e.g. ${st.k} cell(x: x1, y: y1, _, _) in ...`, r.line)
    const d = this.patterns.get(r.name)
    if (!d) throw new SpecError(`unknown pattern \`${r.name}\``, r.line)
    const binders: Param[] = []
    const args = this.args(r.name, d.params, r.args, r.line).map(({ p, a }) => {
      if (a.value.k === 'any') return a
      if (a.value.k !== 'name')
        throw new SpecError(`after \`${st.k}\`, each argument is a new name or _ (filter in all(...) instead)`, a.line)
      const name = a.value.name
      if (s.vars.has(name) || binders.some((b) => b.name === name))
        throw new SpecError(`\`${name}\` is already defined: reusing a name isn't allowed, pick a new one`, a.line)
      binders.push({ ...p, name })
      return a
    })
    const asVars = new Map<string, Val>(binders.map((b) => [b.name, { $var: b.name, ...this.kind(b) }]))
    let read: PNode
    try {
      read = this.call(r.name, args, asVars, r.line)
    } catch (e) {
      if (e instanceof SpecError && e.message.startsWith('a value read from the page'))
        throw new SpecError(`\`${r.name}\` computes with its parameters, so it can't read values back: read through a pattern that puts each parameter straight into an attribute`, r.line)
      throw e
    }

    const node: PNode = { tags: [...list.tags, ...read.tags], attrs: [...list.attrs, ...read.attrs], children: [...list.children, ...read.children] }
    const fits: Command = { kind: 'assert', cond: { kind: 'fits', node: list, read }, message: `an element in the list doesn't fit ${display(read)}`, where }
    // a copy of the scope with the new names filled in
    const outer = new Map(s.vars)
    const bind = (b: Record<string, unknown>) => {
      const vars = new Map(outer)
      for (const p of binders) vars.set(p.name, this.fromPage(p, b[p.name]))
      return vars
    }
    return { node, fits, bind, standIns: this.standIns(binders), label: where.code.replace(/\s*\{$/, '') }
  }

  forIn(st: Stmt & { k: 'for' }, s: Scope, where: Where): Command[] {
    const { node, fits, bind, standIns, label } = this.readFrom(st, s, where)
    // an action in the body also comes before the next time round
    if (this.touches(st.body)) s.epoch.n++
    const epoch = s.epoch.n
    const body = (b: Record<string, unknown>): Command[] => {
      const inner: Scope = { vars: bind(b), epoch: { n: epoch } }
      return this.guarded(st.where, inner.vars, this.block(st.body, inner))
    }
    if (this.dry) body(standIns)
    return [fits, { kind: 'forAll', node, body, where, label }]
  }

  pick(st: Stmt & { k: 'pick' }, rest: Stmt[], s: Scope): Command[] {
    const { node, fits, bind, standIns, label } = this.readFrom(st, s, this.where(st.line))
    const epoch = s.epoch.n
    const guard = (b: Record<string, unknown>) => {
      const vars = bind(b)
      return st.where.map((c) => this.cond(c, vars))
    }
    const body = (b: Record<string, unknown>) => this.block(rest, { vars: bind(b), epoch: { n: epoch } })
    if (this.dry) guard(standIns), body(standIns)
    if (this.touches(rest)) s.epoch.n++
    return [fits, { kind: 'pick', node, guard, body, where: this.where(st.line), label }]
  }
}
