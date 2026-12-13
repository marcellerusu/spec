// Patterns: plain data describing a piece of the DOM.
//
//   node = { tags, attrs, texts, children }
//   - tags:     [] means <any>; more than one tag (from `and`) can never match
//   - attrs:    [name, value] constraints, all must hold
//   - texts:    each must be the whole text of the element, or of something inside it
//   - children: each must match some descendant (not necessarily a direct child)

// num/str: the TS API. nat/bool/enum: the spec language (an enum carries its cases).
export type Kind = 'num' | 'str' | 'nat' | 'bool' | 'enum'
export type Type<T> = { readonly kind: Kind; readonly __type?: T }
export const num: Type<number> = { kind: 'num' }
export const str: Type<string> = { kind: 'str' }

export type Var = { $var: string; kind: Kind; cases?: string[] }
export type Within = { $within: [number, number] }
/** `_`: any value of the type, which must be present and valid, and isn't read back. */
export type Any = { $any: Kind; cases?: string[] }
/** `[a, b]`: equal to one of the values. */
export type OneOf = { $oneOf: (string | number)[] }
/** The attribute is there, whatever its value. */
export type Present = { $present: true }
export type Value = string | number | Var | Within | Any | OneOf | Present
export type PNode = { tags: string[]; attrs: [string, Value][]; texts: string[]; children: PNode[] }

const IS = Symbol.for('spec.pattern')

// `__vars` is type-only (never set at runtime): it carries the pattern's variables.
export interface Base<V> {
  readonly [IS]: true
  readonly node: PNode
  readonly schema: Record<string, Type<unknown>>
  readonly __vars: V
}
export type Pattern<V> = Base<V> & ([keyof V] extends [never] ? unknown : (vars: V) => Pattern<{}>)

type Infer<S> = { [K in keyof S]: S[K] extends Type<infer T> ? T : never }
type Vars<P> = P extends Base<infer V> ? V : never
type Merge<T> = { [K in keyof T]: T[K] }
type UnionToIntersection<U> = (U extends any ? (u: U) => void : never) extends (i: infer I) => void ? I : never

export const isPattern = (x: unknown): x is Base<unknown> =>
  (typeof x === 'object' || typeof x === 'function') && x !== null && IS in x
export const isVar = (v: unknown): v is Var => typeof v === 'object' && v !== null && '$var' in v
const isWithin = (v: unknown): v is Within => typeof v === 'object' && v !== null && '$within' in v

function make(node: PNode, schema: Record<string, Type<unknown>>): any {
  const base = { [IS]: true, node, schema }
  if (Object.keys(schema).length === 0) return base
  return Object.assign((vars: Record<string, unknown>) => make(substitute(node, vars, schema), {}), base)
}

function substitute(node: PNode, vars: Record<string, unknown>, schema: Record<string, Type<unknown>>): PNode {
  const fill = (v: Value): Value => {
    if (!isVar(v)) return v
    const value = vars[v.$var]
    const expected = schema[v.$var].kind === 'num' ? 'number' : 'string'
    if (typeof value !== expected) throw new Error(`pattern: variable \`${v.$var}\` must be a ${expected}, got ${JSON.stringify(value)}`)
    return value as Value
  }
  return {
    tags: node.tags,
    attrs: node.attrs.map(([k, v]) => [k, fill(v)]),
    texts: node.texts,
    children: node.children.map((c) => substitute(c, vars, schema)),
  }
}

export const varsOf = (node: PNode): Var[] => [
  ...node.attrs.map(([, v]) => v).filter(isVar),
  ...node.children.flatMap(varsOf),
]

// A placeholder that stands in for a variable while `pattern` builds its node.
// Using it in any expression (x - 1, `${x}`) throws: it can only be used as-is.
function hole(name: string, kind: Kind): Var {
  return {
    $var: name,
    kind,
    [Symbol.toPrimitive]() {
      throw new Error(
        `pattern: variable \`${name}\` is used in an expression. Pattern variables can only be used ` +
          `directly as attribute values, so they can be read back from the page. ` +
          `For computed patterns, write a plain function that returns a pattern instead.`,
      )
    },
  } as Var
}

export function pattern<S extends Record<string, Type<any>>>(
  schema: S,
  f: (vars: Infer<S>) => Base<{}>,
): Pattern<Infer<S>> {
  const holes = Object.fromEntries(Object.entries(schema).map(([n, t]) => [n, hole(n, t.kind)]))
  const node = f(holes as Infer<S>).node
  const used = new Set(varsOf(node).map((v) => v.$var))
  for (const n of Object.keys(schema))
    if (!used.has(n))
      throw new Error(`pattern: variable \`${n}\` is never used directly as an attribute value, so it can't be read back from the page`)
  return make(node, schema)
}

export function and<Ps extends Base<any>[]>(...ps: Ps): Pattern<Merge<UnionToIntersection<Vars<Ps[number]>>>> {
  const schema: Record<string, Type<unknown>> = {}
  for (const p of ps)
    for (const [n, t] of Object.entries(p.schema)) {
      if (schema[n] && schema[n].kind !== t.kind) throw new Error(`and: variable \`${n}\` is both ${schema[n].kind} and ${t.kind}`)
      schema[n] = t
    }
  return make(
    {
      tags: ps.flatMap((p) => p.node.tags),
      attrs: ps.flatMap((p) => p.node.attrs),
      texts: ps.flatMap((p) => p.node.texts),
      children: ps.flatMap((p) => p.node.children),
    },
    schema,
  )
}

export const within = (lo: number, hi: number): Within => ({ $within: [lo, hi] })

// ---- JSX -------------------------------------------------------------------

function attrValue(name: string, v: unknown): Value {
  if (typeof v === 'string' || isVar(v) || isWithin(v)) return v
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'boolean') return String(v)
  throw new Error(`pattern: unsupported value for \`${name}\`: ${String(v)}`)
}

export function jsx(tag: unknown, props: Record<string, unknown>): Pattern<{}> {
  if (typeof tag !== 'string') throw new Error('pattern: only lowercase tags (or <any>) are supported')
  const { children, ...attrs } = props
  const kids = [children].flat(Infinity).filter((c) => c != null && c !== false)
  return make(
    {
      tags: tag === 'any' ? [] : [tag],
      attrs: Object.entries(attrs).map(([k, v]) => [k, attrValue(k, v)]),
      texts: [],
      children: kids.map((k) => {
        if (!isPattern(k)) throw new Error('pattern: patterns can only contain other patterns, not text')
        return k.node
      }),
    },
    {},
  )
}

// ---- display (for error messages) -------------------------------------------

const fmt = (v: Exclude<Value, Present>): string =>
  typeof v === 'string' ? JSON.stringify(v)
  : typeof v === 'number' ? `{${v}}`
  : isVar(v) ? `{${v.$var}}`
  : '$any' in v ? '{_}'
  : '$oneOf' in v ? `{[${v.$oneOf.map((x) => JSON.stringify(x)).join(', ')}]}`
  : `{within(${v.$within[0]}, ${v.$within[1]})}`

export function display(node: PNode): string {
  const tag = node.tags.length ? node.tags.join('&') : 'any'
  const attrs = node.attrs.map(([k, v]) => (typeof v === 'object' && '$present' in v ? ` ${k}` : ` ${k}=${fmt(v)}`)).join('')
  const inside = [...node.texts, ...node.children.map(display)]
  return inside.length ? `<${tag}${attrs}>${inside.join('')}</${tag}>` : `<${tag}${attrs} />`
}
