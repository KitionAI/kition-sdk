#!/usr/bin/env node
/**
 * The picture around a stroke stays on the canvas (`picture.ts`; GitHub CI runs it,
 * `pnpm test:editor:picture`). WebKit on Linux dropped it: a canvas kept on the graphics card lost all
 * but the part written into it after it had been drawn into another. Each browser paints twice: as the
 * editor does, which must lose nothing, and with every canvas where the browser puts it, which only
 * says whether this browser still has the fault the editor goes round.
 *
 * `node picture.mjs [chromium|webkit|all] [strokes]` (default: all, 120).
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, webkit } from '@playwright/test'
import { createServer } from 'vite'

const here = path.dirname(fileURLToPath(import.meta.url))
const sdk = path.resolve(here, '..', '..', '..')
const which = process.argv[2] ?? 'all'
const strokes = Number(process.argv[3] ?? 120)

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

let failures = 0
for (const name of which === 'all' ? ['chromium', 'webkit'] : [which]) {
  const browser = await (name === 'webkit' ? webkit : chromium).launch()
  for (const plain of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    if (plain) await page.addInitScript(browsersChoice)
    try {
      await page.goto(`${origin}/picture.html`)
      await page.waitForFunction(() => typeof window.strokes === 'function')
      const { losses, drawMs } = await page.evaluate((count) => window.strokes(count), strokes)
      const said = `lost the picture after ${losses} of ${strokes} strokes, ${drawMs.toFixed(2)} ms a frame of a drag`
      if (plain) console.log(`     ${name}, canvases where the browser puts them: ${said}`)
      else {
        if (losses) failures += 1
        console.log(`${losses ? 'FAIL' : 'PASS'} ${name}: ${said}`)
      }
    } catch (error) {
      failures += 1
      console.log(`FAIL ${name}${plain ? ' (canvases where the browser puts them)' : ''}: ${error instanceof Error ? error.stack : String(error)}`)
    } finally {
      await page.close()
    }
  }
  await browser.close()
}
await server.close()
process.exit(failures ? 1 : 0)
