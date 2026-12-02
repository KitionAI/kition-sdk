import { describe, expect, it, vi } from 'vitest'
import { checkCommonEditor, fileMenuOutOfOrder } from './commonSmoke.mjs'

describe('fileMenuOutOfOrder (CM-S1)', () => {
  it('passes the shared rows in their order, with the kit rows anywhere between', () => {
    expect(fileMenuOutOfOrder(['Import…', 'Save a Copy…', 'Export…', 'Print…', 'Render Queue', 'Properties…'])).toBeNull()
    expect(fileMenuOutOfOrder(['导出…', '打印…', '属性…'])).toBeNull()
  })

  it('names the first pair out of order', () => {
    expect(fileMenuOutOfOrder(['Export…', 'Save a Copy…', 'Properties…'])).toEqual(['Export…', 'Save a Copy…'])
    expect(fileMenuOutOfOrder(['Properties…', 'Print…'])).toEqual(['Properties…', 'Print…'])
  })
})

/** A frame that has only the given selectors, each with a count, and records the keys pressed. */
function fakeFrame(counts) {
  const pressed = []
  let typed
  let open = true
  const host = { exportNames: [] }
  const hostPage = { evaluate: (fn, arg) => {
    vi.stubGlobal('window', { devHost: host })
    try { return fn(arg) } finally { vi.unstubAllGlobals() }
  } }
  const locator = (selector) => ({
    first: () => locator(selector),
    count: async () => counts[selector] ?? 0,
    waitFor: async ({ state }) => {
      if (state === 'visible' && !counts[selector]) throw new Error(`${selector} does not show`)
    },
    focus: async () => undefined,
    getAttribute: async () => counts.ceded ?? null,
    press: async (keys) => void pressed.push(keys),
    isVisible: async () => selector.endsWith('-file-name"]') ? counts.nameField !== false : open,
    fill: async value => { typed = value },
    click: async () => {
      if (selector.endsWith('-dialog-export"]')) {
        host.exportNames.push(counts.received ?? typed + '.png')
        open = false
      }
    },
    locator: (inner) => locator(`${selector} ${inner}`),
    evaluate: async () => selector.endsWith('-file-name"]') ? '.png' : true,
    evaluateAll: async () => [],
    inputValue: async () => '100%',
  })
  return { pressed, frame: { page: () => hostPage, evaluate: vi.fn(async () => false), locator } }
}

describe('checkCommonEditor', () => {
  it('reports each step from what the frame draws, with the platform modifier', async () => {
    const { frame, pressed } = fakeFrame({
      '.kui-app': 1,
      '.kui-app .kui-status-bar': 1,
      '.kui-frame-top [data-kit-ui-id="command:file.export"]': 1,
      '[data-testid$="-export-dialog"]': 1,
      '[data-testid$="-export-dialog"] [data-testid$="-export-dialog-format"] button, [data-testid$="-export-dialog-format"] option': 2,
      '[data-testid$="-palette"]': 1,
    })
    const results = await checkCommonEditor(frame, { exports: 2 })
    expect(results.map((result) => [result.step, result.ok])).toEqual([
      ['status-bar', true],
      ['export-button', true],
      ['export-key', true],
      ['export-dialog', true],
      ['export-buttons', true],
      ['palette-key', true],
    ])
    expect(pressed).toEqual(['Control+Shift+KeyE', 'Control+Shift+KeyP', 'Escape'])
  })

  it('does not press a key the kit command holds (CM-T4)', async () => {
    const { frame, pressed } = fakeFrame({ ceded: 'Cmd+Shift+P Cmd+Shift+E', '.kui-app': 1, '.kui-app .kui-status-bar': 1, '.kui-frame-top [data-kit-ui-id="command:file.export"]': 1, '[data-testid$="-export-dialog"]': 1, '[data-testid$="-export-dialog"] [data-testid$="-export-dialog-format"] button, [data-testid$="-export-dialog-format"] option': 1 })
    const results = await checkCommonEditor(frame, { exports: 1 })
    expect(results.find((result) => result.step === 'palette-key')).toEqual({ step: 'palette-key', ok: true, detail: "CM-S8: Cmd+Shift+P is the kit's own command's (CM-T4)" })
    expect(results.find((result) => result.step === 'export-key')?.ok).toBe(true)
    expect(results.find((result) => result.step === 'export-dialog')?.ok).toBe(true)
    expect(pressed).toEqual([])
  })

  it('fails a step the frame does not meet', async () => {
    const { frame } = fakeFrame({ '.kui-app': 1, '.kui-frame-top [data-kit-ui-id="command:file.export"]': 1 })
    const results = await checkCommonEditor(frame, {})
    expect(results.filter((result) => !result.ok).map((result) => result.step)).toEqual(['status-bar', 'export-button', 'palette-key'])
  })
})

describe('the common export file name check', () => {
  it.each([{ nameField: false }, { received: 'Wrong.png' }, { received: 'Common export.pdf' }])('fails when the field or the host name is wrong', async extra => {
    const { frame } = fakeFrame({ '.kui-app': 1, '[data-testid$="-export-dialog"]': 1,
      '[data-testid$="-export-dialog"] [data-testid$="-export-dialog-format"] button, [data-testid$="-export-dialog-format"] option': 1, ...extra })
    const results = await checkCommonEditor(frame, { exports: 1 })
    expect(results.find(item => item.step === 'export-dialog')?.ok).toBe(false)
  })
})
