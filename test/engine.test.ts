import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { chromium, selectors, type Browser, type Page } from 'playwright'
import { compile } from '../src/lang/compile.ts'
import { ENGINE, Failure, Skip, Violation, findAll, newRun, setPage, start } from '../src/runtime.ts'

const HEADER = `
pattern cell(x: nat, y: nat) is <any data-x={x} data-y={y} />
pattern open is <any data-state="open" />
`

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

// runs statements in a behaviour with no parameters
const perform = (body: string) => start(compile(HEADER + `behaviour b() { ${body} }`).b)

const find = (pattern: string) =>
  perform(`assert some(${pattern})`).then(
    () => true,
    (e) => {
      if (e instanceof Failure) return false
      throw e
    },
  )

// the values a behaviour with these parameters can start with
const candidates = (params: string, pattern: string) =>
  findAll(compile(HEADER + `behaviour b(${params}) where some(${pattern}) {}`).b.node)

const failure = (message: RegExp) => (e: unknown) => e instanceof Failure && message.test(e.message)

describe('attributes', () => {
  beforeEach(() => html(`<table><tr><td data-x="1" data-y="2" data-state="open" class="extra"></td></tr></table>`))

  test('<any> matches any tag, extra attributes are ignored', async () => {
    assert.equal(await find(`<any data-state="open" />`), true)
    assert.equal(await find(`<td data-state="open" />`), true)
    assert.equal(await find(`<div data-state="open" />`), false)
  })

  test('a missing attribute or different value does not match', async () => {
    assert.equal(await find(`<any data-state="init" />`), false)
    assert.equal(await find(`<any data-flag="yes" />`), false)
  })

  test('&: one element must match every part', async () => {
    assert.equal(await find(`cell(x: 1, y: 2) & open`), true)
    assert.equal(await find(`cell(x: 1, y: 3) & open`), false)
  })

  test('string values with quotes and brackets are escaped', async () => {
    await html(`<p data-label='say "hi" ] \\ there'></p>`)
    assert.equal(await find(String.raw`<any data-label={"say \"hi\" ] \\ there"} />`), true)
  })
})

describe('numbers', () => {
  test('numbers compare numerically: "3.0" matches 3', async () => {
    await html(`<b data-x="3.0"></b>`)
    assert.equal(await find(`<any data-x={3} />`), true)
    assert.equal(await find(`<any data-x={2..=4} />`), true)
    assert.equal(await find(`<any data-x={4..=5} />`), false)
  })

  for (const bad of ['', 'abc', '0x3', ' 3 ', '1e1', 'Infinity'])
    test(`"${bad}" is not a number`, async () => {
      await html(`<b data-x="${bad}"></b>`)
      assert.equal(await find(`<any data-x={-1000000000..=1000000000} />`), false)
      assert.deepEqual(await candidates('x: nat', `<any data-x={x} />`), [])
    })
})

describe('nesting', () => {
  test('children match descendants at any depth', async () => {
    await html(`<table><tr><td data-state="open"><span><b data-is-mine="true"></b></span></td></tr></table>`)
    assert.equal(await find(`<any data-state="open"><any data-is-mine="true" /></any>`), true)
    assert.equal(await find(`<any data-state="init"><any data-is-mine="true" /></any>`), false)
  })

  test('the outermost element is the match', async () => {
    await html(`<div id="a" data-state="open"><b data-m="1"></b><b data-m="1"></b></div>`)
    const p = `<any data-state="open"><any data-m="1" /></any>`
    await perform(`assert len(${p}) == 1 and some(${p} & <any id="a" />)`)
    // the selector `click` and `hover` use
    const { node } = compile(`behaviour b() where some(${p}) {}`).b
    const target = page.locator(`spec=${encodeURIComponent(JSON.stringify(node))}`)
    assert.equal(await target.count(), 1)
    assert.equal(await target.getAttribute('id'), 'a')
  })
})

describe('reading values', () => {
  const XY = 'x: nat, y: nat'

  test('values are typed', async () => {
    await html(`<b data-x="1" data-y="2" data-on="true"></b><b data-x="3" data-y="4" data-on="false"></b>`)
    assert.deepEqual(await candidates(`${XY}, on: bool`, `cell(x, y) & <any data-on={on} />`), [{ x: 1, y: 2, on: true }, { x: 3, y: 4, on: false }])
  })

  test('a string is the value as it is, also when empty, but not when missing', async () => {
    await html(`<p data-id=" A 1"></p><p data-id=""></p><p data-id="3.0"></p><p></p>`)
    assert.deepEqual(await candidates('id: string', `<p data-id={id} />`), [{ id: ' A 1' }, { id: '' }, { id: '3.0' }])
  })

  test('a string read from the page finds its element again, whatever it contains', async () => {
    const spec = `
      pattern item(id: string, on: bool) is <p data-id={id} data-on={on} />
      behaviour b(id: string) where some(item(id, _)) {
        click item(id, on: false)
        assert some(item(id, on: true))
        for item(id: other, _) in all(item(_, _)) { assert some(item(id: other, _)) }
      }`
    for (const id of ['', 'in-progress', `"]\\ '`, 'a\nb', 'a\rb', 'a\fb', 'a\r1']) {
      await html(`<p data-on="false" onclick="this.dataset.on = true">item</p>`)
      await page.locator('p').evaluate((el, id) => el.setAttribute('data-id', id), id)
      await start(compile(spec).b)
    }
  })

  test('values are distinct', async () => {
    await html(`<b data-x="1" data-y="1"></b><i data-x="1" data-y="1"></i>`)
    assert.deepEqual(await candidates(XY, `cell(x, y)`), [{ x: 1, y: 1 }])
  })

  test('the same parameter in two places must have the same value', async () => {
    await html(`<b data-x="1" data-y="0" data-other="1"></b><b data-x="2" data-y="0" data-other="9"></b>`)
    assert.deepEqual(await candidates(XY, `cell(x, y) & <any data-other={x} />`), [{ x: 1, y: 0 }])
  })

  test('values can be read from nested elements', async () => {
    await html(`<table><tr data-row="0"><td data-x="5"></td><td data-x="6"></td></tr></table>`)
    assert.deepEqual(await candidates('r: nat, x: nat', `<tr data-row={r}><td data-x={x} /></tr>`), [{ r: 0, x: 5 }, { r: 0, x: 6 }])
  })
})

describe('click', () => {
  const CLICK = `click cell(x: 0, y: 0)`
  const OPENED = `assert some(cell(x: 0, y: 0) & open)`

  test('needs exactly one match', async () => {
    await html(`<button data-x="1" data-y="1"></button><button data-x="1" data-y="1"></button>`)
    await assert.rejects(perform(`click cell(x: 1, y: 1)`), failure(/found 2/))
    await assert.rejects(perform(`click cell(x: 9, y: 9)`), failure(/found 0/))
  })

  test('waits for delayed DOM updates to settle', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="setTimeout(() => this.dataset.state = 'open', 50)"></button>`)
    await perform(`${CLICK} ${OPENED}`)
  })

  test('waits for timers the action starts, however long the DOM is quiet meanwhile', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="setTimeout(() => setTimeout(() => this.dataset.state = 'open', 200), 200)"></button>`)
    await perform(`${CLICK} ${OPENED}`)
  })

  test('waits for requests the action starts', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="fetch('data:,open').then((r) => r.text()).then((t) => this.dataset.state = t)"></button>`)
    await perform(`${CLICK} ${OPENED}`)
  })

  test('long timers are not part of the reaction, so they do not hold it up', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="this.dataset.state = 'open'; setTimeout(() => this.remove(), 3000)"></button>`)
    const t = performance.now()
    await perform(`${CLICK} ${OPENED}`)
    assert.ok(performance.now() - t < 1000)
  })

  test('a page that never settles fails the action', async () => {
    await html(`<button data-x="0" data-y="0" onclick="setInterval(() => this.dataset.n = Math.random(), 10)"></button>`)
    await assert.rejects(perform(CLICK), failure(/didn't settle.*kept changing/))
  })
})

describe('right click', () => {
  test('fires contextmenu, not click', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init"
      onclick="this.dataset.state = 'open'"
      oncontextmenu="event.preventDefault(); this.dataset.state = 'flagged'"></button>`)
    await perform(`right click cell(x: 0, y: 0) assert some(cell(x: 0, y: 0) & <any data-state="flagged" />)`)
  })

  test('needs exactly one match', async () => {
    await html(``)
    await assert.rejects(perform(`right click cell(x: 0, y: 0)`), failure(/^right click: .*found 0/))
  })
})

describe('hover', () => {
  test('moves the mouse over the element, and off the last one', async () => {
    await html(`<b data-x="0" data-y="0">a</b><b data-x="1" data-y="0">b</b>`)
    for (const x of [0, 1]) {
      await perform(`hover cell(x: ${x}, y: 0)`)
      assert.deepEqual(await page.locator('b:hover').evaluateAll((els) => els.map((el: any) => el.dataset.x)), [String(x)])
    }
  })

  test('needs exactly one match', async () => {
    await html(``)
    await assert.rejects(perform(`hover cell(x: 0, y: 0)`), failure(/hover: .*found 0/))
  })
})

describe('drag', () => {
  const DRAG = `drag <i id="a" /> to <div id="q" />`
  const BOXES = `<style>div { height: 100px; border: 1px solid } i { display: block }</style>
    <div id="p"><i id="a" draggable="true">a</i><i id="b" draggable="true">b</i></div><div id="q"></div>`
  const DROPPED = `assert some(<div id="q"><i id="a" /></div>) assert some(<div id="p"><i id="b" /></div>)`
  const native = (drop: string) => html(`${BOXES}<script>
    var dragged
    ondragstart = (e) => (dragged = e.target)
    ondragover = (e) => e.preventDefault()
    ondrop = (e) => { e.preventDefault(); const to = e.target.closest('div'); ${drop} }</script>`)

  test('HTML drag and drop', async () => {
    await native(`to.append(dragged)`)
    await perform(`${DRAG} ${DROPPED}`)
  })

  test('pointer events, in an app that waits for the mouse to move before it starts', async () => {
    await html(`${BOXES.replaceAll('draggable="true"', '')}<script>
      var dragged, moves
      onpointerdown = (e) => { e.preventDefault(); dragged = e.target; moves = 0 }
      onpointermove = () => moves++
      onpointerup = (e) => { if (moves > 2) e.target.closest('div').append(dragged) }</script>`)
    await perform(`${DRAG} ${DROPPED}`)
  })

  test('to where it already is', async () => {
    await native(`to.append(dragged)`)
    await perform(`drag <i id="a" /> to <div id="p" /> assert len(<div id="p"><i id="a" /></div>) == 1`)
  })

  test('waits for a delayed update', async () => {
    await native(`setTimeout(() => to.append(dragged), 200)`)
    await perform(`${DRAG} ${DROPPED}`)
  })

  test('needs exactly one match on both sides', async () => {
    await html(BOXES)
    await assert.rejects(perform(`drag <i /> to <div id="q" />`), failure(/^drag: .*found 2/))
    await assert.rejects(perform(`drag <i id="a" /> to <div />`), failure(/^drag to: .*found 2/))
    await assert.rejects(perform(`drag <i id="a" /> to <p />`), failure(/^drag to: .*found 0/))
  })

  test('invariants are checked after the drop, not during the drag', async () => {
    const { b, i } = compile(`behaviour b() { ${DRAG} } invariant i() { assert none(<any data-bad />) }`)
    await native(`delete document.body.dataset.bad`)
    await page.evaluate(`addEventListener('dragover', () => (document.body.dataset.bad = ''))`)
    await start(b, newRun([i]))
    await native(`document.body.dataset.bad = ''`)
    await assert.rejects(start(b, newRun([i])), (e) => e instanceof Violation && /after drag in b/.test(e.broken[0].failure.message))
  })
})

describe('type', () => {
  const value = () => page.locator('#a').evaluate((el: any) => el.value ?? el.textContent)

  test('replaces what is there, and "" clears it', async () => {
    for (const field of [
      '<input id="a" value="12">',
      '<input id="a" type="number" value="12">',
      '<input id="a" type="email" value="12">',
      '<textarea id="a">1\n2</textarea>',
      '<div id="a" contenteditable>12</div>',
    ]) {
      await html(field)
      await perform(`type "345" <any id="a" />`)
      assert.equal(await value(), '345', field)
      await perform(`type "" <any id="a" />`)
      assert.equal(await value(), '', field)
    }
  })

  test('presses a key for each character', async () => {
    await html(`<input onkeydown="document.body.dataset.keys = (document.body.dataset.keys ?? '') + event.key">`)
    await perform(`type "a B" <input /> assert some(<body data-keys="a B" />)`)
  })

  test('types the value of a variable: a parameter, or a name from a for or pick', async () => {
    const spec = (body: string) => compile(`
      pattern item(id: string) is <p data-id={id} />
      behaviour b(id: string) where some(item(id)) { ${body} }
      behaviour parent() { pick item(id: p) in all(item(_)) b(id: p) }`)
    const typed = (value: string) => `assert some(<body data-q={${value}} />)`
    for (const [body, name] of [
      [`type id <input /> ${typed('id')}`, 'b'],
      [`type id <input /> ${typed('id')}`, 'parent'],
      [`for item(id: i) in all(item(_)) { type i <input /> ${typed('i')} }`, 'b'],
      [`pick item(id: i) in all(item(_)) type i <input /> ${typed('i')}`, 'b'],
    ]) {
      await html(`<p data-id='a "B" 1'></p><p data-id=""></p><input value="old" oninput="document.body.dataset.q = this.value">`)
      await start(spec(body)[name])
    }
  })

  test('keeps the focus, so enter submits', async () => {
    await html(`<form onsubmit="event.preventDefault(); document.body.dataset.sent = this.q.value"><input name="q"></form>`)
    await perform(`type "hi" <input name="q" /> keypress .enter assert some(<body data-sent="hi" />)`)
  })

  test('waits for a debounced update', async () => {
    await html(`<input oninput="clearTimeout(window.t); window.t = setTimeout(() => (document.body.dataset.q = this.value), 300)">`)
    await perform(`type "hi" <input /> assert some(<body data-q="hi" />)`)
  })

  test('needs exactly one match', async () => {
    await html(``)
    await assert.rejects(perform(`type "a" <input />`), failure(/^type: .*found 0/))
    await html(`<input><input>`)
    await assert.rejects(perform(`type "a" <input />`), failure(/^type: .*found 2/))
  })

  test('needs something to type into', async () => {
    for (const el of ['<button id="a">b</button>', '<input id="a" type="checkbox">', '<input id="a" readonly>',
      '<input id="a" disabled>', '<fieldset disabled><input id="a"></fieldset>']) {
      await html(el)
      await assert.rejects(perform(`type "a" <any id="a" />`), failure(/^type: .*isn't something you can type into/), el)
    }
  })
})

describe('keypress', () => {
  test('presses the key, without focusing or clicking anything', async () => {
    await html(`<button onclick="document.body.dataset.clicked = ''"></button>
      <script>onkeydown = (e) => { document.body.dataset.state = e.key + ' ' + e.target.tagName }</script>`)
    for (const [key, name] of [['space', ' '], ['up', 'ArrowUp'], ['enter', 'Enter']]) {
      await perform(`keypress .${key}`)
      assert.equal(await page.locator('body').getAttribute('data-state'), `${name} BODY`)
    }
    assert.equal(await find(`<body data-clicked />`), false)
  })

  test('waits for a delayed update', async () => {
    await html(`<script>onkeydown = () => setTimeout(() => (document.body.dataset.state = 'open'), 200)</script>`)
    await perform(`keypress .escape assert some(open)`)
  })
})

describe('conditions', () => {
  test('some / none', async () => {
    await html(`<b data-x="1" data-y="1" data-state="open"></b>`)
    await perform(`assert some(open) assert none(<any data-state="init" />)`)
    await assert.rejects(perform(`assert none(open)`), Failure)
  })

  test('an assert failure points at its spec line', async () => {
    await html(``)
    const { b } = compile(`behaviour b() {\n  assert some(<p />)\n}`, 'f.spec')
    await assert.rejects(start(b), (e) => {
      assert.deepEqual((e as Failure).where, { file: 'f.spec', line: 2, code: 'assert some(<p />)' })
      return true
    })
  })

  test('for and its where read the page when they are reached', async () => {
    await html(`<button data-x="0" data-y="0" data-state="init" onclick="this.dataset.state = 'open'"></button>
      <b data-x="1" data-y="0" data-state="init"></b>`)
    // the block only fails if it's entered, which takes the click
    await assert.rejects(
      perform(`click cell(x: 0, y: 0) for cell(x: a, y: b) in all(open) where some(cell(x: a, y: b) & open) { assert none(cell(x: a, y: b)) }`),
      (e) => e instanceof Failure && JSON.stringify(e.trail.at(-1)!.c) === '{"a":0,"b":0}',
    )
  })

  test('a failure inside for names the values', async () => {
    await html(`<b data-x="0" data-y="0" data-state="open" data-z="1"></b><b data-x="1" data-y="0" data-state="open"></b>`)
    const { b } = compile(HEADER + `behaviour b() {
      for cell(x: a, y: b) in all(open) {
        assert some(cell(x: a, y: b) & <any data-z="1" />)
      }
    }`)
    await assert.rejects(start(b), (e) => {
      assert.deepEqual((e as Failure).trail, [{ name: 'b', c: {} }, { name: 'for cell(x: a, y: b) in all(open)', c: { a: 1, b: 0 } }])
      return true
    })
  })
})

describe('where', () => {
  const XY = `(x: nat, y: nat) where some(cell(x, y)`

  test('only picks values for which all of it holds', async () => {
    await html(`<b data-x="1" data-y="0"></b><b data-x="2" data-y="0" data-ok="yes"></b><b data-x="3" data-y="0"></b>`)
    const ok = `some(cell(x, y) & <any data-ok="yes" />)`
    const { b } = compile(HEADER + `behaviour b${XY}) and ${ok} { assert ${ok} }`)
    for (let i = 0; i < 10; i++) await start(b)
  })

  test('skips with a reason when nothing matches', async () => {
    await html(``)
    const { b } = compile(HEADER + `behaviour b${XY}) {}`)
    await assert.rejects(start(b), (e) => e instanceof Skip && /nothing on the page matches/.test(e.message))
  })

  test('skips with the condition that fails when no value passes', async () => {
    await html(`<b data-x="1" data-y="0"></b>`)
    const { b } = compile(HEADER + `behaviour b${XY})\n  and some(cell(x, y) & open) {}`, 'f.spec')
    await assert.rejects(start(b), (e) => e instanceof Skip && /passes its `where`, e\.g\. f\.spec:5: and some/.test(e.message))
  })

  test('a call at the start adds its where', async () => {
    await html(`<b data-x="1" data-y="0" data-state="init"></b><b data-x="2" data-y="0" data-state="open"></b>`)
    const { parent } = compile(HEADER + `behaviour child${XY} & open) {} behaviour parent${XY}) { child(x, y) assert some(cell(x, y) & open) }`)
    for (let i = 0; i < 10; i++) await start(parent)
  })

  test('a later call re-checks its where, and not holding after an action fails the parent', async () => {
    await html(`<button data-x="1" data-y="0" data-state="init" onclick="this.dataset.state = 'flagged'"></button>`)
    const { parent } = compile(HEADER + `behaviour child${XY} & open) {} behaviour parent${XY}) { click cell(x, y) child(x, y) }`)
    await assert.rejects(start(parent), failure(/the `where` of child doesn't hold/))
  })
})

describe('variables as text', () => {
  const ITEM = `pattern item(desc: string, done: bool) is <li><span>{desc}</span><any aria-checked={done} /></li>`
  const li = (desc: string, rest = '') =>
    `<li><span>${desc}</span><i aria-checked="false" onclick="this.setAttribute('aria-checked', true)">.</i>${rest}</li>`
  const read = (params: string, pattern: string) =>
    findAll(compile(`${ITEM} behaviour b(${params}) where some(${pattern}) {}`).b.node)
  const run = (src: string) => start(compile(`${ITEM} ${src}`).b)

  test('are the whole text of the element, with spaces squashed, and never empty', async () => {
    await html(li(' buy \n <b>oat</b>  milk ') + li('eggs') + li(' '))
    assert.deepEqual(await read('desc: string, done: bool', 'item(desc, done)'), [{ desc: 'buy oat milk', done: false }, { desc: 'eggs', done: false }])
  })

  test('find the element they were read from, and only that one', async () => {
    for (const desc of ['milk', ' a \n b ', '"]\\ &lt;i>', '3.0']) {
      await html(li(desc) + li(`<b>${desc}</b> (3)`))
      await run(`behaviour b() {
        for item(desc: d, _) in all(item(_, _)) { assert len(item(desc: d, _)) == 1 }
        pick item(desc: p, _) in all(item(_, done: false))
        assert some(item(desc: p, done: false))
      }`)
    }
  })

  test('work in where, for, pick, calls, and in a literal in a body', async () => {
    await html(li('milk') + li('eggs'))
    await run(`
      behaviour known(desc: string) where some(item(desc, _)) { assert some(<span>{desc}</span>) and none(<i>{desc}</i>) }
      behaviour b(desc: string) where some(item(desc, done: false)) {
        for item(desc: d, _) in all(item(_, _)) { known(desc: d) }
        pick item(desc: p, _) in all(item(_, _)) where none(<b>{p}</b>)
        known(desc: p)
      }`)
  })

  test('convert to their type', async () => {
    await html(`<p>3</p><p> 04 </p><p>x</p><p>-1</p><p></p><p>true</p><p>on</p>`)
    assert.deepEqual(await read('n: nat', '<p>{n}</p>'), [{ n: 3 }, { n: 4 }])
    assert.deepEqual(await read('n: bool', '<p>{n}</p>'), [{ n: true }])
    assert.deepEqual(await findAll(compile(`enum E { on, off } behaviour b(e: E) where some(<p>{e}</p>) {}`).b.node), [{ e: 'on' }])
    await run(`pattern p(n: nat) is <p>{n}</p> behaviour b() { assert len(p(_)) == 2 and some(p(n: 4)) and none(p(n: 5)) }`)
  })

  test('have to agree with an attribute that has the same variable', async () => {
    await html(`<p data-d="a">a</p><p data-d="b">c</p><p data-d=" d ">d</p>`)
    assert.deepEqual(await read('d: string', '<p data-d={d}>{d}</p>'), [{ d: 'a' }, { d: ' d ' }])
  })

  test('reading fails when one element gives several', async () => {
    const any = '<li><any>{desc}</any></li>'
    await html('<li><p><b>milk</b></p><input type="checkbox"></li>')
    assert.deepEqual(await read('desc: string', any), [{ desc: 'milk' }])
    await html('<li><b>milk</b><button>x</button></li>')
    await assert.rejects(read('desc: string', any), failure(/`desc` could be "milk" or "x" in one element matching <li><any>{desc}<\/any><\/li>: make the pattern more specific/))
    assert.deepEqual(await read('desc: string', '<li><b>{desc}</b></li>'), [{ desc: 'milk' }])
    const p = `pattern p(desc: string) is ${any}`
    for (const body of ['for p(desc: d) in all(p(_)) {}', 'pick p(desc: d) in all(p(_))'])
      await assert.rejects(run(`${p} behaviour b() { ${body} }`), failure(/could be "milk" or "x"/))
    // searching isn't reading
    await run(`${p} behaviour b() { assert some(p(desc: "milk")) and some(p(_)) }`)
  })

  test('several are fine when an attribute tells them apart', async () => {
    await html('<ul><li data-id="1">a</li><li data-id="2">b</li></ul>')
    assert.deepEqual(await read('id: nat, d: string', '<ul><li data-id={id}>{d}</li></ul>'), [{ id: 1, d: 'a' }, { id: 2, d: 'b' }])
  })

  test('an invariant that reads several fails, not the behaviour', async () => {
    await html('<li><b>milk</b><button>x</button></li>')
    const { b, i } = compile(`behaviour b() {} invariant i(d: string) where some(<li><any>{d}</any></li>) { assert some(<li>{d}</li>) }`)
    await assert.rejects(start(b, newRun([i])), (e) => e instanceof Violation && /`d` could be .* on page load/.test(e.broken[0].failure.message) && e.broken[0].failure.where?.line === 1)
  })
})
