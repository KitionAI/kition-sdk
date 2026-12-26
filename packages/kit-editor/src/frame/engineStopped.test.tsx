// @vitest-environment jsdom
/** The bar over a document whose engine stopped, and no save of it. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KIT_UI_CATALOGS, KitEditorProvider, type KitEditor } from '../editor'
import { EMPTY_UI_CONFIG } from '../uiConfig'
import { createUiStore } from '../uiStore'
import { EditorFrame } from './EditorFrame'

const words = KIT_UI_CATALOGS['en-US'] as Record<string, string>

function editor(stopped: boolean) {
  const session = { doc: { info: { revision: 1 } }, change: { revision: 1 }, dirty: true, saving: false, stopped, editedBy: null, save: vi.fn(async () => undefined), reopen: vi.fn() }
  const ui = createUiStore(EMPTY_UI_CONFIG, null, () => undefined)
  return {
    session,
    host: { ui, kit: { id: 'kit.test', version: '1' }, display: null, readOnly: false, init: { locale: 'en-US', capabilities: [], shortcuts: [], document: { path: 'a' } }, declaration: null, peer: { handle() {} } },
    commands: [], canUndo: false, canRedo: false, byId: new Map(), enabled: () => true, run: vi.fn(), ask: vi.fn(), query: vi.fn(), save: vi.fn(),
    dialog: null, setDialog: vi.fn(), report: vi.fn(), t: (key: string) => words[key] ?? key, phrase: (english: string) => english, testId: 'k',
  }
}

let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
})

const show = (shown: ReturnType<typeof editor>) =>
  act(() =>
    root.render(
      <KitEditorProvider editor={shown as unknown as KitEditor}>
        <EditorFrame tabs={[]} autosave status={null}>
          <div />
        </EditorFrame>
      </KitEditorProvider>,
    ),
  )
const bar = () => document.querySelector('[data-testid="k-engine-stopped"]')

it('offers to open the document again and saves nothing', () => {
  const shown = editor(true)
  show(shown)
  expect(bar()?.textContent).toContain(words.engineStopped)
  act(() => vi.advanceTimersByTime(5000))
  window.dispatchEvent(new Event('pagehide'))
  expect(shown.session.save).not.toHaveBeenCalled()
  act(() => document.querySelector<HTMLButtonElement>('[data-testid="k-open-again"]')!.click())
  expect(shown.session.reopen).toHaveBeenCalledTimes(1)
})

it('is not there while the engine runs, and the document saves', () => {
  const shown = editor(false)
  show(shown)
  expect(bar()).toBeNull()
  act(() => vi.advanceTimersByTime(5000))
  expect(shown.session.save).toHaveBeenCalled()
})
