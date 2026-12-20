// Opens a browser with the runner (run.ts) in it. After that, Node only calls it and waits for the results.

import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { chromium } from 'playwright'
import type { debug } from './debug.ts'
import type { runSpec } from './run.ts'

/** A browser with an empty page, and `entry` and everything it imports in it, as one script that defines `runner`. */
export async function load(entry: string, headless: boolean) {
  const file = fileURLToPath(new URL(entry, import.meta.url))
  const script = buildSync({ entryPoints: [file], bundle: true, write: false, format: 'iife', globalName: 'runner' }).outputFiles[0].text

  // a window that fits the app (1280 wide) and the debugger's panel
  const browser = await chromium.launch({ headless, args: headless ? [] : ['--window-size=1720,840'] })
  const page = await browser.newPage(headless ? {} : { viewport: null })
  // an empty page with a real address, because localStorage needs one
  await page.route('http://app.test/', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto('http://app.test/')
  await page.addScriptTag({ content: script })
  return { browser, page }
}

export async function openRunner() {
  const { browser, page } = await load('./run.ts', true)
  return {
    run: (...args: Parameters<typeof runSpec>) =>
      page.evaluate((args) => (globalThis as unknown as { runner: { runSpec: typeof runSpec } }).runner.runSpec(...args), args),
    close: () => browser.close(),
    /** for tests, which call the runner's other functions */
    page,
  }
}

/** Opens the debugger in a browser that can be seen, and waits until its window is closed. */
export async function openDebugger(...args: Parameters<typeof debug>) {
  const { browser, page } = await load('./debug.ts', false)
  const closed = new Promise((resolve) => (page.on('close', resolve), browser.on('disconnected', resolve)))
  await page.evaluate((args) => (globalThis as unknown as { runner: { debug: typeof debug } }).runner.debug(...args), args)
  await closed
  await browser.close()
}
