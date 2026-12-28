// EM33: the viewer on the typing kit, with a host that supplies the viewer settings.
//
//   node packages/embed/browser/viewer-display.mjs [chromium|webkit|all]     (default: chromium)
import assert from 'node:assert/strict'
import path from 'node:path'
import { runOnTypingKit } from '@kition/kit-editor/testing/typing-kit'
import { expect } from '@playwright/test'

const embed = path.dirname(import.meta.dirname)

async function viewerDisplay(page, origin) {
  // Only the host page is synthetic. The embed, frame, engine and theme are served by Vite.
  const url = new URL('display-test.html', origin).href
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<main style="position:fixed;inset:0"></main>' }))
  await page.goto(url)
  await page.evaluate(async ({ embed, origin }) => {
    const { KitionViewer } = await import('/@fs/' + embed + '/src/index.ts')
    const viewer = await KitionViewer.mount(document.querySelector('main'), {
      file: { id: 'sample', name: 'Sample.typing' },
      kits: [{ id: 'kit.typing', url: origin, extensions: ['.typing'] }],
      storage: {
        read: async () => ({ bytes: new TextEncoder().encode('Sample').buffer, version: '1' }),
        stamp: async () => '1',
      },
      display: { permissions: { copy: false, export: false, download: false, share: false }, watermark: { text: 'Reader · 机密' } },
    })
    await viewer.ready()
    window.viewer = viewer
  }, { embed, origin })
  const frame = page.frameLocator('iframe')
  const watermark = frame.locator('.kui-watermark')
  const main = frame.locator('.kui-frame-main')
  const surface = frame.locator('.kui-canvas-surface')
  await surface.waitFor()
  const checkArea = async () => {
    assert.deepEqual(await watermark.boundingBox(), await main.boundingBox())
    assert.equal(await watermark.locator('pattern text').textContent(), 'Reader · 机密')
    assert.equal(await surface.evaluate(el => {
      const box = el.getBoundingClientRect()
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === el
    }), true, 'the canvas receives input through the mark')
  }
  await checkArea()
  await surface.hover()
  await page.mouse.wheel(0, 120)
  await main.press('Control+=')
  await page.setViewportSize({ width: 760, height: 580 })
  await checkArea()
  await page.evaluate(() => window.viewer.setTheme({ colorScheme: 'dark', tokens: { '--kit-text': '#ccddee' } }))
  await expect(watermark).toHaveCSS('color', 'rgb(204, 221, 238)')
  assert.equal(await surface.evaluate(el => el.dispatchEvent(new Event('copy', { bubbles: true, cancelable: true }))), false)
  // sdk-v3 UI-K7: a right-click that no menu takes shows no browser menu in the viewer.
  const rightClick = el => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  assert.equal(await frame.locator('.kui-frame-top').evaluate(rightClick), false, 'the top bar shows no browser menu')
  assert.equal(await main.evaluate(rightClick), false, 'the document area shows no browser menu')
  await page.evaluate(() => window.viewer.destroy())
  return 'restricted viewer display'
}

process.exit(await runOnTypingKit(process.argv[2] ?? 'chromium', viewerDisplay, [embed]) ? 1 : 0)
