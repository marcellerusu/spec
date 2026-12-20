// The app, in an iframe, and what can be done to it.
//
// Everything is synchronous. An event's handlers run before `dispatchEvent` returns, so an app
// that updates the page in its handlers is up to date on the next line: there's nothing to wait for.

import { KEYS, type Key } from './commands.ts'

export type App = {
  doc: Document
  errors: string[]
  /** what the mouse is on: an element, then everything around it. Empty until it first moves */
  over: Element[]
  /** whether the app's script asked what matches `:hover`, which events from a script never set */
  readsHover: boolean
  /** while it's true, what the user does (a click, a key) doesn't reach the app. Only for an app opened `pausable` */
  paused: boolean
  close(): void
}

/** What the user can do to an app, which a paused one doesn't get. */
const INPUT = [
  'click', 'dblclick', 'auxclick', 'contextmenu', 'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave',
  'pointerdown', 'pointerup', 'pointermove', 'pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'pointercancel',
  'touchstart', 'touchend', 'touchmove', 'touchcancel', 'wheel',
  'dragstart', 'drag', 'dragend', 'dragenter', 'dragover', 'dragleave', 'drop',
  'keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'change', 'paste', 'cut', 'copy',
  'focus', 'blur', 'focusin', 'focusout',
]

/**
 * A fresh copy of the app. With `random`, the app's `Math.random` is it, so a seed repeats what the app chooses.
 * `pausable` is for the debugger: it can set `paused`.
 */
export function open(html: string, random?: () => number, pausable = false): App {
  localStorage.clear()
  sessionStorage.clear()
  const frame = document.createElement('iframe')
  frame.style.cssText = 'width: 1280px; height: 720px'
  document.body.append(frame)
  const doc = frame.contentDocument!
  const win = frame.contentWindow as Window & typeof globalThis
  const app: App = { doc, errors: [], over: [], readsHover: false, paused: false, close: () => frame.remove() }
  doc.open()
  win.addEventListener('error', (e) => app.errors.push(e.message))
  // before the app's scripts, so these come before any listener of theirs. Only the user's events: the runner's are a script's
  if (pausable)
    for (const type of INPUT)
      win.addEventListener(type, (e) => app.paused && e.isTrusted && (e.stopImmediatePropagation(), e.preventDefault()), true)
  if (random) win.Math.random = random
  noticeHover(win, () => (app.readsHover = true))
  doc.write(html) // runs the app's scripts
  doc.close()
  return app
}

// calls `found` when a selector with `:hover` in it is looked up. (`\:hover` is only a name with a colon.)
function noticeHover(win: Window & typeof globalThis, found: () => void) {
  for (const proto of [win.Document.prototype, win.DocumentFragment.prototype, win.Element.prototype] as any[])
    for (const name of ['querySelector', 'querySelectorAll', 'matches', 'closest']) {
      const original = proto[name]
      if (!original) continue
      proto[name] = function (...args: unknown[]) {
        if (/(?<!\\):hover\b/.test(String(args[0]))) found()
        return original.apply(this, args)
      }
    }
}

// Each action returns why it can't be done, if it can't.

/** Moves the mouse to the middle of `el`, straight from where it was. */
export function hover(app: App, el: HTMLElement): string | undefined {
  if (!el.checkVisibility({ visibilityProperty: true })) return `it isn't visible`
  const left = app.over.filter((e) => e.isConnected) // the app may have removed what the mouse was on
  const over: Element[] = []
  for (let e: Element | null = el; e; e = e.parentElement) over.push(e)
  app.over = over

  const { x, y, width, height } = el.getBoundingClientRect()
  const at = { clientX: x + width / 2, clientY: y + height / 2 }
  for (const kind of ['pointer', 'mouse']) {
    const send = (type: string, to: Element, relatedTarget: Element | null = null) => {
      const bubbles = type !== 'enter' && type !== 'leave'
      const init = { ...at, relatedTarget, bubbles, cancelable: bubbles, composed: bubbles }
      to.dispatchEvent(
        kind === 'mouse' ? new MouseEvent(kind + type, init) : new PointerEvent(kind + type, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }),
      )
    }
    if (left[0] !== el) {
      if (left[0]) send('out', left[0], el)
      for (const e of left) if (!over.includes(e)) send('leave', e, el)
      send('over', el, left[0])
      for (const e of [...over].reverse()) if (!left.includes(e)) send('enter', e, left[0])
    }
    send('move', el)
  }
}

export function click(el: HTMLElement): string | undefined {
  if (!el.checkVisibility({ visibilityProperty: true })) return `it isn't visible`
  if (el.matches(':disabled')) return `it's disabled`
  el.focus()
  el.click()
}

export function rightClick(el: HTMLElement): string | undefined {
  if (!el.checkVisibility({ visibilityProperty: true })) return `it isn't visible`
  el.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }))
}

/** Drags with HTML drag and drop, from the middle of `from` to the middle of `to`. Whether it can be dropped there is up to the app. */
export function drag(app: App, from: HTMLElement, to: HTMLElement): string | undefined {
  if (!from.checkVisibility({ visibilityProperty: true })) return `it isn't visible`
  if (!to.checkVisibility({ visibilityProperty: true })) return `where it goes isn't visible`
  // a browser drags the closest draggable element around what's pressed
  let source: HTMLElement | null = from
  while (source && !source.draggable) source = source.parentElement
  if (!source) return `it isn't draggable`

  const dataTransfer = new DataTransfer() // the same for the whole drag: it carries the app's data
  // returns whether the app called `preventDefault`
  const send = (type: string, el: HTMLElement, cancelable = true) => {
    const { x, y, width, height } = (el === source ? from : el).getBoundingClientRect()
    const at = { clientX: x + width / 2, clientY: y + height / 2 }
    return !el.dispatchEvent(new DragEvent(type, { dataTransfer, ...at, bubbles: true, cancelable }))
  }
  if (send('dragstart', source)) return `the app prevented it`
  send('dragenter', to)
  if (send('dragover', to)) send('drop', to) // preventing a `dragover` is how an app says it takes the drop
  else send('dragleave', to, false)
  send('dragend', source, false)
  hover(app, to) // the mouse is left where it dropped, if that's still there
}

/** Replaces what's in the field. */
export function type(el: HTMLElement, text: string): string | undefined {
  if (!el.checkVisibility({ visibilityProperty: true })) return `it isn't visible`
  if (!el.matches('input:read-write, textarea:read-write')) return `it isn't something you can type into`
  el.focus()
  ;(el as HTMLInputElement).value = text
  el.dispatchEvent(new InputEvent('input', { data: text, bubbles: true }))
}

/** Presses a key where the focus is. */
export function press(doc: Document, name: Key): void {
  const el = (doc.activeElement ?? doc.body) as HTMLInputElement
  const key = { key: KEYS[name], bubbles: true, cancelable: true }
  const allowed = el.dispatchEvent(new KeyboardEvent('keydown', key))
  // a browser only does this for a real key
  if (allowed && name === 'enter' && el.matches('input')) el.form?.requestSubmit()
  el.dispatchEvent(new KeyboardEvent('keyup', key))
}
