import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

function cli(spec: string, app: string): Promise<{ code: number; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'spec-'))
  writeFileSync(join(dir, 'a.spec'), spec)
  writeFileSync(join(dir, 'a.html'), app)
  return new Promise((resolve) =>
    execFile('npx', ['tsx', 'src/cli.ts', join(dir, 'a.spec'), join(dir, 'a.html'), '--runs', '2'], (e, stdout, stderr) =>
      resolve({ code: e ? Number(e.code) : 0, out: stdout + stderr }),
    ),
  )
}

test('0: everything passed', async () => {
  const { code, out } = await cli(`behaviour b() { assert some(<p />) }`, '<p>')
  assert.deepEqual([code, out], [0, 'behaviours\n  ✓ b\n\n2 runs\n'])
})

test('1: something failed, and the same failure is shown once', async () => {
  const { code, out } = await cli(`behaviour b() { assert none(<p />) }`, '<p>')
  assert.equal(code, 1)
  assert.match(out, /^behaviours\n {2}✗ b\n\nfailed\n {2}assert failed\n {4}at .*a\.spec:1: behaviour b.*\n {4}in b with \{\}\n\n2 runs\n$/)
})

test('1: an app that looks for `:hover` gets a note', async () => {
  const { out } = await cli(`behaviour b() { hover <p /> assert none(<p />) }`, `<p onmouseover="this.matches(':hover')">x</p>`)
  assert.match(out, /note: the app's script looked for `:hover`/)
})

test('1: a failure in a called behaviour is shown once, without its callers', async () => {
  const { out } = await cli(`behaviour caller() { called() } behaviour called() { assert none(<p />) }`, '<p>')
  assert.match(out, /^behaviours\n {2}✗ caller\n {2}✗ called\n\nfailed\n {2}assert failed\n {4}at .*\n {4}in called with \{\}\n\n4 runs\n$/)
})

test('1: a failure with any text shows words, also for a rawstring', async () => {
  const { out } = await cli(`behaviour b(s: rawstring) { type s <input /> assert none(<input />) }`, '<input>')
  assert.match(out, /in b with \{"s":"[a-z]+( [a-z]+)*"\}/)
})

test('1: something was never checked', async () => {
  const { code, out } = await cli(`behaviour b() where some(<b />) {} invariant i() where some(<i />) { assert none(<p />) }`, '<p>')
  assert.deepEqual([code, out], [1, 'invariants\n  ? i\n\nbehaviours\n  ? b\n\nnever checked\n  ? i\n  ? b\n\n0 runs\n'])
})

test('a behaviour with enum inputs is one line', async () => {
  const { code, out } = await cli(`enum E { x, y } behaviour b(e: E, f: E) {}`, '<p>')
  assert.deepEqual([code, out], [0, 'behaviours\n  ✓ b\n\n8 runs\n'])
})

test('1: only one enum case was never checked', async () => {
  const { code, out } = await cli(`enum E { x, y } behaviour b(e: E) where e == .x {}`, '<p>')
  assert.deepEqual([code, out], [1, 'behaviours\n  ? b\n\nnever checked\n  ? b(e: .y)\n\n2 runs\n'])
})

test('1: a broken invariant fails, and so does the behaviour that broke it', async () => {
  const { code, out } = await cli(`invariant fine() { assert some(<p />) } invariant i() { assert none(<b />) } behaviour b() { click <p /> }`,
    `<p onclick="this.innerHTML = '<b></b>'">x</p>`)
  assert.equal(code, 1)
  assert.match(out, /^invariants\n {2}✓ fine\n {2}✗ i\n\nbehaviours\n {2}✗ b\n\nfailed\n {2}assert failed\n {4}at .*\n {4}in b with \{\}\n {4}in i, after click \(line 1\) with \{\}\n\n2 runs\n$/)
})

test('2: a mistake in the spec', async () => {
  const { code, out } = await cli(`behaviour b() { click nope() }`, '<p>')
  assert.equal(code, 2)
  assert.match(out, /a\.spec:1: unknown pattern `nope`/)
})
