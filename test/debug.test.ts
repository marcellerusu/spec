// The debugger, driven like a user: Playwright's keyboard and mouse send the events a real one does.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { Browser, Page } from 'playwright'
import { load } from '../src/browser.ts'
import type { debug } from '../src/debug.ts'

// a list that a button adds to, and a listener of its own before any of the app's others
const HTML = `<!doctype html><body><input><button>add</button><ul></ul><script>
  const input = document.querySelector('input')
  document.querySelector('button').onclick = () => {
    const li = document.createElement('li')
    li.textContent = input.value
    document.querySelector('ul').append(li)
    input.value = ''
  }
  window.addEventListener('keydown', (e) => (document.body.dataset.key = e.key), true)
</script></body>`
const SPEC = `behaviour add(s: string) {
  type s <input />
  click <button>add</button>
  assert some(<li>{s}</li>)
}`

let browser: Browser
let page: Page
before(async () => {
  ;({ browser, page } = await load('./debug.ts', true))
  await page.setViewportSize({ width: 1720, height: 840 })
  await page.evaluate((args) => (globalThis as unknown as { runner: { debug: typeof debug } }).runner.debug(...args), [SPEC, 'a.spec', HTML, 1, 2] as Parameters<typeof debug>)
})
after(() => browser.close())

const app = () => page.frameLocator('iframe')
const input = () => app().locator('input')

test('the app is paused at its step, and nothing the user does reaches it, not even a listener it added first', async () => {
  await page.getByText('paused at step 2 · click to interact').waitFor()
  assert.equal(await app().locator('li').count(), 2)
  await input().focus()
  await page.keyboard.type('xyz')
  assert.equal(await input().inputValue(), '')
  assert.equal(await app().locator('body').getAttribute('data-key'), null)
})

test('clicking the app detaches it, which the panel shows, and then the app can be used', async () => {
  const box = (await input().boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2) // on the overlay
  await page.getByText('detached: the app may have changed since step 2.').waitFor()
  assert.equal(await page.getByText('paused at step 2').isVisible(), false)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2) // on the app now
  await page.keyboard.type('xyz')
  assert.equal(await input().inputValue(), 'xyz')
})

test('going back to the step replays it in a fresh app, paused again', async () => {
  await page.getByRole('button', { name: 'back to step 2' }).click()
  await page.getByText('paused at step 2 · click to interact').waitFor()
  assert.equal(await input().inputValue(), '')
  assert.equal(await app().locator('li').count(), 2)
  assert.equal(await page.getByText('detached').count(), 0)
})

test('choosing another step pauses the app there', async () => {
  await page.getByText('0  page load').click()
  await page.getByText('paused at step 0 · click to interact').waitFor()
  assert.equal(await app().locator('li').count(), 0)
})
