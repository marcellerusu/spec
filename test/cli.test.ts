import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

/** Two walks from seed 1, unless `args` says otherwise. */
function cli(spec: string, app: string, args: string[] = []): Promise<{ code: number; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'spec-'))
  writeFileSync(join(dir, 'a.spec'), spec)
  writeFileSync(join(dir, 'a.html'), app)
  return new Promise((resolve) =>
    execFile('npx', ['tsx', 'src/cli.ts', join(dir, 'a.spec'), join(dir, 'a.html'), '--walks', '2', '--seed', '1', ...args], (e, stdout, stderr) =>
      resolve({ code: e ? Number(e.code) : 0, out: stdout + stderr }),
    ),
  )
}

/** The end of a failure: the command that runs its walk again. */
const RERUN = String.raw` {4}rerun: npx tsx src\/cli\.ts \S+a\.spec \S+a\.html --seed [12] --walks 1\n`

test('0: everything passed, with how often each one ran', async () => {
  const { code, out } = await cli(`behaviour b() { assert some(<p />) }`, '<p>')
  assert.deepEqual([code, out], [0, 'behaviours\n  ✓ b ×40\n\n2 walks, 40 steps, seed 1\n'])
})

test('1: something failed, and the same failure is shown once, with its steps and the command that runs it again', async () => {
  const { code, out } = await cli(`behaviour b() { assert none(<p />) }`, '<p>')
  assert.equal(code, 1)
  assert.match(out, new RegExp(String.raw`^behaviours\n {2}✗ b ×0\n\nfailed\n {2}assert failed\n {4}at .*a\.spec:1: behaviour b.*\n {4}in b with \{\}\n {4}after 1 step\. The last one fails:\n {6}b\(\)\n${RERUN}\n2 walks, 2 steps, seed 1\n$`))
})

test('1: an app that looks for `:hover` gets a note', async () => {
  const { out } = await cli(`behaviour b() { hover <p /> assert none(<p />) }`, `<p onmouseover="this.matches(':hover')">x</p>`)
  assert.match(out, /note: the app's script looked for `:hover`/)
})

test('1: a failure in a called behaviour is shown once, without its callers', async () => {
  const { out } = await cli(`behaviour caller() { called() } behaviour called() { assert none(<p />) }`, '<p>')
  assert.match(out, new RegExp(String.raw`^behaviours\n {2}✗ caller ×0\n {2}✗ called ×0\n\nfailed\n {2}assert failed\n {4}at .*\n {4}in called with \{\}\n {4}after 1 step\. The last one fails:\n {6}called\(\)\n${RERUN}\n2 walks, 2 steps, seed 1\n$`))
})

test('1: a failure shows short names for generated strings, also for a rawstring', async () => {
  const { out } = await cli(`behaviour b(s: rawstring) { type s <input /> assert none(<input />) }`, '<input>')
  assert.match(out, /in b with \{"s":"s 1"\}\n {4}after 1 step\. The last one fails:\n {6}b\(s: "s 1"\)\n/)
})

test('1: something was never checked', async () => {
  const { code, out } = await cli(`behaviour b() where some(<b />) {} invariant i() where some(<i />) { assert none(<p />) }`, '<p>')
  assert.deepEqual([code, out], [1, 'invariants\n  ? i ×0\n\nbehaviours\n  ? b ×0\n\nnever checked\n  ? i\n  ? b\n\n2 walks, 0 steps, seed 1\n'])
})

test('a behaviour with enum inputs is one line', async () => {
  const { code, out } = await cli(`enum E { x, y } behaviour b(e: E, f: E) {}`, '<p>')
  assert.deepEqual([code, out], [0, 'behaviours\n  ✓ b ×40\n\n2 walks, 40 steps, seed 1\n'])
})

test('1: only one enum case was never checked', async () => {
  const { code, out } = await cli(`enum E { x, y } behaviour b(e: E) where e == .x {}`, '<p>')
  assert.deepEqual([code, out], [1, 'behaviours\n  ? b ×40\n\nnever checked\n  ? b(e: .y)\n\n2 walks, 40 steps, seed 1\n'])
})

test('1: a broken invariant fails, and so does the behaviour that broke it', async () => {
  const { code, out } = await cli(`invariant fine() { assert some(<p />) } invariant i() { assert none(<b />) } behaviour b() { click <p /> }`,
    `<p onclick="this.innerHTML = '<b></b>'">x</p>`)
  assert.equal(code, 1)
  assert.match(out, new RegExp(String.raw`^invariants\n {2}✓ fine ×4\n {2}✗ i ×2\n\nbehaviours\n {2}✗ b ×0\n\nfailed\n {2}assert failed\n {4}at .*\n {4}in b with \{\}\n {4}in i, after click \(line 1\) with \{\}\n {4}after 1 step\. The last one fails:\n {6}b\(\)\n${RERUN}\n2 walks, 2 steps, seed 1\n$`))
})

test('1: an invariant broken on page load has no steps', async () => {
  const { out } = await cli(`invariant i() { assert none(<p />) } behaviour b() {}`, '<p>')
  assert.match(out, new RegExp(String.raw`\n {4}in i, on page load with \{\}\n${RERUN}\n`))
})

test('the rerun command has --steps when it is not the default', async () => {
  const { out } = await cli(`behaviour b() { assert none(<p />) }`, '<p>', ['--steps', '3'])
  assert.match(out, /rerun: .* --seed [12] --walks 1 --steps 3\n/)
})

test('2: a mistake in the spec', async () => {
  const { code, out } = await cli(`behaviour b() { click nope() }`, '<p>')
  assert.equal(code, 2)
  assert.match(out, /a\.spec:1: unknown pattern `nope`/)
})

test('2: an option there is no such thing as', async () => {
  const { code, out } = await cli(`behaviour b() {}`, '<p>', ['--runs', '3'])
  assert.equal(code, 2)
  assert.match(out, /usage: tsx src\/cli\.ts <app\.spec> <app\.html> \[--walks N\] \[--steps N\] \[--seed N\]/)
})
