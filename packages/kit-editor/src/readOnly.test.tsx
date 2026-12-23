// @vitest-environment jsdom
/**
 * A read-only document (`document.readOnly`) in the shared editor: editing commands are not
 * enabled and draw no dialog, a refusal says the document is view only, the top bar offers no
 * Undo, Redo, or Save, and the engine's tools give way to the hand.
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KitEditorProvider, useKitEditorState, useReadOnly, type KitEditor, type KitSession, type KitTools } from './editor'
import { EditorFrame } from './frame/EditorFrame'
import { catalogTabs, commandMenuTabs, type FrameTab } from './frame/menus'
import { Toaster } from '@kition/tessera/ui'
import { EMPTY_UI_CONFIG } from './uiConfig'
import { createUiStore } from './uiStore'
import type { HostConnection } from './host'
import type { KitCommand } from './engine/kitModule'
import { useEngineTools, type EngineToolInfo } from './engine/engineTools'
import type { KitChange } from './engine/useKitDocument'
import { readOnlyRefusal } from './useKitSession'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const command = (id: string, mutates: boolean, schema?: Record<string, unknown>): KitCommand => ({ id, title: id, description: null, group: id.split('.')[0], mutates, enabled: true, menu: ['Edit'], shortcut: null, schema })
const COMMANDS = [command('slide.new', true, { at: { type: 'integer', required: true } }), command('slide.go', false), command('view.zoomIn', true), command('edit.undo', false), command('comment.add', true), command('edit.redo', false)]

let container: HTMLDivElement
let roots: Root[] = []
afterEach(() => {
  for (const root of roots) act(() => root.unmount())
  roots = []
  container?.remove()
  localStorage.clear()
})

/**
 * A viewer opens in Menus; the person chose Classic, whose ribbon starts with Undo and Redo. A
 * frame of menu tabs alone offers Menus only, so a viewing tab with a ribbon of its own comes first.
 */
const chooseClassic = () => localStorage.setItem('kui.mode.kit.test', 'classic')

function render(node: ReactNode) {
  container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(node))
  return root
}

const t = (key: string) => key

/** The engine's Edit menu as a tab; a read-only document shows only viewing tabs, so it is marked as one. */
const EDIT_TABS = commandMenuTabs(COMMANDS, { order: ['Edit'], view: ['Edit'] })
const CLASSIC_TABS: readonly FrameTab[] = [{ id: 'view', label: 'View', view: true, ribbon: <span /> }, ...EDIT_TABS]

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null

function host(readOnly: boolean) {
  return {
    ui: createUiStore(EMPTY_UI_CONFIG, null, () => undefined),
    readOnly,
    kit: { id: 'kit.test', version: '1' },
    display: null,
    init: { locale: 'en-US', capabilities: [], document: { path: 'a.pptx' } },
    declaration: null,
    peer: { handle() {} },
  } as unknown as HostConnection
}

function session(run = vi.fn(async () => null), comments?: ReadonlySet<string>, history = { canUndo: true, canRedo: true }) {
  return {
    comments,
    doc: { info: { ...history, dirty: true, revision: 1 }, commands: async () => COMMANDS, disabledCommands: async () => [], execute: vi.fn(async () => '{"ok":true}') },
    change: { revision: 0, damage: null },
    dirty: true,
    saving: false,
    editedBy: null,
    run,
    save: vi.fn(async () => undefined),
  } as unknown as KitSession<unknown>
}

async function editorFor(readOnly: boolean, run?: ReturnType<typeof vi.fn>, children: ReactNode = null, comments?: ReadonlySet<string>, history?: { canUndo: boolean; canRedo: boolean }, tabs: readonly FrameTab[] = []) {
  let editor!: KitEditor
  let viewOnly: boolean | null = null
  const opened = session(run as never, comments, history)
  const connection = host(readOnly)
  function ReadsIt() {
    viewOnly = useReadOnly()
    return null
  }
  function Probe() {
    editor = useKitEditorState(opened, connection, t, 'k')
    return (
      <KitEditorProvider editor={editor}>
        <EditorFrame tabs={tabs}>
          <ReadsIt />
          {children}
        </EditorFrame>
        <Toaster />
      </KitEditorProvider>
    )
  }
  render(<Probe />)
  await act(async () => undefined)
  return { editor: () => editor, viewOnly: () => viewOnly }
}

describe('a read-only editor', () => {
  it('enables viewing commands only', async () => {
    const { editor, viewOnly } = await editorFor(true)
    expect(viewOnly()).toBe(true)
    expect(['slide.new', 'slide.go', 'view.zoomIn', 'edit.undo', 'comment.add'].map((id) => editor().enabled(id))).toEqual([false, true, true, false, false])
  })

  it("shows a viewer's edits disabled in its menus", async () => {
    await editorFor(true, undefined, null, undefined, undefined, EDIT_TABS)
    act(() => byTestId('k-menu-Edit')?.click())
    const row = document.querySelector('[data-kit-ui-id="command:slide.new"]')
    expect(row).not.toBeNull()
    expect((row as HTMLButtonElement).disabled).toBe(true)
  })

  it('opens no dialog for an editing command and says the document is view only when it is refused', async () => {
    const run = vi.fn(async (id: string) => {
      throw readOnlyRefusal(id)
    })
    const { editor } = await editorFor(true, run)
    await act(async () => void (await editor().run('slide.new')))
    expect(editor().dialog).toBeNull()
    expect(container.textContent).toContain('viewOnlyRefused')
    expect(container.textContent).not.toContain('commandFailed')
  })

  it('answers no query that edits, without running it', async () => {
    const { editor } = await editorFor(true)
    const execute = (editor().session.doc as unknown as { execute: ReturnType<typeof vi.fn> }).execute
    expect(await editor().query('slide.new')).toBeNull()
    expect(execute).not.toHaveBeenCalled()
    expect(await editor().query('slide.go')).toEqual({ ok: true })
  })

  it('draws View only instead of Undo, Redo, and Save, and Cmd+S does not save', async () => {
    chooseClassic()
    const { editor } = await editorFor(true, undefined, null, undefined, undefined, CLASSIC_TABS)
    expect(document.querySelector('.kui-ribbon-panel')).not.toBeNull()
    expect(byTestId('k-view-only')?.textContent).toBe('viewOnly')
    expect(byTestId('k-undo')).toBeNull()
    expect(byTestId('k-redo')).toBeNull()
    expect(byTestId('k-save')).toBeNull()
    expect(byTestId('k-save-state')).toBeNull()
    act(() => {
      document.querySelector('.kui-app')?.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, ctrlKey: true, bubbles: true }))
    })
    expect(editor().session.save).not.toHaveBeenCalled()
  })

  it('an editable one draws Undo, Redo (first in the ribbon), and Save and no View only mark', async () => {
    const { editor, viewOnly } = await editorFor(false, undefined, null, undefined, undefined, CLASSIC_TABS)
    expect(viewOnly()).toBe(false)
    expect(byTestId('k-view-only')).toBeNull()
    expect(byTestId('k-undo')?.closest('.kui-ribbon-panel [data-ribbon-group="history"]')).not.toBeNull()
    expect(byTestId('k-redo')?.closest('.kui-ribbon-panel [data-ribbon-group="history"]')).not.toBeNull()
    // The document has unsaved changes: the top bar offers Save.
    expect(byTestId('k-save')).not.toBeNull()
    expect(byTestId('k-save-state')).toBeNull()
    expect(editor().enabled('slide.new')).toBe(true)
  })

  it("gives the engine's tools way to the hand", async () => {
    const info = (id: string): EngineToolInfo => ({ id, label: id, shortcut: null, icon: id, group: 0 })
    const selected: string[] = []
    const tool = vi.fn(async (name: string, args: unknown[] = []) => {
      if (name === 'tools') return [info('select'), info('text')]
      if (name === 'selectTool') selected.push(args[0] as string)
      return { requests: [], overlays: [], cursor: '', busy: false, wantsText: false }
    })
    const change: KitChange = { revision: 0, damage: null }
    let tools!: KitTools
    const opened = session()
    const connection = host(true)
    function Kit({ ready }: { ready: boolean }) {
      tools = useEngineTools(tool as never, ready, change, { initial: 'text' })
      const editor = useKitEditorState(opened, connection, t, 'k')
      return <KitEditorProvider editor={editor} tools={tools}>{null}</KitEditorProvider>
    }
    const root = render(<Kit ready={false} />)
    await act(async () => root.render(<Kit ready />))
    expect(tools.active).toBe('Hand')
    expect(tools.canvasTool.id).toBe('Hand')
    act(() => tools.select('select'))
    expect(tools.active).toBe('Hand')
    expect(selected).toEqual([])
  })
})

describe("a commenter's read-only editor", () => {
  const COMMENTS: ReadonlySet<string> = new Set(['comment.add'])

  it('enables the comment commands and the history of their comments, and no other edit', async () => {
    const { editor } = await editorFor(true, undefined, null, COMMENTS, { canUndo: true, canRedo: false })
    expect(['slide.new', 'slide.go', 'view.zoomIn', 'comment.add', 'edit.undo', 'edit.redo'].map((id) => editor().enabled(id))).toEqual([false, true, true, true, true, false])
  })

  it('hides the edits it cannot run from its menus instead of greying them, and keeps the comment commands', async () => {
    await editorFor(true, undefined, null, COMMENTS, undefined, EDIT_TABS)
    act(() => byTestId('k-menu-Edit')?.click())
    const row = (id: string) => document.querySelector(`[data-kit-ui-id="command:${id}"]`)
    expect(row('slide.new')).toBeNull()
    expect(row('comment.add')).not.toBeNull()
    expect(row('slide.go')).not.toBeNull()
    expect(row('edit.undo')).not.toBeNull()
  })

  it('draws Can comment with Undo and Redo, and no Save', async () => {
    const run = vi.fn(async () => null)
    chooseClassic()
    await editorFor(true, run, null, COMMENTS, { canUndo: true, canRedo: false }, CLASSIC_TABS)
    expect(byTestId('k-view-only')?.textContent).toBe('commentOnly')
    expect(byTestId('k-view-only')?.dataset.commentOnly).toBe('true')
    expect((byTestId('k-undo') as HTMLButtonElement | null)?.disabled).toBe(false)
    expect((byTestId('k-redo') as HTMLButtonElement | null)?.disabled).toBe(true)
    expect(byTestId('k-save')).toBeNull()
    expect(byTestId('k-save-state')).toBeNull()
    await act(async () => byTestId('k-undo')?.click())
    expect(run).toHaveBeenCalledWith('edit.undo', {})
  })

  it('says the person may only comment when an edit is refused', async () => {
    const run = vi.fn(async (id: string) => {
      throw readOnlyRefusal(id)
    })
    const { editor } = await editorFor(true, run, null, COMMENTS)
    await act(async () => void (await editor().run('edit.undo')))
    expect(container.textContent).toContain('commentOnlyRefused')
  })
})

it('refuses the person’s withheld commands before any opener, query or engine call (EM33)', async () => {
  const connection = host(false)
  connection.permissions = { export: false, download: false, copy: false, share: true }
  const ids = ['edit.copy', 'edit.cut', 'file.download', 'file.export', 'file.print', 'file.saveCopy']
  const opened = session()
  opened.doc!.commands = async () => ids.map(id => command(id, false))
  let editor!: KitEditor
  function Probe() {
    editor = useKitEditorState(opened, connection, t, 'k')
    return null
  }
  render(<Probe />)
  await act(async () => undefined)
  const open = vi.fn()
  for (const id of ids) {
    expect(editor.byId.has(id)).toBe(true)
    editor.opens!(id, open)
    expect(editor.enabled(id)).toBe(false)
    editor.ask(id)
    expect(await editor.run(id)).toBeNull()
    expect(await editor.run(id, {})).toBeNull()
    expect(await editor.query(id)).toBeNull()
  }
  expect(open).not.toHaveBeenCalled()
  expect(opened.run).not.toHaveBeenCalled()
  expect(opened.doc!.execute).not.toHaveBeenCalled()
})

describe('what a read-only document offers in the shell (sdk-v3)', () => {
  const VIEWER: ReadonlySet<string> = new Set()
  const COMMENTER: ReadonlySet<string> = new Set(['comment.add'])
  const key = (init: KeyboardEventInit) => act(() => void document.querySelector('.kui-app')?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))
  const paletteRows = () => [...document.querySelectorAll('[data-testid="k-palette-item"]')].map((row) => (row as HTMLElement).dataset.command)
  const rightClick = (target: Element | null) => target!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))

  /** A frame over `commands`, read-only unless `editable`, with Customize when `customize`. */
  async function frameWith(commands: KitCommand[], { comments, editable = false, customize = false, tabs = [], run, children = null }: { comments?: ReadonlySet<string>; editable?: boolean; customize?: boolean; tabs?: readonly FrameTab[]; run?: ReturnType<typeof vi.fn>; children?: ReactNode } = {}) {
    const opened = session(run as never, comments)
    opened.doc!.commands = async () => commands
    const connection = host(!editable)
    if (customize) {
      ;(connection as { ui: unknown }).ui = createUiStore(EMPTY_UI_CONFIG, async () => undefined, () => undefined)
      ;(connection as { declaration: unknown }).declaration = { tools: [{ id: 'tool:brush', label: 'brush' }] }
    }
    let editor!: KitEditor
    function Probe() {
      editor = useKitEditorState(opened, connection, t, 'k')
      return (
        <KitEditorProvider editor={editor}>
          <EditorFrame tabs={tabs}>{children}</EditorFrame>
        </KitEditorProvider>
      )
    }
    render(<Probe />)
    await act(async () => undefined)
    return () => editor
  }

  it("lists a viewer's palette without edits, Undo or Redo, and a commenter's with their comments' history", async () => {
    const commands = [...COMMANDS, command('select.edgeRefine', true), command('select.rect', false)]
    await frameWith(commands, { comments: VIEWER })
    key({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })
    expect(paletteRows()).toEqual(['slide.go', 'view.zoomIn', 'select.rect'])
    act(() => roots.pop()?.unmount())
    await frameWith(commands, { comments: COMMENTER })
    key({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })
    expect(paletteRows()).toEqual(['slide.go', 'view.zoomIn', 'edit.undo', 'comment.add', 'edit.redo', 'select.rect'])
    act(() => roots.pop()?.unmount())
    // An editable document lists them all.
    await frameWith(commands, { editable: true })
    key({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })
    expect(paletteRows()).toEqual(commands.map((item) => item.id))
  })

  it("leaves Undo and Redo out of a viewer's menus, and keeps them for a commenter", async () => {
    await frameWith(COMMANDS, { comments: VIEWER, tabs: EDIT_TABS })
    act(() => byTestId('k-menu-Edit')?.click())
    const row = (id: string) => document.querySelector(`[data-kit-ui-id="command:${id}"]`)
    expect(row('edit.undo')).toBeNull()
    expect(row('edit.redo')).toBeNull()
    expect((row('slide.new') as HTMLButtonElement | null)?.disabled).toBe(true)
    act(() => roots.pop()?.unmount())
    await frameWith(COMMANDS, { comments: COMMENTER, tabs: EDIT_TABS })
    act(() => byTestId('k-menu-Edit')?.click())
    expect(row('edit.undo')).not.toBeNull()
    expect(row('edit.redo')).not.toBeNull()
  })

  it('leaves out the menu rows of commands the engine lacks, which an editable document greys', async () => {
    const tabs = catalogTabs(
      [
        { path: ['Window'], label: 'Arrange', command: 'window.arrange' },
        { path: ['Window'], label: 'Go', command: 'slide.go' },
      ],
      { view: ['Window'] },
    )
    await frameWith(COMMANDS, { tabs })
    act(() => byTestId('k-menu-Window')?.click())
    expect(document.querySelector('[data-kit-ui-id="command:window.arrange"]')).toBeNull()
    expect(document.querySelector('[data-kit-ui-id="command:slide.go"]')).not.toBeNull()
    act(() => roots.pop()?.unmount())
    await frameWith(COMMANDS, { tabs, editable: true })
    act(() => byTestId('k-menu-Window')?.click())
    expect((document.querySelector('[data-kit-ui-id="command:window.arrange"]') as HTMLButtonElement | null)?.disabled).toBe(true)
  })

  it('lists in Customize only what the session offers: no edit, tool, Save, Undo or Redo for a viewer', async () => {
    const listed = () => [...document.querySelectorAll('[data-testid="kit-customize-tree"] input[data-element]')].map((input) => (input as HTMLElement).dataset.element)
    const openCustomize = () => {
      act(() => byTestId('k-more')?.click())
      act(() => byTestId('k-customize')?.click())
    }
    await frameWith(COMMANDS, { comments: VIEWER, customize: true })
    openCustomize()
    expect(listed()).toEqual(['menu:Edit', 'command:slide.go', 'command:view.zoomIn', 'action:mode'])
    act(() => roots.pop()?.unmount())
    await frameWith(COMMANDS, { comments: COMMENTER, customize: true })
    openCustomize()
    expect(listed()).toEqual(['menu:Edit', 'command:slide.go', 'command:view.zoomIn', 'command:edit.undo', 'command:comment.add', 'command:edit.redo', 'action:undo', 'action:redo', 'action:mode'])
    act(() => roots.pop()?.unmount())
    // An editable document lists every element.
    await frameWith(COMMANDS, { editable: true, customize: true })
    openCustomize()
    expect(listed()).toEqual(expect.arrayContaining(['command:slide.new', 'command:edit.undo', 'tool:brush', 'action:undo', 'action:redo', 'action:save']))
  })

  it('shows the file properties as plain text, with no field to type in', async () => {
    const run = vi.fn(async (id: string) => (id === 'file.properties' ? JSON.stringify({ facts: { pages: 4 }, metadata: { title: 'Plan', description: '' } }) : null))
    const commands = [command('file.properties', false, { set: { type: 'json' } })]
    const editor = await frameWith(commands, { run })
    await act(async () => void (await editor().run('file.properties')))
    const dialog = byTestId('k-properties')
    expect(dialog?.textContent).toContain('Plan')
    expect(dialog?.querySelector('input, textarea')).toBeNull()
    expect(byTestId('k-properties-save')).toBeNull()
    act(() => roots.pop()?.unmount())
    const editable = await frameWith(commands, { run, editable: true })
    await act(async () => void (await editable().run('file.properties')))
    expect(byTestId('k-properties')?.querySelector('input')?.value).toBe('Plan')
  })

  it("shows no browser menu on a right-click no menu took, and keeps a text field's", async () => {
    await frameWith(COMMANDS, { children: <input data-testid="field" /> })
    expect(rightClick(byTestId('k-top-bar'))).toBe(false)
    expect(rightClick(byTestId('field'))).toBe(true)
    act(() => roots.pop()?.unmount())
    await frameWith(COMMANDS, { editable: true })
    expect(rightClick(byTestId('k-top-bar'))).toBe(true)
  })
})

// The engine's list calls `edit.undo` enabled while either scope has a step (E14a): after an agent's
// edit alone, the menus offered an Undo that did nothing, beside a top bar that offered none.
describe('Undo and Redo in the menus', () => {
  it('follow the person’s own steps, as the top bar does, not the engine’s list', async () => {
    const { editor } = await editorFor(false, undefined, null, undefined, { canUndo: false, canRedo: false }, EDIT_TABS)
    expect(['edit.undo', 'edit.redo', 'slide.go'].map((id) => editor().enabled(id))).toEqual([false, false, true])
    act(() => byTestId('k-menu-Edit')?.click())
    const row = (id: string) => document.querySelector(`[data-kit-ui-id="command:${id}"]`)
    expect(['edit.undo', 'edit.redo', 'slide.go'].map((id) => row(id)?.hasAttribute('data-disabled') || row(id)?.hasAttribute('disabled'))).toEqual([true, true, false])
  })

  it('and the top bar agree', async () => {
    chooseClassic()
    await editorFor(false, undefined, null, undefined, { canUndo: false, canRedo: false }, CLASSIC_TABS)
    expect((byTestId('k-undo') as HTMLButtonElement | null)?.disabled).toBe(true)
  })

  it('leave a key pressed right after an edit to the engine, which knows the edit before the menus do', async () => {
    const { editor } = await editorFor(false, undefined, null, undefined, { canUndo: false, canRedo: false }, EDIT_TABS)
    expect(editor().enabledByEngine('edit.undo')).toBe(true)
  })

  it('are offered once the person has a step', async () => {
    const { editor } = await editorFor(false, undefined, null, undefined, { canUndo: true, canRedo: false }, EDIT_TABS)
    expect(['edit.undo', 'edit.redo'].map((id) => editor().enabled(id))).toEqual([true, false])
  })
})
