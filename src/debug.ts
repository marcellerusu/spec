// The debugger: the app, and beside it the steps of one walk. Choosing a step shows the app after it, from a fresh
// copy that replays the steps before it, so going back is the same as going forward. This is the browser's side:
// `browser.ts` calls `debug`.
//
// The app is paused at its step: what the user does doesn't reach it, so it stays as the step left it. Clicking it
// detaches it, to use it freely; then the panel no longer says what the app is, until a step is chosen again.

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

  document.body.style.cssText = 'margin: 0; display: flex; align-items: flex-start; font: 13px/1.5 ui-monospace, monospace'
  // after the app's iframe, which `app.open` adds to the end of the page
  const panel = el('aside', '', 'order: 1; width: 400px; height: 100vh; overflow: auto; box-sizing: border-box; padding: 12px; border-left: 1px solid #ccc')
  // over the app while it's paused: clear, so the app can be read, but the mouse gets here instead
  const overlay = el('div', '', 'position: absolute; cursor: pointer')
  const label = el('div', '', 'position: absolute; top: 8px; right: 8px; padding: 2px 8px; background: #ffe58a; border: 1px solid #c9a400; border-radius: 4px')
  overlay.append(label)
  document.body.append(panel, overlay)

  let shown: Stop | undefined
  let at = last
  let detached = false

  const go = (k: number) => {
    shown?.app.close()
    shown = walk.at(k)
    at = k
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

  function draw() {
    panel.replaceChildren()
    panel.append(el('div', `seed ${seed}`, 'font-weight: bold'))

    if (detached) {
      const banner = el('div', `detached: the app may have changed since step ${at}. `, 'margin: 8px 0; padding: 6px 8px; background: #eee; border: 1px solid #bbb; border-radius: 4px')
      const back = el('button', `back to step ${at}`)
      back.onclick = () => go(at)
      banner.append(back)
      panel.append(banner)
    }

    // what follows describes the app at its step: greyed out once it's detached, but a step can still be chosen
    const steps = el('div', '', detached ? 'opacity: 0.4' : '')
    const nav = el('div', '', 'margin: 8px 0')
    const button = (label: string, to: number) => {
      const b = el('button', label)
      b.disabled = to < 0 || to > last
      b.onclick = () => go(to)
      return b
    }
    nav.append(button('← back', at - 1), ' ', button('next →', at + 1))
    steps.append(nav)

    const list = el('ol', '', 'list-style: none; padding: 0; margin: 0')
    for (const [i, name] of ['page load', ...walk.calls].entries()) {
      const item = el('li', `${i}  ${name}`, `padding: 2px 4px; cursor: pointer; white-space: pre-wrap${i === at ? '; background: #ffe58a' : ''}`)
      item.onclick = () => go(i)
      list.append(item)
    }
    steps.append(list)

    const { failure, problem } = shown!
    if (problem) steps.append(el('div', problem, 'margin-top: 12px; color: #a60'))
    if (failure) {
      const lines = [failure.message, `  at ${failure.where.file}:${failure.where.line}: ${failure.where.code}`]
      for (const s of failure.steps) lines.push(`  in ${s.name} with ${JSON.stringify(s.values)}`)
      for (const e of failure.errors) lines.push(`  page error: ${e}`)
      steps.append(el('div', lines.join('\n'), 'margin-top: 12px; color: #b00; white-space: pre-wrap'))
    }
    panel.append(steps)
  }

  go(last) // where the walk ended: the failure, if it found one
}
