// The debugger: the app, and beside it the steps of one walk. Choosing a step shows the app after it, from a fresh
// copy that replays the steps before it, so going back is the same as going forward. This is the browser's side:
// `browser.ts` calls `debug`.
//
// The app is paused at its step: what the user does doesn't reach it, so it stays as the step left it. Clicking it
// detaches it, to use it freely; then the panel no longer says what the app is, until a step is chosen again.
//
// Exploring: hovering a step shows an "explore" button, which opens an exploration from that step, in a tab of its
// own. Under its steps are two tabs. **behaviours** lists the behaviours that can run after the step shown. There is
// one exploration at a time. Choosing one opens a form for its values, under the list, and running it adds the step to
// the exploration. **patterns** lists the spec's patterns.

import type { Values } from './commands.ts'
import { debugWalk, type DebugStep, type Listed, type ListedPattern, type Stop } from './run.ts'

export function debug(src: string, file: string, html: string, seed: number, steps: number) {
  const walk = debugWalk(src, file, html, seed, steps)
  const last = walk.steps.length

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', css = '') => {
    const e = document.createElement(tag)
    e.textContent = text
    e.style.cssText = css
    return e
  }
  const button = (label: string, onclick: () => void, css = '') => {
    const b = el('button', label, css)
    b.onclick = onclick
    return b
  }

  // what only CSS can do: show a step's explore button, and a tab's close button and note, on hover
  const style = el('style')
  style.textContent = `
    .step .explore, .tab .close, .tab .note { visibility: hidden }
    .step:hover .explore, .step:focus-within .explore, .tab:hover .close, .tab:focus-within .close, .tab:hover .note { visibility: visible }
    .step:hover { background: #f1f1ed }
    .opt { background: transparent }
    .opt:hover { background: #eaf0fd }
    .opt[aria-pressed="true"] { background: #ffe58a }
    .handle:hover, .handle.dragging { background: #9fb4e6 }`
  document.head.append(style)

  document.body.style.cssText = 'margin: 0; overflow: hidden; font: 13px/1.5 ui-monospace, monospace'
  // on the right, as wide as the user drags it. The app is to its left, scaled down to fit (see `place`)
  let width = 560
  const panel = el('aside', '', 'position: fixed; top: 0; right: 0; height: 100vh; box-sizing: border-box; border-left: 1px solid #ccc; background: #fff; display: flex; flex-direction: column')
  const handle = el('div', '', 'position: fixed; top: 0; width: 6px; height: 100vh; cursor: col-resize; z-index: 2')
  handle.className = 'handle'
  handle.setAttribute('role', 'separator')
  handle.setAttribute('aria-label', 'resize the panel')
  handle.onpointerdown = (e) => {
    handle.setPointerCapture(e.pointerId)
    handle.classList.add('dragging')
    handle.onpointermove = (e) => {
      width = Math.round(Math.min(Math.max(innerWidth - e.clientX, 320), innerWidth - 320))
      place()
      light(lighting) // the app is drawn at another size
    }
    handle.onpointerup = () => {
      handle.onpointermove = null
      handle.classList.remove('dragging')
      draw() // the list's pages fit the panel's new height... and width
    }
  }
  // over the app while it's paused: clear, so the app can be read, but the mouse gets here instead
  const overlay = el('div', '', 'position: fixed; z-index: 1; cursor: pointer')
  const label = el('div', '', 'position: absolute; top: 8px; right: 8px; padding: 2px 8px; background: #ffe58a; border: 1px solid #c9a400; border-radius: 4px')
  // what a value in the form points at, outlined over the app
  const lit = el('div')
  lit.className = 'lit'
  overlay.append(label, lit)
  document.body.append(panel, handle, overlay)

  let shown: Stop | undefined
  let at = last
  let detached = false
  /** the exploration, if there is one: the seed's step it starts from, and the steps run in it after that */
  let exploration: { from: number; steps: DebugStep[] } | undefined
  /** whether the panel shows the exploration, not the seed's walk */
  let exploring = false
  /** the tab shown under the exploration's steps: it stays when the step changes */
  let docked: 'behaviours' | 'patterns' = 'behaviours'
  /** a question the user answers before something that throws work away */
  let asking: { text: string; yes: string; then: () => void } | undefined
  /** the behaviours that can run after the shown step, and those that can't: worked out once for each step */
  let listed: { can: Listed[]; cannot: Listed[] } | undefined
  /**
   * the behaviour whose form is open: the values chosen from a list, what's typed for each `string` and `nat`, and
   * which dropdown is open
   */
  let form:
    | { name: string; chosen: Values; typed: Record<string, string>; open?: string; unfolded?: { value: unknown; shown: number }; error?: { for: string; text: string } }
    | undefined
  /** the values the form's behaviour can run with, for what's typed: worked out again when the behaviour, the step or that changes */
  let choices: { key: string; found: ReturnType<Listed['choices']> } | undefined
  let page = 0
  let pageSize = 1
  let cannotOpen = false
  let nothingOpen = false
  /** the patterns, and whether each matches something, after the shown step: worked out once for each step */
  let patternsListed: ListedPattern[] | undefined
  /** what an open pattern form matches: outlined over the app while nothing else is hovered */
  let matched: Element[] = []
  /** what's outlined over the app */
  let lighting: Element[] = []

  /** the steps the panel shows: the seed's walk, or the exploration's */
  const plan = () => (exploring ? [...walk.steps.slice(0, exploration!.from), ...exploration!.steps] : walk.steps)
  /** the last of them */
  const end = () => (exploring ? exploration!.from + exploration!.steps.length : last)

  const go = (k: number) => {
    shown?.app.close()
    shown = walk.at(k, plan())
    at = k
    listed = undefined
    patternsListed = undefined
    form = undefined
    page = 0
    pause()
  }

  /**
   * Puts the panel at its width, and the app in the room left, scaled down if it doesn't fit. The app keeps its size
   * (1280×720, as in a run), so it lays itself out as the runner tested it: it's only drawn smaller.
   */
  function place() {
    panel.style.width = `${width}px`
    handle.style.right = `${width - 3}px`
    const frame = shown!.app.doc.defaultView!.frameElement as HTMLElement
    const scale = Math.min(1, (innerWidth - width) / frame.offsetWidth)
    Object.assign(frame.style, { position: 'absolute', left: '0', top: '0', transformOrigin: '0 0', transform: `scale(${scale})` })
    const r = frame.getBoundingClientRect()
    Object.assign(overlay.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` })
  }

  function pause() {
    detached = false
    shown!.app.paused = true
    place()
    overlay.style.display = ''
    label.textContent = `paused at step ${at} · click to interact`
    draw()
  }

  function detach() {
    detached = true
    shown!.app.paused = false
    overlay.style.display = 'none'
    draw()
  }
  overlay.onclick = detach
  // the app can still be scrolled while it's paused
  overlay.onwheel = (e) => {
    shown!.app.doc.defaultView!.scrollBy(e.deltaX, e.deltaY)
    light(lighting) // it moved
  }

  /** Asks before `then`, which throws work away. */
  function ask(text: string, yes: string, then: () => void) {
    asking = { text, yes, then }
    draw()
  }

  /** Opens an exploration from the seed's step `k`, or the one there is from it; another one is closed, if the user says so. */
  function explore(k: number) {
    if (exploration && exploration.from !== k)
      return ask(`Close the exploration from step ${exploration.from} and explore from step ${k}?`, 'close it and explore', () => {
        exploration = undefined
        explore(k)
      })
    exploration ??= { from: k, steps: [] }
    exploring = true
    go(k)
  }

  function close() {
    exploration = undefined
    exploring = false
    go(Math.min(at, last))
  }

  /** Shows the seed's walk, or the exploration, at the step shown if it has it. */
  function show(exploration: boolean) {
    exploring = exploration
    go(Math.min(at, end()))
  }

  /**
   * Adds `step` after the shown one. In the middle of the exploration, that throws away the rest of it, if the user
   * says so; before its start, it starts from the shown step.
   */
  function add(step: DebugStep) {
    const ex = exploration!
    const put = () => {
      if (at < ex.from) exploration = { from: at, steps: [step] }
      else ex.steps = [...ex.steps.slice(0, at - ex.from), step]
      go(at + 1)
    }
    if (at < end()) ask('Throw away the rest of this exploration to add a step here?', 'throw it away and add', put)
    else put()
  }

  /** Outlines `els` over the app, where they are now. */
  function light(els: Element[]) {
    lighting = els
    lit.replaceChildren()
    const frame = shown!.app.doc.defaultView!.frameElement as HTMLElement
    // the app's own coordinates, before it's scaled
    const scale = frame.getBoundingClientRect().width / frame.offsetWidth
    for (const e of els) {
      const r = e.getBoundingClientRect()
      const at = (n: number, border: number) => (n + border) * scale
      const css = `position: absolute; left: ${at(r.left, frame.clientLeft)}px; top: ${at(r.top, frame.clientTop)}px; width: ${r.width * scale}px; height: ${r.height * scale}px`
      lit.append(el('div', '', `${css}; outline: 3px solid #2357c6; background: rgba(35, 87, 198, 0.12); pointer-events: none`))
    }
  }

  function draw() {
    // drawing replaces the panel: what had the focus gets it back, so typing in the form goes on, and what was
    // scrolled stays where it was
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const key = focused?.dataset.key
    const range = focused instanceof HTMLInputElement ? [focused.selectionStart, focused.selectionEnd] : undefined
    const scrolled = [...panel.querySelectorAll<HTMLElement>('[data-scroll]')].map((e) => [e.dataset.scroll!, e.scrollTop] as const)
    // an open pattern form says what it matches as it's drawn
    matched = []
    redraw()
    light(matched)
    for (const [name, top] of scrolled) {
      const again = panel.querySelector<HTMLElement>(`[data-scroll="${CSS.escape(name)}"]`)
      if (again) again.scrollTop = top
    }
    const again = key && panel.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)
    if (again) {
      again.focus({ preventScroll: true })
      if (range && again instanceof HTMLInputElement) again.setSelectionRange(range[0], range[1])
    }
  }

  function redraw() {
    panel.replaceChildren()
    if (exploration) panel.append(tabs())
    if (asking) panel.append(question(asking))

    // the steps scroll, and the list of behaviours sits under them
    const scroller = el('div', '', `flex: 1 1 0; min-height: 0; overflow: auto${exploring ? '; display: flex; flex-direction: column-reverse' : ''}`)
    const trace = el('div', '', 'padding: 12px')
    scroller.append(trace)
    panel.append(scroller)
    trace.append(el('div', `seed ${seed}`, 'font-weight: bold'))

    if (detached) {
      const banner = el('div', `detached: the app may have changed since step ${at}. `, 'margin: 8px 0; padding: 6px 8px; background: #eee; border: 1px solid #bbb; border-radius: 4px')
      banner.append(button(`back to step ${at}`, () => go(at)))
      trace.append(banner)
    }

    // what follows describes the app at its step: greyed out once it's detached, but a step can still be chosen
    const dim = detached ? 'opacity: 0.4' : ''
    const steps = el('div', '', dim)
    // an exploration starts from its step: the seed's steps after it aren't part of it
    const nav = el('div', '', 'margin: 8px 0')
    const move = (text: string, to: number) => {
      const b = button(text, () => go(to))
      b.disabled = to < 0 || to > end()
      return b
    }
    nav.append(move('← back', at - 1), ' ', move('next →', at + 1))
    steps.append(nav)

    const list = el('ol', '', 'list-style: none; padding: 0; margin: 0')
    for (const [i, name] of ['page load', ...plan().map(walk.text)].entries()) {
      // the exploration's own steps are marked; a step that failed is red
      const mine = exploring && i > exploration!.from
      const css = `display: flex; align-items: center; gap: 8px; padding: 2px 4px; cursor: pointer${i === at ? '; background: #ffe58a' : ''}${mine ? '; box-shadow: inset 3px 0 0 #2357c6' : ''}${shown!.failed.includes(i) ? '; color: #b00' : ''}`
      const item = el('li', '', css)
      item.className = 'step'
      item.append(el('span', `${i}  ${name}`, 'flex: 1; white-space: pre-wrap'))
      // (only from the seed's steps: an exploration doesn't branch off another)
      if (!exploring) {
        const ex = button('explore', () => explore(i), 'font: 12px/1 system-ui, sans-serif; padding: 4px 8px')
        ex.className = 'explore'
        ex.onclick = (e) => (e.stopPropagation(), explore(i))
        item.append(ex)
      }
      item.onclick = () => go(i)
      list.append(item)
    }
    steps.append(list)

    const { failure, problem } = shown!
    if (problem) steps.append(el('div', problem, 'margin-top: 12px; color: #a60'))
    if (failure) {
      const lines = [failure.message, `  at ${failure.where.file}:${failure.where.line}: ${failure.where.code}`]
      for (const s of failure.steps) lines.push(`  in ${s.text}`)
      for (const e of failure.errors) lines.push(`  page error: ${e}`)
      steps.append(el('div', lines.join('\n'), 'margin-top: 12px; color: #b00; white-space: pre-wrap'))
    }
    trace.append(steps)

    if (exploring) {
      const dock = el('div', '', `flex: 0 0 auto; max-height: 50%; overflow: auto; box-sizing: border-box; padding: 10px 12px; border-top: 2px solid #bbb; background: #fbfbf9${detached ? '; opacity: 0.4' : ''}`)
      dock.dataset.scroll = 'dock'
      panel.append(dock)
      dockTabs(dock)
      // as many rows as fit in half the panel: draw a page, then see how many fit
      const rows = dock.querySelector<HTMLElement>('.rows')
      const row = rows?.firstElementChild
      if (rows && row) {
        const room = panel.clientHeight / 2 - (dock.offsetHeight - rows.offsetHeight)
        const fits = Math.max(1, Math.floor(room / row.getBoundingClientRect().height))
        if (fits !== pageSize) {
          pageSize = fits
          dock.replaceChildren()
          dockTabs(dock)
        }
      }
    }
  }

  /** The seed's tab and the exploration's: hovering the exploration's says where it starts, and shows its × */
  function tabs() {
    // (the note is placed against the bar, so it stays inside the panel)
    const bar = el('div', '', 'position: relative; flex: 0 0 auto; display: flex; gap: 4px; padding: 6px 8px 0; border-bottom: 1px solid #ccc')
    const tab = (text: string, on: boolean, onclick: () => void) => {
      const t = el('div', '', `display: flex; align-items: center; gap: 4px; padding: 4px 8px; border: 1px solid #ccc; border-bottom: 0; border-radius: 4px 4px 0 0; cursor: pointer; background: ${on ? '#fff' : '#eee'}${on ? '; font-weight: bold' : ''}`)
      t.className = 'tab'
      t.append(el('span', text))
      t.onclick = onclick
      return t
    }
    bar.append(tab(`seed ${seed}`, !exploring, () => show(false)))
    const t = tab('exploration', exploring, () => show(true))
    const x = button('×', close, 'border: 0; background: transparent; cursor: pointer; padding: 0 2px; font: inherit')
    x.className = 'close'
    x.setAttribute('aria-label', 'close the exploration')
    x.onclick = (e) => (e.stopPropagation(), close())
    t.append(x)
    const { from: k } = exploration!
    const from = k === 0 ? 'page load' : walk.text(walk.steps[k - 1])
    const note = el('div', `from step ${k}: ${from}`, 'position: absolute; top: 100%; left: 8px; right: 8px; z-index: 1; margin-top: 2px; padding: 4px 8px; white-space: pre-wrap; font-weight: normal; background: #333; color: #fff; border-radius: 4px; pointer-events: none')
    note.className = 'note'
    t.append(note)
    bar.append(t)
    return bar
  }

  /** The question asked before throwing work away: yes does it, cancel doesn't. In the panel: Playwright dismisses a browser's dialogs. */
  function question({ text, yes, then }: NonNullable<typeof asking>) {
    const box = el('div', text, 'flex: 0 0 auto; margin: 8px; padding: 8px; background: #fff7d6; border: 1px solid #c9a400; border-radius: 4px; display: flex; flex-direction: column; gap: 6px; font: 13px/1.4 system-ui, sans-serif')
    const buttons = el('div', '', 'display: flex; gap: 6px')
    buttons.append(
      button(yes, () => ((asking = undefined), then())),
      button('cancel', () => ((asking = undefined), draw())),
    )
    box.append(buttons)
    return box
  }

  /** The behaviours that can run after the shown step, and those that can't: worked out once for each step. */
  function listing() {
    if (!listed) {
      const all = shown!.behaviours()
      listed = { can: all.filter((b) => b.can), cannot: all.filter((b) => !b.can) }
    }
    return listed
  }

  /** The tabs under the exploration's steps, then the one chosen. Changing tab closes the form, and starts at its first page. */
  function dockTabs(dock: HTMLElement) {
    const bar = el('div', '', 'display: flex; gap: 4px; margin-bottom: 6px; border-bottom: 1px solid #ccc')
    bar.setAttribute('role', 'tablist')
    for (const name of ['behaviours', 'patterns'] as const) {
      const on = docked === name
      const t = button(name, () => {
        if (on) return
        docked = name
        form = undefined
        page = 0
        draw()
      }, `font: inherit; padding: 3px 10px; border: 1px solid #ccc; border-bottom: 0; border-radius: 4px 4px 0 0; cursor: pointer; margin-bottom: -1px; background: ${on ? '#fff; font-weight: bold' : '#eee; color: #444'}`)
      t.setAttribute('role', 'tab')
      t.setAttribute('aria-selected', String(on))
      bar.append(t)
    }
    dock.append(bar)
    if (docked === 'behaviours') behaviours(dock)
    else patterns(dock)
  }

  /** Under a list of `count` rows, the buttons for its pages, if it has more than one. Changing page closes the form. */
  function pager(dock: HTMLElement, count: number) {
    const pages = Math.max(1, Math.ceil(count / pageSize))
    if (pages <= 1) return
    const bar = el('div', '', 'display: flex; gap: 4px; align-items: center; margin-top: 4px')
    const to = (text: string, p: number, current = false) => {
      const b = button(text, () => ((page = p), (form = undefined), draw()), current ? 'font-weight: bold' : '')
      b.disabled = p < 0 || p >= pages || current
      if (current) b.setAttribute('aria-current', 'page')
      return b
    }
    bar.append(to('‹', page - 1))
    for (let p = 0; p < pages; p++) bar.append(to(String(p + 1), p, p === page))
    bar.append(to('›', page + 1))
    bar.append(el('span', `${page * pageSize + 1}–${Math.min(count, (page + 1) * pageSize)} of ${count}`, 'color: #666; margin-left: 4px'))
    dock.append(bar)
  }

  /** The behaviours that can run after the shown step, a page at a time, and those that can't, folded. Then the form of the one chosen. */
  function behaviours(dock: HTMLElement) {
    const { can, cannot } = listing()
    const pages = Math.max(1, Math.ceil(can.length / pageSize))
    const chosen = can.findIndex((b) => b.name === form?.name)
    // the chosen behaviour's row stays in sight
    if (chosen >= 0 && Math.floor(chosen / pageSize) !== page) page = Math.floor(chosen / pageSize)
    page = Math.min(page, pages - 1)
    const rows = el('div')
    rows.className = 'rows'
    for (const b of can.slice(page * pageSize, (page + 1) * pageSize)) {
      const on = b.name === form?.name
      const row = button(b.name, () => ((form = on ? undefined : { name: b.name, chosen: {}, typed: {} }), draw()), 'display: block; width: 100%; text-align: left; font: inherit; border: 0; padding: 2px 4px; cursor: pointer')
      row.className = 'opt'
      row.setAttribute('aria-pressed', String(on))
      rows.append(row)
    }
    if (!can.length) rows.append(el('div', 'nothing can run', 'padding: 2px 4px; color: #666'))
    dock.append(rows)
    pager(dock, can.length)

    if (cannot.length) {
      const fold = button(`${cannotOpen ? '▾' : '▸'} can't run (${cannot.length})`, () => ((cannotOpen = !cannotOpen), draw()), 'border: 0; background: transparent; cursor: pointer; padding: 4px 0; font: inherit; color: #666')
      fold.setAttribute('aria-expanded', String(cannotOpen))
      dock.append(fold)
      if (cannotOpen) for (const b of cannot) dock.append(el('div', b.name, 'padding: 2px 4px 2px 16px; color: #888'))
    }

    const b = chosen >= 0 ? can[chosen] : undefined
    if (b) dock.append(values(b))
  }

  /** The spec's patterns, in the order it declares them, a page at a time. Those that match nothing are folded. */
  function patterns(dock: HTMLElement) {
    patternsListed ??= shown!.patterns()
    const some = patternsListed.filter((p) => p.matches)
    const nothing = patternsListed.filter((p) => !p.matches)
    const chosen = some.findIndex((p) => p.name === form?.name)
    // the chosen pattern's row stays in sight
    if (chosen >= 0) page = Math.floor(chosen / pageSize)
    page = Math.min(page, Math.max(1, Math.ceil(some.length / pageSize)) - 1)
    const rows = el('div')
    rows.className = 'rows'
    for (const p of some.slice(page * pageSize, (page + 1) * pageSize)) {
      const on = p.name === form?.name
      const row = button(p.name, () => ((form = on ? undefined : { name: p.name, chosen: {}, typed: {} }), draw()), 'display: block; width: 100%; text-align: left; font: inherit; border: 0; padding: 2px 4px; cursor: pointer')
      row.className = 'opt'
      row.setAttribute('aria-pressed', String(on))
      rows.append(row)
    }
    if (!some.length) rows.append(el('div', patternsListed.length ? 'nothing matches' : 'the spec has no patterns', 'padding: 2px 4px; color: #666'))
    dock.append(rows)
    pager(dock, some.length)
    if (nothing.length) {
      const fold = button(`${nothingOpen ? '▾' : '▸'} matches nothing (${nothing.length})`, () => ((nothingOpen = !nothingOpen), draw()), 'border: 0; background: transparent; cursor: pointer; padding: 4px 0; font: inherit; color: #666')
      fold.setAttribute('aria-expanded', String(nothingOpen))
      dock.append(fold)
      if (nothingOpen) for (const p of nothing) dock.append(el('div', p.name, 'padding: 2px 4px 2px 16px; color: #888'))
    }
    if (chosen >= 0) dock.append(values(some[chosen]))
  }

  /**
   * The form for `b`'s values. A value chosen from a list has a dropdown of those it can run with, given the others
   * and what's typed. Values from the page are grouped, with the elements that give each one under it. A `string` or
   * `nat` is typed; left empty, it's `_`, which the runner will make up.
   *
   * A pattern's form is the same, but nothing is run: a dropdown has the values that give an element, and the footer
   * says how many elements match. They're outlined over the app while the form is open, except while a value or an
   * element in a dropdown is hovered, which outlines its own. Its `string`s and `nat`s are required: until each is typed, nothing matches, and
   * the dropdowns are disabled.
   */
  function values(b: Listed | ListedPattern) {
    const f = form!
    const pattern = !('make' in b)
    const box = el('div', '', 'margin-top: 8px; padding: 8px 10px; border: 1px solid #999; border-radius: 6px; background: #fff; display: flex; flex-direction: column; gap: 6px')
    const isTyped = (kind: string) => kind === 'string' || kind === 'nat'

    // what's typed, as the step would get it: trimmed, and a nat has to be a whole number
    const typed: Values = {}
    const notNat = new Set<string>()
    for (const p of b.params.filter((p) => isTyped(p.kind))) {
      const text = (f.typed[p.name] ?? '').trim()
      if (text === '') continue
      if (p.kind === 'nat' && !/^\d+$/.test(text)) notNat.add(p.name)
      else typed[p.name] = p.kind === 'nat' ? Number(text) : text
    }
    const key = JSON.stringify([b.name, at, typed])
    if (choices?.key !== key) choices = { key, found: b.choices(typed) }
    const found = choices.found
    // a pattern's typed values that aren't, yet: a nat that isn't one isn't either
    const missing = pattern ? b.params.filter((p) => isTyped(p.kind) && !(p.name in typed)).map((p) => p.name) : []

    const fromList = b.params.filter((p) => !isTyped(p.kind))
    const fromPage = fromList.filter((p) => p.kind === 'page')
    // a chosen value that what's typed rules out: it turns red, and doesn't narrow the others
    // (not until everything a pattern needs is typed: until then nothing matches)
    const red = new Set(missing.length ? [] : fromList.filter((p) => p.name in f.chosen && !found.some((c) => c.values[p.name] === f.chosen[p.name])).map((p) => p.name))
    const fits = (c: (typeof found)[number], except?: string) =>
      fromList.every((q) => q.name === except || red.has(q.name) || !(q.name in f.chosen) || c.values[q.name] === f.chosen[q.name])
    const choose = (name: string, v: unknown) => {
      f.chosen[name] = v
      f.open = undefined
      // once the page values left all come from one place, they fill in
      const left = found.filter((c) => fits(c))
      for (const q of fromPage) if (!(q.name in f.chosen) && left.length && left.every((c) => c.values[q.name] === left[0].values[q.name])) f.chosen[q.name] = left[0].values[q.name]
      draw()
    }
    const show = (name: string, v: unknown) => (v === undefined ? '_' : b.describe(name, v))

    for (const p of b.params) {
      const line = el('div', '', 'display: flex; align-items: center; gap: 8px; flex-wrap: wrap')
      line.append(el('span', `${p.name}:`, 'min-width: 56px'))
      box.append(line)
      if (isTyped(p.kind)) {
        const input = el('input', '', `font: inherit; width: 180px; padding: 2px 6px; border: 1px solid ${notNat.has(p.name) ? '#c0271c; background: #fdecea' : '#999'}; border-radius: 4px`)
        input.value = f.typed[p.name] ?? ''
        input.placeholder = '_'
        input.title = pattern ? `required: type a ${p.kind}` : `leave it _ and the runner makes up a ${p.kind}`
        input.dataset.key = `typed ${p.name}`
        input.setAttribute('aria-label', p.name)
        input.oninput = () => ((f.typed[p.name] = input.value), draw())
        // in a nat, the arrows step it by 1, as in DevTools: from _ to 0, and not below 0. Not what isn't a whole number
        if (p.kind === 'nat')
          input.onkeydown = (e) => {
            if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return
            const text = input.value.trim()
            if (text !== '' && !/^\d+$/.test(text)) return
            e.preventDefault() // not the caret's move to the start or the end: it goes to the end of the new number
            input.value = String(text === '' ? 0 : Math.max(0, Number(text) + (e.key === 'ArrowUp' ? 1 : -1)))
            input.setSelectionRange(input.value.length, input.value.length)
            f.typed[p.name] = input.value
            draw()
          }
        line.append(input)
        if (notNat.has(p.name)) line.append(el('span', 'a nat is a whole number, 0 or more', 'color: #a3170f; font: 12px/1.4 system-ui, sans-serif'))
        else if (missing.includes(p.name)) line.append(el('span', 'required', 'color: #666; font: 12px/1.4 system-ui, sans-serif'))
        continue
      }
      const v = f.chosen[p.name]
      const field = button(`${show(p.name, v)} ▾`, () => ((f.open = f.open === p.name ? undefined : p.name), (f.unfolded = undefined), draw()), `font: inherit; min-width: 120px; text-align: left; padding: 2px 8px; border-radius: 4px; cursor: pointer; border: 1px solid ${red.has(p.name) ? '#c0271c; background: #fdecea; color: #a3170f' : '#999; background: #fcfcfa'}`)
      field.dataset.key = `field ${p.name}`
      field.setAttribute('aria-expanded', String(f.open === p.name))
      field.setAttribute('aria-label', p.name)
      field.disabled = missing.length > 0
      if (field.disabled) field.style.cssText += '; border-color: #ccc; background: #f3f3f0; color: #6b6b66; cursor: default'
      line.append(field)
      if (red.has(p.name)) line.append(el('span', `ruled out by what's typed`, 'color: #a3170f; font: 12px/1.4 system-ui, sans-serif'))
      // an element gives every value from the page, and no case or number
      const element = (values: Values) => {
        for (const q of fromPage) f.chosen[q.name] = values[q.name]
        f.open = undefined
        draw()
      }
      if (f.open === p.name) box.append(dropdown(p.name, p.kind === 'page', found.filter((c) => fits(c, p.name)), choose, element, show))
    }

    // the step, as it would be written, and whether it can run with these values
    const shown = b.params.map((p) => `${p.name}: ${isTyped(p.kind) ? (p.name in typed ? b.describe(p.name, typed[p.name]) : '_') : show(p.name, f.chosen[p.name])}`)
    box.append(el('div', `${b.name.slice(0, b.name.indexOf('('))}(${shown.join(', ')})`, 'color: #2357c6; white-space: pre-wrap; padding-top: 4px; border-top: 1px solid #eee'))
    if (pattern) {
      // how many elements it matches with these values, or why none can yet
      const all = new Set(found.filter((c) => fits(c)).flatMap((c) => c.elements))
      // outlined over the app the whole time the form is open
      matched = [...all]
      const names = (ns: string[]) => (ns.length === 1 ? ns[0] : `${ns.slice(0, -1).join(', ')} and ${ns.at(-1)}`)
      const [text, ok] =
        notNat.size ? ['a nat is a whole number, 0 or more', false]
        : missing.length ? [`type ${names(missing)} to see what it matches`, false]
        : red.size ? [`a value in red is ruled out by what's typed`, false]
        : all.size ? [all.size === 1 ? '1 element' : `${all.size} elements`, true]
        : ['matches nothing', false]
      box.append(el('div', text, `font: 12px/1.4 system-ui, sans-serif; color: ${ok ? '#1d6b37' : '#a3170f'}`))
      return box
    }
    const can = !notNat.size && !red.size && found.some((c) => fits(c))
    const why = notNat.size ? `can't run: a nat is a whole number, 0 or more` : red.size ? `can't run: a value in red is ruled out by what's typed` : can ? 'can run' : `can't run: its \`where\` doesn't hold with these values`
    const foot = el('div', '', 'display: flex; align-items: center; gap: 10px')
    // a value left _ is picked or made up now, fresh each time, and stored with the step
    const run = button('run', () => {
      const step = b.make(f.chosen, typed)
      if (!step) return ((f.error = { for: now, text: `can't run: no value could be made up for a _ with which its \`where\` holds` }), draw())
      add(step)
    }, 'font: inherit; padding: 2px 14px; cursor: pointer')
    // (not while detached: the app may not be as the step left it)
    run.disabled = !can || detached
    // an error is about the values it was for
    const now = JSON.stringify([f.chosen, f.typed])
    const error = f.error?.for === now ? f.error.text : undefined
    foot.append(run, el('span', error ?? why, `font: 12px/1.4 system-ui, sans-serif; color: ${can && !error ? '#1d6b37' : '#a3170f'}`))
    box.append(foot)
    return box
  }

  /**
   * The values `name` can have, from `options`: `_` first. From the page, each value has the elements that give it
   * folded under it, one value open at a time, 5 elements at a time: choosing an element fills in every value it gives.
   * Hovering one outlines its elements in the app.
   */
  function dropdown(
    name: string,
    page: boolean,
    options: ReturnType<Listed['choices']>,
    choose: (name: string, v: unknown) => void,
    element: (values: Values) => void,
    show: (name: string, v: unknown) => string,
  ) {
    const list = el('div', '', 'max-height: 240px; overflow: auto; border: 1px solid #999; border-radius: 4px; background: #fff; padding: 2px')
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', name)
    list.dataset.scroll = `values ${name}`
    const option = (text: string, pick: () => void, els: Element[], css = '') => {
      const o = button(text, pick, `display: block; width: 100%; text-align: left; font: inherit; border: 0; cursor: pointer; padding: 2px 6px; ${css}`)
      o.className = 'opt'
      o.setAttribute('role', 'option')
      o.onmouseenter = () => light(els)
      o.onmouseleave = () => light(matched)
      return o
    }
    list.append(option('_', () => {
      delete form!.chosen[name]
      form!.open = undefined
      draw()
    }, [], 'color: #666'))
    const seen = new Map<unknown, typeof options>()
    for (const c of options) seen.set(c.values[name], [...(seen.get(c.values[name]) ?? []), c])
    for (const [v, cs] of seen) {
      const els = [...new Set(cs.flatMap((c) => c.elements))]
      const o = option(show(name, v), () => choose(name, v), els)
      if (!page) {
        list.append(o)
        continue
      }
      o.append(el('span', `  ${els.length === 1 ? '1 element' : `${els.length} elements`}`, 'color: #666; font: 11px/1.4 system-ui, sans-serif'))
      const line = el('div', '', 'display: flex; align-items: center')
      o.style.flex = '1'
      line.append(o)
      list.append(line)
      const unfolded = form!.unfolded?.value === v
      const fold = button(`${unfolded ? '▾' : '▸'} ${els.length}`, () => ((form!.unfolded = unfolded ? undefined : { value: v, shown: 5 }), draw()), 'align-self: stretch; min-width: 56px; font: 11px/1.4 system-ui, sans-serif; border: 0; color: #555; cursor: pointer; padding: 2px 8px; white-space: nowrap')
      fold.className = 'opt'
      fold.setAttribute('aria-expanded', String(unfolded))
      fold.setAttribute('aria-label', `${unfolded ? 'fold' : 'unfold'} the elements of ${show(name, v)}`)
      fold.dataset.key = `fold ${name} ${show(name, v)}`
      line.append(fold)
      if (!unfolded) continue
      const shown = form!.unfolded!.shown
      for (const e of els.slice(0, shown)) {
        // the values this element gives: those of the first choice it's in
        const c = cs.find((c) => c.elements.includes(e))!
        // cut short to the width there is
        const row = option(tag(e), () => element(c.values), [e], 'padding-left: 22px; color: #444; overflow: hidden; text-overflow: ellipsis; white-space: nowrap')
        row.classList.add('el')
        list.append(row)
      }
      if (els.length > shown) {
        const more = button('…', () => ((form!.unfolded!.shown += 5), draw()), 'display: block; width: 100%; text-align: left; font: inherit; border: 0; color: #2357c6; cursor: pointer; padding: 2px 6px 2px 22px')
        more.className = 'opt'
        more.setAttribute('aria-label', `5 more elements of ${show(name, v)} (${els.length - shown} left)`)
        more.dataset.key = `more ${name} ${show(name, v)}`
        list.append(more)
      }
    }
    return list
  }

  /** An element's start tag, with all its attributes. */
  const tag = (e: Element) => `<${e.localName}${[...e.attributes].map((a) => ` ${a.name}="${a.value}"`).join('')}>`

  addEventListener('resize', () => (place(), draw()))
  go(last) // where the walk ended: the failure, if it found one
}
