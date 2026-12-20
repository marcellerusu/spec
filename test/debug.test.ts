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
}
behaviour never() where some(<p />) {}
pattern item(s: string) is <li>{s}</li>
pattern adder is <button>add</button>
pattern para is <p />`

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

const step = (k: number) => page.locator('li.step').filter({ hasText: new RegExp(`^${k}\\s`) })
/** a tab under the exploration's steps */
const tab = (name: string) => page.getByRole('tab', { name, exact: true })

test('exploring from a step opens a tab, and lists the behaviours that can run after it', async () => {
  await step(1).hover()
  await step(1).getByRole('button', { name: 'explore' }).click()
  await page.getByText('paused at step 1 · click to interact').waitFor()
  assert.equal(await tab('behaviours').getAttribute('aria-selected'), 'true')
  assert.equal(await page.getByText('add(s)', { exact: true }).isVisible(), true)
  // the seed's steps after it aren't part of the exploration
  assert.equal(await step(2).count(), 0)
  // what can't run is folded
  assert.equal(await page.getByText('never()', { exact: true }).count(), 0)
  await page.getByRole('button', { name: "▸ can't run (1)" }).click()
  assert.equal(await page.getByText('never()', { exact: true }).isVisible(), true)
  // the tab says where it starts
  await page.locator('.tab').filter({ hasText: 'exploration' }).hover()
  // (a walk that passes isn't shrunk, so its strings keep their random values)
  assert.equal(await page.getByText(/^from step 1: add\(s: ".+"\)$/).isVisible(), true)
})

test(`the patterns tab lists the spec's patterns, folds those that match nothing, and stays chosen when the step changes`, async () => {
  await tab('patterns').click()
  assert.equal(await page.getByText('item(s)', { exact: true }).isVisible(), true)
  assert.equal(await page.getByText('adder()', { exact: true }).isVisible(), true)
  assert.equal(await page.getByText('add(s)', { exact: true }).count(), 0)
  // there's no <p>
  assert.equal(await page.getByText('para()', { exact: true }).count(), 0)
  await page.getByRole('button', { name: '▸ matches nothing (1)' }).click()
  assert.equal(await page.getByText('para()', { exact: true }).isVisible(), true)
  await step(0).click()
  await page.getByText('paused at step 0 · click to interact').waitFor()
  assert.equal(await tab('patterns').getAttribute('aria-selected'), 'true')
  assert.equal(await page.getByText('item(s)', { exact: true }).isVisible(), true)
  await step(1).click()
  await tab('behaviours').click()
  assert.equal(await page.getByText('add(s)', { exact: true }).isVisible(), true)
})

test('exploring from another step asks before closing the exploration', async () => {
  // (only from the seed's steps)
  assert.equal(await page.getByRole('button', { name: 'explore' }).count(), 0)
  await page.locator('.tab').filter({ hasText: 'seed' }).click()
  await step(0).hover()
  await step(0).getByRole('button', { name: 'explore' }).click()
  await page.getByText('Close the exploration from step 1 and explore from step 0?').waitFor()
  await page.getByRole('button', { name: 'cancel' }).click()
  assert.equal(await page.getByText('Close the exploration').count(), 0)
  await page.locator('.tab').filter({ hasText: 'exploration' }).click()
  await tab('behaviours').waitFor()
})

test(`closing the exploration goes back to the seed's steps`, async () => {
  await page.locator('.tab').filter({ hasText: 'exploration' }).hover()
  await page.getByRole('button', { name: 'close the exploration' }).click()
  assert.equal(await page.locator('.tab').count(), 0)
  assert.equal(await step(2).count(), 1)
  assert.equal(await page.getByRole('tab').count(), 0)
})

test(`dragging the panel's edge resizes it, and the app is drawn smaller to fit, at its own size`, async () => {
  const panelWidth = () => page.locator('aside').evaluate((e) => e.getBoundingClientRect().width)
  assert.equal(await panelWidth(), 560)
  const box = (await page.getByRole('separator', { name: 'resize the panel' }).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 100)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 - 200, box.y + 100, { steps: 5 })
  await page.mouse.up()
  assert.equal(await panelWidth(), 760)
  const frame = await page.locator('iframe').evaluate((f) => [f.getBoundingClientRect().width, (f as HTMLElement).offsetWidth])
  assert.deepEqual(frame, [1720 - 760, 1280 + 4]) // drawn in the room left; laid out at 1280, with its border
  await page.getByText(/^paused at step \d+ · click to interact$/).waitFor()
})
