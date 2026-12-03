// The shared editor test of KitCommon 1.0 (docs/platform/sets/common.md, section 9, item 3): on a
// kit's editor with its sample document open, it checks the entries, rows, order, buttons and keys
// of CM-F, CM-C and CM-S that @kition/sdk/editor's frame draws. Every kit runs the same checks.
//
// In a kit's own Playwright test, on the frame (or page) that holds the editor:
//
//   import { checkCommonEditor } from '@kition/sdk/dev-host/common-smoke'
//   const results = await checkCommonEditor(kitFrame, { exports: manifest.exports.length, comments: true, find: true, zoom: true })
//   expect(results.filter((result) => !result.ok)).toEqual([])
//
// or through the kit's development host, as the mode smoke does:
//
//   import { chromium } from 'playwright'
//   import { createServer } from 'vite'
//   import { runCommonSmoke } from '@kition/sdk/dev-host/common-smoke'
//   await runCommonSmoke({ kit: 'kit.board', config: new URL('../vite.config.ts', import.meta.url).pathname, browser: chromium, createServer, expect: { exports: 3 } })
//
// What it checks, each a step that passes or fails with what it found:
// - status-bar (CM-S3): the frame's status bar is there.
// - export-menu, export-key, export-dialog (CM-F7 to CM-F9): with `exports`, the File menu has
//   Export (one row, or Export ▸ by format) and the top bar no export button of its own, Mod+Shift+E
//   opens the export dialog (or, when a kit's command holds that key, File ▸ Export does), it offers
//   `exports` formats, Cancel comes before Export and a typed file name reaches the host. Without
//   exports there is no Export, in the File menu or the top bar.
// - file-menu (CM-S1): the File menu's shared rows are in the order of CM-S1.
// - comments-button, comments-key (CM-C7, CM-C10): with `comments`, the top bar has the comments
//   button and Mod+Alt+M opens the comments panel with a new thread's field.
// - palette-key (CM-S8): Mod+Shift+P opens the command palette; Escape closes it.
// - find-key (CM-S7): with `find`, Mod+F opens the find bar at the top of the content.
// - zoom (CM-S2): with `zoom`, the status bar has the zoom control.
// A shared key a command of the kit holds (CM-T4; the frame names them in `.kui-app`'s
// `data-ceded-keys`) is not pressed: its step passes as ceded. The checks read only what the frame
// draws (Kit UI ids and test id suffixes), never a kit's own.

/** The File menu's shared rows in the order of CM-S1, in English and Chinese. */
export const FILE_MENU_ORDER = [
  ['New from Template…', '从模板新建…'],
  ['Save a Copy…', '保存副本…'],
  ['Import…', '导入…'],
  ['Place…', '置入…'],
  // A row, or the submenu of the formats when there are several.
  ['Export…', '导出…', 'Export', '导出'],
  ['Print…', '打印…'],
  ['Properties…', '属性…'],
]

/**
 * Whether `labels` (a File menu's rows, top to bottom) has the shared rows of CM-S1 in their order:
 * answers the first pair out of order, or null.
 * @param {readonly string[]} labels
 * @returns {[string, string] | null}
 */
export function fileMenuOutOfOrder(labels) {
  const rank = (label) => FILE_MENU_ORDER.findIndex((names) => names.includes(label.trim()))
  const shared = labels.map((label) => [label, rank(label)]).filter(([, at]) => at >= 0)
  for (let index = 1; index < shared.length; index += 1) {
    if (shared[index][1] < shared[index - 1][1]) return [shared[index - 1][0], shared[index][0]]
  }
  return null
}

/**
 * @typedef {{ exports?: number; comments?: boolean; find?: boolean; zoom?: boolean }} CommonExpect
 * @typedef {{ step: string; ok: boolean; detail: string }} CommonResult
 */

/** The main modifier as the editor reads it (Meta on a Mac platform, Control elsewhere). */
async function modifier(frame) {
  return (await frame.evaluate(() => /Mac|iPhone|iPad/i.test(navigator.platform))) ? 'Meta' : 'Control'
}

/** The shared keys the kit's own commands hold here (CM-T4), as the frame names them. */
async function cededKeys(frame) {
  const named = await frame.locator('.kui-app').first().getAttribute('data-ceded-keys').catch(() => null)
  return new Set((named ?? '').split(' ').filter(Boolean))
}

/** Presses `keys` with the editor holding the keyboard. */
async function press(frame, keys) {
  await frame.locator('.kui-app').first().focus()
  await frame.locator('.kui-app').first().press(keys)
}

/** Whether `selector` shows within `timeout` ms. */
async function shows(frame, selector, timeout = 2000) {
  try {
    await frame.locator(selector).first().waitFor({ state: 'visible', timeout })
    return true
  } catch {
    return false
  }
}

/** The File menu's button by its Kit UI id (`menu:File` in every locale), in Menus and in Classic. */
const FILE_MENU = '.kui-frame-top [data-kit-ui-id="menu:File"]'
/** File ▸ Export: the submenu of the formats, or the one Export… row. */
const FILE_EXPORT = '.kui-popover [data-testid$="-file-export-menu"], .kui-popover [data-kit-ui-id="command:file.export"]'
/** An export button of the top bar's own (the frame draws none: Export is in the File menu). */
const TOP_BAR_EXPORT = '.kui-ribbon-end [data-kit-ui-id="command:file.export"]'

/** Opens the File menu; answers whether there is one. */
async function openFileMenu(frame) {
  const button = frame.locator(FILE_MENU).first()
  if ((await button.count()) === 0) return false
  await button.click()
  return true
}

/** Closes an open menu. */
async function closeMenu(frame) {
  await frame.locator('.kui-app').first().press('Escape')
}

/** Opens the export dialog through File ▸ Export (More Export Options… when Export lists the formats). */
async function exportFromFileMenu(frame) {
  if (!(await openFileMenu(frame))) return
  const entry = frame.locator(FILE_EXPORT).first()
  if ((await entry.count()) === 0) return closeMenu(frame)
  if ((await entry.getAttribute('aria-haspopup')) === 'menu') {
    await entry.hover()
    await frame.locator('.kui-popover [data-testid$="-file-export-more"]').first().click()
  } else await entry.click()
}

/** Exercise the file name through the export dialog and inspect the requests received by the host. */
async function checkExportName(frame, dialog) {
  const input = dialog.locator('input[data-testid$="-export-dialog-file-name"]')
  if (!(await input.isVisible())) return { ok: false, detail: 'missing file name field' }
  const extension = await input.evaluate(element => {
    const id = element.getAttribute('aria-describedby')?.split(' ')[0]
    return id ? element.ownerDocument.getElementById(id)?.textContent : null
  })
  const page = frame.page?.() ?? frame
  const before = await page.evaluate(() => window.devHost?.exportNames?.length)
  if (before === undefined) return { ok: false, detail: 'the host did not expose export requests' }
  const stem = 'Common export'
  await input.fill(stem)
  await dialog.locator('[data-testid$="-export-dialog-export"]').click()
  await dialog.waitFor({ state: 'hidden', timeout: 30000 })
  const names = await page.evaluate(start => window.devHost.exportNames.slice(start), before)
  const expected = stem + extension
  const ok = names.length === 1 ? names[0] === expected : names.length > 1 && names.every(name => name.startsWith(stem) && /^[. _-]/.test(name.slice(stem.length)))
  return { ok, detail: `typed ${expected}, host received ${names.join(', ') || 'no file name'}` }
}

/**
 * Runs the checks on the editor in `frame` (a Playwright Frame or Page); answers each step.
 * @param {any} frame
 * @param {CommonExpect} expect
 * @returns {Promise<CommonResult[]>}
 */
export async function checkCommonEditor(frame, expect = {}) {
  /** @type {CommonResult[]} */
  const results = []
  const step = (name, ok, detail = '') => results.push({ step: name, ok, detail })
  const mod = await modifier(frame)
  await frame.locator('.kui-app').first().waitFor({ state: 'attached', timeout: 10000 })
  // The document is open and the engine's commands have arrived (the frame's `data-ready`): the
  // tabs, the comments button and the shared keys follow from them.
  await frame.locator('.kui-app[data-ready]').first().waitFor({ state: 'attached', timeout: 30000 }).catch(() => undefined)
  const ceded = await cededKeys(frame)
  /** A step whose key a command of the kit holds passes as ceded, without pressing it. */
  const cededStep = (name, shortcut, rule) => {
    if (!ceded.has(shortcut)) return false
    step(name, true, `${rule}: ${shortcut} is the kit's own command's (CM-T4)`)
    return true
  }

  step('status-bar', (await frame.locator('.kui-app .kui-status-bar').count()) > 0, 'CM-S3: the frame draws a status bar')

  // Export is in the File menu (CM-F9, CM-S1); the top bar has no button of its own for it.
  const topBarExport = await frame.locator(TOP_BAR_EXPORT).count()
  const fileOpened = await openFileMenu(frame)
  const fileMenuExport = fileOpened ? await frame.locator(FILE_EXPORT).count() : 0
  if (fileOpened) await closeMenu(frame)
  if (expect.exports) {
    step('export-menu', fileMenuExport === 1 && topBarExport === 0, `CM-F9: File ▸ Export ${fileMenuExport === 1 ? 'is there' : `found ${fileMenuExport} times`}; ${topBarExport} export buttons in the top bar`)
    let opened = false
    if (!cededStep('export-key', 'Cmd+Shift+E', 'CM-F9')) {
      await press(frame, `${mod}+Shift+KeyE`)
      opened = await shows(frame, '[data-testid$="-export-dialog"]')
      step('export-key', opened, 'CM-F9: Mod+Shift+E opens the export dialog')
    }
    if (!opened) {
      await exportFromFileMenu(frame)
      opened = await shows(frame, '[data-testid$="-export-dialog"]')
    }
    if (opened) {
      const dialog = frame.locator('[data-testid$="-export-dialog"]').first()
      const formats = await dialog.locator('[data-testid$="-export-dialog-format"] button, [data-testid$="-export-dialog-format"] option').count()
      const order = await dialog.evaluate((element) => {
        const cancel = element.querySelector('[data-testid$="-export-dialog-cancel"]')
        const exporting = element.querySelector('[data-testid$="-export-dialog-export"]')
        return cancel && exporting ? Boolean(cancel.compareDocumentPosition(exporting) & Node.DOCUMENT_POSITION_FOLLOWING) : false
      })
      const name = await checkExportName(frame, dialog).catch(error => ({ ok: false, detail: String(error) }))
      step('export-dialog', formats === expect.exports && name.ok, `CM-F4, CM-F11: ${formats} formats offered, ${expect.exports} in exports; ${name.detail}`)
      step('export-buttons', order, 'CM-F8, CM-S5: Cancel comes before Export')
      if (await dialog.isVisible()) await dialog.locator('[data-testid$="-export-dialog-cancel"]').click()
    } else {
      step('export-dialog', false, 'CM-F7: the export dialog did not open')
    }
  } else {
    step('export-menu', fileMenuExport === 0 && topBarExport === 0, 'CM-F9: no Export, in the File menu or the top bar, without exports')
  }

  // The File menu by its Kit UI id (`menu:File` in every locale): a drop-down menu in Menus and
  // in Classic (a ribbon's command grid for an older frame).
  if (await openFileMenu(frame)) {
    const menuRows = frame.locator('.kui-popover [role="menuitem"]')
    const rows = (await menuRows.count()) > 0 ? menuRows : frame.locator('.kui-ribbon-panel [data-kit-ui-id^="command:file."]')
    const labels = await rows.evaluateAll((items) => items.map((row) => (row.getAttribute('aria-label') ?? row.querySelector('.kui-menu-label')?.textContent ?? row.textContent ?? '').trim()))
    const wrong = fileMenuOutOfOrder(labels.map((label) => label.replace(/(Cmd|Ctrl|⌘|⇧|⌥).*$/, '').trim()))
    step('file-menu', wrong === null, wrong ? `CM-S1: "${wrong[1]}" comes after "${wrong[0]}"` : 'CM-S1: the shared rows are in order')
    await closeMenu(frame)
  }

  if (expect.comments) {
    step('comments-button', await shows(frame, '.kui-frame-top [data-kit-ui-id="command:view.comments"]', 5000), 'CM-C10: the comments button in the top bar')
    if (!cededStep('comments-key', 'Cmd+Alt+M', 'CM-C7')) {
      await press(frame, `${mod}+Alt+KeyM`)
      step('comments-key', await shows(frame, '[data-testid$="-comments-panel"] textarea'), 'CM-C7: Mod+Alt+M opens the panel with a new thread')
    }
  }

  if (!cededStep('palette-key', 'Cmd+Shift+P', 'CM-S8')) {
    await press(frame, `${mod}+Shift+KeyP`)
    const palette = await shows(frame, '[data-testid$="-palette"]')
    step('palette-key', palette, 'CM-S8: Mod+Shift+P opens the command palette')
    if (palette) await frame.locator('[data-testid$="-palette-field"]').first().press('Escape')
  }

  if (expect.find && !cededStep('find-key', 'Cmd+F', 'CM-S7')) {
    await press(frame, `${mod}+KeyF`)
    step('find-key', await shows(frame, '.kui-find-host [data-testid$="-find-bar"]'), 'CM-S7: Mod+F opens the find bar')
    if (await frame.locator('[data-testid$="-find-bar-close"]').count()) await frame.locator('[data-testid$="-find-bar-close"]').first().click()
  }

  if (expect.zoom) {
    const zoom = frame.locator('.kui-status-bar .kui-zoom')
    step('zoom', (await zoom.count()) > 0 && (await zoom.locator('input').count()) > 0, 'CM-S2: the zoom control, with its typed percentage, is in the status bar')
  }
  return results
}

/**
 * Opens the kit's development host (`dev.html`, in Menus) and runs `checkCommonEditor` on its
 * editor; prints PASS or FAIL per step and sets a failing exit code when one failed.
 * @param {{ kit: string; config: string; browser: any; createServer: any; locale?: string; expect?: CommonExpect }} options
 */
export async function runCommonSmoke({ kit, config, browser: type, createServer, locale = 'en-US', expect = {} }) {
  const server = await createServer({ configFile: config, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  const browser = await type.launch()
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage()
    await page.goto(`${origin}/dev.html?modes=menus&locale=${encodeURIComponent(locale)}`)
    const kitFrame = await (await page.waitForSelector('#kit')).contentFrame()
    const results = await checkCommonEditor(kitFrame, expect)
    for (const result of results) console.log(`${result.ok ? 'PASS' : 'FAIL'} ${kit} ${result.step} - ${result.detail}`)
    if (results.some((result) => !result.ok)) process.exitCode = 1
    return results
  } finally {
    await browser.close()
    await server.close()
  }
}
