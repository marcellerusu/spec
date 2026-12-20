// Runs small specs against small pages, in a real browser.

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { openRunner } from '../src/browser.ts'

const HEADER = `
enum State { init, open, flagged }
pattern cell(x: nat, y: nat, state: State, mine: bool) is
  <any data-x={x} data-y={y} data-state={state} data-is-mine={mine} />
pattern around(x: nat, y: nat, state: State, mine: bool) is
  <any data-x={(x - 1)..=(x + 1)} data-y={(y - 1)..=(y + 1)} data-state={state} data-is-mine={mine} />
`
const cell = (x: number | string, y: number | string, state: string, mine: string) =>
  `<b data-x="${x}" data-y="${y}" data-state="${state}" data-is-mine="${mine}">.</b>`

let runner: Awaited<ReturnType<typeof openRunner>>
before(async () => void (runner = await openRunner()))
after(() => runner.close())

const seed = () => Math.floor(Math.random() * 2 ** 31)
/** `walks` walks of one step each: one behaviour from a fresh app, one that hasn't run yet first. Not shrunk, so a failure has the values it had. */
const run = async (page: string, spec: string, walks = 1) =>
  (await runner.run(HEADER + spec, 'a.spec', `<!doctype html><body>${page}</body>`, { walks, steps: 1, seed: seed(), shrink: false })).results

/** The conditions that don't hold on the page. */
async function wrong(page: string, conds: string[]) {
  const results = await run(page, conds.map((cond, i) => `behaviour b${i}() { assert ${cond} }`).join('\n'), conds.length)
  return conds.filter((_, i) => !results[i].passed)
}
async function holds(page: string, { yes = [], no = [] }: { yes?: string[]; no?: string[] }) {
  assert.deepEqual(await wrong(page, [...yes, ...no]), no)
}

/** Every set of values a behaviour with these parameters can start with. */
async function reads(page: string, params: string, pattern: string) {
  const [r] = await run(page, `behaviour b(${params}) where some(${pattern}) { assert 1 == 2 }`, 60)
  return [...new Set(r.failures.map((f) => JSON.stringify(f.steps[0].values)))].sort().map((s) => JSON.parse(s))
}

/** Checks that the last behaviour in a spec always passes, never can happen, or always fails with a message. */
async function expect(outcome: 'pass' | 'never' | RegExp, page: string, spec: string, walks = 10) {
  const r = (await run(page, spec, walks)).at(-1)!
  if (outcome === 'pass') assert.deepEqual([r.failures, r.passed > 0], [[], true], spec)
  else if (outcome === 'never') assert.deepEqual([r.failures, r.passed], [[], 0], spec)
  else {
    assert.deepEqual([r.failures.length > 0, r.passed], [true, 0], spec)
    for (const f of r.failures) assert.match(f.message, outcome)
  }
  return r
}

describe('patterns', () => {
  test('tags and attributes', () =>
    holds(`<table><tr><td data-x="1" data-state="open" class="extra"></td></tr></table><p data-label='say "hi" ] \\ there'></p>
      <button disabled>a</button><my-cell><x-b></x-b></my-cell>`, {
      yes: ['some(<any data-state="open" />)', 'some(<td data-state="open" />)', String.raw`some(<any data-label={"say \"hi\" ] \\ there"} />)`,
        'len(<button disabled />) == 1', 'some(<my-cell><x-b /></my-cell>)'],
      no: ['some(<div data-state="open" />)', 'some(<any data-state="init" />)', 'some(<any data-flag="yes" />)', 'some(<button hidden />)'],
    }))

  test('children are descendants at any depth, and the outermost element is the match', () =>
    holds(`<div id="a"><p><b data-m="1"></b><b data-m="1"></b></p></div>`, {
      yes: ['some(<div><b data-m="1" /></div>)', 'len(<div><b /></div>) == 1', 'some(<div><b /></div> & <any id="a" />)'],
      no: ['some(<p><div /></p>)'],
    }))

  test('text is the whole text of the element or of something inside it', async () => {
    for (const inside of ['Save', '\n  Save ', '<i></i>Save', '<b>Sa</b>ve', '<i>Save</i> (3)', 'Save <i>3</i>'])
      await holds(`<button>${inside}</button>`, { yes: ['some(<button>Save</button>)'] })
    for (const inside of ['Save as', 'save', 'Unsaved', '']) await holds(`<button>${inside}</button>`, { no: ['some(<button>Save</button>)'] })
  })

  test('numbers compare as numbers', async () => {
    await holds(`<b data-x="3.0"></b>`, { yes: ['some(<any data-x={3} />)', 'some(<any data-x={2..=4} />)'], no: ['some(<any data-x={4..=5} />)', 'some(<any data-x="3" />)'] })
    for (const bad of ['', 'abc', '0x3', ' 3 ', '1e1', 'Infinity']) await holds(`<b data-x="${bad}"></b>`, { no: ['some(<any data-x={-1000..=1000} />)'] })
  })

  test('ranges', async () => {
    const range = (r: string) => `some(<any data-x={${r}} />)`
    await holds(`<b data-x="4"></b>`, { yes: ['0..5', '0..=4', '4..5', '4..=4'].map(range), no: ['0..4', '0..=3', '5..9', '4..4', '9..0'].map(range) })
    await holds(`<b data-x="3.5"></b>`, { yes: ['0..4', '3.5..4'].map(range), no: ['0..=3'].map(range) })
    await holds(`<b data-x="-1"></b>`, { yes: ['(1 - 2)..=(1 + 1)', '-1..0'].map(range), no: ['(-1 + 1)..(2 * 2)'].map(range) })
  })

  test('_ needs a valid value', async () => {
    const any = ['some(cell(x: 0, y: 0))']
    await holds(`<b data-x="0" data-y="0" data-state="init"></b>`, { no: any })
    await holds(cell(0, 0, 'init', 'maybe'), { no: any })
    await holds(cell(0, 0, 'exploded', 'false'), { no: any })
    await holds(cell(0, 0, 'open', 'true'), { yes: any })
  })

  test('&: one element matches every part', async () => {
    await holds(cell(2, 0, 'init', 'false'), {
      yes: ['some(cell(state: .init) & <any data-x={1..=3} />)'],
      no: ['some(cell(state: .init) & <any data-x={3..=5} />)', 'some(cell(state: .open) & <any data-state="init" />)'],
    })
    const both = 'some(<any><span /></any> & <div><i /></div>)'
    for (const page of ['<div><span></span><i></i></div>', '<div><i></i><span></span></div>']) await holds(page, { yes: [both] })
    for (const page of ['<div><i></i></div>', '<div><span></span></div>', '<p><span></span><i></i></p>']) await holds(page, { no: [both] })
  })
})

  test('|: an element matches if it matches any alternative, and counts once', async () => {
    const page = cell(0, 0, 'open', 'false') + cell(1, 0, 'init', 'true') + cell(2, 1, 'flagged', 'true')
    await holds(page, {
      yes: ['len(cell(state: .open) | cell(mine: true)) == 3', 'len(cell(x: 1) | cell(y: 0)) == 2',
        'some(<i /> | cell(state: .flagged))', 'none(<i /> | cell(state: .open, mine: true))',
        'len(cell(y: 0) | cell(mine: true) & <any data-x="2" />) == 3',
        'len((cell(x: 0) | cell(x: 1)) & cell(mine: true)) == 1',
        'some(<body>{<i /> | cell(x: 2)}</body>)'],
      no: ['some(<i /> | <u />)', 'len(cell(y: 0) | cell(y: 0)) == 4', 'some(<body>{<i /> | <u />}</body>)'],
    })
    await expect(/expected exactly 1 element matching <i \/> \| <u \/>, found 2/, '<i></i><u></u>', `behaviour b() { click <i /> | <u /> }`)
    await expect('pass', '<i></i><b></b>', `behaviour b() { click <i /> | <u /> }`)
  })

  test('several values for an argument: the pattern with each one, as alternatives', async () => {
    const page = cell(0, 0, 'open', 'false') + cell(1, 0, 'init', 'true') + cell(2, 1, 'flagged', 'true')
    await holds(page, {
      yes: ['len(cell(state: .init | .flagged)) == 2', 'len(cell(state: .open | .init, mine: true)) == 1',
        'len(cell(x: 0 | 2, y: 0 | 1)) == 2', 'len(cell(x: 1 | 1)) == 1', 'none(cell(state: .open | .init, y: 1))'],
      no: ['some(cell(state: .open | .init, x: 2))'],
    })
    assert.deepEqual(await reads(page, 'x: nat, y: nat', 'cell(x, y, state: .init | .flagged)'), [{ x: 1, y: 0 }, { x: 2, y: 1 }])
  })

  test('a comprehension: what its result matches, for each element whose values pass its where', async () => {
    // x: 0 1 2
    // y0 i o f
    // y1 i i o   (mines at (2, 0) and (0, 1))
    const page = cell(0, 0, 'init', 'false') + cell(1, 0, 'open', 'false') + cell(2, 0, 'flagged', 'true') +
      cell(0, 1, 'init', 'true') + cell(1, 1, 'init', 'false') + cell(2, 1, 'open', 'false')
    const open = 'for cell(x: x1) in all(cell(state: .open))'
    await holds(page, {
      yes: [
        `len(cell(x: x1) ${open}) == 4`,
        `len(cell(state: .init) ${open}) == 3`, // each element counts once, whichever values gave it
        `len(cell(x: x1, y: y1) for cell(x: x1, y: y1) in all(cell()) where some(cell(x: x1, y: y1, mine: true))) == 2`,
        `len(around(x: x1, y: y1) for cell(x: x1, y: y1) in all(cell(state: .flagged))) == 4`,
        // the for takes only the pattern right before it
        `len(cell(state: .init) & cell(x: x1) ${open}) == 1`,
        `len(cell(x: 0, y: 0) | cell(x: x1) ${open} where 1 == 2) == 1`,
        `len((cell(x: x1) for cell(x: x1) in all(cell(state: .flagged))) & cell(state: .open)) == 1`,
        // a comprehension in all(...): its elements, read through the pattern after for
        `len(for cell(x: a) in all(cell(x: x1) ${open}) where a == 2) == 2`,
        `none(cell(x: x1) for cell(x: x1) in all(cell(state: .open)) where some(cell(x: x1, state: .flagged)) and none(cell(x: x1, mine: true)))`,
      ],
      no: [`some(cell(x: x1) ${open} where 1 == 2)`],
    })
    await expect('pass', page, `
      pattern columns_of(state: State) is cell(x: x1) for cell(x: x1) in all(cell(state))
      pattern opened is columns_of(state: .open)
      behaviour b() {
        assert len(columns_of(state: .flagged)) == 2 and len(opened) == 4
        r := all(opened)
        for cell(x: a, y: b) in all(opened) { assert some(cell(x: a, y: b)) }
        assert len(for cell(x: a) in r) == 4
      }`)
  })

  test('a pattern that calls itself: every call it reaches, each gone into once', async () => {
    // x: 0 1 2 3
    // y0 i i i i*    (* a mine)
    // y1 i i i i
    // y2 o f i i
    const rows = ['iiii', 'iiii', 'ofii']
    const states: Record<string, string> = { i: 'init', o: 'open', f: 'flagged' }
    const page = rows.flatMap((row, y) => [...row].map((c, x) => cell(x, y, states[c], String(x === 3 && y === 0)))).join('')
    const CASCADE = `pattern cascade(x: nat, y: nat) is
      cell(x, y) | cascade(x: x1, y: y1) for cell(x: x1, y: y1) in all(around(x, y, state: .init)) where none(around(x, y, mine: true))`
    // from (0, 0) it floods every .init cell it reaches through cells with no mines around, and stops at the
    // numbers: (2, 0), (2, 1) and (3, 1) are next to the mine, so it doesn't go on from them
    const nine = 'len(cascade(x: 0, y: 0)) == 9'
    await expect('pass', page, `${CASCADE} behaviour b() {
      assert ${nine}
      assert none(cascade(x: 0, y: 0) & (cell(state: .open) | cell(state: .flagged) | cell(mine: true)))
      assert len(cascade(x: 3, y: 0)) == 1 and len(cascade(x: 2, y: 0)) == 1
      assert len(cell(state: .init) & cascade(x: 0, y: 0)) == 9
      assert len(cascade(x: 0, y: 0) | cascade(x: 3, y: 2)) == 9
      assert len((cell(x: 3) & cascade(x: 0, y: 0)) | cascade(x: 3, y: 2)) == 9
      assert len(cascade(x: x1, y: y1) for cell(x: x1, y: y1) in all(cell(y: 0, x: 0 | 3))) == 10
      r := all(cascade(x: 0, y: 0))
      assert len(for cell(x: a, y: b) in r) == 9
    }`)
  })

  test('|: values are read through every alternative', async () => {
    const P = `pattern either(x: nat, y: nat) is <a data-x={x} data-y={y} /> | <b data-x={x} />`
    assert.deepEqual(await reads(`<a data-x="1" data-y="5"></a><b data-x="2"></b><b data-x="1"></b>`, 'x: nat', `<a data-x={x} data-y={5} /> | <b data-x={x} />`), [{ x: 1 }, { x: 2 }])
    await expect('pass', `<a data-x="1" data-y="5"></a><b data-x="2"></b><i data-x="9"></i>`, `${P}
      behaviour b() { assert len(for either(x: n) in all(either())) == 2 and none(for either(x: n) in all(either()) where n == 9) }`)
  })

describe('reading values', () => {
  test('are typed, distinct, and left out when not valid', async () => {
    assert.deepEqual(await reads(['3.0', '4', '4', '-1', '1.5', 'x', ''].map((x) => `<b data-x="${x}"></b>`).join(''), 'x: nat', '<b data-x={x} />'), [{ x: 3 }, { x: 4 }])
    assert.deepEqual(await reads(`<p data-v=" A 1"></p><p data-v=""></p><p></p>`, 'v: string', '<p data-v={v} />'), [{ v: ' A 1' }, { v: '' }])
    assert.deepEqual(await reads(`<p data-v="true"></p><p data-v="yes"></p>`, 'v: bool', '<p data-v={v} />'), [{ v: true }])
    assert.deepEqual(await reads(`<p data-v="open"></p><p data-v="shut"></p>`, 'v: State', '<p data-v={v} />'), [{ v: 'open' }])
  })

  test('the same parameter in two places has one value', async () => {
    assert.deepEqual(await reads(`<b data-x="1" data-z="1"></b><b data-x="2" data-z="9"></b>`, 'x: nat', '<b data-x={x} data-z={x} />'), [{ x: 1 }])
    assert.deepEqual(await reads(`<p data-d="a">a</p><p data-d="b">c</p><p data-d=" d ">d</p>`, 'd: string', '<p data-d={d}>{d}</p>'), [{ d: ' d ' }, { d: 'a' }])
  })

  test('from nested elements', async () =>
    assert.deepEqual(await reads(`<ul data-r="0"><li data-x="5"></li><li data-x="6"></li></ul>`, 'r: nat, x: nat', '<ul data-r={r}><li data-x={x} /></ul>'), [{ r: 0, x: 5 }, { r: 0, x: 6 }]))

  test('from text: the whole text of the element, spaces squashed, never empty', async () => {
    assert.deepEqual(await reads(`<p> buy \n <b>oat</b>  milk </p><p> </p>`, 't: string', '<p>{t}</p>'), [{ t: 'buy oat milk' }])
    assert.deepEqual(await reads(`<p>3</p><p> 04 </p><p>x</p><p>-1</p>`, 'n: nat', '<p>{n}</p>'), [{ n: 3 }, { n: 4 }])
  })

  test(`a field's text is what's in it, which can be nothing`, async () => {
    for (const more of ['', 'type="email"', 'type="nonsense"', 'readonly', 'disabled'])
      assert.deepEqual(await reads(`<input value=" a  b " ${more}><input ${more}>`, 't: string', '<input>{t}</input>'), [{ t: '' }, { t: 'a b' }])
    assert.deepEqual(await reads(`<textarea>a</textarea><textarea></textarea>`, 't: string', '<textarea>{t}</textarea>'), [{ t: '' }, { t: 'a' }])
    assert.deepEqual(await reads(`<input type="number" value="3"><input value="x"><input>`, 'n: nat', '<input>{n}</input>'), [{ n: 3 }])
    await holds(`<input value="Save"><p></p>`, { yes: ['some(<input>Save</input>)', 'some(<body>Save</body>)'], no: ['some(<input>Sav</input>)'] })
    for (const other of ['<input type="checkbox">', '<input type="submit">', '<input type="hidden" value="a">'])
      assert.deepEqual(await reads(other, 't: string', '<input>{t}</input>'), [])
  })

  test('one pattern matches a value where it is shown and where it is edited', async () =>
    void await expect('pass', `<b data-f="t"></b><input data-f="t" oninput="b.textContent = this.value" value="old"><b id="b" data-f="t"></b>
      <textarea data-f="t">old</textarea>`, `
      pattern field(v: string) is <any data-f="t">{v}</any>
      behaviour b(s: rawstring) where s != "old" {
        assert len(field(v: "old")) == 2 and none(field(v: s))
        type s <input /> assert len(field(v: s)) == 2
        type s <textarea /> assert len(field(v: s)) == 3 and none(field(v: "old"))
        type "" <input /> assert len(field(v: "")) == 1 and some(<input value="old" />)
      }`, 30))

  test('what is read finds its element again, whatever it contains', async () => {
    for (const v of ['in-progress', `&quot;]\\ '`, 'a&#10;b', 'a&#13;1', '&lt;i>', ' a  b '])
      await expect('pass', `<p data-v="${v}">${v}</p><p>other</p>`, `
        behaviour b(v: string, t: string) where some(<p data-v={v}>{t}</p>) { assert len(<p data-v={v} />) == 1 and len(<p>{t}</p>) == 1 }`)
  })
})

describe('conditions', () => {
  test('len', () =>
    holds(cell(0, 0, 'init', 'false') + cell(1, 0, 'init', 'true') + cell(2, 0, 'open', 'false'), {
      yes: ['len(cell(state: .init)) == 8 - 2 * 3', 'len(cell(state: .flagged)) == 0', 'len(cell(state: .open)) == len(cell(mine: true))'],
      no: ['len(cell(state: .init)) == 3', 'len(cell(state: .init)) == len(cell(mine: true))'],
    }))

  test('comparing values', () =>
    holds('', {
      yes: ['true == true', 'true != false', '"a" != "b"', '1 + 2 == 3', '2 - 3 == -1', 'State.open == State.open', '.init != State.open'],
      no: ['true == false', '"a" == "A"', '1 != 1', 'State.open == .init', '1 == 1 and none(<body />)'],
    }))

  test('comparing tuples', () =>
    holds('', {
      yes: ['(1, 2) == (1, 2)', '(1, 2) != (1, 3)', '(1, 2) != (2, 1)', '(State.open, "a") == (.open, "a")', '(1, (2, 3)) != (1, (2, 4))'],
      no: ['(1, 2) != (1, 2)', '(1, 2) == (2, 1)', '(true, 1) == (false, 1)'],
    }))

  test('for in a condition: the elements whose values pass its where', async () => {
    const page = cell(0, 0, 'open', 'false') + cell(1, 0, 'open', 'false') + cell(1, 1, 'init', 'false') + cell(2, 2, 'open', 'false')
    const open = (where: string) => `for cell(x: a, y: b) in all(cell(state: .open)) where ${where}`
    await holds(page, {
      yes: [`some(${open('a == b')})`, `len(${open('a == b')}) == 2`, `len(${open('(a, b) != (1, 0)')}) == len(${open('a == b')})`,
        `len(for cell(x: a) in all(cell())) == 4`, `none(${open('none(around(x: a, y: b, state: .init))')})`,
        `some(${open('some(cell(x: a, y: b + 1))')})`],
      no: [`some(${open('a == 2 and b == 0')})`, `none(${open('a == b')})`, `len(${open('a == b')}) == 3`,
        `some(for cell(x: a, y: b) in all(cell(state: .init)) where a != b)`],
    })
    await expect('pass', cell(0, 0, 'init', 'false') + cell(1, 0, 'init', 'false') + cell(2, 2, 'open', 'false'),
      `behaviour b(x: nat, y: nat) where some(cell(x, y)) and none(${open('(a, b) != (x, y)')}) { assert (x, y) == (2, 2) }`, 20)
    await expect(/doesn't fit/, cell(0, 0, 'open', 'false') + `<b data-state="open"></b>`,
      `behaviour b() { assert some(for cell(x: a) in all(<any data-state="open" />)) }`)
  })

  test('for over a range in a condition: the numbers that pass its where', async () => {
    const page = cell(0, 0, 'open', 'false') + cell(2, 0, 'open', 'false') + cell(3, 0, 'init', 'false')
    const open = (r: string) => `for n in ${r} where some(cell(x: n, state: .open))`
    await holds(page, {
      yes: [`len(${open('0..=3')}) == 2`, `len(${open('0..3')}) == 2`, `len(${open('1..=3')}) == 1`, `none(${open('3..=9')})`, `none(${open('5..=2')})`,
        `some(for n in 0..=3 where n == 3 and some(cell(x: n, state: .init)))`, `len(for n in 1..=9) == 9`, `len(for n in (2 * 2)..(2 + 3)) == 1`,
        `none(for n in 0..=3 where none(cell(x: n)) and n != 1)`],
      no: [`some(${open('1..2')})`, `len(${open('0..=9')}) == 3`],
    })
    await expect('pass', page, `behaviour b(x: nat) where some(cell(x, state: .open)) and len(for n in 0..=x where some(cell(x: n))) == 1 {
      assert x == 0 }`, 20)
    await expect(/`n` is a nat, got -1/, page, `behaviour b(x: nat) where some(cell(x, state: .init)) { assert some(for n in (x - 4)..=x) }`)
  })

  test('a computed nat that is negative fails the run, if it is reached', async () => {
    const b = (body: string) => `behaviour b(x: nat, y: nat) where some(cell(x, y, state: .init)) ${body}`
    const page = cell(0, 0, 'init', 'false')
    for (const body of [
      `and none(cell(x: x - 1, y)) {}`,
      `{ click cell(x: x - 1, y) }`,
      `{ for cell(x: a) in all(cell(x: x - 1, y)) {} }`,
      `{ for cell(x: a) in all(cell()) where none(cell(x: a - 1, y)) {} }`,
    ])
      await expect(/`x` is a nat, got -1/, page, b(body))
    await expect('never', page, b(`and some(cell(x, y, state: .open)) and none(cell(x: x - 1, y)) {}`))
    await expect('pass', page + cell(1, 0, 'open', 'false'), b(`{ assert none(cell(x: x + 5, y)) }`))
  })
})

describe('behaviours', () => {
  test('only start with values the whole where allows', async () => {
    const page = cell(0, 0, 'init', 'true') + cell(1, 0, 'init', 'false') + cell(5, 5, 'init', 'false')
    await expect('pass', page, `behaviour b(x: nat, y: nat) where some(cell(x, y, state: .init)) and none(around(x, y, mine: true)) { assert x == 5 and y == 5 }`)
    await expect('never', page, `behaviour b(x: nat, y: nat) where some(cell(x, y, state: .open)) {}`)
    await expect('never', page, `behaviour b(x: nat, y: nat) where some(cell(x, y)) and x == 9 {}`)
  })

  const OPENED = `behaviour opened(x: nat, y: nat) where some(cell(x, y, state: .open)) {}`
  const ANY = `(x: nat, y: nat) where some(cell(x, y))`

  test('a call at the start adds its where, also in a match', async () => {
    const page = cell(0, 0, 'init', 'false') + cell(1, 0, 'open', 'false')
    await expect('pass', page, `${OPENED} behaviour b${ANY} { opened(x, y) assert x == 1 }`)
    await expect('pass', page, `${OPENED} enum I { a } behaviour b(x: nat, y: nat, i: I) where some(cell(x, y)) { match i { .a { opened(x, y) } } assert x == 1 }`)
  })

  test(`a call whose where does not hold: before any action the step can't happen, and after one it fails`, async () => {
    const page = cell(0, 0, 'init', 'false')
    await expect('never', page, `${OPENED} behaviour b${ANY} { assert 1 == 1 opened(x, y) }`)
    await expect(/the `where` of opened doesn't hold/, page, `${OPENED} behaviour b${ANY} { click cell(x, y) opened(x, y) }`)
  })

  test('for: reads the page when reached, and its list stays as it was', async () => {
    const open = `<script>onclick = (e) => (e.target.dataset.state = 'open')</script>`
    await expect('pass', cell(0, 0, 'init', 'false') + cell(1, 0, 'init', 'false') + cell(9, 9, 'init', 'false') + open, `behaviour b() {
      for cell(x, y) in all(cell(state: .init)) where y == 0 { click cell(x, y) }
      assert len(cell(state: .init)) == 1
    }`)
    await expect(/doesn't fit/, cell(0, 0, 'open', 'false') + `<b data-state="open"></b>`, `behaviour b() { for cell(x) in all(<any data-state="open" />) {} }`)
  })

  test('name := all(p): the elements as they were, used after an action', async () => {
    // a click opens every cell and removes the one at x = 1
    const act = `<button>go</button><script>document.querySelector('button').onclick = () => {
      for (const b of document.querySelectorAll('b')) b.dataset.state = 'open'
      document.querySelector('[data-x="1"]').remove()
    }</script>`
    const page = cell(0, 0, 'init', 'false') + cell(1, 0, 'init', 'false') + act
    await expect('pass', page, `behaviour b() {
      before := all(cell())
      click <button />
      for cell(x: x1, state: s) in before { assert s == .init }
      assert len(for cell(x: x1) in before) == 2
      assert len(for cell(x: x1) in before where some(cell(x: x1, state: .open))) == 1
      assert none(for cell(x: x1) in before where some(cell(x: x1, state: .init)))
    }`)
    // a for over it goes through what it was, not the page now
    await expect(/assert failed/, page, `behaviour b() {
      before := all(cell())
      click <button />
      for cell(x: x1) in before { assert some(cell(x: x1)) }
    }`)
    await expect(/an element in before doesn't fit/, page, `behaviour b() { before := all(<button />) for cell(x: x1) in before {} }`)
  })

  test('a snapshot copies what is inside each element, and what is typed in a field', async () => {
    const page = `<ul><li><i>milk</i></li></ul><input><button>go</button><script>document.querySelector('button').onclick = () => {
      document.querySelector('ul').innerHTML = ''
      document.querySelector('input').value = 'bye'
    }</script>`
    await expect('pass', page, `
      pattern item(desc: string) is <li><i>{desc}</i></li>
      pattern field(text: string) is <input>{text}</input>
      behaviour b() {
        type "hello" <input />
        items := all(item())
        fields := all(field())
        click <button />
        assert none(item())
        for item(desc) in items { assert desc == "milk" }
        for field(text) in fields { assert text == "hello" }
        assert some(field(text: "bye"))
      }`)
  })

  test('every combination of enum inputs is run, and other inputs are generated', async () => {
    const results = await run(`<p data-x="7">`, `enum I { a, b } behaviour t(x: nat, i: I, s: string, n: nat, on: bool) where some(<p data-x={x} />) { assert 1 == 2 }`, 40)
    assert.deepEqual(results.map((r) => [r.name, r.failures.length > 0]), [['t(i: .a)', true], ['t(i: .b)', true]])
    assert.equal(results[0].failures.length + results[1].failures.length, 40)
    const { x, i, s, n, on } = results[1].failures[0].steps[0].values
    assert.deepEqual([x, i, typeof s, typeof n, typeof on], [7, 'b', 'string', 'number', 'boolean'])
    assert.ok(new Set(results[1].failures.map((f) => f.steps[0].values.s)).size > 10)
  })

  test('a range input tries every value in it, and the where picks', async () => {
    const page = [1, 2, 4].map((v) => `<p data-v="${v}"></p>`).join('')
    await expect('pass', page, `behaviour b(d: 1..=4) where none(<p data-v={d} />) { assert d == 3 }`)
    await expect('never', page, `behaviour b(d: 1..3) where none(<p data-v={d} />) {}`)
    const [r] = await run(`<p data-x="0"></p><p data-x="1"></p>`, `behaviour b(x: nat, d: 1..=3) where some(<p data-x={x} />) { assert 1 == 2 }`, 60)
    assert.equal(new Set(r.failures.map((f) => JSON.stringify(f.steps[0].values))).size, 6)
  })

  test('a range read from the page only reads values in it, and a call outside it is a step that cannot happen', async () => {
    assert.deepEqual(await reads([0, 3, 9, 10].map((x) => `<b data-x="${x}"></b>`).join(''), 'x: 1..=9', '<b data-x={x} />'), [{ x: 3 }, { x: 9 }])
    const page = cell(0, 0, 'init', 'false')
    const D = `behaviour d(v: 1..=9) { assert v != 0 }`
    await expect('never', page, `${D} behaviour b${ANY} { d(v: x) }`)
    await expect('pass', page, `${D} behaviour b${ANY} { d(v: x + 1) }`)
  })

  test('a generated string is words, and a rawstring is any characters', async () => {
    const [{ failures }] = await run('', `behaviour t(s: string, raw: rawstring) { assert 1 == 2 }`, 50)
    const values = failures.map((f) => f.steps[0].values as { s: string; raw: string })
    for (const { s, raw } of values) {
      assert.match(s, /^[a-z]+( [a-z]+)*$/)
      assert.match(raw, /^[!-~]+( [!-~]+)*$/)
    }
    assert.ok(values.some(({ raw }) => /[<&]/.test(raw)))
  })

  test('only a rawstring finds an app that does not escape its HTML', async () => {
    const page = `<input oninput="p.innerHTML = this.value"><p id="p"></p>`
    const b = (type: string) => `behaviour b(s: ${type}) { type s <input /> assert some(<p>{s}</p>) }`
    await expect('pass', page, b('string'), 50)
    const [{ failures }] = await run(page, b('rawstring'), 500)
    assert.ok(failures.length > 0)
    assert.ok(failures.every((f) => /[<&]/.test(String(f.steps[0].values.s))))
  })

  test('match runs the block for the case', async () =>
    void await expect('pass', cell(0, 0, 'open', 'true') + cell(1, 0, 'init', 'false'), `behaviour b() {
      for cell(state, mine) in all(cell()) { match state { .init { assert mine == false } .open { assert mine == true } .flagged { assert 1 == 2 } } }
    }`))

  test('count as passed each time they get to the end, also when called', async () => {
    const [never, called, caller] = await run(`<p>`, `behaviour never() where some(<nope />) {} behaviour called() {} behaviour caller() { called() }`, 4)
    assert.deepEqual([never.passed, called.passed, caller.passed > 0], [0, 4, true])
  })

  test('consecutive walks start with every case in turn', async () => {
    const results = await run(`<p>`, `enum E { a, b, c, d, e } behaviour b(e: E) {} behaviour other() {}`, 6)
    assert.deepEqual(results.map((r) => r.passed), [1, 1, 1, 1, 1, 1])
  })

  test('a failure says where it was, and with which values', async () => {
    const r = await expect(/^assert failed$/, cell(3, 4, 'open', 'false'), `behaviour b() { c() }
behaviour c() {
  for cell(x, y) in all(cell()) {
    assert none(cell(x, y))
  }
}`)
    assert.deepEqual(r.failures[0].where, { file: 'a.spec', line: 10, code: 'assert none(cell(x, y))' })
    assert.deepEqual(r.failures[0].steps, [{ text: 'c()', values: {} }, { text: 'for cell(x: 3, y: 4) in all(cell())', values: { x: 3, y: 4 } }])
  })
})

/** Checks that the first invariant in a spec fails on page load, which no behaviour did. */
async function failsOnLoad(page: string, spec: string) {
  const [i, ...rest] = await run(page, spec, 5)
  assert.deepEqual([i.failures.length, rest.flatMap((r) => r.failures)], [5, []], spec)
  for (const f of i.failures) assert.match(f.steps[0].text, /, on page load$/)
}

describe('within', () => {
  const HIT = `<script>onclick = (e) => (e.target.dataset.hit = '')</script>`
  const page = `<div id="a"><i>x</i><b>1</b></div><div id="b"><i>x</i><b>2</b><b>3</b></div><i>x</i>${HIT}`
  const b = (body: string) => `behaviour b() { ${body} }`

  test('acts on an element inside another, and not on the same one elsewhere', async () => {
    await expect(/matching <i \/>, found 3/, page, b('click <i />'))
    await expect('pass', page, b(`within <any id="b" /> { click <i /> assert some(<i data-hit />) }
      assert some(<any id="b"><i data-hit /></any>) and len(<any data-hit />) == 1`))
    await expect('pass', `<form><input></form><input>`, b(`within <form /> { type "x" <input /> assert some(<input>x</input>) } assert len(<input>x</input>) == 1`))
    await expect('pass', `<p><b draggable="true">x</b><i ondragover="event.preventDefault()" ondrop="this.dataset.hit = ''">y</i></p><b>x</b><i>y</i>`,
      b(`within <p /> { drag <b /> to <i /> assert some(<i data-hit />) }`))
  })

  test('conditions and for only look inside, and not at the element itself', async () => {
    await expect('pass', page, b(`within <any id="b" /> { assert len(<b />) == 2 and len(<b />) == len(<b />) and none(<b>1</b>) and none(<div />) } assert len(<b />) == 3`))
    const cells = `<p>${cell(1, 0, 'open', 'false')}</p>${cell(2, 0, 'open', 'false')}<b data-state="open"></b>`
    await expect('pass', cells, b(`within <p /> { for cell(x) in all(<any data-state="open" />) where some(cell(x)) { assert x == 1 } }`), 20)
    await expect('pass', cells, b(`within <p /> {
      assert len(for cell(x: a) in all(cell())) == 1
        and none(for cell(x: a) in all(cell()) where some(cell(x: a + 1)))
    }`))
  })

  test('can be nested, and ends with its block', async () =>
    void await expect('pass', `<ul><li id="a"><b>x</b></li><li id="b"><b>x</b></li></ul><li id="a"><b>x</b></li>`,
      b(`within <ul /> { within <li id="a" /> { assert len(<b />) == 1 } assert len(<b />) == 2 } assert len(<b />) == 3`)))

  test('uses the values of the behaviour', async () =>
    void await expect('pass', `<p data-x="1"><b>1</b></p><p data-x="2"><b>2</b></p>`,
      `behaviour b(x: nat) where some(<p data-x={x} />) { within <p data-x={x} /> { assert some(<b>{x}</b>) and len(<b />) == 1 } }`))

  test('needs exactly one element', async () => {
    await expect(/^within: expected exactly 1 element matching <p \/>, found 0$/, '', b(`within <p /> {}`))
    await expect(/^within: expected exactly 1 element matching <p \/>, found 2$/, '<p></p><p></p>', b(`within <p /> {}`))
  })

  test('finds its element again for each statement', async () => {
    const redraws = `<div id="box"></div><script>const draw = (n) => (box.innerHTML = '<p><b data-n="' + n + '" onclick="draw(' + (n + 1) + ')">x</b></p>'); draw(0)</script>`
    await expect('pass', redraws, b(`within <p /> { click <b /> click <b /> assert some(<b data-n="2" />) }`))
    // `none` would pass if an element that's gone had nothing in it
    const r = await expect(/^within: .* found 0$/, `<p><b onclick="this.parentElement.remove()">x</b></p>`, `behaviour b() {
      within <p /> {
        click <b />
        assert none(<b />)
      }
    }`)
    assert.equal(r.failures[0].where.code, 'assert none(<b />)')
    assert.deepEqual(r.failures[0].steps.map((s) => s.text), ['b()', 'within <p />'])
  })

  test('called behaviours and invariants still see the whole page', async () => {
    const counts = `behaviour all_three() where some(<any id="a" />) { assert len(<b />) == 3 }`
    await expect('pass', page, `${counts} behaviour b() { within <any id="b" /> { all_three() click <i /> all_three() assert len(<b />) == 2 } }`)
    const three = (n: number) => `behaviour b() { within <any id="b" /> { click <i /> assert len(<b />) == 2 } }
      invariant i() where some(<any id="a" />) { assert len(<b />) == ${n} }`
    await expect('pass', page, three(3))
    await failsOnLoad(page, three(2))
  })

  test('works in an invariant', async () => {
    const inv = `behaviour b() {} invariant i(id: string) where some(<div id={id} />) { within <div id={id} /> { assert len(<b />) == 1 } }`
    await expect('pass', `<div id="a"><b></b></div><div id="b"><b></b></div>`, inv)
    await failsOnLoad(page, inv)
  })
})

describe('invariants', () => {
  const FINE = `invariant fine(x: nat) where some(<any data-x={x} />) { assert none(<any data-x={x} data-bad />) }`
  const steps = async (page: string) => {
    const [r] = await run(page, `behaviour b() { click <button /> keypress .up } ${FINE}`)
    return r.failures.map((f) => f.steps.map((s) => s.text))
  }

  test('are checked for every match, on load and after every action', async () => {
    const page = (button: string, more = '') => `<p data-x="1"></p><p data-x="2" ${button && `id="p"`} ${more}></p><button onclick="${button}">b</button>`
    assert.deepEqual(await steps(page('')), [])
    assert.deepEqual(await steps(page('', 'data-bad')), [['fine(x: 2), on page load']])
    assert.deepEqual(await steps(page(`p.dataset.bad = ''`)), [['b()', 'fine(x: 2), after click (line 7)']])
    assert.deepEqual(await steps(page('') + `<script>onkeydown = () => (document.querySelector('p').dataset.bad = '')</script>`), [['b()', 'fine(x: 1), after keypress .up (line 7)']])
  })
})

describe('actions', () => {
  const button = (onclick: string, more = '') => `<button data-state="init" onclick="${onclick}" ${more}>b</button>`
  const OPENS = `this.dataset.state = 'open'`
  const CLICK = `behaviour b() { click <button /> assert some(<button data-state="open" />) }`

  test('an app has to update before its event handler returns', async () => {
    await expect('pass', button(OPENS), CLICK)
    for (const later of ['setTimeout', 'queueMicrotask']) await expect(/^assert failed$/, button(`${later}(() => ${OPENS})`), CLICK)
  })

  test('need exactly one element', async () => {
    for (const action of ['click <b />', 'right click <b />', 'type "a" <b />', 'drag <b /> to <body />', 'drag <body /> to <b />'])
      for (const [page, n] of [['', 0], ['<b>1</b><b>2</b>', 2]] as const) await expect(new RegExp(`expected exactly 1 element matching <b />, found ${n}`), page, `behaviour b() { ${action} }`)
  })

  test(`refuse what a user can't do`, async () => {
    await expect(/can't click: it isn't visible/, button(OPENS, 'hidden'), CLICK)
    await expect(/can't click: it's disabled/, button(OPENS, 'disabled'), CLICK)
    for (const field of ['<input type="checkbox">', '<input readonly>', '<input disabled>', '<fieldset disabled><input></fieldset>', '<button>b</button>'])
      await expect(/can't type: it isn't something you can type into/, field, `behaviour b() { type "x" ${field.includes('input') ? '<input />' : '<button />'} }`)
  })

  test('right click is a contextmenu, not a click', async () =>
    void await expect('pass', button(OPENS, `oncontextmenu="this.dataset.state = 'flagged'"`), `behaviour b() { right click <button /> assert some(<button data-state="flagged" />) }`))

  test('type replaces what is there, with any string or nat', async () =>
    void await expect('pass', `<input value="old" oninput="p.textContent = p.dataset.v = this.value"><p id="p"></p>`, `
      behaviour b(s: rawstring, n: nat) {
        type s <input /> assert some(<p data-v={s}>{s}</p>)
        type n <input /> assert some(<p data-v={n}>{n}</p>)
        type "" <input /> assert some(<p data-v="" />)
      }`, 50))

  test('keypress goes where the focus is, and enter submits a form unless prevented', async () => {
    const form = (keydown = '') => `<form onsubmit="event.preventDefault(); this.dataset.sent = this.q.value"><input name="q" onkeydown="${keydown}"></form>`
    const spec = `behaviour b() { type "x" <input /> keypress .enter assert some(<form data-sent="x" />) }`
    await expect('pass', form(), spec)
    await expect(/^assert failed$/, form('event.preventDefault()'), spec)
    await expect('pass', `<script>onkeydown = (e) => (document.body.dataset.key = e.key + e.target.tagName)</script>`, `behaviour b() { keypress .up assert some(<body data-key="ArrowUpBODY" />) }`)
  })

  describe('drag', () => {
    // logs every drag event on the <body>, as `type:target`
    const LOG = `<script>for (const type of ['dragstart', 'dragenter', 'dragover', 'dragleave', 'drop', 'dragend'])
      addEventListener(type, (e) => (document.body.dataset.log = (document.body.dataset.log ?? '') + type + ':' + e.target.localName + ' '))</script>`
    const page = ({ b = 'draggable="true"', p = 'ondragover="event.preventDefault()"' } = {}) => `<b ${b}><i>x</i></b><p ${p}>y</p>${LOG}`
    const logs = (log: string, from = '<b />') => `behaviour b() { drag ${from} to <p /> assert some(<body data-log="${log} " />) }`

    test('drops where the app takes it, and only there', async () => {
      await expect('pass', page(), logs('dragstart:b dragenter:p dragover:p drop:p dragend:b'))
      await expect('pass', page({ p: '' }), logs('dragstart:b dragenter:p dragover:p dragleave:p dragend:b'))
    })

    test('drags the closest draggable element', async () =>
      void await expect('pass', page(), logs('dragstart:b dragenter:p dragover:p drop:p dragend:b', '<i />')))

    test('carries data, and says where it is', async () =>
      void await expect('pass', page({
        b: `draggable="true" ondragstart="event.dataTransfer.setData('text/plain', 'hi')"`,
        p: `ondragover="event.preventDefault()" ondrop="this.dataset.got = event.dataTransfer.getData('text/plain'); this.dataset.over = document.elementFromPoint(event.clientX, event.clientY) === this"`,
      }), `behaviour b() { drag <b /> to <p /> assert some(<p data-got="hi" data-over="true" />) }`))

    test('refuses what a user can\'t do', async () => {
      const spec = `behaviour b() { drag <b /> to <p /> }`
      await expect(/can't drag: it isn't draggable/, page({ b: '' }), spec)
      await expect(/can't drag: it isn't visible/, page({ b: 'draggable="true" hidden' }), spec)
      await expect(/can't drag: where it goes isn't visible/, page({ p: 'hidden' }), spec)
      await expect(/can't drag: the app prevented it/, page({ b: 'draggable="true" ondragstart="event.preventDefault()"' }), spec)
    })

    test('is one action for the invariants', async () => {
      const spec = `behaviour b() { drag <b /> to <p /> } invariant fine() { assert none(<p data-bad />) }`
      const over = `ondragover="event.preventDefault(); this.dataset.bad = ''"`
      await expect('pass', page({ p: `${over} ondrop="delete this.dataset.bad"` }), spec)
      const r = await expect(/^assert failed$/, page({ p: over }), spec)
      assert.match(r.failures[0].steps.at(-1)!.text, /^fine\(\), after drag/)
    })
  })

  describe('the mouse', () => {
    // logs the events of one kind on every element, as `type:target`, without the prefix
    const LOG = (kind: string) => `<script>for (const el of document.querySelectorAll('[id]')) for (const type of ['over', 'out', 'enter', 'leave', 'move'])
      el.addEventListener('${kind}' + type, (e) => { if (e.target === el) document.body.dataset.log = (document.body.dataset.log ?? '') + type + ':' + el.id + ' ' })</script>`
    const page = `<div id="box"><b id="b">x</b><i id="i" draggable="true">y</i></div><p id="p" ondragover="event.preventDefault()">z</p>`
    const ENTER_B = 'over:b enter:box enter:b move:b'
    const logs = async (actions: string, log: string) => {
      for (const kind of ['mouse', 'pointer']) await expect('pass', page + LOG(kind), `behaviour b() { ${actions} assert some(<body data-log="${log} " />) }`)
    }

    test('hover enters an element, and leaves the last one', async () => {
      await logs('hover <b />', ENTER_B)
      await logs('hover <b /> hover <b />', `${ENTER_B} move:b`)
      await logs('hover <b /> hover <i />', `${ENTER_B} out:b leave:b over:i enter:i move:i`)
      await logs('hover <b /> hover <p />', `${ENTER_B} out:b leave:b leave:box over:p enter:p move:p`)
      await logs('hover <b /> hover <div />', `${ENTER_B} out:b leave:b over:box move:box`)
    })

    test('every mouse action moves it', async () => {
      await logs('click <b />', ENTER_B)
      await logs('right click <b />', ENTER_B)
      await logs('hover <b /> click <p />', `${ENTER_B} out:b leave:b leave:box over:p enter:p move:p`)
      await logs('drag <i /> to <p />', 'over:i enter:box enter:i move:i out:i leave:i leave:box over:p enter:p move:p')
    })

    test('says where it is and where it came from', async () =>
      void await expect('pass', page + `<script>p.onpointerover = (e) => Object.assign(p.dataset, {
          from: e.relatedTarget.id, type: e.pointerType, over: document.elementFromPoint(e.clientX, e.clientY) === p })</script>`,
        `behaviour b() { hover <b /> hover <p /> assert some(<p data-from="b" data-type="mouse" data-over="true" />) }`))

    test('hover needs one visible element, but it can be disabled', async () => {
      await expect(/found 0/, '', `behaviour b() { hover <b /> }`)
      await expect(/can't hover: it isn't visible/, '<b hidden>x</b>', `behaviour b() { hover <b /> }`)
      await expect('pass', '<button disabled>x</button>', `behaviour b() { hover <button /> }`)
    })

    test('what hovering shows can be clicked', async () =>
      void await expect('pass', `<div onmouseenter="b.hidden = false" onmouseleave="b.hidden = true"><i>menu</i><b id="b" hidden onclick="this.dataset.hit = ''">x</b></div>`,
        `behaviour b() { hover <i /> click <b /> assert some(<b data-hit />) }`))

    test('an element the app redraws or removes under the mouse', async () => {
      await expect('pass', `<div id="box"></div><script>const draw = () => (box.innerHTML = '<b onclick="box.dataset.hit = 1">x</b>'); draw(); box.onmouseenter = draw</script>`,
        `behaviour b() { click <b /> assert some(<div data-hit />) }`)
      await expect('pass', `<b onclick="this.remove()">x</b><p onmouseover="this.dataset.over = ''">y</p>`, `behaviour b() { click <b /> hover <p /> assert some(<p data-over />) }`)
    })

    test('a failure says if the app looked for `:hover`', async () => {
      const looks = async (key: string) => {
        const r = await expect(/^assert failed$/, `<b data-x=":hover">x</b><style>b:hover { color: red }</style><script>onkeydown = () => { ${key} }</script>`,
          `behaviour b() { hover <b data-x=":hover" /> keypress .space assert none(<b />) }`)
        return r.failures[0].readsHover
      }
      for (const key of [`document.querySelector('b:hover')`, `document.querySelectorAll(':hover')`, `document.body.matches(':hover')`, `document.body.closest('p, :hover')`])
        assert.equal(await looks(key), true, key)
      assert.equal(await looks(`document.querySelector('b')`), false)
    })
  })

  test('errors in the app are reported with the failure', async () => {
    const r = await expect(/^assert failed$/, button(`throw new Error('oops')`), CLICK)
    assert.match(r.failures[0].errors[0], /oops/)
  })

  test('every walk starts from a fresh app', async () =>
    void await expect('pass', button(`localStorage.n = window.n = 1`) + `<script>if (localStorage.n || window.n) document.body.dataset.stale = ''</script>`, `behaviour b() { assert none(<body data-stale />) click <button /> }`))
})

describe('walks', () => {
  const walk = (page: string, spec: string, walks = 20, steps = 20, s = seed()) =>
    runner.run(spec, 'a.spec', `<!doctype html><body>${page}</body>`, { walks, steps, seed: s })

  // a list that a button adds to. Clicking an item is meant to do nothing, but with 3 or more it removes the item
  const LIST = `<input><button onclick="const li = document.createElement('li'); li.textContent = document.querySelector('input').value; li.onclick = () => document.querySelectorAll('li').length >= 3 && li.remove(); document.querySelector('ul').append(li)">add</button><ul></ul>`
  const ADD = `behaviour add(s: string) {
    type s <input />
    click <button>add</button>
    assert some(<li>{s}</li>)
  }`
  const CLICK_ITEM = `behaviour click_item(s: string) where some(<li>{s}</li>) and len(<li>{s}</li>) == 1 {
    click <li>{s}</li>
    assert some(<li>{s}</li>)
  }`

  test('walks reach what a fresh page never has', async () => {
    const { results, steps } = await walk(`<ul></ul>` + LIST.replace(/>= 3/, '> 99'), ADD + CLICK_ITEM, 5, 10)
    assert.deepEqual(results.map((r) => [r.name, r.failures.length, r.passed > 0]), [['add', 0, true], ['click_item', 0, true]])
    assert.equal(steps, 50)
  })

  test('a walk tries every case it can before it repeats one', async () => {
    const { results } = await walk(`<p>`, `enum E { a, b, c } behaviour b(e: E) {} behaviour other() {}`, 1, 4)
    assert.deepEqual(results.map((r) => r.passed), [1, 1, 1, 1])
  })

  test('a failure is shrunk to the fewest steps, with short names, and a step that cannot happen any more goes too', async () => {
    const { results } = await walk(LIST, ADD + CLICK_ITEM)
    const { failures } = results[1]
    for (const f of failures) assert.match(f.walk.calls[0], /^add\(s: "s 1"\)$/)
    // the first walk to find it drops steps, the others only get short names
    const shrunk = failures[0].walk
    assert.equal(shrunk.calls.length, 4)
    assert.deepEqual(shrunk.calls.slice(0, 3), ['add(s: "s 1")', 'add(s: "s 2")', 'add(s: "s 3")'])
    assert.match(shrunk.calls[3], /^click_item\(s: "s [123]"\)$/)
    assert.ok(shrunk.from >= 4)
  })

  test(`a walk's seed runs it again, and shrinks it the same way`, async () => {
    const failures = async (walks: number, seed: number) => (await walk(LIST, ADD + CLICK_ITEM, walks, 20, seed))[`results`][1].failures
    const [first] = await failures(20, 7)
    assert.deepEqual(await failures(20, 7), await failures(20, 7))
    const [again] = await failures(1, first.walk!.seed)
    assert.deepEqual(again, first)
  })

  test('any walk runs again from its seed alone, whatever walks came before it', async () => {
    const html = `<!doctype html><body>${LIST}</body>`
    const walks = (n: number, s: number) => runner.run(ADD + CLICK_ITEM, 'a.spec', html, { walks: n, steps: 20, seed: s, shrink: false })
    const later = (await walks(20, 7)).results[1].failures.filter((f) => f.walk.seed !== 7)
    assert.ok(later.length > 5)
    for (const f of later) assert.deepEqual((await walks(1, f.walk.seed)).results[1].failures, [f])
  })

  test(`the seed is the app's Math.random too`, async () => {
    const page = `<p></p><script>document.querySelector('p').textContent = String(Math.random())</script>`
    const spec = `behaviour b(s: string) where some(<p>{s}</p>) { assert none(<p>{s}</p>) }`
    const shown = async (seed: number) => (await walk(page, spec, 1, 1, seed)).results[0].failures[0].steps[0].values.s
    assert.equal(await shown(1), await shown(1))
    assert.notEqual(await shown(1), await shown(2))
  })

  test(`the debugger steps through the walk the report shows, and only its last step fails`, async () => {
    const html = `<!doctype html><body>${LIST}</body>`
    const [report] = (await runner.run(ADD + CLICK_ITEM, 'a.spec', html, { walks: 1, steps: 20, seed: 7 })).results[1].failures
    const debugged = await runner.page.evaluate(([src, html]) => {
      const walk = (globalThis as any).runner.debugWalk(src, 'a.spec', html, 7, 20)
      const stops = walk.calls.map((_: string, k: number) => walk.at(k + 1)).map(({ app, failure, problem }: any) => (app.close(), { failure, problem }))
      return { calls: walk.calls, stops }
    }, [ADD + CLICK_ITEM, html])
    assert.deepEqual(debugged.calls, report.walk.calls)
    const last = debugged.stops.pop()
    assert.deepEqual(debugged.stops, debugged.stops.map(() => ({ failure: undefined, problem: undefined })))
    assert.deepEqual([last.failure.message, last.failure.where, last.failure.steps], [report.message, report.where, report.steps])
  })

  test('the debugger lists the behaviours that can run, leaving out the parts of `where` that read a string or nat', async () => {
    const spec = ADD + CLICK_ITEM + `
      behaviour add_new(s: string) where none(<li>{s}</li>) and some(<button>add</button>) { type s <input /> }
      behaviour count(n: 1..=3) where len(<li />) == n {}
      behaviour flagged(on: bool) where on == true {}
      behaviour never(on: bool) where on == true and on == false {}`
    const listed = (body: string) =>
      runner.page.evaluate(([src, html]) => {
        const stop = (globalThis as any).runner.debugWalk(src, 'a.spec', html, 7, 0).at(0)
        const all = stop.behaviours()
        stop.app.close()
        return all.filter((b: any) => b.can).map((b: any) => b.name)
      }, [spec, `<!doctype html><body>${body}</body>`])
    // no items: nothing to click or count. add_new's `none(...)` reads what would be typed, so it's left out
    assert.deepEqual(await listed(LIST), ['add(s)', 'add_new(s)', 'flagged(on)'])
    assert.deepEqual(await listed(LIST.replace('<ul></ul>', '<ul><li>x</li></ul>')), ['add(s)', 'click_item(s)', 'add_new(s)', 'count(n)', 'flagged(on)'])
  })

  test('the debugger lists the patterns, and which match nothing: one with a typed input may match, as nothing is typed yet', async () => {
    const spec = ADD + `
      pattern item(s: string) is <li>{s}</li>
      pattern near(n: nat) is <li data-n={(n - 1)..=(n + 1)} />
      pattern flag(on: bool) is <p data-on={on} />
      pattern adder is <button>add</button>`
    const listed = (body: string) =>
      runner.page.evaluate(([src, html]) => {
        const stop = (globalThis as any).runner.debugWalk(src, 'a.spec', html, 7, 0).at(0)
        const all = stop.patterns()
        stop.app.close()
        return all.map((p: any) => `${p.name} ${p.matches}`)
      }, [spec, `<!doctype html><body>${body}</body>`])
    assert.deepEqual(await listed(LIST), ['item(s) false', 'near(n) true', 'flag(on) false', 'adder() true'])
    assert.deepEqual(await listed(LIST.replace('<ul></ul>', '<ul><li>x</li></ul><p data-on="true"></p>')), ['item(s) true', 'near(n) true', 'flag(on) true', 'adder() true'])
  })

  test('an exploration goes on after a step that fails, and a step is made from the values chosen and typed', async () => {
    const html = `<!doctype html><body>${LIST}</body>`
    const r = await runner.page.evaluate(([src, html]) => {
      const walk = (globalThis as any).runner.debugWalk(src, 'a.spec', html, 7, 20)
      const n = walk.steps.length // its last step fails
      const start = walk.at(0)
      const made = start.behaviours().find((b: any) => b.name === 'add(s)').make({}, { s: 'typed' })
      start.app.close()
      const stop = walk.at(n + 1, [...walk.steps, made])
      stop.app.close()
      return { n, failed: stop.failed, failure: stop.failure, made: walk.text(made) }
    }, [ADD + CLICK_ITEM, html])
    assert.deepEqual([r.failed, r.failure, r.made], [[r.n], undefined, 'add(s: "typed")'])
  })

  test('a walk ends when nothing can happen', async () => {
    const { results, steps } = await walk(`<p>`, `behaviour b() where some(<b />) {}`, 3, 10)
    assert.deepEqual([results[0].passed, steps], [0, 0])
  })
})
