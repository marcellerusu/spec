import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { compile } from '../src/lang/compile.ts'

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

  test('a rawstring is a string that is generated differently', () => {
    const P = `pattern item(id: string) is <any data-id={id} /> pattern raw(id: rawstring) is <any data-id={id} />`
    assert.doesNotThrow(() => compile(`${P}
      behaviour a(id: rawstring) { click item(id) b(id) }
      behaviour b(id: string) where id != "x" { type id raw(id) }
      behaviour c(id: rawstring) where some(item(id)) { a(id) for raw(id: other) in all(item(_)) where other == id { b(id: other) } }`))
    fails(`${P} behaviour b() { click raw(id: 1) }`, /`id` is a rawstring, got 1/)
    fails(`${P} behaviour b(x: nat) where some(<any data-x={x} />) { click raw(id: x) }`, /`id` is a rawstring/)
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
    for (const word of ['len', 'click', 'hover', 'drag', 'type', 'keypress', 'within', 'all', 'in', 'true', 'nat', 'rawstring', '_']) {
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

  test('within needs a pattern and a block', () => {
    assert.doesNotThrow(() => compile(`pattern form is <form /> behaviour b() { within form { click <b /> } within form & <any id="a" /> {} }`))
    fails(`behaviour b() { within { click <b /> } }`, /expected a value, found "{"/)
    fails(`behaviour b() { within <p /> click <b /> }`, /expected "{", found "click"/)
    fails(`behaviour b() { within 3 {} }`, /expected a pattern, got 3/)
    // mistakes inside are found
    fails(`behaviour b() { within <p /> { click cell(x: z, _, _, _) } }`, /unknown name `z`/)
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
    fails(inv(`${loop} { click cell(x, _, _, _) }`), /can only contain `assert`, `for`, `match` and `within`/)
    fails(inv(`match s { .init {} .open { keypress .space } .flagged {} }`), /can only contain `assert`, `for`, `match` and `within`/)
    fails(inv(`within <p /> { click <b /> }`), /can only contain `assert`, `for`, `match` and `within`/)
    assert.doesNotThrow(() => compile(HEADER + inv(`within <p /> { ${loop} { assert some(cell(x, _, _, _)) } }`)))
  })

  test('syntax errors give a line', () => assert.throws(() => compile('pattern p is <any', 'f.spec'), /^Error: f\.spec:1:/))

  test('mistakes in len', () => {
    fails(`behaviour b() where len(cell(_, _, _, _)) {}`, /expected "=="/)
    fails(`behaviour b() where len(3) == 3 {}`, /expected a pattern/)
    fails(`behaviour b() where len(cell(_, _, _, _)) == true {}`, /can only be compared to a number/)
  })

  test('mistakes in comparisons', () => {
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

  test('mistakes in tuples', () => {
    const mistake = (cond: string, message: RegExp) => fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, _, _)) { assert ${cond} }`, message)
    mistake('(x, y) == x', /can't compare a tuple with a single value/)
    mistake('(x, y) == (x, y, 1)', /can't compare tuples of different lengths: 2 and 3/)
    mistake('(x, y) == (y, "1")', /can't compare different types: number and string/)
    mistake('(x, .open) == (y, .open)', /needs a known enum type/)
    mistake('(x,) == (y,)', /a tuple has at least two values/)
    mistake('some(cell(x: (x, y), y, _, _))', /a tuple can only be compared/)
    assert.doesNotThrow(() => compile(HEADER + `behaviour b(x: nat, y: nat, s: State) where some(cell(x, y, state: s, _)) and (x, s) != (y, .open) {}`))
  })

  test('mistakes in for, in a condition', () => {
    const where = `(x: nat, y: nat) where some(cell(x, y, _, _))`
    fails(`behaviour b${where} and none(for cell(x, _, _, _) in all(cell(_, _, _, _))) {}`, /`x` is already defined/)
    fails(`behaviour b${where} and none(for cell(x: 1, _, _, _) in all(cell(_, _, _, _))) {}`, /each argument is a new name or _/)
    fails(`behaviour b${where} and none(for around(x: a, _, _, _) in all(cell(_, _, _, _))) {}`, /`around` computes with its parameters/)
    fails(`behaviour b${where} and none(for cell(x: a, _, _, _) in all(cell(_, _, _, _)) where a == z) {}`, /unknown name `z`/)
    fails(`behaviour b${where} { assert len(for cell(x: a, _, _, _) in all(cell(_, _, _, _)) where a == "1") == 1 }`, /can't compare different types/)
    fails(`behaviour b${where} and none(for cell(x: a, _, _, _) in all(cell(_, _, _, _))) { click cell(x: a, y, _, _) }`, /unknown name `a`/)
    fails(`invariant i(x: nat) where some(for cell(x: a, _, _, _) in all(cell(x, _, _, _))) {}`, /needs a `where some\(\.\.\.\)`/)
    assert.doesNotThrow(() => compile(HEADER + `invariant i${where} {
      assert len(for cell(x: a, y: b, _, _) in all(around(x, y, _, _)) where (a, b) != (x, y) and none(cell(x: a, y: b, state: .open, _)))
        == len(for cell(x: c, _, _, _) in all(cell(_, _, _, mine: true)))
    }`))
  })

  test('invariants', () => {
    const where = `(x: nat, y: nat) where some(cell(x, y, _, _))`
    fails(`invariant i${where} { click cell(x, y, _, _) }`, /can only contain `assert`/)
    fails(`invariant i${where} { i(x, y) }`, /can only contain `assert`/)
    fails(`invariant i${where} {} behaviour b${where} { i(x, y) }`, /`i` is an invariant: it's checked after every action/)
    fails(`invariant i(x: nat) { }`, /invariant `i` needs a `where some/)
    fails(`invariant i${where} { assert some(cell(x: z, y, _, _)) }`, /unknown name `z`/)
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
      behaviour mix(x: nat, y: nat, on: bool, input: Input, text: string, raw: rawstring, n: nat) ${W} and none(cell(x: n, y, _, _)) {}
      behaviour read(x: nat, y: nat) ${W} {}`)
    assert.deepEqual(m.mix.generated, [{ name: 'on', type: 'bool' }, { name: 'text', type: 'string' }, { name: 'raw', type: 'rawstring' }, { name: 'n', type: 'nat' }])
    assert.deepEqual(m.mix.cases, [{ input: 'mouse' }, { input: 'key' }])
    assert.deepEqual(m.read.generated, [])
  })

  test('a range no some(...) reads is an input, with every value in it', () => {
    const m = compile(HEADER + `
      behaviour b(x: nat, y: nat, d: 1..=3, e: 0..2) ${W} {}
      behaviour read(x: nat, y: nat) where some(cell(x, y, _, _)) {}`)
    assert.deepEqual(m.b.enumerated, [{ name: 'd', values: [1, 2, 3] }, { name: 'e', values: [0, 1] }])
    assert.deepEqual([m.b.cases, m.b.generated], [[{}], []])
    assert.deepEqual(m.read.enumerated, [])
  })

  test('mistakes in range types', () => {
    fails(`behaviour b(d: 3..3) {}`, /the range is empty/)
    fails(`behaviour b(d: 4..=1) {}`, /the range is empty/)
    fails(`behaviour b(d: 1.5..=3) {}`, /whole numbers/)
    fails(`behaviour b(d: 1) {}`, /expected \.\. or \.\.= after 1/)
    fails(`behaviour b(d: 1..=x) {}`, /expected a number, found "x"/)
    fails(`pattern p(d: 1..=9) is <any data-d={d} />`, /a pattern's parameter can't be a range/)
    fails(`invariant i(d: 1..=9) {}`, /takes every parameter \(d\)/)
    assert.doesNotThrow(() => compile(HEADER + `invariant i(x: 1..=9, y: nat) where some(cell(x, y, _, _)) { assert x != 0 }`))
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
  })
})
