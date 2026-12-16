import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { chromium, selectors, type Browser, type Page } from 'playwright'
import { compile } from '../src/lang/compile.ts'
import { ENGINE, Failure, Skip, Violation, newRun, setPage, start } from '../src/runtime.ts'

const HEADER = `
enum State { init, open, flagged }

pattern cell(x: nat, y: nat, state: State, mine: bool) is
  <any data-x={x} data-y={y} data-state={state} data-is-mine={mine} />

pattern around(x: nat, y: nat, state: State, mine: bool) is
  <any data-x={(x - 1)..=(x + 1)} data-y={(y - 1)..=(y + 1)} data-state={state} data-is-mine={mine} />
`

const fails = (body: string, message: RegExp) => assert.throws(() => compile(HEADER + body), message)

describe('compile errors', () => {
  test('every parameter needs an argument', () =>
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, _)) {}`, /takes 4 arguments, got 3/))

  test('a label is required unless the argument is _ or a same-named variable', () => {
    fails(`behaviour b(a: nat, y: nat) where some(cell(a, y, _, _)) {}`, /argument 1 of cell.* needs its label: x:/)
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, .open, _)) {}`, /argument 3 .* needs its label: state:/)
    assert.doesNotThrow(() => compile(HEADER + `behaviour b(a: nat, y: nat) where some(cell(x: a, y, state: .open, _)) {}`))
  })

  test('a label must name its parameter', () =>
    fails(`behaviour b(x: nat, y: nat) where some(cell(y: x, x: y, _, _)) {}`, /is `x`, but it's labelled `y`/))

  test('reusing a name is an error', () =>
    fails(
      `behaviour b(x: nat, y: nat) where some(cell(x, y, _, _)) {
        for cell(x, y, _, _) in all(cell(_, _, state: .open, _)) {}
      }`,
      /`x` is already defined/,
    ))

  test('unknown names', () => {
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, _, _)) { click cell(x: z, y, _, _) }`, /unknown name `z`/)
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, _, _)) { nope(x, y) }`, /unknown behaviour `nope`/)
    fails(`behaviour b(x: num) where some(cell(x, x, _, _)) {}`, /unknown type `num`/)
  })

  test('.case needs a known enum type', () => {
    fails(`behaviour b() where some(<any data-state={.open} />) {}`, /`\.open` needs a known enum type/)
    assert.doesNotThrow(() => compile(HEADER + `behaviour b() where some(<any data-state={State.open} />) {}`))
  })

  test('enum cases are checked', () =>
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, state: .closed, _)) {}`, /`State` has no case `closed`/))

  test('types are checked at calls', () =>
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, _, mine: 1)) {}`, /`mine` is a bool, got 1/))

  test('a string only takes strings, and only strings are strings', () => {
    const P = `pattern item(id: string) is <any data-id={id} />`
    fails(`${P} behaviour b() { click item(id: 1) }`, /`id` is a string, got 1/)
    fails(`${P} behaviour b() { click item(id: State.open) }`, /`id` is a string, got State\.open/)
    fails(`${P} behaviour b(x: nat) where some(<any data-x={x} />) { click item(id: x) }`, /`id` is a string/)
    fails(`behaviour b() { click cell(x: "1", _, _, _) }`, /`x` is a nat, got "1"/)
    fails(`pattern string is <any />`, /`string` is a reserved word/)
  })

  test('a variable as text', () => {
    const b = (literal: string) => `behaviour b(x: nat, y: nat) where some(cell(x, y, _, _)) { click ${literal} }`
    assert.doesNotThrow(() => compile(HEADER + b(`<p>{x}<b>{y}</b></p>`)))
    for (const mixed of [`<p>{x} left</p>`, `<p>{x}{y}</p>`, `<p>{x}{"a"}</p>`]) fails(b(mixed), /whole text of <p>, so it can't be mixed with other text/)
    fails(b(`<p>{x - 1}</p>`), /expected a pattern, a string or a variable in {...}, found "x"/)
    fails(b(`<p>{z}</p>`), /unknown name `z`/)
    fails(`pattern x is <b /> ` + b(`<p>{x}</p>`), /could be the variable or the pattern `x`/)
  })

  test('one some(...) has to read every parameter that comes from the page', () =>
    fails(`behaviour b(x: nat, y: nat) where some(<any data-x={x} />) and some(<any data-y={y} />) {}`, /needs a `where some\(...\)`.*\(x, y\)/))

  test('values can only be read back through patterns that use them directly', () =>
    fails(
      `behaviour b(x: nat, y: nat) where some(cell(x, y, _, _)) {
        for around(x: x1, y: y1, _, _) in all(cell(_, _, _, _)) {}
      }`,
      /`around` computes with its parameters/,
    ))

  test('reserved words can\'t be used as names', () => {
    for (const word of ['len', 'click', 'hover', 'drag', 'type', 'keypress', 'all', 'in', 'true', 'nat', '_']) {
      const reserved = new RegExp(`\`${word}\` is a reserved word`)
      fails(`pattern ${word} is <any />`, reserved)
      fails(`enum ${word} { a }`, reserved)
      fails(`behaviour ${word}() {}`, reserved)
      fails(`behaviour b(${word}: nat) where some(<any data-x={1} />) {}`, reserved)
    }
    fails(`behaviour b() { for cell(x: in, _, _, _) in all(cell(_, _, _, _)) {} }`, /found the reserved word `in`/)
    // these are the page's words, not the spec's
    assert.doesNotThrow(() => compile(`enum Side { right, all, none } behaviour b() { assert some(<any in="x" where data-side={Side.right} />) }`))
  })

  test('a variable and a pattern can have the same name', () =>
    assert.doesNotThrow(() =>
      compile(`pattern mine is <any data-is-mine="true" />
        behaviour b(mine: nat) where some(<any data-x={mine} />) { assert some(mine & <any data-x={mine} />) }`),
    ))

  test('mistakes in what a literal contains', () => {
    fails(`pattern p is <a>{3}</a>`, /expected a pattern, a string or a variable in {...}, found "3"/)
    fails(`pattern p is <a>\n<b>text`, /<b> is never closed/)
    fails(`pattern p is <my-a></my-b>`, /expected <\/my-a>, found <\/my-b>/)
    fails(`behaviour b() { assert some(<a>{" "}</a>) }`, /can't be empty/)
  })

  test('& needs patterns that can match one element', () => {
    fails(`behaviour b() where some(<button /> & <div />) {}`, /can't be both <button> and <div>/)
    assert.doesNotThrow(() => compile(`behaviour b() where some(<button /> & <any /> & <button />) {}`))
    fails(`behaviour b() where some(<any /> & 3) {}`, /expected a pattern, found "3"/)
    fails(`behaviour b() where some(3 & <any />) {}`, /expected a pattern before &/)
    fails(`behaviour b(x: nat) where some(<any data-x={x} />) and some(<any /> & x) {}`, /expected a pattern, got/)
    fails(`pattern p is 3`, /expected a pattern, found "3"/)
  })

  test('an attribute can only be written once in a literal', () =>
    fails(`behaviour b() where some(<any data-s="a" data-s="b" />) {}`, /`data-s` is written twice/))

  test('there is no spread', () => fails(`pattern p is <any ...cell(_, _, _, _) />`, /expected an attribute name, found "\.\."/))

  test('there are no comments', () => {
    for (const src of ['// why\nenum A { a }', 'enum A { a } // why', 'enum A { a /* why */ }', 'pattern p is <a // why\n/>', 'pattern p is <a>{/* why */}</a>'])
      assert.throws(() => compile(src), /there are no comments/, src)
  })

  test('mistakes in ranges', () => {
    const x = (value: string) => `behaviour b() { assert some(<any data-x={${value}} />) }`
    fails(x('1..'), /expected a value, found "}"/)
    fails(x('..4'), /expected a value, found "\.\."/)
    fails(x('1..2..3'), /expected "}", found "\.\."/)
    fails(x('1..true'), /a range needs numbers, got true/)
    fails(x('(1..2)..3'), /a range needs numbers, got a range/)
    fails(x('(1..2) + 3'), /arithmetic needs numbers, got a range/)
    fails(`behaviour b() { assert some(cell(x: 1..2, _, _, _)) }`, /`x` is a nat, got a range/)
    fails(`behaviour b() { assert some(1..2 & <any />) }`, /expected a pattern before &/)
    fails(`behaviour b() { assert some(1..2) }`, /expected a pattern, got a range/)
  })

  test('type needs a text (a string or a variable) and a target', () => {
    assert.doesNotThrow(() => compile(HEADER + `behaviour b() { type "a" <input type="text" /> type "" cell(_, _, _, _) }`))
    fails(`behaviour b() { type <input /> }`, /expected the text to type \(a string or a variable\), e\.g\. type "hello" <input \/>, found "<"/)
    fails(`behaviour b() { type 1 <input /> }`, /expected the text to type/)
    const P = `pattern item(id: string) is <any data-id={id} /> behaviour b(id: string) where some(item(id))`
    assert.doesNotThrow(() => compile(HEADER + `${P} { type id <input /> type id (<input /> & <any name="q" />) type id item(id) }`))
    fails(`${P} { type nope <input /> }`, /unknown name `nope`/)
    fails(`${P} { type where <input /> }`, /expected the text to type .*found "where"/)
    assert.doesNotThrow(() => compile(`behaviour b(x: nat) where some(<any data-x={x} />) { type x <input /> }`))
    fails(`behaviour b(x: bool) { type x <input /> }`, /type needs a string or a nat, got false/)
    fails(`enum E { on, off } behaviour b(e: E) { type e <input /> }`, /type needs a string or a nat, got E\.on/)
    fails(`pattern field is <input /> behaviour b() { type field <input /> }`, /type needs a string or a nat, got a pattern/)
    fails(`behaviour b() { type "a" }`, /expected a value, found "}"/)
    fails(`behaviour b() { type "a" "b" }`, /expected a pattern, got "b"/)
  })

  test('drag needs two patterns', () => {
    assert.doesNotThrow(() => compile(HEADER + `behaviour b() { drag cell(_, _, _, _) & <b /> to <p /> & <any id="a" /> }`))
    // `to` is only special here, so it can still be a name
    assert.doesNotThrow(() => compile(`pattern to is <p /> pattern at(x: nat) is <any data-x={x} />
      behaviour b(to: nat) where some(at(x: to)) { drag to to at(x: to) }`))
    fails(`behaviour b() { drag <b /> }`, /expected "to", found "}"/)
    fails(`behaviour b() { drag <b /> <p /> }`, /expected "to", found "<"/)
    fails(`behaviour b() { drag <b /> to }`, /expected a value, found "}"/)
    fails(`behaviour b() { drag "a" to <p /> }`, /expected a pattern, got "a"/)
    fails(`behaviour b() { drag <b /> to 3 }`, /expected a pattern, got 3/)
  })

  test('keypress needs a known key, and has no target', () => {
    assert.doesNotThrow(() => compile(`behaviour b() { keypress .space keypress .right }`))
    fails(`behaviour b() { keypress .spcae }`, /unknown key `\.spcae`: the keys are \.space, \.enter/)
    fails(`behaviour b() { keypress .toString }`, /unknown key/)
    fails(`behaviour b() { keypress }`, /expected a key, e\.g\. \.space, found "}"/)
    fails(`behaviour b() { keypress :space }`, /expected a key, e\.g\. \.space, found ":"/)
    fails(`behaviour b() { keypress .space <button /> }`, /expected a statement, found "<"/)
    fails(`behaviour b() { keypress .space cell(_, _, _, _) }`, /`cell` is a pattern/)
  })

  test('an invariant can\'t act on the page', () => {
    for (const action of ['hover <button />', 'drag <b /> to <p />', 'type "a" <input />', 'keypress .space'])
      fails(`behaviour b() {} invariant i(x: nat) where some(<any data-x={x} />) { ${action} }`, /can only contain `assert`/)
    const inv = (body: string) => `invariant i(s: State) where some(<any data-s={s} />) { ${body} }`
    const loop = `for cell(x, _, _, _) in all(cell(_, _, _, _))`
    assert.doesNotThrow(() => compile(HEADER + inv(`match s { .init { ${loop} { assert some(cell(x, _, _, _)) } } .open {} .flagged {} }`)))
    // nested ones too
    fails(inv(`${loop} { click cell(x, _, _, _) }`), /can only contain `assert`, `for` and `match`/)
    fails(inv(`match s { .init {} .open { keypress .space } .flagged {} }`), /can only contain `assert`, `for` and `match`/)
    fails(inv(`pick cell(x, _, _, _) in all(cell(_, _, _, _))`), /can't `pick` one match at random: use `for`/)
  })

  test('syntax errors give a line', () => assert.throws(() => compile('pattern p is <any', 'f.spec'), /^Error: f\.spec:1:/))
})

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
const cellHtml = (x: number | string, y: number | string, state: string, mine: string) =>
  `<b data-x="${x}" data-y="${y}" data-state="${state}" data-is-mine="${mine}">.</b>`

// runs `assert some(...)` / `assert none(...)` lines in a behaviour with no parameters
const check = async (asserts: string) => {
  const { b } = compile(HEADER + `behaviour b() { ${asserts} }`)
  return start(b).then(
    () => true,
    (e) => {
      if (e instanceof Failure) return false
      throw e
    },
  )
}

describe('types on the page', () => {
  test('nat rejects negative and fractional values, accepts "3.0"', async () => {
    await html(cellHtml(-1, 0, 'init', 'false') + cellHtml(1.5, 0, 'init', 'false') + cellHtml('3.0', 0, 'init', 'false'))
    // the only cell with a valid nat x is x = 3, so asserting x is 3 always passes
    const { c } = compile(HEADER + `behaviour c(x: nat, y: nat) where some(cell(x, y, _, _)) { assert some(cell(x: 3, y, _, _)) }`)
    for (let i = 0; i < 10; i++) await start(c)
  })

  test('_ needs the attribute present and valid', async () => {
    await html(`<b data-x="0" data-y="0" data-state="init"></b>`)
    assert.equal(await check(`assert some(cell(x: 0, y: 0, _, _))`), false)
    await html(cellHtml(0, 0, 'init', 'maybe'))
    assert.equal(await check(`assert some(cell(x: 0, y: 0, _, _))`), false)
    await html(cellHtml(0, 0, 'exploded', 'false'))
    assert.equal(await check(`assert some(cell(x: 0, y: 0, _, _))`), false)
    await html(cellHtml(0, 0, 'open', 'true'))
    assert.equal(await check(`assert some(cell(x: 0, y: 0, _, _))`), true)
    assert.equal(await check(`assert some(cell(x: 0, y: 0, state: .open, mine: true))`), true)
    assert.equal(await check(`assert some(cell(x: 0, y: 0, state: .init, _))`), false)
  })
})

describe('ranges', () => {
  const matches = (range: string) => check(`assert some(<any data-x={${range}} />)`)

  test('.. leaves out its end, ..= includes it', async () => {
    await html(`<b data-x="4"></b>`)
    assert.equal(await matches('0..4'), false)
    assert.equal(await matches('0..5'), true)
    assert.equal(await matches('0..=4'), true)
    assert.equal(await matches('0..=3'), false)
    assert.equal(await matches('4..5'), true)
    assert.equal(await matches('5..9'), false)
  })

  test('are about numbers, not only integers', async () => {
    await html(`<b data-x="3.5"></b>`)
    assert.equal(await matches('0..4'), true)
    assert.equal(await matches('0..=3'), false)
    assert.equal(await matches('3.5..4'), true)
  })

  test('bind looser than arithmetic', async () => {
    await html(`<b data-x="-1"></b>`)
    assert.equal(await matches('1 - 2..=1 + 1'), true)
    assert.equal(await matches('-1..0'), true)
    assert.equal(await matches('-1 + 1..2 * 2'), false)
  })

  test('that are empty match nothing', async () => {
    await html(`<b data-x="3"></b>`)
    assert.equal(await matches('3..3'), false)
    assert.equal(await matches('4..0'), false)
    assert.equal(await matches('3..=3'), true)
  })

  test('can end in a parameter as it is, also in where', async () => {
    await html(`<b data-x="1" data-max="1"></b><b data-x="2" data-max="5"></b>`)
    const { b } = compile(`behaviour b(x: nat) where some(<any data-x={x} />) and some(<any data-max={x + 1..9} />) and none(<any data-x={0..x} />) {
      assert some(<any data-x={x} data-max="1" />)
    }`)
    for (let i = 0; i < 10; i++) await start(b)
  })

  test('are shown in messages as they are written', async () => {
    await html('')
    for (const range of ['2..4', '2..=4'])
      await assert.rejects(start(compile(`behaviour b() { click <any data-x={${range}} /> }`).b), (e) => e instanceof Failure && e.message.includes(`<any data-x={${range}} />`))
  })
})

describe('literals', () => {
  test('text is the whole text of the element or of something inside it', async () => {
    const save = `assert some(<button>Save</button>)`
    for (const inside of ['Save', '\n  Save ', '<i></i>Save', '<b>Sa</b>ve', '<i>Save</i> (3)', 'Save <i>3</i>']) {
      await html(`<button>${inside}</button>`)
      assert.equal(await check(save), true, inside)
    }
    for (const inside of ['Save as', 'save', 'Unsaved', '']) {
      await html(`<button>${inside}</button>`)
      assert.equal(await check(save), false, inside)
    }
    await html(`<p>Don't   {panic}: it's // fine</p>`)
    assert.equal(await check(`assert some(<p>\n  Don't\n  {"{panic}"}</p>)`), false)
    assert.equal(await check(`assert some(<p>{"Don't {panic}: it's // fine"}</p>)`), true)
    await html(`<p>Don't panic: it's // fine</p>`)
    assert.equal(await check(`assert some(<p>Don't panic:\n it's // fine</p>) assert none(<p>Don't</p>)`), true)
  })

  test('an attribute with no value only has to be there', async () => {
    await html(`<button disabled>a</button><button aria-label="b">b</button>`)
    assert.equal(await check(`assert len(<button disabled />) == 1`), true)
    assert.equal(await check(`assert some(<button aria-label>b</button>)`), true)
    assert.equal(await check(`assert some(<button hidden />)`), false)
  })

  test('tags can be custom elements', async () => {
    await html(`<my-cell data-x="1"><x-b></x-b></my-cell>`)
    assert.equal(await check(`assert some(<my-cell data-x={1}><x-b /></my-cell>)`), true)
    assert.equal(await check(`assert some(<my-other />)`), false)
  })

  test('{p} nests a pattern', async () => {
    await html(`<div id="a"><p>${cellHtml(1, 2, 'open', 'false')}</p></div><div id="b">${cellHtml(3, 4, 'init', 'true')}</div>`)
    const { t } = compile(
      HEADER +
        `pattern opened is <any data-state="open" />
         pattern row(x: nat, y: nat) is <div>{cell(x, y, _, _) & opened}</div>
         behaviour t(x: nat, y: nat) where some(row(x, y)) {
           assert some(cell(x: 1, y: 2, _, _) & cell(x, y, _, _))
           assert some(<div id="a">{opened}</div>) and none(<div id="b">{opened}</div>)
           assert some(<div id="b">{cell(_, _, _, mine: true)}</div>)
         }`,
    )
    await start(t)
  })
})

describe('nat is checked while the spec runs', () => {
  const left = (body: string) =>
    compile(HEADER + `behaviour b(x: nat, y: nat) where some(cell(x, y, state: .init, _)) ${body}`).b
  const notNat = (e: unknown) => e instanceof Failure && /cell: `x` is a nat, got -1/.test(e.message) && e.where?.line === 9

  test('x - 1 is fine until it is negative', async () => {
    const b = () => left(`{ assert some(cell(x: x - 1, y, _, _)) }`)
    await html(cellHtml(0, 0, 'open', 'false') + cellHtml(1, 0, 'init', 'false'))
    await start(b())
    await html(cellHtml(0, 0, 'init', 'false'))
    await assert.rejects(start(b()), notNat)
  })

  test('everywhere a value can be used', async () => {
    await html(cellHtml(0, 0, 'init', 'false'))
    for (const body of [
      `and none(cell(x: x - 1, y, _, _)) {}`,
      `{ click cell(x: x - 1, y, _, _) }`,
      `{ for cell(x: a, _, _, _) in all(cell(x: x - 1, y, _, _)) {} }`,
      `{ for cell(x: a, _, _, _) in all(cell(_, _, _, _)) where none(cell(x: a - 1, y, _, _)) {} }`,
      `{ pick cell(x: a, _, _, _) in all(cell(x: x - 1, y, _, _)) }`,
      `{ pick cell(x: a, _, _, _) in all(cell(_, _, _, _)) where none(cell(x: a - 1, y, _, _)) }`,
    ])
      await assert.rejects(start(left(body)), notNat, body)
    const { b } = compile(
      HEADER + `behaviour cell_at(x: nat) where some(<any data-x={x} />) {} behaviour b(x: nat) where some(<any data-x={x} />) { cell_at(x: x - 1) }`,
    )
    await assert.rejects(start(b), (e) => e instanceof Failure && /`x` is a nat, got -1/.test(e.message))
  })

  test('only if it is reached', async () => {
    await html(cellHtml(0, 0, 'init', 'false'))
    // an earlier condition already rules the value out
    await start(left(`{ for cell(x: a, _, _, _) in all(cell(_, _, _, _)) where some(<any data-x={1..=9} />) and none(cell(x: a - 1, y, _, _)) {} }`))
    await assert.rejects(start(left(`and some(cell(x, y, state: .open, _)) and none(cell(x: x - 1, y, _, _)) {}`)), Skip)
  })

  test('in an invariant', async () => {
    await html(cellHtml(0, 0, 'init', 'false'))
    const { b, i } = compile(HEADER + `behaviour b() {} invariant i(x: nat) where some(<any data-x={x} />) { assert none(cell(x: x - 1, _, _, _)) }`)
    await assert.rejects(start(b, newRun([i])), (e) => e instanceof Violation && /got -1 on page load/.test(e.broken[0].failure.message))
  })
})

describe('&', () => {
  const ab = `
    pattern a is <any><span /></any>
    pattern b is a & <div><div /></div>
  `
  const matchesB = async (body: string) => {
    await html(body)
    const { t } = compile(ab + `behaviour t() { assert some(b) }`)
    return start(t).then(
      () => true,
      (e) => {
        if (e instanceof Failure) return false
        throw e
      },
    )
  }

  test('children of both sides are required, in any order', async () => {
    assert.equal(await matchesB(`<div><span></span><div></div></div>`), true)
    assert.equal(await matchesB(`<div><div></div><span></span></div>`), true)
    assert.equal(await matchesB(`<div><div></div></div>`), false)
    assert.equal(await matchesB(`<div><span></span></div>`), false)
  })

  test('the tag of either side is required', async () => {
    assert.equal(await matchesB(`<p><span></span><object><div></div></object></p>`), false)
  })

  test('an attribute on both sides has to satisfy both', async () => {
    await html(cellHtml(2, 0, 'init', 'false'))
    assert.equal(await check(`assert some(cell(_, _, state: .init, _) & <any data-x={1..=3} />)`), true)
    assert.equal(await check(`assert some(cell(_, _, state: .init, _) & <any data-x={3..=5} />)`), false)
    assert.equal(await check(`assert some(cell(_, _, state: .open, _) & <any data-state="init" />)`), false)
    assert.equal(await check(`assert some(<any data-state="init" /> & cell(_, _, state: .open, _))`), false)
  })

  test('parameters are read from the page through &', async () => {
    await html(cellHtml(2, 7, 'init', 'false') + `<b data-x="4" data-y="4"></b>`)
    const { t } = compile(
      HEADER +
        `pattern at(x: nat, y: nat) is <any data-x={x} /> & <any data-y={y} />
         behaviour t(x: nat, y: nat) where some(at(x, y) & cell(_, _, state: .init, _)) {
           assert some(cell(x: 2, y: 7, _, _) & at(x, y))
         }`,
    )
    for (let i = 0; i < 10; i++) await start(t)
  })
})

describe('behaviours', () => {
  test('where: picks values from the page; the rest of where filters them', async () => {
    await html(cellHtml(0, 0, 'init', 'true') + cellHtml(1, 0, 'init', 'false') + cellHtml(5, 5, 'init', 'false'))
    const { b } = compile(
      HEADER +
        `behaviour b(x: nat, y: nat)
          where some(cell(x, y, state: .init, _))
            and none(around(x, y, _, mine: true))
        { assert some(cell(x: 5, y: 5, _, _)) and some(cell(x, y: 5, _, _)) }`,
    )
    for (let i = 0; i < 10; i++) await start(b)
  })

  test('skipped when nothing passes where', async () => {
    await html(cellHtml(0, 0, 'open', 'false'))
    const { b } = compile(HEADER + `behaviour b(x: nat, y: nat) where some(cell(x, y, state: .init, _)) {}`)
    await assert.rejects(start(b), Skip)
  })

  test('for ... in reads values through another pattern', async () => {
    await html(cellHtml(0, 0, 'init', 'false') + cellHtml(1, 0, 'init', 'false') + cellHtml(1, 1, 'open', 'false') + cellHtml(9, 9, 'init', 'false'))
    const { b } = compile(
      HEADER +
        `behaviour b(x: nat, y: nat) where some(cell(x, y, state: .open, _)) {
          for cell(x: x1, y: y1, _, _) in all(around(x, y, state: .init, _)) {
            click cell(x: x1, y: y1, _, _)
          }
        }`,
    )
    await page.evaluate(() => {
      window.addEventListener('click', (e) => ((e.target as HTMLElement).dataset.state = 'open'))
    })
    await start(b)
    assert.equal(await page.locator('[data-state="init"]').count(), 1) // only (9, 9) is left
  })

  test('an element in the list that does not fit the pattern after for fails', async () => {
    await html(`<b data-x="0" data-y="0" data-state="open" data-is-mine="false"></b><b data-state="open" data-is-mine="false"></b>`)
    const { b } = compile(
      HEADER + `behaviour b() { for cell(x: x1, y: y1, _, _) in all(<any data-state="open" />) {} }`,
    )
    await assert.rejects(start(b), /doesn't fit/)
  })

  test('calling a behaviour passes values by label', async () => {
    await html(cellHtml(3, 4, 'init', 'false'))
    const { a } = compile(
      HEADER +
        `behaviour a(x: nat, y: nat) where some(cell(x, y, _, _)) { b(x: y, y: x) }
         behaviour b(x: nat, y: nat) where some(cell(x, y, _, _)) {}`,
    )
    // a picks (3, 4) and calls b with (4, 3): b's where fails, so the run is skipped
    await assert.rejects(start(a), Skip)
  })
})

describe('len', () => {
  test('counts the elements that match', async () => {
    await html(cellHtml(0, 0, 'init', 'false') + cellHtml(1, 0, 'init', 'true') + cellHtml(2, 0, 'open', 'false'))
    assert.equal(await check(`assert len(cell(_, _, state: .init, _)) == 2`), true)
    assert.equal(await check(`assert len(cell(_, _, state: .init, _)) == 1 + 2`), false)
    assert.equal(await check(`assert len(cell(_, _, state: .init, _)) == 2 * 1`), true)
    assert.equal(await check(`assert len(cell(_, _, state: .init, _)) == 8 - 2 * 3`), true) // `*` binds tighter
    assert.equal(await check(`assert len(cell(_, _, state: .init, _)) == (4 - 3) * 2`), true)
    assert.equal(await check(`assert len(cell(_, _, state: .flagged, _)) == 0`), true)
    assert.equal(await check(`assert len(cell(_, _, state: .open, _)) == len(cell(_, _, _, mine: true))`), true)
    assert.equal(await check(`assert len(cell(_, _, state: .init, _)) == len(cell(_, _, _, mine: true))`), false)
  })

  test('filters candidates in where', async () => {
    await html(cellHtml(0, 0, 'init', 'true') + cellHtml(1, 0, 'init', 'false') + cellHtml(5, 5, 'init', 'false'))
    const { b } = compile(
      HEADER +
        `behaviour b(x: nat, y: nat)
          where some(cell(x, y, _, _)) and len(around(x, y, _, _)) == 1
        { assert some(cell(x: 5, y, _, _)) and some(cell(x, y: 5, _, _)) }`,
    )
    for (let i = 0; i < 10; i++) await start(b)
  })

  test('mistakes', () => {
    fails(`behaviour b() where len(cell(_, _, _, _)) {}`, /expected "=="/)
    fails(`behaviour b() where len(3) == 3 {}`, /expected a pattern/)
    fails(`behaviour b() where len(cell(_, _, _, _)) == true {}`, /can only be compared to a number/)
  })
})

describe('comparing values', () => {
  const ok = (cond: string) => check(`assert ${cond}`)

  test('of each type', async () => {
    await html('')
    for (const cond of ['true == true', 'true != false', '"a" == "a"', '"a" != "b"', '1 + 2 == 3', '2 - 3 == -1', '1 != 2', 'State.open == State.open', 'State.open != .init', '.init != State.open'])
      assert.equal(await ok(cond), true, cond)
    for (const cond of ['true == false', 'true != true', '"a" == "A"', '"a" != "a"', '1 == 2', '1 != 1', 'State.open == .init', 'State.open != .open'])
      assert.equal(await ok(cond), false, cond)
    assert.equal(await ok('1 == 1 and none(<b />) and 1 != 1'), false)
  })

  test('filters in where, and in the where of a for', async () => {
    await html(cellHtml(1, 1, 'init', 'false') + cellHtml(1, 2, 'init', 'false') + cellHtml(2, 1, 'open', 'true'))
    const { b } = compile(
      HEADER +
        `behaviour b(x: nat, y: nat, state: State) where some(cell(x, y, state, _)) and x != y and state == .init {
          assert some(cell(x: 1, y: 2, _, _)) and x == 1 and y == 2
          for cell(x: x1, y: y1, _, mine) in all(cell(_, _, _, _)) where x1 == y1 + 1 { assert mine == true }
        }`,
    )
    for (let i = 0; i < 10; i++) await start(b)
  })

  test('filters generated values', async () => {
    await html('')
    const { b } = compile(`behaviour b(x: bool, y: bool) where x != y { assert x != y }`)
    const outcomes = await Promise.all(Array.from({ length: 40 }, () => start(b).then(() => 'ok', (e) => (e instanceof Skip ? 'skip' : 'fail'))))
    assert.deepEqual([...new Set(outcomes)].sort(), ['ok', 'skip'])
  })

  test('in an invariant, for every value a for reads', async () => {
    const { i, b } = compile(
      HEADER +
        `invariant i() { for cell(_, _, state, mine) in all(cell(_, _, _, _)) { match state { .init { assert mine == false } .open { assert mine != false } .flagged {} } } }
         behaviour b() {}`,
    )
    await html(cellHtml(0, 0, 'init', 'false') + cellHtml(1, 0, 'open', 'true'))
    await start(b, newRun([i]))
    await html(cellHtml(0, 0, 'init', 'false') + cellHtml(1, 0, 'open', 'false'))
    await assert.rejects(start(b, newRun([i])), (e) => e instanceof Violation && /assert failed on page load/.test(e.broken[0].failure.message))
  })

  test('mistakes', () => {
    const mistake = (cond: string, message: RegExp) => fails(`enum Other { open } behaviour b() { assert ${cond} }`, message)
    mistake('1 == "1"', /can't compare different types: number and string/)
    mistake('true != 1', /can't compare different types: bool and number/)
    mistake('State.open == Other.open', /can't compare different types: State and Other/)
    mistake('State.open == .closed', /`State` has no case `closed`/)
    mistake('.open == .open', /needs a known enum type/)
    mistake('1 == _', /`_` can only be a pattern argument/)
    mistake('cell(_, _, _, _) == cell(_, _, _, _)', /only values can be compared, got a pattern/)
    mistake('z == 1', /unknown name `z`/)
    mistake('cell(_, _, _, _)', /expected some\(\.\.\.\), none.* or a comparison.*, found "cell"/)
    mistake('', /expected some\(\.\.\.\), none.* or a comparison.*, found "}"/)
    mistake('len(<b />) != 1', /expected "=="/)
  })
})

describe('pick', () => {
  const OPEN_ON_CLICK = () => window.addEventListener('click', (e) => ((e.target as HTMLElement).dataset.state = 'open'))

  test('reads the page when reached, filters with where, and names one match for the rest of the block', async () => {
    const { b } = compile(
      HEADER +
        `behaviour b(x: nat, y: nat) where some(cell(x, y, state: .init, mine: false)) {
          click cell(x, y, _, _)
          pick cell(x: i, y: j, _, _) in all(cell(_, _, state: .open, _))
            where none(around(x: i, y: j, _, mine: true))
          assert some(cell(x: i, y: j, _, _) & cell(x: 5, y: 5, _, _))
          click cell(x: i, y: j, _, _)
          assert some(cell(x: i, y: j, state: .open, _))
        }`,
    )
    for (let n = 0; n < 5; n++) {
      // (5, 5) is only open after the click; (0, 0) is open all along but next to a mine
      await html(cellHtml(0, 0, 'open', 'false') + cellHtml(1, 0, 'init', 'true') + cellHtml(5, 5, 'init', 'false'))
      await page.evaluate(OPEN_ON_CLICK)
      await start(b)
    }
  })

  test('skipped when there is nothing to pick', async () => {
    await html(cellHtml(0, 0, 'init', 'false'))
    const { b } = compile(HEADER + `behaviour b() { pick cell(x: i, y: j, _, _) in all(cell(_, _, state: .open, _)) }`)
    await assert.rejects(start(b), (e) => e instanceof Skip && /nothing to pick/.test(e.message))
  })

  test('a failure later in the block shows what was picked', async () => {
    await html(cellHtml(3, 4, 'open', 'false'))
    const { b } = compile(
      HEADER + `behaviour b() { pick cell(x: i, y: j, _, _) in all(cell(_, _, _, _)) assert none(cell(x: i, y: j, _, _)) }`,
    )
    await assert.rejects(start(b), (e) => e instanceof Failure && JSON.stringify(e.trail[1].c) === '{"i":3,"j":4}')
  })

  test('mistakes after it are compile errors', () => {
    const pick = `pick cell(x: i, y: j, _, _) in all(cell(_, _, _, _))`
    fails(`behaviour b() { ${pick} click cell(x: z, y: j, _, _) }`, /unknown name `z`/)
    fails(`behaviour b() { ${pick} ${pick} }`, /`i` is already defined/)
    fails(`behaviour b() { ${pick} where some(cell(x: z, y: j, _, _)) }`, /unknown name `z`/)
  })
})

describe('hover, type and keypress', () => {
  test('run from a spec, and invariants are checked after them', async () => {
    const { b, i } = compile(`behaviour b(x: nat) where some(<any data-x={x} />) { hover <any data-x={x} /> keypress .down assert some(<any data-s="moved" />) }
      invariant i(x: nat) where some(<any data-x={x} />) { assert none(<any data-bad />) }`)
    const app = (over: string, key: string) =>
      html(`<p data-x="1" onmouseenter="${over}">p</p><script>onkeydown = (e) => { const p = document.querySelector('p:hover'); ${key} }</script>`)
    const broken = (after: RegExp) => (e: unknown) => e instanceof Violation && after.test(e.broken[0].failure.message)
    await app('', `if (e.key === 'ArrowDown') p.dataset.s = 'moved'`)
    await start(b, newRun([i]))
    await page.mouse.move(-1, -1)
    await app(`this.dataset.bad = ''`, '')
    await assert.rejects(start(b, newRun([i])), broken(/after hover in/))
    await app('', `p.dataset.bad = ''`)
    await assert.rejects(start(b, newRun([i])), broken(/after keypress \.down in/))
  })

  test('invariants are checked once the whole text is typed', async () => {
    const { b, i } = compile(`behaviour b() { type "abc" <input /> }
      invariant i() { assert none(<any data-bad />) }`)
    const bad = (when: string) => html(`<input oninput="this.toggleAttribute('data-bad', ${when})">`)
    await bad(`this.value !== 'abc'`)
    await start(b, newRun([i]))
    await bad(`this.value === 'abc'`)
    await assert.rejects(start(b, newRun([i])), (e) => e instanceof Violation && /after type in b/.test(e.broken[0].failure.message))
  })
})

describe('inputs and match', () => {
  const IN = `enum Input { mouse, key } `
  const W = `where some(cell(x, y, _, _))`

  test('an enum no some(...) reads is an input, with every combination of cases', () => {
    const m = compile(HEADER + IN + `
      behaviour one(x: nat, y: nat, input: Input) ${W} {}
      behaviour two(a: Input, b: Input) {}
      behaviour read(x: nat, y: nat, state: State) where some(cell(x, y, state, _)) {}`)
    assert.deepEqual(m.one.cases, [{ input: 'mouse' }, { input: 'key' }])
    assert.equal(m.two.cases.length, 4)
    assert.deepEqual(m.read.cases, [{}])
  })

  test('any other type no some(...) reads is generated', () => {
    const m = compile(HEADER + IN + `
      behaviour mix(x: nat, y: nat, on: bool, input: Input, text: string, n: nat) ${W} and none(cell(x: n, y, _, _)) {}
      behaviour read(x: nat, y: nat) ${W} {}`)
    assert.deepEqual(m.mix.generated, [{ name: 'on', type: 'bool' }, { name: 'text', type: 'string' }, { name: 'n', type: 'nat' }])
    assert.deepEqual(m.mix.cases, [{ input: 'mouse' }, { input: 'key' }])
    assert.deepEqual(m.read.generated, [])
  })

  test('invariants have no inputs', () => {
    fails(`invariant i(text: string) {}`, /takes every parameter \(text\)/)
    fails(`${IN} invariant i(x: nat, y: nat, input: Input) ${W} {}`, /takes every parameter \(x, y, input\)/)
  })

  test('mistakes are compile errors, in every block', () => {
    const b = (body: string) => `${IN} behaviour b(x: nat, y: nat, input: Input) ${W} { ${body} }`
    fails(b(`match input { .mouse {} }`), /missing \.key/)
    fails(b(`match input { .mouse {} .key {} .key {} }`), /`\.key` twice/)
    fails(b(`match input { .mouse {} .touch {} }`), /no case `touch`/)
    fails(b(`match x { .mouse {} }`), /match needs an enum value/)
    fails(b(`match nope { .mouse {} }`), /unknown name `nope`/)
    fails(b(`match input { .mouse {} .key { click cell(x: z, y, _, _) } }`), /unknown name `z`/)
    fails(b(`match input { .mouse { pick cell(x: i, y: _, _, _) in all(cell(_, _, _, _)) } .key {} } click cell(x: i, y, _, _)`), /unknown name `i`/)
  })

  test('runs the block for the case, also on a value read from the page', async () => {
    const { b, each } = compile(HEADER + IN + `
      behaviour b(input: Input) { match input { .mouse { assert some(<i />) } .key { assert none(<i />) } } }
      behaviour each() {
        for cell(_, _, state: s, _) in all(cell(_, _, _, _)) {
          match s { .init {} .open { assert some(<i />) } .flagged { assert none(<i />) } }
        }
      }`)
    await html(`<i></i><p data-x="0" data-y="0" data-state="open" data-is-mine="false"></p>`)
    await start(b, newRun(), { input: 'mouse' })
    await assert.rejects(start(b, newRun(), { input: 'key' }), Failure)
    await start(each)
    await html(`<i></i><p data-x="0" data-y="0" data-state="flagged" data-is-mine="false"></p>`)
    await assert.rejects(start(each), Failure)
  })

  test('a call at the start of a block adds to the where', async () => {
    const { b } = compile(HEADER + IN + `
      behaviour opened(x: nat, y: nat) where some(cell(x, y, state: .open, _)) {}
      behaviour b(x: nat, y: nat, input: Input) ${W} { match input { .mouse { opened(x, y) } .key {} } }`)
    await html(`<p data-x="0" data-y="0" data-state="init" data-is-mine="false"></p>`)
    await assert.rejects(start(b, newRun(), { input: 'mouse' }), Skip)
    await start(b, newRun(), { input: 'key' })
  })
})
