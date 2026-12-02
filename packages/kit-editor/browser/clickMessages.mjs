import assert from 'node:assert/strict'

/** Count every request across the worker boundary, including delayed frame reads. */
export async function clickMessages(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } })
  try {
    await page.addInitScript(() => {
      const log = []
      const pending = new Set()
      let last = performance.now()
      window.clickTrace = { log, quiet: () => !pending.size && performance.now() - last > 300 }
      const post = Worker.prototype.postMessage
      const watched = new WeakSet()
      Worker.prototype.postMessage = function (message, ...rest) {
        if (message.request) {
          if (!watched.has(this)) {
            watched.add(this)
            this.addEventListener('message', ({ data }) => {
              if (pending.delete(data.id)) last = performance.now()
            })
          }
          const r = message.request
          log.push(r.command ?? (r.name === 'pointer' ? JSON.parse(r.args[0]).action : r.name ?? r.method))
          pending.add(message.id)
          last = performance.now()
        }
        return post.call(this, message, ...rest)
      }
    })
    await page.goto(origin + '/host.html?comments=1')
    const kit = page.frameLocator('#kit')
    const button = kit.getByTestId('typing-comments')
    await button.waitFor()
    const frame = await (await page.$('#kit')).contentFrame()
    await frame.waitForFunction(() => window.clickTrace.log.includes('comment.list'))
    const clicks = []
    for (const panel of ['closed', 'open']) {
      if (panel === 'open') {
        await button.click()
        await kit.getByTestId('typing-comments-panel').waitFor()
      }
      const box = await kit.getByTestId('typing-canvas').boundingBox()
      await frame.waitForFunction(() => window.clickTrace.quiet())
      await frame.evaluate(() => { window.clickTrace.log.length = 0 })
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await frame.waitForFunction(() => window.clickTrace.log.includes('up') && window.clickTrace.quiet())
      const messages = await frame.evaluate(() => window.clickTrace.log)
      console.log('Click with comments %s: %d messages %j', panel, messages.length, messages)
      clicks.push(messages)
    }
    for (const messages of clicks) {
      assert(messages.includes('down'))
      assert(!messages.includes('comment.list'))
      assert(messages.every((id) => ['move', 'down', 'up', 'toolState', 'disabledCommands'].includes(id)))
      assert(messages.length <= 5)
    }
  } finally {
    await page.close()
  }
}
