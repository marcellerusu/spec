// The app, in an iframe, and what can be done to it.
//
// Everything is synchronous. An event's handlers run before `dispatchEvent` returns, so an app
// that updates the page in its handlers is up to date on the next line: there's nothing to wait for.

import { KEYS, type Key } from './commands.ts'

export type App = { doc: Document; errors: string[]; close(): void }

/** A fresh copy of the app. */
export function open(html: string): App {
  localStorage.clear()
  sessionStorage.clear()
  const frame = document.createElement('iframe')
  frame.style.cssText = 'width: 1280px; height: 720px'
  document.body.append(frame)
  const doc = frame.contentDocument!
  const errors: string[] = []
  doc.open()
  frame.contentWindow!.addEventListener('error', (e) => errors.push(e.message))
  doc.write(html) // runs the app's scripts
  doc.close()
  return { doc, errors, close: () => frame.remove() }
}

// Each action returns why it can't be done, if it can't.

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
