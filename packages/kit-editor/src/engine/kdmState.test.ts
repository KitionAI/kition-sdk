import { describe, expect, it, vi } from 'vitest'
import type { KitHost, KitStoredComments, KitStoredKdmState, KitWrittenKdmState } from './kitHost'
import type { KitModuleKdmState } from './kitModule'
import { KitRpcError } from '@kition/kit-ui-protocol'
import { deleteCheckpoint, isDataConflict, listCheckpoints, readCheckpoint, readViewState, kdmStateToOpen, updateCheckpoint, writeViewState, writeWithKdmState } from './kdmState'

const bytes = (...values: number[]) => new Uint8Array(values).buffer
/** What `kdmStateToOpen` found, as a stored KDM state (the cases here store one). */
const state = (found: KitModuleKdmState | KitStoredComments | null) => found as KitModuleKdmState

/** A host whose file is at `stamp` and which stores KDM states in `stored`. */
function fakeHost(stamp: string | null, stored: Map<string, KitStoredKdmState> = new Map(), overrides: Partial<KitHost> = {}): KitHost {
  return {
    read: async () => ({ bytes: bytes(1), stamp }),
    stamp: async () => stamp,
    write: async () => 'v2',
    kdmStateRead: async (path) => stored.get(path) ?? null,
    kdmStateWrite: async (path, kdmState) => {
      stored.set(path, kdmState)
    },
    ...overrides,
  }
}

describe('kdmStateToOpen', () => {
  it('opens with the stored KDM state', async () => {
    const stored = new Map([['a.psd', { snapshot: bytes(7), blobs: bytes(8), fileStamp: 'v1' }]])
    const kdmState = await kdmStateToOpen(fakeHost('v1', stored), 'a.psd')
    expect(new Uint8Array(state(kdmState).snapshot)).toEqual(new Uint8Array([7]))
    expect(new Uint8Array(state(kdmState).blobs)).toEqual(new Uint8Array([8]))
  })

  it('opens with the stored KDM state whatever the file\'s stamp since (UI-R1)', async () => {
    const stored = new Map([['a.md', { snapshot: bytes(7), blobs: bytes(8), fileStamp: 'v1' }]])
    const kdmState = await kdmStateToOpen(fakeHost('v9', stored), 'a.md')
    expect(new Uint8Array(state(kdmState).snapshot)).toEqual(new Uint8Array([7]))
    expect(await kdmStateToOpen(fakeHost(null, stored), 'a.md')).not.toBeNull()
  })

  it('opens with the comments part stored with the KDM state, for the engine to reconcile (UI-R8)', async () => {
    const comments = { format: 'kition-comments/1' as const, role: 'home' as const, file: { sha256: 'a'.repeat(64) }, threads: [] }
    const stored = new Map([['a.md', { snapshot: bytes(7), blobs: bytes(8), fileStamp: 'v1', comments }]])
    expect((await kdmStateToOpen(fakeHost('v1', stored), 'a.md', 'v1'))!.comments).toEqual(comments)
    const without = new Map([['a.md', { snapshot: bytes(7), blobs: bytes(8), fileStamp: 'v1' }]])
    expect((await kdmStateToOpen(fakeHost('v1', without), 'a.md', 'v1'))!.comments).toBeNull()
  })

  it('says whether the file is unchanged since the KDM state was stored, by its stamp', async () => {
    const stored = new Map([['a.md', { snapshot: bytes(7), blobs: bytes(8), fileStamp: 'v1' }]])
    expect(state(await kdmStateToOpen(fakeHost('v1', stored), 'a.md', 'v1')).fileUnchanged).toBe(true)
    expect(state(await kdmStateToOpen(fakeHost('v9', stored), 'a.md', 'v9')).fileUnchanged).toBe(false)
    expect(state(await kdmStateToOpen(fakeHost(null, stored), 'a.md', null)).fileUnchanged).toBe(false)
  })

  it('opens with the comments part alone when no KDM state of this kit is kept (#7)', async () => {
    const comments = { format: 'kition-comments/1' as const, role: 'home' as const, file: { sha256: 'a'.repeat(64) }, threads: [] }
    expect(await kdmStateToOpen(fakeHost('v1', new Map(), { kdmStateRead: async () => ({ comments }) }), 'a.md', 'v1')).toEqual({ comments })
    expect(await kdmStateToOpen(fakeHost('v1', new Map(), { kdmStateRead: async () => ({ comments: null as never }) }), 'a.md', 'v1')).toBeNull()
  })

  it('opens plainly when nothing is stored or the host fails', async () => {
    const stored = new Map([['a.psd', { snapshot: bytes(7), blobs: bytes(8), fileStamp: 'v1' }]])
    expect(await kdmStateToOpen(fakeHost('v1', stored), 'b.psd')).toBeNull()
    expect(await kdmStateToOpen(fakeHost('v1', stored, { kdmStateRead: async () => Promise.reject(new Error('gone')) }), 'a.psd')).toBeNull()
    expect(await kdmStateToOpen(fakeHost('v1', stored, { kdmStateRead: undefined }), 'a.psd')).toBeNull()
  })
})

describe('writeWithKdmState', () => {
  it('keeps the expected version across serialization and refuses stale KDM state writes', async () => {
    const stored = new Map<string, KitStoredKdmState>()
    const host = fakeHost('v2', stored, {
      write: async (_path, _bytes, expected) => {
        if (expected !== 'v2') throw new Error('stale')
        return 'v3'
      },
    })
    const kdmState = { snapshot: bytes(7), blobs: bytes(8), version: bytes(9) }
    await expect(writeWithKdmState(host, 'a.psd', new Uint8Array([1]), kdmState, 'v1')).rejects.toThrow('stale')
    expect(stored.size).toBe(0)
    expect(await writeWithKdmState(host, 'a.psd', new Uint8Array([1]), kdmState, 'v2')).toBe('v3')
    expect(stored.get('a.psd')?.fileStamp).toBe('v3')
  })

  it('stores the KDM state under the stamp the write answered', async () => {
    const stored = new Map<string, KitStoredKdmState>()
    const host = fakeHost('v1', stored)
    expect(await writeWithKdmState(host, 'a.psd', new Uint8Array([1]), { snapshot: bytes(7), blobs: bytes(8), version: bytes(9) })).toBe('v2')
    expect(stored.get('a.psd')?.fileStamp).toBe('v2')
  })

  it('takes the file stamp after the write when the write answers none', async () => {
    const stored = new Map<string, KitStoredKdmState>()
    const host = fakeHost('v3', stored, { write: async () => undefined })
    expect(await writeWithKdmState(host, 'a.psd', new Uint8Array([1]), { snapshot: bytes(7), blobs: bytes(8), version: bytes(9) })).toBe('v3')
    expect(stored.get('a.psd')?.fileStamp).toBe('v3')
  })

  it('keeps the saved file when the KDM state cannot be stored, and stores nothing without one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const failing = fakeHost('v1', new Map(), { kdmStateWrite: async () => Promise.reject(new Error('disk full')) })
    expect(await writeWithKdmState(failing, 'a.psd', new Uint8Array([1]), { snapshot: bytes(7), blobs: bytes(8), version: bytes(9) })).toBe('v2')
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
    const stored = new Map<string, KitStoredKdmState>()
    await writeWithKdmState(fakeHost('v1', stored), 'a.psd', new Uint8Array([1]), null)
    expect(stored.size).toBe(0)
  })

  it('tells a write refused over stored data changed elsewhere (conflict) apart from one not kept (review 2 #6)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const refused = fakeHost('v1', new Map(), { kdmStateWrite: async () => Promise.reject(new KitRpcError(-32000, 'changed elsewhere', { reason: 'conflict' })) })
    const heard = { unkept: vi.fn(), dataConflict: vi.fn() }
    expect(await writeWithKdmState(refused, 'a.md', new Uint8Array([1]), { snapshot: bytes(7), blobs: bytes(8), version: bytes(9) }, undefined, heard)).toBe('v2')
    expect(heard.dataConflict).toHaveBeenCalledTimes(1)
    expect(heard.unkept).not.toHaveBeenCalled()
    expect(isDataConflict(new KitRpcError(-32000, 'gone', { reason: 'not-found' }))).toBe(false)
    expect(isDataConflict(new Error('conflict'))).toBe(false)
    // Without a listener for it, a conflict is a KDM state not kept.
    await writeWithKdmState(refused, 'a.md', new Uint8Array([1]), { snapshot: bytes(7), blobs: bytes(8), version: bytes(9) }, undefined, { unkept: heard.unkept })
    expect(heard.unkept).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('fails as the file write fails, before any KDM state is stored', async () => {
    const stored = new Map<string, KitStoredKdmState>()
    const host = fakeHost('v1', stored, { write: async () => Promise.reject(new Error('conflict')) })
    await expect(writeWithKdmState(host, 'a.psd', new Uint8Array([1]), { snapshot: bytes(7), blobs: bytes(8), version: bytes(9) })).rejects.toThrow('conflict')
    expect(stored.size).toBe(0)
  })
})

describe('checkpoints and view state (Kit UI protocol sections 7m, 7n)', () => {
  const kdmState = { snapshot: bytes(7), blobs: bytes(8), version: bytes(9) }
  const checkpoint = { id: 'c1', time: 1, origin: 'kit', label: 'Sent', version: 'AQ==' }

  it('without the capabilities, the helpers answer null and do nothing', async () => {
    const host = fakeHost('v1')
    expect(await listCheckpoints(host, 'a.kdesign')).toBeNull()
    expect(await updateCheckpoint(host, 'a.kdesign', 'c1', { label: 'x' })).toBeNull()
    expect(await deleteCheckpoint(host, 'a.kdesign', 'c1')).toBe(false)
    expect(await readCheckpoint(host, 'a.kdesign', 'c1')).toBeNull()
    expect(await readViewState(host, 'a.kdesign')).toBeNull()
    expect(await writeViewState(host, 'a.kdesign', { state: { zoom: 2 } })).toBe(false)
  })

  it('a save without checkpoints records none and asks for none', async () => {
    const asked: unknown[] = []
    const host = fakeHost('v1', new Map(), {
      kdmStateWrite: async (_path, _kdm_state, request) => {
        asked.push(request)
      },
    })
    const recorded: unknown[] = []
    expect(await writeWithKdmState(host, 'a.kdesign', new Uint8Array([1]), kdmState, 'v1', { checkpoint: { label: 'Sent' }, recorded: (made) => recorded.push(made) })).toBe('v2')
    expect(asked).toEqual([undefined])
    expect(recorded).toEqual([null])
  })

  it('records the checkpoint in the KDM state write and hears it', async () => {
    const stored = new Map<string, KitStoredKdmState>()
    const requests: unknown[] = []
    const host = fakeHost('v1', stored, {
      kdmStateWrite: async (path, written, request) => {
        stored.set(path, written)
        requests.push(request)
        return checkpoint
      },
      checkpoints: { list: async () => ({ checkpoints: [checkpoint], more: false }), update: async () => checkpoint, delete: async () => undefined, read: async () => ({ checkpoint, blobs: bytes(5), snapshot: bytes(6) }) },
    })
    const recorded: unknown[] = []
    await writeWithKdmState(host, 'a.kdesign', new Uint8Array([1]), kdmState, 'v1', { checkpoint: { label: 'Sent' }, recorded: (made) => recorded.push(made) })
    expect(requests).toEqual([{ label: 'Sent' }])
    expect(recorded).toEqual([checkpoint])
    expect(stored.get('a.kdesign')?.fileStamp).toBe('v2')
    // The checkpoint is asked at the version taken with the saved bytes (UI-R6).
    expect(new Uint8Array((stored.get('a.kdesign') as KitWrittenKdmState).version)).toEqual(new Uint8Array([9]))
    expect(await listCheckpoints(host, 'a.kdesign')).toEqual({ checkpoints: [checkpoint], more: false })
    expect(await deleteCheckpoint(host, 'a.kdesign', 'c1')).toBe(true)
    // A checkpoint keeps its state: the read answers its snapshot.
    expect(new Uint8Array((await readCheckpoint(host, 'a.kdesign', 'c1'))!.snapshot)).toEqual(new Uint8Array([6]))
  })

  it('a refused checkpoint does not fail the save', async () => {
    const host = fakeHost('v1', new Map(), {
      kdmStateWrite: async () => Promise.reject(new Error('too-long')),
      checkpoints: { list: async () => ({ checkpoints: [], more: false }), update: async () => checkpoint, delete: async () => undefined, read: async () => ({ checkpoint, blobs: bytes(5), snapshot: bytes(6) }) },
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const recorded: unknown[] = []
    expect(await writeWithKdmState(host, 'a.kdesign', new Uint8Array([1]), kdmState, 'v1', { checkpoint: { label: 'x' }, recorded: (made) => recorded.push(made) })).toBe('v2')
    expect(recorded).toEqual([null])
    warn.mockRestore()
  })

  it('writes the view state after the file, and a failed write does not fail the save', async () => {
    const order: string[] = []
    const written: unknown[] = []
    const host = fakeHost('v1', new Map(), {
      write: async () => {
        order.push('file')
        return 'v2'
      },
      viewState: {
        read: async () => ({ state: null }),
        write: async (_path, value) => {
          order.push('view')
          written.push(value)
        },
      },
    })
    expect(await writeWithKdmState(host, 'a.kdesign', new Uint8Array([1]), kdmState, 'v1', { viewState: { state: { v: 1, zoom: 2 } } })).toBe('v2')
    expect(order).toEqual(['file', 'view'])
    expect(written).toEqual([{ state: { v: 1, zoom: 2 } }])

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const failing = fakeHost('v1', new Map(), { viewState: { read: async () => Promise.reject(new Error('gone')), write: async () => Promise.reject(new Error('disk full')) } })
    expect(await writeWithKdmState(failing, 'a.kdesign', new Uint8Array([1]), kdmState, 'v1', { viewState: { state: { zoom: 2 } } })).toBe('v2')
    expect(await writeViewState(failing, 'a.kdesign', { state: { zoom: 2 } })).toBe(false)
    expect(await readViewState(failing, 'a.kdesign')).toBeNull()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('reads none kept as null, and null deletes', async () => {
    const kept: unknown[] = []
    const host = fakeHost('v1', new Map(), { viewState: { read: async () => ({ state: null }), write: async (_path, value) => void kept.push(value) } })
    expect(await readViewState(host, 'a.kdesign')).toBeNull()
    expect(await writeViewState(host, 'a.kdesign', null)).toBe(true)
    expect(kept).toEqual([{ state: null }])
  })
})

describe('view state stays out of the document (regressions/issue-view-state-outside-content)', () => {
  it('a save with view state writes it only to the view-state store, never into the file bytes or the KDM state', async () => {
    const marker = 'VIEWSTATE-MARKER'
    const text = (buffer: ArrayBuffer | Uint8Array) => new TextDecoder().decode(buffer)
    const files: string[] = []
    const kdmStates: string[] = []
    const views: string[] = []
    const host = fakeHost('v1', new Map(), {
      write: async (_path, written) => {
        files.push(text(written))
        return 'v2'
      },
      kdmStateWrite: async (_path, kdmState) => {
        kdmStates.push(text(kdmState.snapshot) + text(kdmState.blobs) + kdmState.fileStamp)
      },
      viewState: { read: async () => ({ state: null }), write: async (_path, value) => void views.push(JSON.stringify(value.state) + text(value.bytes ?? new ArrayBuffer(0))) },
    })
    const content = new TextEncoder().encode('content')
    const kdmState = { snapshot: new TextEncoder().encode('snapshot').buffer as ArrayBuffer, blobs: new TextEncoder().encode('blobs').buffer as ArrayBuffer, version: new ArrayBuffer(0) }
    await writeWithKdmState(host, 'a.kphoto', content, kdmState, 'v1', { viewState: { state: { v: 1, marker }, bytes: new TextEncoder().encode(marker).buffer as ArrayBuffer } })
    expect(files).toEqual(['content'])
    expect(kdmStates).toEqual(['snapshotblobsv2'])
    expect(views.join('')).toContain(marker)
    for (const kept of [...files, ...kdmStates]) expect(kept).not.toContain(marker)
  })
})
