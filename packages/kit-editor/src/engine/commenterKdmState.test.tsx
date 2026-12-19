// @vitest-environment jsdom
/**
 * A commenter's comments are kept without a save (regressions/issue-commenter-comments-lost): a
 * read-only document is never saved, and its comments live in the KDM state, which the frame wrote
 * only with a save of the file. Once a commenter's comment command changed the KDM state, the
 * KDM state alone is written (`host/kdmStateWrite`) under the stamp of the file as it was read, the
 * file is not written, and the next opening gets that KDM state back (UI-R1) with the comments.
 * Nothing changes for a session that may edit, for a viewer, or while the host keeps the KDM state
 * live.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KitHost, KitWrittenKdmState } from './kitHost'
import type { KitModuleManifest, KitModuleKdmState } from './kitModule'
import { kdmStateToOpen } from './kdmState'
import { useKitDocument } from './useKitDocument'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const fake = vi.hoisted(() => ({ engines: [] as unknown[], opened: [] as Array<{ stored: KitModuleKdmState | null } | null> }))
vi.mock('./kitEngine', () => ({
  KitEngine: {
    open: async (...args: unknown[]) => {
      fake.opened.push(args[4] as { stored: KitModuleKdmState | null } | null)
      return fake.engines.shift()
    },
  },
}))

const encode = (text: string) => new TextEncoder().encode(text)
const decode = (bytes: ArrayBuffer | Uint8Array) => new TextDecoder().decode(bytes)

/**
 * An engine whose KDM state holds its comments: each command adds one, moving the KDM state's version
 * (`info.kdmState`); `kdmStateSnapshot` answers the KDM state alone. It starts from a stored KDM state's
 * comments when it opens with one.
 */
function commentEngine(from: string[] = []) {
  const comments = [...from]
  let version = comments.length
  const snapshot = () => ({ revision: version, dirty: false, width: 1, height: 1, canUndo: false, canRedo: false, inspected: {}, kdmState: new Uint8Array([version]) })
  const engine = {
    info: snapshot(),
    execute: vi.fn(async (command: string) => {
      comments.push(command)
      version += 1
      engine.info = snapshot()
      return null
    }),
    kdmStateSnapshot: vi.fn(async () => ({ snapshot: encode(comments.join(',')).buffer as ArrayBuffer, blobs: new ArrayBuffer(0), version: new Uint8Array([version]).buffer as ArrayBuffer })),
    liveUpdate: vi.fn(async () => null),
    dispose: vi.fn(),
  }
  fake.engines.push(engine)
  return { engine, comments }
}

/** A host that keeps KDM states (capability `kdm-state`): it stores each write and gives the last one back. */
function kdmStateHost() {
  const files: string[] = []
  const writes: KitWrittenKdmState[] = []
  const host: KitHost = {
    read: async () => ({ bytes: encode('file').buffer as ArrayBuffer, stamp: 'v1' }),
    stamp: async () => 'v1',
    write: async (_path, bytes) => {
      files.push(decode(bytes))
      return 'v2'
    },
    kdmStateRead: async () => (writes.length ? writes[writes.length - 1] : null),
    kdmStateWrite: async (_path, kdmState) => {
      writes.push(kdmState)
      return null
    },
  }
  return { host, files, writes }
}

const manifest = { kitId: 'kit.test' } as KitModuleManifest
const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  fake.engines.length = 0
  fake.opened.length = 0
})

async function openDocument(host: KitHost, options: { readOnly?: boolean; canComment?: boolean }) {
  const current = {} as { session: ReturnType<typeof useKitDocument<null>> }
  function Probe() {
    current.session = useKitDocument(host, manifest, 'a.kpdf', false, () => null, options)
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  await act(async () => undefined)
  cleanups.push(() => act(() => root.unmount()))
  return current
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)))

describe("a commenter's comments are kept without saving the file (issue-commenter-comments-lost)", () => {
  it('writes the KDM state alone once a comment changed it, and the next opening gets it back', async () => {
    commentEngine()
    const { host, files, writes } = kdmStateHost()
    const current = await openDocument(host, { readOnly: true, canComment: true })
    await act(async () => void (await current.session.run('comment.add', {})))
    await settle()
    expect(files).toEqual([])
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ fileStamp: 'v1' })
    expect(new Uint8Array(writes[0].version)).toEqual(new Uint8Array([1]))
    expect(decode(writes[0].snapshot)).toBe('comment.add')
    // The next comment is written too, after the one before.
    await act(async () => void (await current.session.run('comment.reply', {})))
    await settle()
    expect(writes.map((write) => decode(write.snapshot))).toEqual(['comment.add', 'comment.add,comment.reply'])
    // Opened again: the stored KDM state, with both comments, is what the document opens with.
    const stored = await kdmStateToOpen(host, 'a.kpdf')
    commentEngine(decode((stored as KitModuleKdmState).snapshot).split(','))
    await openDocument(host, { readOnly: true, canComment: true })
    expect(decode(fake.opened[fake.opened.length - 1]!.stored!.snapshot)).toBe('comment.add,comment.reply')
    // Nothing new: nothing written on opening.
    await settle()
    expect(writes).toHaveLength(2)
  })

  it('keeps its own record of the version written when the host takes the buffers (the frame transfers them)', async () => {
    commentEngine()
    const { host, writes } = kdmStateHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      // As the frame's `host/kdmStateWrite` does: the buffers are transferred, so they are detached here.
      const transferring: KitHost = { ...host, kdmStateWrite: async (path, kdmState) => host.kdmStateWrite!(path, structuredClone(kdmState, { transfer: [kdmState.snapshot, kdmState.blobs, kdmState.version] })) }
      const current = await openDocument(transferring, { readOnly: true, canComment: true })
      await act(async () => void (await current.session.run('comment.add', {})))
      await settle()
      expect(writes.map((write) => decode(write.snapshot))).toEqual(['comment.add'])
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('tells the engine the file is unchanged since the KDM state was stored, so it keeps the KDM state\'s comments', async () => {
    commentEngine()
    const { host } = kdmStateHost()
    const current = await openDocument(host, { readOnly: true, canComment: true })
    await act(async () => void (await current.session.run('comment.add', {})))
    await settle()
    // The file is still at the stamp the KDM state was written under: the stored comments are the document's.
    commentEngine(['comment.add'])
    await openDocument(host, { readOnly: true, canComment: true })
    expect(fake.opened[fake.opened.length - 1]!.stored!.fileUnchanged).toBe(true)
    // The file changed since (saved elsewhere): the file wins in what its format holds.
    commentEngine(['comment.add'])
    await openDocument({ ...host, read: async () => ({ bytes: encode('other').buffer as ArrayBuffer, stamp: 'v3' }) }, { readOnly: true, canComment: true })
    expect(fake.opened[fake.opened.length - 1]!.stored!.fileUnchanged).toBe(false)
  })

  it('writes nothing for a session that may edit, for a viewer, or a host that keeps no KDM state', async () => {
    for (const options of [{}, { readOnly: true }]) {
      commentEngine()
      const { host, writes } = kdmStateHost()
      const current = await openDocument(host, options)
      await act(async () => void (await current.session.run('comment.add', {})))
      await settle()
      expect(writes, JSON.stringify(options)).toEqual([])
    }
    const { engine } = commentEngine()
    const { host } = kdmStateHost()
    const { kdmStateRead: _read, kdmStateWrite: _write, ...plain } = host
    const current = await openDocument(plain, { readOnly: true, canComment: true })
    await act(async () => void (await current.session.run('comment.add', {})))
    await settle()
    expect(engine.kdmStateSnapshot).not.toHaveBeenCalled()
  })

  it('leaves the KDM state to a host that keeps it live', async () => {
    commentEngine()
    const { host, writes } = kdmStateHost()
    const current = await openDocument(host, { readOnly: true, canComment: true })
    await act(async () => void (await current.session.kdmState.liveUpdate({ method: 'liveStart', seq: 0 })))
    await act(async () => void (await current.session.run('comment.add', {})))
    await settle()
    expect(writes).toEqual([])
  })
})
