// Compiles the spec language (see SPEC.md) into the runtime's data: patterns
// (PNode), conditions and commands, wrapped as behaviours and invariants.
//
// Every behaviour is also built once at compile time with stand-in values
// (a "dry run", which also enters every `for` body), so mistakes in names,
// labels, types and expressions are reported before anything runs.

import { display, isVar, readsOf, varsOf, type Any, type Kind, type Pattern, type PNode, type Range, type Text, type Value, type Var } from '../pattern.ts'
import { isKey, isQuery, KEYS, Snapshot, type Behaviour, type DeclaredPattern, type Query, type Values, type Generated, type Invariant, type Command, type Cond, type Matches, type Where } from '../commands.ts'
import { SpecSyntaxError } from './lexer.ts'
import { parse, type Arg, type Cond as CondAst, type Decl, type Expr, type Jsx, type Matches as MatchesAst, type Param, type Source, type Stmt } from './parser.ts'

export class SpecError extends Error {
  constructor(message: string, readonly line: number) {
    super(message)
  }
}

/** A number that isn't a `nat`. Numbers are computed while a spec runs, so this can happen then too. */
class NotNat extends SpecError {}

class EnumVal {
  constructor(readonly type: string, readonly name: string) {}
}
type PatVal = { pattern: Pattern | Query }
type Val = number | string | boolean | EnumVal | Var | Any | Range | PatVal | Snapshot

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const isAny = (v: unknown): v is Any => isObj(v) && '$any' in v
const isPat = (v: unknown): v is PatVal => isObj(v) && 'pattern' in v
const isRange = (v: unknown): v is Range => isObj(v) && '$range' in v

const NOTHING: PNode = { tags: [], attrs: [], texts: [], children: [] }
// one element that matches both: all their constraints are kept
const merge = (a: PNode, b: PNode): PNode =>
  ({ tags: [...new Set([...a.tags, ...b.tags])], attrs: [...a.attrs, ...b.attrs], texts: [...a.texts, ...b.texts], children: [...a.children, ...b.children] })
// every way of choosing one alternative from each of `parts`, joined onto `start` one after another
const product = (start: PNode, parts: Pattern[], join: (a: PNode, b: PNode) => PNode): Pattern =>
  parts.reduce<Pattern>((ways, alts) => ways.flatMap((way) => alts.map((alt) => join(way, alt))), [start])

// the names a piece of syntax uses, found once for each piece
const namesIn = new WeakMap<object, string[]>()
function namesOf(ast: object): string[] {
  let found = namesIn.get(ast)
  if (!found) {
    const all = new Set<string>()
    const walk = (x: unknown) => {
      if (Array.isArray(x)) x.forEach(walk)
      else if (isObj(x)) {
        if (x.k === 'name' || x.k === 'snapshot') all.add(x.name as string)
        Object.values(x).forEach(walk)
      }
    }
    walk(ast)
    namesIn.set(ast, (found = [...all]))
  }
  return found
}
const ids = new WeakMap<object, number>()
let lastId = 0
const idOf = (ast: object) => ids.get(ast) ?? (ids.set(ast, ++lastId), lastId)
// what a piece of syntax compiles to depends only on it and the values of the names it uses
const keyOf = (ast: object, vars: Map<string, Val>) => `${idOf(ast)} ${JSON.stringify(namesOf(ast).map((n) => vars.get(n) ?? null))}`

type EnumDecl = Decl & { k: 'enum' }
type PatternDecl = Decl & { k: 'pattern' }
type BehaviourDecl = Decl & { k: 'behaviour' | 'invariant' }

/**
 * What a spec declares, by name: the runner runs the behaviours and checks the invariants as it goes. The patterns are
 * there for the debugger to list.
 */
// `any`, not `Behaviour | Invariant | DeclaredPattern`: which one a name is depends on the spec's text
export type Module = Record<string, any>

/** Compiles a spec's text into a module, as the runner expects. */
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

// the names in scope, and their values
type Scope = Map<string, Val>

class Compiler {
  enums = new Map<string, EnumDecl>()
  patterns = new Map<string, PatternDecl>()
  decls = new Map<string, BehaviourDecl>()
  behaviours = new Map<string, Behaviour>()
  invariants = new Map<string, Invariant>()
  dry = false
  // the patterns that call themselves, and those being built by the dry run
  recursive = new Set<string>()
  expanding = new Set<string>()
  // what each piece of syntax compiled to, by its key
  compiledPatterns = new Map<string, Pattern | Query>()
  compiledConds = new Map<string, Cond>()

  constructor(
    readonly ast: Decl[],
    readonly file: string,
    readonly lines: string[],
  ) {}

  where = (line: number): Where => ({ file: this.file, line, code: this.lines[line - 1]?.trim() ?? '' })

  // what the report calls a block: the line it starts on
  label = (where: Where) => where.code.replace(/\s*\{$/, '')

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
        if (p.range && d.k === 'pattern')
          throw new SpecError(`\`${p.name}\`: a pattern's parameter can't be a range. Narrow it where it's used, e.g. p & <any data-x={1..=9} />`, p.line)
        seen.add(p.name)
        this.kind(p)
      }
    }
    this.checkRecursion()
    for (const d of this.decls.values())
      if (d.k === 'invariant') this.invariants.set(d.name, this.invariant(d))
      else this.behaviours.set(d.name, this.behaviour(d))
    this.dry = true
    for (const d of this.decls.values()) {
      const standIns = this.standIns(d.params)
      const decl: Behaviour | Invariant = this.behaviours.get(d.name) ?? this.invariants.get(d.name)!
      if (decl.kind === 'behaviour') Array.from(decl.guard(standIns)) // every condition: checking would stop at one that fails
      decl.build(standIns)
    }
    this.dry = false
    const patterns = [...this.patterns.values()].map((d): [string, DeclaredPattern] => [d.name, this.declaredPattern(d)])
    return Object.fromEntries([...this.behaviours, ...this.invariants, ...patterns])
  }

  // ---- recursion ------------------------------------------------------------

  // A pattern can call itself only as the whole result of a comprehension, each argument a name its `for` reads or its
  // own parameter unchanged: then every call has values from the page, so there are only so many, and each is expanded
  // once. It can't reach itself through another pattern.
  checkRecursion() {
    // the patterns a piece of syntax calls: by name with (...), or a constant by its name
    const calls = (ast: object) => {
      const found = new Set<string>()
      const walk = (x: unknown) => {
        if (Array.isArray(x)) x.forEach(walk)
        else if (isObj(x)) {
          if ((x.k === 'call' || (x.k === 'name' && this.patterns.get(x.name as string)?.params.length === 0)) && this.patterns.has(x.name as string))
            found.add(x.name as string)
          Object.values(x).forEach(walk)
        }
      }
      walk(ast)
      return found
    }
    const graph = new Map([...this.patterns.values()].map((d) => [d.name, calls(d.body)]))
    for (const d of this.patterns.values()) {
      // through others: a path back to `d` that starts with another pattern
      const seen = new Set<string>()
      const reaches = (from: string, path: string[]): string[] | undefined => {
        for (const next of graph.get(from) ?? []) {
          if (next === d.name) return path
          if (next === from || seen.has(next)) continue
          seen.add(next)
          const found = reaches(next, [...path, next])
          if (found) return found
        }
      }
      for (const first of graph.get(d.name) ?? []) {
        if (first === d.name) continue
        const path = seen.has(first) ? undefined : (seen.add(first), reaches(first, [first]))
        if (path) throw new SpecError(`\`${d.name}\` calls itself through ${path.map((n) => `\`${n}\``).join(', then ')}: a pattern can only call itself directly`, d.line)
      }
      if (graph.get(d.name)?.has(d.name)) {
        this.recursive.add(d.name)
        this.selfCalls(d)
      }
    }
  }

  // each call `d` makes to itself: the whole result of a comprehension, not under &, with names for arguments
  selfCalls(d: PatternDecl) {
    const walk = (x: unknown, parent: Record<string, unknown> | undefined, underAnd: boolean) => {
      if (Array.isArray(x)) return x.forEach((y) => walk(y, parent, underAnd))
      if (!isObj(x)) return
      if ((x.k === 'call' || x.k === 'name') && x.name === d.name) {
        const comp = parent?.k === 'comp' && parent.result === x ? (parent as Expr & { k: 'comp' }) : undefined
        if (!comp) throw new SpecError(`\`${d.name}\` can only call itself as the whole result of a comprehension: ${d.name}(...) for d in all(...)`, x.line as number)
        if (underAnd) throw new SpecError(`the comprehension that calls \`${d.name}\` can't be joined with &: narrow what goes in its all(...) instead`, x.line as number)
        const read = comp.read.k === 'call' ? comp.read.args.flatMap((a) => (a.value.k === 'name' ? [a.value.name] : [])) : []
        const args = x.k === 'call' ? (x.args as Arg[]) : []
        for (const { p, a } of this.args(d.name, d.params, args, x.line as number, true)) {
          const v = a.value
          if (v.k !== 'name' || !(read.includes(v.name) || v.name === p.name))
            throw new SpecError(`\`${d.name}\` calls itself with \`${p.name}\` being something else than a name its for reads (${read.join(', ') || 'none'}) or its own \`${p.name}\`: then the calls could go on forever`, a.line)
        }
      }
      for (const v of Object.values(x)) walk(v, x.k ? x : parent, underAnd || x.k === 'and')
    }
    walk(d.body, undefined, false)
  }

  // ---- types ----------------------------------------------------------------

  kind(p: Param): { kind: Kind; cases?: string[]; range?: { lo: number; hi: number } } {
    if (p.range) {
      const { lo, hi } = p.range
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) throw new SpecError(`\`${p.name}\`: a range type's bounds are whole numbers`, p.line)
      if (lo > hi) throw new SpecError(`\`${p.name}\`: the range is empty, so it has no values`, p.line)
      return { kind: 'nat', range: p.range }
    }
    if (p.type === 'nat' || p.type === 'bool' || p.type === 'string') return { kind: p.type }
    if (p.type === 'rawstring') return { kind: 'string' } // only generated differently
    const e = this.enums.get(p.type)
    if (e) return { kind: 'enum', cases: e.cases }
    throw new SpecError(`unknown type \`${p.type}\` (expected nat, bool, string, rawstring or an enum)`, p.line)
  }

  standIns(params: Param[]): Record<string, unknown> {
    return Object.fromEntries(
      params.map((p) => {
        const { kind, cases, range } = this.kind(p)
        return [p.name, range ? range.lo : kind === 'nat' ? 0 : kind === 'bool' ? false : kind === 'string' ? '' : cases![0]]
      }),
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
    if (v instanceof Snapshot) return `the snapshot \`${v.name}\``
    if (isRange(v)) return 'a range'
    return JSON.stringify(v)
  }

  // a call with values read from the page (or given by the runner), each as the spec writes it: `f(kind: Filter.todo, desc: "a")`.
  // `labels`: what to call each parameter, when it isn't its name
  written(name: string, params: Param[], c: Record<string, unknown>, labels = params.map((p) => p.name)): string {
    return `${name}(${params.map((p, i) => `${labels[i]}: ${this.describe(this.fromPage(p, c[p.name]))}`).join(', ')})`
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
      if (typeof v !== 'number') throw bad()
      // stand-in values say nothing about the numbers computed from them
      if (!this.dry && (!Number.isInteger(v) || v < 0)) throw new NotNat(bad().message, line)
    } else if (p.type === 'bool') {
      if (typeof v !== 'boolean') throw bad()
    } else if (this.kind(p).kind === 'string') {
      if (typeof v !== 'string') throw bad()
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
        if (p && !p.params.length) return { pattern: this.found(p.body, new Map()) }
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
        if (e.k === 'neg') return -this.number(e.e, vars, 'arithmetic')
        const l = this.number(e.l, vars, 'arithmetic')
        const r = this.number(e.r, vars, 'arithmetic')
        return e.op === '+' ? l + r : e.op === '-' ? l - r : l * r
      }
      case 'range':
        return { $range: { lo: this.number(e.lo, vars, 'a range'), hi: this.number(e.hi, vars, 'a range'), inclusive: e.inclusive } }
      case 'call':
        return { pattern: this.call(e.name, e.args, vars, e.line) }
      case 'jsx':
        return { pattern: this.jsx(e.el, vars) }
      case 'and':
        return { pattern: this.and(e.parts, vars, e.line) }
      case 'or':
        return { pattern: this.union(e.parts.map((p) => this.found(p, vars))) }
      case 'comp':
        return { pattern: this.comprehension(e, vars) }
      case 'tuple':
        throw new SpecError(`a tuple can only be compared: (a, b) == (c, d)`, e.line)
      case 'oneOf':
        throw new SpecError(`several values, a | b, can only be a pattern's argument`, e.line)
    }
  }

  // an operand of arithmetic, or an end of a range
  number(e: Expr, vars: Map<string, Val>, what: string): number {
    const v = this.expr(e, vars)
    if (typeof v === 'number') return v
    if (isVar(v)) throw new SpecError(`a value read from the page can't be used in an expression: it can't be read back through ${what}`, e.line)
    throw new SpecError(`${what} needs numbers, got ${this.describe(v)}`, e.line)
  }

  // a pattern, which is about each element alone: what an action acts on, and what's inside a literal
  pattern(e: Expr, vars: Map<string, Val>): Pattern {
    const p = this.found(e, vars)
    if (isQuery(p)) throw new SpecError(`a comprehension (p for ...) asks the page, so it can only go in some(...), none(...), len(...) or all(...)`, e.line)
    return p
  }

  // a pattern, or a query (a comprehension, or something made with one): what conditions and all(...) look at
  found(e: Expr, vars: Map<string, Val>): Pattern | Query {
    return this.cached(this.compiledPatterns, e, vars, () => {
      // patterns aren't values, so a variable with the same name is something else
      if (e.k === 'name' && vars.get(e.name) instanceof Snapshot)
        throw new SpecError(`\`${e.name}\` is a snapshot: it can only go after \`in\`, e.g. for cell(x: x1) in ${e.name}`, e.line)
      const constant = e.k === 'name' ? this.patterns.get(e.name) : undefined
      if (constant && !constant.params.length) return this.found(constant.body, new Map())
      const v = this.expr(e, vars)
      if (!isPat(v)) throw new SpecError(`expected a pattern, got ${this.describe(v)}`, e.line)
      return v.pattern
    })
  }

  // what `build` makes of `ast`, built once for each set of values of the names it uses: none of it depends on the
  // page, and a run compiles the same pieces with the same values over and over. (The dry run builds everything, to check it.)
  cached<T>(cache: Map<string, T>, ast: object, vars: Map<string, Val>, build: () => T): T {
    // a snapshot is made afresh each time a behaviour runs, so what uses one is built afresh too
    if (this.dry || namesOf(ast).some((name) => vars.get(name) instanceof Snapshot)) return build()
    const key = keyOf(ast, vars)
    let built = cache.get(key)
    if (built === undefined) cache.set(key, (built = build()))
    return built
  }

  // matches arguments to parameters by name. Each one is labelled, or is a variable with its parameter's name. There
  // are no positions: a parameter with no argument is `_`, any value, unless `all` says every one needs a value
  args(what: string, params: Param[], args: Arg[], line: number, all = false): { p: Param; a: Arg }[] {
    const sig = `${what}(${params.map((p) => p.name).join(', ')})`
    const given = new Map<string, Arg>()
    for (const a of args) {
      const punned = a.label === undefined && a.value.k === 'name' ? a.value.name : undefined
      if (a.label === undefined && a.value.k === 'any')
        throw new SpecError(`${sig}: leave out \`_\`. Arguments have no positions, and a parameter with no argument is any value`, a.line)
      const name = a.label ?? punned
      if (name === undefined) throw new SpecError(`${sig}: this argument needs a label, the parameter it's for, e.g. ${params[0]?.name ?? 'x'}: ...`, a.line)
      if (!params.some((p) => p.name === name))
        throw new SpecError(punned ? `\`${name}\` isn't a parameter of ${sig}: label it, e.g. ${params[0]?.name ?? 'x'}: ${name}` : `${sig} has no parameter \`${name}\``, a.line)
      if (given.has(name)) throw new SpecError(`${sig}: \`${name}\` is given twice`, a.line)
      given.set(name, a)
    }
    return params.map((p) => {
      const a = given.get(p.name)
      if (a) return { p, a }
      if (all) throw new SpecError(`${sig} needs a value for \`${p.name}\``, line)
      return { p, a: { label: p.name, value: { k: 'any', line }, line } }
    })
  }

  call(name: string, args: Arg[], vars: Map<string, Val>, line: number): Pattern | Query {
    const d = this.patterns.get(name)
    if (!d) throw new SpecError(this.decls.has(name) ? `\`${name}\` is ${this.decls.get(name)!.k === 'invariant' ? 'an invariant' : 'a behaviour'}, not a pattern` : `unknown pattern \`${name}\``, line)
    // `state: .init | .closed` is the pattern with each value in turn, as its alternatives: with several, every combination
    let ways = [new Map<string, Val>()]
    for (const { p, a } of this.args(name, d.params, args, line)) {
      const values = (a.value.k === 'oneOf' ? a.value.parts : [a.value]).map((part) => {
        if (a.value.k === 'oneOf' && part.k === 'any') throw new SpecError(`\`_\` is already any value, so it can't be one of several`, part.line)
        const v = this.expr(part, vars, p)
        this.check(v, p, part.line, name)
        return v
      })
      ways = ways.flatMap((inner) => values.map((v) => new Map(inner).set(p.name, v)))
    }
    if (!this.recursive.has(name)) return this.union(ways.map((inner) => this.found(d.body, inner)))
    // a pattern that calls itself: each call is tagged with its arguments, so the runner expands each one once. The dry
    // run builds every comprehension's result, so there a call inside its own body is left empty, or it would never end
    if (this.dry && this.expanding.has(name)) return { pattern: [], comps: [], parts: [] }
    this.expanding.add(name)
    try {
      return this.union(ways.map((inner) => {
        const q = this.found(d.body, inner)
        return isQuery(q) ? { ...q, call: `${name} ${JSON.stringify([...inner])}` } : q
      }))
    } finally {
      this.expanding.delete(name)
    }
  }

  // p | q: a pattern's alternatives, and a query's comprehensions, together. A query that's narrowed, or a call to a
  // pattern that calls itself, stays whole
  union(parts: (Pattern | Query)[]): Pattern | Query {
    if (!parts.some(isQuery)) return (parts as Pattern[]).flat()
    const queries = parts.filter(isQuery)
    const plain = queries.filter((q) => !q.only && !q.call)
    return {
      pattern: [...parts.filter((p): p is Pattern => !isQuery(p)).flat(), ...plain.flatMap((q) => q.pattern)],
      comps: plain.flatMap((q) => q.comps),
      parts: [...plain.flatMap((q) => q.parts), ...queries.filter((q) => q.only || q.call)],
    }
  }

  // q & p: the elements of `q` that also match `p`. A pattern gets the constraints of both, and a combination with two
  // tags is left out; a query's elements are found first, then the ones that don't match `p` are left out
  narrow(q: Pattern | Query, p: Pattern): Pattern | Query {
    if (!isQuery(q)) return product(NOTHING, [q, p], merge).filter((n) => n.tags.length <= 1)
    return { pattern: [], comps: [], parts: [q], only: p }
  }

  // `result for d in all(list) where cond`, built for each element's values when it's asked
  comprehension(e: Expr & { k: 'comp' }, vars: Scope): Query {
    const list = this.source(e.all, vars)
    const { read, node, binders, bind } = this.reading(e.read, list, vars)
    const where = (b: Record<string, unknown>) => e.where.map((c) => this.cond(c, bind(b)))
    const result = (b: Record<string, unknown>) => this.found(e.result, bind(b))
    if (this.dry) {
      where(this.standIns(binders))
      result(this.standIns(binders))
    }
    return { pattern: [], comps: [{ list, read, node, where, result, at: this.where(e.line) }], parts: [] }
  }

  // one element that matches every part: all their constraints are kept. With alternatives, (p | q) & r is p & r | q & r,
  // and a combination with two tags is left out: it's an error only if that leaves nothing
  // A comprehension can be one of the parts: the rest narrow what it gives
  and(parts: Expr[], vars: Map<string, Val>, line: number): Pattern | Query {
    const found = parts.map((p) => this.found(p, vars))
    const queries = found.filter(isQuery)
    if (queries.length > 1) throw new SpecError(`& can only join a comprehension with patterns, not with another comprehension`, line)
    const ways = product(NOTHING, found.filter((p): p is Pattern => !isQuery(p)), merge)
    const possible = ways.filter((n) => n.tags.length <= 1)
    if (!possible.length) {
      const tags = ways[0].tags
      throw new SpecError(`this can never match: one element can't be both ${tags.map((t) => `<${t}>`).join(' and ')}`, line)
    }
    return queries.length ? this.narrow(queries[0], possible) : possible
  }

  // a child with alternatives makes an alternative of the whole literal for each
  jsx(el: Jsx, vars: Map<string, Val>): Pattern {
    const attrs = new Map<string, Value>()
    for (const a of el.attrs) {
      if (attrs.has(a.name)) throw new SpecError(`attribute \`${a.name}\` is written twice`, a.line)
      attrs.set(a.name, a.value ? this.attr(this.expr(a.value, vars), a.value.line) : { $present: true })
    }
    const texts: PNode['texts'] = []
    const children: Pattern[] = []
    for (const c of el.children)
      if (c.k === 'str') {
        const text = c.v.replace(/\s+/g, ' ').trim()
        if (!text) throw new SpecError(`text in a literal can't be empty`, c.line)
        texts.push(text)
      } else if (c.k === 'name' && vars.has(c.name)) {
        if (this.patterns.get(c.name)?.params.length === 0)
          throw new SpecError(`\`{${c.name}}\` could be the variable or the pattern \`${c.name}\`: rename one of them`, c.line)
        texts.push({ $text: this.attr(vars.get(c.name)!, c.line) as Text['$text'] })
      } else children.push(this.pattern(c, vars))
    if (texts.length > 1 && texts.some((t) => typeof t !== 'string'))
      throw new SpecError(`a variable is the whole text of <${el.tag}>, so it can't be mixed with other text`, el.line)
    const self: PNode = { tags: el.tag === 'any' ? [] : [el.tag], attrs: [...attrs], texts, children: [] }
    return product(self, children, (n, child) => ({ ...n, children: [...n.children, child] }))
  }

  attr(v: Val, line: number): Value {
    if (typeof v === 'number' || typeof v === 'string') return v
    if (typeof v === 'boolean') return String(v)
    if (v instanceof EnumVal) return v.name
    if (isVar(v) || isAny(v) || isRange(v)) return v
    throw new SpecError(`an attribute value can't be ${this.describe(v)}`, line)
  }

  // ---- patterns, for the debugger -------------------------------------------

  // `d` as the debugger's patterns tab lists it: which parameters are read off the page, and which are inputs
  declaredPattern(d: PatternDecl): DeclaredPattern {
    // `d` called with each parameter by its own name: what it is depends only on their values
    const call: Expr = { k: 'call', name: d.name, args: d.params.map((p) => ({ label: p.name, value: { k: 'name', name: p.name, line: d.line }, line: d.line })), line: d.line }
    // those in `read` with no value in `values` as variables, the others with their `values`
    const scope = (read: Param[], values: Record<string, unknown>): Scope =>
      new Map(d.params.map((p) => [p.name, read.includes(p) && !(p.name in values) ? { $var: p.name, ...this.kind(p) } : this.fromPage(p, values[p.name])]))
    // `p` is read off the page if, with only `p` left to read, `d` is a pattern (not a query) that reads it in every
    // alternative. The others' stand-ins don't change that: arithmetic on them gives a number, whatever it is
    const standIns = this.standIns(d.params)
    const readable = (p: Param) => {
      try {
        const { [p.name]: _, ...others } = standIns
        const n = this.found(call, scope([p], others))
        return !isQuery(n) && readsOf(n).includes(p.name)
      } catch (e) {
        if (e instanceof SpecError) return false // e.g. a value read from the page can't go through arithmetic
        throw e
      }
    }
    const read = d.params.filter(readable)
    return {
      kind: 'pattern',
      name: d.name,
      params: d.params.map((p) => {
        const { kind, cases } = this.kind(p)
        return { name: p.name, kind: read.includes(p) ? 'page' : kind, ...(cases && { cases }) }
      }),
      describe: (name, v) => this.describe(this.fromPage(d.params.find((p) => p.name === name)!, v)),
      apply: (values: Values) => this.found(call, scope(read, values)),
    }
  }

  // ---- behaviours -----------------------------------------------------------

  // where a declaration's parameters come from, and its scope once they have values
  candidates(d: BehaviourDecl) {
    // each `some(...)` in `where`, and the parameters its pattern reads
    const asVars = new Map<string, Val>(d.params.map((p) => [p.name, { $var: p.name, ...this.kind(p) }]))
    // (not a `some(for ...)`: its names are its own)
    const somes: { cond: CondAst; pattern: Expr; node: Pattern; read: Set<string> }[] = []
    for (const c of d.where) {
      if (c.k !== 'some' || c.pattern.k === 'for' || c.pattern.k === 'forRange') continue
      let n: Pattern | Query
      try {
        n = this.found(c.pattern, asVars)
      } catch (e) {
        if (e instanceof SpecError && e.message.startsWith('a value read from the page')) continue
        throw e
      }
      if (isQuery(n)) continue // it asks the page for its elements, so values aren't read back through it
      // (with alternatives, only what every one of them reads)
      somes.push({ cond: c, pattern: c.pattern, node: n, read: new Set(readsOf(n)) })
    }
    // one that none of them reads is an input: the runner tries each case of an enum, and
    // generates a value of any other type. (an invariant is about the page, so it has no inputs)
    const inputs = d.k === 'invariant' ? [] : d.params.filter((p) => !somes.some((s) => s.read.has(p.name)))
    const fromPage = d.params.filter((p) => !inputs.includes(p))
    // the first one that reads every other parameter lists the candidates
    const found = somes.find((s) => fromPage.every((p) => s.read.has(p.name)))
    if (fromPage.length && !found)
      throw new SpecError(
        `${d.k} \`${d.name}\` needs a \`where some(...)\` whose pattern takes every parameter (${fromPage.map((p) => p.name).join(', ')}) straight into an attribute or text, so the runner can find values on the page`,
        d.line,
      )

    const scope = (c: Record<string, unknown>): Scope => new Map(d.params.map((p) => [p.name, this.fromPage(p, c[p.name])]))
    const cases = inputs.filter((p) => this.enums.has(p.type)).reduce<Record<string, string>[]>(
      (all, p) => all.flatMap((c) => this.enums.get(p.type)!.cases.map((name) => ({ ...c, [p.name]: name }))),
      [{}],
    )
    const generated = inputs.filter((p) => !this.enums.has(p.type) && !p.range).map((p) => ({ name: p.name, type: p.type }) as Generated)
    // a range: every value in it, as candidates
    const enumerated = inputs.flatMap(({ name, range }) =>
      range ? [{ name, values: Array.from({ length: range.hi - range.lo + 1 }, (_, i) => range.lo + i) }] : [],
    )
    const node: Pattern = found?.node ?? [NOTHING]
    return { source: found?.cond, read: found?.pattern, node, scope, cases, generated, enumerated }
  }

  behaviour(d: BehaviourDecl): Behaviour {
    const { source, read, node, scope, cases, generated, enumerated } = this.candidates(d)
    return {
      kind: 'behaviour',
      name: d.name,
      params: d.params.map((p) => p.name),
      show: (c) => this.written(d.name, d.params, c),
      describe: (name, v) => this.describe(this.fromPage(d.params.find((p) => p.name === name)!, v)),
      node,
      cases,
      generated,
      enumerated,
      apply: (c) => (read ? this.pattern(read, scope(c)) : node),
      guard: (c, unknown) => this.guard(d, source, scope(c), unknown),
      build: (c) => this.block(d.body, scope(c)),
    }
  }

  // built as it's checked: most candidates fail an early condition, and building one is most of the cost of checking it
  // `unknown`: parameters with no value yet. A part of `where` that reads one is left out
  *guard(d: BehaviourDecl, source: CondAst | undefined, s: Scope, unknown?: ReadonlySet<string>): Generator<Cond> {
    // a caller's value can be outside a range type: then the behaviour can't happen with it
    for (const { name, range } of d.params) {
      const v = s.get(name)
      if (range && typeof v === 'number') yield { kind: 'known', ok: v >= range.lo && v <= range.hi }
    }
    for (const w of d.where) if (w !== source && !namesOf(w).some((name) => unknown?.has(name))) yield this.cond(w, s)
  }

  invariant(d: BehaviourDecl): Invariant {
    this.onlyChecks(d.body)
    const { source, node, scope } = this.candidates(d)
    return {
      kind: 'invariant',
      name: d.name,
      node,
      show: (c) => this.written(d.name, d.params, c),
      build: (c) => {
        const s = scope(c)
        return { guard: d.where.filter((w) => w !== source).map((w) => this.cond(w, s)), body: this.block(d.body, s) }
      },
    }
  }

  // an invariant only looks at the page
  onlyChecks(stmts: Stmt[]) {
    for (const st of stmts)
      if (st.k === 'for' || st.k === 'within') this.onlyChecks(st.body)
      else if (st.k === 'match') for (const arm of st.arms) this.onlyChecks(arm.body)
      else if (st.k !== 'assert') throw new SpecError(`an invariant can only contain \`assert\`, \`for\`, \`match\` and \`within\``, st.line)
  }

  // a number that isn't a `nat` fails the run, but only if what it's used in is reached
  invalid(e: unknown): Cond {
    if (!(e instanceof NotNat)) throw e
    return { kind: 'invalid', message: e.message, where: this.where(e.line) }
  }

  cond(c: CondAst, vars: Scope): Cond {
    return this.cached(this.compiledConds, c, vars, () => {
      try {
        return this.condOf(c, vars)
      } catch (e) {
        return this.invalid(e)
      }
    })
  }

  // the commands `f` builds
  commands(where: Where, f: () => Command[]): Command[] {
    try {
      return f()
    } catch (e) {
      return [{ kind: 'assert', cond: this.invalid(e), message: 'assert failed', where }]
    }
  }

  condOf(c: CondAst, vars: Scope): Cond {
    if (c.k === 'compare') return { kind: 'known', ok: this.equal(c.l, c.r, vars, c.line) === (c.op === '==') }
    if (c.k !== 'count') return { kind: c.k, node: this.matches(c.pattern, vars) }
    const l = this.matches(c.l, vars)
    if (c.r.k === 'len') return { kind: 'count', l, r: this.matches(c.r.pattern, vars) }
    const r = this.expr(c.r.e, vars)
    if (typeof r !== 'number') throw new SpecError(`len(...) can only be compared to a number or another len(...), got ${this.describe(r)}`, c.line)
    return { kind: 'count', l, r }
  }

  // a pattern, or `for d in all(p) where cond`: the elements of `p` whose values, read through `d`, pass
  matches(m: MatchesAst, vars: Scope): Matches {
    if (m.k === 'forRange') return this.numbers(m, vars)
    if (m.k !== 'for') return this.found(m, vars)
    const list = this.source(m.all, vars)
    const { read, node, binders, bind } = this.reading(m.read, list, vars)
    const where = (b: Record<string, unknown>) => m.where.map((c) => this.cond(c, bind(b)))
    if (this.dry) where(this.standIns(binders))
    return { list, read, node, where, at: this.where(m.line) }
  }

  // `for n in lo..=hi where cond`: the bounds are known by the time a condition is built, so it's one list of
  // conditions for each number
  numbers(m: MatchesAst & { k: 'forRange' }, vars: Scope): Matches {
    if (vars.has(m.name)) throw new SpecError(`\`${m.name}\` is already defined: reusing a name isn't allowed, choose a new one`, m.line)
    const r = this.expr(m.range, vars) as Range
    const lo = r.$range.lo
    const hi = r.$range.inclusive ? r.$range.hi : r.$range.hi - 1
    if (!Number.isInteger(lo) || !Number.isInteger(r.$range.hi)) throw new SpecError(`a range to loop over has whole numbers at its ends`, m.line)
    if (lo < 0 && !this.dry) throw new NotNat(`\`${m.name}\` is a nat, got ${lo}`, m.line)
    const each: Cond[][] = []
    for (let n = Math.max(lo, 0); n <= hi; n++) each.push(m.where.map((c) => this.cond(c, new Map(vars).set(m.name, n))))
    return { each }
  }

  // values are known by the time a condition is built, so comparing them doesn't need the page
  equal(le: Expr, re: Expr, vars: Scope, line: number): boolean {
    // (a, b) == (c, d): every position is equal. Each one is compared, so its types are checked
    if (le.k === 'tuple' || re.k === 'tuple') {
      if (le.k !== 'tuple' || re.k !== 'tuple') throw new SpecError(`can't compare a tuple with a single value`, line)
      if (le.items.length !== re.items.length) throw new SpecError(`can't compare tuples of different lengths: ${le.items.length} and ${re.items.length}`, line)
      return le.items.map((l, i) => this.equal(l, re.items[i], vars, line)).every(Boolean)
    }
    // `.open` gets its enum from the other side
    const shorthand = (e: Expr) => e.k === 'case' && !e.type
    const side = (e: Expr, other?: Val) =>
      this.expr(e, vars, other instanceof EnumVal ? { name: '', type: other.type, line } : undefined)
    let l: Val, r: Val
    if (shorthand(le) && !shorthand(re)) (r = side(re)), (l = side(le, r))
    else (l = side(le)), (r = side(re, l))
    const type = (v: Val) => {
      if (v instanceof EnumVal) return v.type
      if (typeof v === 'object') throw new SpecError(`only values can be compared, got ${this.describe(v)}`, line)
      return typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'bool' : 'string'
    }
    if (type(l) !== type(r)) throw new SpecError(`can't compare different types: ${type(l)} and ${type(r)}`, line)
    return l instanceof EnumVal ? l.name === (r as EnumVal).name : l === r
  }

  // `when`s nested inside each other, one per condition
  guarded(conds: CondAst[], vars: Map<string, Val>, body: Command[]): Command[] {
    return conds.reduceRight<Command[]>((inner, c) => [{ kind: 'when', cond: this.cond(c, vars), body: inner, where: this.where(c.line) }], body)
  }

  // `name := all(p)` makes a name for the rest of the block
  block(stmts: Stmt[], s: Scope): Command[] {
    const out: Command[] = []
    let scope = s
    for (const st of stmts) {
      const where = this.where(st.line)
      if (st.k !== 'let') {
        out.push(...this.commands(where, () => this.stmt(st, scope)))
        continue
      }
      if (scope.has(st.name)) throw new SpecError(`\`${st.name}\` is already defined: reusing a name isn't allowed, choose a new one`, st.line)
      const into = new Snapshot(st.name)
      out.push(...this.commands(where, () => [{ kind: 'remember', node: this.found(st.all, scope), into, where }]))
      scope = new Map(scope).set(st.name, into)
    }
    return out
  }

  // what a `for` goes through: the elements of all(p) on the page, or a snapshot's
  source(src: Source, s: Scope): Pattern | Query | Snapshot {
    if (src.k !== 'snapshot') return this.found(src, s)
    const v = s.get(src.name)
    if (v instanceof Snapshot) return v
    throw new SpecError(v === undefined && !this.patterns.has(src.name)
      ? `unknown name \`${src.name}\``
      : `\`${src.name}\` isn't a snapshot: write all(${src.name}) to go through what matches it now, or make one first with name := all(...)`, src.line)
  }

  stmt(st: Stmt, s: Scope): Command[] {
    const where = this.where(st.line)
    switch (st.k) {
      case 'press':
        return [{ kind: 'press', name: st.button, node: this.pattern(st.pattern, s), where }]
      case 'drag':
        return [{ kind: 'drag', node: this.pattern(st.pattern, s), to: this.pattern(st.to, s), where }]
      case 'type': {
        const text = this.expr(st.text, s)
        if (typeof text !== 'string' && typeof text !== 'number') throw new SpecError(`type needs a string or a nat, got ${this.describe(text)}`, st.line)
        return [{ kind: 'type', text: String(text), node: this.pattern(st.pattern, s), where }]
      }
      case 'keypress':
        if (!isKey(st.key)) throw new SpecError(`unknown key \`.${st.key}\`: the keys are ${Object.keys(KEYS).map((k) => `.${k}`).join(', ')}`, st.line)
        return [{ kind: 'keypress', key: st.key, where }]
      case 'assert':
        return st.conds.map((c) => ({ kind: 'assert', cond: this.cond(c, s), message: 'assert failed', where }))
      case 'call': {
        const d = this.decls.get(st.name)
        if (d?.k === 'invariant') throw new SpecError(`\`${st.name}\` is an invariant: it's checked after every action, not called`, st.line)
        const b = this.behaviours.get(st.name)
        if (!d || !b) throw new SpecError(this.patterns.has(st.name) ? `\`${st.name}\` is a pattern: use it in click, some(...) or none(...)` : `unknown behaviour \`${st.name}\``, st.line)
        const c: Record<string, unknown> = {}
        for (const { p, a } of this.args(st.name, d.params, st.args, st.line, true)) {
          if (a.value.k === 'any') throw new SpecError(`a behaviour argument can't be _: pass a value`, a.line)
          if (a.value.k === 'oneOf') throw new SpecError(`a behaviour argument is one value, not several (a | b)`, a.line)
          const v = this.expr(a.value, s, p)
          this.check(v, p, a.line, st.name)
          c[p.name] = v instanceof EnumVal ? v.name : v
        }
        return [{ kind: 'call', behaviour: b, c, where }]
      }
      case 'match':
        return this.match(st, s)
      case 'within':
        return [{ kind: 'within', node: this.pattern(st.pattern, s), body: this.block(st.body, s), where, label: this.label(where) }]
      case 'for':
        return this.forIn(st, s, where)
      case 'let':
        throw new Error('`block` makes snapshots')
    }
  }

  // The value is known by the time a body is built, so only the block for its case
  // becomes commands. The dry run builds all of them, to check them.
  match(st: Stmt & { k: 'match' }, s: Scope): Command[] {
    const v = this.expr({ k: 'name', name: st.name, line: st.line }, s)
    if (!(v instanceof EnumVal)) throw new SpecError(`match needs an enum value, \`${st.name}\` is ${this.describe(v)}`, st.line)
    const { cases } = this.enums.get(v.type)!
    const seen = new Set<string>()
    for (const arm of st.arms) {
      if (!cases.includes(arm.name)) throw new SpecError(`\`${v.type}\` has no case \`${arm.name}\` (cases: ${cases.join(', ')})`, arm.line)
      if (seen.has(arm.name)) throw new SpecError(`match has \`.${arm.name}\` twice`, arm.line)
      seen.add(arm.name)
    }
    const missing = cases.filter((c) => !seen.has(c))
    if (missing.length) throw new SpecError(`match needs a block for every case of \`${v.type}\`, missing ${missing.map((c) => `.${c}`).join(', ')}`, st.line)
    if (this.dry) for (const arm of st.arms) this.block(arm.body, s)
    return this.block(st.arms.find((arm) => arm.name === v.name)!.body, s)
  }

  // `for d in all(p) where cond { ... }`: the body runs for each element, with the values read through `d`
  forIn(st: Stmt & { k: 'for' }, s: Scope, where: Where): Command[] {
    const list = this.source(st.all, s)
    const { read, node, binders, labels, bind } = this.reading(st.read, list, s)
    const fits: Command = { kind: 'assert', cond: { kind: 'fits', node: list, read }, message: `an element in ${list instanceof Snapshot ? list.name : 'all(...)'} doesn't fit ${display(read)}`, where }
    const body = (b: Record<string, unknown>): Command[] => {
      const inner = bind(b)
      return this.guarded(st.where, inner, this.block(st.body, inner))
    }
    if (this.dry) body(this.standIns(binders))
    // its line, with the values in place of the new names: `for item(checked: true, hidden: false) in all(item())`
    const name = st.read.k === 'call' ? st.read.name : ''
    const show = (b: Record<string, unknown>) => this.label(where).replace(/^for\s+[^)]*\)/, `for ${this.written(name, binders, b, labels)}`)
    return [fits, { kind: 'forAll', node, from: Array.isArray(list) ? undefined : list, body, where, show }]
  }

  // `d` in `for d in all(p)`, a pattern call with only new names and _: what it reads, `p` and `d` together as one
  // element, the new names, and a copy of the scope with them filled in
  reading(r: Expr, list: Pattern | Snapshot | Query, s: Scope) {
    if (r.k !== 'call') throw new SpecError(`expected a pattern call after \`for\`, e.g. for cell(x: x1, y: y1, _, _) in ...`, r.line)
    const d = this.patterns.get(r.name)
    if (!d) throw new SpecError(`unknown pattern \`${r.name}\``, r.line)
    const binders: Param[] = []
    const labels: string[] = [] // the parameter each one reads
    const args = this.args(r.name, d.params, r.args, r.line).map(({ p, a }) => {
      if (a.value.k === 'any') return a
      if (a.value.k !== 'name')
        throw new SpecError(`after \`for\`, each argument is a new name or _ (filter in all(...) instead)`, a.line)
      const name = a.value.name
      if (s.has(name) || binders.some((b) => b.name === name))
        throw new SpecError(`\`${name}\` is already defined: reusing a name isn't allowed, choose a new one`, a.line)
      binders.push({ ...p, name })
      labels.push(p.name)
      return a
    })
    const asVars = new Map<string, Val>(binders.map((b) => [b.name, { $var: b.name, ...this.kind(b) }]))
    let read: Pattern
    try {
      const found = this.call(r.name, args, asVars, r.line)
      if (isQuery(found)) throw new SpecError(`\`${r.name}\` is a comprehension: read through a pattern that puts each parameter straight into an attribute or text`, r.line)
      read = found
    } catch (e) {
      if (e instanceof SpecError && e.message.startsWith('a value read from the page'))
        throw new SpecError(`\`${r.name}\` computes with its parameters, so it can't read values back: read through a pattern that puts each parameter straight into an attribute or text`, r.line)
      throw e
    }
    const unread = binders.find((b) => !readsOf(read).includes(b.name))
    if (unread) throw new SpecError(`\`${r.name}\` doesn't read \`${unread.name}\` in every alternative, so it can't be read back through it`, r.line)
    // from a snapshot or a query, each element is read as it is: it's one of the elements, so only `read` is left to match
    const node = Array.isArray(list) ? product(NOTHING, [list, read], merge) : read
    const bind = (b: Record<string, unknown>): Scope => {
      const vars = new Map(s)
      for (const p of binders) vars.set(p.name, this.fromPage(p, b[p.name]))
      return vars
    }
    return { read, node, binders, labels, bind }
  }
}
