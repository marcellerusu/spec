// Runs in the browser. Plain JS on purpose: its source is sent to the page as-is.
// It's used two ways:
//   - as a Playwright selector engine (query/queryAll), so `click` gets real clicks
//   - through page.evaluate (findAll, check), to read variable values back and test conditions
(() => {
  const NUM = /^-?\d+(\.\d+)?$/

  // reads an attribute as a value of the type, or undefined when it isn't one
  const parse = (kind, s, cases) => {
    if (s === null) return undefined
    if (kind === 'num') return NUM.test(s) ? Number(s) : undefined
    if (kind === 'nat') return NUM.test(s) && Number.isInteger(Number(s)) && Number(s) >= 0 ? Number(s) : undefined
    if (kind === 'bool') return s === 'true' ? true : s === 'false' ? false : undefined
    if (kind === 'enum') return cases.includes(s) ? s : undefined
    return s
  }

  const quote = (s) => '"' + s.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ') + '"'

  const squash = (s) => s.replace(/\s+/g, ' ').trim()

  // whether `text` is the whole text of `el`, or of an element or a piece of text inside it
  const hasText = (el, text) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
    for (let n = el; n; n = walker.nextNode()) if (squash(n.textContent) === text) return true
    return false
  }

  // CSS narrows candidates: tag, string values exactly, everything else by presence
  const selector = (node) => {
    const tags = [...new Set(node.tags)]
    if (tags.length > 1) return ':not(*)'
    let sel = tags.length ? CSS.escape(tags[0]) : '*'
    for (const [name, value] of node.attrs)
      sel += typeof value === 'string' ? `[${CSS.escape(name)}=${quote(value)}]` : `[${CSS.escape(name)}]`
    return sel
  }

  // every set of variable values under which `el` matches `node`, extending `b`.
  // `el` already matches `selector(node)`: rebuilding and retesting it for every element is slow
  const match = (el, node, b) => {
    b = { ...b }
    for (const [name, value] of node.attrs) {
      if (typeof value === 'string' || value.$present) continue // checked by the selector
      const actual = el.getAttribute(name)
      if (typeof value === 'number') {
        if (parse('num', actual) !== value) return []
      } else if ('$within' in value) {
        const n = parse('num', actual)
        if (n === undefined || n < value.$within[0] || n > value.$within[1]) return []
      } else if ('$any' in value) {
        if (parse(value.$any, actual, value.cases) === undefined) return []
      } else if ('$oneOf' in value) {
        const n = parse('num', actual)
        if (!value.$oneOf.some((o) => (typeof o === 'number' ? n === o : actual === o))) return []
      } else {
        const v = parse(value.kind, actual, value.cases)
        if (v === undefined) return []
        if (value.$var in b && b[value.$var] !== v) return []
        b[value.$var] = v
      }
    }
    if (!node.texts.every((text) => hasText(el, text))) return []
    let results = [b]
    for (const child of node.children)
      results = results.flatMap((r) => [...el.querySelectorAll(selector(child))].flatMap((d) => match(d, child, r)))
    return results
  }

  // the outermost element of the pattern is the match
  const matches = (root, node) =>
    [...root.querySelectorAll(selector(node))].flatMap((el) => match(el, node, {}).map((b) => ({ el, b })))

  const key = (b) => JSON.stringify(Object.keys(b).sort().map((k) => [k, b[k]]))
  const decode = (body) => JSON.parse(decodeURIComponent(body))

  return {
    query: (root, body) => matches(root, decode(body))[0]?.el ?? null,
    queryAll: (root, body) => [...new Set(matches(root, decode(body)).map((m) => m.el))],
    findAll: (node) => {
      const seen = new Map()
      for (const { b } of matches(document, node)) seen.set(key(b), b)
      return [...seen.values()]
    },
    // [{kind: 'some' | 'none', node} | {kind: 'fits', node, read} | {kind: 'count', l, r} | {kind: 'invalid'}] -> [boolean]
    // fits: every element matching `node` also matches `read` (read through another pattern)
    // count: both sides are the same number, where a pattern stands for how many elements match it
    check: (conds) => {
      const elements = (node) => [...new Set(matches(document, node).map((m) => m.el))]
      const count = (side) => (typeof side === 'number' ? side : elements(side).length)
      return conds.map((c) =>
        c.kind === 'fits' ? elements(c.node).every((el) => el.matches(selector(c.read)) && match(el, c.read, {}).length > 0)
        : c.kind === 'invalid' ? false
        : c.kind === 'count' ? count(c.l) === count(c.r)
        : matches(document, c.node).length > 0 === (c.kind === 'some'),
      )
    },
  }
})()
