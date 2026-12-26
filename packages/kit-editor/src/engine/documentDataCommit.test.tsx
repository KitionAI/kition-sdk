// @vitest-environment jsdom
/**
 * An edit-mode save's document data commit (D11, D18): a commit the host refuses because the data
 * changed elsewhere raises the conflict notice, which the file save does not clear, and each of its
 * choices leads to a commit that succeeds; and a comments part this session did not read is never
 * deleted (`comments: null` is left out of the commit).
 */
import { KitRpcError, unreadableDocumentData, type KitionComments } from '@kition/kit-ui-protocol'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KitHost, KitWrittenKdmState } from './kitHost'
import type { KitModuleManifest } from './kitModule'
import { isFileChangedError, READ_OUT_TRIES, useKitDocument } from './useKitDocument'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const fake = vi.hoisted(() => ({ engines: [] as unknown[], opened: [] as unknown[][] }))
vi.mock('./kitEngine', () => ({
  KitEngine: {
    open: async (...args: unknown[]) => {
      fake.opened.push(args)
      const opened = fake.engines.shift() as { reconcile?: (given: unknown) => void } | undefined
      // With no engine queued the opening fails, as KitEngine.open does: it throws.
      if (!opened) throw new Error('no kit engine opens')
      // The engine takes in the comments part it is given (D19), alone or with the stored state.
      const given = args[4] as { stored?: { comments?: unknown } | null; comments?: unknown } | null
      opened?.reconcile?.(given?.comments ?? given?.stored?.comments ?? null)
      return opened
    },
  },
}))

const encode = (text: string) => new TextEncoder().encode(text)

/**
 * An engine whose every command moves its KDM state's version; its saves carry `comments` (the
 * part its `comment.list` makes: `null` when it has no threads; absent: it makes none). It takes
 * in the comments part it opens with (unless `took.partUnread`), and `comment.delete` deletes its
 * first thread. `took` is what `open` says of the stored data it was given (`storedUnread`,
 * `partUnread`).
 */
function engine(comments?: KitionComments | null, took: { storedUnread?: string; partUnread?: boolean } = {}) {
  let version = 0
  let saved = 0
  let current = comments
  const snapshot = () => ({ revision: version, dirty: version !== saved, width: 1, height: 1, canUndo: false, canRedo: false, inspected: {}, kdmState: new Uint8Array([version]) })
  const kdmState = () => ({ snapshot: encode(`state ${version}`).buffer as ArrayBuffer, blobs: new ArrayBuffer(0), version: new Uint8Array([version]).buffer as ArrayBuffer, ...(current !== undefined ? { comments: current } : {}) })
  const open = {
    info: snapshot(),
    storedUnread: took.storedUnread ?? null,
    partUnread: took.partUnread === true,
    reconcile: (given: unknown) => {
      if (current !== undefined && !took.partUnread && given) current = structuredClone(given) as KitionComments
    },
    threads: () => current?.threads ?? [],
    execute: vi.fn(async (command?: string) => {
      if (command === 'comment.delete' && current) {
        const threads = current.threads.slice(1)
        current = threads.length ? { ...current, threads } : null
      }
      version += 1
      open.info = snapshot()
      return null
    }),
    serialize: vi.fn(async () => ({ bytes: encode('file'), revision: version })),
    saveWithKdmState: vi.fn(async () => ({ bytes: encode('file'), kdmState: kdmState(), revision: version })),
    kdmStateSnapshot: vi.fn(async () => kdmState()),
    markSaved: vi.fn(async (revision: number) => {
      saved = revision
      open.info = snapshot()
    }),
    saveDropped: vi.fn(async () => undefined),
    refreshInfo: vi.fn(async () => undefined),
    liveUpdate: vi.fn(async () => null),
    dispose: vi.fn(),
  }
  fake.engines.push(open)
  return open
}

const part = (threads: unknown[]): KitionComments => ({ format: 'kition-comments/1', role: 'home', file: { sha256: 'a'.repeat(64) }, threads }) as KitionComments
const thread = { id: 'thread:t1', anchor: { page: 'p1' }, resolved: false, comments: [{ id: 'comment:c1', author: 'u1', body: 'Why?' }] }

/**
 * A host that keeps the file under a stamp and the document data under a version, as the gateway
 * does: a commit goes over the version this editor last read, and is refused (`conflict`) when the
 * data moved on since. `stored` is what a read answers; `answer`, when set, answers the read instead.
 */
function storeHost(stored: unknown = null) {
  const data = { version: 1, read: 0, stored, answer: null as null | (() => unknown) }
  const file = { stamp: 'v1', writes: 0 }
  const writes: KitWrittenKdmState[] = []
  const host: KitHost = {
    read: async () => ({ bytes: encode('file').buffer as ArrayBuffer, stamp: file.stamp }),
    stamp: async () => file.stamp,
    write: async () => {
      file.writes += 1
      file.stamp = `saved ${file.writes}`
      return file.stamp
    },
    kdmStateRead: async () => {
      if (data.answer) return data.answer() as never
      data.read = data.version
      return data.stored as never
    },
    kdmStateWrite: async (_path, kdmState) => {
      if (data.read !== data.version) throw new KitRpcError(-32000, 'the document data changed elsewhere since it was read', { reason: 'conflict' })
      writes.push(kdmState)
      data.version += 1
      data.read = data.version
      // A part left out keeps the stored one; `null` deletes it.
      const kept = (data.stored as { comments?: KitionComments } | null)?.comments ?? null
      const comments = 'comments' in kdmState ? (kdmState.comments ?? null) : kept
      data.stored = { snapshot: kdmState.snapshot, blobs: kdmState.blobs, fileStamp: kdmState.fileStamp, comments }
      return null
    },
  }
  return { host, data, file, writes }
}

/**
 * A host that keeps the document data under a version, as an embedding page does: a commit goes
 * over the version this editor last read, and is refused (`conflict`) when the data moved on since.
 */
function versionedHost() {
  const data = { version: 1, read: 0 }
  const writes: KitWrittenKdmState[] = []
  const host: KitHost = {
    read: async () => ({ bytes: encode('file').buffer as ArrayBuffer, stamp: 'v1' }),
    stamp: async () => 'v1',
    write: async () => 'v1',
    kdmStateRead: async () => {
      data.read = data.version
      return null
    },
    kdmStateWrite: async (_path, kdmState) => {
      if (data.read !== data.version) throw new KitRpcError(-32000, 'the document data changed elsewhere since it was read', { reason: 'conflict' })
      writes.push(kdmState)
      data.version += 1
      data.read = data.version
      return null
    },
  }
  return { host, data, writes }
}

const manifest = { kitId: 'kit.test' } as KitModuleManifest
const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  fake.engines.length = 0
  fake.opened.length = 0
})

async function openDocument(host: KitHost, options: { readOnly?: boolean; canComment?: boolean } = {}) {
  const current = {} as { session: ReturnType<typeof useKitDocument<null>> }
  function Probe() {
    current.session = useKitDocument(host, manifest, 'a.md', false, () => null, options)
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  await act(async () => undefined)
  cleanups.push(() => act(() => root.unmount()))
  return current
}

describe('a save whose file was moved or deleted meanwhile', () => {
  /** A host whose saves go over the version the editor holds only, and make a file where there is none only when told to. */
  function placedHost() {
    const store = storeHost()
    const file = { stamp: 'v1' as string | null, writes: [] as Array<string | null | undefined> }
    store.host.stamp = async () => file.stamp
    store.host.write = async (_path, _bytes, expected) => {
      file.writes.push(expected)
      if ((expected ?? null) !== file.stamp) throw new KitRpcError(-32000, 'it changed since it was opened', { reason: 'conflict' })
      return (file.stamp = `saved ${file.writes.length}`)
    }
    return { host: store.host, file }
  }
  const saved = async (current: Awaited<ReturnType<typeof openDocument>>) => {
    let refused: unknown = null
    await act(async () => void (refused = await current.session.save().then(() => null, (error: unknown) => error)))
    return refused
  }

  it('is refused and asks the person, and keeping the edits makes the file anew', async () => {
    engine()
    const { host, file } = placedHost()
    const current = await openDocument(host)
    await act(async () => void (await current.session.run('text.insert', {})))
    file.stamp = null
    const refused = await saved(current)
    expect(isFileChangedError(refused)).toBe(true)
    expect((refused as Error).message).toContain('moved or deleted')
    expect(current.session).toMatchObject({ conflict: true, fileGone: true, dirty: true })
    await act(async () => void (await current.session.keepMine()))
    expect(current.session).toMatchObject({ conflict: false, fileGone: false })
    expect(await saved(current)).toBeNull()
    // Over no version: a file somebody makes there meanwhile is not replaced.
    expect(file.writes).toEqual(['v1', null])
    expect(current.session).toMatchObject({ conflict: false, dirty: false })
    await act(async () => void (await current.session.run('text.insert', {})))
    expect(await saved(current)).toBeNull()
    expect(file.writes.at(-1)).toBe('saved 2')
  })

  it('refuses the save that waited behind it too, and neither makes the file again', async () => {
    engine()
    const { host, file } = placedHost()
    const current = await openDocument(host)
    await act(async () => void (await current.session.run('text.insert', {})))
    file.stamp = null
    let both: PromiseSettledResult<boolean>[] = []
    await act(async () => void (both = await Promise.allSettled([current.session.save({ auto: true }), current.session.save()])))
    expect(both.map((save) => save.status === 'rejected' && isFileChangedError(save.reason))).toEqual([true, true])
    expect(file.writes).toEqual(['v1', 'v1'])
    expect(file.stamp).toBeNull()
    expect(current.session).toMatchObject({ conflict: true, fileGone: true, dirty: true })
  })

  it('asks again when another file came to its place after the choice', async () => {
    engine()
    const { host, file } = placedHost()
    const current = await openDocument(host)
    await act(async () => void (await current.session.run('text.insert', {})))
    file.stamp = null
    await saved(current)
    await act(async () => void (await current.session.keepMine()))
    file.stamp = 'made by another program'
    expect(isFileChangedError(await saved(current))).toBe(true)
    expect(file.writes).toEqual(['v1'])
    expect(current.session).toMatchObject({ conflict: true, fileGone: false })
  })

  it('goes on by itself once the file is back in its place', async () => {
    engine()
    const { host, file } = placedHost()
    const current = await openDocument(host)
    await act(async () => void (await current.session.run('text.insert', {})))
    file.stamp = null
    await saved(current)
    file.stamp = 'v1'
    await act(async () => void (await current.session.checkFile()))
    expect(current.session).toMatchObject({ conflict: false, fileGone: false, dirty: true })
    expect(await saved(current)).toBeNull()
  })

  it('is no moved file when the host cannot tell', async () => {
    engine()
    const { host, file } = placedHost()
    const current = await openDocument(host)
    await act(async () => void (await current.session.run('text.insert', {})))
    file.stamp = null
    host.stamp = async () => {
      throw new Error('no answer')
    }
    expect(await saved(current)).toMatchObject({ data: { reason: 'conflict' } })
    expect(current.session).toMatchObject({ conflict: false, fileGone: false })
  })
})

describe("an edit-mode save whose document data changed elsewhere (D18)", () => {
  it('shows the conflict after the file saved, and keeping the edits commits over the data read again', async () => {
    engine()
    const { host, data, writes } = versionedHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      // Another editor commits first.
      data.version += 1
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => void (await current.session.save()))
      expect(writes).toEqual([])
      expect(current.session.conflict).toBe(true)
      expect(current.session.dataChanged).toBe(true)
      await act(async () => void (await current.session.keepMine()))
      expect(writes).toHaveLength(1)
      expect(current.session.conflict).toBe(false)
      expect(current.session.dataChanged).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })

  it('keeping the edits commits them though another save is under way', async () => {
    engine()
    const { host, data, writes } = versionedHost()
    let release = () => undefined as void
    let writing: Promise<void> | null = null
    host.write = async () => {
      await writing
      return 'v1'
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      data.version += 1
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => void (await current.session.save()))
      expect(current.session.dataChanged).toBe(true)
      writing = new Promise<void>((resolve) => {
        release = resolve
      })
      await act(async () => {
        // An autosave writes the file alone while the person chooses.
        const autosave = current.session.save({ auto: true })
        const kept = current.session.keepMine()
        await new Promise((resolve) => setTimeout(resolve, 5))
        release()
        await Promise.all([autosave, kept])
      })
      expect(writes).toHaveLength(1)
      expect([current.session.conflict, current.session.dataChanged]).toEqual([false, false])
    } finally {
      warn.mockRestore()
    }
  })

  it('reloading reads the current data, so the next save commits', async () => {
    engine()
    engine()
    const { host, data, writes } = versionedHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      data.version += 1
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => void (await current.session.save()))
      expect(current.session.conflict).toBe(true)
      await act(async () => current.session.reopen())
      await act(async () => undefined)
      expect(current.session.conflict).toBe(false)
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => void (await current.session.save()))
      expect(writes).toHaveLength(1)
      expect(current.session.conflict).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('a comments part this session did not read is never deleted (D11)', () => {
  it('leaves `comments: null` out of the commit when the host was not asked for the stored data', async () => {
    engine(null)
    const writes: KitWrittenKdmState[] = []
    const host: KitHost = {
      read: async () => ({ bytes: encode('file').buffer as ArrayBuffer, stamp: 'v1' }),
      stamp: async () => 'v1',
      write: async () => 'v1',
      kdmStateWrite: async (_path, kdmState) => {
        writes.push(kdmState)
        return null
      },
    }
    const current = await openDocument(host)
    await act(async () => void (await current.session.run('text.insert', {})))
    await act(async () => void (await current.session.save()))
    expect(writes).toHaveLength(1)
    expect('comments' in writes[0]!).toBe(false)
  })

  it('deletes a stored part it read and reconciled once the document has no comments left', async () => {
    const seeded = part([thread])
    // An engine that opens with no comments of its own: the stored part brings the thread in.
    const open = engine(null)
    const { host, data, writes } = storeHost({ comments: seeded })
    const current = await openDocument(host)
    // The part went to the engine to reconcile (D19).
    expect((fake.opened[0]![4] as { comments?: unknown }).comments).toEqual(seeded)
    expect(open.threads()).toEqual([thread])
    // The last thread is deleted: the engine's comment.list has none left.
    await act(async () => void (await current.session.run('comment.delete', {})))
    expect(open.threads()).toEqual([])
    await act(async () => void (await current.session.save()))
    expect(writes).toHaveLength(1)
    expect(writes[0]!.comments).toBeNull()
    expect((data.stored as { comments: unknown }).comments).toBeNull()
  })

  it('never replaces or deletes a stored part the engine could not take in (no reconcileComments)', async () => {
    const seeded = part([thread])
    for (const made of [null, part([])]) {
      engine(made, { partUnread: true })
      const { host, data, writes } = storeHost({ comments: seeded })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      try {
        const current = await openDocument(host)
        expect(current.session.dataProblem).toBe('unreadable')
        await act(async () => void (await current.session.run('text.insert', {})))
        await act(async () => void (await current.session.save()))
        expect(writes).toHaveLength(1)
        expect('comments' in writes[0]!).toBe(false)
        expect((data.stored as { comments: unknown }).comments).toEqual(seeded)
      } finally {
        warn.mockRestore()
        while (cleanups.length) cleanups.pop()!()
      }
    }
  })
})

describe('stored data that cannot be read is held on every read (D5, D19)', () => {
  it('reconciles the comments part a failed read still gives, and commits nothing', async () => {
    const seeded = part([thread])
    engine(null)
    const { host, data, writes } = storeHost()
    data.answer = () => {
      throw unreadableDocumentData('the stored KDM state lacks blobs', seeded)
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      expect((fake.opened[0]![4] as { comments?: unknown }).comments).toEqual(seeded)
      expect(current.session.dataProblem).toBe('unreadable')
      await act(async () => void (await current.session.run('text.insert', {})))
      await act(async () => void (await current.session.save()))
      expect(writes).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })

  it('keeping the edits after a data conflict commits nothing over data read again that does not read', async () => {
    const answers: Array<[string, () => unknown, boolean]> = [
      ['a failed read', () => { throw unreadableDocumentData('the stored comments part is not a kition-comments/1 part') }, false],
      ['a state the engine cannot open', () => ({ snapshot: new ArrayBuffer(2), blobs: new ArrayBuffer(0), fileStamp: 'v1', comments: null }), true],
    ]
    for (const [what, answer, scratch] of answers) {
      engine()
      if (scratch) engine(undefined, { storedUnread: 'schema 9 is newer than this engine' })
      const { host, data, writes } = storeHost()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      try {
        const current = await openDocument(host)
        data.version += 1
        await act(async () => void (await current.session.run('comment.add', {})))
        await act(async () => void (await current.session.save()))
        expect(current.session.dataChanged, what).toBe(true)
        data.answer = answer
        await act(async () => void (await current.session.keepMine()))
        expect(writes, what).toEqual([])
        expect(current.session.dataProblem, what).toBe('unreadable')
        expect(current.session.dataChanged, what).toBe(false)
        // Held for the rest of the session: a later save commits nothing either.
        data.answer = null
        await act(async () => void (await current.session.run('comment.add', {})))
        await act(async () => void (await current.session.save()))
        expect(writes, what).toEqual([])
      } finally {
        warn.mockRestore()
        while (cleanups.length) cleanups.pop()!()
      }
    }
  })

  it('keeping the edits after a data conflict does not accept a file changed on disk meanwhile', async () => {
    engine()
    const { host, data, file, writes } = storeHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      data.version += 1
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => void (await current.session.save()))
      expect(current.session.dataChanged).toBe(true)
      const fileWrites = file.writes
      // The file changes elsewhere before the person chooses.
      file.stamp = 'elsewhere'
      await act(async () => void (await current.session.keepMine()))
      expect(file.writes).toBe(fileWrites)
      expect(writes).toEqual([])
      // The file conflict is still there, on its own.
      expect(current.session.conflict).toBe(true)
      expect(current.session.dataChanged).toBe(false)
      await expect(act(async () => void (await current.session.save()))).rejects.toThrow(/changed on disk/)
    } finally {
      warn.mockRestore()
    }
  })

  it('a refused data commit keeps the document from being replaced by a changed file', async () => {
    engine()
    engine()
    const { host, data, file } = storeHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      data.version += 1
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => void (await current.session.save()))
      expect(current.session.dataChanged).toBe(true)
      expect(current.session.dirty).toBe(false)
      const opened = fake.opened.length
      file.stamp = 'elsewhere'
      await act(async () => void (await current.session.checkFile()))
      expect(fake.opened.length).toBe(opened)
      expect(current.session.conflict).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('one permission to commit document data: given only by a completed read (D5, D7, D18)', () => {
  const other = { id: 'thread:t2', anchor: { page: 'p2' }, resolved: false, comments: [{ id: 'comment:c2', author: 'u2', body: 'Elsewhere' }] }

  it('a read again that throws before the engine took the data in leaves the session without permission', async () => {
    const open = engine(null)
    const { host, data, writes } = storeHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      // Another editor commits a thread first: this editor's commit is refused.
      data.version += 1
      data.stored = { comments: part([other]) }
      await act(async () => void (await current.session.run('text.insert', {})))
      await act(async () => void (await current.session.save()))
      expect(current.session.dataChanged).toBe(true)
      // Keeping the edits reads the data again (the host now holds the newer version), then the
      // document's own bytes for the scratch engine cannot be taken.
      open.serialize.mockImplementationOnce(async () => {
        throw new Error('the engine crashed')
      })
      await act(async () => void (await current.session.keepMine().catch(() => undefined)))
      expect(data.read).toBe(data.version)
      expect(current.session.dataProblem).toBe('unreadable')
      // The next save writes the file and commits nothing over the thread it never took in.
      await act(async () => void (await current.session.run('text.insert', {})))
      await act(async () => void (await current.session.save()))
      expect(writes).toEqual([])
      expect((data.stored as { comments: unknown }).comments).toEqual(part([other]))
    } finally {
      warn.mockRestore()
    }
  })

  it("does not run a commenter's pending write while the data is read again", async () => {
    engine(null)
    const { host, data, writes } = storeHost()
    let attempts = 0
    const write = host.kdmStateWrite!
    host.kdmStateWrite = async (...args) => {
      attempts += 1
      return write(...args)
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host, { readOnly: true, canComment: true })
      data.version += 1
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => undefined)
      expect(current.session.dataChanged).toBe(true)
      const tried = attempts
      // The read again waits on the host; meanwhile the commenter comments again.
      let answer!: () => void
      data.answer = () => new Promise<unknown>((resolve) => (answer = () => resolve(null)))
      let keeping!: Promise<void>
      await act(async () => {
        keeping = current.session.keepMine()
        await Promise.resolve()
      })
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => undefined)
      expect(attempts).toBe(tried)
      // The read settles: the person's choice writes the comments, over the data read now.
      data.answer = null
      data.read = data.version
      answer()
      await act(async () => void (await keeping))
      await act(async () => undefined)
      expect(writes.length).toBeGreaterThan(0)
      expect(current.session.dataChanged).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })

  it('a refused commit kept after a changed file still keeps the document from the next file check', async () => {
    engine()
    engine()
    const { host, data, file, writes } = storeHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      const doc = current.session.doc
      data.version += 1
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => void (await current.session.save()))
      expect(current.session.dataChanged).toBe(true)
      file.stamp = 'elsewhere'
      // Keep my edits: the data is read again, the changed file stays a conflict of its own.
      await act(async () => void (await current.session.keepMine()))
      expect(current.session.conflict).toBe(true)
      expect(writes).toEqual([])
      // The next file check does not reopen the document: the edits not kept are still there.
      const opened = fake.opened.length
      await act(async () => void (await current.session.checkFile()))
      expect(fake.opened.length).toBe(opened)
      expect(current.session.doc).toBe(doc)
      expect(current.session.conflict).toBe(true)
      // Keeping them over the changed file, then saving, commits them over the data read again.
      await act(async () => void (await current.session.keepMine()))
      await act(async () => void (await current.session.save()))
      expect(writes).toHaveLength(1)
      expect(current.session.conflict).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })

  it('a reload clears the protection only once it completed', async () => {
    engine()
    const { host, data, file } = storeHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      const doc = current.session.doc
      data.version += 1
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => void (await current.session.save()))
      // The reload fails (no engine opens): the conflict and its protection stay.
      await act(async () => current.session.reopen())
      await act(async () => undefined)
      expect(current.session.doc).toBe(doc)
      expect(current.session.dataChanged).toBe(true)
      file.stamp = 'elsewhere'
      const opened = fake.opened.length
      await act(async () => void (await current.session.checkFile()))
      expect(fake.opened.length).toBe(opened)
      expect(current.session.conflict).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })

  it('a superseded reload that finishes late changes nothing: the reload that completed commits', async () => {
    engine()
    const { host, data, file, writes } = storeHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      // The first reload's engine opens slowly; the second reload starts and completes meanwhile.
      let late!: (engine: unknown) => void
      fake.engines.push(new Promise((resolve) => (late = resolve)))
      engine()
      await act(async () => current.session.reopen())
      await act(async () => undefined)
      await act(async () => current.session.reopen())
      await act(async () => undefined)
      const reloaded = current.session.doc
      expect(fake.opened).toHaveLength(3)
      // The first reload finishes now, with its own engine, and is set aside.
      const stale = engine()
      fake.engines.pop()
      await act(async () => late(stale))
      await act(async () => undefined)
      expect(stale.dispose).toHaveBeenCalled()
      expect(current.session.doc).toBe(reloaded)
      expect(current.session.dataProblem).toBeNull()
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => void (await current.session.save()))
      expect(file.writes).toBe(1)
      expect(writes).toHaveLength(1)
      expect(data.read).toBe(data.version)
    } finally {
      warn.mockRestore()
    }
  })

  it('a superseded reload whose host read answers late does not move the version a commit goes over', async () => {
    engine(null)
    const { host, data, writes } = storeHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      // The first reload's read of the stored data waits on the host.
      let answer!: () => void
      data.answer = () =>
        new Promise<unknown>((resolve) => {
          answer = () => {
            data.read = data.version
            resolve(null)
          }
        })
      engine(null)
      engine(null)
      await act(async () => current.session.reopen())
      await act(async () => undefined)
      data.answer = null
      // The second reload starts; meanwhile another editor commits a thread, then the first read answers.
      await act(async () => current.session.reopen())
      await act(async () => undefined)
      data.version += 1
      data.stored = { comments: part([other]) }
      await act(async () => answer())
      await act(async () => undefined)
      expect(current.session.dataProblem).toBeNull()
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => void (await current.session.save()))
      // The commit goes over the data the document took in: the other editor's thread is kept.
      expect(writes).toHaveLength(1)
      expect((data.stored as { comments: unknown }).comments).toEqual(part([other]))
    } finally {
      warn.mockRestore()
    }
  })

  it('a commit that fails for another reason keeps the document from being replaced by a changed file', async () => {
    engine()
    engine()
    const { host, file, writes } = storeHost()
    const write = host.kdmStateWrite!
    let failing = true
    host.kdmStateWrite = async (...args) => {
      if (failing) throw new Error('the store is not reachable')
      return write(...args)
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host)
      const doc = current.session.doc
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => void (await current.session.save()))
      expect(current.session.dirty).toBe(false)
      expect(current.session.dataProblem).toBe('unkept')
      file.stamp = 'elsewhere'
      await act(async () => void (await current.session.checkFile()))
      expect(current.session.doc).toBe(doc)
      expect(current.session.conflict).toBe(true)
      // Once a commit succeeds, the document follows its file again.
      failing = false
      await act(async () => void (await current.session.keepMine()))
      await act(async () => void (await current.session.save()))
      expect(writes).toHaveLength(1)
      file.stamp = 'elsewhere again'
      await act(async () => void (await current.session.checkFile()))
      expect(current.session.doc).not.toBe(doc)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('document data a commit did not keep is unsaved work', () => {
  /** A document with one comment whose save's commit is answered by `refuse` while it throws. */
  async function commented(refuse: () => void, options: { readOnly?: boolean; canComment?: boolean } = {}) {
    engine()
    const store = storeHost()
    const write = store.host.kdmStateWrite!
    store.host.kdmStateWrite = async (...args) => {
      refuse()
      return write(...args)
    }
    const current = await openDocument(store.host, options)
    await act(async () => void (await current.session.run('comment.add', {})))
    /** Saves, and answers what the save says of the document data. */
    const save = async () => {
      let kept: unknown
      await act(async () => void (kept = await current.session.save()))
      return kept
    }
    return { ...store, current, save }
  }

  it('until a save commits it: the save says so, and saving again tries again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      let failing = true
      const { current, save, writes } = await commented(() => {
        if (failing) throw new Error('the store is not reachable')
      })
      expect(current.session.dataUnkept).toBe(false)
      expect(await save()).toBe(false)
      // The file is saved, and the engine has nothing to write; the comments are nowhere yet.
      expect(current.session.dirty).toBe(false)
      expect(current.session.dataUnkept).toBe(true)
      expect(await save()).toBe(false)
      failing = false
      expect(await save()).toBe(true)
      expect(writes).toHaveLength(1)
      expect(current.session.dataUnkept).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })

  it('until the save that waited behind the one that did not keep it commits it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      let failing = true
      const { current, writes } = await commented(() => {
        if (!failing) return
        failing = false
        throw new Error('the store is not reachable')
      })
      let both: boolean[] = []
      // The first one leaves the file saved: only the comments are left for the second.
      await act(async () => void (both = await Promise.all([current.session.save({ auto: true }), current.session.save()])))
      expect(both).toEqual([false, true])
      expect(writes).toHaveLength(1)
      expect(current.session).toMatchObject({ dirty: false, dataUnkept: false })
    } finally {
      warn.mockRestore()
    }
  })

  it('until the person keeps it over the data that changed elsewhere, or loads that data', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      for (const choice of ['keep', 'load'] as const) {
        const { current, save, data } = await commented(() => undefined)
        data.version += 1
        expect(await save()).toBe(false)
        expect(current.session.dataChanged).toBe(true)
        expect(current.session.dataUnkept).toBe(true)
        engine()
        if (choice === 'keep') await act(async () => void (await current.session.keepMine()))
        else await act(async () => current.session.reopen())
        await act(async () => undefined)
        expect(current.session.dataUnkept).toBe(false)
      }
    } finally {
      warn.mockRestore()
    }
  })

  it("in a commenter's document too", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      let failing = true
      const { current, writes } = await commented(() => {
        if (failing) throw new Error('the store is not reachable')
      }, { readOnly: true, canComment: true })
      await act(async () => undefined)
      expect(current.session.dataUnkept).toBe(true)
      failing = false
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => undefined)
      expect(writes).toHaveLength(1)
      expect(current.session.dataUnkept).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })

  /** The file is changed on disk by another program: whether the document gave way to it by itself. */
  async function followed(current: Awaited<ReturnType<typeof openDocument>>, file: { stamp: string }) {
    file.stamp = 'changed elsewhere'
    await act(async () => void (await current.session.checkFile()))
    await act(async () => undefined)
    return !current.session.conflict
  }

  it('until a save gets it from the engine, for three saves: then no save keeps it, and the document is not replaced by itself', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      for (const recovers of [true, false]) {
        const open = engine()
        const { host, file, writes } = storeHost()
        const saves = open.saveWithKdmState.getMockImplementation()!
        const fails = async () => ({ ...(await open.serialize()), kdmState: null, kdmStateError: 'the history is damaged' }) as never
        open.saveWithKdmState.mockImplementation(fails)
        const current = await openDocument(host)
        await act(async () => void (await current.session.run('comment.add', {})))
        const save = async () => {
          let kept: unknown
          await act(async () => void (kept = await current.session.save()))
          return kept
        }
        for (let tries = 1; tries < READ_OUT_TRIES; tries += 1) {
          expect(await save()).toBe(false)
          expect(current.session.dirty).toBe(false)
          expect(current.session.dataUnkept).toBe(true)
          // The person hears once that it was not kept.
          expect(current.session.dataProblem).toBe('unkept')
        }
        if (recovers) open.saveWithKdmState.mockImplementation(saves)
        for (let more = 0; more < 2; more += 1) {
          expect(await save()).toBe(true)
          expect(current.session.dataUnkept).toBe(false)
        }
        expect(writes).toHaveLength(recovers ? 2 : 0)
        if (!recovers) expect(await followed(current, file)).toBe(false)
      }
    } finally {
      warn.mockRestore()
    }
  })

  it('is no unsaved work once nothing may be committed any more, and the document is not replaced by itself', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const { current, save, data, file } = await commented(() => undefined)
      data.version += 1
      expect(await save()).toBe(false)
      expect(current.session.dataUnkept).toBe(true)
      // The person keeps their edits, and the data read again does not read: it is not written over.
      data.answer = () => {
        throw unreadableDocumentData('the stored comments part is not a kition-comments/1 part')
      }
      await act(async () => void (await current.session.keepMine()))
      expect(current.session.dataProblem).toBe('unreadable')
      expect(current.session.dataUnkept).toBe(false)
      expect(await save()).toBe(true)
      expect(await followed(current, file)).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })

  describe("in a commenter's document, is tried again when", () => {
    it.each([
      { ask: 'a save is asked for', again: async (current: Awaited<ReturnType<typeof openDocument>>) => void expect(await current.session.save()).toBe(true) },
      { ask: 'the page goes away', again: async () => void window.dispatchEvent(new Event('pagehide')) },
    ])('$ask', async ({ again }) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      try {
        let failing = true
        const { current, writes, file } = await commented(() => {
          if (failing) throw new Error('the store is not reachable')
        }, { readOnly: true, canComment: true })
        await act(async () => undefined)
        expect(current.session.dataUnkept).toBe(true)
        expect(await current.session.save()).toBe(false)
        failing = false
        await act(async () => again(current))
        await act(async () => undefined)
        expect(writes).toHaveLength(1)
        expect(current.session.dataUnkept).toBe(false)
        // The document itself stays unwritten: a commenter may not save it.
        expect(file.writes).toBe(0)
        await expect(current.session.save()).rejects.toThrow('read-only')
      } finally {
        warn.mockRestore()
      }
    })
  })

  it("in a commenter's document, until the engine gave it to none of three writes", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const open = engine()
      open.kdmStateSnapshot.mockRejectedValue(new Error('the history is damaged'))
      const current = await openDocument(storeHost().host, { readOnly: true, canComment: true })
      await act(async () => void (await current.session.run('comment.add', {})))
      await act(async () => undefined)
      expect(current.session.dataProblem).toBe('unkept')
      expect(current.session.dataUnkept).toBe(true)
      for (const kept of [false, true]) await act(async () => void expect(await current.session.save()).toBe(kept))
      expect(open.kdmStateSnapshot).toHaveBeenCalledTimes(READ_OUT_TRIES)
      expect(current.session.dataUnkept).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('work done while a changed file opens by itself (checkFile) keeps the document and its permission', () => {
  const other = { id: 'thread:t2', anchor: { page: 'p2' }, resolved: false, comments: [{ id: 'comment:c2', author: 'u2', body: 'Elsewhere' }] }

  /** Opens the document, then its file changes elsewhere and a new engine starts to open, until `finish`. */
  async function follow(options: { readOnly?: boolean; canComment?: boolean } = {}, took: Parameters<typeof engine>[1] = {}) {
    engine(null)
    const store = storeHost()
    const current = await openDocument(store.host, options)
    const doc = current.session.doc
    const next = engine(null, took)
    let opened!: (engine: unknown) => void
    fake.engines[0] = new Promise((resolve) => (opened = resolve))
    store.file.stamp = 'elsewhere'
    store.data.version += 1
    store.data.stored = { comments: part([other]) }
    let checking!: Promise<void>
    const finish = async () => {
      opened(next)
      await act(async () => void (await checking))
      await act(async () => undefined)
    }
    const check = async (wanted?: () => boolean) => {
      await act(async () => void (checking = current.session.checkFile(wanted)))
      // The stored data was read by the opening under way.
      expect(store.data.read).toBe(store.data.version)
    }
    return { ...store, current, doc, next, check, finish }
  }

  it("an editor's edit raises the conflict, and is saved and committed once the person keeps it", async () => {
    const { current, doc, next, check, finish, writes } = await follow()
    await check()
    await act(async () => void (await current.session.run('text.insert', {})))
    await finish()
    expect(current.session.doc).toBe(doc)
    expect(next.dispose).toHaveBeenCalledTimes(1)
    expect(current.session.conflict).toBe(true)
    expect(current.session.dataProblem).toBeNull()
    let refused: unknown
    await act(async () => void (refused = await current.session.save().catch((error: unknown) => error)))
    expect(isFileChangedError(refused)).toBe(true)
    expect(writes).toEqual([])
    await act(async () => void (await current.session.keepMine()))
    await act(async () => void (await current.session.save()))
    expect(writes).toHaveLength(1)
    expect(current.session.conflict).toBe(false)
    expect(current.session.dirty).toBe(false)
  })

  it("stored data that did not read is held: the edit is saved in the file, nothing is committed over the data", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const { current, doc, check, finish, writes, file, data } = await follow({}, { storedUnread: 'a newer kit wrote it' })
      await check()
      await act(async () => void (await current.session.run('text.insert', {})))
      await finish()
      expect(current.session.doc).toBe(doc)
      expect(current.session.dataProblem).toBe('unreadable')
      await act(async () => void (await current.session.keepMine()))
      await act(async () => void (await current.session.save()))
      expect(file.writes).toBe(1)
      expect(writes).toEqual([])
      expect((data.stored as { comments: unknown }).comments).toEqual(part([other]))
    } finally {
      warn.mockRestore()
    }
  })

  it("a commenter's comment is not lost, and not written over data the document never saw before the person chooses", async () => {
    const { current, doc, check, finish, writes } = await follow({ readOnly: true, canComment: true })
    // A read-only document is never dirty, whatever its comments.
    const plain = (doc as unknown as { execute: ReturnType<typeof vi.fn>; info: { dirty: boolean } })
    const execute = plain.execute.getMockImplementation()!
    plain.execute.mockImplementation(async (command: string) => {
      const result = await execute(command)
      plain.info = { ...plain.info, dirty: false }
      return result
    })
    await check()
    await act(async () => void (await current.session.run('comment.add', {})))
    await finish()
    expect(current.session.doc).toBe(doc)
    expect(current.session.conflict).toBe(true)
    await act(async () => void (await current.session.run('comment.add', {})))
    await act(async () => undefined)
    expect(writes).toEqual([])
    // The data is read again for the first choice, on an engine of its own; the changed file stays a
    // choice of its own.
    engine(null)
    await act(async () => void (await current.session.keepMine()))
    await act(async () => void (await current.session.keepMine()))
    await act(async () => undefined)
    expect(writes).toHaveLength(1)
    expect(current.session.conflict).toBe(false)
  })

  it('a check nobody waits for any more leaves the document and its permission as they were', async () => {
    const { current, doc, next, check, finish, writes } = await follow()
    let wanted = true
    await check(() => wanted)
    // The tab goes to the back before the new engine is open.
    wanted = false
    await finish()
    expect(current.session.doc).toBe(doc)
    expect(next.dispose).toHaveBeenCalledTimes(1)
    await act(async () => void (await current.session.run('text.insert', {})))
    await act(async () => void (await current.session.keepMine()))
    await act(async () => void (await current.session.save()))
    expect(writes).toHaveLength(1)
  })
})
