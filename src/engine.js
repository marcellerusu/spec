// Runs in the browser. Plain JS on purpose: its source is sent to the page as-is.
// It's used two ways:
//   - as a Playwright selector engine (query/queryAll), so `click` gets real clicks
//   - through page.evaluate (findAll, check), to read variable values back and test conditions
(() => {
  const NUM = /^-?\d+(\.\d+)?$/

  const parse = (kind, s) => (kind === 'num' ? (s !== null && NUM.test(s) ? Number(s) : undefined) : (s ?? undefined))

  const quote = (s) => '"' + s.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\a ') + '"'

  // CSS narrows candidates: tag, string values exactly, everything else by presence
  const selector = (node) => {
    const tags = [...new Set(node.tags)]
    if (tags.length > 1) return ':not(*)'
    let sel = tags.length ? CSS.escape(tags[0]) : '*'
    for (const [name, value] of node.attrs)
      sel += typeof value === 'string' ? `[${CSS.escape(name)}=${quote(value)}]` : `[${CSS.escape(name)}]`
    return sel
  }

  // every set of variable values under which `el` matches `node`, extending `b`
  const match = (el, node, b) => {
    if (!el.matches(selector(node))) return []
    b = { ...b }
    for (const [name, value] of node.attrs) {
      if (typeof value === 'string') continue
      const actual = el.getAttribute(name)
      if (typeof value === 'number') {
        if (parse('num', actual) !== value) return []
      } else if ('$within' in value) {
        const n = parse('num', actual)
        if (n === undefined || n < value.$within[0] || n > value.$within[1]) return []
      } else {
        const v = parse(value.kind, actual)
        if (v === undefined) return []
        if (value.$var in b && b[value.$var] !== v) return []
        b[value.$var] = v
      }
    }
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
    // [{kind: 'some' | 'none', node}] -> [boolean]
    check: (conds) => conds.map((c) => matches(document, c.node).length > 0 === (c.kind === 'some')),
  }
})()
