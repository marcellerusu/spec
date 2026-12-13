// Parser for the spec language (see SYNTAX.md). Produces a plain AST; all
// checking of names, labels and types happens in compile.ts.

import { lex, SpecSyntaxError, type Token } from './lexer.ts'

export type Pos = { line: number }

export type Expr = Pos &
  (
    | { k: 'num'; v: number }
    | { k: 'str'; v: string }
    | { k: 'bool'; v: boolean }
    | { k: 'any' } // _
    | { k: 'name'; name: string }
    | { k: 'case'; type?: string; name: string } // .open or State.open
    | { k: 'binary'; op: '+' | '-'; l: Expr; r: Expr }
    | { k: 'neg'; e: Expr }
    | { k: 'within'; lo: Expr; hi: Expr }
    | { k: 'list'; items: Expr[] }
    | { k: 'call'; name: string; args: Arg[] }
    | { k: 'jsx'; el: Jsx }
    | { k: 'and'; parts: Expr[] } // p & q
  )

export type Arg = Pos & { label?: string; value: Expr }

export type Jsx = Pos & {
  tag: string
  attrs: (Pos & { name: string; value: Expr })[]
  children: Jsx[]
}

export type Param = Pos & { name: string; type: string }

export type Cond = Pos &
  (
    | { k: 'some' | 'none'; pattern: Expr }
    | { k: 'count'; l: Expr; r: { k: 'len'; pattern: Expr } | { k: 'num'; e: Expr } } // len(l) == r
  )

export type List = { k: 'name'; name: string } | { k: 'all'; pattern: Expr }

export type Stmt = Pos &
  (
    | { k: 'press'; button: 'click' | 'rightClick'; pattern: Expr }
    | { k: 'assert'; conds: Cond[] }
    | { k: 'if'; conds: Cond[]; body: Stmt[] }
    | { k: 'let'; name: string; pattern: Expr } // name := all(pattern)
    | { k: 'for'; read: Expr; list: List; where: Cond[]; body: Stmt[] }
    | { k: 'pick'; read: Expr; list: List; where: Cond[] }
    | { k: 'call'; name: string; args: Arg[] }
  )

export type Decl = Pos &
  (
    | { k: 'enum'; name: string; cases: string[] }
    | { k: 'pattern'; name: string; params: Param[]; body: Expr }
    | { k: 'behaviour' | 'invariant'; name: string; params: Param[]; where: Cond[]; body: Stmt[] }
  )

export function parse(src: string): Decl[] {
  const toks = lex(src)
  let i = 0
  const peek = (n = 0) => toks[i + n]
  const err = (msg: string, t: Token = peek()): never => {
    throw new SpecSyntaxError(msg, t.line, t.col)
  }
  const show = (t: Token) => (t.t === 'eof' ? 'end of file' : JSON.stringify(String(t.v)))
  const is = (v: string, n = 0) => {
    const t = peek(n)
    return (t.t === 'punct' || t.t === 'ident') && t.v === v
  }
  const eat = (v: string) => {
    if (!is(v)) err(`expected ${JSON.stringify(v)}, found ${show(peek())}`)
    return toks[i++]
  }
  const maybe = (v: string) => (is(v) ? toks[i++] : undefined)
  const ident = (what = 'a name') => {
    const t = peek()
    if (t.t !== 'ident') err(`expected ${what}, found ${show(t)}`)
    i++
    return t.v as string
  }
  // a, b, c (with optional trailing comma) up to `close`
  const list = <T>(close: string, item: () => T): T[] => {
    const out: T[] = []
    while (!is(close)) {
      out.push(item())
      if (!maybe(',')) break
    }
    eat(close)
    return out
  }

  function decl(): Decl {
    const t = peek()
    const line = t.line
    if (maybe('enum')) {
      const name = ident('an enum name')
      eat('{')
      return { k: 'enum', name, cases: list('}', () => ident('an enum case')), line }
    }
    if (maybe('pattern')) {
      const name = ident('a pattern name')
      const ps = maybe('(') ? list(')', param) : []
      eat('is')
      return { k: 'pattern', name, params: ps, body: patternOnly(expr), line }
    }
    if (is('behaviour') || is('invariant')) {
      const k = toks[i++].v as 'behaviour' | 'invariant'
      const name = ident(k === 'behaviour' ? 'a behaviour name' : 'an invariant name')
      eat('(')
      const ps = list(')', param)
      const where = maybe('where') ? conds() : []
      return { k, name, params: ps, where, body: block(), line }
    }
    return err(`expected enum, pattern, behaviour or invariant, found ${show(t)}`)
  }

  function param(): Param {
    const line = peek().line
    const name = ident('a parameter name')
    eat(':')
    return { name, type: ident('a type'), line }
  }

  function conds(): Cond[] {
    const out = [cond()]
    while (maybe('and')) out.push(cond())
    return out
  }

  function cond(): Cond {
    const t = peek()
    const l = len()
    if (l) {
      eat('==')
      const r = len()
      return { k: 'count', l, r: r ? { k: 'len', pattern: r } : { k: 'num', e: sum() }, line: t.line }
    }
    if (!is('some') && !is('none')) err(`expected some(...), none(...) or len(...) == ..., found ${show(t)}`)
    i++
    eat('(')
    const pattern = expr()
    eat(')')
    return { k: t.v as 'some' | 'none', pattern, line: t.line }
  }

  function len(): Expr | undefined {
    if (!(is('len') && is('(', 1))) return
    i += 2
    const pattern = patternOnly(expr)
    eat(')')
    return pattern
  }

  function block(): Stmt[] {
    eat('{')
    const out: Stmt[] = []
    while (!is('}')) out.push(stmt())
    eat('}')
    return out
  }

  function stmt(): Stmt {
    const t = peek()
    const line = t.line
    if (maybe('click')) return { k: 'press', button: 'click', pattern: expr(), line }
    if (is('right') && is('click', 1)) {
      i += 2
      return { k: 'press', button: 'rightClick', pattern: expr(), line }
    }
    if (maybe('assert')) return { k: 'assert', conds: conds(), line }
    if (maybe('if')) {
      const c = conds()
      return { k: 'if', conds: c, body: block(), line }
    }
    if (maybe('for')) {
      const from = readFrom()
      return { k: 'for', ...from, body: block(), line }
    }
    // `pick(...)` is still a call to a behaviour named pick
    if (is('pick') && !is('(', 1)) {
      i++
      return { k: 'pick', ...readFrom(), line }
    }
    if (t.t === 'ident' && is(':=', 1)) {
      i += 2
      const a = all()
      if (!a) err(`expected all(...) after :=`)
      return { k: 'let', name: t.v as string, pattern: a!.pattern, line }
    }
    if (t.t === 'ident' && is('(', 1)) {
      i += 2
      return { k: 'call', name: t.v as string, args: list(')', arg), line }
    }
    return err(`expected a statement, found ${show(t)}`)
  }

  // `d in list where cond`, after `for` or `pick`
  function readFrom(): { read: Expr; list: List; where: Cond[] } {
    const read = expr()
    eat('in')
    const list = all() ?? { k: 'name' as const, name: ident('a list name or all(...)') }
    return { read, list, where: maybe('where') ? conds() : [] }
  }

  function all(): { k: 'all'; pattern: Expr } | undefined {
    if (!(is('all') && is('(', 1))) return
    i += 2
    const pattern = expr()
    eat(')')
    return { k: 'all', pattern }
  }

  function arg(): Arg {
    const line = peek().line
    if (peek().t === 'ident' && is(':', 1)) {
      const label = ident()
      i++
      return { label, value: expr(), line }
    }
    return { value: expr(), line }
  }

  // `&` binds loosest. Both sides have to be patterns.
  function expr(): Expr {
    const start = i
    const first = sum()
    if (!is('&')) return first
    if (!isPatternLike(first)) err(`expected a pattern before &`, toks[start])
    const parts = [first]
    while (maybe('&')) parts.push(patternOnly(sum))
    return { k: 'and', parts, line: first.line }
  }

  // a name may still turn out not to be a pattern: compile.ts checks that
  const isPatternLike = (e: Expr) => e.k === 'jsx' || e.k === 'call' || e.k === 'name' || e.k === 'and'
  function patternOnly(parse: () => Expr): Expr {
    const t = peek()
    const e = parse()
    if (!isPatternLike(e)) err(`expected a pattern, found ${show(t)}`, t)
    return e
  }

  function sum(): Expr {
    let l = unary()
    while (is('+') || is('-')) {
      const op = toks[i++].v as '+' | '-'
      l = { k: 'binary', op, l, r: unary(), line: l.line }
    }
    return l
  }

  function unary(): Expr {
    const line = peek().line
    if (maybe('-')) return { k: 'neg', e: unary(), line }
    return primary()
  }

  function primary(): Expr {
    const t = peek()
    const line = t.line
    if (t.t === 'num') return i++, { k: 'num', v: t.v, line }
    if (t.t === 'str') return i++, { k: 'str', v: t.v, line }
    if (is('<')) return { k: 'jsx', el: jsx(), line }
    if (maybe('(')) {
      const e = expr()
      eat(')')
      return e
    }
    if (maybe('[')) return { k: 'list', items: list(']', expr), line }
    if (maybe('.')) return { k: 'case', name: ident('an enum case'), line }
    if (t.t === 'ident') {
      i++
      const name = t.v as string
      if (name === '_') return { k: 'any', line }
      if (name === 'true' || name === 'false') return { k: 'bool', v: name === 'true', line }
      if (name === 'within') {
        eat('(')
        const lo = expr()
        eat(',')
        const hi = expr()
        eat(')')
        return { k: 'within', lo, hi, line }
      }
      if (maybe('(')) return { k: 'call', name, args: list(')', arg), line }
      if (maybe('.')) return { k: 'case', type: name, name: ident('an enum case'), line }
      return { k: 'name', name, line }
    }
    return err(`expected a value, found ${show(t)}`)
  }

  // attribute names like data-is-mine: idents joined by `-` with no spaces between
  function attrName(): string {
    let t = peek()
    let name = ident('an attribute name')
    while (is('-') && adjacent(t, peek()) && peek(1).t === 'ident' && adjacent(peek(), peek(1))) {
      i++
      t = peek()
      name += '-' + ident()
    }
    return name
  }
  const adjacent = (a: Token, b: Token) => a.line === b.line && a.col + String(a.v).length === b.col

  function jsx(): Jsx {
    const line = eat('<').line
    const tag = ident('a tag name')
    const attrs: Jsx['attrs'] = []
    while (!is('/>') && !is('>')) {
      const vline = peek().line
      const name = attrName()
      eat('=')
      let value: Expr
      if (peek().t === 'str') value = { k: 'str', v: toks[i++].v as string, line: vline }
      else {
        eat('{')
        value = expr()
        eat('}')
      }
      attrs.push({ name, value, line: vline })
    }
    const children: Jsx[] = []
    if (maybe('>')) {
      while (!is('</')) children.push(jsx())
      eat('</')
      const close = ident('a closing tag')
      if (close !== tag) err(`expected </${tag}>, found </${close}>`)
      eat('>')
    } else eat('/>')
    return { tag, attrs, children, line }
  }

  const out: Decl[] = []
  while (peek().t !== 'eof') out.push(decl())
  return out
}
