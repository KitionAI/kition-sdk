// @vitest-environment jsdom
/**
 * `KitEmbed 1.1`: the storage's `info`, `blob`, and `lend`; the identity's `users` and
 * `permissions`; the `ui` option; the `comments`, `draft`, `action`, and `customize` events; and
 * `editor.document()`. Every addition is optional: `mount.test.ts` keeps covering `KitEmbed 1.0`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MountOptions } from '@kition/kit-host'
import { encodeBlobSection, decodeBlobSection } from '@kition/sync'
import { KitRpcError } from '@kition/kit-host'
import { blobBackedDocumentData } from '../src/blobs'
import { createHandlers } from '../src/handlers'
import { supports } from '../../script/src/capabilities'
import { EMBED_CAPABILITY_SETS, lendLocation, mountEmbed } from '../src/mount'
import { memoryDocumentData } from '../src/documentData'
import { kdmStatesOf } from './kdmStatesOf'
import type { BlobStore, EmbedCommentThread, EmbedOptions, IdentityProvider } from '../src/types'
import { kitUiConfig, strictestMode } from '../src/ui'
import { fakeKit, NOTE_SCHEMA } from './fakeKit'
import { memoryStorage } from './memoryStorage'

const KIT = { id: 'kit.note', url: 'https://kits.example.com/note-ui/' }

function setUp(overrides: Partial<EmbedOptions> = {}, kit = fakeKit()) {
  const element = document.createElement('div')
  document.body.append(element)
  const files = memoryStorage({ f1: 'hello' })
  const options: EmbedOptions = { kit: KIT, file: { id: 'f1', name: 'Notes.note' }, storage: files.storage, ...overrides }
  const mountKit = vi.fn(kit.mountKit)
  const editor = mountEmbed(element, options, { mountKit })
  return { element, files, kit, mountKit, editor, mounted: () => mountKit.mock.calls.at(-1)![1] as MountOptions }
}

/** A blob section's entries as text, comparable across realms (jsdom's `Uint8Array` is not Node's). */
const section = (bytes: ArrayBuffer) => decodeBlobSection(new Uint8Array(bytes)).map((entry) => ({ hash: entry.hash, text: new TextDecoder().decode(entry.data) }))

async function sha256(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer as ArrayBuffer)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function memoryBlobs() {
  const blobs = new Map<string, Uint8Array>()
  const store: BlobStore & { writes: string[] } = {
    writes: [],
    read: async (hash) => blobs.get(hash)?.slice() ?? null,
    write: async (hash, bytes) => {
      store.writes.push(hash)
      blobs.set(hash, bytes.slice())
    },
  }
  return { store, blobs }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('KitEmbed 1.1', () => {
  it('advertises KitEmbed 1.3, which still satisfies KitEmbed 1.1 and 1.0', async () => {
    const { editor, mounted } = setUp()
    await (await editor).ready()
    expect(EMBED_CAPABILITY_SETS).toContain('KitEmbed 1.3')
    expect(supports('KitEmbed 1.1', EMBED_CAPABILITY_SETS)).toBe(true)
    expect(mounted().capabilitySets).toEqual(['KitModel 1.1', 'KitObjectModel 1.0', 'KitEmbed 1.3'])
    // No identity and no `ui`: nothing of 1.1 reaches the kit.
    expect(mounted().document.comments).toBeUndefined()
    expect(mounted().document.lend).toBeUndefined()
    expect(mounted().ui).toBeUndefined()
    expect(mounted().handlers.customize).toBeUndefined()
    expect((await editor).mode).toBe('edit')
  })

  it('names the file and answers its stamps from storage.info', async () => {
    const files = memoryStorage({ f1: 'hello' })
    const { stamp: _stamp, ...withoutStamp } = files.storage
    const info = vi.fn(async (fileId: string) => (files.files.has(fileId) ? { name: 'From info.note', version: `v${files.files.get(fileId)!.version}`, size: 5, mime: 'text/plain' } : null))
    const { editor, mounted } = setUp({ file: { id: 'f1' }, storage: { ...withoutStamp, info } })
    await (await editor).ready()
    expect(mounted().document).toMatchObject({ path: 'From info.note', name: 'From info.note', version: 'v1' })
    expect(await mounted().handlers.stamp({ path: 'From info.note' })).toEqual({ version: 'v1' })
    expect(await mounted().handlers.stamp({ path: 'Other.note' })).toEqual({ version: null })
  })

  it('refuses a file it cannot name and a storage it cannot stamp with', async () => {
    const { stamp: _stamp, ...withoutStamp } = memoryStorage().storage
    await expect(setUp({ file: { id: 'f1' } }).editor).rejects.toThrow(/name/)
    await expect(setUp({ storage: withoutStamp }).editor).rejects.toThrow(/stamp or info/)
    const gone = setUp({ file: { id: 'f9' }, storage: { ...memoryStorage().storage, info: async () => null } })
    await expect((await gone.editor).ready()).rejects.toThrow(/no file f9/)
  })

  it('opens for comments only when the identity permits no more, and tells the kit who comments', async () => {
    const permissions = vi.fn(async () => ({ mode: 'comment' as const }))
    const identity: IdentityProvider = { user: () => ({ id: 'u1', name: 'Ann' }), permissions }
    const { editor: pending, mounted, kit, files } = setUp({ identity })
    const editor = await pending
    await editor.ready()
    expect(permissions).toHaveBeenCalledWith('f1')
    expect(editor.mode).toBe('comment')
    expect(mounted().document.readOnly).toBe(true)
    expect(mounted().document.comments).toEqual({ me: 'u1', name: 'Ann', canComment: true })
    // A commenter's kit takes comments, never content, and nothing is saved.
    expect(() => kit.last().edit('x')).toThrow(/read-only/)
    kit.last().comment('Looks good')
    await expect(Promise.resolve().then(() => mounted().handlers.write({ path: 'Notes.note', bytes: new ArrayBuffer(1), mode: 'save' }))).rejects.toMatchObject({ data: { reason: 'not-allowed' } })
    expect(files.text('f1')).toBe('hello')
  })

  it('applies the stricter of the permissions option and the identity', async () => {
    expect(strictestMode()).toBe('edit')
    expect(strictestMode('edit', 'comment')).toBe('comment')
    expect(strictestMode('comment', 'view', 'edit')).toBe('view')
    expect(strictestMode(null, undefined, 'comment')).toBe('comment')
    const viewing = setUp({ permissions: { mode: 'view' }, identity: { permissions: () => ({ mode: 'edit' }) } })
    await (await viewing.editor).ready()
    expect((await viewing.editor).mode).toBe('view')
    expect(viewing.mounted().document.comments).toMatchObject({ me: null, canComment: false })
  })

  it('maps the ui option to the kit’s UI configuration, keeps only the panels named, and replaces it on configure', async () => {
    const kit = fakeKit()
    const { editor: pending, mounted } = setUp(
      { ui: { hide: ['menu:Help'], disable: ['action:save'], add: [{ id: 'submit', place: 'action', label: { 'en-US': 'Submit' } }], toolbar: 'none', panels: ['comments'] } },
      kit,
    )
    const editor = await pending
    await editor.ready()
    expect(mounted().ui).toEqual({ hide: ['menu:Help', 'tab:*'], disable: ['action:save'], add: [{ id: 'submit', place: 'action', label: { 'en-US': 'Submit' } }] })
    const connection = kit.last().connection
    expect(connection.configure).toBeDefined()
    // `panels` hides the others once the kit lists its elements.
    const configure = vi.spyOn(connection, 'configure')
    vi.spyOn(connection, 'elements').mockResolvedValue([
      { id: 'panel:comments', kind: 'panel', label: 'Comments', parent: null, hidden: false, disabled: false },
      { id: 'panel:layers', kind: 'panel', label: 'Layers', parent: null, hidden: false, disabled: false },
      { id: 'tab:home', kind: 'tab', label: 'Home', parent: null, hidden: false, disabled: false },
    ])
    editor.configure({ panels: ['comments'] })
    await vi.waitFor(() => expect(configure).toHaveBeenLastCalledWith({ hide: ['panel:layers'] }))
    editor.configure({})
    await vi.waitFor(() => expect(configure).toHaveBeenLastCalledWith({}))
    expect(kitUiConfig(undefined, null, null)).toBeUndefined()
    expect(kitUiConfig({ personal: { hide: ['menu:Filter'] } }, null, null)).toEqual({ personal: { hide: ['menu:Filter'] } })
  })

  it('hides every panel at initialization with an empty allowlist (EM33)', () => {
    expect(kitUiConfig({ panels: [] }, null, null)).toEqual({ hide: ['panel:*'] })
  })

  it('passes the display modes through to the kit', () => {
    expect(kitUiConfig({ modes: { allowed: ['menus', 'classic'], default: 'menus' } }, null, null)).toEqual({ modes: { allowed: ['menus', 'classic'], default: 'menus' } })
  })

  it('passes the person’s own hides to the page, and back to the kit when it opens again', async () => {
    const customize = vi.fn()
    const { editor: pending, mounted } = setUp({ ui: { customize, personal: { hide: ['menu:Old'] } } })
    const editor = await pending
    await editor.ready()
    expect(mounted().ui).toEqual({ personal: { hide: ['menu:Old'] } })
    const heard: unknown[] = []
    editor.on('customize', (value) => heard.push(value))
    await mounted().handlers.customize!({ personal: { hide: ['menu:Filter/Video'] } })
    expect(customize).toHaveBeenCalledWith({ hide: ['menu:Filter/Video'] })
    expect(heard).toEqual([{ hide: ['menu:Filter/Video'] }])
    expect(kitUiConfig({ customize, personal: { hide: ['menu:Old'] } }, null, { hide: ['menu:Filter/Video'] })).toEqual({ personal: { hide: ['menu:Filter/Video'] } })
  })

  it('passes the layout, the menu names and a person’s whole choice through unread, and answers the places', async () => {
    const chosen = { hide: ['menu:Old'], layout: { quick: ['command:x', 'later:thing'] }, mode: 'menus' as const }
    const ui = { layout: { 'menu:Insert': ['command:table.insert', '*'] }, menuLabels: { 'menu:Tickets': { 'en-US': 'Tickets' } }, personal: chosen }
    expect(kitUiConfig(ui, null, null)).toEqual(ui)
    const customize = vi.fn()
    const kit = fakeKit()
    const { editor: pending, mounted } = setUp({ ui: { customize } }, kit)
    const editor = await pending
    await editor.ready()
    await mounted().handlers.customize!({ personal: chosen })
    expect(customize).toHaveBeenCalledWith(chosen)
    const configure = vi.spyOn(kit.last().connection, 'configure')
    editor.configure({ customize, layout: ui.layout })
    await vi.waitFor(() => expect(configure).toHaveBeenLastCalledWith({ layout: ui.layout, personal: chosen }))
    const places = { modes: ['menus' as const], places: [{ id: 'quick', label: 'Quick access', arrangeable: true, defaults: [], shown: ['command:x'] }] }
    kit.last().connection.places = async () => places
    expect(await editor.places()).toEqual(places)
  })

  it('reports the kit’s drafts and the page’s buttons as events', async () => {
    const { editor: pending, mounted } = setUp()
    const editor = await pending
    await editor.ready()
    const drafts: unknown[] = []
    const actions: unknown[] = []
    editor.on('draft', (info) => drafts.push(info))
    editor.on('action', (action) => actions.push(action))
    mounted().handlers.draftChanged!({ state: 'ready', revision: 3, version: 'v3' })
    mounted().handlers.action!({ id: 'submit', document: { path: 'Notes.note', dirty: true, revision: 2 } })
    expect(drafts).toEqual([{ state: 'ready', revision: 3, version: 'v3' }])
    expect(actions).toEqual([{ id: 'submit', document: { path: 'Notes.note', dirty: true, revision: 2 } }])
  })

  it('lends the kit the files its document links from the storage’s URL', async () => {
    const lend = vi.fn(async () => 'https://files.example.com/docs/f1?token=x')
    const { editor, mounted } = setUp({ storage: { ...memoryStorage({ f1: 'x' }).storage, lend } })
    await (await editor).ready()
    expect(lend).toHaveBeenCalledWith('f1')
    expect(mounted().document.lend).toEqual({ root: 'https://files.example.com/docs/f1/', folder: '' })
    expect(lendLocation(null)).toBeUndefined()
    expect(lendLocation('/media/', 'https://app.example.com/page')).toEqual({ root: 'https://app.example.com/media/', folder: '' })
    expect(() => lendLocation('file:///etc/')).toThrow(/http/)
  })

  it('keeps the KDM state’s blobs in the blob store, and the stored KDM state only names them', async () => {
    const { store, blobs } = memoryBlobs()
    const data = memoryDocumentData()
    const kdmStates = kdmStatesOf(data)
    const backed = kdmStatesOf(blobBackedDocumentData(data, store))
    const picture = new TextEncoder().encode('a picture')
    const hash = await sha256(picture)
    const encoded = encodeBlobSection([{ hash, data: picture }])
    const kdmState = { snapshot: new Uint8Array([1, 2, 3]).buffer as ArrayBuffer, blobs: encoded.slice().buffer as ArrayBuffer, fileStamp: 'v2' }
    await backed.write('f1', kdmState)
    await backed.write('f1', kdmState)
    expect(store.writes).toEqual([hash])
    const stored = await kdmStates.read('f1')
    expect(section(stored!.blobs)).toEqual([{ hash, text: '' }])
    const read = await backed.read('f1')
    expect(section(read!.blobs)).toEqual([{ hash, text: 'a picture' }])
    expect(read!.fileStamp).toBe('v2')
    // A blob the store lost, or answers with other bytes, is left out rather than handed over wrong.
    blobs.set(hash, new TextEncoder().encode('tampered'))
    const fresh = kdmStatesOf(blobBackedDocumentData(data, store))
    expect(section((await fresh.read('f1'))!.blobs)).toEqual([])
    // On a page without HTTPS too, which has no Web Crypto to check with.
    vi.stubGlobal('crypto', {})
    try {
      expect(section((await kdmStatesOf(blobBackedDocumentData(data, store)).read('f1'))!.blobs)).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
    // A KDM state stored before the blob store (its blobs inside) reads as it was.
    await kdmStates.write('f2', kdmState)
    expect(await fresh.read('f2')).toEqual(kdmState)
  })

  it('serves an editor’s KDM state through the blob store', async () => {
    const { store } = memoryBlobs()
    const data = memoryDocumentData()
    const kdmStates = kdmStatesOf(data)
    const { editor, mounted } = setUp({ storage: { ...memoryStorage({ f1: 'x' }).storage, documentData: data, blob: store } })
    await (await editor).ready()
    const picture = new TextEncoder().encode('media')
    const hash = await sha256(picture)
    await mounted().handlers.kdmStateWrite!({ path: 'Notes.note', snapshot: new ArrayBuffer(4), blobs: encodeBlobSection([{ hash, data: picture }]).slice().buffer as ArrayBuffer, fileStamp: 'v1', version: new ArrayBuffer(1) })
    expect(store.writes).toEqual([hash])
    expect(section((await kdmStates.read('f1'))!.blobs)).toEqual([{ hash, text: '' }])
    const read = await mounted().handlers.kdmStateRead!({ path: 'Notes.note' })
    expect(section((read as { blobs: ArrayBuffer }).blobs)).toEqual([{ hash, text: 'media' }])
  })

  it('answers a KDM state that lacks a blob as stored data that cannot be read, so the editor commits nothing over it (D5)', async () => {
    const { store, blobs } = memoryBlobs()
    const data = memoryDocumentData()
    const kdmStates = kdmStatesOf(data)
    const { editor, mounted } = setUp({ storage: { ...memoryStorage({ f1: 'x' }).storage, documentData: data, blob: store } })
    await (await editor).ready()
    const picture = new TextEncoder().encode('media')
    const hash = await sha256(picture)
    await mounted().handlers.kdmStateWrite!({ path: 'Notes.note', snapshot: new ArrayBuffer(4), blobs: encodeBlobSection([{ hash, data: picture }]).slice().buffer as ArrayBuffer, fileStamp: 'v1', version: new ArrayBuffer(1) })
    blobs.delete(hash)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await expect(mounted().handlers.kdmStateRead!({ path: 'Notes.note' })).rejects.toThrow(/lacks blobs/)
    } finally {
      warn.mockRestore()
    }
    // The stored KDM state still names the blob.
    expect(section((await kdmStates.read('f1'))!.blobs)).toEqual([{ hash, text: '' }])
  })

  it('still gives a comments part that checks when the blob section does not decode or the blob store fails (D19)', async () => {
    const comments = { format: 'kition-comments/1' as const, role: 'home' as const, file: { sha256: 'a'.repeat(64) }, threads: [{ id: 'thread:t1', anchor: { page: 'p1' }, resolved: false, comments: [{ id: 'comment:c1', author: 'u1', body: 'Why?' }] }] }
    const hash = await sha256(new TextEncoder().encode('media'))
    const cases: Array<[string, Uint8Array, BlobStore]> = [
      ['a blob section of one byte', new Uint8Array([7]), memoryBlobs().store],
      ['a blob store that throws', encodeBlobSection([{ hash, data: new Uint8Array() }]), { read: async () => { throw new Error('the blob store is down') }, write: async () => undefined }],
    ]
    for (const [what, section, store] of cases) {
      const data = memoryDocumentData()
      await data.commit('f1', { kdmState: { snapshot: new ArrayBuffer(4), blobs: section.slice().buffer as ArrayBuffer, fileStamp: 'v1' }, comments }, { fileVersion: 'v1', expected: null })
      const commit = vi.spyOn(data, 'commit')
      const handlers = createHandlers({ file: { id: 'f1', name: 'Notes.note' }, storage: memoryStorage({ f1: 'x' }).storage, documentData: blobBackedDocumentData(data, store), readOnly: false, version: { current: 'v1' }, onSaved: () => undefined, onChanged: () => undefined })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      try {
        const refused = await Promise.resolve(handlers.kdmStateRead!({ path: 'Notes.note' })).catch((error: unknown) => error)
        expect(refused, what).toBeInstanceOf(KitRpcError)
        expect((refused as KitRpcError).data, what).toEqual({ reason: 'unreadable', comments })
        // The state is held: nothing is committed over it.
        await expect(handlers.kdmStateWrite!({ path: 'Notes.note', snapshot: new ArrayBuffer(4), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(1), comments: null }), what).rejects.toMatchObject({ data: { reason: 'unreadable' } })
        expect(commit, what).not.toHaveBeenCalled()
      } finally {
        warn.mockRestore()
      }
    }
  })

  it('reports the comment threads with their authors as the page names them', async () => {
    const users = vi.fn(async (ids: string[]) => ids.filter((id) => id === 'u1').map((id) => ({ id, name: 'Ann Lee', avatar: 'https://example.com/ann.png' })))
    const { editor: pending, kit } = setUp({ storage: { ...memoryStorage({ f1: 'hello' }).storage, documentData: memoryDocumentData() }, identity: { user: () => ({ id: 'u1', name: 'Ann' }), users } })
    const editor = await pending
    await editor.ready()
    const heard: EmbedCommentThread[][] = []
    editor.on('comments', (threads) => heard.push(threads))
    await vi.waitFor(() => expect(heard).toEqual([[]]))
    kit.last().comment('First')
    kit.last().edit(' more text')
    await vi.waitFor(() => expect(heard).toHaveLength(2))
    const [thread] = heard[1]
    expect(thread).toMatchObject({ resolved: false, anchor: { ids: [expect.any(String)] } })
    expect(thread.comments).toEqual([{ id: expect.any(String), author: 'u1', name: 'Ann', body: 'First', created: new Date(0).toISOString(), user: { id: 'u1', name: 'Ann Lee', avatar: 'https://example.com/ann.png' } }])
    // A content edit leaves the threads as they were: no new event.
    kit.last().edit('!')
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(heard).toHaveLength(2)
    // A later listener hears the threads as they are.
    const late: EmbedCommentThread[][] = []
    editor.on('comments', (threads) => late.push(threads))
    await vi.waitFor(() => expect(late).toHaveLength(1))
    expect(late[0]).toEqual(heard[1])
    expect(users).toHaveBeenCalledTimes(1)
  })

  it('opens the document as @kition/script’s object model in one call', async () => {
    const { editor: pending } = setUp({}, fakeKit('kit.note', ['ai', 'model']))
    const editor = await pending
    await editor.ready()
    const doc = await editor.document({ id: 'kit.note', schema: NOTE_SCHEMA })
    const text = await doc.run(async (context) => {
      const root = context.root as unknown as { body: { insert: (index: number, text: string) => void; toString: () => string } }
      context.root.load(['body'])
      await context.sync()
      root.body.insert(0, '>> ')
      context.root.load(['body'])
      await context.sync()
      return root.body.toString()
    })
    expect(text.startsWith('>> ')).toBe(true)
    doc.close()
    await expect(editor.document({ id: 'kit.slide', schema: {} })).rejects.toThrow(/kit\.slide/)
  })
})
