// @vitest-environment jsdom
/**
 * `KitEmbed 1.11` (EM35; `KitTemplates 1.0` section 6): `mount` with `template` and `templates`
 * makes a new, unsaved document: the kit instantiates the template, the mode is `edit`, no
 * `identity.permissions` and no `storage.documentData` before the first save, the first save calls
 * `storage.create` once, and then `identity.permissions` is asked with the new file id. With a
 * `file`, `templates` serves the kit's template services.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KitConnection, MountOptions } from '@kition/kit-host'
import { KitRpcError } from '@kition/kit-host'
import { mountEmbed } from '../src/mount'
import { memoryDocumentData } from '../src/documentData'
import { EmbedError } from '../src/errors'
import type { DocumentDataStore, EmbedOptions, TemplateProvider } from '../src/types'
import { fakeKit } from './fakeKit'
import { memoryStorage } from './memoryStorage'

const KIT = { id: 'kit.note', url: 'https://kits.example.com/note-ui/' }

const templates = (overrides: Partial<TemplateProvider> = {}): TemplateProvider => ({
  list: async () => [{ id: 'trip', name: 'Trip plan', thumbnail: 'data:image/png;base64,iVBORw0KGgo=' }],
  read: async (id) => (id === 'trip' ? { name: 'Trip.knotet', bytes: new TextEncoder().encode('template') } : null),
  ...overrides,
})

/** A kit that instantiates a handed template as kit-editor does: `.knotet` becomes `.knote`, and it lists `template`. */
function templateKit(options: { lists?: boolean; refuse?: string } = {}) {
  const kit = fakeKit('kit.note', ['ai', 'kdm-state', ...(options.lists === false ? [] : ['template'])])
  const mountKit = async (frame: HTMLIFrameElement, mount: MountOptions): Promise<KitConnection> => {
    if (!mount.document.template) return kit.mountKit(frame, mount)
    if (options.refuse) throw new KitRpcError(-32000, 'no', { reason: options.refuse })
    const name = mount.document.name.replace(/\.knotet$/, '.knote')
    const { template: _template, ...document } = mount.document
    return kit.mountKit(frame, { ...mount, document: { ...document, path: name, name } })
  }
  return { ...kit, mountKit }
}

function watchedData() {
  const data = memoryDocumentData()
  const calls: string[] = []
  const store: DocumentDataStore = {
    read: (fileId, parts) => (calls.push(`read ${fileId}`), data.read(fileId, parts)),
    commit: (fileId, parts, options) => (calls.push(`commit ${fileId}`), data.commit(fileId, parts, options)),
  }
  return { store, calls }
}

function setUp(overrides: Partial<EmbedOptions> = {}, kit = templateKit()) {
  const element = document.createElement('div')
  document.body.append(element)
  const files = memoryStorage({ f1: 'hello' })
  const data = watchedData()
  const permissions = vi.fn(async (_fileId: string) => ({ mode: 'edit' as const }))
  const options: EmbedOptions = { kit: KIT, template: { id: 'trip' }, templates: templates(), storage: { ...files.storage, documentData: data.store }, identity: { permissions }, ...overrides }
  const mountKit = vi.fn(kit.mountKit)
  const editor = mountEmbed(element, options, { mountKit })
  return { files, kit, data, permissions, mountKit, editor, mounted: () => mountKit.mock.calls.at(-1)![1] as MountOptions }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('KitEmbed 1.11: a new document from a template (EM35)', () => {
  it('refuses a template with a file, a template without templates, and a storage without create', async () => {
    const files = memoryStorage({ f1: 'hello' })
    const element = document.createElement('div')
    const mountKit = vi.fn(templateKit().mountKit)
    await expect(mountEmbed(element, { kit: KIT, file: { id: 'f1', name: 'a.note' }, template: { id: 'trip' }, templates: templates(), storage: files.storage }, { mountKit })).rejects.toThrow(TypeError)
    await expect(mountEmbed(element, { kit: KIT, template: { id: 'trip' }, storage: files.storage }, { mountKit })).rejects.toThrow(/templates/)
    const { create: _create, ...noCreate } = files.storage
    await expect(mountEmbed(element, { kit: KIT, template: { id: 'trip' }, templates: templates(), storage: noCreate }, { mountKit })).rejects.toThrow(/create/)
    await expect(mountEmbed(element, { kit: KIT, storage: files.storage }, { mountKit })).rejects.toThrow(TypeError)
    expect(mountKit).not.toHaveBeenCalled()
  })

  it('rejects an id the provider does not know with not-found, and a template the kit cannot make with its reason', async () => {
    const unknown = setUp({ template: { id: 'gone' } })
    await expect(unknown.editor).rejects.toMatchObject({ code: 'not-found' })
    expect(unknown.mountKit).not.toHaveBeenCalled()
    const refused = setUp({}, templateKit({ refuse: 'template-invalid' }))
    await expect(refused.editor).rejects.toMatchObject({ code: 'template-invalid' })
    // A kit that does not list `template` opened the template itself: it is closed, and never saved from.
    const old = setUp({}, templateKit({ lists: false }))
    const error = await old.editor.catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(EmbedError)
    expect(error).toMatchObject({ code: 'template-unsupported' })
    expect(old.kit.last().closed).toBe(true)
  })

  it('opens the template for the kit to instantiate: mode edit, no permissions and no document data before the first save', async () => {
    const { editor, mounted, permissions, data, files } = setUp()
    const opened = await editor
    await opened.ready()
    expect(opened.mode).toBe('edit')
    const options = mounted()
    expect(options.document).toMatchObject({ path: 'Trip.knotet', name: 'Trip.knotet', version: null, template: true })
    expect(new TextDecoder().decode(options.document.bytes)).toBe('template')
    expect(options.document.readOnly).toBeUndefined()
    expect(options.handlers.kdmStateRead).toBeUndefined()
    expect(options.capabilitySets).toContain('KitTemplates 1.0')
    expect(permissions).not.toHaveBeenCalled()
    expect(data.calls).toEqual([])
    expect(files.created).toEqual([])
  })

  it('makes the file on the first save with storage.create, once; then asks permissions with its id and keeps its document data', async () => {
    const { editor, kit, permissions, data, files, mountKit, mounted } = setUp()
    const opened = await editor
    await opened.ready()
    kit.last().edit(' typed')
    expect(await opened.save()).toMatchObject({ saved: true })
    expect(files.created).toEqual([{ name: 'Trip.knote', text: ' typed' }])
    await vi.waitFor(() => expect(permissions).toHaveBeenCalledWith('new-1'))
    // The editor opens again on the saved file, whose document data is kept from now on.
    await vi.waitFor(() => expect(mountKit).toHaveBeenCalledTimes(2))
    expect(mounted().document).toMatchObject({ path: 'Trip.knote', name: 'Trip.knote', version: 'v1' })
    expect(mounted().document.template).toBeUndefined()
    expect(data.calls[0]).toBe('read new-1')
    // Later saves write the file the first save made (the fake kit opens a file without a stored KDM state empty).
    kit.last().edit(' more')
    await opened.save()
    expect(files.created).toHaveLength(1)
    expect(files.files.get('new-1')?.version).toBe(2)
    expect(data.calls).toContain('commit new-1')
  })

  it('marks the template\'s new document unsaved, so its editor tells the person (TH8); the file the first save made is not', async () => {
    const { editor, kit, mounted, mountKit } = setUp()
    const opened = await editor
    await opened.ready()
    expect(mounted().document.unsaved).toBe(true)
    kit.last().edit(' typed')
    await opened.save()
    await vi.waitFor(() => expect(mountKit).toHaveBeenCalledTimes(2))
    expect(mounted().document.unsaved).toBeUndefined()
  })

  it('applies a stricter mode the page answers for the saved file', async () => {
    const { editor, kit, permissions, mounted } = setUp()
    permissions.mockImplementation(async () => ({ mode: 'view' as const }) as never)
    const opened = await editor
    await opened.ready()
    kit.last().edit(' typed')
    await opened.save()
    await vi.waitFor(() => expect(mounted().document.readOnly).toBe(true))
    expect(opened.mode).toBe('view')
  })

  it('serves the kit\'s template services from templates beside a file; template.save only for a person who may download or export', async () => {
    const saved: string[] = []
    const provider = templates({ save: async (name) => (saved.push(name), { id: 'mine' }) })
    const element = document.createElement('div')
    document.body.append(element)
    const kit = fakeKit()
    const mountKit = vi.fn(kit.mountKit)
    const files = memoryStorage({ f1: 'hello' })
    await (await mountEmbed(element, { kit: KIT, file: { id: 'f1', name: 'Notes.note' }, templates: provider, storage: files.storage }, { mountKit })).ready()
    const services = (mountKit.mock.calls.at(-1)![1] as MountOptions).handlers.services!
    expect(await services['template.list']!({} as never)).toEqual({ templates: [{ id: 'trip', name: 'Trip plan', thumbnail: 'data:image/png;base64,iVBORw0KGgo=' }] })
    expect(await services['template.read']!({ id: 'trip' })).toMatchObject({ name: 'Trip.knotet' })
    await expect(services['template.read']!({ id: 'nope' })).rejects.toMatchObject({ data: { reason: 'not-found' } })
    expect(await services['template.save']!({ name: 'Notes.note', bytes: new ArrayBuffer(1) })).toEqual({ id: 'mine' })
    expect(saved).toEqual(['Notes.note'])
    expect((mountKit.mock.calls.at(-1)![1] as MountOptions).document.permissions).toBeUndefined()
  })
})
