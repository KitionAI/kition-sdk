// @vitest-environment jsdom
/**
 * A stored KDM state the host cannot read is never written over, and the person is told
 * (regressions/issue-unreadable-kdm-state, document-data-1218 phase 0 S1). A failed
 * `host/kdmStateRead` used to count as "nothing stored", so the next save, or a commenter's next
 * comment, wrote a new KDM state over the only copy of the comments of a format without comments or
 * of a commenter (UI-R7). Now the document opens from its file all the same, no KDM state is written
 * for the rest of the session (the file still saves), and `dataProblem` is `unreadable`, which the
 * editor tells the person once (UI-R1).
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KitHost, KitWrittenKdmState } from './kitHost'
import type { KitModuleManifest, KitModuleKdmState } from './kitModule'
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

/** An engine whose every command moves its KDM state's version; it saves its file and takes its KDM state on request. */
function engine(opened: { storedUnread?: string; partOwed?: boolean } = {}) {
  let version = 0
  const snapshot = () => ({ revision: version, dirty: version > 0, width: 1, height: 1, canUndo: false, canRedo: false, inspected: {}, kdmState: new Uint8Array([version]) })
  const kdmState = () => ({ snapshot: encode(`state ${version}`).buffer as ArrayBuffer, blobs: new ArrayBuffer(0), version: new Uint8Array([version]).buffer as ArrayBuffer })
  const open = {
    info: snapshot(),
    execute: vi.fn(async () => {
      version += 1
      open.info = snapshot()
      return null
    }),
    serialize: vi.fn(async () => ({ bytes: encode('file'), revision: version })),
    saveWithKdmState: vi.fn(async () => ({ bytes: encode('file'), kdmState: kdmState(), revision: version })),
    kdmStateSnapshot: vi.fn(async () => kdmState()),
    markSaved: vi.fn(async () => undefined),
    liveUpdate: vi.fn(async () => null),
    dispose: vi.fn(),
    ...opened,
  }
  fake.engines.push(open)
  return open
}

/** A host that keeps a KDM state it cannot read: `kdmStateRead` fails; every write is recorded. */
function unreadableHost() {
  const files: Uint8Array[] = []
  const writes: KitWrittenKdmState[] = []
  const host: KitHost = {
    read: async () => ({ bytes: encode('file').buffer as ArrayBuffer, stamp: 'v1' }),
    stamp: async () => 'v1',
    write: async (_path, bytes) => {
      files.push(bytes)
      return 'v1'
    },
    kdmStateRead: async () => {
      throw new Error('DOCUMENT_STORE_DAMAGED: state.bin does not read')
    },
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
    current.session = useKitDocument(host, manifest, 'a.md', false, () => null, options)
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  await act(async () => undefined)
  cleanups.push(() => act(() => root.unmount()))
  return current
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)))

describe('a stored KDM state the host cannot read is not overwritten, and the person is told (issue-unreadable-kdm-state)', () => {
  it('opens from the file, saves the file alone, and says the data is unreadable', async () => {
    const open = engine()
    const { host, files, writes } = unreadableHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host, {})
      expect(fake.opened[0]!.stored).toBeNull()
      expect(current.session.dataProblem).toBe('unreadable')
      await act(async () => void (await current.session.run('text.insert', {})))
      await act(async () => void (await current.session.save()))
      await settle()
      expect(files).toHaveLength(1)
      expect(writes).toEqual([])
      expect(open.saveWithKdmState).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it("writes no commenter's KDM state over it either", async () => {
    const open = engine()
    const { host, files, writes } = unreadableHost()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host, { readOnly: true, canComment: true })
      expect(current.session.dataProblem).toBe('unreadable')
      await act(async () => void (await current.session.run('comment.add', {})))
      await settle()
      expect(files).toEqual([])
      expect(writes).toEqual([])
      expect(open.kdmStateSnapshot).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})

const comments = { format: 'kition-comments/1' as const, role: 'home' as const, file: { sha256: 'a'.repeat(64) }, threads: [] }

/** A host that reads `stored` back; every write is recorded. */
function readableHost(stored: Awaited<ReturnType<NonNullable<KitHost['kdmStateRead']>>>) {
  const { host, files, writes } = unreadableHost()
  return { host: { ...host, kdmStateRead: async () => stored }, files, writes }
}

describe('stored data the engine cannot take in is not overwritten either (document-data-1218 review fix #1)', () => {
  it('holds a stored KDM state whose snapshot did not open in the engine, and says so', async () => {
    const open = engine({ storedUnread: 'the stored KDM state does not open: schema 9' })
    const { host, files, writes } = readableHost({ snapshot: encode('old').buffer as ArrayBuffer, blobs: new ArrayBuffer(0), fileStamp: 'v1' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const current = await openDocument(host, {})
      expect(fake.opened[0]!.stored).not.toBeNull()
      expect(current.session.dataProblem).toBe('unreadable')
      await act(async () => void (await current.session.run('text.insert', {})))
      await act(async () => void (await current.session.save()))
      await settle()
      expect(files).toHaveLength(1)
      expect(writes).toEqual([])
      expect(open.saveWithKdmState).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('opens with an engine that took the stored data in as before', async () => {
    engine()
    const { host } = readableHost({ snapshot: encode('old').buffer as ArrayBuffer, blobs: new ArrayBuffer(0), fileStamp: 'v1' })
    const current = await openDocument(host, {})
    expect(current.session.dataProblem).toBeNull()
  })
})

describe('the comments part alone opens with the file (document-data-1218 review fix #7)', () => {
  it('gives the engine the part kept without a KDM state of this kit, to reconcile', async () => {
    engine()
    const { host } = readableHost({ comments })
    const current = await openDocument(host, {})
    expect(fake.opened[0]).toEqual({ stored: null, follow: true, comments })
    expect(current.session.dataProblem).toBeNull()
  })
})

describe('a stored KDM state without its comments part gets it on opening (document-data-1218 review fix #13)', () => {
  it('writes the KDM state with its part once, under the stamp of the file as read', async () => {
    const open = engine({ partOwed: true })
    const { host, files, writes } = readableHost({ snapshot: encode('old').buffer as ArrayBuffer, blobs: new ArrayBuffer(0), fileStamp: 'v1' })
    await openDocument(host, {})
    await settle()
    expect(open.kdmStateSnapshot).toHaveBeenCalledTimes(1)
    expect(writes).toHaveLength(1)
    expect(writes[0]!.fileStamp).toBe('v1')
    expect(files).toEqual([])
  })

  it('writes nothing for a viewer, nor when no part is owed', async () => {
    const viewer = engine({ partOwed: true })
    const first = readableHost({ snapshot: encode('old').buffer as ArrayBuffer, blobs: new ArrayBuffer(0), fileStamp: 'v1' })
    await openDocument(first.host, { readOnly: true })
    await settle()
    expect(viewer.kdmStateSnapshot).not.toHaveBeenCalled()
    expect(first.writes).toEqual([])
    const plain = engine()
    const second = readableHost({ snapshot: encode('old').buffer as ArrayBuffer, blobs: new ArrayBuffer(0), fileStamp: 'v1' })
    await openDocument(second.host, {})
    await settle()
    expect(plain.kdmStateSnapshot).not.toHaveBeenCalled()
    expect(second.writes).toEqual([])
  })
})
