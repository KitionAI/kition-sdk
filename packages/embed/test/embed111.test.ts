// @vitest-environment jsdom
/**
 * `KitEmbed 1.11` (EM35; `KitTemplates 1.0` section 6): `mount` with `template` and `templates`
 * makes a new, unsaved document: the kit instantiates the template, the mode is `edit`, no
 * `identity.permissions` and no `storage.documentData` before the first save, the first save calls
 * `storage.create` once, and then `identity.permissions` is asked with the new file id. With a
 * `file`, `templates` serves the kit's template services.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KitConnection, MountOptions } from '@kition/kit-host'
import { KitRpcError } from '@kition/kit-host'
import { HANDOVER_ANSWER_MS, HANDOVER_RESAVE_MS, HANDOVER_SETTLE_MS, HANDOVER_TIMEOUT_MS, mountEmbed } from '../src/mount'
import { memoryDocumentData } from '../src/documentData'
import { EmbedError } from '../src/errors'
import type { DocumentDataStore, EmbedOptions, TemplateProvider } from '../src/types'
import { openTemplate, type KitTemplateEngine } from '../../kit-editor/src/templates'
import { fakeKit, NOTE_SCHEMA } from './fakeKit'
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
    // The kit may keep a KDM state (so the first save can hand its comments over), but none is read yet.
    expect(await options.handlers.kdmStateRead!({ path: 'Trip.knote' })).toBeNull()
    await expect(options.handlers.kdmStateWrite!({ path: 'Trip.knote', snapshot: new ArrayBuffer(0), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(0) })).rejects.toMatchObject({ data: { reason: 'not-allowed' } })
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
    await vi.waitFor(() => expect(kit.editors).toHaveLength(2))
    expect(mountKit).toHaveBeenCalledTimes(2)
    expect(mounted().document).toMatchObject({ path: 'Trip.knote', name: 'Trip.knote', version: 'v1' })
    expect(mounted().document.template).toBeUndefined()
    // The first save's own KDM state write went to the new file before the editor opened it again.
    expect(data.calls.slice(0, 3)).toEqual(['read new-1', 'commit new-1', 'read new-1'])
    // Later saves write the file the first save made.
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

  it('hands the comments written before the first save to the new file, so the saved file opens with them', async () => {
    const { editor, kit, data } = setUp({ identity: { user: () => ({ id: 'ana', name: 'Ana' }), permissions: async () => ({ mode: 'edit' }) } })
    const opened = await editor
    await opened.ready()
    expect(kit.last().options.document.comments).toMatchObject({ me: 'ana', canComment: true })
    kit.last().edit(' typed')
    kit.last().comment('check the dates')
    await opened.save()
    await vi.waitFor(() => expect(kit.editors).toHaveLength(2))
    expect(data.calls).toContain('commit new-1')
    expect(kit.last().ensure().threads.map((thread) => thread.comments[0]!.body)).toEqual(['check the dates'])
    expect(kit.last().text()).toBe(' typed')
  })

  describe('what is in the new document alone when its first save ends', () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
    afterEach(() => void vi.useRealTimers())
    const passes = (ms: number) => vi.advanceTimersByTimeAsync(ms)

    /** A new document whose first `storage.create` waits for `release`. */
    async function saving(overrides: Partial<EmbedOptions> = {}) {
      let release!: () => void
      const held = new Promise<void>((resolve) => (release = resolve))
      const given = memoryStorage()
      const data = watchedData()
      const storage = { ...given.storage, write: (...args: Parameters<typeof given.storage.write>) => given.storage.write(...args), create: async (name: string, bytes: Uint8Array) => (await held, given.storage.create(name, bytes)), documentData: data.store }
      const made = setUp({ storage, ...overrides })
      const notices: Array<{ level: string; message: string }> = []
      const opened = await made.editor
      opened.on('notify', (notice) => notices.push(notice))
      await opened.ready()
      made.kit.last().edit('One.')
      const saved = opened.save().catch((error: unknown) => error)
      await passes(0)
      return { ...made, files: given, data, opened, notices, saved, release, frame: () => document.querySelector('iframe')! }
    }

    it('is saved before the saved file opens: an edit made while the first save was on its way is in it', async () => {
      const { kit, files, saved, release } = await saving()
      kit.editors[0]!.edit(' Two.')
      release()
      await saved
      // The person goes on in the same editor; nothing closed it over the second sentence.
      await passes(HANDOVER_SETTLE_MS * 5)
      expect(kit.editors).toHaveLength(1)
      expect(kit.editors[0]!.closed).toBe(false)
      await passes(HANDOVER_RESAVE_MS + HANDOVER_SETTLE_MS * 5)
      expect(kit.editors).toHaveLength(2)
      expect(files.text('new-1')).toBe('One. Two.')
      expect(kit.last().text()).toBe('One. Two.')
    })

    it('is saved though the page asks permissions for long, and though it was typed at the last moment', async () => {
      let answer!: (mode: { mode: 'edit' }) => void
      const { kit, files, saved, release, frame } = await saving({ identity: { permissions: () => new Promise((resolve) => (answer = resolve)) } })
      release()
      await saved
      await passes(0)
      kit.editors[0]!.edit(' Two.')
      answer({ mode: 'edit' })
      await passes(HANDOVER_RESAVE_MS + HANDOVER_SETTLE_MS / 2)
      // Saved, and about to close: it takes no more input, and one key still on its way arrives.
      expect(files.text('new-1')).toBe('One. Two.')
      expect(frame().inert).toBe(true)
      kit.editors[0]!.edit(' Three.')
      await passes(HANDOVER_SETTLE_MS)
      expect(kit.editors).toHaveLength(1)
      expect(frame().inert).toBe(false)
      await passes(HANDOVER_RESAVE_MS + HANDOVER_SETTLE_MS * 5)
      expect(kit.editors).toHaveLength(2)
      expect(kit.last().text()).toBe('One. Two. Three.')
    })

    it('stays in its editor, with a message, while the document data is not kept; a save that keeps it opens the saved file', async () => {
      const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const { kit, data, files, saved, release, notices, opened } = await saving()
      const commit = data.store.commit
      data.store.commit = async () => {
        throw new Error('the store is not reachable')
      }
      kit.last().comment('check the dates')
      release()
      await saved
      await passes(HANDOVER_TIMEOUT_MS * 2)
      expect(files.text('new-1')).toBe('One.')
      expect(kit.editors).toHaveLength(1)
      expect(kit.editors[0]!.closed).toBe(false)
      expect(notices).toEqual([{ level: 'warning', message: expect.stringMatching(/comments and history were not kept/) }])
      data.store.commit = commit
      kit.last().edit(' Two.')
      await opened.save()
      await passes(HANDOVER_SETTLE_MS * 5)
      expect(kit.editors).toHaveLength(2)
      expect(kit.last().text()).toBe('One. Two.')
      expect(kit.last().ensure().threads.map((thread) => thread.comments[0]!.body)).toEqual(['check the dates'])
      expect(notices).toHaveLength(1)
      warn.mockRestore()
    })

    it('takes input again when the kit does not say in time whether anything is unsaved, and opens the saved file once it does', async () => {
      const { kit, saved, release, frame } = await saving()
      const { connection } = kit.last()
      const answers: Array<(state: { dirty: boolean; revision: number; title: string }) => void> = []
      const state = vi.spyOn(connection, 'state').mockResolvedValueOnce({ dirty: false, revision: 1, title: 'Trip' }).mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
      release()
      await saved
      await passes(HANDOVER_SETTLE_MS)
      expect(frame().inert).toBe(true)
      await passes(HANDOVER_ANSWER_MS)
      expect(frame().inert).toBe(false)
      expect(kit.editors).toHaveLength(1)
      expect(kit.editors[0]!.closed).toBe(false)
      // It is not asked over and over, nor asked to save what may have no edit.
      const save = vi.spyOn(connection, 'save')
      await passes(60_000)
      expect(answers).toHaveLength(1)
      expect(save).not.toHaveBeenCalled()
      state.mockRestore()
      for (const answer of answers) answer({ dirty: false, revision: 1, title: 'Trip' })
      await passes(HANDOVER_SETTLE_MS * 2)
      expect(kit.editors).toHaveLength(2)
    })

    it('stays in its editor while the storage refuses to save it again', async () => {
      const { kit, files, saved, release, opened } = await saving()
      const write = vi.spyOn(files.storage, 'write').mockRejectedValue(new Error('the page is offline'))
      kit.editors[0]!.edit(' Two.')
      release()
      await saved
      await passes(HANDOVER_RESAVE_MS * 10)
      expect(kit.editors).toHaveLength(1)
      expect(kit.editors[0]!.text()).toBe('One. Two.')
      // Not asked again and again: the next edit, or the person's save, tries.
      expect(write.mock.calls).toHaveLength(1)
      write.mockRestore()
      kit.editors[0]!.edit(' Three.')
      await opened.save()
      await passes(HANDOVER_RESAVE_MS * 2)
      expect(kit.editors).toHaveLength(2)
      expect(kit.last().text()).toBe('One. Two. Three.')
    })
  })

  it('turns commenting off before the first save when the page keeps no document data, and says why', async () => {
    const files = memoryStorage()
    const notices: string[] = []
    const kit = templateKit()
    const mountKit = vi.fn(kit.mountKit)
    const opened = await mountEmbed(document.body.appendChild(document.createElement('div')), { kit: KIT, template: { id: 'trip' }, templates: templates(), storage: files.storage }, { mountKit })
    opened.on('notify', (notice) => notices.push(notice.message))
    const options = mountKit.mock.calls[0]![1] as MountOptions
    expect(options.document.comments).toMatchObject({ canComment: false })
    expect(options.handlers.kdmStateRead).toBeUndefined()
    await vi.waitFor(() => expect(notices.some((notice) => /Comments are off/.test(notice))).toBe(true))
  })

  it('keeps commenting on without document data for a format that holds its comments (mirror), off for one whose comments live only in the comments part (home)', async () => {
    const manifest = { id: 'kit.note', collaboration: { comments: { home: ['.md', '.markdown'] } } }
    const open = async (name: string, read: object | null = manifest) => {
      const notices: string[] = []
      const kit = templateKit()
      const mountKit = vi.fn(kit.mountKit)
      const packageManifest = vi.fn(async (_url: string) => read ?? undefined)
      const provider = templates({ read: async () => ({ name, bytes: new TextEncoder().encode('template') }) })
      const opened = await mountEmbed(document.body.appendChild(document.createElement('div')), { kit: KIT, template: { id: 'trip' }, templates: provider, storage: memoryStorage().storage }, { mountKit, packageManifest })
      opened.on('notify', (notice) => notices.push(notice.message))
      await new Promise((resolve) => setTimeout(resolve, 10))
      return { comments: (mountKit.mock.calls[0]![1] as MountOptions).document.comments, notices, packageManifest }
    }
    // Mirror: the first save writes the comments into the file's bytes.
    const mirror = await open('Trip.knotet')
    expect(mirror.comments?.canComment ?? true).toBe(true)
    expect(mirror.notices.some((notice) => /Comments are off/.test(notice))).toBe(false)
    expect(mirror.packageManifest).toHaveBeenCalledWith('https://kits.example.com/note-ui/kit.json')
    // Home: only the comments part would hold them, and this page keeps none.
    const home = await open('Trip.md')
    expect(home.comments).toMatchObject({ canComment: false })
    expect(home.notices.some((notice) => /Comments are off/.test(notice))).toBe(true)
    // A manifest that cannot be read, or is another kit's: taken as home.
    expect((await open('Trip.knotet', null)).comments).toMatchObject({ canComment: false })
    expect((await open('Trip.knotet', { ...manifest, id: 'kit.doc' })).comments).toMatchObject({ canComment: false })
  })

  it('applies the page\'s static mode after the first save when it answers no permissions', async () => {
    const { editor, kit, mounted } = setUp({ identity: undefined, permissions: { mode: 'comment' } })
    const opened = await editor
    await opened.ready()
    expect(opened.mode).toBe('edit')
    kit.last().edit(' typed')
    await opened.save()
    await vi.waitFor(() => expect(kit.editors).toHaveLength(2))
    expect(opened.mode).toBe('comment')
    expect(mounted().document).toMatchObject({ readOnly: true, comments: { canComment: true } })
  })

  it('opens the saved file read-only and tells the person when its permissions cannot be asked', async () => {
    const { editor, kit, permissions, mounted } = setUp()
    permissions.mockImplementation(async () => {
      throw new Error('the page is offline')
    })
    const notices: Array<{ level: string; message: string }> = []
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const opened = await editor
    opened.on('notify', (notice) => notices.push(notice))
    await opened.ready()
    kit.last().edit(' typed')
    await opened.save()
    await vi.waitFor(() => expect(kit.editors).toHaveLength(2))
    expect(opened.mode).toBe('view')
    expect(mounted().document.readOnly).toBe(true)
    expect(notices).toEqual([expect.objectContaining({ level: 'error', message: expect.stringMatching(/read-only/) })])
    errors.mockRestore()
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

describe('KitEmbed 1.11: the shared template gallery in an embed (TH4, TH5)', () => {
  const FORMATS = [
    { id: 'note', extensions: ['note'], role: 'edit', mime: 'text/plain' },
    { id: 'notet', extensions: ['notet'], role: 'edit', instantiatesAs: 'note' },
  ]
  const ENGINE: KitTemplateEngine = {
    forkFile: (bytes) => bytes,
    instantiateFormat: (bytes, _format, params) => ({ bytes: new Uint8Array([...bytes, ...new TextEncoder().encode(' (new)')]), report: JSON.stringify({ format: (JSON.parse(params) as { instantiatesAs: string }).instantiatesAs, lossy: [] }) }),
  }
  const provider = templates({ read: async (id) => (id === 'trip' ? { name: 'Trip.notet', bytes: new TextEncoder().encode('template') } : null) })

  async function galleryMount(options: Partial<EmbedOptions> = {}, kit = fakeKit()) {
    const mountKit = vi.fn(kit.mountKit)
    const files = memoryStorage({ f1: 'hello' })
    const data = watchedData()
    const element = document.body.appendChild(document.createElement('div'))
    const editor = await mountEmbed(element, { kit: KIT, file: { id: 'f1', name: 'Notes.note' }, templates: provider, storage: { ...files.storage, documentData: data.store }, ...options }, { mountKit })
    await editor.ready()
    const mounted = () => mountKit.mock.calls.at(-1)![1] as MountOptions
    // The kit's side of the gallery, as `@kition/sdk/editor` sends it: its host services and `files/openDocument`.
    const hostOf = (options: MountOptions) => ({
      hasService: (service: string) => typeof (options.handlers.services as Record<string, unknown> | undefined)?.[service] === 'function',
      service: async (service: string, params: unknown) => (await (options.handlers.services as unknown as Record<string, (params: unknown) => Promise<unknown>>)[service]!(params)) as never,
      kitFiles: { openDocument: async (source: { bytes: Uint8Array; name: string; mime?: string }) => options.handlers.openDocument!({ ...source, placement: 'tab', gesture: true }) },
    })
    return { kit, mountKit, files, data, editor, mounted, hostOf }
  }

  it('opens a template chosen in the kit\'s gallery as a new, unsaved document in the same editor; its first save makes the file', async () => {
    const { kit, mountKit, files, data, editor, mounted, hostOf } = await galleryMount()
    expect(mounted().handlers.openDocument).toBeTypeOf('function')
    const { opened, result } = await openTemplate(hostOf(mounted()) as never, 'trip', { kit: 'kit.note', formats: FORMATS, engine: ENGINE })
    expect(opened).toBe(true)
    expect(result.name).toBe('Trip.note')
    await vi.waitFor(() => expect(kit.editors).toHaveLength(2))
    expect(kit.editors[0]!.closed).toBe(true)
    expect(mountKit).toHaveBeenCalledTimes(2)
    const fresh = mounted()
    expect(fresh.document).toMatchObject({ path: 'Trip.note', name: 'Trip.note', version: null, unsaved: true })
    expect(fresh.document.template).toBeUndefined()
    expect(new TextDecoder().decode(fresh.document.bytes)).toBe('template (new)')
    expect(editor.mode).toBe('edit')
    // TH8: nothing stored for it before the first save.
    const before = data.calls.length
    kit.last().edit('typed')
    await editor.save()
    expect(files.created).toEqual([{ name: 'Trip.note', text: 'typed' }])
    await vi.waitFor(() => expect(kit.editors).toHaveLength(3))
    expect(data.calls.slice(before)).toEqual(['read new-1', 'commit new-1', 'read new-1'])
    expect(mounted().document).toMatchObject({ name: 'Trip.note', version: 'v1' })
    expect(mounted().document.unsaved).toBeUndefined()
    expect(files.text('f1')).toBe('hello')
  })

  it("a script's document is the one it was opened for: once another opened in the editor, what it queued is refused and it hears nothing", async () => {
    const { kit, editor, mounted, hostOf } = await galleryMount({}, fakeKit('kit.note', ['ai', 'kdm-state', 'model']))
    const typings = { id: 'kit.note', schema: NOTE_SCHEMA }
    const notes = await editor.document(typings)
    const port = editor.modelPort()
    const context = notes.context()
    ;(context.root as unknown as { body: { insert: (at: number, text: string) => void } }).body.insert(0, 'Private notes. ')
    const heard = vi.fn()
    notes.on('changed', heard)
    notes.on('saved', heard)
    await openTemplate(hostOf(mounted()) as never, 'trip', { kit: 'kit.note', formats: FORMATS, engine: ENGINE })
    // Refused though the other document is still opening, and once it is open.
    const early = expect(context.sync()).rejects.toThrow(/no longer open in this editor: Trip\.note is/)
    await vi.waitFor(() => expect(kit.editors).toHaveLength(2))
    await early
    await expect(notes.batch({ ops: [{ op: 'text.insert', target: 'root', field: 'body', index: 0, text: 'x' }] })).rejects.toThrow(/no longer open/)
    await expect(port.model.describe({})).rejects.toThrow(/no longer open/)
    await expect(port.commands()).rejects.toThrow(/no longer open/)
    expect(kit.last().text()).toBe('')
    expect(kit.last().batches).toEqual([])
    kit.last().edit('typed')
    await editor.save()
    expect(heard).not.toHaveBeenCalled()

    // The document open now has its own, from its first save on as before it.
    const trip = await editor.document(typings)
    await vi.waitFor(() => expect(kit.editors).toHaveLength(3))
    await trip.batch({ ops: [{ op: 'text.insert', target: 'root', field: 'body', index: 0, text: 'Day 1: ' }] })
    expect(kit.last().text()).toBe('Day 1: typed')
  })

  it('refuses a document of another format, and one made over edits not saved yet', async () => {
    const { kit, mounted } = await galleryMount()
    const open = mounted().handlers.openDocument!
    await expect(open({ bytes: new Uint8Array(1), name: 'Run.exe', placement: 'tab', gesture: true })).rejects.toMatchObject({ data: { reason: 'not-allowed' } })
    kit.last().edit(' more')
    await expect(open({ bytes: new Uint8Array(1), name: 'Trip.note', placement: 'tab', gesture: true })).rejects.toMatchObject({ data: { reason: 'unsaved-edits' } })
    expect(kit.editors).toHaveLength(1)
  })

  it('offers no gallery opening without the page\'s templates', async () => {
    const kit = fakeKit()
    const mountKit = vi.fn(kit.mountKit)
    await (await mountEmbed(document.body.appendChild(document.createElement('div')), { kit: KIT, file: { id: 'f1', name: 'Notes.note' }, storage: memoryStorage({ f1: 'hello' }).storage }, { mountKit })).ready()
    expect((mountKit.mock.calls[0]![1] as MountOptions).handlers.openDocument).toBeUndefined()
  })
})
