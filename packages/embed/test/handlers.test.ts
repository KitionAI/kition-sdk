import { afterEach, describe, expect, it, vi } from 'vitest'
import { KitRpcError } from '@kition/kit-host'
import { createHandlers, normalizePath, type DocumentFiles } from '../src/handlers'
import { EmbedConflictError } from '../src/errors'
import { memoryDocumentData } from '../src/documentData'
import { kdmStatesOf } from './kdmStatesOf'
import { memoryStorage } from './memoryStorage'

const encode = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer
const decode = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes)

function setUp(overrides: Partial<DocumentFiles> = {}) {
  const files = memoryStorage({ f1: 'hello world' })
  const onSaved = vi.fn()
  const onChanged = vi.fn()
  const version = { current: 'v1' }
  const handlers = createHandlers({ file: { id: 'f1', name: 'Launch.pptx' }, storage: files.storage, documentData: null, readOnly: false, version, onSaved, onChanged, ...overrides })
  return { files, handlers, onSaved, onChanged, version }
}

async function refusal(promise: unknown) {
  const error = await Promise.resolve(promise).then(() => null, (failure: unknown) => failure)
  expect(error).toBeInstanceOf(KitRpcError)
  return (error as KitRpcError).data as { reason: string }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the document as the kit sees it', () => {
  it('is its file name, and reads it whole or in ranges', async () => {
    const { handlers } = setUp()
    const whole = await handlers.read({ path: 'Launch.pptx' })
    expect(decode(whole.bytes)).toBe('hello world')
    expect(whole).toMatchObject({ version: 'v1', size: 11 })
    expect(decode((await handlers.read({ path: './Launch.pptx', offset: 6, length: 5 })).bytes)).toBe('world')
    expect(await handlers.stamp({ path: 'Launch.pptx' })).toEqual({ version: 'v1' })
  })

  it('refuses reads outside the document, and stamps nothing else', async () => {
    const { handlers } = setUp()
    expect((await refusal(handlers.read({ path: 'Other.pptx' }))).reason).toBe('not-allowed')
    expect((await refusal(handlers.read({ path: '../Launch.pptx' }))).reason).toBe('not-allowed')
    expect(await handlers.stamp({ path: 'fonts/a.ttf' })).toEqual({ version: null })
  })

  it('normalizes the paths it compares', () => {
    expect(normalizePath('.\\a\\./b.txt')).toBe('a/b.txt')
    expect(normalizePath('/a//b')).toBe('a/b')
  })
})

describe('saving', () => {
  it('writes over the version it last saw, and reports the new one', async () => {
    const { files, handlers, onSaved, version } = setUp()
    const written = await handlers.write({ path: 'Launch.pptx', bytes: encode('changed'), mode: 'save' })
    expect(written).toEqual({ path: 'Launch.pptx', version: 'v2' })
    expect(files.text('f1')).toBe('changed')
    expect(onSaved).toHaveBeenCalledWith('v2')
    expect(version.current).toBe('v2')
    // The next save is over v2.
    await handlers.write({ path: 'Launch.pptx', bytes: encode('again'), mode: 'save' })
    expect(version.current).toBe('v3')
  })

  it('refuses a save over a file changed elsewhere as a conflict, and keeps the other write', async () => {
    const onConflict = vi.fn()
    const { files, handlers, onSaved } = setUp({ onConflict })
    files.writeElsewhere('f1', 'theirs')
    expect((await refusal(handlers.write({ path: 'Launch.pptx', bytes: encode('mine'), mode: 'save' }))).reason).toBe('conflict')
    expect(files.text('f1')).toBe('theirs')
    expect(onSaved).not.toHaveBeenCalled()
    expect(onConflict).toHaveBeenCalledWith(expect.any(EmbedConflictError))
  })

  it('takes the version the kit names over the one it last saw', async () => {
    const { files, handlers } = setUp()
    files.writeElsewhere('f1', 'theirs')
    await handlers.write({ path: 'Launch.pptx', bytes: encode('mine'), mode: 'save', expected: 'v2' })
    expect(files.text('f1')).toBe('mine')
  })

  /**
   * A storage that commits a write at once but answers it only after `delay` ms, as a server whose
   * response is still on its way: a second write sent in that time over the version the editor
   * last saw is stale.
   */
  function slowAnswers(files: ReturnType<typeof memoryStorage>, delay = 30) {
    const calls: Array<{ text: string; expectedVersion: string | null }> = []
    const write: typeof files.storage.write = async (fileId, bytes, options) => {
      calls.push({ text: new TextDecoder().decode(bytes), expectedVersion: options.expectedVersion })
      const written = await files.storage.write(fileId, bytes, options)
      await new Promise((resolve) => setTimeout(resolve, delay))
      return written
    }
    return { calls, storage: { ...files.storage, write } }
  }

  it('makes a second save wait for the first, over the version the first wrote', async () => {
    const onConflict = vi.fn()
    const files = memoryStorage({ f1: 'hello world' })
    const slow = slowAnswers(files)
    const { handlers } = setUp({ storage: slow.storage, onConflict })
    const [first, second] = await Promise.all([
      handlers.write({ path: 'Launch.pptx', bytes: encode('one'), mode: 'save' }),
      handlers.write({ path: 'Launch.pptx', bytes: encode('two'), mode: 'save' }),
    ])
    expect(first.version).toBe('v2')
    expect(second.version).toBe('v3')
    expect(slow.calls).toEqual([
      { text: 'one', expectedVersion: 'v1' },
      { text: 'two', expectedVersion: 'v2' },
    ])
    expect(files.text('f1')).toBe('two')
    expect(onConflict).not.toHaveBeenCalled()
  })

  it('does not write the same bytes twice in a row: the second save answers the version the first wrote', async () => {
    const onConflict = vi.fn()
    const files = memoryStorage({ f1: 'hello world' })
    const slow = slowAnswers(files)
    const { handlers, onSaved } = setUp({ storage: slow.storage, onConflict })
    const [first, second] = await Promise.all([
      handlers.write({ path: 'Launch.pptx', bytes: encode('same'), mode: 'save' }),
      handlers.write({ path: 'Launch.pptx', bytes: encode('same'), mode: 'save' }),
    ])
    expect(first.version).toBe('v2')
    expect(second.version).toBe('v2')
    expect(slow.calls).toHaveLength(1)
    expect(onSaved).toHaveBeenCalledWith('v2')
    expect(onConflict).not.toHaveBeenCalled()
  })

  it('still refuses the same bytes again as a conflict when the file changed elsewhere in between', async () => {
    const onConflict = vi.fn()
    const { files, handlers } = setUp({ onConflict })
    await handlers.write({ path: 'Launch.pptx', bytes: encode('same'), mode: 'save' })
    files.writeElsewhere('f1', 'theirs')
    expect((await refusal(handlers.write({ path: 'Launch.pptx', bytes: encode('same'), mode: 'save' }))).reason).toBe('conflict')
    expect(files.text('f1')).toBe('theirs')
    expect(onConflict).toHaveBeenCalledWith(expect.any(EmbedConflictError))
  })

  it('refuses a queued save as a conflict when the file changed elsewhere while the first was written', async () => {
    const onConflict = vi.fn()
    const files = memoryStorage({ f1: 'hello world' })
    const slow = slowAnswers(files)
    const { handlers } = setUp({ storage: slow.storage, onConflict })
    const first = handlers.write({ path: 'Launch.pptx', bytes: encode('one'), mode: 'save' })
    const second = handlers.write({ path: 'Launch.pptx', bytes: encode('two'), mode: 'save' })
    // Another person writes after the first save landed, before its answer came back.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(slow.calls).toHaveLength(1)
    files.writeElsewhere('f1', 'theirs')
    expect((await first).version).toBe('v2')
    expect((await refusal(second)).reason).toBe('conflict')
    expect(files.text('f1')).toBe('theirs')
    expect(onConflict).toHaveBeenCalledTimes(1)
  })

  it('keeps saving after a refused save', async () => {
    const { files, handlers, version } = setUp()
    files.writeElsewhere('f1', 'theirs')
    await refusal(handlers.write({ path: 'Launch.pptx', bytes: encode('mine'), mode: 'save' }))
    // The kit reads the file again, then saves over it.
    await handlers.read({ path: 'Launch.pptx' })
    expect(version.current).toBe('v2')
    expect((await handlers.write({ path: 'Launch.pptx', bytes: encode('mine'), mode: 'save' })).version).toBe('v3')
  })

  it('refuses saves when read-only, and saves under another name', async () => {
    expect((await refusal(setUp({ readOnly: true }).handlers.write({ path: 'Launch.pptx', bytes: encode('x'), mode: 'save' }))).reason).toBe('not-allowed')
    expect((await refusal(setUp().handlers.write({ path: 'Copy.pptx', bytes: encode('x'), mode: 'save' }))).reason).toBe('not-allowed')
  })
})

describe('new files', () => {
  it('turns an export or a new file into storage.create, under the path’s file name', async () => {
    const { files, handlers } = setUp({ readOnly: true })
    expect(await handlers.write({ path: 'exports/Launch.pdf', bytes: encode('pdf'), mode: 'export' })).toEqual({ path: 'Launch.pdf', version: '' })
    expect(files.created).toEqual([{ name: 'Launch.pdf', text: 'pdf' }])
  })

  it('makes no file of a read-only document before the person did anything, and names every file as one may be called', async () => {
    let acted = false
    vi.stubGlobal('navigator', { userActivation: { isActive: false, get hasBeenActive() { return acted } } })
    const { files, handlers } = setUp({ readOnly: true })
    const write = (path: string) => handlers.write({ path, bytes: encode('pdf'), mode: 'export' })
    expect((await refusal(write('Launch.pdf'))).reason).toBe('no-gesture')
    expect(files.created).toEqual([])
    // The person clicked Export a while ago: rendering may take longer than a click counts as one.
    acted = true
    await write('exports/Launch.pdf')
    await write('..')
    await write('a\\..\\.htaccess\u0000')
    expect(files.created.map((file) => file.name)).toEqual(['Launch.pdf', 'Untitled', 'htaccess'])
    // An editor's own exports are the person's work already.
    acted = false
    const editor = setUp()
    await editor.handlers.write({ path: 'Launch.pdf', bytes: encode('pdf'), mode: 'export' })
    expect(editor.files.created).toHaveLength(1)
  })

  it('refuses them without storage.create', async () => {
    const { files } = setUp()
    const { create: _create, ...withoutCreate } = files.storage
    const handlers = createHandlers({ file: { id: 'f1', name: 'Launch.pptx' }, storage: withoutCreate, documentData: null, readOnly: false, version: { current: 'v1' }, onSaved: () => undefined, onChanged: () => undefined })
    expect((await refusal(handlers.write({ path: 'Launch.pdf', bytes: encode('pdf'), mode: 'export' }))).reason).toBe('not-allowed')
  })
})

describe('capabilities', () => {
  it('serves no KDM state without a KDM state store, and only the document’s with one', async () => {
    expect(setUp().handlers.kdmStateRead).toBeUndefined()
    expect(setUp().handlers.kdmStateWrite).toBeUndefined()
    expect(setUp().handlers.pick).toBeUndefined()
    expect(setUp().handlers.openAgent).toBeUndefined()

    const documentData = memoryDocumentData()
    const kdmStates = kdmStatesOf(documentData)
    const { handlers } = setUp({ documentData })
    expect(await handlers.kdmStateRead!({ path: 'Launch.pptx' })).toBeNull()
    await handlers.kdmStateWrite!({ path: 'Launch.pptx', snapshot: encode('s'), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(1) })
    expect(await kdmStates.read('f1')).toMatchObject({ fileStamp: 'v1' })
    expect(decode(((await handlers.kdmStateRead!({ path: 'Launch.pptx' })) as { snapshot: ArrayBuffer }).snapshot)).toBe('s')
    expect((await refusal(handlers.kdmStateRead!({ path: 'Other.pptx' }))).reason).toBe('not-allowed')
  })

  it('keeps the KDM state a read-only document’s commenter writes without saving the file, and gives it back (comments-by-hand-1216 shared-2)', async () => {
    const documentData = memoryDocumentData()
    const { handlers, files, onSaved } = setUp({ documentData, readOnly: true })
    await handlers.kdmStateWrite!({ path: 'Launch.pptx', snapshot: encode('comments'), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(24) })
    expect(onSaved).not.toHaveBeenCalled()
    expect(new TextDecoder().decode((await files.storage.read('f1')).bytes)).toBe('hello world')
    const again = setUp({ documentData, readOnly: true })
    expect(decode(((await again.handlers.kdmStateRead!({ path: 'Launch.pptx' })) as { snapshot: ArrayBuffer }).snapshot)).toBe('comments')
  })

  it('commits the comments part with the KDM state, over the version it read, and refuses a commit over another editor’s (document-data-1218 phase 5A)', async () => {
    const documentData = memoryDocumentData()
    const onConflict = vi.fn()
    const comments = { format: 'kition-comments/1' as const, role: 'home' as const, file: { sha256: 'a'.repeat(64) }, threads: [{ id: 'thread:t1', anchor: { page: 'p1' }, resolved: false, comments: [{ id: 'comment:c1', author: 'u1', body: 'Why?' }] }] }
    const { handlers } = setUp({ documentData, onConflict })
    expect(await handlers.kdmStateRead!({ path: 'Launch.pptx' })).toBeNull()
    await handlers.kdmStateWrite!({ path: 'Launch.pptx', snapshot: encode('s'), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(1), comments })
    const stored = await documentData.read('f1', ['kdmState', 'comments'])
    expect(stored.comments).toEqual(comments)
    expect(stored.kdmState).toMatchObject({ fileStamp: 'v1' })
    expect((await handlers.kdmStateRead!({ path: 'Launch.pptx' }))?.comments).toEqual(comments)
    // Another editor commits in between: this one's commit is refused (`conflict`), nothing is
    // merged and the other's data stays (review 2 #6); the page hears it.
    const other = setUp({ documentData })
    await other.handlers.kdmStateRead!({ path: 'Launch.pptx' })
    const theirs = { ...comments, threads: [{ id: 'thread:t2', anchor: { page: 'p2' }, resolved: false, comments: [{ id: 'comment:c2', author: 'u2', body: 'Theirs' }] }] }
    await other.handlers.kdmStateWrite!({ path: 'Launch.pptx', snapshot: encode('other'), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(1), comments: theirs })
    const mine = () => handlers.kdmStateWrite!({ path: 'Launch.pptx', snapshot: encode('mine'), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(1), comments })
    expect((await refusal(mine())).reason).toBe('conflict')
    expect(onConflict).toHaveBeenCalledTimes(1)
    expect(decode((await documentData.read('f1', ['kdmState'])).kdmState!.snapshot)).toBe('other')
    expect((await documentData.read('f1', ['comments'])).comments).toEqual(theirs)
    // Until the editor reads the data again, every commit is refused: none goes over data it has not seen.
    expect((await refusal(mine())).reason).toBe('conflict')
    expect((await documentData.read('f1', ['comments'])).comments).toEqual(theirs)
    // Read again (as the editor does after the refusal), its next commit goes over the version read.
    expect((await handlers.kdmStateRead!({ path: 'Launch.pptx' }))?.comments).toEqual(theirs)
    await handlers.kdmStateWrite!({ path: 'Launch.pptx', snapshot: encode('again'), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(1), comments })
    expect(decode((await documentData.read('f1', ['kdmState'])).kdmState!.snapshot)).toBe('again')
  })

  it('commits the comments alone of a person who may only comment, where they are in no file (issue-embed-comments-alone)', async () => {
    const documentData = memoryDocumentData()
    const commits: Array<{ parts: string[]; fileVersion: string }> = []
    const store = { ...documentData, commit: async (...[fileId, parts, options]: Parameters<typeof documentData.commit>) => (commits.push({ parts: Object.keys(parts), fileVersion: options.fileVersion }), documentData.commit(fileId, parts, options)) }
    const comments = { format: 'kition-comments/1' as const, role: 'home' as const, file: { sha256: 'a'.repeat(64) }, threads: [{ id: 'thread:t1', anchor: { page: 'p1' }, resolved: false, comments: [{ id: 'comment:c1', author: 'u1', body: 'Why?' }] }] }
    const path = 'Launch.pptx'
    const written = (rest: object) => ({ path, snapshot: encode('theirs'), blobs: new ArrayBuffer(0), fileStamp: 'v2', version: new ArrayBuffer(1), ...rest })
    const { handlers } = setUp({ documentData: store, readOnly: true, commentsAlone: async () => true })
    // Nothing is kept yet: the part alone, of the file the commenter read.
    expect(await handlers.kdmStateRead!({ path })).toBeNull()
    await handlers.kdmStateWrite!(written({ comments }))
    expect(await documentData.read('f1', ['kdmState', 'comments'])).toMatchObject({ kdmState: null, comments })
    expect(commits).toEqual([{ parts: ['comments'], fileVersion: 'v2' }])
    // The last one deleted: a part without threads says that none is left, also where the file may have it.
    await handlers.kdmStateWrite!(written({ comments: null }))
    expect((await documentData.read('f1', ['comments'])).comments).toEqual({ ...comments, threads: [] })
    // An editor's KDM state of an older file stays as it is, and of that file.
    const { version } = await documentData.read('f1', [])
    await documentData.commit('f1', { kdmState: { snapshot: encode('kept'), blobs: new ArrayBuffer(0), fileStamp: 'v1' }, comments }, { fileVersion: 'v1', expected: version })
    await handlers.kdmStateRead!({ path })
    await handlers.kdmStateWrite!(written({ comments: { ...comments, threads: [{ ...comments.threads[0]!, resolved: true }] } }))
    const stored = await documentData.read('f1', ['kdmState', 'comments'])
    expect(decode(stored.kdmState!.snapshot)).toBe('kept')
    expect(stored.kdmState!.fileStamp).toBe('v1')
    expect(stored.comments!.threads[0]!.resolved).toBe(true)
    expect(commits.at(-1)).toEqual({ parts: ['comments'], fileVersion: 'v1' })
    // So may the KDM state.
    await handlers.kdmStateWrite!(written({ comments: null }))
    expect((await documentData.read('f1', ['comments'])).comments).toEqual({ ...comments, threads: [] })
    // Without a part nothing would be kept, and the kit hears so.
    const before = commits.length
    await expect(handlers.kdmStateWrite!(written({}))).rejects.toThrow(/gave no comments/)
    expect(commits).toHaveLength(before)
  })

  it('gives the comments part kept alone to the kit, and keeps it when a commit leaves it out (document-data-1218 review fix #7)', async () => {
    const documentData = memoryDocumentData()
    const comments = { format: 'kition-comments/1' as const, role: 'home' as const, file: { sha256: 'a'.repeat(64) }, threads: [{ id: 'thread:t1', anchor: { page: 'p1' }, resolved: false, comments: [{ id: 'comment:c1', author: 'u1', body: 'Why?' }] }] }
    await documentData.commit('f1', { comments }, { fileVersion: 'v1', expected: null })
    const { handlers } = setUp({ documentData })
    expect(await handlers.kdmStateRead!({ path: 'Launch.pptx' })).toEqual({ comments })
    // A commit without a part (the kit made none) leaves the kept one as it is; `null` deletes it.
    await handlers.kdmStateWrite!({ path: 'Launch.pptx', snapshot: encode('s'), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(1) })
    expect((await documentData.read('f1', ['comments'])).comments).toEqual(comments)
    await handlers.kdmStateWrite!({ path: 'Launch.pptx', snapshot: encode('s'), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(1), comments: null })
    expect((await documentData.read('f1', ['comments'])).comments).toBeNull()
  })

  it('answers stored data that does not check as data that cannot be read, and moves its data version only for data that checks (D5)', async () => {
    const comments = { format: 'kition-comments/1' as const, role: 'home' as const, file: { sha256: 'a'.repeat(64) }, threads: [] }
    const state = { snapshot: encode('s'), blobs: new ArrayBuffer(0), fileStamp: 'v1' }
    let stored: Record<string, unknown> = {}
    const documentData = {
      read: async () => ({ kdmState: null, comments: null, ...stored, version: 'd2' }),
      commit: async () => ({ version: 'd3' }),
    } as never
    const bad: Array<Record<string, unknown>> = [
      { kdmState: state, comments: { format: 'other' } },
      { comments: 0 },
      { comments: '' },
      { comments: false },
      { kdmState: { blobs: new ArrayBuffer(0), fileStamp: 'v1' } },
    ]
    for (const answer of bad) {
      stored = answer
      const { handlers, version } = setUp({ documentData }) as ReturnType<typeof setUp> & { version: { data?: string | null } }
      await expect(handlers.kdmStateRead!({ path: 'Launch.pptx' }), JSON.stringify(answer)).rejects.toThrow()
      expect(version.data, JSON.stringify(answer)).toBeUndefined()
    }
    stored = { kdmState: state, comments }
    const { handlers, version } = setUp({ documentData }) as ReturnType<typeof setUp> & { version: { data?: string | null } }
    expect(await handlers.kdmStateRead!({ path: 'Launch.pptx' })).toMatchObject({ fileStamp: 'v1', comments })
    expect(version.data).toBe('d2')
  })

  it('still gives a comments part that checks when the KDM state stored with it cannot be read (D19)', async () => {
    const comments = { format: 'kition-comments/1' as const, role: 'home' as const, file: { sha256: 'a'.repeat(64) }, threads: [] }
    const documentData = {
      read: async () => ({ kdmState: { blobs: new ArrayBuffer(0), fileStamp: 'v1' }, comments, version: 'd2' }),
      commit: async () => ({ version: 'd3' }),
    } as never
    const { handlers } = setUp({ documentData })
    const refused = await Promise.resolve(handlers.kdmStateRead!({ path: 'Launch.pptx' })).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(KitRpcError)
    expect((refused as KitRpcError).data).toEqual({ reason: 'unreadable', comments })
  })

  it('commits before any read only over data the store confirms absent, and nothing after a read that failed (D5)', async () => {
    const comments = { format: 'kition-comments/1' as const, role: 'home' as const, file: { sha256: 'a'.repeat(64) }, threads: [{ id: 'thread:t1', anchor: { page: 'p1' }, resolved: false, comments: [{ id: 'comment:c1', author: 'u1', body: 'Why?' }] }] }
    const write = (handlers: ReturnType<typeof setUp>['handlers']) => handlers.kdmStateWrite!({ path: 'Launch.pptx', snapshot: encode('s'), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(1), comments: null })
    // Comments kept, which this editor never read: knowing their version permits no commit.
    const documentData = memoryDocumentData()
    await documentData.commit('f1', { kdmState: { snapshot: encode('s0'), blobs: new ArrayBuffer(0), fileStamp: 'v1' }, comments }, { fileVersion: 'v1', expected: null })
    const commit = vi.spyOn(documentData, 'commit')
    const { handlers } = setUp({ documentData })
    expect((await refusal(write(handlers))).reason).toBe('unreadable')
    expect((await refusal(write(handlers))).reason).toBe('unreadable')
    expect(commit).not.toHaveBeenCalled()
    expect((await documentData.read('f1', ['comments'])).comments).toEqual(comments)
    // Read, the editor commits over what it read.
    await handlers.kdmStateRead!({ path: 'Launch.pptx' })
    await write(handlers)
    expect((await documentData.read('f1', ['comments'])).comments).toBeNull()

    // A read that failed (a part that does not check) is remembered: no commit goes around it,
    // whatever the store holds by then.
    let stored: Record<string, unknown> = { comments: { format: 'other' } }
    const committed: unknown[] = []
    const failing = {
      read: async () => ({ kdmState: null, comments: null, ...stored, version: 'd2' }),
      commit: async (...args: unknown[]) => (committed.push(args), { version: 'd3' }),
    } as never
    const again = setUp({ documentData: failing })
    await expect(again.handlers.kdmStateRead!({ path: 'Launch.pptx' })).rejects.toThrow()
    stored = {}
    expect((await refusal(write(again.handlers))).reason).toBe('unreadable')
    expect(committed).toEqual([])
    // Nothing kept at all (a new file): the commit goes over that.
    const fresh = memoryDocumentData()
    const { handlers: first } = setUp({ documentData: fresh })
    await write(first)
    expect((await fresh.read('f1', ['kdmState'])).kdmState).toMatchObject({ fileStamp: 'v1' })
  })

  it('reads a KDM state the store gives that is not one as data that cannot be read, never as the comments part alone (D5)', async () => {
    const comments = { format: 'kition-comments/1' as const, role: 'home' as const, file: { sha256: 'a'.repeat(64) }, threads: [] }
    for (const kdmState of [false, {}, { snapshot: 1, blobs: false }, 0, '']) {
      const committed: unknown[] = []
      const documentData = {
        read: async () => ({ kdmState, comments, version: 'd2' }),
        commit: async (...args: unknown[]) => (committed.push(args), { version: 'd3' }),
      } as never
      const { handlers, version } = setUp({ documentData }) as ReturnType<typeof setUp> & { version: { data?: string | null } }
      const refused = await Promise.resolve(handlers.kdmStateRead!({ path: 'Launch.pptx' })).catch((error: unknown) => error)
      expect(refused, JSON.stringify(kdmState)).toBeInstanceOf(KitRpcError)
      expect((refused as KitRpcError).data, JSON.stringify(kdmState)).toEqual({ reason: 'unreadable', comments })
      expect(version.data, JSON.stringify(kdmState)).toBeUndefined()
      expect((await refusal(handlers.kdmStateWrite!({ path: 'Launch.pptx', snapshot: encode('s'), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(1) }))).reason).toBe('unreadable')
      expect(committed).toEqual([])
    }
  })

  it('reports the document’s changes', () => {
    const { handlers, onChanged } = setUp()
    handlers.changed({ dirty: true, revision: 3, title: 'Launch', by: 'agent' })
    expect(onChanged).toHaveBeenCalledWith({ dirty: true, revision: 3, title: 'Launch', by: 'agent' })
  })

  it('does not report a change again that only repeats the last one (a selection, a scroll)', () => {
    const { handlers, onChanged } = setUp({ readOnly: true })
    for (let index = 0; index < 5; index += 1) handlers.changed({ dirty: false, revision: 0, title: 'Launch', by: 'person' })
    expect(onChanged).toHaveBeenCalledTimes(1)
    handlers.changed({ dirty: true, revision: 1, title: 'Launch', by: 'person' })
    handlers.changed({ dirty: false, revision: 1, title: 'Launch', by: 'person' })
    expect(onChanged).toHaveBeenCalledTimes(3)
  })
})

describe('view state (Kit UI protocol section 7n)', () => {
  it('passes through to the storage\'s view-state store by file id, for the document only, and is absent without it', async () => {
    const files = memoryStorage({ f1: 'hello world' })
    expect(setUp().handlers.viewState).toBeUndefined()
    const kept = new Map<string, { state: Record<string, unknown> | null; bytes?: ArrayBuffer }>()
    const storage = { ...files.storage, viewState: { read: async (id: string) => kept.get(id) ?? { state: null }, write: async (id: string, value: { state: Record<string, unknown> | null }) => void kept.set(id, value) } }
    const { handlers } = setUp({ storage })
    expect(handlers.checkpoints).toBeUndefined()
    await handlers.viewState!.write({ path: 'Launch.pptx', state: { slide: 3 } })
    expect(kept.get('f1')).toEqual({ state: { slide: 3 } })
    expect(await handlers.viewState!.read({ path: 'Launch.pptx' })).toEqual({ state: { slide: 3 } })
    expect((await refusal(handlers.viewState!.read({ path: 'Other.pptx' }))).reason).toBe('not-allowed')
  })
})
