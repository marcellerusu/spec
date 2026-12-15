// its own file: `run` registers the selector engine itself, which can only happen once per process
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { compile } from '../src/lang/compile.ts'
import { report, run } from '../src/run.ts'

const HEADER = `
enum State { init, open, flagged }

pattern cell(x: nat, y: nat, state: State, mine: bool) is
  <any data-x={x} data-y={y} data-state={state} data-is-mine={mine} />

pattern around(x: nat, y: nat, state: State, mine: bool) is
  <any data-x={(x - 1)..=(x + 1)} data-y={(y - 1)..=(y + 1)} data-state={state} data-is-mine={mine} />
`

describe('called behaviours', () => {
  const spec = (assertion: string) =>
    compile(
      HEADER +
        `behaviour child(x: nat, y: nat) where some(cell(x, y, state: .open, _)) { assert ${assertion} }
         behaviour parent(x: nat, y: nat) where some(cell(x, y, state: .init, _)) {
           click cell(x, y, _, _)
           child(x, y)
         }`,
    )
  const url = (onclick: string) =>
    'data:text/html,' + encodeURIComponent(`<!doctype html><b data-x="0" data-y="0" data-state="init" data-is-mine="false" onclick="${onclick}">.</b>`)
  const OPENS = `this.dataset.state = 'open'`

  test('are reported as checked, even when every run of their own is skipped', async () => {
    const results = await run(spec('some(cell(x, y, _, _))'), url(OPENS), { runs: 2 })
    const child = results.find((r) => r.name === 'child')!
    assert.deepEqual([child.passed, child.skipped, child.calledBy], [0, 2, [{ name: 'parent', passed: 2, failed: 0 }]])
    assert.match(report(results), /✓ child: 0 passed, 2 skipped, 0 failed\n    called by parent: 2 passed, 0 failed/)
    assert.doesNotMatch(report(results), /nothing was checked/)
  })

  test('are marked as failing when a call fails', async () => {
    const results = await run(spec('none(cell(x, y, _, _))'), url(OPENS), { runs: 2 })
    assert.match(report(results), /✗ child: .*\n    called by parent: 0 passed, 2 failed/)
  })

  test('fail the caller when their where does not hold after an action', async () => {
    const results = await run(spec('some(cell(x, y, _, _))'), url(''), { runs: 2 })
    assert.match(report(results), /\? child/)
    assert.match(report(results), /✗ parent: 0 passed, 0 skipped, 2 failed\n    the `where` of child doesn't hold/)
  })
})

describe('invariants', () => {
  const spec = compile(
    HEADER +
      `behaviour open(x: nat, y: nat) where some(cell(x, y, state: .init, _)) {
         click cell(x, y, _, _)
         assert some(cell(x, y, state: .open, _))
       }
       behaviour parent(x: nat, y: nat) where some(cell(x, y, state: .init, _)) { open(x, y) }
       behaviour never(x: nat, y: nat) where some(cell(x, y, state: .flagged, _)) {}
       invariant unique(x: nat, y: nat) where some(cell(x, y, _, _)) { assert len(cell(x, y, _, _)) == 1 }
       invariant no_open_mines(x: nat, y: nat)
         where some(cell(x, y, state: .open, _)) and some(cell(x, y, _, mine: true))
       { assert none(cell(x, y, _, _)) }`,
  )
  const cell = (x: number, onclick: string) =>
    `<b data-x="${x}" data-y="0" data-state="init" data-is-mine="false" onclick="${onclick}">.</b>`
  const url = (onclick: string, copies = 1) =>
    'data:text/html,' + encodeURIComponent('<!doctype html>' + cell(0, onclick).repeat(copies) + cell(1, onclick))
  const OPENS = `this.dataset.state = 'open'`
  const get = (results: Awaited<ReturnType<typeof run>>, name: string) => results.find((r) => r.name === name)!

  test('are checked on load and after every action', async () => {
    const results = await run(spec, url(OPENS), { runs: 2 })
    // 3 behaviours x 2 loads, and a click in 2 of the behaviours
    assert.deepEqual([get(results, 'unique').passed, get(results, 'unique').failed], [10, 0])
    assert.match(report(results), /✓ unique \(invariant\): 10 checks passed, 0 failed/)
  })

  test('are marked ? when nothing on the page ever passes their where', async () => {
    const results = await run(spec, url(OPENS), { runs: 2 })
    assert.match(report(results), /\? no_open_mines \(invariant\): 0 checks passed, 0 failed\n    nothing on the page to check it on: 10 checks/)
  })

  test('a failure after an action is reported under the invariant, not the behaviour', async () => {
    // the report keeps the first failure's trail: one page at a time, parent first, makes that parent's
    const parentFirst = { parent: spec.parent, ...spec }
    const results = await run(parentFirst, url(`${OPENS}; this.after(this.cloneNode(true))`), { runs: 2, concurrency: 1 })
    assert.deepEqual([get(results, 'open').failed, get(results, 'open').stopped, get(results, 'open').calledBy], [0, 2, []])
    assert.equal(get(results, 'unique').failed, 4)
    assert.match(report(results), /✗ unique \(invariant\): 6 checks passed, 4 failed\n    assert failed after click in open \(.*click cell\(x, y, _, _\)\)/)
    assert.match(report(results), /in parent with .*\n      in open with .*\n      in unique with/)
  })

  test('every match is checked, and a page that is wrong on load stops every run', async () => {
    const results = await run(spec, url(OPENS, 2), { runs: 2 })
    assert.equal(get(results, 'unique').failed, 6)
    assert.match(report(results), /assert failed on page load/)
    assert.deepEqual(get(results, 'unique').failures[0].trail, [{ name: 'unique', c: { x: 0, y: 0 } }])
  })

  describe('with a `for` and a `match`', () => {
    // `other` is batched with it, before and after, so their results can't be mixed up
    const looping = compile(
      HEADER +
        `invariant before(x: nat) where some(cell(x, _, _, _)) { assert some(cell(x, _, _, _)) }
         invariant open_has_no_mine() {
           for cell(x, y, state, _) in all(cell(_, _, _, _)) where some(cell(x, y, _, _)) {
             match state {
               .init {}
               .open { assert none(cell(x, y, _, mine: true)) }
               .flagged {}
             }
           }
         }
         invariant after(x: nat) where some(cell(x, _, _, _)) { assert some(cell(x, _, _, _)) }
         behaviour open(x: nat, y: nat) where some(cell(x, y, state: .init, _)) { click cell(x, y, _, _) }`,
    )

    test('hold when every match does', async () => {
      const results = await run(looping, url(OPENS), { runs: 2 })
      for (const name of ['before', 'open_has_no_mine', 'after']) assert.deepEqual([get(results, name).passed, get(results, name).failed], [4, 0])
    })

    test('fail when one match does not, and say which', async () => {
      const results = await run(looping, url(`this.parentNode.lastChild.dataset.state = 'open'; this.parentNode.lastChild.dataset.isMine = true`), { runs: 2 })
      assert.deepEqual([get(results, 'before').failed, get(results, 'after').failed], [0, 0])
      assert.deepEqual([get(results, 'open_has_no_mine').passed, get(results, 'open_has_no_mine').failed], [2, 2])
      assert.equal(get(results, 'open').stopped, 2)
      const { message, trail } = get(results, 'open_has_no_mine').failures[0]
      assert.match(message, /assert failed after click in open/)
      assert.deepEqual(trail.slice(-2).map((t) => t.c), [{}, { x: 1, y: 0, state: 'open' }])
    })
  })

  test('mistakes', () => {
    const fails = (src: string, message: RegExp) => assert.throws(() => compile(HEADER + src), message)
    const where = `(x: nat, y: nat) where some(cell(x, y, _, _))`
    fails(`invariant i${where} { click cell(x, y, _, _) }`, /can only contain `assert`/)
    fails(`invariant i${where} { i(x, y) }`, /can only contain `assert`/)
    fails(`invariant i${where} {} behaviour b${where} { i(x, y) }`, /`i` is an invariant: it's checked after every action/)
    fails(`invariant i(x: nat) { }`, /invariant `i` needs a `where some/)
    fails(`invariant i${where} { assert some(cell(x: z, y, _, _)) }`, /unknown name `z`/)
  })
})
