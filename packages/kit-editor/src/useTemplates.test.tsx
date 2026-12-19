// @vitest-environment jsdom
/**
 * The shared template gallery and Save as Template (KitTemplates 1.0 TH2 to TH8, UI-V8): File ▸
 * New… opens the gallery only for a host that lists template.list and not file.new; the gallery
 * shows the host's templates by category, names as plain text, thumbnails only as data: pictures;
 * a chosen template opens as a new, unsaved document with the TH8 notice; Save as Template sends a
 * package when the document refers to attachments; and the template services go out only from a
 * person's gesture.
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KitHostService } from '@kition/kit-ui-protocol'
import { toast } from '@kition/tessera/ui'
import { KIT_UI_CATALOGS, KitEditorProvider, type KitEditor } from './editor'
import { EditorFrame } from './frame/EditorFrame'
import { fileTab } from './fileMenu'
import { createStrings } from './strings'
import { EMPTY_UI_CONFIG } from './uiConfig'
import { createUiStore } from './uiStore'
import { templateGroups } from './useTemplates'
import { openZip } from './zip'
import type { KitManifestFormat, KitTemplateEngine } from './templates'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const FORMATS: KitManifestFormat[] = [
  { id: 'kdoc', extensions: ['kdoc'], role: 'edit', mime: 'application/x-kdoc' },
  { id: 'kdot', extensions: ['kdot'], role: 'edit', instantiatesAs: 'kdoc' },
]
const PNG = 'data:image/png;base64,iVBORw0KGgo='
const TEMPLATES = [
  { id: 't1', name: 'Letter', category: 'Personal', thumbnail: PNG },
  { id: 't2', name: '<b>Report</b>', category: 'Work', thumbnail: 'https://example.invalid/r.png' },
  { id: 't3', name: 'Memo', category: 'Personal' },
  { id: 't4', name: 'Blank' },
]
const encoder = new TextEncoder()

let activation = true
let container: HTMLDivElement
let roots: Root[] = []
beforeEach(() => {
  localStorage.clear()
  activation = true
  Object.defineProperty(navigator, 'userActivation', { configurable: true, get: () => ({ isActive: activation, hasBeenActive: true }) })
})
afterEach(() => {
  for (const root of roots) act(() => root.unmount())
  roots = []
  container?.remove()
  vi.restoreAllMocks()
})

function render(node: ReactNode) {
  container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(node))
}

type Options = { services?: readonly KitHostService[]; saved?: Uint8Array; template?: unknown; templates?: boolean; unsaved?: boolean }

function fakeEditor({ services = ['template.list', 'template.read', 'template.save'], saved = encoder.encode('the document'), template = null, templates = true, unsaved = false }: Options = {}) {
  const requests: Array<{ service: string; params: unknown }> = []
  const steps: string[] = []
  const engine: KitTemplateEngine = {
    forkFile: (bytes, format) => (steps.push(`fork ${format}`), bytes),
    instantiateFormat: (bytes, format, params) => (steps.push(`instantiate ${format}`), { bytes, report: JSON.stringify({ format: (JSON.parse(params) as { instantiatesAs?: string }).instantiatesAs ?? format, lossy: [] }) }),
  }
  const objectBytes = encoder.encode('a picture')
  const service = vi.fn(async (id: string, params: unknown) => {
    requests.push({ service: id, params })
    if (id === 'template.list') return { templates: TEMPLATES }
    if (id === 'template.read') return { name: 'Report.kdot', bytes: encoder.encode('template body').buffer }
    if (id === 'template.save') return { id: 'saved-1' }
    if (id === 'asset.get') return { asset: { bytes: objectBytes.buffer, mime: 'image/png' } }
    return { done: true }
  })
  const openDocument = vi.fn(async () => true)
  const ui = createUiStore(EMPTY_UI_CONFIG, null, () => undefined)
  const editor = {
    session: { doc: { info: { canUndo: false, canRedo: false, dirty: false, revision: 1, ...(templates ? { templates: true } : {}) }, invoke: vi.fn(), takeOutput: vi.fn(), save: vi.fn(async () => saved) }, dirty: false, saving: false, editedBy: null, run: vi.fn(async () => '{}') },
    host: {
      ui,
      kit: { id: 'kit.doc', version: '1' },
      display: 'menus',
      readOnly: false,
      exports: [],
      exportData: null,
      permissions: { download: true, export: true, share: true },
      init: { locale: 'en-US', capabilities: [], shortcuts: [], document: { path: 'plans/Plan.kdoc', name: 'Plan.kdoc', ...(unsaved ? { unsaved: true } : {}) } },
      declaration: null,
      peer: { handle() {} },
      kitFiles: { canPick: false, canPrint: false, canReveal: false, canOpen: true, openDocument },
      openAgent: vi.fn(),
      hasService: (id: KitHostService) => services.includes(id),
      service,
      formats: FORMATS,
      templateEngine: async () => engine,
      template,
    },
    commands: [],
    canUndo: false,
    canRedo: false,
    byId: new Map(),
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
  return { editor, service, requests, openDocument, steps }
}

function frame(editor: KitEditor) {
  return (
    <KitEditorProvider editor={editor}>
      <EditorFrame tabs={[fileTab(editor), { id: 'home', label: 'Home', ribbon: <span /> }]}>
        <div />
      </EditorFrame>
    </KitEditorProvider>
  )
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const click = (element: Element | null) => act(() => void element?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const settle = () => act(async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0))
})

describe('File ▸ New… and the shared gallery (TH4, UI-V8)', () => {
  it('opens the gallery for a host that lists template.list and not file.new; with file.new the host wins', () => {
    render(frame(fakeEditor().editor))
    click(byTestId('k-menu-File'))
    expect(byTestId('k-file-new-gallery')?.textContent).toContain('New…')
    expect(byTestId('k-file-file-new')).toBeNull()
    for (const root of roots) act(() => root.unmount())
    roots = []

    const both = fakeEditor({ services: ['file.new', 'template.list', 'template.read', 'template.save'] })
    render(frame(both.editor))
    click(byTestId('k-menu-File'))
    expect(byTestId('k-file-new-gallery')).toBeNull()
    click(byTestId('k-file-file-new'))
    expect(both.requests.map((request) => request.service)).toEqual(['file.new'])
  })

  it('shows the host\'s templates by category, names as text, and only data: thumbnails', async () => {
    const { editor, requests } = fakeEditor()
    render(frame(editor))
    click(byTestId('k-menu-File'))
    click(byTestId('k-file-new-gallery'))
    await settle()
    expect(requests.map((request) => request.service)).toEqual(['template.list'])
    const headings = [...document.querySelectorAll('.kui-template-category')].map((heading) => heading.textContent)
    expect(headings).toEqual(['Personal', 'Work', 'Other'])
    const names = [...document.querySelectorAll('.kui-template-name')].map((name) => name.textContent)
    expect(names).toEqual(['Letter', 'Memo', '<b>Report</b>', 'Blank'])
    expect(document.querySelector('.kui-template-gallery b')).toBeNull()
    const pictures = [...document.querySelectorAll('.kui-template-gallery img')].map((img) => img.getAttribute('src'))
    expect(pictures).toEqual([PNG])
  })

  it('groups by category in the order of each category\'s first template', () => {
    expect(templateGroups(TEMPLATES).map((group) => [group.category, group.templates.map((template) => template.id)])).toEqual([
      ['Personal', ['t1', 't3']],
      ['Work', ['t2']],
      [null, ['t4']],
    ])
  })

  it('opens a chosen template as a new, unsaved document, forked and instantiated; the new document\'s editor gives the TH8 notice, not this one (TH5, TH8)', async () => {
    const info = vi.spyOn(toast, 'info')
    const { editor, requests, openDocument, steps } = fakeEditor()
    render(frame(editor))
    click(byTestId('k-menu-File'))
    click(byTestId('k-file-new-gallery'))
    await settle()
    click(byTestId('k-template-gallery-item-2'))
    await settle()
    expect(requests.map((request) => request.service)).toEqual(['template.list', 'template.read'])
    expect(requests[1]!.params).toEqual({ id: 't2' })
    expect(steps).toEqual(['fork kdot', 'instantiate kdot'])
    expect(openDocument).toHaveBeenCalledWith(expect.objectContaining({ name: 'Report.kdoc', mime: 'application/x-kdoc' }), {})
    expect(byTestId('k-template-gallery')).toBeNull()
    expect(info).not.toHaveBeenCalledWith(KIT_UI_CATALOGS['en-US']!.templateNotSaved)
  })

  it('shows the TH8 notice once in the editor of a document the host marks unsaved (files/openDocument)', () => {
    const info = vi.spyOn(toast, 'info')
    render(frame(fakeEditor({ unsaved: true }).editor))
    expect(info).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledWith(KIT_UI_CATALOGS['en-US']!.templateNotSaved)
    for (const root of roots) act(() => root.unmount())
    roots = []
    info.mockClear()
    render(frame(fakeEditor().editor))
    expect(info).not.toHaveBeenCalled()
  })

  it('offers no New… when the engine module lacks forkFile or instantiateFormat, though the kit passed an engine (TI1, E23)', () => {
    render(frame(fakeEditor({ templates: false }).editor))
    click(byTestId('k-menu-File'))
    expect(byTestId('k-file-new-gallery')).toBeNull()
  })

  it('shows the TH8 notice once for a document the host handed as a template (EM35)', () => {
    const info = vi.spyOn(toast, 'info')
    render(frame(fakeEditor({ template: { name: 'Letter.kdoc', bytes: new Uint8Array(), format: 'kdoc', lossy: [], assets: { copied: [], missing: [] }, comments: null } }).editor))
    expect(info).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledWith(KIT_UI_CATALOGS['en-US']!.templateNotSaved)
  })
})

describe('the gesture rule on the kit\'s side (TH2, UI-V1)', () => {
  it('opens no gallery and sends no template.list without a gesture', async () => {
    const { editor, requests } = fakeEditor()
    render(frame(editor))
    click(byTestId('k-menu-File'))
    activation = false
    click(byTestId('k-file-new-gallery'))
    await settle()
    expect(byTestId('k-template-gallery')).toBeNull()
    expect(requests).toEqual([])
  })
})

describe('File ▸ Save as Template… (TH7, TA9)', () => {
  it('sends the document itself when it refers to no attachment, and a package of it when it does', async () => {
    const success = vi.spyOn(toast, 'success')
    const plain = fakeEditor()
    render(frame(plain.editor))
    click(byTestId('k-menu-File'))
    click(byTestId('k-file-save-template'))
    await settle()
    expect(plain.requests.map((request) => request.service)).toEqual(['template.save'])
    const sent = plain.requests[0]!.params as { name: string; bytes: ArrayBuffer }
    expect(sent.name).toBe('Plan.kdoc')
    expect(new TextDecoder().decode(sent.bytes)).toBe('the document')
    expect(success).toHaveBeenCalledWith(KIT_UI_CATALOGS['en-US']!.templateSaved)
    for (const root of roots) act(() => root.unmount())
    roots = []

    const hash = 'a'.repeat(64)
    const packed = fakeEditor({ services: ['template.save', 'asset.get'], saved: encoder.encode(`picture: kition-asset:${hash}`) })
    render(frame(packed.editor))
    click(byTestId('k-menu-File'))
    click(byTestId('k-file-save-template'))
    await settle()
    // The stored object's bytes do not hash to the reference, so it is left out and the document goes alone.
    expect(packed.requests.map((request) => request.service)).toEqual(['asset.get', 'template.save'])
  })

  it('packs the objects the document refers to (TA9)', async () => {
    const bytes = encoder.encode('a picture')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    const hash = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('')
    const { editor, requests } = fakeEditor({ services: ['template.save', 'asset.get'], saved: encoder.encode(`picture: kition-asset:${hash}`) })
    render(frame(editor))
    click(byTestId('k-menu-File'))
    click(byTestId('k-file-save-template'))
    await settle()
    const sent = requests.find((request) => request.service === 'template.save')!.params as { bytes: ArrayBuffer }
    const zip = openZip(new Uint8Array(sent.bytes))!
    expect(zip.entries.map((entry) => entry.name).sort()).toEqual(['document/Plan.kdoc', 'kition.json', `objects/sha256/${hash}`, `objects/sha256/${hash}.json`])
  })

  it('is not offered without template.save, and sends nothing without a gesture', async () => {
    render(frame(fakeEditor({ services: ['template.list'] }).editor))
    click(byTestId('k-menu-File'))
    expect(byTestId('k-file-save-template')).toBeNull()
    for (const root of roots) act(() => root.unmount())
    roots = []

    const { editor, requests } = fakeEditor()
    render(frame(editor))
    click(byTestId('k-menu-File'))
    activation = false
    click(byTestId('k-file-save-template'))
    await settle()
    expect(requests).toEqual([])
    expect(editor.report).toHaveBeenCalled()
  })
})
