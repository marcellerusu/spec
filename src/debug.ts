// The debugger: the app, and beside it the steps of one walk. Choosing a step shows the app after it, from a fresh
// copy that replays the steps before it, so going back is the same as going forward. This is the browser's side:
// `browser.ts` calls `debug`.
//
// The app is paused at its step: what the user does doesn't reach it, so it stays as the step left it. Clicking it
// detaches it, to use it freely; then the panel no longer says what the app is, until a step is chosen again.
//
// Exploring: hovering a step shows an "explore" button, which opens an exploration from that step, in a tab of its
// own. It lists the behaviours that can run after the step shown. There is one exploration at a time.

import { debugWalk, type Stop } from './run.ts'

export function debug(src: string, file: string, html: string, seed: number, steps: number) {
  const walk = debugWalk(src, file, html, seed, steps)
  const last = walk.calls.length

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
    .step:hover { background: #f1f1ed }`
  document.head.append(style)

  document.body.style.cssText = 'margin: 0; display: flex; align-items: flex-start; font: 13px/1.5 ui-monospace, monospace'
  // after the app's iframe, which `app.open` adds to the end of the page
  const panel = el('aside', '', 'order: 1; width: 400px; height: 100vh; box-sizing: border-box; border-left: 1px solid #ccc; display: flex; flex-direction: column')
  // over the app while it's paused: clear, so the app can be read, but the mouse gets here instead
  const overlay = el('div', '', 'position: absolute; cursor: pointer')
  const label = el('div', '', 'position: absolute; top: 8px; right: 8px; padding: 2px 8px; background: #ffe58a; border: 1px solid #c9a400; border-radius: 4px')
  overlay.append(label)
  document.body.append(panel, overlay)

  let shown: Stop | undefined
  let at = last
  let detached = false
  /** the step the exploration starts from, if there is one */
  let exploration: number | undefined
  /** whether the panel shows the exploration, not the seed's walk */
  let exploring = false
  /** a step the user asked to explore from while another exploration is open: they confirm closing that one first */
  let confirming: number | undefined
  /** the behaviours that can run after the shown step, and those that can't: worked out once for each step */
  let listed: { can: string[]; cannot: string[] } | undefined
  let page = 0
  let pageSize = 1
  let cannotOpen = false

  const go = (k: number) => {
    shown?.app.close()
    shown = walk.at(k)
    at = k
    listed = undefined
    page = 0
    pause()
  }

  function pause() {
    detached = false
    shown!.app.paused = true
    const { left, top, width, height } = shown!.app.doc.defaultView!.frameElement!.getBoundingClientRect()
    Object.assign(overlay.style, { left: `${left + scrollX}px`, top: `${top + scrollY}px`, width: `${width}px`, height: `${height}px`, display: '' })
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
  overlay.onwheel = (e) => shown!.app.doc.defaultView!.scrollBy(e.deltaX, e.deltaY)

  function explore(k: number) {
    if (exploration !== undefined && exploration !== k) {
      confirming = k
      return draw()
    }
    exploration = k
    exploring = true
    confirming = undefined
    if (at !== k) go(k)
    else draw()
  }

  function close() {
    exploration = undefined
    exploring = false
    confirming = undefined
    draw()
  }

  function draw() {
    panel.replaceChildren()
    if (exploration !== undefined) panel.append(tabs())
    if (confirming !== undefined) panel.append(confirm(confirming))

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
    const end = exploring ? exploration! : last
    const nav = el('div', '', 'margin: 8px 0')
    const move = (text: string, to: number) => {
      const b = button(text, () => go(to))
      b.disabled = to < 0 || to > end
      return b
    }
    nav.append(move('← back', at - 1), ' ', move('next →', at + 1))
    steps.append(nav)

    const list = el('ol', '', 'list-style: none; padding: 0; margin: 0')
    for (const [i, name] of ['page load', ...walk.calls].slice(0, end + 1).entries()) {
      const item = el('li', '', `display: flex; align-items: center; gap: 8px; padding: 2px 4px; cursor: pointer${i === at ? '; background: #ffe58a' : ''}`)
      item.className = 'step'
      item.append(el('span', `${i}  ${name}`, 'flex: 1; white-space: pre-wrap'))
      const ex = button('explore', () => explore(i), 'font: 12px/1 system-ui, sans-serif; padding: 4px 8px')
      ex.className = 'explore'
      ex.onclick = (e) => (e.stopPropagation(), explore(i))
      item.append(ex)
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
      panel.append(dock)
      behaviours(dock)
      // as many rows as fit in half the panel: draw a page, then see how many fit
      const rows = dock.querySelector<HTMLElement>('.rows')
      const row = rows?.firstElementChild
      if (rows && row) {
        const room = panel.clientHeight / 2 - (dock.offsetHeight - rows.offsetHeight)
        const fits = Math.max(1, Math.floor(room / row.getBoundingClientRect().height))
        if (fits !== pageSize) {
          pageSize = fits
          dock.replaceChildren()
          behaviours(dock)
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
    bar.append(tab(`seed ${seed}`, !exploring, () => ((exploring = false), draw())))
    const t = tab('exploration', exploring, () => {
      exploring = true
      if (at > exploration!) go(exploration!)
      else draw()
    })
    const x = button('×', close, 'border: 0; background: transparent; cursor: pointer; padding: 0 2px; font: inherit')
    x.className = 'close'
    x.setAttribute('aria-label', 'close the exploration')
    x.onclick = (e) => (e.stopPropagation(), close())
    t.append(x)
    const from = exploration === 0 ? 'page load' : walk.calls[exploration! - 1]
    const note = el('div', `from step ${exploration}: ${from}`, 'position: absolute; top: 100%; left: 8px; right: 8px; z-index: 1; margin-top: 2px; padding: 4px 8px; white-space: pre-wrap; font-weight: normal; background: #333; color: #fff; border-radius: 4px; pointer-events: none')
    note.className = 'note'
    t.append(note)
    bar.append(t)
    return bar
  }

  /** Asks before closing the open exploration to start one from step `k`. */
  function confirm(k: number) {
    const box = el('div', `Close the exploration from step ${exploration} and explore from step ${k}?`, 'flex: 0 0 auto; margin: 8px; padding: 8px; background: #fff7d6; border: 1px solid #c9a400; border-radius: 4px; display: flex; flex-direction: column; gap: 6px; font: 13px/1.4 system-ui, sans-serif')
    const buttons = el('div', '', 'display: flex; gap: 6px')
    buttons.append(
      button('close it and explore', () => ((exploration = undefined), explore(k))),
      button('cancel', () => ((confirming = undefined), draw())),
    )
    box.append(buttons)
    return box
  }

  /** The behaviours that can run after the shown step, a page at a time, and those that can't, folded. */
  function behaviours(dock: HTMLElement) {
    if (!listed) {
      const all = shown!.behaviours()
      listed = { can: all.filter((b) => b.can).map((b) => b.name), cannot: all.filter((b) => !b.can).map((b) => b.name) }
    }
    const { can, cannot } = listed
    dock.append(el('div', `can run after step ${at}`, 'font-weight: bold; margin-bottom: 4px'))
    const pages = Math.max(1, Math.ceil(can.length / pageSize))
    page = Math.min(page, pages - 1)
    const rows = el('div')
    rows.className = 'rows'
    for (const name of can.slice(page * pageSize, (page + 1) * pageSize)) rows.append(el('div', name, 'padding: 2px 4px'))
    if (!can.length) rows.append(el('div', 'nothing can run', 'padding: 2px 4px; color: #666'))
    dock.append(rows)

    if (pages > 1) {
      const pager = el('div', '', 'display: flex; gap: 4px; align-items: center; margin-top: 4px')
      const to = (text: string, p: number, current = false) => {
        const b = button(text, () => ((page = p), draw()), current ? 'font-weight: bold' : '')
        b.disabled = p < 0 || p >= pages || current
        if (current) b.setAttribute('aria-current', 'page')
        return b
      }
      pager.append(to('‹', page - 1))
      for (let p = 0; p < pages; p++) pager.append(to(String(p + 1), p, p === page))
      pager.append(to('›', page + 1))
      pager.append(el('span', `${page * pageSize + 1}–${Math.min(can.length, (page + 1) * pageSize)} of ${can.length}`, 'color: #666; margin-left: 4px'))
      dock.append(pager)
    }

    if (cannot.length) {
      const fold = button(`${cannotOpen ? '▾' : '▸'} can't run (${cannot.length})`, () => ((cannotOpen = !cannotOpen), draw()), 'border: 0; background: transparent; cursor: pointer; padding: 4px 0; font: inherit; color: #666')
      fold.setAttribute('aria-expanded', String(cannotOpen))
      dock.append(fold)
      if (cannotOpen) for (const name of cannot) dock.append(el('div', name, 'padding: 2px 4px 2px 16px; color: #888'))
    }
  }

  addEventListener('resize', () => exploring && draw())
  go(last) // where the walk ended: the failure, if it found one
}
