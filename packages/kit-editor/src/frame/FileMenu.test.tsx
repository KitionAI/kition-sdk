// @vitest-environment jsdom
/**
 * The File menu (KitCommon CM-S1, `FileMenuNodes`): the save state, New and Open, the copies and
 * outputs (Export ▸ by format), the host's file rows, the kit's own rows, Properties; in Menus and,
 * as a drop-down menu, in Classic.
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KitHostService } from '@kition/kit-ui-protocol'
import { KIT_UI_CATALOGS, KitEditorProvider, type KitEditor } from '../editor'
import { EditorFrame } from './EditorFrame'
import { exportFormatIcon } from './FileMenu'
import { fileTab, type FileMenuRow } from '../fileMenu'
import { createStrings } from '../strings'
import { EMPTY_UI_CONFIG } from '../uiConfig'
import { createUiStore } from '../uiStore'
import type { KitCommand } from '../engine/kitModule'
import type { DisplayMode } from './modes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const command = (id: string, schema: Record<string, unknown> | null = null): KitCommand => ({ id, title: id, description: null, group: '', mutates: false, enabled: true, menu: ['File'], shortcut: null, schema })
const EXPORT = command('file.export', { format: { type: 'string', enum: ['png', 'pdf'], required: true } })
const ALL = [command('file.newFromTemplate'), command('file.import'), command('file.place'), command('file.saveCopy'), EXPORT, command('file.print'), command('file.properties'), command('render.queue')]
const FILE_SERVICES: KitHostService[] = ['file.new', 'file.open', 'share.open', 'file.rename', 'file.move', 'file.reveal', 'file.history', 'file.delete']

let container: HTMLDivElement
let roots: Root[] = []
beforeEach(() => localStorage.clear())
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

type Options = { commands?: KitCommand[]; services?: readonly KitHostService[] | null; exports?: { extension: string }[]; dirty?: boolean; saving?: boolean; readOnly?: boolean; path?: string; display?: DisplayMode }

function fakeEditor({ commands = ALL, services = FILE_SERVICES, exports = [{ extension: 'png' }, { extension: 'pdf' }], dirty = false, saving = false, readOnly = false, path = 'plans/Plan.kboard', display = 'menus' }: Options = {}) {
  const service = vi.fn(async () => ({ done: true }))
  const ui = createUiStore(EMPTY_UI_CONFIG, null, () => undefined)
  const editor = {
    session: { doc: { info: { canUndo: false, canRedo: false, dirty, revision: 1 }, invoke: vi.fn(), takeOutput: vi.fn() }, dirty, saving, editedBy: null, run: vi.fn(async () => '{}') },
    host: {
      ui,
      kit: { id: 'kit.test', version: '1' },
      display,
      readOnly,
      exports,
      exportData: null,
      permissions: { download: true, export: true, share: true },
      init: { locale: 'en-US', capabilities: ['print'], shortcuts: [], document: { path } },
      declaration: null,
      peer: { handle() {} },
      exportFile: vi.fn(async (wanted: string) => wanted),
      kitFiles: { canPick: false, canPrint: true, canReveal: false, reveal: vi.fn(async () => true), print: vi.fn(async () => true) },
      openAgent: vi.fn(),
      // A host without services has no `hasService` (an older host): no host rows.
      ...(services ? { hasService: (id: KitHostService) => services.includes(id) } : {}),
      service,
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
    opens: vi.fn(() => () => undefined),
    t: createStrings(KIT_UI_CATALOGS, 'en-US'),
    phrase: (english: string) => english,
    testId: 'k',
  } as unknown as KitEditor
  return { editor, service }
}

const OWN: FileMenuRow[] = [{ label: 'Render Queue', command: 'render.queue' }]

function frame(editor: KitEditor, own: readonly FileMenuRow[] = OWN) {
  return (
    <KitEditorProvider editor={editor}>
      <EditorFrame tabs={[fileTab(editor, { own }), { id: 'home', label: 'Home', ribbon: <span /> }]}>
        <div />
      </EditorFrame>
    </KitEditorProvider>
  )
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const click = (element: Element | null) => act(() => void element?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const hover = (element: Element | null) => act(() => void element?.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))

/** The open File menu's own rows in order: each by its test id or Kit UI id, `---` for a separator. */
function rows() {
  const menu = document.querySelector('.kui-popover')
  return [...(menu?.children ?? [])].map((child) => {
    if (child.classList.contains('kui-menu-separator')) return '---'
    const item = child.matches('[data-testid], [data-kit-ui-id]') ? child : child.querySelector('[data-testid], [data-kit-ui-id]')
    const uiId = item?.getAttribute('data-kit-ui-id')
    return uiId?.startsWith('command:') ? uiId : (item?.getAttribute('data-testid') ?? uiId)
  })
}

describe('the File menu (CM-S1)', () => {
  it("draws its groups in order: the save state | New, Open | copies and outputs | the file | the kit's own | Properties", () => {
    render(frame(fakeEditor().editor))
    click(byTestId('k-menu-File'))
    expect(rows()).toEqual([
      'k-file-status',
      'k-file-new-menu',
      'k-file-file-open',
      '---',
      'command:file.saveCopy',
      'command:file.import',
      'command:file.place',
      'k-file-export-menu',
      'command:file.print',
      '---',
      'k-file-share-open',
      'k-file-file-rename',
      'k-file-file-move',
      'k-file-file-reveal',
      'k-file-file-history',
      'k-file-file-delete',
      '---',
      'command:render.queue',
      '---',
      'command:file.properties',
    ])
    // New ▸ holds the host's new document and the kit's New from Template….
    hover(byTestId('k-file-new-menu'))
    expect(byTestId('k-file-file-new')?.textContent).toContain('New Document')
    expect(document.querySelector('.kui-submenu-popover [data-kit-ui-id="command:file.newFromTemplate"]')).not.toBeNull()
  })

  it('gives every row an icon, the kit’s own rows included', () => {
    render(frame(fakeEditor().editor))
    click(byTestId('k-menu-File'))
    const menu = document.querySelector('.kui-popover')!
    const items = [...menu.children].filter((child) => !child.classList.contains('kui-menu-separator') && !child.matches('[data-testid="k-file-status"]')).map((child) => (child.matches('[role^="menuitem"]') ? child : child.querySelector('[role^="menuitem"]'))!)
    expect(items.length).toBe(15)
    expect(items.filter((item) => !item.querySelector('svg')).map((item) => item.getAttribute('data-testid') ?? item.getAttribute('data-kit-ui-id'))).toEqual([])
  })

  it('draws a host row only when the host serves it, Delete in the danger tone, and asks the host on a click', () => {
    const { editor, service } = fakeEditor({ services: ['file.rename', 'file.delete'] })
    render(frame(editor))
    click(byTestId('k-menu-File'))
    for (const id of ['k-file-file-new', 'k-file-new-menu', 'k-file-file-open', 'k-file-share-open', 'k-file-file-move', 'k-file-file-reveal', 'k-file-file-history']) expect(byTestId(id), id).toBeNull()
    expect(byTestId('k-file-file-rename')).not.toBeNull()
    expect(byTestId('k-file-file-rename')?.dataset.tone).toBeUndefined()
    expect(byTestId('k-file-file-delete')?.dataset.tone).toBe('danger')
    // Without the host's New, New from Template… is a row of its own.
    expect(rows().slice(0, 2)).toEqual(['k-file-status', 'command:file.newFromTemplate'])
    click(byTestId('k-file-file-delete'))
    expect(service).toHaveBeenCalledWith('file.delete', {})
  })

  it('draws no host row for a host that serves nothing', () => {
    render(frame(fakeEditor({ services: null }).editor))
    click(byTestId('k-menu-File'))
    expect(document.querySelector('.kui-popover [data-testid^="k-file-file-"], .kui-popover [data-testid^="k-file-share-"], [data-testid="k-file-new-menu"]')).toBeNull()
    expect(rows()).toEqual(['k-file-status', 'command:file.newFromTemplate', '---', 'command:file.saveCopy', 'command:file.import', 'command:file.place', 'k-file-export-menu', 'command:file.print', '---', 'command:render.queue', '---', 'command:file.properties'])
  })

  it('opens the export dialog on the format chosen under Export ▸, and on the last one from More Export Options…', () => {
    render(frame(fakeEditor().editor))
    click(byTestId('k-menu-File'))
    hover(byTestId('k-file-export-menu'))
    expect([...document.querySelectorAll('.kui-submenu-popover [data-testid^="k-file-export-"]')].map((item) => item.getAttribute('data-testid'))).toEqual(['k-file-export-png', 'k-file-export-pdf', 'k-file-export-more'])
    // The first format shows Export's key.
    expect(byTestId('k-file-export-png')?.querySelector('kbd')).not.toBeNull()
    click(byTestId('k-file-export-pdf'))
    const pressed = () => document.querySelector('[data-testid="k-export-dialog-format"] [aria-pressed="true"], [data-testid="k-export-dialog-format"] [aria-checked="true"]')?.textContent
    expect(byTestId('k-export-dialog')).not.toBeNull()
    expect(pressed()).toBe('PDF')
    click(byTestId('k-export-dialog-cancel') ?? [...document.querySelectorAll('.kui-dialog button')].find((button) => button.textContent === 'Cancel') ?? null)
    expect(byTestId('k-export-dialog')).toBeNull()
    click(byTestId('k-menu-File'))
    hover(byTestId('k-file-export-menu'))
    click(byTestId('k-file-export-png'))
    expect(pressed()).toBe('PNG')
  })

  it('gives each kind of export format its own icon under Export ▸, and More Export Options… one too', () => {
    const extensions = ['png', 'jpg', 'pdf', 'svg', 'docx', 'xlsx', 'pptx', 'mp4', 'mp3', 'json', 'glb', 'zip', 'xyz']
    render(frame(fakeEditor({ exports: extensions.map((extension) => ({ extension })) }).editor))
    click(byTestId('k-menu-File'))
    hover(byTestId('k-file-export-menu'))
    const icon = (id: string) => [...(byTestId(id)?.querySelector('svg')?.classList ?? [])].find((name) => name.startsWith('tessera-icon-'))
    const icons = extensions.map((extension) => icon(`k-file-export-${extension}`))
    // Every row has an icon; two image formats share one, every other kind has its own.
    expect(icons.every(Boolean)).toBe(true)
    expect(icons[0]).toBe(icons[1])
    expect(new Set(icons.slice(1)).size).toBe(extensions.length - 1)
    // Not the icon of Export ▸ itself, which every row had.
    expect(icons).not.toContain(icon('k-file-export-menu'))
    expect(icon('k-file-export-more')).toBeDefined()
    expect(icons).not.toContain(icon('k-file-export-more'))
  })

  it('finds an export format icon by its extension in any case, a leading dot or not', () => {
    expect(exportFormatIcon('PNG')).toBe(exportFormatIcon('png'))
    expect(exportFormatIcon('.pdf')).toBe(exportFormatIcon('pdf'))
    expect(exportFormatIcon('webp')).toBe(exportFormatIcon('png'))
    expect(exportFormatIcon('csv')).toBe(exportFormatIcon('xlsx'))
    expect(exportFormatIcon('webm')).toBe(exportFormatIcon('mp4'))
    expect(exportFormatIcon('pdf')).not.toBe(exportFormatIcon('docx'))
  })

  it('draws the plain Export… row for a single export format', () => {
    const { editor } = fakeEditor({ exports: [{ extension: 'png' }] })
    render(frame(editor))
    click(byTestId('k-menu-File'))
    expect(byTestId('k-file-export-menu')).toBeNull()
    expect(document.querySelector('[data-testid^="k-file-export-"]')).toBeNull()
    expect(rows()).toContain('command:file.export')
  })

  it('says where the document is saved, that it has unsaved changes, or that it is saving; nothing for a viewer', () => {
    const status = () => [byTestId('k-file-status')?.dataset.state, byTestId('k-file-status')?.textContent]
    render(frame(fakeEditor().editor))
    click(byTestId('k-menu-File'))
    expect(status()).toEqual(['saved', 'Saved in the “plans” folder'])
    act(() => roots.pop()?.unmount())
    render(frame(fakeEditor({ path: 'Plan.kboard' }).editor))
    click(byTestId('k-menu-File'))
    expect(status()).toEqual(['saved', 'All changes saved'])
    act(() => roots.pop()?.unmount())
    render(frame(fakeEditor({ dirty: true }).editor))
    click(byTestId('k-menu-File'))
    expect(status()).toEqual(['unsaved', 'Unsaved changes'])
    act(() => roots.pop()?.unmount())
    render(frame(fakeEditor({ dirty: true, saving: true }).editor))
    click(byTestId('k-menu-File'))
    expect(status()).toEqual(['saving', 'Saving…'])
    act(() => roots.pop()?.unmount())
    // A viewer's File menu (a kit that marks File a viewing tab) has no save state.
    const viewer = fakeEditor({ readOnly: true }).editor
    render(
      <KitEditorProvider editor={viewer}>
        <EditorFrame tabs={[{ ...fileTab(viewer), view: true }]}>
          <div />
        </EditorFrame>
      </KitEditorProvider>,
    )
    click(byTestId('k-menu-File'))
    expect(document.querySelector('.kui-popover')).not.toBeNull()
    expect(byTestId('k-file-status')).toBeNull()
  })

  it('is a drop-down menu in Classic, not a ribbon tab, with the same rows', () => {
    render(frame(fakeEditor({ display: 'classic' }).editor))
    const file = byTestId('ribbon-tab-File')!
    expect(file.getAttribute('aria-haspopup')).toBe('menu')
    expect(file.getAttribute('role')).toBeNull()
    // Classic opens on Home, the first tab that is not File.
    expect(byTestId('ribbon-tab-home')?.getAttribute('aria-selected')).toBe('true')
    click(file)
    expect(file.getAttribute('aria-expanded')).toBe('true')
    expect(rows()[0]).toBe('k-file-status')
    expect(rows()).toContain('k-file-export-menu')
    expect(rows().at(-1)).toBe('command:file.properties')
  })
})
