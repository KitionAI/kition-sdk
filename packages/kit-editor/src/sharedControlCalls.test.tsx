// @vitest-environment jsdom
/**
 * Every call the shared drawing and chart controls send to the shared drawing commands, as one
 * list: `crates/kition-office-core/tests/kit-editor-calls.json`. kition-office-core's test
 * `kit_editor_calls` parses each entry with `DrawingOp::parse`, so a control that sends a
 * parameter office-core no longer takes (`id` for `ids`, a gradient stop's `pos` for `position`)
 * fails one side or the other, instead of a person's click doing nothing.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChartDesignGroups, ChartInsertMenu, type ChartSpec } from './chart'
import { DrawingFormatGroup, DrawingInsertGroup } from './drawing'
import { KitEditorProvider, createKitStrings, type KitEditor } from './editor'
import { EMPTY_UI_CONFIG } from './uiConfig'
import { createUiStore } from './uiStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CALLS = join(__dirname, '../../../crates/kition-office-core/tests/kit-editor-calls.json')

/** The commands kition-office-core parses (`DrawingOp::parse`); the others are each kit's own. */
const SHARED = new Set(['drawing.insert', 'drawing.delete', 'drawing.transform', 'drawing.format', 'drawing.text', 'drawing.chart'])

const SPEC: ChartSpec = {
  kind: 'column',
  title: 'Sales',
  categories: ['Q1', 'Q2'],
  series: [
    { name: 'East', values: [1, 2] },
    { name: 'West', values: [3, null] },
  ],
  legend: 'bottom',
  axes: [
    { id: 1, kind: 'category', position: 'bottom' },
    { id: 2, kind: 'value', position: 'left', majorGridlines: {} },
  ],
}

let roots: Root[] = []
afterEach(() => {
  for (const root of roots) act(() => root.unmount())
  roots = []
  document.body.innerHTML = ''
})

function fakeEditor(run: ReturnType<typeof vi.fn>) {
  const ui = createUiStore(EMPTY_UI_CONFIG, null, () => undefined)
  return {
    session: { doc: { info: { canUndo: false, canRedo: false, dirty: false, revision: 1 } }, change: { revision: 1 }, dirty: false, saving: false, editedBy: null },
    host: { ui, init: { locale: 'en-US', capabilities: [], document: { path: 'a' } }, declaration: {}, peer: { handle() {} }, openAgent: vi.fn() },
    commands: [],
    byId: new Map(),
    enabled: () => true,
    run,
    ask: vi.fn(),
    query: vi.fn(async () => ({ objects: [{ id: 'c1', kind: 'chart', chart: SPEC, fill: { color: { rgb: '#204080' } } }] })),
    save: vi.fn(async () => undefined),
    dialog: null,
    setDialog: vi.fn(),
    t: createKitStrings({}, 'en-US'),
    phrase: (english: string) => english,
    testId: 'k',
  } as unknown as KitEditor
}

async function render(editor: KitEditor, node: React.ReactNode) {
  for (const root of roots) act(() => root.unmount())
  roots = []
  document.body.innerHTML = ''
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(<KitEditorProvider editor={editor}>{node}</KitEditorProvider>))
}

const testIds = () => new Set([...document.querySelectorAll('[data-testid]')].map((element) => element.getAttribute('data-testid')!))
const click = async (id: string) => {
  const element = document.querySelector(`[data-testid="${id}"]`)
  // A colour grid's first colour stands for all of them.
  const target = id.endsWith('-colors') ? element?.querySelector('button') : element
  await act(async () => void target?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
}

/**
 * Clicks every control of `node` once, and every item of every menu it opens (each from a fresh
 * render), and answers the calls of the shared drawing commands it sent.
 */
async function sweep(node: React.ReactNode) {
  const run = vi.fn(async (_command: string, _params?: Record<string, unknown>) => null)
  const editor = fakeEditor(run)
  await render(editor, node)
  const top = testIds()
  for (const id of top) {
    await render(editor, node)
    await click(id)
    const opened = [...testIds()].filter((item) => !top.has(item))
    for (const item of opened) {
      await render(editor, node)
      await click(id)
      await click(item)
    }
  }
  return run.mock.calls.filter(([command]) => SHARED.has(command)).map(([command, params]) => ({ command, params: params ?? {} }))
}

describe('the shared controls send what kition-office-core takes', () => {
  it('every call of the drawing and chart controls is in the list office-core parses', { timeout: 60_000 }, async () => {
    const sent = [
      ...(await sweep(<DrawingInsertGroup testId="d" />)),
      ...(await sweep(<DrawingFormatGroup ids={['7', '9']} testId="d" />)),
      ...(await sweep(<ChartInsertMenu testId="c" />)),
      ...(await sweep(<ChartDesignGroups id="c1" testId="c" />)),
    ]
    const unique = [...new Map(sent.map((call) => [JSON.stringify(call), call])).values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    // The controls name their objects in `ids` and a gradient's stops by `position`.
    expect(unique.some((call) => call.command === 'drawing.chart')).toBe(true)
    expect(unique.filter((call) => call.command === 'drawing.chart' || call.command === 'drawing.text').every((call) => Array.isArray(call.params.ids) && !('id' in call.params))).toBe(true)
    expect(JSON.stringify(unique)).toContain('"position":0')
    expect(JSON.stringify(unique)).not.toContain('"pos":')
    expect(unique).toEqual(JSON.parse(readFileSync(CALLS, 'utf8')))
  })
})
