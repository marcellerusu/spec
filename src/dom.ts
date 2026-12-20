// Reads the page: which elements match a pattern, and with which values.

import type { Values } from './commands.ts'
import { readsOf, type Kind, type Pattern, type PNode, type Value } from './pattern.ts'

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

const TYPED = ['text', 'search', 'url', 'tel', 'email', 'password', 'number', 'date', 'month', 'week', 'time', 'datetime-local']

// what's in a field that can be typed into, or undefined for any other element
// (not `instanceof`: the app is in an iframe, which has its own classes)
function typed(el: Element): string | undefined {
  const { localName, type, value } = el as HTMLInputElement
  return localName === 'textarea' || (localName === 'input' && TYPED.includes(type)) ? value : undefined
}

/** The elements inside `root` (the page, or an element) matching `p`: each once, whichever alternatives it matches. */
export const elements = (root: ParentNode, p: Pattern): Element[] =>
  [...new Set(p.flatMap((node) => candidates(root, node).filter((el) => match(el, node, {}).length)))]

/** For each element inside `root` matching `p`, every way its values can be read, through any alternative. */
export function readings(root: ParentNode, p: Pattern): Values[][] {
  const ways = new Map<Element, Values[]>()
  for (const node of p)
    for (const el of candidates(root, node)) {
      const found = match(el, node, {})
      if (found.length) ways.set(el, [...(ways.get(el) ?? []), ...found])
    }
  return [...ways.values()]
}

/** The distinct values `p`'s variables have inside `root`: those every alternative reads. */
export function findAll(root: ParentNode, p: Pattern): Values[] {
  const names = readsOf(p)
  const found = p.flatMap((node) => candidates(root, node).flatMap((el) => match(el, node, {})))
    .map((values) => Object.fromEntries(names.map((name) => [name, values[name]])))
  return [...new Map(found.map((values) => [JSON.stringify(values), values])).values()]
}

/** Every way `el` itself (not what's inside it) matches `p`, through any alternative. */
export const waysOf = (el: Element, p: Pattern): Values[] => p.flatMap((node) => (el.matches(selector(node)) ? match(el, node, {}) : []))

/** `findAll` for a list of elements, each matched itself: the distinct values every alternative reads. */
export function findAllIn(els: Element[], p: Pattern): Values[] {
  const names = readsOf(p)
  const found = els.flatMap((el) => waysOf(el, p)).map((values) => Object.fromEntries(names.map((name) => [name, values[name]])))
  return [...new Map(found.map((values) => [JSON.stringify(values), values])).values()]
}

// what `candidates` works out from a pattern, once for each: the compiler keeps the patterns it makes, so the same
// ones come back again and again
const shapes = new WeakMap<PNode, { shape: string; exact: [string, string | number][]; id: string; wanted: string }>()
function shapeOf(node: PNode) {
  let s = shapes.get(node)
  if (!s) {
    const shape = selector(node)
    const exact = node.attrs.filter((a): a is [string, string | number] => typeof a[1] === 'string' || typeof a[1] === 'number')
    const id = `${shape} ${JSON.stringify(exact.map(([name, v]) => [name, typeof v]))}`
    shapes.set(node, (s = { shape, exact, id, wanted: JSON.stringify(exact.map(([, v]) => v)) }))
  }
  return s
}

// The first pass. CSS finds the tags and which attributes are there, because it's fast. The exact values (a string,
// or a number, which can be written "3" or "3.0") are looked up in an index of what CSS found, by those values: one
// search of the page answers every `cell(x, y, _, _)`, whatever `x` and `y` are, until the page changes.
function candidates(root: ParentNode, node: PNode): Element[] {
  const { shape, exact, id, wanted } = shapeOf(node)
  if (!exact.length) return [...root.querySelectorAll(shape)]
  // the key of the values an element has, as the pattern reads them: a number from a number, a string as it is
  const key = (read: (name: string, v: string | number) => unknown) => JSON.stringify(exact.map(([name, v]) => read(name, v)))
  const indexes = indexesIn(root)
  let index = indexes.get(id)
  if (!index) {
    index = new Map()
    for (const el of root.querySelectorAll(shape)) {
      const k = key((name, v) => (typeof v === 'number' ? number(el.getAttribute(name)!) : el.getAttribute(name)))
      const same = index.get(k)
      if (same) same.push(el)
      else index.set(k, [el])
    }
    indexes.set(id, index)
  }
  return index.get(wanted) ?? []
}

function selector({ tags, attrs }: PNode): string {
  const tag = tags.map((tag) => `:is(${CSS.escape(tag)})`) // two different ones match nothing
  const attr = attrs.map(([name]) => `[${CSS.escape(name)}]`)
  return [...tag, ...attr].join('') || '*'
}

/** For each page: what's indexed in it, for each root, and what tells when the page changes. */
const pages = new WeakMap<Document, { changes: MutationObserver; roots: Map<ParentNode, Map<string, Map<string, Element[]>>> }>()

/** The indexes in `root`, as the page is now. Any change to the page forgets them all: it's checked each time, because nothing waits for the observer. */
function indexesIn(root: ParentNode): Map<string, Map<string, Element[]>> {
  const doc = (root as Node).ownerDocument ?? (root as Document)
  let page = pages.get(doc)
  if (!page) {
    const changes = new doc.defaultView!.MutationObserver(() => {})
    changes.observe(doc, { subtree: true, childList: true, attributes: true, characterData: true })
    pages.set(doc, (page = { changes, roots: new Map() }))
  }
  if (page.changes.takeRecords().length) page.roots.clear()
  let indexes = page.roots.get(root)
  if (!indexes) page.roots.set(root, (indexes = new Map()))
  return indexes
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
  if (v === undefined || (value.range && !inRange(v as number, value.range))) return false
  const known = (values[value.$var] ??= v)
  return (isText && typeof known === 'string' ? squash(known) : known) === v
}

const inRange = (n: number, { lo, hi }: { lo: number; hi: number }) => n >= lo && n <= hi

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
