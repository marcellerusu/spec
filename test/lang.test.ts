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
  test('arguments have no positions: each is labelled, or a variable named after its parameter', () => {
    fails(`behaviour b(a: nat, y: nat) where some(cell(a, y)) {}`, /`a` isn't a parameter of cell\(x, y, state, mine\): label it/)
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, .open)) {}`, /this argument needs a label/)
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, 1 + 1)) {}`, /this argument needs a label/)
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, _, _)) {}`, /leave out `_`/)
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, colour: .open)) {}`, /has no parameter `colour`/)
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, x: 1)) {}`, /`x` is given twice/)
    assert.doesNotThrow(() => compile(HEADER + `behaviour b(a: nat, y: nat) where some(cell(x: a, y, state: .open)) {}`))
  })

  test('order does not matter, and a parameter with no argument is any value', () => {
    const m = compile(HEADER + `
      behaviour b(x: nat, y: nat) where some(cell(state: .open, y, x)) {}
      behaviour c(x: nat, y: nat) where some(cell(x, y, state: _, mine: _)) {}`)
    assert.deepEqual(m.b.node, compile(HEADER + `behaviour b(x: nat, y: nat) where some(cell(x, y, state: .open)) {}`).b.node)
    assert.deepEqual(m.c.node, compile(HEADER + `behaviour c(x: nat, y: nat) where some(cell(x, y)) {}`).c.node)
  })

  test('a call to a behaviour gives every parameter a value', () => {
    const B = `behaviour open(x: nat, y: nat) where some(cell(x, y)) {}`
    fails(`${B} behaviour b() { open(x: 1) }`, /open\(x, y\) needs a value for `y`/)
    fails(`${B} behaviour b() { open(x: 1, y: _) }`, /a behaviour argument can't be _/)
    assert.doesNotThrow(() => compile(HEADER + `${B} behaviour b() { open(y: 2, x: 1) }`))
  })

  test('reusing a name is an error', () =>
    fails(
      `behaviour b(x: nat, y: nat) where some(cell(x, y)) {
        for cell(x, y) in all(cell(state: .open)) {}
      }`,
      /`x` is already defined/,
    ))

  test('unknown names', () => {
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y)) { click cell(x: z, y) }`, /unknown name `z`/)
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y)) { nope(x, y) }`, /unknown behaviour `nope`/)
    fails(`behaviour b(x: num) where some(cell(x, x)) {}`, /unknown type `num`/)
  })

  test('.case needs a known enum type', () => {
    fails(`behaviour b() where some(<any data-state={.open} />) {}`, /`\.open` needs a known enum type/)
    assert.doesNotThrow(() => compile(HEADER + `behaviour b() where some(<any data-state={State.open} />) {}`))
  })

  test('enum cases are checked', () =>
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, state: .closed)) {}`, /`State` has no case `closed`/))

  test('types are checked at calls', () =>
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y, mine: 1)) {}`, /`mine` is a bool, got 1/))

  test('a string only takes strings, and only strings are strings', () => {
    const P = `pattern item(id: string) is <any data-id={id} />`
    fails(`${P} behaviour b() { click item(id: 1) }`, /`id` is a string, got 1/)
    fails(`${P} behaviour b() { click item(id: State.open) }`, /`id` is a string, got State\.open/)
    fails(`${P} behaviour b(x: nat) where some(<any data-x={x} />) { click item(id: x) }`, /`id` is a string/)
    fails(`behaviour b() { click cell(x: "1") }`, /`x` is a nat, got "1"/)
    fails(`pattern string is <any />`, /`string` is a reserved word/)
  })

  test('a rawstring is a string that is generated differently', () => {
    const P = `pattern item(id: string) is <any data-id={id} /> pattern raw(id: rawstring) is <any data-id={id} />`
    assert.doesNotThrow(() => compile(`${P}
      behaviour a(id: rawstring) { click item(id) b(id) }
      behaviour b(id: string) where id != "x" { type id raw(id) }
      behaviour c(id: rawstring) where some(item(id)) { a(id) for raw(id: other) in all(item()) where other == id { b(id: other) } }`))
    fails(`${P} behaviour b() { click raw(id: 1) }`, /`id` is a rawstring, got 1/)
    fails(`${P} behaviour b(x: nat) where some(<any data-x={x} />) { click raw(id: x) }`, /`id` is a rawstring/)
  })

  test('a variable as text', () => {
    const b = (literal: string) => `behaviour b(x: nat, y: nat) where some(cell(x, y)) { click ${literal} }`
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
      `behaviour b(x: nat, y: nat) where some(cell(x, y)) {
        for around(x: x1, y: y1) in all(cell()) {}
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
    fails(`behaviour b() { for cell(x: in) in all(cell()) {} }`, /found the reserved word `in`/)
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

  test('| needs patterns, and a combination with & that can never match is left out', () => {
    fails(`behaviour b() where some(<any /> | 3) {}`, /expected a pattern, found "3"/)
    fails(`behaviour b() where some(3 | <any />) {}`, /expected a pattern before \|/)
    fails(`behaviour b() where some((<a /> | <b />) & <div />) {}`, /can't be both <a> and <div>/)
    assert.doesNotThrow(() => compile(`behaviour b() where some((<a /> | <div />) & <div />) {}`))
  })

  test('several values for a pattern argument, a | b', () => {
    assert.doesNotThrow(() => compile(HEADER + `behaviour b(x: nat, y: nat) where some(cell(x, y, state: .init | .flagged)) {}`))
    assert.doesNotThrow(() => compile(HEADER + `behaviour b(x: nat) where some(cell(x, y: x | x + 1 | 3)) {}`))
    fails(`behaviour b() where some(cell(state: .init | 3)) {}`, /`state` is a State, got 3/)
    fails(`behaviour b() where some(cell(state: .init | _)) {}`, /`_` is already any value/)
    fails(`behaviour b() where some(cell(x: 1..3 | 5)) {}`, /`x` is a nat, got a range/)
    fails(`behaviour b(x: nat, y: nat) where some(cell(x | y)) {}`, /this argument needs a label/)
    fails(`behaviour b() where some(<any data-x={1 | 2} />) {}`, /can only be a pattern's argument/)
    fails(`behaviour b() { assert some(for cell(x: a | c) in all(cell())) }`, /each argument is a new name or _/)
    fails(`behaviour c(x: nat) {} behaviour b() { c(x: 1 | 2) }`, /a behaviour argument is one value, not several/)
    // read only when every alternative reads it, as with p | q
    assert.deepEqual(compile(HEADER + `behaviour b(x: nat, y: nat) where some(cell(x: x | y)) {}`).b.generated, [{ name: 'x', type: 'nat' }, { name: 'y', type: 'nat' }])
    fails(`invariant i(x: nat, y: nat) where some(cell(x: x | y)) {}`, /takes every parameter \(x, y\)/)
  })

  test('a comprehension, p for d in all(q) where cond, asks the page, so it only goes where the page is asked', () => {
    const C = `cell(x: x1) for cell(x: x1) in all(cell())`
    assert.doesNotThrow(() => compile(HEADER + `pattern c is ${C} behaviour b() { assert some(c) and len(${C}) == len(c) r := all(c) for cell(y: y1) in all(c) {} }`))
    fails(`behaviour b() where some(<div>{${C}}</div>) {}`, /a comprehension \(p for \.\.\.\) asks the page/)
    fails(`pattern c is ${C} behaviour b() { click c }`, /a comprehension \(p for \.\.\.\) asks the page/)
    fails(`behaviour b() where some((${C}) & (${C})) {}`, /& can only join a comprehension with patterns/)
    fails(`pattern c(x: nat) is cell(x) for cell(y: y1) in all(cell()) behaviour b() { for c(x: a) in all(cell()) {} }`, /`c` is a comprehension: read through a pattern/)
    // an action's target can't be one, so a for after it is the next statement
    assert.doesNotThrow(() => compile(HEADER + `behaviour b() { click cell(x: 1) for cell(x: x1) in all(cell()) {} hover cell(x: 2) }`))
    // values aren't read back through one: x isn't read from the page, so it's an input
    assert.deepEqual(compile(HEADER + `behaviour b(x: nat) where some(cell(x) for cell(y: y1) in all(cell())) {}`).b.generated, [{ name: 'x', type: 'nat' }])
  })

  test('a pattern calls itself only as the whole result of a comprehension, with names for arguments', () => {
    const CASCADE = `pattern cascade(x: nat, y: nat) is
      cell(x, y) | cascade(x: x1, y: y1) for cell(x: x1, y: y1) in all(around(x, y, state: .init)) where none(around(x, y, mine: true))`
    assert.doesNotThrow(() => compile(HEADER + CASCADE + ` behaviour b() { r := all(cascade(x: 1, y: 2)) assert some(cascade(x: 0, y: 0)) }`))
    fails(`pattern c(x: nat) is cell(x) | c(x)`, /`c` can only call itself as the whole result of a comprehension/)
    fails(`pattern c(x: nat) is cell(x) | (c(x: x1) & cell()) for cell(x: x1) in all(cell())`, /can only call itself as the whole result/)
    fails(`pattern c(x: nat) is cell(x) | cell(x: x1) for cell(x: x1) in all(cell()) where some(c(x: x1))`, /can only call itself as the whole result/)
    fails(`pattern c(x: nat) is cell(x) | cell(x: x1) for cell(x: x1) in all(c(x))`, /can only call itself as the whole result/)
    fails(`pattern c(x: nat) is cell(x) | cell(state: .init) & c(x: x1) for cell(x: x1) in all(cell())`, /the comprehension that calls `c` can't be joined with &/)
    fails(`pattern c(x: nat) is cell(x) | c(x: x1 + 1) for cell(x: x1) in all(cell())`, /`c` calls itself with `x` being something else than a name its for reads \(x1\) or its own `x`/)
    fails(`pattern c(x: nat, y: nat) is cell(x, y) | c(x: y, y: x1) for cell(x: x1) in all(cell())`, /calls itself with `x` being something else/)
    fails(`pattern c(x: nat, y: nat) is cell(x, y) | c(x: x1) for cell(x: x1) in all(cell())`, /c\(x, y\) needs a value for `y`/)
    fails(`pattern a(x: nat) is b(x) pattern b(x: nat) is cell(x) | a(x)`, /`a` calls itself through `b`: a pattern can only call itself directly/)
    // own parameters unchanged are fine
    assert.doesNotThrow(() => compile(HEADER + `pattern c(x: nat, y: nat) is cell(x, y) | c(x, y: y1) for cell(y: y1) in all(cell(x))`))
  })

  test('name := all(p): a snapshot, only used after in, in the rest of its block', () => {
    assert.doesNotThrow(() => compile(HEADER + `behaviour b() { r := all(cell()) for cell(x: x1) in r {} assert some(for cell(x: x1) in r) }`))
    fails(`behaviour b() { r := all(cell()) r := all(cell()) }`, /`r` is already defined/)
    fails(`behaviour b(x: nat) where some(cell(x)) { x := all(cell()) }`, /`x` is already defined/)
    fails(`behaviour b() { r := all(cell()) assert some(r) }`, /`r` is a snapshot: it can only go after `in`/)
    fails(`behaviour b() { r := all(cell()) click r }`, /`r` is a snapshot/)
    fails(`behaviour b() { r := all(cell()) assert some(cell(x: r)) }`, /got the snapshot `r`/)
    fails(`behaviour b() { for cell(x: x1) in r {} r := all(cell()) }`, /unknown name `r`/)
    fails(`behaviour b() { for cell(x: x1) in all(cell()) { r := all(cell()) } for cell(x: x2) in r {} }`, /unknown name `r`/)
    fails(`behaviour b() { for cell(x: x1) in cell {} }`, /`cell` isn't a snapshot: write all\(cell\)/)
    fails(`behaviour b() { r := cell() }`, /expected "all"/)
    fails(`invariant i() { r := all(cell()) }`, /an invariant can only contain/)
  })

  test('a value is read through | only if every alternative reads it', () => {
    const P = `pattern either(x: nat, y: nat) is <a data-x={x} data-y={y} /> | <b data-x={x} />`
    assert.deepEqual(compile(`${P} behaviour b(x: nat, y: nat) where some(either(x, y)) {}`).b.generated, [{ name: 'y', type: 'nat' }])
    fails(`${P} invariant i(x: nat, y: nat) where some(either(x, y)) {}`, /takes every parameter \(x, y\)/)
    fails(`${P} behaviour b() { assert some(for either(x: a, y: c) in all(either())) }`, /doesn't read `c` in every alternative/)
    assert.doesNotThrow(() => compile(`${P} behaviour b() { assert some(for either(x: a) in all(either())) }`))
  })

  test('a for over a range', () => {
    fails(`behaviour b() { for n in 1..=9 {} }`, /a for over a range only goes in a condition/)
    fails(`behaviour b() { assert some(for n in 3 where n == 3) }`, /expected all\(\.\.\.\) or a range after `in`/)
    fails(`behaviour b(x: nat, y: nat) where some(cell(x, y)) { assert some(for x in 1..=9) }`, /`x` is already defined/)
    fails(`behaviour b() { assert some(for n in 1..=9 where m == 1) }`, /unknown name `m`/)
    fails(`behaviour b() { assert some(for n in 0.5..=9) }`, /whole numbers/)
    fails(`behaviour b() { assert some(for n in 1 + 1..=9) }`, /put a range's end in parentheses/)
    fails(`behaviour b() { assert some(for n in 1..=3 * 3) }`, /put a range's end in parentheses/)
    fails(`behaviour b() { assert some(<any data-x={(1) + 1..2} />) }`, /put a range's end in parentheses/)
    assert.doesNotThrow(() => compile(`behaviour b(x: nat) where some(<any data-x={x} />) { assert some(<any data-y={(x * 3)..=(x * 3 + 2)} data-z={-x..x} />) }`))
    fails(`behaviour b() { assert some(for in in 1..=9) }`, /reserved word/)
  })

  test('an attribute can only be written once in a literal', () =>
    fails(`behaviour b() where some(<any data-s="a" data-s="b" />) {}`, /`data-s` is written twice/))

  test('there is no spread', () => fails(`pattern p is <any ...cell() />`, /expected an attribute name, found "\.\."/))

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
    fails(`behaviour b() { assert some(cell(x: 1..2)) }`, /`x` is a nat, got a range/)
    fails(`behaviour b() { assert some(1..2 & <any />) }`, /expected a pattern before &/)
    fails(`behaviour b() { assert some(1..2) }`, /expected a pattern, got a range/)
  })

  test('type needs a text (a string or a variable) and a target', () => {
    assert.doesNotThrow(() => compile(HEADER + `behaviour b() { type "a" <input type="text" /> type "" cell() }`))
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
    assert.doesNotThrow(() => compile(HEADER + `behaviour b() { drag cell() & <b /> to <p /> & <any id="a" /> }`))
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
    fails(`behaviour b() { within <p /> { click cell(x: z) } }`, /unknown name `z`/)
  })

  test('keypress needs a known key, and has no target', () => {
    assert.doesNotThrow(() => compile(`behaviour b() { keypress .space keypress .right }`))
    fails(`behaviour b() { keypress .spcae }`, /unknown key `\.spcae`: the keys are \.space, \.enter/)
    fails(`behaviour b() { keypress .toString }`, /unknown key/)
    fails(`behaviour b() { keypress }`, /expected a key, e\.g\. \.space, found "}"/)
    fails(`behaviour b() { keypress :space }`, /expected a key, e\.g\. \.space, found ":"/)
    fails(`behaviour b() { keypress .space <button /> }`, /expected a statement, found "<"/)
    fails(`behaviour b() { keypress .space cell() }`, /`cell` is a pattern/)
  })

  test('an invariant can\'t act on the page', () => {
    for (const action of ['hover <button />', 'drag <b /> to <p />', 'type "a" <input />', 'keypress .space'])
      fails(`behaviour b() {} invariant i(x: nat) where some(<any data-x={x} />) { ${action} }`, /can only contain `assert`/)
    const inv = (body: string) => `invariant i(s: State) where some(<any data-s={s} />) { ${body} }`
    const loop = `for cell(x) in all(cell())`
    assert.doesNotThrow(() => compile(HEADER + inv(`match s { .init { ${loop} { assert some(cell(x)) } } .open {} .flagged {} }`)))
    // nested ones too
    fails(inv(`${loop} { click cell(x) }`), /can only contain `assert`, `for`, `match` and `within`/)
    fails(inv(`match s { .init {} .open { keypress .space } .flagged {} }`), /can only contain `assert`, `for`, `match` and `within`/)
    fails(inv(`within <p /> { click <b /> }`), /can only contain `assert`, `for`, `match` and `within`/)
    assert.doesNotThrow(() => compile(HEADER + inv(`within <p /> { ${loop} { assert some(cell(x)) } }`)))
  })

  test('syntax errors give a line', () => assert.throws(() => compile('pattern p is <any', 'f.spec'), /^Error: f\.spec:1:/))

  test('mistakes in len', () => {
    fails(`behaviour b() where len(cell()) {}`, /expected "=="/)
    fails(`behaviour b() where len(3) == 3 {}`, /expected a pattern/)
    fails(`behaviour b() where len(cell()) == true {}`, /can only be compared to a number/)
  })

  test('mistakes in comparisons', () => {
    const mistake = (cond: string, message: RegExp) => fails(`enum Other { open } behaviour b() { assert ${cond} }`, message)
    mistake('1 == "1"', /can't compare different types: number and string/)
    mistake('true != 1', /can't compare different types: bool and number/)
    mistake('State.open == Other.open', /can't compare different types: State and Other/)
    mistake('State.open == .closed', /`State` has no case `closed`/)
    mistake('.open == .open', /needs a known enum type/)
    mistake('1 == _', /`_` can only be a pattern argument/)
    mistake('cell() == cell()', /only values can be compared, got a pattern/)
    mistake('z == 1', /unknown name `z`/)
    mistake('cell()', /expected some\(\.\.\.\), none.* or a comparison.*, found "cell"/)
    mistake('', /expected some\(\.\.\.\), none.* or a comparison.*, found "}"/)
    mistake('len(<b />) != 1', /expected "=="/)
  })

  test('mistakes in tuples', () => {
    const mistake = (cond: string, message: RegExp) => fails(`behaviour b(x: nat, y: nat) where some(cell(x, y)) { assert ${cond} }`, message)
    mistake('(x, y) == x', /can't compare a tuple with a single value/)
    mistake('(x, y) == (x, y, 1)', /can't compare tuples of different lengths: 2 and 3/)
    mistake('(x, y) == (y, "1")', /can't compare different types: number and string/)
    mistake('(x, .open) == (y, .open)', /needs a known enum type/)
    mistake('(x,) == (y,)', /a tuple has at least two values/)
    mistake('some(cell(x: (x, y), y))', /a tuple can only be compared/)
    assert.doesNotThrow(() => compile(HEADER + `behaviour b(x: nat, y: nat, s: State) where some(cell(x, y, state: s)) and (x, s) != (y, .open) {}`))
  })

  test('mistakes in for, in a condition', () => {
    const where = `(x: nat, y: nat) where some(cell(x, y))`
    fails(`behaviour b${where} and none(for cell(x) in all(cell())) {}`, /`x` is already defined/)
    fails(`behaviour b${where} and none(for cell(x: 1) in all(cell())) {}`, /each argument is a new name or _/)
    fails(`behaviour b${where} and none(for around(x: a) in all(cell())) {}`, /`around` computes with its parameters/)
    fails(`behaviour b${where} and none(for cell(x: a) in all(cell()) where a == z) {}`, /unknown name `z`/)
    fails(`behaviour b${where} { assert len(for cell(x: a) in all(cell()) where a == "1") == 1 }`, /can't compare different types/)
    fails(`behaviour b${where} and none(for cell(x: a) in all(cell())) { click cell(x: a, y) }`, /unknown name `a`/)
    fails(`invariant i(x: nat) where some(for cell(x: a) in all(cell(x))) {}`, /needs a `where some\(\.\.\.\)`/)
    assert.doesNotThrow(() => compile(HEADER + `invariant i${where} {
      assert len(for cell(x: a, y: b) in all(around(x, y)) where (a, b) != (x, y) and none(cell(x: a, y: b, state: .open)))
        == len(for cell(x: c) in all(cell(mine: true)))
    }`))
  })

  test('invariants', () => {
    const where = `(x: nat, y: nat) where some(cell(x, y))`
    fails(`invariant i${where} { click cell(x, y) }`, /can only contain `assert`/)
    fails(`invariant i${where} { i(x, y) }`, /can only contain `assert`/)
    fails(`invariant i${where} {} behaviour b${where} { i(x, y) }`, /`i` is an invariant: it's checked after every action/)
    fails(`invariant i(x: nat) { }`, /invariant `i` needs a `where some/)
    fails(`invariant i${where} { assert some(cell(x: z, y)) }`, /unknown name `z`/)
  })
})

describe('inputs and match', () => {
  const IN = `enum Input { mouse, key } `
  const W = `where some(cell(x, y))`

  test('an enum no some(...) reads is an input, with every combination of cases', () => {
    const m = compile(HEADER + IN + `
      behaviour one(x: nat, y: nat, input: Input) ${W} {}
      behaviour two(a: Input, b: Input) {}
      behaviour read(x: nat, y: nat, state: State) where some(cell(x, y, state)) {}`)
    assert.deepEqual(m.one.cases, [{ input: 'mouse' }, { input: 'key' }])
    assert.equal(m.two.cases.length, 4)
    assert.deepEqual(m.read.cases, [{}])
  })

  test('any other type no some(...) reads is generated', () => {
    const m = compile(HEADER + IN + `
      behaviour mix(x: nat, y: nat, on: bool, input: Input, text: string, raw: rawstring, n: nat) ${W} and none(cell(x: n, y)) {}
      behaviour read(x: nat, y: nat) ${W} {}`)
    assert.deepEqual(m.mix.generated, [{ name: 'on', type: 'bool' }, { name: 'text', type: 'string' }, { name: 'raw', type: 'rawstring' }, { name: 'n', type: 'nat' }])
    assert.deepEqual(m.mix.cases, [{ input: 'mouse' }, { input: 'key' }])
    assert.deepEqual(m.read.generated, [])
  })

  test('a range no some(...) reads is an input, with every value in it', () => {
    const m = compile(HEADER + `
      behaviour b(x: nat, y: nat, d: 1..=3, e: 0..2) ${W} {}
      behaviour read(x: nat, y: nat) where some(cell(x, y)) {}`)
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
    assert.doesNotThrow(() => compile(HEADER + `invariant i(x: 1..=9, y: nat) where some(cell(x, y)) { assert x != 0 }`))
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
    fails(b(`match input { .mouse {} .key { click cell(x: z, y) } }`), /unknown name `z`/)
  })
})

describe('patterns, for the debugger', () => {
  test('a parameter is read off the page, unless it goes through arithmetic, a pattern that calls itself, or only some of a | b', () => {
    const m = compile(HEADER + `
      pattern cascade(x: nat, y: nat) is
        cell(x, y)
          | cascade(x: x1, y: y1)
              for cell(x: x1, y: y1) in all(around(x, y, state: .init))
              where none(around(x, y, mine: true))
      pattern either(x: nat, state: State, on: bool) is cell(x, state) | cell(state, mine: on)
      pattern unused(n: nat) is <b />
      pattern plain is <b />`)
    const kinds = (name: string) => m[name].params.map((p: { name: string; kind: string }) => `${p.name}: ${p.kind}`)
    assert.deepEqual(kinds('cell'), ['x: page', 'y: page', 'state: page', 'mine: page'])
    assert.deepEqual(kinds('around'), ['x: nat', 'y: nat', 'state: page', 'mine: page'])
    assert.deepEqual(kinds('cascade'), ['x: nat', 'y: nat'])
    assert.deepEqual(kinds('either'), ['x: nat', 'state: page', 'on: bool'])
    assert.deepEqual(kinds('unused'), ['n: nat'])
    assert.deepEqual(kinds('plain'), [])
  })
})
