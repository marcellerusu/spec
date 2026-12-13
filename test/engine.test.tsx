import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { chromium, selectors, type Browser, type Page } from 'playwright'
import { and, assert as check, assume, click, forAll, hover, keypress, none, num, pattern, pre, rightClick, some, str, when, within } from 'spec'
import { ENGINE, Failure, Skip, find, findAll, perform, setPage, start } from '../src/runtime.ts'

let browser: Browser
let page: Page

before(async () => {
  await selectors.register('spec', { content: ENGINE })
  browser = await chromium.launch()
  page = await browser.newPage()
  setPage(page)
})
after(() => browser.close())

const html = (body: string) => page.setContent(`<!doctype html><body>${body}</body>`)

const cell = pattern({ x: num, y: num }, ({ x, y }) => <any data-x={x} data-y={y} />)
const open = <any data-state="open" />

describe('attributes', () => {
  beforeEach(() => html(`<table><tr><td data-x="1" data-y="2" data-state="open" class="extra"></td></tr></table>`))

  test('<any> matches any tag, extra attributes are ignored', async () => {
    assert.equal(await find(<any data-state="open" />), true)
    assert.equal(await find(<td data-state="open" />), true)
    assert.equal(await find(<div data-state="open" />), false)
  })

  test('a missing attribute or different value does not match', async () => {
    assert.equal(await find(<any data-state="init" />), false)
    assert.equal(await find(<any data-flag="yes" />), false)
  })

  test('and: one element must match every part', async () => {
    assert.equal(await find(and(cell({ x: 1, y: 2 }), open)), true)
    assert.equal(await find(and(cell({ x: 1, y: 3 }), open)), false)
    assert.equal(await find(and(<td />, <div />)), false)
  })

  test('string values with quotes and brackets are escaped', async () => {
    await html(`<p data-label='say "hi" ] \\ there'></p>`)
    assert.equal(await find(<any data-label={'say "hi" ] \\ there'} />), true)
  })
})

describe('numbers', () => {
  test('numbers compare numerically: "3.0" matches 3', async () => {
    await html(`<b data-x="3.0"></b>`)
    assert.equal(await find(<any data-x={3} />), true)
    assert.equal(await find(<any data-x={within(2, 4)} />), true)
    assert.equal(await find(<any data-x={within(4, 5)} />), false)
  })

  test('within is inclusive', async () => {
    await html(`<b data-x="2"></b>`)
    assert.equal(await find(<any data-x={within(2, 4)} />), true)
  })

  for (const bad of ['', 'abc', '0x3', ' 3 ', '1e1', 'Infinity'])
    test(`"${bad}" is not a number`, async () => {
      await html(`<b data-x="${bad}"></b>`)
      assert.equal(await find(<any data-x={within(-1e9, 1e9)} />), false)
      assert.deepEqual(await findAll(pattern({ x: num }, ({ x }) => <any data-x={x} />)), [])
    })
})

describe('nesting', () => {
  test('children match descendants at any depth', async () => {
    await html(`<table><tr><td data-state="open"><span><b data-is-mine="true"></b></span></td></tr></table>`)
    assert.equal(await find(<any data-state="open"><any data-is-mine="true" /></any>), true)
    assert.equal(await find(<any data-state="init"><any data-is-mine="true" /></any>), false)
  })

  test('the outermost element is the match', async () => {
    await html(`<div id="a" data-state="open"><b data-m="1"></b><b data-m="1"></b></div>`)
    const p = <any data-state="open"><any data-m="1" /></any>
    assert.equal(await page.locator(`spec=${encodeURIComponent(JSON.stringify(p.node))}`).count(), 1)
    assert.equal(await page.locator(`spec=${encodeURIComponent(JSON.stringify(p.node))}`).getAttribute('id'), 'a')
  })
})

describe('variables', () => {
  test('findAll reads values back, typed', async () => {
    await html(`<b data-x="1" data-y="2"></b><b data-x="3" data-y="4"></b>`)
    assert.deepEqual(await findAll(cell), [{ x: 1, y: 2 }, { x: 3, y: 4 }])
    const named = pattern({ name: str }, ({ name }) => <any data-name={name} />)
    await html(`<b data-name="007"></b>`)
    assert.deepEqual(await findAll(named), [{ name: '007' }])
  })

  test('findAll returns distinct values', async () => {
    await html(`<b data-x="1" data-y="1"></b><i data-x="1" data-y="1"></i>`)
    assert.deepEqual(await findAll(cell), [{ x: 1, y: 1 }])
  })

  test('the same variable in two places must have the same value', async () => {
    const same = and(cell, pattern({ x: num }, ({ x }) => <any data-other={x} />))
    await html(`<b data-x="1" data-y="0" data-other="1"></b><b data-x="2" data-y="0" data-other="9"></b>`)
    assert.deepEqual(await findAll(same), [{ x: 1, y: 0 }])
  })

  test('variables can be read from nested elements', async () => {
    const row = pattern({ r: num, x: num }, ({ r, x }) => <tr data-row={r}><td data-x={x} /></tr>)
    await html(`<table><tr data-row="0"><td data-x="5"></td><td data-x="6"></td></tr></table>`)
    assert.deepEqual(await findAll(row), [{ r: 0, x: 5 }, { r: 0, x: 6 }])
  })

  test('using a variable in an expression is an error at definition', () => {
    assert.throws(() => pattern({ x: num }, ({ x }) => <any data-x={within(x - 1, x + 1)} />), /used in an expression/)
  })

  test('declaring a variable that is never used is an error at definition', () => {
    assert.throws(() => pattern({ x: num, y: num }, ({ x }) => <any data-x={x} />), /never used/)
  })
})

describe('click', () => {
  test('needs exactly one match', async () => {
    await html(`<button data-x="1" data-y="1"></button><button data-x="1" data-y="1"></button>`)
    await assert.rejects(perform(click(cell({ x: 1, y: 1 }))), (e) => e instanceof Failure && /found 2/.test(e.message))
    await assert.rejects(perform(click(cell({ x: 9, y: 9 }))), (e) => e instanceof Failure && /found 0/.test(e.message))
  })

  test('waits for delayed DOM updates to settle', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="setTimeout(() => this.dataset.state = 'open', 50)"></button>`)
    await perform(click(cell({ x: 0, y: 0 })))
    assert.equal(await find(and(cell({ x: 0, y: 0 }), open)), true)
  })

  test('waits for timers the action starts, however long the DOM is quiet meanwhile', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="setTimeout(() => setTimeout(() => this.dataset.state = 'open', 200), 200)"></button>`)
    await perform(click(cell({ x: 0, y: 0 })))
    assert.equal(await find(and(cell({ x: 0, y: 0 }), open)), true)
  })

  test('waits for requests the action starts', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="fetch('data:,open').then((r) => r.text()).then((t) => this.dataset.state = t)"></button>`)
    await perform(click(cell({ x: 0, y: 0 })))
    assert.equal(await find(and(cell({ x: 0, y: 0 }), open)), true)
  })

  test('long timers are not part of the reaction, so they do not hold it up', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="this.dataset.state = 'open'; setTimeout(() => this.remove(), 3000)"></button>`)
    const t = performance.now()
    await perform(click(cell({ x: 0, y: 0 })))
    assert.ok(performance.now() - t < 1000)
    assert.equal(await find(and(cell({ x: 0, y: 0 }), open)), true)
  })

  test('a page that never settles fails the action', async () => {
    await html(`<button data-x="0" data-y="0" onclick="setInterval(() => this.dataset.n = Math.random(), 10)"></button>`)
    await assert.rejects(perform(click(cell({ x: 0, y: 0 }))), (e) => e instanceof Failure && /didn't settle.*kept changing/.test(e.message))
  })

  test('a pattern with free variables is an error when the command is built', () => {
    assert.throws(() => click(cell), /free variables/)
  })
})

describe('rightClick', () => {
  test('fires contextmenu, not click', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="this.dataset.state = 'open'"
      oncontextmenu="event.preventDefault(); this.dataset.state = 'flagged'"></button>`)
    await perform(rightClick(cell({ x: 0, y: 0 })))
    assert.equal(await find(and(cell({ x: 0, y: 0 }), <any data-state="flagged" />)), true)
  })

  test('needs exactly one match', async () => {
    await html(``)
    await assert.rejects(perform(rightClick(cell({ x: 0, y: 0 }))), (e) => e instanceof Failure && /rightClick: .*found 0/.test(e.message))
  })
})

describe('hover', () => {
  test('moves the mouse over the element, and off the last one', async () => {
    await html(`<b data-x="0" data-y="0">a</b><b data-x="1" data-y="0">b</b>`)
    for (const x of [0, 1]) {
      await perform(hover(cell({ x, y: 0 })))
      assert.deepEqual(await page.locator('b:hover').evaluateAll((els) => els.map((el: any) => el.dataset.x)), [String(x)])
    }
  })

  test('needs exactly one match', async () => {
    await html(``)
    await assert.rejects(perform(hover(cell({ x: 0, y: 0 }))), (e) => e instanceof Failure && /hover: .*found 0/.test(e.message))
  })
})

describe('keypress', () => {
  test('presses the key, without focusing or clicking anything', async () => {
    await html(`<button onclick="document.body.dataset.clicked = ''"></button>
      <script>onkeydown = (e) => { document.body.dataset.state = e.key + ' ' + e.target.tagName }</script>`)
    for (const [key, name] of [['space', ' '], ['up', 'ArrowUp'], ['enter', 'Enter']] as const) {
      await perform(keypress(key))
      assert.equal(await page.locator('body').getAttribute('data-state'), `${name} BODY`)
    }
    assert.equal(await find(<body data-clicked />), false)
  })

  test('waits for a delayed update', async () => {
    await html(`<script>onkeydown = () => setTimeout(() => (document.body.dataset.state = 'open'), 200)</script>`)
    await perform(keypress('escape'))
    assert.equal(await find(open), true)
  })
})

describe('conditions', () => {
  test('some / none', async () => {
    await html(`<b data-x="1" data-y="1" data-state="open"></b>`)
    await perform(check(some(open)), check(none(<any data-state="init" />)))
    await assert.rejects(perform(check(none(open))), Failure)
  })

  test('an assert failure points at its spec line', async () => {
    await html(``)
    const cmd = check(some(open))
    await assert.rejects(perform(cmd), (e) => e instanceof Failure && e.where?.file === 'test/engine.test.tsx' && e.where.code === 'const cmd = check(some(open))')
  })

  test('forAll and when read the page when they are reached, not when built', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init" onclick="this.dataset.state = 'open'"></button>
      <b data-x="1" data-y="0" data-state="init"></b>`)
    const seen: unknown[] = []
    await perform(
      click(cell({ x: 0, y: 0 })),
      forAll(and(cell, open), (o) => when(some(cell(o)), (seen.push(o), []))),
    )
    assert.deepEqual(seen, [{ x: 0, y: 0 }])
  })

  test('a failure inside forAll names the binding', async () => {
    await html(`<b data-x="0" data-y="0" data-state="open" data-z="1"></b><b data-x="1" data-y="0" data-state="open"></b>`)
    await assert.rejects(
      perform(forAll(and(cell, open), (o) => check(some(and(cell(o), <any data-z="1" />))))),
      (e) => e instanceof Failure && JSON.stringify(e.trail) === JSON.stringify([{ name: 'forAll <any data-x={x} data-y={y} data-state="open" />', c: { x: 1, y: 0 } }]),
    )
  })
})

describe('pre', () => {
  const ok = <any data-ok="yes" />

  test('only picks values whose leading assumes hold', async () => {
    await html(`<b data-x="1" data-y="0"></b><b data-x="2" data-y="0" data-ok="yes"></b><b data-x="3" data-y="0"></b>`)
    const b = pre(cell, (c) => [assume(some(and(cell(c), ok))), check(some(and(cell(c), ok)))])
    for (let i = 0; i < 10; i++) await start(b)
  })

  test('skips with a reason when nothing matches', async () => {
    await html(``)
    await assert.rejects(start(pre(cell, () => [])), (e) => e instanceof Skip && /nothing on the page matches/.test(e.message))
  })

  test('skips with the failing assume when no value passes', async () => {
    await html(`<b data-x="1" data-y="0"></b>`)
    await assert.rejects(start(pre(cell, (c) => [assume(some(and(cell(c), ok)))])), (e) => e instanceof Skip && /passes its `where`.*engine\.test\.tsx/.test(e.message))
  })

  test('an assume after another command is an error', async () => {
    await html(`<b data-x="1" data-y="0"></b>`)
    const b = pre(cell, (c) => [check(some(cell(c))), assume(some(cell(c)))])
    await assert.rejects(start(b), (e) => e instanceof Failure && /only allowed at the start/.test(e.message))
  })

  test('an assume inside when is an error', async () => {
    await html(`<b data-x="1" data-y="0"></b>`)
    const b = pre(cell, (c) => [when(some(cell(c)), assume(some(cell(c))))])
    await assert.rejects(start(b), (e) => e instanceof Failure && /only allowed at the start/.test(e.message))
  })

  test('a leading call with given values is part of the guard', async () => {
    await html(`<b data-x="1" data-y="0" data-state="init"></b><b data-x="2" data-y="0" data-state="open"></b>`)
    const child = pre(and(cell, open), () => [])
    const parent = pre(cell, (c) => [child(c), check(some(and(cell(c), open)))])
    for (let i = 0; i < 10; i++) await start(parent)
  })

  test('a later call re-checks its guard, and not holding after an action fails the parent', async () => {
    await html(`<button data-x="1" data-y="0" data-state="init" onclick="this.dataset.state = 'flagged'"></button>`)
    const child = pre(and(cell, open), () => [])
    const parent = pre(cell, (c) => [click(cell(c)), child(c)])
    await assert.rejects(start(parent), (e) => e instanceof Failure && /the `where` of .* doesn't hold/.test(e.message))
  })
})

// type-level only: never runs
if (false as boolean) {
  const around = ({ x, y }: { x: number; y: number }) => <any data-x={within(x - 1, x + 1)} data-y={y} />
  // @ts-expect-error a computed pattern is a plain function, not a pattern
  some(around)
  // @ts-expect-error every variable must be given when filling a pattern
  some(cell({ x: 1 }))
  // @ts-expect-error a behaviour's body is built synchronously, not awaited
  pre(cell, async () => [])
}
