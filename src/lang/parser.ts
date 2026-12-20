// Parser for the spec language (see SPEC.md). Produces a plain AST; all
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
    | { k: 'binary'; op: '+' | '-' | '*'; l: Expr; r: Expr }
    | { k: 'neg'; e: Expr }
    | { k: 'range'; lo: Expr; hi: Expr; inclusive: boolean } // lo..hi or lo..=hi
    | { k: 'call'; name: string; args: Arg[] }
    | { k: 'jsx'; el: Jsx }
    | { k: 'and'; parts: Expr[] } // p & q
    | { k: 'or'; parts: Expr[] } // p | q
    | { k: 'oneOf'; parts: Expr[] } // a | b as a pattern's argument: the pattern with each value in turn
    | { k: 'comp'; result: Expr; read: Expr; all: Source; where: Cond[] } // result for read in all(all) where cond
    | { k: 'tuple'; items: Expr[] } // (a, b): only compared
  )

export type Arg = Pos & { label?: string; value: Expr }

/** What a `for` goes through: `all(p)`, or a snapshot made earlier with `name := all(p)`. */
export type Source = Expr | (Pos & { k: 'snapshot'; name: string })

export type Jsx = Pos & {
  tag: string
  attrs: (Pos & { name: string; value?: Expr })[] // no value: the attribute only has to be there
  children: Expr[] // patterns, and strings for text
}

/** `range`: the type was `lo..hi` or `lo..=hi`, a `nat` the runner tries each value of. Kept inclusive. */
export type Param = Pos & { name: string; type: string; range?: { lo: number; hi: number } }

/**
 * What `some`, `none` and `len` look at: a pattern, `for d in all(p) where cond` (the elements of `p` whose values
 * pass), or `for n in lo..=hi where cond` (the numbers that pass).
 */
export type Matches =
  | Expr
  | (Pos & { k: 'for'; read: Expr; all: Source; where: Cond[] })
  | (Pos & { k: 'forRange'; name: string; range: Expr; where: Cond[] })

export type Cond = Pos &
  (
    | { k: 'some' | 'none'; pattern: Matches }
    | { k: 'count'; l: Matches; r: { k: 'len'; pattern: Matches } | { k: 'num'; e: Expr } } // len(l) == r
    | { k: 'compare'; op: '==' | '!='; l: Expr; r: Expr } // between values: nothing on the page is read
  )

export type Stmt = Pos &
  (
    | { k: 'press'; button: 'click' | 'right click' | 'hover'; pattern: Expr }
    | { k: 'drag'; pattern: Expr; to: Expr }
    | { k: 'type'; text: Expr; pattern: Expr } // text: a string literal, or a name
    | { k: 'keypress'; key: string }
    | { k: 'assert'; conds: Cond[] }
    | { k: 'for'; read: Expr; all: Source; where: Cond[]; body: Stmt[] } // for read in all(all), or in a snapshot
    | { k: 'let'; name: string; all: Expr } // name := all(all): the elements as they are now
    | { k: 'within'; pattern: Expr; body: Stmt[] }
    | { k: 'call'; name: string; args: Arg[] }
    | { k: 'match'; name: string; arms: (Pos & { name: string; body: Stmt[] })[] }
  )

export type Decl = Pos &
  (
    | { k: 'enum'; name: string; cases: string[] }
    | { k: 'pattern'; name: string; params: Param[]; body: Expr }
    | { k: 'behaviour' | 'invariant'; name: string; params: Param[]; where: Cond[]; body: Stmt[] }
  )

// Words with a meaning in the language, so nothing can be named after them. Enum cases,
// tags and attributes can: they're the page's words, and can't be confused with these.
const KEYWORDS = new Set(
  ('enum pattern behaviour invariant is where and click right hover drag type keypress assert for match within in all some none len ' +
    'true false nat bool string rawstring _').split(' '),
)

export function parse(src: string): Decl[] {
  const toks = lex(src)
  let i = 0
  const peek = (n = 0) => toks[i + n]
  const err = (msg: string, t: Token = peek()): never => {
    throw new SpecSyntaxError(msg, t.line, t.col)
  }
  const parened = new WeakSet<Expr>() // written in parentheses, for range()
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
  // a name the spec makes up
  const newName = (what: string) => {
    const t = peek()
    const name = ident(what)
    if (KEYWORDS.has(name)) err(`\`${name}\` is a reserved word: it can't be used as a name`, t)
    return name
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
      const name = newName('an enum name')
      eat('{')
      return { k: 'enum', name, cases: list('}', () => ident('an enum case')), line }
    }
    if (maybe('pattern')) {
      const name = newName('a pattern name')
      const ps = maybe('(') ? list(')', param) : []
      eat('is')
      return { k: 'pattern', name, params: ps, body: patternOnly(expr), line }
    }
    if (is('behaviour') || is('invariant')) {
      const k = toks[i++].v as 'behaviour' | 'invariant'
      const name = newName(k === 'behaviour' ? 'a behaviour name' : 'an invariant name')
      eat('(')
      const ps = list(')', param)
      const where = maybe('where') ? conds() : []
      return { k, name, params: ps, where, body: block(), line }
    }
    return err(`expected enum, pattern, behaviour or invariant, found ${show(t)}`)
  }

  function param(): Param {
    const line = peek().line
    const name = newName('a parameter name')
    eat(':')
    if (peek().t !== 'num') return { name, type: ident('a type'), line }
    const bound = () => {
      const t = peek()
      if (t.t !== 'num') err(`expected a number, found ${show(t)}`)
      i++
      return t.v as number
    }
    const lo = bound()
    const op = maybe('..=') ?? maybe('..')
    if (!op) err(`expected .. or ..= after ${lo}, e.g. ${name}: 1..=9`)
    const hi = bound()
    return { name, type: 'nat', range: { lo, hi: op!.v === '..=' ? hi : hi - 1 }, line }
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
    if (!is('some') && !is('none')) {
      const expected = 'expected some(...), none(...), len(...) == ... or a comparison (a == b, a != b)'
      if (!startsValue(t)) err(`${expected}, found ${show(t)}`)
      const l = sum()
      const op = maybe('==') ?? maybe('!=')
      if (!op) err(`${expected}, found ${show(t)}`, t)
      return { k: 'compare', op: op!.v as '==' | '!=', l, r: sum(), line: t.line }
    }
    i++
    eat('(')
    const pattern = matches(expr)
    eat(')')
    return { k: t.v as 'some' | 'none', pattern, line: t.line }
  }

  // a pattern, `for d in all(p) where cond` or `for n in lo..=hi where cond`, with no body: the elements of `p`, or the
  // numbers, that pass
  function matches(pattern: () => Expr): Matches {
    const line = peek().line
    if (!maybe('for')) return pattern()
    if (overRange()) {
      const name = newName('a name')
      eat('in')
      const t = peek()
      const r = range()
      if (r.k !== 'range') err(`expected all(...) or a range after \`in\`, e.g. for n in 1..=9`, t)
      return { k: 'forRange', name, range: r, where: maybe('where') ? conds() : [], line }
    }
    const { read, all, where } = forHead()
    return { k: 'for', read, all, where, line }
  }

  // after `for`: `n in lo..=hi`, not `d in all(p)`
  const overRange = () => peek().t === 'ident' && is('in', 1) && !is('all', 2)

  // `d in all(p) where cond`, after `for`
  function forHead() {
    if (overRange()) err(`a for over a range only goes in a condition: some(for ...), none(for ...) or len(for ...)`)
    const read = expr()
    eat('in')
    const t = peek()
    let all: Source
    if (t.t === 'ident' && !KEYWORDS.has(t.v) && !is('(', 1)) {
      i++
      all = { k: 'snapshot', name: t.v as string, line: t.line }
    } else {
      eat('all')
      eat('(')
      all = expr()
      eat(')')
    }
    return { read, all, where: maybe('where') ? conds() : [] }
  }

  const startsValue = (t: Token) =>
    t.t === 'num' || t.t === 'str' ||
    (t.t === 'punct' && ['.', '(', '-'].includes(t.v)) ||
    (t.t === 'ident' && (!KEYWORDS.has(t.v) || ['true', 'false', '_'].includes(t.v)))

  function len(): Matches | undefined {
    if (!(is('len') && is('(', 1))) return
    i += 2
    const pattern = matches(() => patternOnly(expr))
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
    // an action's target can't be a comprehension, so a `for` after it is the next statement
    if (maybe('click')) return { k: 'press', button: 'click', pattern: target(), line }
    if (is('right') && is('click', 1)) {
      i += 2
      return { k: 'press', button: 'right click', pattern: target(), line }
    }
    if (maybe('hover')) return { k: 'press', button: 'hover', pattern: target(), line }
    if (maybe('drag')) {
      const pattern = target()
      eat('to') // only means something here, so it isn't reserved
      return { k: 'drag', pattern, to: target(), line }
    }
    if (maybe('type')) {
      const text = peek()
      if (text.t !== 'str' && (text.t !== 'ident' || KEYWORDS.has(text.v)))
        err(`expected the text to type (a string or a variable), e.g. type "hello" <input />, found ${show(text)}`)
      return { k: 'type', text: typedText(), pattern: target(), line }
    }
    if (maybe('keypress')) {
      if (!is('.')) err(`expected a key, e.g. .space, found ${show(peek())}`)
      i++
      return { k: 'keypress', key: ident('a key'), line }
    }
    if (maybe('assert')) return { k: 'assert', conds: conds(), line }
    if (maybe('for')) return { k: 'for', ...forHead(), body: block(), line }
    if (maybe('within')) return { k: 'within', pattern: target(), body: block(), line }
    if (maybe('match')) {
      const name = newName('the name of an enum value')
      const arms: (Stmt & { k: 'match' })['arms'] = []
      eat('{')
      while (!maybe('}')) {
        const line = peek().line
        if (!maybe('.')) err(`expected a case, e.g. .open { ... }, found ${show(peek())}`)
        arms.push({ name: ident('an enum case'), body: block(), line })
      }
      return { k: 'match', name, arms, line }
    }
    if (t.t === 'ident' && is(':=', 1)) {
      const name = newName('a name')
      i++
      eat('all')
      eat('(')
      const all = expr()
      eat(')')
      return { k: 'let', name, all, line }
    }
    if (t.t === 'ident' && !KEYWORDS.has(t.v) && is('(', 1)) {
      i += 2
      return { k: 'call', name: t.v as string, args: list(')', arg), line }
    }
    return err(`expected a statement, found ${show(t)}`)
  }

  // a string or a name. Not `primary`: in `type x (p & q)`, `x (` isn't a call
  function typedText(): Expr {
    const t = toks[i++]
    return t.t === 'str' ? { k: 'str', v: t.v, line: t.line } : { k: 'name', name: t.v as string, line: t.line }
  }

  function arg(): Arg {
    const line = peek().line
    if (peek().t === 'ident' && is(':', 1)) {
      const label = ident()
      i++
      return { label, value: argValue(), line }
    }
    return { value: argValue(), line }
  }

  // a pattern an action acts on: no comprehension, so `click cell(x, y)` followed by a `for` statement reads as two
  let comps = true
  function target(): Expr {
    const was = comps
    comps = false
    try {
      return expr()
    } finally {
      comps = was
    }
  }

  // `result for d in all(p) where cond`: the `for` takes the one pattern right before it, so it binds tighter than & and |
  function comprehension(result: Expr): Expr {
    if (!comps || !is('for')) return result
    const line = peek().line
    i++
    return { k: 'comp', result, ...forHead(), line }
  }

  // a parameter only holds values, so here `|` is between values: `state: .init | .closed`
  function argValue(): Expr {
    const first = both()
    if (!is('|')) return first
    const parts = [first]
    while (maybe('|')) parts.push(both())
    return { k: 'oneOf', parts, line: first.line }
  }

  // `|` binds loosest, then `&`. Both sides have to be patterns.
  function expr(): Expr {
    const start = i
    const first = both()
    if (!is('|')) return first
    if (!isPatternLike(first)) err(`expected a pattern before |`, toks[start])
    const parts = [first]
    while (maybe('|')) parts.push(patternOnly(both))
    return { k: 'or', parts, line: first.line }
  }

  function both(): Expr {
    const start = i
    const first = range()
    if (!is('&')) return first
    if (!isPatternLike(first)) err(`expected a pattern before &`, toks[start])
    const parts = [first]
    while (maybe('&')) parts.push(patternOnly(range))
    return { k: 'and', parts, line: first.line }
  }

  // a name may still turn out not to be a pattern: compile.ts checks that
  const isPatternLike = (e: Expr) => e.k === 'jsx' || e.k === 'call' || e.k === 'name' || e.k === 'and' || e.k === 'or' || e.k === 'comp'
  function patternOnly(parse: () => Expr): Expr {
    const t = peek()
    const e = parse()
    if (!isPatternLike(e)) err(`expected a pattern, found ${show(t)}`, t)
    return e
  }

  // doesn't chain. Each end is a number, a name or in parentheses: `a * 3..a * 3 + 3` would
  // parse, but you have to know `..` binds looser than arithmetic to read it.
  function range(): Expr {
    const start = peek()
    const lo = sum()
    const op = maybe('..=') ?? maybe('..')
    if (!op) return lo
    bound(lo, start)
    const end = peek()
    const hi = sum()
    bound(hi, end)
    return { k: 'range', lo, hi, inclusive: op.v === '..=', line: lo.line }
  }
  function bound(e: Expr, t: Token) {
    if (e.k === 'binary' && !parened.has(e)) err(`put a range's end in parentheses unless it's a number or a name, e.g. (x - 1)..=(x + 1)`, t)
  }

  function sum(): Expr {
    let l = product()
    while (is('+') || is('-')) {
      const op = toks[i++].v as '+' | '-'
      l = { k: 'binary', op, l, r: product(), line: l.line }
    }
    return l
  }

  function product(): Expr {
    let l = unary()
    while (maybe('*')) l = { k: 'binary', op: '*', l, r: unary(), line: l.line }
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
    if (is('<')) return comprehension({ k: 'jsx', el: jsx(), line })
    if (maybe('(')) {
      const e = expr()
      if (!maybe(',')) return eat(')'), parened.add(e), isPatternLike(e) ? comprehension(e) : e
      const items = [e, ...list(')', expr)]
      if (items.length < 2) err(`a tuple has at least two values: (a, b)`, t)
      return { k: 'tuple', items, line }
    }
    if (maybe('.')) return { k: 'case', name: ident('an enum case'), line }
    if (t.t === 'ident') {
      i++
      const name = t.v as string
      if (name === '_') return { k: 'any', line }
      if (name === 'true' || name === 'false') return { k: 'bool', v: name === 'true', line }
      if (KEYWORDS.has(name)) err(`expected a value, found the reserved word \`${name}\``, t)
      if (maybe('(')) return comprehension({ k: 'call', name, args: list(')', arg), line })
      if (maybe('.')) return { k: 'case', type: name, name: ident('an enum case'), line }
      return { k: 'name', name, line }
    }
    return err(`expected a value, found ${show(t)}`)
  }

  function jsx(): Jsx {
    const start = eat('<')
    const tag = ident('a tag name')
    const attrs: Jsx['attrs'] = []
    while (!is('/>') && !is('>')) {
      const line = peek().line
      const name = ident('an attribute name')
      let value: Expr | undefined
      if (maybe('=')) {
        if (peek().t === 'str') value = { k: 'str', v: toks[i++].v as string, line }
        else {
          eat('{')
          value = argValue() // a value, so `{1 | 2}` gets the same message as anywhere else a value can't be several
          eat('}')
        }
      }
      attrs.push({ name, value, line })
    }
    const children: Expr[] = []
    if (maybe('>')) {
      while (!is('</')) {
        if (peek().t === 'eof') err(`<${tag}> is never closed`, start)
        children.push(child())
      }
      eat('</')
      const close = ident('a closing tag')
      if (close !== tag) err(`expected </${tag}>, found </${close}>`)
      eat('>')
    } else eat('/>')
    return { tag, attrs, children, line: start.line }
  }

  // a literal, text, or `{...}` around a pattern, a string or a variable
  function child(): Expr {
    const t = peek()
    const line = t.line
    if (t.t === 'text') return i++, { k: 'str', v: t.v, line }
    if (is('<')) return { k: 'jsx', el: jsx(), line }
    eat('{')
    const inner = peek()
    const e = expr()
    if (e.k !== 'str' && !isPatternLike(e)) err(`expected a pattern, a string or a variable in {...}, found ${show(inner)}`, inner)
    eat('}')
    return e
  }

  const out: Decl[] = []
  while (peek().t !== 'eof') out.push(decl())
  return out
}
