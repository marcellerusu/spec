// Reads the page: which elements match a pattern, and with which values.

import type { Values } from './commands.ts'
import type { Kind, PNode, Value } from './pattern.ts'

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

const TYPED = ['text', 'search', 'url', 'tel', 'email', 'password', 'number', 'date', 'month', 'week', 'time', 'datetime-local']

// what's in a field that can be typed into, or undefined for any other element
// (not `instanceof`: the app is in an iframe, which has its own classes)
function typed(el: Element): string | undefined {
  const { localName, type, value } = el as HTMLInputElement
  return localName === 'textarea' || (localName === 'input' && TYPED.includes(type)) ? value : undefined
}

/** The elements inside `root` (the page, or an element) matching `node`. */
export const elements = (root: ParentNode, node: PNode): Element[] =>
  candidates(root, node).filter((el) => match(el, node, {}).length)

/** The distinct values `node`'s variables have inside `root`. */
export function findAll(root: ParentNode, node: PNode): Values[] {
  const found = candidates(root, node).flatMap((el) => match(el, node, {}))
  return [...new Map(found.map((values) => [JSON.stringify(values), values])).values()]
}

// CSS does the first pass, because it's fast: tags, exact strings, and which attributes are there
const candidates = (root: ParentNode, node: PNode) => [...root.querySelectorAll(selector(node))]
function selector({ tags, attrs }: PNode): string {
  const tag = tags.map((tag) => `:is(${CSS.escape(tag)})`) // two different ones match nothing
  const attr = attrs.map(([name, v]) => `[${CSS.escape(name)}${typeof v === 'string' ? `="${CSS.escape(v)}"` : ''}]`)
  return [...tag, ...attr].join('') || '*'
}

/** Every way an element found by `selector(node)` matches `node`, as values added to `known`. */
function match(el: Element, node: PNode, known: Values): Values[] {
  const values = { ...known }
  for (const [name, value] of node.attrs) if (!fits(el.getAttribute(name)!, value, values)) return []
  for (const text of node.texts)
    if (typeof text === 'string' ? !hasText(el, text) : !readsText(el, text.$text, values)) return []
  // a child can be any descendant, and each one that matches is another way
  return node.children.reduce<Values[]>(
    (ways, child) => ways.flatMap((way) => candidates(el, child).flatMap((inner) => match(inner, child, way))),
    [values],
  )
}

// whether the whole text of `el` is what `value` says. No text is nothing to read, except in a field, which can be empty
function readsText(el: Element, value: Value, values: Values): boolean {
  const text = squash(typed(el) ?? el.textContent!)
  return (text !== '' || typed(el) !== undefined) && fits(text, value, values, true)
}

// whether `actual`, from the page, is what `value` says. A variable gets its value here
function fits(actual: string, value: Value, values: Values, isText = false): boolean {
  if (typeof value === 'string') return (isText ? squash(value) : value) === actual
  if (typeof value === 'number') return number(actual) === value
  if ('$present' in value) return true
  if ('$any' in value) return convert(actual, value.$any, value.cases) !== undefined
  if ('$range' in value) {
    const { lo, hi, inclusive } = value.$range
    const n = number(actual)
    return n !== undefined && n >= lo && (inclusive ? n <= hi : n < hi)
  }
  const v = convert(actual, value.kind, value.cases)
  if (v === undefined) return false
  const known = (values[value.$var] ??= v)
  return (isText && typeof known === 'string' ? squash(known) : known) === v
}

const number = (s: string) => (/^-?\d+(\.\d+)?$/.test(s) ? Number(s) : undefined)

// a string from the page as a value of the type, or undefined when it isn't one
function convert(s: string, kind: Kind, cases?: string[]): unknown {
  if (kind === 'string') return s
  if (kind === 'bool') return { true: true, false: false }[s]
  if (kind === 'enum') return cases!.includes(s) ? s : undefined
  const n = number(s)
  return n !== undefined && Number.isInteger(n) && n >= 0 ? n : undefined
}

// whether `text` is the whole text of `el`, or of an element or a piece of text inside it
function hasText(el: Element, text: string): boolean {
  const value = typed(el)
  if (value !== undefined) return squash(value) === text
  return squash(el.textContent!) === text || [...el.childNodes].some((n) =>
    n.nodeType === Node.ELEMENT_NODE ? hasText(n as Element, text) : n.nodeType === Node.TEXT_NODE && squash(n.textContent!) === text)
}
