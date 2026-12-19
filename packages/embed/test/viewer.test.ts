// @vitest-environment jsdom
/**
 * `KitionViewer.mount` (`KitEmbed 1.9`, EM32): the kit picked by the file name's extension, opened
 * read-only without its ribbon tabs; the agent reads and every write is refused; a file no listed
 * kit opens is refused as `unsupported-file` before any frame is made.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MountOptions } from '@kition/kit-host'
import type { JsonRpcMessage } from '../src/agent'
import { EmbedError } from '../src/errors'
import { KitionViewer, fileExtension, kitForFile } from '../src/index'
import type { EmbedViewer, EmbedKitRoute, EmbedViewerOptions } from '../src/types'
import { mountEmbed } from '../src/mount'
import { mountViewer } from '../src/viewer'
import { fakeKit } from './fakeKit'
import { memoryStorage } from './memoryStorage'

const KITS: EmbedKitRoute[] = [
  { id: 'kit.doc', url: 'https://kits.example.com/doc-ui/', extensions: ['.docx', '.html', '.htm'] },
  { id: 'kit.note', url: 'https://kits.example.com/note-ui/', extensions: ['.md', '.markdown'] },
  { id: 'kit.html', url: 'https://kits.example.com/html-ui/', extensions: ['.html', '.htm'] },
]

function setUp(name = 'Plan.md', overrides: Partial<EmbedViewerOptions> = {}, capabilities = ['ai', 'kdm-state', 'draft', 'check', 'model']) {
  const element = document.createElement('div')
  document.body.append(element)
  const files = memoryStorage({ f1: 'hello' })
  const write = vi.spyOn(files.storage, 'write')
  const create = vi.spyOn(files.storage, 'create')
  const kit = fakeKit('kit.note', capabilities)
  const mountKit = vi.fn(kit.mountKit)
  const viewer = mountViewer(element, { file: { id: 'f1', name }, kits: KITS, storage: files.storage, ...overrides }, { mountKit })
  return { element, files, write, create, kit, mountKit, viewer, mounted: () => mountKit.mock.calls.at(-1)![1] as MountOptions }
}

let ids = 0
const call = async (port: { handle: (message: JsonRpcMessage) => Promise<JsonRpcMessage | null> }, name: string, args: Record<string, unknown>) => {
  const reply = await port.handle({ jsonrpc: '2.0', id: (ids += 1), method: 'tools/call', params: { name, arguments: args } })
  return reply!.result as { isError: boolean; structuredContent: Record<string, any>; content: Array<{ type: string; text?: string }> }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('KitEmbed 1.9: KitionViewer (EM32)', () => {
  it('tells the extension of a file name, with its dot and in lowercase', () => {
    expect(fileExtension('Plan.MD')).toBe('.md')
    expect(fileExtension('reports/Q4.final.xlsx')).toBe('.xlsx')
    expect(fileExtension('C:\\files\\Offer.Docx')).toBe('.docx')
    expect(fileExtension('README')).toBe('')
    expect(fileExtension('.bashrc')).toBe('')
    expect(fileExtension('notes/.hidden')).toBe('')
  })

  it('picks the first listed kit that opens the extension, and none for others', () => {
    expect(kitForFile('Offer.DOCX', KITS)?.id).toBe('kit.doc')
    expect(kitForFile('Plan.md', KITS)?.id).toBe('kit.note')
    // Two kits open .html: the page's order decides.
    expect(kitForFile('index.html', KITS)?.id).toBe('kit.doc')
    expect(kitForFile('index.html', [KITS[2]!, KITS[0]!])?.id).toBe('kit.html')
    expect(kitForFile('Contract.doc', KITS)).toBeNull()
    expect(kitForFile('README', KITS)).toBeNull()
    expect(() => kitForFile('Plan.md', [{ id: 'kit.note', url: 'https://kits.example.com/note-ui/', extensions: ['md'] }])).toThrow(/with their dot/)
  })

  it('opens the file read-only in the picked kit, without its ribbon tabs', async () => {
    const { element, viewer: pending, mounted } = setUp()
    const viewer = await pending
    await viewer.ready()
    expect(viewer.kit.id).toBe('kit.note')
    expect(viewer.mode).toBe('view')
    expect(element.querySelector('iframe')!.src).toBe('https://kits.example.com/note-ui/index.html')
    const options = mounted()
    expect(options.document).toMatchObject({ path: 'Plan.md', readOnly: true })
    expect(options.ui).toEqual({ hide: ['tab:*'] })
    // The viewer keeps no KDM state and takes no new files.
    expect(options.handlers.kdmStateWrite).toBeUndefined()
  })

  it('never writes: a save is refused before the storage, and an export finds no create', async () => {
    const { viewer: pending, mounted, write, create, files } = setUp()
    await (await pending).ready()
    await expect(mounted().handlers.write({ path: 'Plan.md', bytes: new ArrayBuffer(1), mode: 'save' })).rejects.toThrow(/read-only/)
    await expect(mounted().handlers.write({ path: 'Plan.pdf', bytes: new ArrayBuffer(1), mode: 'export' })).rejects.toThrow(/new files/)
    expect(write).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(files.text('f1')).toBe('hello')
    expect(await files.storage.stamp('f1')).toBe('v1')
  })

  it('needs only read and stamp of the storage', async () => {
    const files = memoryStorage({ f1: 'hello' })
    const element = document.createElement('div')
    document.body.append(element)
    const kit = fakeKit('kit.note', ['ai'])
    const viewer = await mountViewer(element, { file: { id: 'f1', name: 'Plan.md' }, kits: KITS, storage: { read: files.storage.read, stamp: files.storage.stamp } }, { mountKit: vi.fn(kit.mountKit) })
    await viewer.ready()
    expect(await viewer.check()).toEqual([])
  })

  it('lets the agent read the document and refuses every write as read-only', async () => {
    const { viewer: pending, kit } = setUp()
    const viewer = await pending
    await viewer.ready()
    const port = viewer.agentPort({ label: 'Assistant' })
    const init = (await port.handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} }))!.result as { instructions: string }
    expect(init.instructions).toMatch(/read-only/)
    expect((await call(port, 'note_inspect', { path: 'Plan.md', preview: false })).isError).toBe(false)
    expect((await call(port, 'note_query', { path: 'Plan.md' })).isError).toBe(false)
    for (const draft of [undefined, true, false]) {
      const ran = await call(port, 'note_run', { path: 'Plan.md', steps: [{ command: 'note.append', params: { text: '!' } }], ...(draft === undefined ? {} : { draft }) })
      expect(ran.structuredContent.error.code).toBe('read-only')
    }
    const batch = await call(port, 'note_batch', { path: 'Plan.md', ops: [{ op: 'set', target: 'root', field: 'body', value: 'x' }] })
    expect(batch.structuredContent.error.code).toBe('read-only')
    expect(kit.last().text()).toBe('')
  })

  it('refuses writes as read-only also in a kit that keeps no drafts', async () => {
    const { viewer: pending } = setUp('Plan.md', {}, ['ai'])
    const viewer = await pending
    await viewer.ready()
    const ran = await call(viewer.agentPort(), 'note_run', { path: 'Plan.md', steps: [{ command: 'note.append', params: { text: '!' } }], draft: true })
    expect(ran.structuredContent.error.code).toBe('read-only')
  })

  it('refuses a file no listed kit opens as unsupported-file, before making a frame', async () => {
    const { element, viewer, mountKit } = setUp('Contract.doc')
    const refused = await viewer.catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(EmbedError)
    expect(refused).toMatchObject({ code: 'unsupported-file' })
    expect((refused as Error).message).toContain('.doc')
    expect(element.querySelector('iframe')).toBeNull()
    expect(mountKit).not.toHaveBeenCalled()
    const element2 = document.createElement('div')
    await expect(KitionViewer.mount(element2, { file: { id: 'x', name: 'scan.png' }, kits: KITS, storage: memoryStorage().storage })).rejects.toMatchObject({ code: 'unsupported-file' })
  })

  it('has no member that writes', () => {
    // The handle's type has no save, draft, commands, document or modelPort.
    type Writes = Extract<keyof EmbedViewer, 'save' | 'draft' | 'commands' | 'document' | 'modelPort' | 'configure'>
    const none: [Writes] extends [never] ? true : false = true
    expect(none).toBe(true)
  })

  it('lets one KitionEmbed.mount pick the kit from kits, so the page\'s permissions decide editor or viewer', async () => {
    const element = document.createElement('div')
    document.body.append(element)
    const files = memoryStorage({ f1: 'hello' })
    const kit = fakeKit('kit.note', ['ai'])
    const mountKit = vi.fn(kit.mountKit)
    const mode = { current: 'edit' as 'edit' | 'view' }
    const options = { kits: KITS, file: { id: 'f1', name: 'Plan.md' }, storage: files.storage, identity: { permissions: () => ({ mode: mode.current }) } }
    const editor = await mountEmbed(element, options, { mountKit })
    await editor.ready()
    expect(editor.mode).toBe('edit')
    expect(element.querySelector('iframe')!.src).toBe('https://kits.example.com/note-ui/index.html')
    expect(mountKit.mock.calls.at(-1)![1].document.readOnly).toBeUndefined()
    editor.destroy()
    mode.current = 'view'
    const viewer = await mountEmbed(element, options, { mountKit })
    await viewer.ready()
    expect(viewer.mode).toBe('view')
    expect(mountKit.mock.calls.at(-1)![1].document.readOnly).toBe(true)
  })

  it('names the file from storage.info before picking the kit, and refuses kit with kits', async () => {
    const element = document.createElement('div')
    document.body.append(element)
    const files = memoryStorage({ f1: 'hello' })
    const kit = fakeKit('kit.note', ['ai'])
    const storage = { ...files.storage, info: async () => ({ name: 'Plan.md', version: 'v1' }) }
    const editor = await mountEmbed(element, { kits: KITS, file: { id: 'f1' }, storage }, { mountKit: vi.fn(kit.mountKit) })
    await editor.ready()
    expect(element.querySelector('iframe')!.src).toBe('https://kits.example.com/note-ui/index.html')
    await expect(mountEmbed(element, { kit: KITS[1]!, kits: KITS, file: { id: 'f1', name: 'Plan.md' }, storage }, { mountKit: vi.fn(kit.mountKit) })).rejects.toThrow(/not both/)
    await expect(mountEmbed(element, { file: { id: 'f1', name: 'Plan.md' }, storage }, { mountKit: vi.fn(kit.mountKit) })).rejects.toThrow(/give the kit/)
    await expect(mountEmbed(element, { kits: KITS, file: { id: 'f1', name: 'Contract.doc' }, storage }, { mountKit: vi.fn(kit.mountKit) })).rejects.toMatchObject({ code: 'unsupported-file' })
  })

  it('passes an explicit copy refusal to the viewer frame (EM33)', async () => {
    const { viewer, mounted } = setUp('Plan.md', { display: { permissions: { copy: false, download: true, export: true, share: true } } })
    const open = await viewer
    expect(mounted().document.permissions?.copy).toBe(false)
    open.destroy()
  })

  it('removes browser download and clipboard write grants for a restricted frame (EM33)', async () => {
    const { element, viewer } = setUp('Plan.md', { display: { permissions: { copy: false, download: false, export: true, share: true } } })
    const open = await viewer
    const frame = element.querySelector('iframe')!
    expect(frame.getAttribute('sandbox')!.split(' ')).not.toContain('allow-downloads')
    expect(frame.getAttribute('allow')).toContain("clipboard-write 'none'")
    open.destroy()
  })

  it('passes what the person may take out, and the watermark, to the kit', async () => {
    const { viewer: pending, mounted } = setUp('Plan.md', { display: { permissions: { download: false, export: false, share: false }, watermark: { text: 'Confidential' } } })
    await (await pending).ready()
    expect(mounted().document).toMatchObject({ permissions: { download: false, export: false, share: false }, watermark: { text: 'Confidential' } })
  })

  it('emits no changed event in view mode, where the document cannot change', async () => {
    const element = document.createElement('div')
    document.body.append(element)
    const files = memoryStorage({ f1: 'hello' })
    const kit = fakeKit('kit.note', ['ai'])
    const mountKit = vi.fn(kit.mountKit)
    for (const mode of ['edit', 'view'] as const) {
      const editor = await mountEmbed(element, { kits: KITS, file: { id: 'f1', name: 'Plan.md' }, storage: files.storage, permissions: { mode } }, { mountKit })
      await editor.ready()
      const heard = vi.fn()
      editor.on('changed', heard)
      // A selection moves the kit's revision but changes nothing.
      mountKit.mock.calls.at(-1)![1].handlers.changed({ dirty: false, revision: 2, title: 'Plan', by: 'person' })
      expect(heard).toHaveBeenCalledTimes(mode === 'edit' ? 1 : 0)
      editor.destroy()
    }
  })

  it('closes', async () => {
    const { element, viewer: pending } = setUp()
    const viewer = await pending
    await viewer.ready()
    viewer.destroy()
    expect(element.querySelector('iframe')).toBeNull()
  })
})
