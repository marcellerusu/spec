// The debugger's behaviour explorer: the form for a behaviour's values, driven like a user.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { Browser, Page } from 'playwright'
import { load } from '../src/browser.ts'
import type { debug } from '../src/debug.ts'

const HTML = `<!doctype html><body><ul>
  <li data-x="0" data-y="0">a</li>
  <li data-x="0" data-y="1">b</li>
  <li data-x="1" data-y="0">c</li>
</ul>${'<i data-y="0">.</i>'.repeat(7)}${Array.from({ length: 20 }, (_, n) => `<b data-n="${n}">.</b>`.repeat(2)).join('')}</body>`
// `name`'s second condition reads `s`, from the page, and `n`, typed
const SPEC = `enum Mode { fast, slow }
behaviour cell(x: nat, y: nat) where some(<li data-x={x} data-y={y} />) {}
behaviour name(s: string, n: nat) where some(<li>{s}</li>) and none(<li data-x={n}>{s}</li>) {}
behaviour mode(m: Mode, on: bool) where on == true {}
behaviour row(y: nat) where some(<i data-y={y} />) {}
behaviour many(n: nat) where some(<b data-n={n} />) {}
behaviour boom() { assert some(<p />) }
pattern at(x: nat, y: nat) is <li data-x={x} data-y={y} />
pattern near(n: nat, y: nat) is <li data-x={(n - 1)..=(n + 1)} data-y={y} />`

let browser: Browser
let page: Page
before(async () => {
  ;({ browser, page } = await load('./debug.ts', true))
  await page.setViewportSize({ width: 1720, height: 840 })
  // a walk of no steps: the page as it loads
  await page.evaluate((args) => (globalThis as unknown as { runner: { debug: typeof debug } }).runner.debug(...args), [SPEC, 'a.spec', HTML, 1, 0] as Parameters<typeof debug>)
  const load0 = page.locator('li.step').first()
  await load0.hover()
  await load0.getByRole('button', { name: 'explore' }).click()
  await page.getByText('paused at step 0 · click to interact').waitFor()
})
after(() => browser.close())

const field = (name: string) => page.getByRole('button', { name, exact: true })
const option = (list: string, name: string | RegExp) => page.getByRole('listbox', { name: list }).getByRole('option', { name })
const call = (text: string) => page.getByText(text, { exact: true })
const lit = () => page.locator('.lit > div').count()

test('choosing a behaviour opens its form, with each value _', async () => {
  await page.getByRole('button', { name: 'cell(x, y)' }).click()
  await call('cell(x: _, y: _)').waitFor()
  assert.equal(await page.getByText('can run', { exact: true }).isVisible(), true)
})

test('values from the page are grouped, with the elements that give them folded, and hovering outlines them in the app', async () => {
  await field('x').click()
  // _, 0 and 1, with their elements folded, even 1's one element
  assert.equal(await page.getByRole('listbox', { name: 'x' }).getByRole('option').count(), 3)
  assert.equal(await page.locator('.el').count(), 0)
  await option('x', /^0\s+2 elements$/).hover()
  assert.equal(await lit(), 2)
  await page.getByRole('button', { name: 'unfold the elements of 1' }).click()
  assert.equal(await page.locator('.el').count(), 1)
  await page.locator('.el').first().hover()
  assert.equal(await lit(), 1)
  // one value is open at a time
  await page.getByRole('button', { name: 'unfold the elements of 0' }).click()
  assert.equal(await page.locator('.el').count(), 2)
})

test('choosing a value narrows the others, and fills them in once one element is left', async () => {
  await option('x', /^1\s+1 element$/).click()
  await call('cell(x: 1, y: 0)').waitFor()
  await field('x').click()
  await option('x', '_').click()
  await field('y').click()
  // y: 0 is now from 2 elements again
  await option('y', /^1\s+1 element$/).click()
  await call('cell(x: 0, y: 1)').waitFor()
})

test('choosing an element fills in every value it gives', async () => {
  await field('x').click()
  await option('x', '_').click()
  await field('y').click()
  await option('y', '_').click()
  await field('x').click()
  await page.getByRole('button', { name: 'unfold the elements of 0' }).click()
  await page.getByRole('listbox', { name: 'x' }).locator('.el').nth(1).click() // the second element under 0
  await call('cell(x: 0, y: 1)').waitFor()
})

test('a typed value turns the chosen values it rules out red, and a nat has to be a whole number', async () => {
  await page.getByRole('button', { name: 'name(s, n)' }).click()
  await field('s').click()
  await option('s', /^"a"/).click()
  const n = page.getByRole('textbox', { name: 'n' })
  await n.click()
  await page.keyboard.type('0') // a has data-x 0: ruled out
  await page.getByText(`ruled out by what's typed`, { exact: true }).waitFor()
  assert.equal(await page.getByText(`can't run: a value in red is ruled out by what's typed`).isVisible(), true)
  await page.keyboard.press('Backspace')
  await page.keyboard.type(' 1 ') // trimmed, and the focus stays while the form is drawn again
  await call('name(s: "a", n: 1)').waitFor()
  assert.equal(await page.getByText('can run', { exact: true }).isVisible(), true)
  await page.keyboard.type('x')
  await page.getByText('a nat is a whole number, 0 or more', { exact: true }).waitFor()
})

test('enum and bool values are dropdowns of those the where allows', async () => {
  await page.getByRole('button', { name: 'mode(m, on)' }).click()
  await field('m').click()
  assert.deepEqual(await page.getByRole('listbox', { name: 'm' }).getByRole('option').allInnerTexts(), ['_', 'Mode.fast', 'Mode.slow'])
  await option('m', 'Mode.slow').click()
  await field('on').click()
  assert.deepEqual(await page.getByRole('listbox', { name: 'on' }).getByRole('option').allInnerTexts(), ['_', 'true'])
})

test('an unfolded value shows 5 elements at a time', async () => {
  await page.getByRole('button', { name: 'row(y)' }).click()
  await field('y').click()
  await page.getByRole('button', { name: 'unfold the elements of 0' }).click()
  assert.equal(await page.locator('.el').count(), 5)
  await page.getByRole('button', { name: '5 more elements of 0 (2 left)' }).click()
  assert.equal(await page.locator('.el').count(), 7)
  assert.equal(await page.getByRole('button', { name: /^5 more elements/ }).count(), 0)
  await page.getByRole('button', { name: 'fold the elements of 0' }).click()
  assert.equal(await page.locator('.el').count(), 0)
})

test('a long dropdown stays scrolled where it was when it changes', async () => {
  await page.getByRole('button', { name: 'many(n)' }).click()
  await field('n').click()
  const list = page.getByRole('listbox', { name: 'n' })
  await list.evaluate((e) => (e.scrollTop = e.scrollHeight))
  const before = await list.evaluate((e) => e.scrollTop)
  assert.ok(before > 0)
  await page.getByRole('button', { name: 'unfold the elements of 19' }).click()
  assert.equal(await page.locator('.el').count(), 2)
  assert.ok((await list.evaluate((e) => e.scrollTop)) >= before)
})

test(`the fold control is wide, and "…" can be clicked across the whole row`, async () => {
  await page.getByRole('button', { name: 'row(y)' }).click()
  await field('y').click()
  const fold = page.getByRole('button', { name: 'unfold the elements of 0' })
  assert.ok((await fold.boundingBox())!.width >= 56)
  await fold.click()
  const list = (await page.getByRole('listbox', { name: 'y' }).boundingBox())!
  const more = (await page.getByRole('button', { name: /^5 more elements of 0/ }).boundingBox())!
  assert.ok(more.width > list.width - 10)
  await page.mouse.click(more.x + more.width - 10, more.y + more.height / 2) // its right end
  assert.equal(await page.locator('.el').count(), 7)
})

const step = (k: number) => page.locator('li.step').filter({ hasText: new RegExp(`^${k}\\s`) })
const run = () => page.getByRole('button', { name: 'run', exact: true }).click()

test('running a step adds it to the exploration, with the values left _ picked, and closes the form', async () => {
  await page.getByRole('button', { name: 'cell(x, y)' }).click()
  await field('x').click()
  await option('x', /^1\s+1 element$/).click()
  await run()
  await page.getByText('paused at step 1 · click to interact').waitFor()
  assert.equal(await step(1).innerText(), '1  cell(x: 1, y: 0)')
  assert.equal(await page.getByText('cell(x: 1, y: 0)', { exact: true }).count(), 0) // the form is closed
  // s from the page, n made up: with which the where holds
  await page.getByRole('button', { name: 'name(s, n)' }).click()
  await run()
  await page.getByText('paused at step 2 · click to interact').waitFor()
  assert.match(await step(2).innerText(), /^2\s+name\(s: "[abc]", n: \d+\)$/)
})

test('a step that fails is shown, and the exploration goes on after it', async () => {
  await page.getByRole('button', { name: 'boom()' }).click()
  await run()
  await page.getByText('paused at step 3 · click to interact').waitFor()
  assert.equal(await page.getByText(/^assert failed/).isVisible(), true)
  await page.getByRole('button', { name: 'mode(m, on)' }).click()
  await run()
  await page.getByText('paused at step 4 · click to interact').waitFor()
  assert.equal(await step(3).evaluate((e) => getComputedStyle(e).color), 'rgb(187, 0, 0)')
  assert.equal(await page.getByText(/^assert failed/).count(), 0) // step 4 didn't fail
})

test('adding a step in the middle of the exploration asks to throw away the rest', async () => {
  await step(1).click()
  await page.getByText('paused at step 1 · click to interact').waitFor()
  await page.getByRole('button', { name: 'boom()' }).click()
  await run()
  await page.getByText('Throw away the rest of this exploration to add a step here?').waitFor()
  await page.getByRole('button', { name: 'cancel' }).click()
  assert.equal(await step(4).count(), 1)
  await run()
  await page.getByRole('button', { name: 'throw it away and add' }).click()
  await page.getByText('paused at step 2 · click to interact').waitFor()
  assert.equal(await step(2).innerText(), '2  boom()')
  assert.equal(await step(3).count(), 0)
})

test('choosing a pattern opens its form: a dropdown has the values that give an element, and the footer counts the matches', async () => {
  await page.getByRole('tab', { name: 'patterns', exact: true }).click()
  await page.getByRole('button', { name: 'at(x, y)' }).click()
  await call('at(x: _, y: _)').waitFor()
  assert.equal(await page.getByText('3 elements', { exact: true }).isVisible(), true)
  assert.equal(await lit(), 3) // outlined while the form is open
  assert.equal(await page.getByRole('button', { name: 'run', exact: true }).count(), 0)
  await field('x').click()
  assert.equal(await page.getByRole('listbox', { name: 'x' }).getByRole('option').count(), 3) // _, 0 and 1
  await option('x', /^0\s+2 elements$/).click()
  await call('at(x: 0, y: _)').waitFor()
  assert.equal(await page.getByText('2 elements', { exact: true }).isVisible(), true)
  assert.equal(await lit(), 2)
  // hovering a value outlines its elements instead, until the mouse leaves
  await field('y').click()
  await option('y', /^1\s+1 element$/).hover()
  assert.equal(await lit(), 1)
  await page.mouse.move(0, 0)
  assert.equal(await lit(), 2)
  // closing the form takes them away
  await page.getByRole('button', { name: 'at(x, y)' }).click()
  assert.equal(await lit(), 0)
})

test(`a pattern's typed value is required: until it's typed, the dropdowns are disabled and nothing matches`, async () => {
  await page.getByRole('button', { name: 'near(n, y)' }).click()
  await call('near(n: _, y: _)').waitFor()
  assert.equal(await page.getByText('type n to see what it matches').isVisible(), true)
  assert.equal(await field('y').isDisabled(), true)
  assert.equal(await lit(), 0)
  const n = page.getByRole('textbox', { name: 'n' })
  await n.fill('0') // data-x from -1 to 1: every <li>
  assert.equal(await page.getByText('3 elements', { exact: true }).isVisible(), true)
  assert.equal(await lit(), 3)
  assert.equal(await field('y').isDisabled(), false)
  await n.fill('x')
  assert.equal(await page.getByText('a nat is a whole number, 0 or more').first().isVisible(), true)
  await n.fill('5')
  assert.equal(await page.getByText('matches nothing', { exact: true }).isVisible(), true)
  assert.equal(await lit(), 0)
})

test('in a nat, arrow up and down step it by 1, from _ to 0, and not below 0', async () => {
  const n = page.getByRole('textbox', { name: 'n' })
  await n.fill('')
  await n.press('ArrowUp')
  assert.equal(await n.inputValue(), '0')
  await n.press('ArrowUp')
  await n.press('ArrowUp')
  await call('near(n: 2, y: _)').waitFor()
  await page.keyboard.type('7') // the caret is at the end
  await call('near(n: 27, y: _)').waitFor()
  await n.fill('1')
  for (let i = 0; i < 3; i++) await n.press('ArrowDown')
  assert.equal(await n.inputValue(), '0')
  await n.fill('x')
  await n.press('ArrowUp')
  assert.equal(await n.inputValue(), 'x')
})
