// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast, writeKitStore, type ExportField, type ExportValue } from '@kition/tessera/ui'
import { KIT_UI_PROTOCOL, KitPeer, type HostPeer } from '@kition/kit-ui-protocol'
import { KIT_UI_CATALOGS, KitEditorProvider, useKitEditorState, type KitEditor, type KitSession } from './editor'
import { EditorFrame } from './frame/EditorFrame'
import { createStrings } from './strings'
import { EMPTY_UI_CONFIG } from './uiConfig'
import { createUiStore } from './uiStore'
import { connectHost, type HostConnection } from './host'
import type { KitCommand } from './engine/kitModule'
import { exportFields, exportParams, exportedFiles, parameterFormats, useExport as useExportHook, withinLimits, type ExportOptions } from './useExport'
import { fileMenu, fileTab } from './fileMenu'
import type { FrameTab } from './frame/menus'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const command = (id: string, schema: Record<string, unknown> | null = null): KitCommand => ({ id, title: id, description: null, group: '', mutates: false, enabled: true, menu: ['File'], shortcut: null, schema })

const EXPORT = command('file.export', {
  format: { type: 'string', enum: ['png', 'pdf'], required: true },
  pages: { type: 'string', description: 'Pages' },
  scale: { type: 'number', minimum: 0.1, maximum: 8, description: 'Pixels per unit. Formats: png.' },
  quality: { type: 'integer', minimum: 0, maximum: 100, description: 'Formats: jpg.' },
  background: { type: 'string', description: 'A colour or transparent. Formats: png, pdf.' },
  embedFonts: { type: 'boolean', description: 'Formats: pdf.' },
  marks: { type: 'string', enum: ['none', 'crop'] },
  note: { type: 'string' },
})

describe('exportFields', () => {
  it('draws each parameter as the control its schema says, for the formats it names', () => {
    const fields = exportFields(EXPORT, { formats: ['png', 'pdf'] })
    expect(fields.map((field) => [field.name, field.kind, field.formats])).toEqual([
      ['scale', 'scale', ['png']],
      ['background', 'color', ['png', 'pdf']],
      ['embedFonts', 'boolean', ['pdf']],
      ['marks', 'choice', undefined],
      ['note', 'text', undefined],
    ])
    // The schema's limits; a boolean without a default may stay unset.
    expect(fields[0]).toMatchObject({ min: 0.1, max: 8 })
    expect(fields[2]).toMatchObject({ optional: true })
    expect(fields.find((field) => field.name === 'embedFonts')?.label).toBe('Embed fonts')
  })

  it('shows dpi as the scale row with ppi, and takes overrides', () => {
    const dpi = command('file.export', { format: { type: 'string', required: true }, dpi: { type: 'number' }, marks: { type: 'boolean' } })
    const fields = exportFields(dpi, { formats: ['png'], ppi: 72, overrides: { marks: null, scale: { label: 'Size' } } })
    expect(fields).toEqual([{ name: 'scale', label: 'Size', kind: 'scale', ppi: 72 }])
  })

  it('reads the formats of a parameter from its description (CM-F3)', () => {
    expect(parameterFormats('Pixels per unit. Formats: png, JPG.')).toEqual(['png', 'jpg'])
    expect(parameterFormats('The output format: one of png, pdf')).toBeNull()
  })
})

describe('exportParams', () => {
  const fields = exportFields(EXPORT, { formats: ['png', 'pdf'] })
  it('passes the format, the scope and the values that apply to the format', () => {
    expect(exportParams({ format: 'pdf', scale: 2, embedFonts: true, background: '' }, { fields })).toEqual({ format: 'pdf', embedFonts: true })
    expect(exportParams({ format: 'png', scale: 2, pages: ' 1-3 ', embedFonts: true }, { fields, scope: { id: 'range', label: 'Pages', range: true } })).toEqual({ format: 'png', pages: '1-3', scale: 2 })
    expect(exportParams({ format: 'png' }, { fields, scope: { id: 'selection', label: 'Selection', params: () => ({ ids: ['a'] }) } })).toEqual({ format: 'png', ids: ['a'] })
  })

  it('sends a colour as a colour object, and shows a colour object default as #RRGGBB', () => {
    expect(exportParams({ format: 'png', background: '#ff8800' }, { fields })).toEqual({ format: 'png', background: { rgb: '#FF8800' } })
    expect(exportParams({ format: 'png', background: 'transparent' }, { fields })).toEqual({ format: 'png', background: 'transparent' })
    const object = command('file.export', { format: { type: 'string', required: true }, background: { type: 'object', default: { rgb: '#FFFFFF' } } })
    const shown = exportFields(object, { formats: ['png'] })
    expect(shown).toEqual([{ name: 'background', label: 'Background', kind: 'color', default: '#FFFFFF' }])
    expect(exportParams({ format: 'png' }, { fields: shown })).toEqual({ format: 'png', background: { rgb: '#FFFFFF' } })
    const theme = command('file.export', { format: { type: 'string', required: true }, background: { type: 'object', default: { theme: 'accent1' } } })
    expect(exportFields(theme, { formats: ['png'] })).toEqual([{ name: 'background', label: 'Background', kind: 'color' }])
  })

  it('writes the scale as dpi for a command that takes dpi', () => {
    const dpi = command('file.export', { format: { type: 'string', required: true }, dpi: { type: 'number' } })
    expect(exportParams({ format: 'png', scale: 2 }, { fields: exportFields(dpi, { formats: ['png'], ppi: 150 }), command: dpi, ppi: 150 })).toEqual({ format: 'png', dpi: 300 })
  })
})

describe('exportedFiles', () => {
  it('reads one file in base64, or the outputs of the engine', async () => {
    const [svg] = await exportedFiles({ data: btoa('svg!'), extension: 'svg' }, { format: 'svg', baseName: 'Plan' })
    expect([svg.name, text(svg.bytes)]).toEqual(['Plan.svg', 'svg!'])
    const [png] = await exportedFiles({ dataBase64: btoa('x'), mime: 'image/png' }, { format: 'png', baseName: 'A', dataField: 'dataBase64' })
    expect([png.name, text(png.bytes), png.mime]).toEqual(['A.png', 'x', 'image/png'])
    const takeOutput = vi.fn(async (id: string) => new TextEncoder().encode(id))
    expect(await exportedFiles({ outputs: [{ id: 'o1', suggestedName: 'A-1.png' }, { id: 'o2', suggestedName: 'A-2.png' }] }, { format: 'png', baseName: 'A', takeOutput })).toHaveLength(2)
    await expect(exportedFiles({ ok: true }, { format: 'png', baseName: 'A' })).rejects.toThrow('the export answered no file')
  })

  // regressions/issue-export-warnings-unseen
  it('reads what the files do not hold: the answer\'s warnings, and those of one output', async () => {
    const [one] = await exportedFiles({ data: btoa('x'), warnings: ['The video is a still.', '', 7] }, { format: 'svg', baseName: 'Plan' })
    expect(one.warnings).toEqual(['The video is a still.'])
    const takeOutput = async () => new Uint8Array([1])
    const files = await exportedFiles({ outputs: [{ id: 'a', suggestedName: 'A.png' }, { id: 'b', suggestedName: 'B.png', warnings: ['No blur.'] }], warnings: ['No sound.'] }, { format: 'png', baseName: 'A', takeOutput })
    expect(files.map((file) => file.warnings)).toEqual([['No sound.'], ['No blur.']])
  })
})

let container: HTMLDivElement
let roots: Root[] = []
beforeEach(() => localStorage.clear())
afterEach(() => {
  for (const root of roots) act(() => root.unmount())
  roots = []
  container?.remove()
  act(() => toast.dismiss())
})

function render(node: ReactNode) {
  container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(node))
}

const t = createStrings(KIT_UI_CATALOGS, 'en-US')
const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const click = (element: Element | null) => act(() => void element?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const text = (bytes: unknown) => new TextDecoder().decode(bytes as Uint8Array)
const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)))

type Fake = { editor: KitEditor; run: ReturnType<typeof vi.fn>; invoke: ReturnType<typeof vi.fn>; exportFile: ReturnType<typeof vi.fn>; opens: ReturnType<typeof vi.fn>; print: ReturnType<typeof vi.fn> }

function fakeEditor({ answer = async () => JSON.stringify({ data: btoa('PNG'), extension: 'png' }), capabilities = [] as string[], exports = [{ extension: 'png' }, { extension: 'pdf' }], commands = [EXPORT] }: { answer?: (id: string, params: Record<string, unknown>) => Promise<string>; capabilities?: string[]; exports?: { extension: string }[]; commands?: KitCommand[] } = {}): Fake {
  const run = vi.fn(async (id: string, params: Record<string, unknown>) => answer(id, params))
  // An engine step takes time (a worker's answer): one that answers at once would never let the page go on.
  const invoke = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    return JSON.stringify({ finished: false, progress: 0.25, phrase: 'Frame 6 of 24' })
  })
  const exportFile = vi.fn(async (path: string) => path)
  const opens = vi.fn(() => () => undefined)
  const print = vi.fn(async () => true)
  const ui = createUiStore(EMPTY_UI_CONFIG, null, () => undefined)
  const editor = {
    session: { doc: { info: { canUndo: false, canRedo: false, dirty: false, revision: 1 }, invoke, takeOutput: vi.fn() }, dirty: false, saving: false, editedBy: null, run },
    host: {
      ui,
      kit: { id: 'kit.test', version: '1' },
      display: 'menus',
      readOnly: false,
      exports,
      exportData: null,
      permissions: { download: true, export: true, share: true },
      init: { locale: 'en-US', capabilities, shortcuts: [], document: { path: 'plans/Plan.kboard' } },
      declaration: null,
      peer: { handle() {} },
      exportFile,
      kitFiles: { canPick: capabilities.includes('files-pick'), canPrint: capabilities.includes('print'), canReveal: capabilities.includes('files-reveal'), reveal: vi.fn(async () => true), print },
      openAgent: vi.fn(),
    },
    commands,
    canUndo: false,
    canRedo: false,
    byId: new Map(commands.map((item) => [item.id, item])),
    enabled: () => true,
    run: vi.fn(async () => null),
    ask: vi.fn(),
    query: vi.fn(),
    save: vi.fn(async () => undefined),
    report: vi.fn(),
    dialog: null,
    setDialog: vi.fn(),
    opens,
    t,
    phrase: (english: string) => english,
    testId: 'k',
  } as unknown as KitEditor
  return { editor, run, invoke, exportFile, opens, print }
}

function frame(editor: KitEditor, exportOptions?: ExportOptions, tabs: readonly FrameTab[] = []) {
  return (
    <KitEditorProvider editor={editor}>
      <EditorFrame tabs={tabs} exportOptions={exportOptions}>
        <div />
      </EditorFrame>
    </KitEditorProvider>
  )
}

/** Opens the export dialog as a person does without the File menu: Mod+Shift+E (the frame's own key for file.export). */
const openExport = () => act(() => void document.querySelector('.kui-app')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true })))
/** Points at a submenu row, which opens its flyout. */
const hover = (element: Element | null) => act(() => void element?.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
const pressedFormat = () => document.querySelector('[data-testid="k-export-dialog-format"] [aria-pressed="true"], [data-testid="k-export-dialog-format"] [aria-checked="true"]')?.textContent

describe('the export dialog in the editor frame (CM-F)', () => {
  it('offers File ▸ Export ▸ each format when the manifest has exports, and registers file.export to open the dialog', () => {
    const fake = fakeEditor()
    render(frame(fake.editor, undefined, [fileTab(fake.editor)]))
    // No export button of its own in the top bar: Export is in the File menu.
    expect(byTestId('k-export')).toBeNull()
    expect(fake.opens).toHaveBeenCalledWith('file.export', expect.any(Function))
    click(byTestId('k-menu-File'))
    const menu = byTestId('k-file-export-menu')
    expect(menu?.textContent).toContain('Export')
    hover(menu)
    expect(byTestId('k-file-export-png')?.textContent).toContain('PNG…')
    expect(byTestId('k-file-export-pdf')?.textContent).toContain('PDF…')
    expect(byTestId('k-file-export-more')?.textContent).toContain('More Export Options…')
    click(byTestId('k-file-export-pdf'))
    expect(byTestId('k-export-dialog')).not.toBeNull()
    expect(pressedFormat()).toBe('PDF')
  })

  it('has no File ▸ Export without exports', () => {
    const fake = fakeEditor({ exports: [], commands: [EXPORT, command('file.properties')] })
    render(frame(fake.editor, undefined, [fileTab(fake.editor)]))
    expect(byTestId('k-export')).toBeNull()
    click(byTestId('k-menu-File'))
    expect(document.querySelector('.kui-popover [data-kit-ui-id="command:file.properties"]')).not.toBeNull()
    expect(byTestId('k-file-export-menu')).toBeNull()
    expect(document.querySelector('[data-kit-ui-id="command:file.export"]')).toBeNull()
    expect(fake.opens).not.toHaveBeenCalledWith('file.export', expect.any(Function))
  })

  it('opens on Mod+Shift+E', () => {
    render(frame(fakeEditor().editor))
    act(() => void document.querySelector('.kui-app')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, bubbles: true })))
    expect(byTestId('k-export-dialog')).not.toBeNull()
  })

  it('exports beside the document, says so once, and offers the values next time (CM-F10, CM-F12)', async () => {
    const fake = fakeEditor()
    render(frame(fake.editor, { scopes: [{ id: 'all', label: 'All pages' }, { id: 'current', label: 'This page', params: () => ({ pages: '2' }) }] }))
    openExport()
    click(document.querySelector('[data-testid="k-export-dialog-scope"] button:nth-child(2)'))
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(fake.run).toHaveBeenCalledWith('file.export', { format: 'png', pages: '2' })
    expect(fake.exportFile.mock.calls.map(([path, bytes]) => [path, text(bytes)])).toEqual([['plans/Plan.png', 'PNG']])
    expect(byTestId('k-export-dialog')).toBeNull()
    expect(document.body.textContent).toContain('Exported Plan.png')
    expect(document.body.textContent).not.toContain('Show')
    expect(JSON.parse(localStorage.getItem('kit:kit.test:export') ?? localStorage.getItem(Object.keys(localStorage).find((key) => key.includes('export')) ?? '') ?? 'null')).toMatchObject({ value: { format: 'png' }, scope: 'current' })
    openExport()
    expect(document.querySelector('[data-testid="k-export-dialog-scope"] [aria-pressed="true"], [data-testid="k-export-dialog-scope"] [aria-checked="true"]')?.textContent).toBe('This page')
  })

  // regressions/issue-export-warnings-unseen
  it('says in its notice what the files do not hold', async () => {
    const fake = fakeEditor()
    let files = [{ name: 'Plan.svg', bytes: new Uint8Array([1]), warnings: ['The video is a still.'] }]
    render(frame(fake.editor, { run: async () => files }))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(document.querySelector('.kui-toast[data-level="warning"]')?.textContent).toContain('Exported Plan.svg')
    expect(document.body.textContent).toContain('The video is a still.')
    act(() => toast.dismiss())
    files = ['A', 'B', 'C', 'D'].map((name) => ({ name: `${name}.svg`, bytes: new Uint8Array([1]), warnings: ['No blur.'] }))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    const said = document.querySelector('.kui-toast')?.textContent
    expect(said).toContain('C.svg: No blur.')
    expect(said).not.toContain('D.svg')
  })

  it('offers Show when the host can reveal the file', async () => {
    const fake = fakeEditor({ capabilities: ['files-reveal'] })
    render(frame(fake.editor))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    const show = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Show')
    expect(show).toBeDefined()
    click(show!)
    expect((fake.editor.host.kitFiles as unknown as { reveal: ReturnType<typeof vi.fn> }).reveal).toHaveBeenCalledWith({ path: 'plans/Plan.png' })
  })

  it('refuses an export when host/write names no file, then uses the committed name on retry', async () => {
    const fake = fakeEditor({ capabilities: ['files-reveal'] })
    const channel = new MessageChannel()
    const peer = new KitPeer(channel.port1, 'h') as HostPeer
    const connecting = connectHost(fake.editor.host.kit)
    window.dispatchEvent(new MessageEvent('message', { source: window, data: { kitionKitUi: 1, protocol: KIT_UI_PROTOCOL }, ports: [channel.port2] }))
    const ready = peer.request('ui/initialize', {
      protocol: KIT_UI_PROTOCOL, host: { name: 'host', version: '1' },
      document: { path: 'plans/Plan.kboard', name: 'Plan.kboard' },
      theme: { colorScheme: 'light', tokens: {} }, locale: 'en-US', shortcuts: [], capabilities: ['files-reveal'],
    })
    const connection = await connecting
    connection.opened()
    await ready
    try {
      fake.editor.host.exportFile = connection.exportFile
      let answer: unknown
      peer.handle('host/write', () => answer as { path: string; version: string })
      render(frame(fake.editor))
      openExport()
      for (answer of [{ path: '' }, {}, null, { path: '   ' }, { path: 7 }]) {
        click(byTestId('k-export-dialog-export'))
        await flush()
        expect(byTestId('k-export-dialog-error')?.textContent).toBe('Export failed: The host did not write plans/Plan.png.')
        expect(document.body.textContent).not.toContain('Exported')
        expect(document.body.textContent).not.toContain('Show')
      }
      answer = { path: 'plans/Plan 2.png', version: 'v1' }
      click(byTestId('k-export-dialog-export'))
      await flush()
      expect(byTestId('k-export-dialog')).toBeNull()
      expect(document.body.textContent).toContain('Exported Plan 2.png')
    } finally {
      connection.close()
      peer.close()
    }
  })

  it('keeps the dialog and its values open on a failure (CM-F12)', async () => {
    const fake = fakeEditor({
      answer: async () => {
        throw new Error('the page is empty')
      },
    })
    render(frame(fake.editor))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(byTestId('k-export-dialog')).not.toBeNull()
    expect(byTestId('k-export-dialog-error')?.textContent).toContain('Export failed: the page is empty')
    expect(fake.exportFile).not.toHaveBeenCalled()
  })

  it('shows the progress of a long export and stops it (CM-F5, CM-F13)', async () => {
    const fake = fakeEditor({ answer: async () => JSON.stringify({ job: 7 }) })
    render(frame(fake.editor))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(fake.invoke).toHaveBeenCalledWith('exportStep', 7, 150)
    expect(byTestId('k-export-dialog')?.textContent).toContain('Frame 6 of 24')
    click(byTestId('k-export-dialog-stop'))
    await flush()
    await flush()
    expect(fake.invoke).toHaveBeenCalledWith('exportCancel', 7)
    expect(fake.exportFile).not.toHaveBeenCalled()
    expect(byTestId('k-export-dialog-progress')).toBeNull()
  })

  it('writes a long export once it finishes', async () => {
    const fake = fakeEditor({ answer: async () => JSON.stringify({ job: 'j' }) })
    fake.invoke.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      return JSON.stringify({ finished: true, progress: 1, result: { data: btoa('MP4'), extension: 'mp4' } })
    })
    render(frame(fake.editor))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(fake.exportFile.mock.calls.map(([path, bytes]) => [path, text(bytes)])).toEqual([['plans/Plan.mp4', 'MP4']])
  })

  it("runs a kit's own export with the same progress and stop", async () => {
    const fake = fakeEditor()
    const files = [{ name: 'Plan-1.png', bytes: new Uint8Array([1]) }, { name: 'Plan-2.png', bytes: new Uint8Array([2]) }]
    const run = vi.fn(async (params: Record<string, unknown>, context: { progress: (progress: { fraction: number | null }) => void }) => {
      context.progress({ fraction: 0.5 })
      return files
    })
    render(frame(fake.editor, { run }))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(run).toHaveBeenCalledWith({ format: 'png' }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(fake.exportFile.mock.calls.map((call) => call[0])).toEqual(['plans/Plan-1.png', 'plans/Plan-2.png'])
    expect(document.body.textContent).toContain('Exported 2 files')
  })

  it('prints on Mod+P through the host when it prints (CM-F15)', async () => {
    const fake = fakeEditor({ capabilities: ['print'], commands: [EXPORT, command('file.print')], answer: async () => JSON.stringify({ data: btoa('%PDF') }) })
    render(frame(fake.editor))
    expect(fake.opens).toHaveBeenCalledWith('file.print', expect.any(Function))
    act(() => void document.querySelector('.kui-app')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, bubbles: true })))
    await flush()
    expect(fake.run).toHaveBeenCalledWith('file.print', {})
    expect(fake.print.mock.calls.map(([job]) => [text(job.bytes), job.title])).toEqual([['%PDF', 'Plan']])
  })
})

describe('fileMenu (CM-S1)', () => {
  it('lists the rows the kit has in the fixed order, the groups apart, with the shared labels', () => {
    const commands = ['file.properties', 'file.print', 'file.export', 'file.import', 'file.saveCopy', 'file.newFromTemplate'].map((id) => command(id))
    const { editor } = fakeEditor({ commands, capabilities: ['print'] })
    expect(fileMenu(editor, { own: [{ label: 'Render Queue', command: 'render.queue' }] }).map((row) => row.label)).toEqual(['New from Template…', '---', 'Save a Copy…', 'Import…', 'Export…', 'Print…', '---', 'Render Queue', '---', 'Properties…'])
    expect(fileMenu(editor).find((row) => row.command === 'file.export')?.shortcut).toBe('Cmd+Shift+E')
  })

  it('leaves out Print… when the host cannot print, and Export… without exports', () => {
    const { editor } = fakeEditor({ commands: [command('file.export'), command('file.print')], exports: [] })
    expect(fileMenu(editor)).toEqual([])
  })

  it('labels the rows in Chinese', () => {
    const { editor } = fakeEditor({ commands: [command('file.export'), command('file.properties')] })
    const zh = { ...editor, t: createStrings(KIT_UI_CATALOGS, 'zh-CN') } as KitEditor
    expect(fileMenu(zh).map((row) => row.label)).toEqual(['导出…', '---', '属性…'])
  })
})

describe('openers (CM-F7)', () => {
  it('opens the registered dialog for a command run without parameters, and runs it with them', async () => {
    const run = vi.fn(async () => '{}')
    const session = { doc: { commandList: [EXPORT], disabledCommands: async () => [] }, change: { revision: 0 }, run } as unknown as KitSession<unknown>
    const host = { ui: createUiStore(EMPTY_UI_CONFIG, null, () => undefined) } as unknown as HostConnection
    let editor!: KitEditor
    function Probe() {
      editor = useKitEditorState(session, host, (key) => key, 'k')
      return null
    }
    render(<Probe />)
    await act(async () => undefined)
    const open = vi.fn()
    const remove = editor.opens('file.export', open)
    await act(async () => void (await editor.run('file.export')))
    editor.ask('file.export')
    expect(open).toHaveBeenCalledTimes(2)
    expect(run).not.toHaveBeenCalled()
    // Parameters, even none in an object, are the engine's call.
    await act(async () => void (await editor.run('file.export', {})))
    expect(run).toHaveBeenCalledWith('file.export', {})
    await act(async () => void (await editor.run('file.export', { format: 'png' })))
    expect(run).toHaveBeenCalledWith('file.export', { format: 'png' })
    remove()
    await act(async () => void (await editor.run('file.export')))
    expect(open).toHaveBeenCalledTimes(2)
  })
})

describe('round of the pilot kits (export, print, File menu, strings)', () => {
  it('sends the default a field shows, not an unset optional one, and lets an override add any parameter', () => {
    const schema = command('file.export', { format: { type: 'string', required: true }, scale: { type: 'number', default: 2 }, paper: { type: 'string' }, plotStyleTable: { type: 'json' }, crop: { type: 'boolean' } })
    const fields = exportFields(schema, { formats: ['pdf'], overrides: { plotStyleTable: { kind: 'text', label: 'Plot style table' } } })
    expect(fields.map((field) => [field.name, field.kind])).toEqual([
      ['scale', 'scale'],
      ['paper', 'text'],
      ['plotStyleTable', 'text'],
      ['crop', 'boolean'],
    ])
    expect(exportParams({ format: 'pdf' }, { fields })).toEqual({ format: 'pdf', scale: 2 })
    expect(exportParams({ format: 'pdf', crop: false, paper: 'A3' }, { fields })).toEqual({ format: 'pdf', scale: 2, crop: false, paper: 'A3' })
  })

  it('offers a scope only for its formats, and takes the fields as a function of the values', async () => {
    const fake = fakeEditor()
    const fields = vi.fn((value: { format: string }, _scope: string | undefined, made: readonly unknown[]) => (value.format === 'pdf' ? [] : made))
    render(frame(fake.editor, { scopes: [{ id: 'page', label: 'This page' }, { id: 'all', label: 'All pages', formats: ['pdf'] }], fields: fields as never }))
    openExport()
    expect(document.querySelector('[data-testid="k-export-dialog-scope"]')).toBeNull()
    click([...document.querySelectorAll('[data-testid="k-export-dialog-format"] button')].find((button) => button.textContent === 'PDF')!)
    expect([...document.querySelectorAll('[data-testid="k-export-dialog-scope"] button')].map((button) => button.textContent)).toEqual(['This page', 'All pages'])
    expect(fields).toHaveBeenCalled()
  })

  it('asks for the print options first when file.print has parameters', async () => {
    const PRINT = command('file.print', { copies: { type: 'integer' }, path: { type: 'string' }, pages: { type: 'string' }, fit: { type: 'boolean' } })
    const fake = fakeEditor({ capabilities: ['print'], commands: [EXPORT, PRINT], answer: async () => JSON.stringify({ data: btoa('%PDF') }) })
    render(frame(fake.editor))
    act(() => void document.querySelector('.kui-app')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, bubbles: true })))
    expect(fake.run).not.toHaveBeenCalled()
    const dialog = document.querySelector('.kui-dialog') as HTMLElement
    expect(dialog.textContent).toContain('Print…')
    const labels = [...dialog.querySelectorAll('label')].map((label) => label.textContent ?? '')
    expect(labels.findIndex((text) => text.includes('pages'))).toBeLessThan(labels.findIndex((text) => text.includes('fit')))
    expect(labels.some((text) => text.includes('path'))).toBe(false)
  })

  it('names the File menu File in every locale, and keeps the kit submenus', async () => {
    const { fileTab } = await import('./fileMenu')
    const { editor } = fakeEditor({ commands: [command('file.properties')] })
    const tab = fileTab({ ...editor, t: createStrings(KIT_UI_CATALOGS, 'zh-CN') } as KitEditor, { own: [{ label: 'Package', rows: [{ label: 'Fonts', command: 'package.fonts' }] }] })
    expect([tab.id, tab.label]).toEqual(['File', '文件'])
    expect(tab.menu!.rows.map((row) => [row.path.join('/'), row.label])).toEqual([
      ['File/Package', 'Fonts'],
      ['File', '---'],
      ['File', '属性…'],
    ])
  })

  it('leaves out a kit string that would shadow a shared one', async () => {
    const { createKitStrings } = await import('./editor')
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const t = createKitStrings({ 'en-US': { commonExport: 'Download', title: 'Plan' } }, 'en-US')
    expect([t('commonExport'), t('title')]).toEqual(['Export…', 'Plan'])
    expect(error.mock.calls[0][0]).toContain('commonExport')
    error.mockRestore()
  })
})

describe('export, round 7', () => {
  it('draws width and height as one size field, numbers as a choice, clearable numbers, and sends them back as numbers', () => {
    const schema = command('file.export', { format: { type: 'string', required: true }, width: { type: 'integer', default: 1920 }, height: { type: 'integer', default: 1080 }, fps: { type: 'number', enum: [24, 30, 60], default: 30 }, bitrate: { type: 'integer' } })
    const fields = exportFields(schema, { formats: ['mp4'] })
    expect(fields.map((field) => [field.name, field.kind])).toEqual([
      ['size', 'size'],
      ['fps', 'choice'],
      ['bitrate', 'number'],
    ])
    expect(fields[2]).toMatchObject({ clearable: true })
    expect(exportParams({ format: 'mp4', fps: '60' }, { fields, command: schema })).toEqual({ format: 'mp4', width: 1920, height: 1080, fps: 60 })
    expect(exportParams({ format: 'mp4', width: 640, height: 360 }, { fields, command: schema })).toEqual({ format: 'mp4', width: 640, height: 360, fps: 30 })
  })

  it('opens at a given format, scope and values, with the default scope a function of the moment', () => {
    const fake = fakeEditor()
    let controller: ReturnType<typeof import('./useExport').useExport> | null = null
    function Probe() {
      controller = useExportHook({ scopes: [{ id: 'page', label: 'Page' }, { id: 'selection', label: 'Selection' }], defaultScope: () => 'selection' })
      return <>{controller.dialog}</>
    }
    render(
      <KitEditorProvider editor={fake.editor}>
        <Probe />
      </KitEditorProvider>,
    )
    act(() => controller!.open())
    expect(document.querySelector('[data-testid="k-export-dialog-scope"] [aria-pressed="true"], [data-testid="k-export-dialog-scope"] [aria-checked="true"]')?.textContent).toBe('Selection')
    act(() => controller!.close())
    act(() => controller!.open({ format: 'pdf', scope: 'page' }))
    expect(document.querySelector('[data-testid="k-export-dialog-format"] [aria-pressed="true"], [data-testid="k-export-dialog-format"] [aria-checked="true"]')?.textContent).toBe('PDF')
  })

  it('stops a running export and writes nothing when the host denies file.export meanwhile', async () => {
    const fake = fakeEditor({ answer: async () => JSON.stringify({ job: 1 }) })
    render(frame(fake.editor))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    act(() => (fake.editor.host as unknown as { ui: { replace: (config: unknown) => void } }).ui.replace({ ...EMPTY_UI_CONFIG, disable: ['command:file.export'] }))
    await flush()
    await flush()
    expect(fake.invoke).toHaveBeenCalledWith('exportCancel', 1)
    expect(fake.exportFile).not.toHaveBeenCalled()
  })
})

describe('working-format copies and KitFiles destinations', () => {
  function opener(fake: Fake) {
    const call = fake.opens.mock.calls.find(([id]) => id === 'file.saveCopy')
    expect(call).toBeDefined()
    return call![1] as () => Promise<void>
  }

  it('asks for the working-format name before running, writes the returned bytes and reveals the copy', async () => {
    const copy = command('file.saveCopy', { path: { type: 'file', access: 'create', accept: ['kboard'] } })
    const fake = fakeEditor({ commands: [copy], exports: [], capabilities: ['files-pick', 'files-reveal'], answer: async () => JSON.stringify({ data: btoa('copy') }) })
    fake.editor.host.init.document.name = 'Imported.board'
    const target = { handle: 'target', name: 'Second.kboard', version: 'v1', rights: ['write'] }
    const pick = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([target])
    const write = vi.fn()
    Object.assign(fake.editor.host.kitFiles, { pick, write })
    render(frame(fake.editor))
    await act(async () => opener(fake)())
    expect(fake.run).not.toHaveBeenCalled()
    await act(async () => opener(fake)())
    expect(pick).toHaveBeenCalledWith({ mode: 'save', purpose: 'Save a Copy…', suggestedName: 'Imported.kboard', accept: ['kboard'] })
    expect(fake.run.mock.calls).toEqual([['file.saveCopy', {}]])
    expect(write.mock.calls.map(([id, bytes, options]) => [id, text(bytes), options])).toEqual([['target', 'copy', { expected: 'v1' }]])
    expect(document.body.textContent).toContain('Saved a copy as Second.kboard')
    click([...document.querySelectorAll('button')].find((button) => button.textContent === 'Show')!)
    expect(fake.editor.host.kitFiles.reveal).toHaveBeenCalledWith({ handle: 'target' })
    expect(fake.exportFile).not.toHaveBeenCalled()
  })

  it('takes the output of a copy command requiring a path, with a kit-defined working extension', async () => {
    const copy = command('file.saveCopy', { path: { type: 'string', required: true } })
    const fake = fakeEditor({ commands: [copy], exports: [], answer: async () => JSON.stringify({ outputs: [{ id: 'out', suggestedName: 'Plan.work' }] }) })
    const bytes = new Uint8Array([1, 2, 3])
    vi.mocked(fake.editor.session.doc!.takeOutput).mockResolvedValue(bytes)
    render(<KitEditorProvider editor={fake.editor}><EditorFrame tabs={[]} saveCopy={{ extension: 'work' }}><div /></EditorFrame></KitEditorProvider>)
    await act(async () => opener(fake)())
    expect(fake.run).toHaveBeenCalledWith('file.saveCopy', { path: 'Plan.work' })
    expect(fake.exportFile).toHaveBeenCalledWith('plans/Plan.work', bytes)
  })

  it('runs the kit override for Save a Copy', async () => {
    const save = vi.fn()
    const fake = fakeEditor({ commands: [command('file.saveCopy')] })
    render(<KitEditorProvider editor={fake.editor}><EditorFrame tabs={[]} saveCopy={save}><div /></EditorFrame></KitEditorProvider>)
    await act(async () => opener(fake)())
    expect(save).toHaveBeenCalledTimes(1)
    expect(fake.run).not.toHaveBeenCalled()
  })

  it('creates each export beside the document with its type and reveals the handle', async () => {
    const fake = fakeEditor({ capabilities: ['files-reveal'] })
    Object.assign(fake.editor.host, { exports: [{ extension: 'png', mime: 'image/png' }] })
    const create = vi.fn(async (name: string) => ({ name: 'New ' + name, handle: name }))
    const write = vi.fn()
    Object.assign(fake.editor.host.kitFiles, { served: true, create, write })
    const files = [{ name: 'Plan.PNG', bytes: new Uint8Array([1]) }, { name: 'Notes.txt', bytes: new Uint8Array([2]), mime: 'text/plain' }]
    render(frame(fake.editor, { run: async () => files }))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(create.mock.calls).toEqual([['Plan.PNG', { mime: 'image/png' }], ['Notes.txt', { mime: 'text/plain' }]])
    expect(write.mock.calls.map(([id, bytes]) => [id, [...bytes]])).toEqual([['Plan.PNG', [1]], ['Notes.txt', [2]]])
    expect(fake.exportFile).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Exported 2 files')
    click([...document.querySelectorAll('button')].find((button) => button.textContent === 'Show')!)
    expect(fake.editor.host.kitFiles.reveal).toHaveBeenCalledWith({ handle: 'Plan.PNG' })
  })
})

describe('the export destination and the selected format (CM-F3, CM-F8, CM-F11)', () => {
  const nameInput = () => byTestId('k-export-dialog-file-name') as HTMLInputElement
  function typeName(value: string) {
    const input = nameInput()
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('offers the document name, writes the typed name beside its path and reports the host name', async () => {
    const fake = fakeEditor({ answer: async () => JSON.stringify({ name: 'engine.png', data: btoa('PNG') }) })
    fake.editor.host.init.document.name = 'Page.v2.kboard'
    fake.exportFile.mockResolvedValue('plans/Chosen 2.png')
    render(frame(fake.editor))
    openExport()
    expect(nameInput().value).toBe('Page.v2')
    typeName('Chosen')
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(fake.run.mock.calls).toEqual([['file.export', { format: 'png' }]])
    expect(fake.exportFile.mock.calls.map(([path]) => path)).toEqual(['plans/Chosen.png'])
    expect(document.body.textContent).toContain('Exported Chosen 2.png')
    openExport()
    expect(nameInput().value).toBe('Page.v2')
  })

  it('offers the kit name, updates the save suggestion and writes the picked handle', async () => {
    const fake = fakeEditor({ capabilities: ['files-pick'] })
    const pick = vi.fn().mockResolvedValue([{ handle: 'chosen', name: 'Final.pdf', rights: ['write'], version: 'v2' }])
    const write = vi.fn()
    Object.assign(fake.editor.host.kitFiles, { pick, write })
    render(frame(fake.editor, { baseName: () => 'Art.v2' }))
    openExport()
    expect(nameInput().value).toBe('Art.v2')
    typeName('Draft.v3')
    click(document.querySelector('[data-testid="k-export-dialog-format"] button:nth-child(2)'))
    click(byTestId('k-export-dialog-choose'))
    await flush()
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'Draft.v3.pdf' }))
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(write).toHaveBeenCalledWith('chosen', expect.any(Uint8Array), { expected: 'v2' })
    expect(document.body.textContent).toContain('Exported Final.pdf')
  })

  describe('a file picked before the name or the format changes', () => {
    /** The dialog with `Report.pdf` picked, on a host that makes new files (`create`). */
    async function picked() {
      const fake = fakeEditor({ capabilities: ['files-pick'] })
      const pick = vi.fn().mockResolvedValue([{ handle: 'report', name: 'Report.pdf', rights: ['write'], version: 'v2' }])
      const create = vi.fn(async (name: string) => ({ name, handle: 'new' }))
      const write = vi.fn()
      Object.assign(fake.editor.host.kitFiles, { served: true, pick, create, write })
      render(frame(fake.editor))
      openExport()
      click(document.querySelector('[data-testid="k-export-dialog-format"] button:nth-child(2)'))
      click(byTestId('k-export-dialog-choose'))
      await flush()
      expect(byTestId('k-export-dialog-destination')?.textContent).toBe('Report.pdf')
      return { create, write }
    }

    it('is let go of when the name changes: the export makes a new file of that name', async () => {
      const { create, write } = await picked()
      typeName('Report revised')
      expect(byTestId('k-export-dialog-destination')?.textContent).toBe('The document’s folder')
      click(byTestId('k-export-dialog-export'))
      await flush()
      expect(create.mock.calls.map(([name]) => name)).toEqual(['Report revised.pdf'])
      expect(write.mock.calls.map(([handle]) => handle)).toEqual(['new'])
    })

    it('is let go of when the format changes', async () => {
      const { create, write } = await picked()
      click(document.querySelector('[data-testid="k-export-dialog-format"] button:nth-child(1)'))
      expect(byTestId('k-export-dialog-destination')?.textContent).toBe('The document’s folder')
      click(byTestId('k-export-dialog-export'))
      await flush()
      expect(create.mock.calls.map(([name]) => name)).toEqual(['Plan.png'])
      expect(write.mock.calls.map(([handle]) => handle)).toEqual(['new'])
    })
  })

  describe('a range of pages left blank', () => {
    const ranged: ExportOptions = { scopes: [{ id: 'all', label: 'All pages' }, { id: 'range', label: 'Range', range: true }], defaultScope: 'range' }
    const pages = () => byTestId('k-export-dialog-pages') as HTMLInputElement
    function type(value: string) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(pages(), value)
        pages().dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    const byButton = () => click(byTestId('k-export-dialog-export'))
    const byEnter = () => act(() => void pages().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))

    it.each([['empty, by the button', '', byButton], ['empty, by Enter', '', byEnter], ['only spaces, by the button', '  ', byButton], ['only spaces, by Enter', '  ', byEnter]])('exports nothing and asks for it: %s', async (_, blank, submit) => {
      const own = vi.fn(async () => [{ name: 'Plan.png', bytes: new Uint8Array([1]) }])
      for (const run of [undefined, own]) {
        const fake = fakeEditor()
        render(frame(fake.editor, { ...ranged, ...(run ? { run } : {}) }))
        openExport()
        type('1-3')
        type(blank)
        submit()
        await flush()
        expect(fake.run).not.toHaveBeenCalled()
        expect(own).not.toHaveBeenCalled()
        expect(fake.exportFile).not.toHaveBeenCalled()
        expect(byTestId('k-export-dialog-error')?.textContent).toContain('Type the range to export')
        // Another scope is no longer asked for one, and a range typed is exported.
        click(document.querySelector('[data-testid="k-export-dialog-scope"] button:nth-child(1)'))
        expect(byTestId('k-export-dialog-error')).toBeNull()
        click(document.querySelector('[data-testid="k-export-dialog-scope"] button:nth-child(2)'))
        act(() => roots.pop()?.unmount())
      }
    })

    // A kit without a scope for the whole document (Design: the selection, this page, frames): a blank range is all of them.
    describe('is every page where the dialog has no other scope for the whole document', () => {
      it.each([
        { others: 'none is the whole document', scopes: [{ id: 'page', label: 'This page', params: () => ({ ids: ['3'] }) }, { id: 'current', label: 'Frame 3', params: () => ({ pages: '3' }) }], exported: true },
        { others: 'the whole document is of other formats', scopes: [{ id: 'all', label: 'All', formats: ['pdf'] }], exported: true },
        { others: 'one is every page', scopes: [{ id: 'all', label: 'All pages', params: () => ({ pages: '1-12' }) }], exported: false },
        { others: 'one is every artboard', scopes: [{ id: 'all', label: 'All artboards', params: () => ({ pages: 'all' }) }], exported: false },
      ])('with $others', async ({ scopes, exported }) => {
        const run = vi.fn(async (_params: Record<string, unknown>) => [{ name: 'Plan.png', bytes: new Uint8Array([1]) }])
        render(frame(fakeEditor().editor, { scopes: [...scopes, { id: 'range', label: 'Frames', range: true }], defaultScope: 'range', run }))
        openExport()
        type('  ')
        byButton()
        await flush()
        expect(run).toHaveBeenCalledTimes(exported ? 1 : 0)
        if (exported) expect(run.mock.calls[0]![0]).not.toHaveProperty('pages')
      })
    })

    it('says so in every language of the strings', () => {
      const said = Object.values(KIT_UI_CATALOGS).map((catalog) => catalog.commonExportRangeBlank)
      expect(said.every(Boolean)).toBe(true)
      expect(new Set(said).size).toBe(said.length)
    })
  })

  it('preserves each output suffix and extension on KitFiles create', async () => {
    const outputs = ['Plan-1.png', 'Plan-2.png', 'Notes.txt'].map((suggestedName, index) => ({ id: String(index), suggestedName }))
    const fake = fakeEditor({ answer: async () => JSON.stringify({ outputs }) })
    vi.mocked(fake.editor.session.doc!.takeOutput).mockResolvedValue(new Uint8Array([1]))
    const create = vi.fn(async (name: string) => ({ name, handle: name }))
    Object.assign(fake.editor.host.kitFiles, { served: true, create, write: vi.fn() })
    render(frame(fake.editor, { baseName: () => 'Artboards' }))
    openExport()
    typeName('Release.v2')
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(create.mock.calls.map(([name]) => name)).toEqual(['Release.v2-1.png', 'Release.v2-2.png', 'Release.v2-Notes.txt'])
    expect(document.body.textContent).toContain('Exported 3 files')
  })

  const scopeOptions: ExportOptions = {
    scopes: [{ id: 'current', label: 'Current page' }, { id: 'all', label: 'All pages' }],
    multipleFiles: (value, scope) => value.format === 'png' && scope === 'all',
  }
  const pageOutputs = ['Plan-01.png', 'Plan-02.png'].map((name, index) => ({ name, bytes: new Uint8Array([index + 1]) }))

  it('creates every named output in the picked folder and reveals that folder from the notice', async () => {
    const fake = fakeEditor({ capabilities: ['files-pick', 'files-reveal'] })
    const pickedFile = { handle: 'file', name: 'First.png', rights: ['create'] }
    const folder = { handle: 'folder', name: 'Proof sheets', rights: ['read', 'create'] }
    const pick = vi.fn().mockResolvedValueOnce([pickedFile]).mockResolvedValueOnce([folder])
    const create = vi.fn(async (name: string) => ({ name, handle: 'child-' + name }))
    const write = vi.fn()
    Object.assign(fake.editor.host.kitFiles, { served: true, pick, create, write })
    render(frame(fake.editor, { ...scopeOptions, run: async () => pageOutputs }))
    openExport()
    typeName('Release.v2')
    click(byTestId('k-export-dialog-choose'))
    await flush()
    expect(pick).toHaveBeenLastCalledWith({ mode: 'save', purpose: 'Export…', accept: ['png'], suggestedName: 'Release.v2.png' })
    click(document.querySelector('[data-testid="k-export-dialog-scope"] button:nth-child(2)'))
    expect(byTestId('k-export-dialog')?.textContent).toContain('The document’s folder')
    click(byTestId('k-export-dialog-choose'))
    await flush()
    expect(pick).toHaveBeenLastCalledWith({ mode: 'folder', purpose: 'Export…', accept: [] })
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(create.mock.calls).toEqual([['Release.v2-01.png', { folder: 'folder' }], ['Release.v2-02.png', { folder: 'folder' }]])
    expect(write.mock.calls.map(([id, bytes]) => [id, [...bytes]])).toEqual([['child-Release.v2-01.png', [1]], ['child-Release.v2-02.png', [2]]])
    expect(fake.exportFile).not.toHaveBeenCalled()
    expect(byTestId('k-export-dialog')).toBeNull()
    expect(document.body.textContent).toContain('Exported 2 files')
    expect(document.body.textContent).toContain('Proof sheets')
    click([...document.querySelectorAll('button')].find(button => button.textContent === 'Show')!)
    expect(fake.editor.host.kitFiles.reveal).toHaveBeenCalledWith({ handle: 'folder' })
  })

  it('chooses a folder for a frame sequence or perObject and a file for a single frame', async () => {
    const commandWithSpan = command('file.export', {
      timeSpan: { type: 'string', enum: ['workArea', 'frame'] },
      perObject: { type: 'boolean', default: false },
    })
    const fake = fakeEditor({ capabilities: ['files-pick'], commands: [commandWithSpan] })
    const pick = vi.fn().mockResolvedValue([{ handle: 'folder', name: 'Frames', rights: ['create'] }])
    Object.assign(fake.editor.host.kitFiles, { pick })
    render(frame(fake.editor, {
      formatDefaults: { png: { timeSpan: 'workArea' } },
      multipleFiles: value => value.format === 'png' && value.timeSpan === 'workArea',
    }))
    openExport()
    click(byTestId('k-export-dialog-choose'))
    await flush()
    expect(pick).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'folder' }))
    const span = byTestId('k-export-dialog-field-timeSpan') as HTMLSelectElement
    act(() => { span.value = 'frame'; span.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(byTestId('k-export-dialog')?.textContent).toContain('The document’s folder')
    pick.mockResolvedValue([])
    click(byTestId('k-export-dialog-choose'))
    await flush()
    expect(pick).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'save', suggestedName: 'Plan.png' }))
    click(byTestId('k-export-dialog-field-perObject'))
    click(byTestId('k-export-dialog-choose'))
    await flush()
    expect(pick).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'folder' }))
  })

  it('writes all named outputs beside the document on a host without a picker and reveals its first returned path', async () => {
    const fake = fakeEditor({ capabilities: ['files-reveal'] })
    const channel = new MessageChannel()
    const peer = new KitPeer(channel.port1, 'h') as HostPeer
    const connecting = connectHost(fake.editor.host.kit)
    window.dispatchEvent(new MessageEvent('message', { source: window, data: { kitionKitUi: 1, protocol: KIT_UI_PROTOCOL }, ports: [channel.port2] }))
    const ready = peer.request('ui/initialize', {
      protocol: KIT_UI_PROTOCOL, host: { name: 'host', version: '1' },
      document: { path: 'plans/Plan.kboard', name: 'Plan.kboard' },
      theme: { colorScheme: 'light', tokens: {} }, locale: 'en-US', shortcuts: [], capabilities: ['files-reveal'],
    })
    const connection = await connecting
    connection.opened()
    await ready
    try {
      const writes: unknown[] = []
      peer.handle('host/write', ({ path, bytes, mode }) => {
        writes.push([mode, path, [...new Uint8Array(bytes)]])
        return { path: writes.length === 1 ? 'plans/Release-01 2.png' : path, version: 'v1' }
      })
      fake.exportFile.mockImplementation(connection.exportFile)
      render(frame(fake.editor, { ...scopeOptions, defaultScope: 'all', run: async () => pageOutputs }))
      openExport()
      expect(byTestId('k-export-dialog-choose')).toBeNull()
      typeName('Release')
      click(byTestId('k-export-dialog-export'))
      await flush()
      expect(fake.exportFile.mock.calls.map(([path, bytes]) => [path, [...bytes]])).toEqual([['plans/Release-01.png', [1]], ['plans/Release-02.png', [2]]])
      expect(writes).toEqual([['export', 'plans/Release-01.png', [1]], ['export', 'plans/Release-02.png', [2]]])
      expect(document.body.textContent).toContain('Exported 2 files')
      click([...document.querySelectorAll('button')].find(button => button.textContent === 'Show')!)
      expect(fake.editor.host.kitFiles.reveal).toHaveBeenCalledWith({ path: 'plans/Release-01 2.png' })
    } finally {
      connection.close()
      peer.close()
    }
  })

  it('keeps all files together if the engine returns more outputs than the picked file can hold', async () => {
    const fake = fakeEditor({ capabilities: ['files-pick'] })
    const pick = vi.fn().mockResolvedValueOnce([{ handle: 'file', name: 'First.png', rights: ['create'] }])
      .mockResolvedValueOnce([{ handle: 'folder', name: 'Pictures', rights: ['read', 'create'] }])
    const write = vi.fn()
    const create = vi.fn(async (name: string) => ({ name, handle: name }))
    Object.assign(fake.editor.host.kitFiles, { served: true, pick, create, write })
    render(frame(fake.editor, { run: async () => pageOutputs }))
    openExport()
    typeName('Proof')
    click(byTestId('k-export-dialog-choose'))
    await flush()
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(write).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(fake.exportFile).not.toHaveBeenCalled()
    expect(byTestId('k-export-dialog-error')?.textContent).toContain('Choose a folder')
    expect(nameInput().value).toBe('Proof')
    click(byTestId('k-export-dialog-choose'))
    await flush()
    expect(pick).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'folder' }))
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(create.mock.calls).toEqual([['Proof-01.png', { folder: 'folder' }], ['Proof-02.png', { folder: 'folder' }]])
    expect(byTestId('k-export-dialog')).toBeNull()
  })

  it('uses the displayed span default for a sequence and drops a late folder pick after a format change', async () => {
    const span = command('file.export', { timeSpan: { type: 'string', enum: ['entire', 'frame'], default: 'entire' } })
    const fake = fakeEditor({ capabilities: ['files-pick'], commands: [span] })
    const folder = { handle: 'folder', name: 'Frames', rights: ['read', 'create'] }
    let finishPick!: (files: typeof folder[]) => void
    const pick = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishPick = resolve })).mockResolvedValueOnce([])
    Object.assign(fake.editor.host.kitFiles, { pick })
    render(frame(fake.editor, { multipleFiles: value => value.format === 'png' && value.timeSpan === 'entire' }))
    openExport()
    click(byTestId('k-export-dialog-choose'))
    expect(pick).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'folder' }))
    click(document.querySelector('[data-testid="k-export-dialog-format"] button:nth-child(2)'))
    await act(async () => finishPick([folder]))
    expect(byTestId('k-export-dialog')?.textContent).toContain('The document’s folder')
    click(byTestId('k-export-dialog-choose'))
    await flush()
    expect(pick).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'save', suggestedName: 'Plan.pdf' }))
  })

  /** The number the field shows, and the parameters an export then sends. */
  const shownAndSent = async (fake: ReturnType<typeof fakeEditor>, field: string) => {
    const shown = (byTestId(`k-export-dialog-field-${field}-input`) as HTMLInputElement).value
    fake.run.mockClear()
    click(byTestId('k-export-dialog-export'))
    await flush()
    const [, params] = fake.run.mock.calls[0]! as unknown as [string, Record<string, unknown>]
    return [Number(shown), params[field]]
  }
  const remember = (value: Record<string, unknown>) => writeKitStore('kit.test', 'export', { value })

  // regressions/issue-export-value-over-the-limit
  it('exports the number it shows when the one kept from last time is over the limit here', async () => {
    const movie = command('file.export', { duration: { type: 'integer', minimum: 1, maximum: 5000, default: 1000 }, quality: { type: 'integer', default: 90 } })
    const fake = fakeEditor({ commands: [movie] })
    remember({ format: 'png', duration: 30_000, quality: 250 })
    render(frame(fake.editor))
    openExport()
    expect(await shownAndSent(fake, 'duration')).toEqual([5000, 5000])
    remember({ format: 'png', duration: 30_000, quality: 250 })
    openExport()
    expect(await shownAndSent(fake, 'quality')).toEqual([100, 100])
  })

  // regressions/issue-export-slider-between-steps
  it('brings a slider to its last step, not to a limit that is none', async () => {
    const slider: ExportField = { name: 'level', label: 'Level', kind: 'slider', min: 0, max: 10, step: 3 }
    const at = (level: number, field = slider) => withinLimits({ format: 'png', level }, () => [field]).level
    expect([at(100), at(-4), at(5), at(9)]).toEqual([9, 0, 6, 9])
    expect(at(1, { ...slider, max: 0.3, step: 0.1 }), 'a limit that is a step').toBe(0.3)
    const fake = fakeEditor({ commands: [command('file.export', { level: { type: 'integer', minimum: 0, maximum: 10, default: 3 } })] })
    remember({ format: 'png', level: 100 })
    render(frame(fake.editor, { fields: () => [slider] }))
    openExport()
    expect(await shownAndSent(fake, 'level')).toEqual([9, 9])
  })

  // regressions/issue-export-slider-between-steps
  it('keeps the limits and the default of quality and dpi', () => {
    const limited = command('file.export', { format: { type: 'string', required: true }, quality: { type: 'integer', minimum: 10, maximum: 90 }, dpi: { type: 'number', minimum: 36, maximum: 288, default: 144 } })
    const fields = exportFields(limited, { formats: ['png'], ppi: 72 })
    expect(fields).toEqual([
      { name: 'quality', label: 'Quality', kind: 'slider', min: 10, max: 90 },
      { name: 'scale', label: 'Scale', kind: 'scale', ppi: 72, min: 0.5, max: 4, default: 2 },
    ])
    expect(exportParams(withinLimits({ format: 'png', quality: 100, scale: 8 }, () => fields), { fields, command: limited, ppi: 72 })).toEqual({ format: 'png', quality: 90, dpi: 288 })
  })

  it('brings a number down when its limit falls while the dialog is open', async () => {
    const movie = command('file.export', { duration: { type: 'integer', minimum: 1, maximum: 5000, default: 1000 }, rate: { type: 'string', enum: ['low', 'high'], default: 'low' } })
    const fake = fakeEditor({ commands: [movie] })
    remember({ format: 'png', duration: 4000 })
    // This kit takes a shorter time at the high rate.
    render(frame(fake.editor, { fields: (value, _scope, fields) => fields.map((field) => (field.kind === 'number' && value.rate === 'high' ? { ...field, max: 1500 } : field)) }))
    openExport()
    expect((byTestId('k-export-dialog-field-duration-input') as HTMLInputElement).value).toBe('4000')
    const rate = byTestId('k-export-dialog-field-rate') as HTMLSelectElement
    act(() => { rate.value = 'high'; rate.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(await shownAndSent(fake, 'duration')).toEqual([1500, 1500])
  })

  it('keeps the proportions of a size over the limit, and asks again for limits that depend on the values', () => {
    const size: ExportField = { name: 'size', label: 'Size', kind: 'size', max: 4000 }
    expect(withinLimits({ format: 'png', width: 8000, height: 2000 }, () => [size])).toEqual({ format: 'png', width: 4000, height: 1000 })
    expect(withinLimits({ format: 'png', width: 8000, height: 2000 }, () => [{ ...size, linked: false }])).toEqual({ format: 'png', width: 4000, height: 2000 })
    const inside: ExportValue = { format: 'png', width: 800, height: 200 }
    expect(withinLimits(inside, () => [size])).toBe(inside)
    // No more than 100 pictures: a lower rate leaves room for a longer time.
    const pictures = (value: ExportValue): ExportField[] => [
      { name: 'fps', label: 'Rate', kind: 'number', max: 50 },
      { name: 'seconds', label: 'Time', kind: 'number', max: Math.floor(100 / Number(value.fps)) },
    ]
    expect(withinLimits({ format: 'gif', fps: 100, seconds: 9 }, pictures)).toEqual({ format: 'gif', fps: 50, seconds: 1 })
    expect(withinLimits({ format: 'gif', fps: 'fast', seconds: 1 }, () => pictures({ format: 'gif', fps: 10 }))).toEqual({ format: 'gif', seconds: 1 })
  })

  it("offers the person's last values before the format's own, and the format's for a choice not offered any more", async () => {
    const poster = command('file.export', { copies: { type: 'integer', default: 1 }, marks: { type: 'string', enum: ['none', 'crop'] }, paper: { type: 'string' } })
    const fake = fakeEditor({ commands: [poster] })
    remember({ format: 'png', copies: 3, marks: 'registration' })
    render(frame(fake.editor, { formatDefaults: { png: { copies: 2, marks: 'crop', paper: 'A4' } } }))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(fake.run.mock.calls.at(-1)).toEqual(['file.export', { format: 'png', copies: 3, marks: 'crop', paper: 'A4' }])
  })

  const raster = { type: 'integer', description: 'Formats: png.' }
  const schema = command('file.export', { format: { type: 'string' }, width: raster, height: raster, pages: { type: 'string', description: 'Formats: png.' }, mode: { type: 'string', enum: ['bitmap', 'vector'] } })
  it('sends the selected size preset as two numeric parameters', async () => {
    const fake = fakeEditor({ commands: [schema] })
    render(frame(fake.editor, { sizePresets: [{ id: 'wide', label: 'Wide', width: 1280, height: 720 }] }))
    openExport()
    const select = byTestId('k-export-dialog-field-size-preset') as HTMLSelectElement
    expect(select.textContent).toContain('Wide')
    act(() => { select.value = 'wide'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(fake.run.mock.calls).toEqual([['file.export', { format: 'png', width: 1280, height: 720 }]])
  })

  it('leaves a choice cleared when its previous value and the new format default are invalid', async () => {
    const fake = fakeEditor({ commands: [schema] })
    render(frame(fake.editor, {
      formatDefaults: { png: { mode: 'bitmap' }, pdf: { mode: 'unavailable' } },
      fields: (value, _scope, fields) => fields.map(field => field.kind === 'choice'
        ? { ...field, default: 'vector', options: field.options.filter(opt => value.format === 'png' || opt.value === 'vector') }
        : field),
    }))
    openExport()
    click(document.querySelector('[data-testid="k-export-dialog-format"] button:nth-child(2)'))
    expect((byTestId('k-export-dialog-field-mode') as HTMLSelectElement).value).toBe('')
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(fake.run.mock.calls).toEqual([['file.export', { format: 'pdf' }]])
  })

  it('uses the dialog format default and omits unsupported scope and size parameters', async () => {
    const fake = fakeEditor({ commands: [schema] })
    render(frame(fake.editor, {
      formatDefaults: { png: { width: 800, height: 600, mode: 'bitmap' }, pdf: { mode: 'vector', width: 300 } },
      scopes: [{ id: 'current', label: 'Current', params: () => ({ pages: '2' }) }],
      fields: (value, _scope, fields) => fields.map(field => field.kind === 'choice' ? { ...field, options: field.options.filter(opt => opt.value === (value.format === 'pdf' ? 'vector' : 'bitmap')) } : field),
    }))
    openExport()
    click(document.querySelector('[data-testid="k-export-dialog-format"] button:nth-child(2)'))
    expect(byTestId('k-export-dialog-field-size-width-input')).toBeNull()
    expect((byTestId('k-export-dialog-field-mode') as HTMLSelectElement).value).toBe('vector')
    click(byTestId('k-export-dialog-export'))
    await flush()
    expect(fake.run.mock.calls).toEqual([['file.export', { format: 'pdf', mode: 'vector' }]])
  })
})

it('omits every withheld file action even when the host has a printer and an export writer (EM33)', () => {
  const { editor } = fakeEditor({ commands: [EXPORT, command('file.print'), command('file.saveCopy')], capabilities: ['print'] })
  editor.host.permissions = { download: false, export: false, share: true }
  expect(fileMenu(editor)).toEqual([])
})

/** Two pages share inherited resources and a content stream. The second has a different origin and size. */
function twoPagePrintJob() {
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] /MediaBox [0 0 600 800] /Resources << /Font << >> >> >>',
    '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [-10 0 290 200] /Rotate 90 /Contents [5 0 R] >>',
    '<< /Length 3 >>\nstream\nq Q\nendstream',
  ]
  const entries = ['0000000000 65535 f ']
  let pdf = '%PDF-1.7\n'
  for (const [i, body] of bodies.entries()) {
    entries.push(String(pdf.length).padStart(10, '0') + ' 00000 n ')
    pdf += (i + 1) + ' 0 obj\n' + body + '\nendobj\n'
  }
  return pdf + 'xref\n0 6\n' + entries.join('\n') + '\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n'
}

it('prints the host watermark over every page while preserving page content and geometry (EM33)', async () => {
  const source = twoPagePrintJob()
  const fake = fakeEditor({ commands: [command('file.print')], capabilities: ['print'], answer: async () => JSON.stringify({ data: btoa(source) }) })
  const label = 'Reader · 机密'
  fake.editor.host.watermark = { text: label }
  const context = {
    scale: vi.fn(), translate: vi.fn(), rotate: vi.fn(), fillText: vi.fn(),
    getImageData: () => ({ data: new Uint8Array([0, 0, 0, 255]) }),
  }
  const drawing = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
  try {
    render(frame(fake.editor))
    act(() => void document.querySelector('.kui-app')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, bubbles: true })))
    await vi.waitFor(() => expect(fake.print).toHaveBeenCalledTimes(1))
    const output = text(fake.print.mock.calls[0][0].bytes)
    expect(output.startsWith(source)).toBe(true)
    const update = output.slice(source.length)
    expect(context.fillText).toHaveBeenCalledWith(label, 0, 0)
    expect(update).toContain('/PatternType 1')
    expect(update).toContain('0 0 600 800 re f')
    expect(update).toContain('-10 0 300 200 re f')
    expect(update).toContain('/Rotate 90')
    expect(update.match(/\/Contents \[ \d+ 0 R 5 0 R \d+ 0 R \]/g)).toHaveLength(2)
    expect(update.match(/\/Resources << \/Font <<\s*>> \/Pattern << \/KitionWatermark /g)).toHaveLength(2)
    for (const match of update.matchAll(/^(\d+) 1\n(\d{10}) 00000 n/gm)) {
      expect(output.slice(Number(match[2]))).toMatch(new RegExp('^' + match[1] + ' 0 obj'))
    }
  } finally {
    drawing.mockRestore()
  }
})

it('withholds the print job if its pages cannot be marked (EM33)', async () => {
  const fake = fakeEditor({ commands: [command('file.print')], capabilities: ['print'], answer: async () => JSON.stringify({ data: btoa('%PDF') }) })
  fake.editor.host.watermark = { text: 'Reader' }
  render(frame(fake.editor))
  act(() => void document.querySelector('.kui-app')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, bubbles: true })))
  await vi.waitFor(() => expect(fake.editor.report).toHaveBeenCalled())
  expect(fake.print).not.toHaveBeenCalled()
})

describe('export, round 13: the stopped notice (CM-F5)', () => {
  it('says the export stopped and wrote nothing when the person stops it, and keeps the dialog and its values', async () => {
    const fake = fakeEditor({ answer: async () => JSON.stringify({ job: 3 }) })
    render(frame(fake.editor))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    click(byTestId('k-export-dialog-stop'))
    await flush()
    await flush()
    expect(fake.invoke).toHaveBeenCalledWith('exportCancel', 3)
    expect(fake.exportFile).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Export stopped. No file was written.')
    // Not an error: the dialog stays, without a failure, ready to export again.
    expect(byTestId('k-export-dialog')).not.toBeNull()
    expect(byTestId('k-export-dialog-error')).toBeNull()
    expect(byTestId('k-export-dialog-export')).not.toBeNull()
  })

  it("says so for a kit's own export too, and stays quiet when the host denies file.export meanwhile", async () => {
    const own = fakeEditor()
    const run = vi.fn((_params: Record<string, unknown>, context: { signal: AbortSignal; progress: (progress: { fraction: number | null }) => void }) => new Promise<never>((_, reject) => {
      context.progress({ fraction: 0.1 })
      context.signal.addEventListener('abort', () => reject(context.signal.reason))
    }))
    render(frame(own.editor, { run }))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    click(byTestId('k-export-dialog-stop'))
    await flush()
    expect(document.body.textContent).toContain('Export stopped. No file was written.')
    for (const root of roots) act(() => root.unmount())
    roots = []
    act(() => toast.dismiss())
    await flush()

    const denied = fakeEditor({ answer: async () => JSON.stringify({ job: 4 }) })
    render(frame(denied.editor))
    openExport()
    click(byTestId('k-export-dialog-export'))
    await flush()
    act(() => (denied.editor.host as unknown as { ui: { replace: (config: unknown) => void } }).ui.replace({ ...EMPTY_UI_CONFIG, disable: ['command:file.export'] }))
    await flush()
    await flush()
    expect(denied.invoke).toHaveBeenCalledWith('exportCancel', 4)
    expect(document.body.textContent).not.toContain('Export stopped')
  })
})
