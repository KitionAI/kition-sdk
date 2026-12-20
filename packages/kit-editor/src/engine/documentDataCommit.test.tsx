// @vitest-environment jsdom
/**
 * An edit-mode save's document data commit (D11, D18): a commit the host refuses because the data
 * changed elsewhere raises the conflict notice, which the file save does not clear, and each of its
 * choices leads to a commit that succeeds; and a comments part this session did not read is never
 * deleted (`comments: null` is left out of the commit).
 */
import { KitRpcError } from '@kition/kit-ui-protocol'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KitHost, KitWrittenKdmState } from './kitHost'
import type { KitModuleManifest } from './kitModule'
import { useKitDocument } from './useKitDocument'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const fake = vi.hoisted(() => ({ engines: [] as unknown[] }))
vi.mock('./kitEngine', () => ({
  KitEngine: {
    open: async () => fake.engines.shift(),
  },
}))

const encode = (text: string) => new TextEncoder().encode(text)

/** An engine whose every command moves its KDM state's version; its saves carry `comments`. */
function engine(comments?: null) {
  let version = 0
  const snapshot = () => ({ revision: version, dirty: version > 0, width: 1, height: 1, canUndo: false, canRedo: false, inspected: {}, kdmState: new Uint8Array([version]) })
  const kdmState = () => ({ snapshot: encode(`state ${version}`).buffer as ArrayBuffer, blobs: new ArrayBuffer(0), version: new Uint8Array([version]).buffer as ArrayBuffer, ...(comments === null ? { comments } : {}) })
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
  }
  fake.engines.push(open)
  return open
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
})

async function openDocument(host: KitHost) {
  const current = {} as { session: ReturnType<typeof useKitDocument<null>> }
  function Probe() {
    current.session = useKitDocument(host, manifest, 'a.md', false, () => null, {})
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  await act(async () => undefined)
  cleanups.push(() => act(() => root.unmount()))
  return current
}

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

  it('deletes the part when the stored data was read and the document has no comments left', async () => {
    engine(null)
    const { host, writes } = versionedHost()
    const current = await openDocument(host)
    await act(async () => void (await current.session.run('comment.delete', {})))
    await act(async () => void (await current.session.save()))
    expect(writes).toHaveLength(1)
    expect(writes[0]!.comments).toBeNull()
  })
})
