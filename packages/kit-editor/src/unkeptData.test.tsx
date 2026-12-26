// @vitest-environment jsdom
/** Document data a commit did not keep (`dataUnkept`) in the editor's shell: unsaved work, though the file is saved. */
import { toast, Toaster } from '@kition/tessera/ui'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KIT_UI_CATALOGS, KitEditorProvider, useKitEditorState, type KitEditor, type KitSession } from './editor'
import { AUTOSAVE_MS } from './frame/Autosave'
import { EditorFrame } from './frame/EditorFrame'
import { EMPTY_UI_CONFIG } from './uiConfig'
import { createUiStore } from './uiStore'
import type { HostConnection } from './host'

const words = KIT_UI_CATALOGS['en-US'] as Record<string, string>
const translate = (key: string) => words[key] ?? key

let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  vi.restoreAllMocks()
  document.body.replaceChildren()
  vi.useRealTimers()
})

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)

/** An editor whose file is saved and whose document data is not; `save` answers whether its commit kept it. */
async function shell(save: () => Promise<boolean>, dataProblem: 'unkept' | null = 'unkept') {
  const session = {
    doc: { info: { canUndo: false, canRedo: false, dirty: false, revision: 1 }, commands: async () => [], disabledCommands: async () => [] },
    change: { revision: 1, damage: null },
    dirty: false, held: false, dataUnkept: true, dataProblem, saving: false, editedBy: null, run: vi.fn(), save: vi.fn(save),
  }
  const host = {
    ui: createUiStore(EMPTY_UI_CONFIG, null, () => undefined),
    kit: { id: 'kit.test', version: '1' }, display: null, readOnly: false, exports: [], permissions: { download: true, export: true, share: true },
    init: { locale: 'en-US', capabilities: [], shortcuts: [], document: { path: 'a.md' } }, declaration: null, peer: { handle() {} },
  } as unknown as HostConnection
  const warning = vi.spyOn(toast, 'warning')
  let editor!: KitEditor
  function Shell() {
    editor = useKitEditorState(session as unknown as KitSession<unknown>, host, translate, 'k')
    return (
      <KitEditorProvider editor={editor}>
        <EditorFrame tabs={[]} autosave status={null}>
          <div />
        </EditorFrame>
        <Toaster />
      </KitEditorProvider>
    )
  }
  await act(async () => root.render(<Shell />))
  /** How often the person was told that the data was not kept. */
  const told = () => warning.mock.calls.filter(([title]) => title === words.documentDataNotKept).length
  return { session, editor: () => editor, told }
}

it('says of a save that did not keep it that it did not, never Saved', async () => {
  const { editor, told } = await shell(async () => false)
  expect(told()).toBe(1)
  await act(async () => editor().save())
  expect(told()).toBe(2)
  expect(document.body.textContent).not.toContain(words.saved)
})

it('leaves a conflict over it to its own notice', async () => {
  const { editor, told } = await shell(async () => false, null)
  await act(async () => editor().save())
  expect(told()).toBe(0)
  expect(document.body.textContent).not.toContain(words.saved)
})

it('tries again as the page goes away, not every second by itself', async () => {
  const { session } = await shell(async () => false)
  await act(async () => vi.advanceTimersByTime(AUTOSAVE_MS * 5))
  expect(session.save).not.toHaveBeenCalled()
  window.dispatchEvent(new Event('pagehide'))
  expect(session.save).toHaveBeenCalledTimes(1)
})

it('offers Save, not Saved, and says Saved once a save kept it', async () => {
  const { session } = await shell(async () => true)
  expect(byTestId('k-save-state')).toBeNull()
  await act(async () => byTestId('k-save')!.click())
  expect(session.save).toHaveBeenCalledTimes(1)
  expect(document.body.textContent).toContain(words.saved)
})
