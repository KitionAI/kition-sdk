// A smoke test of a kit's editor in each display mode (kit-editor's EditorFrame), through the kit's
// development host. For Menus and Classic it opens dev.html with only that mode allowed
// (`?modes=<mode>`), checks the frame shows that mode, and reports page errors. With both allowed
// (`?modes=menus,classic`) it then chooses Classic and Menus from the mode rows of the top bar's More
// menu and checks each shows. The kit passes Playwright's browser type and Vite's createServer (it has them
// installed):
//
//   import { chromium, webkit } from 'playwright'
//   import { createServer } from 'vite'
//   import { runModeSmoke } from '@kition/kit-dev-host/mode-smoke'
//   await runModeSmoke({ kit: 'kit.doc', config: new URL('../vite.config.ts', import.meta.url).pathname, browser: process.argv[2] === 'webkit' ? webkit : chromium, createServer })
//
// At the editor widths Kition gives a kit (1165 and 749 px: 1440 and 1024 px windows less its
// sidebar) it opens the editor in Classic with both modes allowed (`?modes=classic,menus`) and
// checks that Classic still shows (its ribbon gives way in steps, so the frame does not step down
// to Menus). With KUI_SHOTS set to a folder it saves `<kit>-classic-<width>.png` there.
//
// An editor whose tabs come from the engine's commands draws them a moment after the file opens:
// each step waits for the frame's tabs (up to 5 s) before reading the mode. An editor without tabs or with only menus and no declared display mode
// shows Menus whatever mode is chosen, and no mode rows in More; the smoke expects that of it.
//
// Prints PASS or FAIL per step; sets a failing exit code when a step failed. Each page is watched
// with watchPage (./watchPage.mjs): a crash, or a close the smoke did not make, prints the step
// running then.

import { mkdir } from 'node:fs/promises'
import { watchPage } from './watchPage.mjs'

/** Wait for tabs that support Classic, including those built after the engine opens. */
async function hasRibbonTabs(frame) {
  try {
    await frame.locator('.kui-frame-top:not([data-menus-only]) :is([role="tab"], .kui-menu-bar-item)').first().waitFor({ state: 'attached', timeout: 5000 })
    return true
  } catch {
    return false
  }
}

/** The top bar's More button (`action:more`), which holds the display mode rows. */
const moreButton = (frame) => frame.locator('[data-kit-ui-id="action:more"][data-testid$="-more"]')

/** The mode rows in the top bar's More menu: opens it, counts them, and closes it again. */
async function modeRows(frame) {
  const more = moreButton(frame)
  if ((await more.count()) === 0) return 0
  await more.click()
  const rows = await frame.locator('.kui-popover [data-testid$="-mode-menus"], .kui-popover [data-testid$="-mode-classic"]').count()
  await more.click()
  return rows
}

/** The frame's shown mode once it is `wanted` (or after 3 s, whatever it is then). */
async function modeOnce(page, wanted) {
  const kitFrame = await (await page.$('#kit')).contentFrame()
  await kitFrame.waitForFunction((mode) => document.querySelector('.kui-app')?.getAttribute('data-mode') === mode, wanted, { timeout: 3000 }).catch(() => undefined)
  return kitFrame.evaluate(() => document.querySelector('.kui-app')?.getAttribute('data-mode') ?? null)
}

/** Runs the smoke; `locale` is the dev page's `?locale=`. */
export async function runModeSmoke({ kit, config, browser: type, createServer, locale = 'en-US' }) {
  const server = await createServer({ configFile: config, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  const browser = await type.launch()
  let failures = 0
  const step = (name, ok, detail = '') => {
    if (!ok) failures += 1
    console.log(`${ok ? 'PASS' : 'FAIL'} ${kit} ${name}${detail ? ` - ${detail}` : ''}`)
  }
  /** Opens dev.html with `modes` at `width`; answers the page, its kit frame, its errors, and its watch. */
  const open = async (modes, width, name) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } })
    const page = await context.newPage()
    const watch = watchPage(page, { name: kit })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    watch.step(`${name}: open the editor`)
    await page.goto(`${origin}/dev.html?modes=${modes}&locale=${locale}`)
    // Open once the host holds its connection: the status line says " open in " in the same step, and
    // the document's first change replaces it before a frame may be drawn.
    await page.waitForFunction(() => Boolean(window.devHost?.connection()), null, { timeout: 90000 })
    const frame = page.frameLocator('#kit')
    return { context, page, frame, errors, watch, tabs: await hasRibbonTabs(frame) }
  }
  const close = async ({ context, watch, frame, tabs }, name) => {
    if (!tabs) {
      step(`${name}: no mode button`, (await frame.locator('.kui-mode-button').count()) === 0)
      step(`${name}: no mode rows in More`, (await modeRows(frame)) === 0)
      step(`${name}: no ribbon command area`, (await frame.locator('.kui-ribbon-body').count()) === 0)
    }
    watch.step(`${name}: close the context`)
    await context.close()
    watch.stop()
  }
  try {
    for (const mode of ['menus', 'classic']) {
      const opened = await open(mode, 1440, mode)
      // Without ribbon tabs every mode draws as Menus.
      const expected = opened.tabs ? mode : 'menus'
      const shown = await modeOnce(opened.page, expected)
      step(`${mode}: shows ${expected}${opened.tabs ? '' : ' (no ribbon tabs)'}`, shown === expected, shown ?? 'no frame')
      step(`${mode}: no page errors`, opened.errors.length === 0, opened.errors.join('; '))
      await close(opened, mode)
    }
    {
      const opened = await open('menus,classic', 1440, 'mode menu')
      const { page, frame } = opened
      if (opened.tabs) {
        for (const mode of ['classic', 'menus']) {
          opened.watch.step(`mode menu: choose ${mode}`)
          await moreButton(frame).click()
          await frame.locator(`.kui-popover [data-testid$="-mode-${mode}"]`).click()
          const shown = await modeOnce(page, mode)
          step(`mode menu: choosing ${mode} shows it`, shown === mode, shown ?? 'no frame')
        }
      } else step('mode menu: an editor without ribbon tabs shows Menus', (await modeOnce(page, 'menus')) === 'menus')
      step('mode menu: no page errors', opened.errors.length === 0, opened.errors.join('; '))
      await close(opened, 'mode menu')
    }
    const shots = process.env.KUI_SHOTS
    if (shots) await mkdir(shots, { recursive: true })
    for (const width of [1165, 749]) {
      const opened = await open('classic,menus', width, `classic ${width}`)
      const { page, tabs } = opened
      // The ribbon gives way a step per drawing, and the frame steps down after that.
      await page.waitForTimeout(800)
      const shown = await modeOnce(page, tabs ? 'classic' : 'menus')
      if (tabs) step(`classic ${width}: Classic fits (the ribbon gives way, the frame does not step down)`, shown === 'classic', shown ?? 'no frame')
      else step(`classic ${width}: an editor without ribbon tabs shows Menus`, shown === 'menus', shown ?? 'no frame')
      if (shots) await page.screenshot({ path: `${shots}/${kit}-classic-${width}.png` })
      step(`classic ${width}: no page errors`, opened.errors.length === 0, opened.errors.join('; '))
      await close(opened, `classic ${width}`)
    }
  } finally {
    await browser.close()
    await server.close()
  }
  if (failures) process.exitCode = 1
}
