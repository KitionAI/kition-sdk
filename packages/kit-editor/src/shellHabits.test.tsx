// @vitest-environment jsdom
import { act, createRef, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContextMenu, MenuItem, useConfirm } from '@kition/tessera/ui'
import { KIT_UI_CATALOGS, KitEditorProvider, type KitEditor } from './editor'
import { EditorFrame } from './frame/EditorFrame'
import { createStrings } from './strings'
import { EMPTY_UI_CONFIG } from './uiConfig'
import { createUiStore } from './uiStore'
import type { KitCommand } from './engine/kitModule'
import type { KitCanvasHandle } from './engine/KitCanvas'
import { clipboardItems, paletteMatches, propertiesOf, shortcutGroups } from './shellHabits'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const command = (id: string, extra: Partial<KitCommand> = {}): KitCommand => ({ id, title: id, description: null, group: id.split('.')[0], mutates: false, enabled: true, menu: ['Edit'], shortcut: null, schema: null, ...extra })

let container: HTMLDivElement
let roots: Root[] = []
afterEach(() => {
  for (const root of roots) act(() => root.unmount())
  roots = []
  container?.remove()
})
function render(node: ReactNode) {
  container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(node))
}
const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const click = (element: Element | null) => act(() => void element?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const key = (init: KeyboardEventInit) => act(() => void document.querySelector('.kui-app')?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))
const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
const type = (element: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(() => {
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, text)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })

function fakeEditor(commands: KitCommand[], answer: (id: string, params: Record<string, unknown>) => unknown = () => ({})) {
  const run = vi.fn(async (id: string, params: Record<string, unknown>) => JSON.stringify(answer(id, params)))
  const editorRun = vi.fn(async () => null)
  const editor = {
    session: { doc: { info: { canUndo: false, canRedo: false, dirty: false, revision: 1 } }, change: { revision: 1 }, dirty: false, saving: false, editedBy: null, run },
    host: {
      ui: createUiStore(EMPTY_UI_CONFIG, null, () => undefined),
      kit: { id: 'kit.test', version: '1' },
      display: 'menus',
      readOnly: false,
      exports: [],
      permissions: { download: true, export: true, share: true },
      init: { locale: 'en-US', capabilities: [], document: { path: 'Plan.kplan' } },
      declaration: null,
      peer: { handle() {} },
      kitFiles: { canPick: false, canPrint: false, canReveal: false },
      commentAnchors: false,
      openAgent: vi.fn(),
    },
    commands,
    canUndo: false,
    canRedo: false,
    byId: new Map(commands.map((item) => [item.id, item])),
    enabled: () => true,
    run: editorRun,
    ask: vi.fn(),
    query: vi.fn(async () => null),
    save: vi.fn(async () => undefined),
    report: vi.fn(),
    dialog: null,
    setDialog: vi.fn(),
    opens: vi.fn(() => () => undefined),
    t: createStrings(KIT_UI_CATALOGS, 'en-US'),
    phrase: (english: string) => english,
    testId: 'k',
  } as unknown as KitEditor
  return { editor, run, editorRun }
}

describe('clipboardItems (CM-S4)', () => {
  it('starts a context menu with Cut, Copy, Paste and Delete, in this order, for the commands the engine has', () => {
    const { editor } = fakeEditor([command('edit.paste'), command('edit.delete'), command('edit.copy'), command('edit.cut')])
    render(
      <KitEditorProvider editor={editor}>
        <ContextMenu at={{ x: 10, y: 10 }} onClose={() => undefined} testId="menu">
          {clipboardItems()}
          <MenuItem label="Bring to Front" onSelect={() => undefined} />
        </ContextMenu>
      </KitEditorProvider>,
    )
    expect([...document.querySelectorAll('[data-testid="menu"] [role="menuitem"]')].map((row) => row.textContent)).toEqual(['CutCmd+X', 'CopyCmd+C', 'PasteCmd+V', 'DeleteDelete', 'Bring to Front'])
  })

  it('leaves out what the clicked thing cannot do, and everything when it can be neither cut nor copied', () => {
    expect(clipboardItems({ cut: false, copy: false })).toBeNull()
    const { editor } = fakeEditor([command('edit.cut'), command('edit.copy'), command('edit.paste')])
    render(
      <KitEditorProvider editor={editor}>
        <ContextMenu at={{ x: 10, y: 10 }} onClose={() => undefined} testId="menu">
          {clipboardItems({ cut: false })}
        </ContextMenu>
      </KitEditorProvider>,
    )
    expect(document.querySelectorAll('[data-testid="menu"] [role="menuitem"]')).toHaveLength(2)
  })
})

function frame(editor: KitEditor, canvas?: React.RefObject<KitCanvasHandle | null>) {
  return (
    <KitEditorProvider editor={editor}>
      <EditorFrame tabs={[]} {...(canvas ? { canvas, zoom: 1 } : {})}>
        <div />
      </EditorFrame>
    </KitEditorProvider>
  )
}

describe('zoom in the frame (CM-S2)', () => {
  it('fits on Mod+0, zooms on Mod+= and Mod+-, leaves Mod+1 alone, and drives the zoom commands', () => {
    const canvas = createRef<KitCanvasHandle | null>() as React.MutableRefObject<KitCanvasHandle | null>
    canvas.current = { fit: vi.fn(), zoomTo: vi.fn(), zoomBy: vi.fn() } as unknown as KitCanvasHandle
    const { editor } = fakeEditor([])
    render(frame(editor, canvas))
    key({ key: '0', ctrlKey: true })
    key({ key: '1', code: 'Digit1', ctrlKey: true })
    key({ key: '=', ctrlKey: true })
    expect(canvas.current.fit).toHaveBeenCalledTimes(1)
    expect(canvas.current.zoomTo).not.toHaveBeenCalled()
    expect(canvas.current.zoomBy).toHaveBeenCalledWith(1.25)
    expect((editor.opens as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0])).toEqual(expect.arrayContaining(['view.zoomIn', 'view.zoomOut', 'view.zoomToFit', 'view.zoomToActual']))
    // The percentage opens a menu with Actual Size.
    expect(document.querySelector('.kui-statusbar input, .kui-zoom input')).not.toBeNull()
  })
})

describe('find and replace (CM-S7)', () => {
  const FIND = [command('edit.find', { schema: { text: { type: 'string' }, matchCase: { type: 'boolean' }, wholeWord: { type: 'boolean' }, backward: { type: 'boolean' } } }), command('edit.replace', { schema: { text: { type: 'string' }, replacement: { type: 'string' }, all: { type: 'boolean' } } })]

  it('opens the bar on Mod+F, finds as the person types, and goes back with backward', async () => {
    const fake = fakeEditor(FIND, (id) => (id === 'edit.find' ? { count: 3, current: 1 } : {}))
    render(frame(fake.editor))
    expect(fake.editor.opens).toHaveBeenCalledWith('edit.find', expect.any(Function))
    key({ key: 'f', code: 'KeyF', ctrlKey: true })
    const field = byTestId('k-find-bar-input') as HTMLInputElement
    expect(field).not.toBeNull()
    type(field, 'pl')
    type(field, 'plan')
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)))
    // One find per pause in typing.
    expect(fake.run.mock.calls.filter((call) => call[0] === 'edit.find')).toEqual([['edit.find', { text: 'plan', matchCase: false, wholeWord: false }]])
    expect(byTestId('k-find-bar-count')?.textContent).toContain('3')
    click(byTestId('k-find-bar-previous'))
    await flush()
    expect(fake.run).toHaveBeenLastCalledWith('edit.find', { text: 'plan', matchCase: false, wholeWord: false, backward: true })
  })

  it('opens with Replace on Mod+Alt+F and on Ctrl+H, and replaces all', async () => {
    const fake = fakeEditor(FIND, () => ({ count: 0 }))
    render(frame(fake.editor))
    key({ key: 'ƒ', code: 'KeyF', ctrlKey: true, altKey: true })
    expect(byTestId('k-find-bar-replace-input')).not.toBeNull()
    act(() => byTestId('k-find-bar-close')?.click())
    expect(byTestId('k-find-bar')).toBeNull()
    key({ key: 'h', code: 'KeyH', ctrlKey: true })
    type(byTestId('k-find-bar-input') as HTMLInputElement, 'old')
    type(byTestId('k-find-bar-replace-input') as HTMLInputElement, 'new')
    click(byTestId('k-find-bar-replace-all'))
    await flush()
    expect(fake.run).toHaveBeenLastCalledWith('edit.replace', { text: 'old', matchCase: false, wholeWord: false, replacement: 'new', all: true })
  })

  it('opens in the Replace field at once, and takes the keyboard from the find field no more', async () => {
    const fake = fakeEditor(FIND, () => ({ count: 0 }))
    render(frame(fake.editor))
    key({ key: 'h', code: 'KeyH', ctrlKey: true })
    expect(document.activeElement).toBe(byTestId('k-find-bar-replace-input'))
    // The person goes to the find field and types before anything the opening put off could run.
    const field = byTestId('k-find-bar-input') as HTMLInputElement
    act(() => field.focus())
    type(field, 'o')
    await act(() => new Promise((done) => setTimeout(done, 20)))
    expect(document.activeElement).toBe(field)
  })
})

describe('properties (CM-S10)', () => {
  it('reads facts and metadata, and saves only what changed', async () => {
    const fake = fakeEditor([command('file.properties', { schema: { set: { type: 'json' } } })], (_, params) => (params.set ? {} : { facts: { pages: 4, size: '12 KB' }, metadata: { title: 'Plan', description: '' } }))
    render(frame(fake.editor))
    const open = (fake.editor.opens as ReturnType<typeof vi.fn>).mock.calls.find((call) => call[0] === 'file.properties')![1] as () => void
    await act(async () => open())
    await flush()
    expect(byTestId('k-properties')?.textContent).toContain('Pages')
    expect(byTestId('k-properties')?.textContent).toContain('12 KB')
    const title = byTestId('k-properties-field-title')?.querySelector('input') ?? (byTestId('k-properties-field-title') as HTMLInputElement)
    type(title as HTMLInputElement, 'Plan B')
    click(byTestId('k-properties-save'))
    await flush()
    expect(fake.run).toHaveBeenLastCalledWith('file.properties', { set: { title: 'Plan B' } })
    expect(byTestId('k-properties')).toBeNull()
  })

  it('takes facts as a list too', () => {
    expect(propertiesOf({ facts: [{ label: 'Words', value: 120 }], metadata: { author: 'Kai' } })).toEqual({ facts: [{ label: 'Words', value: '120' }], fields: [{ name: 'author', label: 'Author' }], value: { author: 'Kai' } })
  })
})

describe('command palette and shortcuts (CM-S8)', () => {
  const COMMANDS = [command('format.bold', { title: 'Bold', menu: ['Format'], shortcut: 'Cmd+B' }), command('page.add', { title: 'New Page', menu: ['Page'] }), command('hidden.one', { title: 'Hidden', menu: [] })]

  it('opens on Mod+Shift+P, finds commands by name or id, and runs the chosen one', async () => {
    const fake = fakeEditor(COMMANDS)
    render(frame(fake.editor))
    key({ key: 'k', code: 'KeyK', ctrlKey: true })
    expect(byTestId('k-palette-field')).toBeNull()
    key({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })
    const field = byTestId('k-palette-field') as HTMLInputElement
    expect(field).not.toBeNull()
    expect([...document.querySelectorAll('[data-testid="k-palette-item"]')].map((row) => row.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Bold'), expect.stringContaining('New Page')]))
    type(field, 'page')
    expect(document.querySelectorAll('[data-testid="k-palette-item"]')).toHaveLength(1)
    act(() => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    await flush()
    expect(fake.editorRun).toHaveBeenCalledWith('page.add')
  })

  it('lists the keyboard shortcuts from the kit commands and the frame keys in More', () => {
    const fake = fakeEditor(COMMANDS)
    render(frame(fake.editor))
    click(byTestId('k-more'))
    click(byTestId('k-shortcuts-open'))
    const rows = [...document.querySelectorAll('[data-testid="k-shortcut"]')].map((row) => row.textContent)
    expect(rows).toContain('BoldCmd+B')
    expect(rows).toContain('CommandsCmd+Shift+P')
  })

  it('groups shortcuts by menu and finds palette rows by every word', () => {
    expect(shortcutGroups(COMMANDS, (english) => english, [{ label: 'Commands', shortcut: 'Cmd+Shift+P' }], 'Editor')).toEqual([
      { title: 'Format', rows: [{ label: 'Bold', shortcuts: ['Cmd+B'] }] },
      { title: 'Editor', rows: [{ label: 'Commands', shortcuts: ['Cmd+Shift+P'] }] },
    ])
    expect(paletteMatches([{ id: 'page.add', title: 'New Page', label: 'Neue Seite' }], 'neue page').map((row) => row.id)).toEqual(['page.add'])
  })
})

describe('a kit command keeps its key (CM-T4)', () => {
  const KIT = [
    command('link.insert', { title: 'Insert Link', menu: ['Insert'], shortcut: 'Cmd+Shift+P' }),
    command('change.track', { title: 'Track Changes', menu: ['Review'], shortcut: 'Cmd+Shift+E' }),
    command('column.hide', { title: 'Hide Columns', menu: ['Home'], shortcut: 'Cmd+0' }),
    command('edit.find', { title: 'Find', menu: ['Edit'], shortcut: 'Cmd+F', schema: { text: { type: 'string' } } }),
  ]

  it('leaves the keys of the kit commands to them, marks them for the shared test, and lists the action without a key', () => {
    const canvas = createRef<KitCanvasHandle | null>() as React.MutableRefObject<KitCanvasHandle | null>
    canvas.current = { fit: vi.fn(), zoomTo: vi.fn(), zoomBy: vi.fn() } as unknown as KitCanvasHandle
    const fake = fakeEditor(KIT)
    render(frame(fake.editor, canvas))
    key({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })
    key({ key: '0', code: 'Digit0', ctrlKey: true })
    expect(byTestId('k-palette')).toBeNull()
    expect(canvas.current.fit).not.toHaveBeenCalled()
    expect(fake.editorRun).toHaveBeenCalledWith('link.insert', {})
    expect(fake.editorRun).toHaveBeenCalledWith('column.hide', {})
    // The engine's own edit.find is the shared action: its key opens the find bar.
    key({ key: 'f', code: 'KeyF', ctrlKey: true })
    expect(byTestId('k-find-bar')).not.toBeNull()
    expect(document.querySelector('.kui-app')?.getAttribute('data-ceded-keys')).toBe('Cmd+Shift+P Cmd+0')
    click(byTestId('k-more'))
    click(byTestId('k-shortcuts-open'))
    const rows = [...document.querySelectorAll('[data-testid="k-shortcut"]')].map((row) => row.textContent)
    expect(rows).toContain('CommandsNo key: Insert Link has it')
    expect(rows).toContain('FitNo key: Hide Columns has it')
    expect(rows).toContain('Zoom inCmd+=')
  })

  it('is decided per platform from the command list', async () => {
    const { cededKeys } = await import('./sharedKeys')
    const kit = [command('format.heading', { shortcut: 'Ctrl+Shift+P' })]
    // Ctrl+… is the Control key: off a Mac no shared key matches it; on a Mac it is not Cmd either.
    expect([...cededKeys(kit, { mac: false }).keys()]).toEqual([])
    expect([...cededKeys(kit, { mac: false, ctrl: 'primary' }).keys()]).toEqual(['palette'])
    expect([...cededKeys([command('history.show', { shortcut: 'Cmd+H' })], { mac: false }).keys()]).toEqual(['replaceH'])
    expect([...cededKeys([command('history.show', { shortcut: 'Cmd+H' })], { mac: true }).keys()]).toEqual([])
  })
})

describe('round of the pilot kits', () => {
  const FIND = [command('edit.find', { schema: { text: { type: 'string' }, backward: { type: 'boolean' } } })]
  const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)))

  it('find: seeds from the selection, goes on with Mod+G and F3 after closing, Escape closes from the content, keeps a history', async () => {
    localStorage.clear()
    const fake = fakeEditor(FIND, () => ({ count: 2, current: 1, page: 4 }))
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]} findOptions={{ selectionText: () => 'river' }}>
          <input data-testid="kit-field" />
        </EditorFrame>
      </KitEditorProvider>,
    )
    // Mod+F from a text field of the editor reaches the frame.
    act(() => void byTestId('kit-field')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true })))
    expect((byTestId('k-find-bar-input') as HTMLInputElement).value).toBe('river')
    await wait(20)
    expect(fake.run).toHaveBeenCalledWith('edit.find', { text: 'river', matchCase: false, wholeWord: false })
    key({ key: 'Escape' })
    expect(byTestId('k-find-bar')).toBeNull()
    key({ key: 'g', code: 'KeyG', ctrlKey: true })
    key({ key: 'F3', code: 'F3', shiftKey: true })
    await wait(20)
    expect(fake.run.mock.calls.slice(-2)).toEqual([
      ['edit.find', { text: 'river', matchCase: false, wholeWord: false }],
      ['edit.find', { text: 'river', matchCase: false, wholeWord: false, backward: true }],
    ])
    expect(Object.values(localStorage).some((value) => value.includes('river'))).toBe(true)
  })

  it('find: a kit with edit.find alone has no Replace row', () => {
    const fake = fakeEditor(FIND)
    render(frame(fake.editor))
    key({ key: 'f', code: 'KeyF', ctrlKey: true })
    expect(byTestId('k-find-bar')).not.toBeNull()
    expect(byTestId('k-find-bar-replace-input')).toBeNull()
    expect(byTestId('k-find-bar-toggle')).toBeNull()
  })

  it('zoom: a zoom command the engine has reaches the engine; one it lacks is the frame canvas', () => {
    const canvas = createRef<KitCanvasHandle | null>() as React.MutableRefObject<KitCanvasHandle | null>
    canvas.current = { fit: vi.fn(), zoomTo: vi.fn(), zoomBy: vi.fn() } as unknown as KitCanvasHandle
    const fake = fakeEditor([command('view.zoomToFit', { title: 'Zoom Extents' })])
    render(frame(fake.editor, canvas))
    const registered = (fake.editor.opens as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0])
    expect(registered).not.toContain('view.zoomToFit')
    expect(registered).toEqual(expect.arrayContaining(['view.zoomIn', 'view.zoomOut', 'view.zoomToActual']))
  })

  it('clipboard rows run the kit own clipboard when given', () => {
    const copy = vi.fn()
    const { editor } = fakeEditor([command('edit.delete')])
    render(
      <KitEditorProvider editor={editor}>
        <ContextMenu at={{ x: 1, y: 1 }} onClose={() => undefined} testId="menu">
          {clipboardItems({ cut: false, copy: { onSelect: copy }, paste: { onSelect: () => undefined, disabled: true } })}
        </ContextMenu>
      </KitEditorProvider>,
    )
    expect([...document.querySelectorAll('[data-testid="menu"] [role="menuitem"]')].map((row) => row.textContent)).toEqual(['CopyCmd+C', 'PasteCmd+V', 'DeleteDelete'])
    click(byTestId('k-clipboard-copy'))
    expect(copy).toHaveBeenCalled()
  })

  it('the palette and the shortcut list name shared actions with the shared strings, and take the kit rows', () => {
    const fake = fakeEditor([command('file.export', { title: 'Export As', menu: ['File'], shortcut: 'Cmd+Alt+E' })])
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]} shortcuts={[{ group: 'Tools', label: 'Pen', keys: ['P'] }]}>
          <div />
        </EditorFrame>
      </KitEditorProvider>,
    )
    click(byTestId('k-more'))
    click(byTestId('k-shortcuts-open'))
    const rows = [...document.querySelectorAll('[data-testid="k-shortcut"]')].map((row) => row.textContent)
    expect(rows).toContain('Export…Cmd+Alt+E')
    expect(rows).toContain('PenP')
  })

  it('the frame provides the confirm dialog: useConfirm works inside it, which throws outside a provider', () => {
    let confirm: unknown = null
    function Asks() {
      confirm = useConfirm()
      return null
    }
    render(
      <KitEditorProvider editor={fakeEditor([]).editor}>
        <EditorFrame tabs={[]}>
          <Asks />
        </EditorFrame>
      </KitEditorProvider>,
    )
    expect(typeof confirm).toBe('function')
  })
})

describe('round 6: find context, keys in fields, menus-only frames, fact labels', () => {
  const FIND = [command('edit.find', { schema: { text: { type: 'string' } } })]
  const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)))

  it('gives the kit the frame find, opens empty with reopen empty, and tells the kit each match', async () => {
    localStorage.clear()
    const onMatch = vi.fn()
    const fake = fakeEditor(FIND, () => ({ count: 3, current: 2, page: 7 }))
    let found: ReturnType<typeof import('./shellHabits').useFrameFind> = null
    const { useFrameFind } = await import('./shellHabits')
    function Reader() {
      found = useFrameFind()
      return null
    }
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]} findOptions={{ reopen: 'empty', onMatch }}>
          <Reader />
        </EditorFrame>
      </KitEditorProvider>,
    )
    act(() => found!.show(false, 'delta'))
    await wait(20)
    expect(found!.match).toEqual({ count: 3, current: 2, page: 7 })
    expect(onMatch).toHaveBeenLastCalledWith({ count: 3, current: 2, page: 7 }, { count: 3, current: 2 })
    act(() => found!.close())
    expect(onMatch).toHaveBeenLastCalledWith(null, { count: null, current: null })
    key({ key: 'f', code: 'KeyF', ctrlKey: true })
    expect((byTestId('k-find-bar-input') as HTMLInputElement).value).toBe('')
    expect(found!.query).toBe('')
  })

  it('clears the kit highlight when the query empties or the bar closes, even with a find in flight', async () => {
    const onMatch = vi.fn()
    const fake = fakeEditor(FIND, () => ({ count: 1, current: 1 }))
    render(<KitEditorProvider editor={fake.editor}><EditorFrame tabs={[]} findOptions={{ onMatch }}><div /></EditorFrame></KitEditorProvider>)
    key({ key: 'f', code: 'KeyF', ctrlKey: true })
    const input = byTestId('k-find-bar-input') as HTMLInputElement
    type(input, 'delta')
    await wait(300)
    expect(onMatch).toHaveBeenLastCalledWith({ count: 1, current: 1 }, { count: 1, current: 1 })

    for (const dismiss of [() => type(input, ''), () => key({ key: 'Escape', code: 'Escape' })]) {
      let finish!: (answer: string) => void
      fake.run.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve }))
      type(input, 'river')
      await wait(300)
      onMatch.mockClear()
      dismiss()
      expect(onMatch).toHaveBeenLastCalledWith(null, { count: null, current: null })
      await act(async () => finish('{"count":2,"current":1}'))
      expect(onMatch).toHaveBeenCalledTimes(1)
    }
  })

  it("runs the kit's frame keys, in fields only when it asks, and the shared keys from the frame's own fields", () => {
    const fake = fakeEditor(FIND)
    const location = vi.fn()
    const outline = vi.fn()
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]} frameKeys={[{ key: 'Cmd+L', run: location, inFields: true }, { key: 'Cmd+Shift+O', run: outline }]}>
          <input data-testid="kit-field" />
        </EditorFrame>
      </KitEditorProvider>,
    )
    const press = (target: Element, init: KeyboardEventInit) => act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))
    press(byTestId('kit-field')!, { key: 'l', code: 'KeyL', ctrlKey: true })
    press(byTestId('kit-field')!, { key: 'O', code: 'KeyO', ctrlKey: true, shiftKey: true })
    expect(location).toHaveBeenCalledTimes(1)
    expect(outline).not.toHaveBeenCalled()
    key({ key: 'O', code: 'KeyO', ctrlKey: true, shiftKey: true })
    expect(outline).toHaveBeenCalledTimes(1)
    // In the find field (the frame's own), the palette key reaches the frame.
    key({ key: 'f', code: 'KeyF', ctrlKey: true })
    press(byTestId('k-find-bar-input')!, { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })
    expect(byTestId('k-palette')).not.toBeNull()
  })

  it('opens a kit whose tabs are all menus in Menus, with no command area and no mode button, unless it declares a mode', async () => {
    const { catalogTabs } = await import('./frame/menus')
    const fake = fakeEditor([command('file.properties', { menu: ['File'] })])
    ;(fake.editor.host as { display: unknown }).display = null
    const tabs = catalogTabs([{ path: ['File'], label: 'Properties…', command: 'file.properties' }])
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={tabs}>
          <div />
        </EditorFrame>
      </KitEditorProvider>,
    )
    expect(document.querySelector('.kui-app')?.getAttribute('data-mode')).toBe('menus')
    expect(byTestId('k-mode')).toBeNull()
    expect(document.querySelector('.kui-frame-top[data-menus-only]')).not.toBeNull()
    expect(document.querySelector('.kui-ribbon-body')).toBeNull()
    expect(document.querySelector('[data-kit-ui-id="menu:File"]')).not.toBeNull()
  })

  it('labels known facts with the shared strings, the kit labels first, the engine label last', () => {
    const shared = createStrings(KIT_UI_CATALOGS, 'zh-CN')
    const label = (key: string, english: string) => (key === 'Units' ? '图形单位' : ({ objects: 'factObjects', layers: 'factLayers' } as Record<string, string>)[key.toLowerCase()] ? shared(({ objects: 'factObjects', layers: 'factLayers' } as Record<string, string>)[key.toLowerCase()]) : english)
    expect(propertiesOf({ facts: [{ label: 'Objects', value: 12 }, { label: 'Units', value: 'mm' }, { key: 'layers', label: 'Layers', value: 3 }, { label: 'Current layer', value: '0' }] }, (english) => english, label).facts.map((fact) => fact.label)).toEqual(['对象数', '图形单位', '图层数', 'Current layer'])
  })
})

describe('properties in the frame (CM-S10, round 6)', () => {
  it("translates the engine's English fact labels it knows, takes the kit's first, and keeps the rest", async () => {
    const fake = fakeEditor([command('file.properties')], () => ({ facts: [{ label: 'Objects', value: '12' }, { label: 'Units', value: 'mm' }, { label: 'Model space extents', value: 'None' }], metadata: {} }))
    ;(fake.editor as { t: unknown }).t = createStrings(KIT_UI_CATALOGS, 'zh-CN')
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]} propertiesOptions={{ factLabels: (key) => (key === 'Units' ? '图形单位' : undefined) }}>
          <div />
        </EditorFrame>
      </KitEditorProvider>,
    )
    const open = (fake.editor.opens as ReturnType<typeof vi.fn>).mock.calls.find((call) => call[0] === 'file.properties')![1] as () => void
    await act(async () => open())
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
    const text = byTestId('k-properties')?.textContent ?? ''
    expect(text).toContain('对象数')
    expect(text).toContain('图形单位')
    expect(text).toContain('Model space extents')
  })
})

describe('round 7: keys the kit keeps, the live shortcut list, hidden commands', () => {
  it('cedes the keys the kit code handles (ownKeys, per platform) and its kit: rows, and lists live bindings only', async () => {
    const { catalogTabs } = await import('./frame/menus')
    const fake = fakeEditor([command('file.save', { title: 'Save', menu: ['File'], shortcut: 'Cmd+S' }), command('file.print', { title: 'Print', menu: ['File'] }), command('file.properties', { menu: ['File'] })])
    ;(fake.editor.host as { kitFiles: { canPrint: boolean } }).kitFiles.canPrint = true
    const tabs = catalogTabs([{ path: ['View'], label: 'Outline', command: 'kit:outline', shortcut: 'Cmd+Shift+P' }])
    const hidden = (id: string) => id === 'file.save' || id === 'file.print' || id === 'file.properties'
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={tabs} ownKeys={['Cmd+Shift+E', { key: 'Cmd+F', platform: 'mac' }]} hiddenCommands={hidden}>
          <div />
        </EditorFrame>
      </KitEditorProvider>,
    )
    // Off a Mac (jsdom), the Mac-only own key holds nothing; the kit: row keeps the palette key.
    expect(document.querySelector('.kui-app')?.getAttribute('data-ceded-keys')).toBe('Cmd+Shift+P')
    expect(fake.editor.opens).not.toHaveBeenCalledWith('file.print', expect.any(Function))
    expect(fake.editor.opens).not.toHaveBeenCalledWith('file.properties', expect.any(Function))
    const { shortcutGroups } = await import('./shellHabits')
    expect(shortcutGroups(fake.editor.commands, (english) => english, [], 'Editor', [], undefined, (item) => !hidden(item.id))).toEqual([])
  })

  it('opens the list of shortcuts from the kit (useFrameShortcuts)', async () => {
    const { useFrameShortcuts } = await import('./shellHabits')
    let control: { show: () => void } | null = null
    function Help() {
      control = useFrameShortcuts()
      return null
    }
    render(
      <KitEditorProvider editor={fakeEditor([command('format.bold', { title: 'Bold', menu: ['Format'], shortcut: 'Cmd+B' })]).editor}>
        <EditorFrame tabs={[]}>
          <Help />
        </EditorFrame>
      </KitEditorProvider>,
    )
    act(() => control!.show())
    expect(byTestId('k-shortcuts')).not.toBeNull()
  })
})

describe('own keys per platform (CM-T4)', () => {
  it('cedes a Mac-only key on a Mac and an off-Mac key elsewhere', async () => {
    const { cededKeys } = await import('./sharedKeys')
    const own = [{ key: 'Cmd+F', platform: 'mac' as const }, { key: 'Cmd+G', platform: 'other' as const }]
    expect([...cededKeys([], { mac: true, own }).keys()]).toEqual(['find'])
    expect([...cededKeys([], { mac: false, own }).keys()]).toEqual(['findNext'])
  })
})

describe('kit controls in the shared frame', () => {
  it('reads the kit options for each action and finds once on type then Enter', async () => {
    const fake = fakeEditor([command('edit.find'), command('edit.replace')])
    const onFindAll = vi.fn()
    let within = 'sheet'
    render(<KitEditorProvider editor={fake.editor}>
      <EditorFrame tabs={[]} findOptions={{
        options: () => <button data-testid="scope" onClick={() => { within = 'workbook' }}>Workbook</button>,
        params: () => ({ within }),
        onFindAll,
      }}><div /></EditorFrame>
    </KitEditorProvider>)
    key({ key: 'h', code: 'KeyH', ctrlKey: true })
    const field = byTestId('k-find-bar-input') as HTMLInputElement
    type(field, 'Q3')
    act(() => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)))
    expect(fake.run.mock.calls).toEqual([['edit.find', { text: 'Q3', matchCase: false, wholeWord: false, within: 'sheet' }]])
    click(byTestId('scope'))
    type(byTestId('k-find-bar-replace-input') as HTMLInputElement, 'Q4')
    click(byTestId('k-find-bar-replace-all'))
    await flush()
    expect(fake.run).toHaveBeenLastCalledWith('edit.replace', { text: 'Q3', replacement: 'Q4', all: true, matchCase: false, wholeWord: false, within: 'workbook' })
    click([...document.querySelectorAll('button')].find((button) => button.textContent === 'Find All')!)
    expect(onFindAll).toHaveBeenCalledWith('Q3', { matchCase: false, wholeWord: false, within: 'workbook' })
  })

  it('omits Fit from the menu, frame commands and keys when the kit has no page to fit', () => {
    const { editor } = fakeEditor([])
    const fit = vi.fn()
    const canvas = { current: { fit, zoomBy: vi.fn() } as unknown as KitCanvasHandle }
    render(<KitEditorProvider editor={editor}>
      <EditorFrame tabs={[]} canvas={canvas} zoom={1} zoomControl={{ fit: false }}><div /></EditorFrame>
    </KitEditorProvider>)
    key({ key: '0', ctrlKey: true })
    expect(fit).not.toHaveBeenCalled()
    expect(editor.opens).not.toHaveBeenCalledWith('view.zoomToFit', expect.any(Function))
    click(byTestId('kit-zoom-menu'))
    expect(byTestId('kit-zoom-menu-actual')).not.toBeNull()
    expect(byTestId('kit-zoom-menu-fit')).toBeNull()
  })

  it('opens the palette from the kit when its shortcut is ceded', async () => {
    const { useFramePalette } = await import('./index')
    const { editor } = fakeEditor([])
    function Menu() {
      const palette = useFramePalette()
      return <button data-testid="palette-row" onClick={palette?.show}>Commands</button>
    }
    render(<KitEditorProvider editor={editor}>
      <EditorFrame tabs={[]} ownKeys={['Cmd+Shift+P']}><Menu /></EditorFrame>
    </KitEditorProvider>)
    key({ key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true })
    expect(byTestId('k-palette')).toBeNull()
    click(byTestId('palette-row'))
    expect(byTestId('k-palette')).not.toBeNull()
  })
})

it('removes engine and kit-provided clipboard rows when the host withholds copy (EM33)', () => {
  const { editor } = fakeEditor([command('edit.cut'), command('edit.paste')])
  editor.host.permissions.copy = false
  render(
    <KitEditorProvider editor={editor}>
      <ContextMenu at={{ x: 10, y: 10 }} onClose={() => undefined} testId="menu">
        {clipboardItems({ copy: { onSelect: vi.fn() } })}
      </ContextMenu>
    </KitEditorProvider>,
  )
  const rows = [...document.querySelectorAll('[data-testid="menu"] [role="menuitem"]')]
  expect(rows.map(row => row.getAttribute('data-kit-ui-id'))).toEqual(['command:edit.paste'])
})

it('keeps document text out of the native Find field with copy disabled (EM33)', () => {
  localStorage.clear()
  const { editor } = fakeEditor([command('edit.find')])
  editor.host.permissions.copy = false
  const selectionText = vi.fn(() => 'Document selection')
  render(
    <KitEditorProvider editor={editor}>
      <EditorFrame tabs={[]} findOptions={{ selectionText }}><div /></EditorFrame>
    </KitEditorProvider>,
  )
  key({ key: 'f', code: 'KeyF', ctrlKey: true })
  expect((byTestId('k-find-bar-input') as HTMLInputElement).value).toBe('')
  expect(selectionText).not.toHaveBeenCalled()
})

describe('round 13: searchable shortcuts, replace and stay, names in find', () => {
  const REPLACE_SCHEMA = { text: { type: 'string' }, replacement: { type: 'string' }, all: { type: 'boolean' }, stay: { type: 'boolean' } }
  const pause = () => act(async () => new Promise((resolve) => setTimeout(resolve, 300)))
  const enter = (field: HTMLElement, init: KeyboardEventInit = {}) => act(() => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })))

  it('finds shortcuts by any word of their name, group or keys, and says when none matches', () => {
    localStorage.clear()
    const fake = fakeEditor([command('format.bold', { title: 'Bold', menu: ['Format'], shortcut: 'Cmd+B' }), command('format.italic', { title: 'Italic', menu: ['Format'], shortcut: 'Cmd+I' }), command('page.add', { title: 'New Page', menu: ['Page'], shortcut: 'Cmd+Shift+N' })])
    render(frame(fake.editor))
    click(byTestId('k-more'))
    click(byTestId('k-shortcuts-open'))
    const rows = () => [...document.querySelectorAll('[data-testid="k-shortcut"]')].map((row) => row.textContent)
    const search = byTestId('k-shortcuts-search') as HTMLInputElement
    expect(rows()).toEqual(expect.arrayContaining(['BoldCmd+B', 'ItalicCmd+I', 'New PageCmd+Shift+N', 'CommandsCmd+Shift+P']))
    type(search, 'ital')
    expect(rows()).toEqual(['ItalicCmd+I'])
    // A key, as written in the list, finds its row; words in any order, any case.
    type(search, 'cmd+shift')
    expect(rows()).toEqual(['New PageCmd+Shift+N', 'CommandsCmd+Shift+P'])
    type(search, 'FORMAT b')
    expect(rows()).toEqual(['BoldCmd+B'])
    expect(byTestId('k-shortcuts-empty')).toBeNull()
    type(search, 'nothing like it')
    expect(rows()).toEqual([])
    expect(byTestId('k-shortcuts-empty')?.textContent).toBe('No shortcut matches.')
    type(search, '')
    expect(rows()).toHaveLength(4)
  })

  it('keeps the groups whose rows match, and a ceded key by the command that holds it', async () => {
    const { shortcutsFound } = await import('./shellHabits')
    const groups = [
      { title: 'Format', rows: [{ label: 'Bold', shortcuts: ['Cmd+B'] }] },
      { title: 'Editor', rows: [{ label: 'Find…', shortcuts: [], ceded: 'Insert Link' }, { label: 'Commands', shortcuts: ['Cmd+Shift+P'] }] },
    ]
    expect(shortcutsFound(groups, 'link')).toEqual([{ title: 'Editor', rows: [{ label: 'Find…', shortcuts: [], ceded: 'Insert Link' }] }])
    expect(shortcutsFound(groups, ' ')).toEqual(groups)
  })

  it('replaces and stays on the match when the kit asks, through the engine stay parameter', async () => {
    localStorage.clear()
    const FIND = [command('edit.find', { schema: { text: { type: 'string' } } }), command('edit.replace', { schema: REPLACE_SCHEMA })]
    const fake = fakeEditor(FIND, (id, params) => (id === 'edit.find' ? { count: 3, current: 1 } : { count: 2, current: params.stay ? 1 : 2, replaced: 1 }))
    render(<KitEditorProvider editor={fake.editor}><EditorFrame tabs={[]} findOptions={{ replace: 'stay' }}><div /></EditorFrame></KitEditorProvider>)
    key({ key: 'h', code: 'KeyH', ctrlKey: true })
    type(byTestId('k-find-bar-input') as HTMLInputElement, 'colour')
    await pause()
    type(byTestId('k-find-bar-replace-input') as HTMLInputElement, 'color')
    click(byTestId('k-find-bar-replace'))
    await flush()
    expect(fake.run).toHaveBeenLastCalledWith('edit.replace', { text: 'colour', matchCase: false, wholeWord: false, replacement: 'color', stay: true })
    expect(byTestId('k-find-bar-count')?.textContent).toContain('1')
    // Enter goes on to the next match; Replace All is all, never stay.
    enter(byTestId('k-find-bar-input') as HTMLInputElement)
    await flush()
    expect(fake.run).toHaveBeenLastCalledWith('edit.find', { text: 'colour', matchCase: false, wholeWord: false })
    click(byTestId('k-find-bar-replace-all'))
    await flush()
    expect(fake.run).toHaveBeenLastCalledWith('edit.replace', { text: 'colour', matchCase: false, wholeWord: false, replacement: 'color', all: true })
  })

  it('goes on after Replace by default, and sends no stay to an engine that does not take it', async () => {
    for (const [findOptions, schema] of [[{}, REPLACE_SCHEMA], [{ replace: 'stay' as const }, { text: { type: 'string' }, replacement: { type: 'string' }, all: { type: 'boolean' } }]] as const) {
      localStorage.clear()
      const fake = fakeEditor([command('edit.find'), command('edit.replace', { schema })], () => ({ count: 2, current: 1 }))
      render(<KitEditorProvider editor={fake.editor}><EditorFrame tabs={[]} findOptions={findOptions}><div /></EditorFrame></KitEditorProvider>)
      key({ key: 'h', code: 'KeyH', ctrlKey: true })
      type(byTestId('k-find-bar-input') as HTMLInputElement, 'a')
      type(byTestId('k-find-bar-replace-input') as HTMLInputElement, 'b')
      click(byTestId('k-find-bar-replace'))
      await flush()
      expect(fake.run).toHaveBeenLastCalledWith('edit.replace', { text: 'a', matchCase: false, wholeWord: false, replacement: 'b' })
      for (const root of roots) act(() => root.unmount())
      roots = []
    }
  })

  it('finds the kit named objects in the bar of a kit without edit.find, reveals each and renames them', async () => {
    localStorage.clear()
    const frames = [{ id: 'f1', name: 'Hero' }, { id: 'f2', name: 'Footer' }, { id: 'f3', name: 'Hero copy' }, { id: 'f4', name: 'Superhero' }]
    const reveal = vi.fn()
    const rename = vi.fn(async (object: { id: string }, name: string) => {
      frames.find((item) => item.id === object.id)!.name = name
    })
    const onMatch = vi.fn()
    const fake = fakeEditor([])
    render(<KitEditorProvider editor={fake.editor}><EditorFrame tabs={[]} findOptions={{ names: { list: () => frames.map((item) => ({ ...item })), reveal, rename }, onMatch }}><div /></EditorFrame></KitEditorProvider>)
    key({ key: 'f', code: 'KeyF', ctrlKey: true })
    const field = byTestId('k-find-bar-input') as HTMLInputElement
    expect(field).not.toBeNull()
    // Names only: no Text or Names choice, and the engine is never asked.
    expect(byTestId('k-find-within')).toBeNull()
    type(field, 'hero')
    await pause()
    expect(reveal).toHaveBeenLastCalledWith({ id: 'f1', name: 'Hero' })
    expect(byTestId('k-find-bar-count')?.textContent).toContain('3')
    expect(onMatch).toHaveBeenLastCalledWith({ count: 3, current: 1, object: 'f1', name: 'Hero' }, { count: 3, current: 1 })
    enter(field)
    await flush()
    expect(reveal).toHaveBeenLastCalledWith({ id: 'f3', name: 'Hero copy' })
    enter(field, { shiftKey: true })
    await flush()
    enter(field, { shiftKey: true })
    await flush()
    expect(reveal).toHaveBeenLastCalledWith({ id: 'f4', name: 'Superhero' })
    // Whole Word leaves out Superhero.
    click(byTestId('k-find-bar-whole-word'))
    await flush()
    expect(byTestId('k-find-bar-count')?.textContent).toContain('2')
    click(byTestId('k-find-bar-whole-word'))
    await flush()
    // Replace renames the current match (every occurrence in its name) and goes on.
    key({ key: 'h', code: 'KeyH', ctrlKey: true })
    enter(field)
    await flush()
    const current = reveal.mock.calls.at(-1)![0] as { id: string }
    type(byTestId('k-find-bar-replace-input') as HTMLInputElement, 'Banner')
    click(byTestId('k-find-bar-replace'))
    await flush()
    expect(rename).toHaveBeenCalledTimes(1)
    expect(rename.mock.calls[0][0]).toEqual(expect.objectContaining({ id: current.id }))
    click(byTestId('k-find-bar-replace-all'))
    await flush()
    expect(frames.map((item) => item.name)).toEqual(['Banner', 'Footer', 'Banner copy', 'SuperBanner'])
    expect(byTestId('k-find-bar-count')?.textContent).not.toContain('2')
    expect(fake.run).not.toHaveBeenCalled()
  })

  it('offers Text and Names when the engine finds text, keeps the renamed object for review with stay', async () => {
    localStorage.clear()
    const frames = [{ id: 'a', name: 'Card' }, { id: 'b', name: 'Card back' }]
    const reveal = vi.fn()
    const rename = vi.fn(async (object: { id: string }, name: string) => {
      frames.find((item) => item.id === object.id)!.name = name
    })
    const onMatch = vi.fn()
    const fake = fakeEditor([command('edit.find'), command('edit.replace')], () => ({ count: 5, current: 1 }))
    render(<KitEditorProvider editor={fake.editor}><EditorFrame tabs={[]} findOptions={{ names: { list: () => frames.map((item) => ({ ...item })), reveal, rename, label: 'Frame names' }, replace: 'stay', onMatch }}><div /></EditorFrame></KitEditorProvider>)
    key({ key: 'h', code: 'KeyH', ctrlKey: true })
    const within = byTestId('k-find-within') as HTMLSelectElement
    expect([...within.options].map((option) => option.textContent)).toEqual(['Text', 'Frame names'])
    type(byTestId('k-find-bar-input') as HTMLInputElement, 'card')
    await pause()
    expect(fake.run).toHaveBeenLastCalledWith('edit.find', { text: 'card', matchCase: false, wholeWord: false })
    act(() => {
      within.value = 'names'
      within.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    expect(reveal).toHaveBeenLastCalledWith({ id: 'a', name: 'Card' })
    expect(byTestId('k-find-bar-count')?.textContent).toContain('2')
    type(byTestId('k-find-bar-replace-input') as HTMLInputElement, 'Tile')
    click(byTestId('k-find-bar-replace'))
    await flush()
    // Stay: the renamed object stays the one shown, no longer a match; Enter goes on to the next.
    expect(frames[0].name).toBe('Tile')
    expect(reveal).toHaveBeenCalledTimes(1)
    expect(onMatch).toHaveBeenLastCalledWith({ count: 1, current: 0, replaced: 1, object: 'a', name: 'Tile' }, { count: 1, current: 0 })
    enter(byTestId('k-find-bar-input') as HTMLInputElement)
    await flush()
    expect(reveal).toHaveBeenLastCalledWith({ id: 'b', name: 'Card back' })
    expect(fake.run.mock.calls.filter((call) => call[0] === 'edit.replace')).toEqual([])
  })

  it('matches names with Match Case and Whole Word, and renames every occurrence in a name', async () => {
    const { findInNames, renameMatch } = await import('./shellHabits')
    const objects = [{ id: '1', name: 'Logo' }, { id: '2', name: 'logo dark' }, { id: '3', name: 'Logos' }, { id: '4', name: 'Café logo' }]
    expect(findInNames(objects, 'logo', { matchCase: false, wholeWord: false }).map((item) => item.id)).toEqual(['1', '2', '3', '4'])
    expect(findInNames(objects, 'Logo', { matchCase: true, wholeWord: false }).map((item) => item.id)).toEqual(['1', '3'])
    expect(findInNames(objects, 'logo', { matchCase: false, wholeWord: true }).map((item) => item.id)).toEqual(['1', '2', '4'])
    expect(findInNames(objects, 'café', { matchCase: false, wholeWord: true }).map((item) => item.id)).toEqual(['4'])
    expect(findInNames(objects, '', { matchCase: false, wholeWord: false })).toEqual([])
    expect(renameMatch('logo / LOGO', 'logo', 'mark', { matchCase: false, wholeWord: false })).toBe('mark / mark')
    expect(renameMatch('a.b', '.', '$&', { matchCase: false, wholeWord: false })).toBe('a$&b')
  })
})
