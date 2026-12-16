// its own file: `run` registers the selector engine itself, which can only happen once per process
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'
import fc from 'fast-check'
import { compile } from '../src/lang/compile.ts'
import { run, verdict } from '../src/run.ts'
import { GENERATORS } from '../src/runtime.ts'

const url = (body: string) => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><body>${body}`)}`

// each value a behaviour ran with, read from the failure it always ends in
const ranWith = async (spec: string, body = '<p>') => {
  const [r] = await run(compile(spec), url(body), { runs: 20 })
  assert.equal(r.failed, 20)
  return r.failures
}

describe('generated values', () => {
  test('strings look the same once they are text on a page', () => {
    for (const s of fc.sample(GENERATORS.string, 5000)) {
      assert.notEqual(s, '')
      assert.equal(s, s.replace(/\s+/g, ' ').trim())
    }
  })

  test('strings and nats can be typed and found again', async () => {
    const spec = compile(`
      behaviour text(s: string) { type s <input /> assert some(<p>{s}</p>) }
      behaviour number(n: nat) { type n <input /> assert some(<p>{n}</p>) and some(<p data-n={n} />) }`)
    const app = `<input><p></p><script>
      const p = document.querySelector('p')
      document.querySelector('input').oninput = (e) => { p.textContent = p.dataset.n = e.target.value }</script>`
    const results = await run(spec, url(app), { runs: 50 })
    assert.deepEqual(results.map((r) => [r.name, r.passed, r.failures]), [['text', 50, []], ['number', 50, []]])
  })

  test('each run gets its own, along with values from the page and enum inputs', async () => {
    const results = await run(
      compile(`enum E { a, b }
        behaviour b(x: nat, e: E, s: string, on: bool) where some(<p data-x={x} />) { only(x, e, s, on) }
        behaviour only(x: nat, e: E, s: string, on: bool) where some(<p data-x={x} />) { click <nope /> }`),
      url(`<p data-x="7">`),
      { runs: 20 },
    )
    assert.deepEqual(results.map((r) => r.name), ['b(e: .a)', 'b(e: .b)', 'only(e: .a)', 'only(e: .b)'])
    for (const r of results) assert.equal(r.failed, 20)
    const { trail } = results[1].failures[0]
    const c = trail[0].c as Record<string, unknown>
    assert.deepEqual([c.x, c.e, typeof c.s, typeof c.on], [7, 'b', 'string', 'boolean'])
    assert.deepEqual(trail[1].c, c) // a called behaviour uses the caller's
  })

  test('are different from run to run', async () => {
    const failures = await ranWith(`behaviour b(s: string) { click <nope>{s}</nope> }`)
    assert.ok(failures.length > 10)
  })

  test('are filtered by the `where`', async () => {
    const [both, never] = await run(
      compile(`behaviour both(on: bool) where none(<p data-on={on} />) { assert none(<p data-on={on} />) }
        behaviour never(s: string) where none(<p />) {}`),
      url(`<p data-on="true">`),
      { runs: 40 },
    )
    assert.equal(both.failed, 0)
    assert.ok(both.passed > 0 && both.skipped > 0)
    assert.equal(never.skipped, 40)
    assert.match(never.skips[0].reason, /passes its `where`.*none\(<p \/>\)/)
  })
})

describe('todo.spec', () => {
  const spec = compile(readFileSync(new URL('../examples/todo.spec', import.meta.url), 'utf8'))
  const app = (show: string) =>
    url(`<input role="textbox">
    <div role="radiogroup">
      <button role="radio" data-kind="all" aria-checked="true">All</button>
      <button role="radio" data-kind="todo" aria-checked="false">To do</button>
      <button role="radio" data-kind="done" aria-checked="false">Done</button>
    </div>
    <ul></ul><script>
      const items = new Set()
      const radios = [...document.querySelectorAll('[role=radio]')]
      let filter = 'all'
      const update = () => {
        for (const radio of radios) radio.setAttribute('aria-checked', radio.dataset.kind === filter)
        for (const li of document.querySelectorAll('li')) {
          const done = li.lastChild.getAttribute('aria-checked') === 'true'
          const hidden = filter !== 'all' && done !== (filter === 'done')
          li.setAttribute('aria-hidden', hidden)
          li.style.display = hidden ? 'none' : ''
        }
      }
      for (const radio of radios) radio.onclick = () => { filter = radio.dataset.kind; update() }
      document.querySelector('input').onkeydown = ({ key, target }) => {
        const text = target.value
        if (key !== 'Enter' || items.has(text)) return
        items.add(text)
        const li = document.createElement('li')
        li.setAttribute('role', 'listitem')
        li.innerHTML = '<span></span><span role="checkbox" aria-checked="false"></span>'
        const [desc, box] = li.children
        desc.${show} = text
        li.onclick = () => { box.setAttribute('aria-checked', box.getAttribute('aria-checked') !== 'true'); update() }
        document.querySelector('ul').append(li)
        update()
      }</script>`)

  test('passes for an app that works', async () => {
    const results = await run(spec, app('textContent'))
    // `check_item` too: the list starts empty, but other behaviours call it
    assert.deepEqual(results.filter((r) => verdict(r) !== '✓').map((r) => [r.name, verdict(r), r.failures]), [])
  })

  test("fails for one that doesn't escape its HTML", async () => {
    const [add] = await run({ add_item: spec.add_item }, app('innerHTML'), { runs: 100 })
    assert.ok(add.failed > 0)
  })
})
