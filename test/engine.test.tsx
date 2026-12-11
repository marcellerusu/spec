import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { chromium, selectors, type Browser, type Page } from 'playwright'
import { and, click, find, findAll, num, pattern, pre, rightClick, str, within } from 'spec'
import { ENGINE, Failure, Skip, setPage } from '../src/runtime.ts'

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
    await assert.rejects(click(cell({ x: 1, y: 1 })), (e) => e instanceof Failure && /found 2/.test(e.message))
    await assert.rejects(click(cell({ x: 9, y: 9 })), (e) => e instanceof Failure && /found 0/.test(e.message))
  })

  test('waits for delayed DOM updates to settle', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="setTimeout(() => this.dataset.state = 'open', 50)"></button>`)
    await click(cell({ x: 0, y: 0 }))
    assert.equal(await find(and(cell({ x: 0, y: 0 }), open)), true)
  })
})

describe('rightClick', () => {
  test('fires contextmenu, not click', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="this.dataset.state = 'open'"
      oncontextmenu="event.preventDefault(); this.dataset.state = 'flagged'"></button>`)
    await rightClick(cell({ x: 0, y: 0 }))
    assert.equal(await find(and(cell({ x: 0, y: 0 }), <any data-state="flagged" />)), true)
  })

  test('needs exactly one match', async () => {
    await html(``)
    await assert.rejects(rightClick(cell({ x: 0, y: 0 })), (e) => e instanceof Failure && /rightClick: .*found 0/.test(e.message))
  })
})

describe('pre', () => {
  test('picks values from the page when not given', async () => {
    await html(`<b data-x="4" data-y="5" data-state="open"></b>`)
    let seen: unknown
    await pre(and(cell, open), async (c) => void (seen = c))()
    assert.deepEqual(seen, { x: 4, y: 5 })
  })

  test('skips when nothing matches', async () => {
    await html(``)
    await assert.rejects(pre(cell, async () => {})(), Skip)
  })

  test('a given value is re-checked, and a failed child assume skips the parent', async () => {
    await html(`<b data-x="1" data-y="1" data-state="init"></b>`)
    const child = pre(and(cell, open), async () => {})
    const parent = pre(cell, async (c) => child(c))
    await assert.rejects(parent(), Skip)
  })
})

// type-level only: never runs
if (false as boolean) {
  const around = ({ x, y }: { x: number; y: number }) => <any data-x={within(x - 1, x + 1)} data-y={y} />
  // @ts-expect-error a computed pattern is a plain function, not a pattern
  findAll(around)
  // @ts-expect-error every variable must be given when filling a pattern
  findAll(cell({ x: 1 }))
}
