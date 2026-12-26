import assert from 'node:assert/strict'

/**
 * How the browser holds the bitmap of a rendered frame, read from the browser itself
 * (`getContextAttributes`) and not from what the editor asked for: in memory
 * (`willReadFrequently`) in WebKit on Linux, which loses a picture it keeps on the graphics card
 * when a stroke's area is written into it, and as the browser likes everywhere else (case
 * regressions/issue-canvas-picture-lost-linux-webkit). Playwright's WebKit is no build of Apple's on
 * any system, so the editor treats it as the one on Linux everywhere, whatever it calls itself.
 */
export async function frameBitmap(browser, origin, name) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
  try {
    await page.addInitScript(() => {
      window.frameBitmaps = []
      const draw = CanvasRenderingContext2D.prototype.drawImage
      CanvasRenderingContext2D.prototype.drawImage = function (source, ...rest) {
        // A bitmap no page shows, drawn into the canvas on the screen, is a frame.
        if (source instanceof HTMLCanvasElement && !source.isConnected && this.canvas.isConnected) window.frameBitmaps.push(source.getContext('2d').getContextAttributes().willReadFrequently)
        return draw.call(this, source, ...rest)
      }
    })
    await page.goto(`${origin}/host.html`)
    await page.frameLocator('#kit').getByTestId('typing-canvas').waitFor()
    const frame = await (await page.$('#kit')).contentFrame()
    await frame.waitForFunction(() => window.frameBitmaps.length > 0, null, { timeout: 60_000 })
    const seen = await frame.evaluate(() => ({ held: window.frameBitmaps, platform: navigator.platform, userAgent: navigator.userAgent }))
    console.log('Frame bitmap in %s on %s: willReadFrequently %j (%s, %s)', name, process.platform, seen.held[0], seen.platform, seen.userAgent)
    const inMemory = name === 'webkit'
    assert(seen.held.every((held) => held === inMemory), `${name}: willReadFrequently is ${JSON.stringify(seen.held)} for the frames' bitmaps, expected ${inMemory}`)
  } finally {
    await page.close()
  }
}
