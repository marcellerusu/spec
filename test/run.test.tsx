import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { compile } from '../src/lang/compile.ts'
import { run, verdict } from '../src/run.ts'

describe('run', () => {
  test('a run starts with the mouse off the page', async () => {
    const app = `<body data-n="0"><button style="position: fixed; inset: 0"></button><script>
      onkeydown = () => (document.body.dataset.n = document.querySelector('button:hover') ? 1 : 2)</script>`
    const results = await run(
      compile(`behaviour over() { hover <button /> keypress .up assert some(<body data-n={1} />) }
        behaviour off() { keypress .up assert some(<body data-n={2} />) }`),
      `data:text/html,${encodeURIComponent(app)}`,
      { runs: 2, concurrency: 1 },
    )
    assert.deepEqual(results.map((r) => [r.name, r.passed]), [['over', 2], ['off', 2]])
  })

  test('every case of an input is run and reported on its own', async () => {
    const results = await run(
      compile(`enum Input { mouse, key }
        behaviour inner(input: Input) { match input { .mouse {} .key { assert some(<nope />) } } }
        behaviour outer(input: Input) { inner(input) }`),
      'data:text/html,<p>',
      { runs: 3, concurrency: 1 },
    )
    assert.deepEqual(results.map((r) => [r.name, r.passed, r.failed, r.calledBy]), [
      ['inner(input: .mouse)', 3, 0, [{ name: 'outer(input: .mouse)', passed: 3, failed: 0 }]],
      ['inner(input: .key)', 0, 3, [{ name: 'outer(input: .key)', passed: 0, failed: 3 }]],
      ['outer(input: .mouse)', 3, 0, []],
      ['outer(input: .key)', 0, 3, []],
    ])
  })

  test('only what was checked, directly or by a call, is a success', async () => {
    const results = await run(
      compile(`behaviour never() where some(<nope />) {}
        behaviour called() where some(<b />) {}
        behaviour caller() { keypress .up called() }
        behaviour fails() { assert some(<nope />) }
        invariant unmatched(x: nat) where some(<nope data-x={x} />) { assert some(<p />) }`),
      `data:text/html,${encodeURIComponent(`<p><script>onkeydown = () => document.body.append(document.createElement('b'))</script>`)}`,
      { runs: 2, concurrency: 1 },
    )
    assert.deepEqual(results.map((r) => [r.name, r.passed, verdict(r)]), [
      ['never', 0, '?'],
      ['called', 0, '✓'], // skipped on its own, but `caller` ran it
      ['caller', 2, '✓'],
      ['fails', 0, '✗'],
      ['unmatched', 0, '?'],
    ])
  })
})
