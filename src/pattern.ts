// Patterns: plain data describing a piece of the DOM.
//
//   node = { tags, attrs, texts, children }
//   - tags:     [] means <any>
//   - attrs:    [name, value] constraints, all must hold
//   - texts:    a string must be the whole text of the element, or of something inside it;
//               a `$text` (a variable in the spec) is the whole text of the element itself
//   - children: each must match some descendant (not necessarily a direct child)

/** The type of a parameter (an enum carries its cases). */
export type Kind = 'nat' | 'bool' | 'string' | 'enum'

/** `range`: a `nat` parameter typed `lo..=hi` only reads values in it. */
export type Var = { $var: string; kind: Kind; cases?: string[]; range?: { lo: number; hi: number } }
/** `lo..hi`, or `lo..=hi` when it's inclusive. */
export type Range = { $range: { lo: number; hi: number; inclusive: boolean } }
/** `_`: any value of the type, which must be present and valid, and isn't read back. */
export type Any = { $any: Kind; cases?: string[] }
/** The attribute is there, whatever its value. */
export type Present = { $present: true }
export type Value = string | number | Var | Range | Any | Present
/** The element's whole text, as a value. Stricter than a string, so what's read is what's found again. */
export type Text = { $text: Exclude<Value, Range | Present> }
export type PNode = { tags: string[]; attrs: [string, Value][]; texts: (string | Text)[]; children: PNode[] }
/** `p | q`: the alternatives. An element matches if it matches any of them. Most patterns have one. */
export type Pattern = PNode[]

export const isVar = (v: unknown): v is Var => typeof v === 'object' && v !== null && '$var' in v

export const varsOf = (node: PNode): Var[] => [
  ...node.attrs.map(([, v]) => v).filter(isVar),
  ...node.texts.map((t) => (typeof t === 'string' ? t : t.$text)).filter(isVar),
  ...node.children.flatMap(varsOf),
]

/** The names every alternative of `p` reads: only those have a value whichever one an element matched. */
export const readsOf = (p: Pattern): string[] => {
  const [first, ...rest] = p.map((node) => new Set(varsOf(node).map((v) => v.$var)))
  return [...(first ?? [])].filter((name) => rest.every((names) => names.has(name)))
}

// ---- display (for error messages) -------------------------------------------

const fmt = (v: Exclude<Value, Present>): string =>
  typeof v === 'string' ? JSON.stringify(v)
  : typeof v === 'number' ? `{${v}}`
  : isVar(v) ? `{${v.$var}}`
  : '$any' in v ? '{_}'
  : `{${v.$range.lo}${v.$range.inclusive ? '..=' : '..'}${v.$range.hi}}`

export const display = (p: Pattern): string => p.map(shape).join(' | ')

function shape(node: PNode): string {
  const tag = node.tags.length ? node.tags.join('&') : 'any'
  const attrs = node.attrs.map(([k, v]) => (typeof v === 'object' && '$present' in v ? ` ${k}` : ` ${k}=${fmt(v)}`)).join('')
  const inside = [...node.texts.map((t) => (typeof t !== 'string' ? (typeof t.$text === 'string' ? `{${fmt(t.$text)}}` : fmt(t.$text)) : t)), ...node.children.map(shape)]
  return inside.length ? `<${tag}${attrs}>${inside.join('')}</${tag}>` : `<${tag}${attrs} />`
}
