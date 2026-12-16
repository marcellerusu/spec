// Opens a browser with the runner (run.ts) in it. After that, Node only calls it and waits for the results.

import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { chromium } from 'playwright'
import type { runSpec } from './run.ts'

export async function openRunner() {
  // run.ts and everything it imports, as one script that defines `runner`
  const entry = fileURLToPath(new URL('./run.ts', import.meta.url))
  const script = buildSync({ entryPoints: [entry], bundle: true, write: false, format: 'iife', globalName: 'runner' }).outputFiles[0].text

  const browser = await chromium.launch()
  const page = await browser.newPage()
  // an empty page with a real address, because localStorage needs one
  await page.route('http://app.test/', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto('http://app.test/')
  await page.addScriptTag({ content: script })

  return {
    run: (...args: Parameters<typeof runSpec>) =>
      page.evaluate((args) => (globalThis as unknown as { runner: { runSpec: typeof runSpec } }).runner.runSpec(...args), args),
    close: () => browser.close(),
  }
}
