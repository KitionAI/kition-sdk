#!/usr/bin/env node
/**
 * The picture around a stroke stays on the canvas (`picture.ts`; GitHub CI runs it,
 * `pnpm test:editor:picture`). WebKit on Linux dropped it: a canvas kept on the graphics card lost all
 * but the part written into it after it had been drawn into another. It is painted as a person does:
 * in a frame, with the tool's outline over the picture, a screenshot while the button is down, and a
 * pause after each stroke. Chromium and WebKit must lose nothing. WebKit then paints with every
 * canvas where the browser puts it, which only says whether it still has the fault the editor goes
 * round.
 *
 * `node picture.mjs [chromium|webkit|all] [strokes]` (default: all, 40).
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, webkit } from '@playwright/test'
import { createServer } from 'vite'

const here = path.dirname(fileURLToPath(import.meta.url))
const sdk = path.resolve(here, '..', '..', '..')
const which = process.argv[2] ?? 'all'
const strokes = Number(process.argv[3] ?? 40)

const server = await createServer({ root: here, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, fs: { allow: [sdk] } } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`

/** Every 2D canvas is kept where the browser puts it by itself. */
function browsersChoice() {
  const get = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (kind) {
    return get.call(this, kind)
  }
}

/** Paints in a new page of `browser`: after how many strokes a part of the picture was gone. */
async function paint(browser, plain) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  try {
    if (plain) await page.addInitScript(browsersChoice)
    await page.setContent(`<body style="margin: 0"><iframe src="${origin}/picture.html" style="border: 0; width: 1200px; height: 800px"></iframe></body>`)
    const kit = await (await page.waitForSelector('iframe')).contentFrame()
    await kit.waitForFunction(() => typeof window.painter === 'object')
    let losses = 0
    for (let stroke = 0; stroke < strokes; stroke += 1) {
      await kit.evaluate((index) => window.painter.press(index), stroke)
      await page.screenshot({ clip: { x: 500, y: 300, width: 40, height: 40 } })
      const lost = await kit.evaluate(() => window.painter.release())
      await page.screenshot({ clip: { x: 500, y: 300, width: 40, height: 40 } })
      if (lost) losses += 1
    }
    return losses
  } finally {
    await page.close()
  }
}

let failures = 0
for (const name of which === 'all' ? ['chromium', 'webkit'] : [which]) {
  const browser = await (name === 'webkit' ? webkit : chromium).launch()
  try {
    const losses = await paint(browser, false)
    if (losses) failures += 1
    console.log(`${losses ? 'FAIL' : 'PASS'} ${name}: lost the picture after ${losses} of ${strokes} strokes`)
    if (name === 'webkit') console.log(`     ${name}, canvases where the browser puts them: lost the picture after ${await paint(browser, true)} of ${strokes} strokes`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${name}: ${error instanceof Error ? error.stack : String(error)}`)
  } finally {
    await browser.close()
  }
}
await server.close()
process.exit(failures ? 1 : 0)
