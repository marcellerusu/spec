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
  assert.deepEqual([code, out], [0, '✓ b: 2 passed, 0 skipped, 0 failed\n'])
})

test('1: something failed, and the same failure is shown once', async () => {
  const { code, out } = await cli(`behaviour b() { assert none(<p />) }`, '<p>')
  assert.equal(code, 1)
  assert.match(out, /^✗ b: 0 passed, 0 skipped, 2 failed\n {4}assert failed\n {6}at .*a\.spec:1: behaviour b.*\n {6}in b with \{\}\n$/)
})

test('1: an app that looks for `:hover` gets a note', async () => {
  const { out } = await cli(`behaviour b() { hover <p /> assert none(<p />) }`, `<p onmouseover="this.matches(':hover')">x</p>`)
  assert.match(out, /note: the app's script looked for `:hover`/)
})

test('1: something was never checked', async () => {
  const { code, out } = await cli(`behaviour b() where some(<b />) {}`, '<p>')
  assert.equal(code, 1)
  assert.match(out, /^\? b: 0 passed, 2 skipped, 0 failed\n {4}never checked/)
})

test('2: a mistake in the spec', async () => {
  const { code, out } = await cli(`behaviour b() { click nope() }`, '<p>')
  assert.equal(code, 2)
  assert.match(out, /a\.spec:1: unknown pattern `nope`/)
})
