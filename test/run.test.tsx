import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { compile } from '../src/lang/compile.ts'
import { run } from '../src/run.ts'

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
})
