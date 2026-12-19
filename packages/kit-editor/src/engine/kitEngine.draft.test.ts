// @vitest-environment jsdom
/**
 * Drafts, restores and opening with a stored KDM state go through the kit's engine (Kit UI protocol
 * sections 7, 7d; `kdmState/restore`): the worker hands a draft's changes to the engine's
 * `mergeChanges` and `compareChanges`, a stored state to its `restoreState`, and opens a file
 * plainly when the engine cannot read the stored snapshot (UI-R1). An engine without these members
 * still opens and edits; the features are refused as unsupported.
 */
import { describe, expect, it, vi } from 'vitest'
import { moveRectangle, type AxisMove, type CellRect, type LiveExport } from '@kition/kit-ui-protocol'
import type { KitModuleDocument, KitModuleManifest, KitModuleKdmState } from './kitModule'
import { KitModelError } from './kitModel'

const fake = vi.hoisted(() => ({ doc: null as unknown, opened: [] as Array<KitModuleKdmState | null>, unreadable: false }))
vi.mock('./kitModule', async (actual) => ({
  ...(await actual<typeof import('./kitModule')>()),
  loadKitModule: async () => ({}),
  openKitModuleDocument: (_module: unknown, _manifest: unknown, _name: string, _bytes: Uint8Array, stored: KitModuleKdmState | null = null) => {
    fake.opened.push(stored)
    if (stored && fake.unreadable) throw new Error('not KDM content')
    return fake.doc
  },
}))

const { handle } = await import('./kitEngine.worker')

const SUMMARY = { created: [], changed: [{ id: 'root', type: 'Board', fields: ['title'] }], moved: [], deleted: [], texts: [] }

/** An engine with a revision and the calls its members got; `members` adds or replaces them. */
function engine(members: Partial<KitModuleDocument> = {}) {
  const calls: unknown[][] = []
  const state = { revision: 0 }
  const doc: KitModuleDocument = {
    width: 1,
    height: 1,
    get revision() {
      return BigInt(state.revision)
    },
    dirty: false,
    render: () => new Uint8Array(),
    renderArea: () => new Uint8Array(),
    execute: (command) => {
      calls.push(['execute', command])
      state.revision += 1
      return '{}'
    },
    inspect: () => '{}',
    commands: () => JSON.stringify([{ id: 'edit.thing', title: 'Thing', menu: [], shortcut: null, enabled: true, mutates: true }]),
    save: () => new Uint8Array([state.revision]),
    markSaved: () => undefined,
    free: () => undefined,
    addBlobs: (blobs) => void calls.push(['addBlobs', [...blobs]]),
    mergeChanges: (changes, origin) => {
      calls.push(['mergeChanges', [...changes], origin])
      state.revision += 1
      return JSON.stringify({ damage: { kind: 'full' }, summary: SUMMARY })
    },
    compareChanges: (changes) => {
      calls.push(['compareChanges', [...changes]])
      return JSON.stringify(SUMMARY)
    },
    restoreState: (snapshot, origin) => {
      calls.push(['restoreState', new TextDecoder().decode(snapshot), origin])
      state.revision += 1
      return JSON.stringify({ kind: 'full' })
    },
    ...members,
  }
  fake.doc = doc
  return { doc, calls, state }
}

const manifest = { kitId: 'kit.test' } as KitModuleManifest
const open = (readOnly = false, stored: KitModuleKdmState | null = null) =>
  handle({ method: 'open', manifest, name: 'a.kit', bytes: new ArrayBuffer(1), lent: null, readOnly, kdmState: stored ? { stored, follow: true } : null })
const changes = () => new Uint8Array([7, 8]).buffer
/** A stored state, as a checkpoint keeps it: content JSON. */
const snapshot = () => new TextEncoder().encode('{"kdm":1,"kit":"kit.test","objects":{}}').buffer as ArrayBuffer
const agent = { kind: 'agent', principal: 'agent:writer', label: 'Draft' } as const
const person = { kind: 'person', principal: 'user:ann', label: 'Restore' } as const

/** The reason a request was refused with, or its message. */
async function refusal(request: Promise<unknown>) {
  try {
    await request
  } catch (error) {
    return (error as { reason?: string }).reason ?? (error as Error).message
  }
  return 'answered'
}

describe('a draft through the engine', () => {
  it('merges through mergeChanges as the agent\'s origin, blobs first, and answers the summary and info', async () => {
    const { calls } = engine()
    await open()
    const answer = (await handle({ method: 'kdmStateMerge', changes: changes(), blobs: new Uint8Array([3]).buffer, origin: agent })).value as { summary: unknown; info: { revision: number } }
    expect(calls).toEqual([['addBlobs', [3]], ['mergeChanges', [7, 8], '["agent","agent:writer","Draft"]']])
    expect(answer.summary).toEqual(SUMMARY)
    expect(answer.info.revision).toBe(1)
  })

  it('compares through compareChanges, changing nothing', async () => {
    const { calls, state } = engine()
    await open()
    expect((await handle({ method: 'kdmStateCompare', changes: changes() })).value).toEqual(SUMMARY)
    expect(calls).toEqual([['compareChanges', [7, 8]]])
    expect(state.revision).toBe(0)
  })

  it('answers the engine\'s refusal as a model error, and refuses a read-only document\'s merge', async () => {
    engine({
      mergeChanges: () => {
        throw new Error('stale: the draft and the document both changed root.title')
      },
      compareChanges: () => {
        throw new Error('stale: the draft and the document both changed root.title')
      },
    })
    await open()
    for (const request of [{ method: 'kdmStateMerge', changes: changes(), blobs: new ArrayBuffer(0), origin: agent }, { method: 'kdmStateCompare', changes: changes() }] as const) {
      const error = await handle(request).catch((failure: unknown) => failure)
      expect(error).toBeInstanceOf(KitModelError)
      expect((error as KitModelError).data).toEqual({ code: 'invalid-value', index: null, message: 'the draft does not merge: stale: the draft and the document both changed root.title' })
    }
    const { calls } = engine()
    await open(true)
    expect(await refusal(handle({ method: 'kdmStateMerge', changes: changes(), blobs: new ArrayBuffer(0), origin: agent }))).toBe('read-only')
    expect(calls).toEqual([])
  })
})

describe('a restore through the engine (kdmState/restore)', () => {
  it('writes the stored state with restoreState as the person, blobs first, and answers the damage and info', async () => {
    const { calls } = engine()
    await open()
    const answer = (await handle({ method: 'kdmStateRestore', snapshot: snapshot(), blobs: new Uint8Array([4]).buffer, origin: person })).value as { damage: unknown; info: { revision: number } }
    expect(calls).toEqual([['addBlobs', [4]], ['restoreState', '{"kdm":1,"kit":"kit.test","objects":{}}', '["person","user:ann","Restore"]']])
    expect(answer.damage).toEqual({ kind: 'full' })
    expect(answer.info.revision).toBe(1)
  })

  it('refuses a read-only document\'s restore', async () => {
    const { calls } = engine()
    await open(true)
    expect(await refusal(handle({ method: 'kdmStateRestore', snapshot: snapshot(), blobs: new ArrayBuffer(0), origin: person }))).toBe('read-only')
    expect(calls).toEqual([])
  })
})

describe('an engine without the members', () => {
  it('opens and edits, and refuses drafts and restores as unsupported', async () => {
    const { calls } = engine({ mergeChanges: undefined, compareChanges: undefined, restoreState: undefined })
    const opened = (await open()).value as { model: unknown }
    expect(opened.model).toBeNull()
    await handle({ method: 'execute', command: 'edit.thing', params: {} })
    expect(calls).toEqual([['execute', 'edit.thing']])
    expect(await refusal(handle({ method: 'kdmStateMerge', changes: changes(), blobs: new ArrayBuffer(0), origin: agent }))).toBe('unsupported')
    expect(await refusal(handle({ method: 'kdmStateCompare', changes: changes() }))).toBe('unsupported')
    expect(await refusal(handle({ method: 'kdmStateRestore', snapshot: snapshot(), blobs: new ArrayBuffer(0), origin: person }))).toBe('unsupported')
  })
})

describe('opening with the stored KDM state (UI-R1)', () => {
  it('opens with the stored snapshot, and plainly when the engine cannot read it', async () => {
    const stored = { snapshot: snapshot(), blobs: new ArrayBuffer(0) }
    engine()
    fake.opened = []
    fake.unreadable = false
    await open(false, stored)
    expect(fake.opened).toEqual([stored])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.opened = []
    fake.unreadable = true
    const answer = (await open(false, stored)).value as { revision: number }
    expect(fake.opened).toEqual([stored, null])
    expect(answer.revision).toBe(0)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
    fake.unreadable = false
  })
})

describe('ordered live editing', () => {
  it('delivers the captured row move to the held cell and open edit after restoring editor state', async () => {
    const move: AxisMove = { scope: 'sheet-a', axis: 'rows', kind: 'insert', at: 0, count: 1 }
    const b2: CellRect = { scope: 'sheet-a', rows: [1, 2], cols: [1, 2] }
    let state = { held: b2, editing: b2, draft: 'uncommitted', caret: 4 }
    const remoteAxisMoves = vi.fn((json: string) => {
      for (const m of JSON.parse(json) as AxisMove[]) {
        state = { ...state, held: moveRectangle(state.held, m)!, editing: moveRectangle(state.editing, m)! }
      }
    })
    const captured = new Uint8Array([99, 3, 4, 99]).subarray(1, 3)
    const media = new Uint8Array([11, 12])
    engine({
      blobs: () => media, addBlobs: () => {},
      exportChanges: () => new Uint8Array(), importChanges: () => 'null',
      startLive: () => {}, exportLive: () => { throw new Error('second export') }, acceptLive: () => {},
      exportLiveBatch: () => ({ changes: captured, axisMoves: [move] }),
      receiveLive: (seq) => { if (seq !== 1n) throw new Error('stale'); return 'null' },
      editorState: () => JSON.stringify(state), restoreEditorState: json => { state = JSON.parse(json) },
      remoteAxisMoves,
    })
    await open()
    const exported = await handle({ method: 'liveExport' })
    const batch = structuredClone(exported.value, { transfer: exported.transfer ?? [] }) as LiveExport
    expect([...new Uint8Array(batch.blobs)]).toEqual([11, 12])
    expect((await handle({ method: 'liveExport' })).value).toEqual(batch)
    expect([...new Uint8Array(batch.changes)]).toEqual([3, 4])
    expect(batch.axisMoves).toEqual([move])
    await expect(handle({ method: 'liveReceive', seq: 2, ...batch })).rejects.toThrow('stale')
    expect(remoteAxisMoves).not.toHaveBeenCalled()
    await handle({ method: 'liveReceive', seq: 1, ...batch })
    const b3 = { ...b2, rows: [2, 3] }
    expect(state).toEqual({ held: b3, editing: b3, draft: 'uncommitted', caret: 4 })
  })

  it('passes the submitted prefix and media, and restores the selection with the kit after a remote change', async () => {
    const events: unknown[] = []
    const { doc, calls } = engine({
      exportChanges: () => new Uint8Array(), importChanges: () => 'null',
      startLive: (seq) => { events.push(seq) },
      exportLive: () => new Uint8Array([7, 8]),
      blobs: () => new Uint8Array([4]),
      receiveLive: (seq, bytes) => { events.push([seq, ...bytes]); return '{"kind":"full"}' },
      acceptLive: (seq, bytes) => { events.push([seq, ...bytes]) },
      editorState: () => '{"anchor":2,"focus":4}',
      restoreEditorState: (saved) => { events.push(saved) },
    })
    await open()
    await handle({ method: 'liveStart', seq: 8 })
    const answer = (await handle({ method: 'liveExport' })).value as { changes: ArrayBuffer; blobs: ArrayBuffer }
    expect([...new Uint8Array(answer.changes)]).toEqual([7, 8])
    expect([...new Uint8Array(answer.blobs)]).toEqual([4])
    await handle({ method: 'liveAccept', seq: 9, changes: answer.changes })
    const change = await handle({ method: 'liveReceive', seq: 10, changes: changes(), blobs: answer.blobs })
    expect(change.value).toMatchObject({ damage: { kind: 'full' }, info: { liveEditing: true } })
    expect(calls).toContainEqual(['addBlobs', [4]])
    expect(events).toEqual([8n, [9n, 7, 8], [10n, 7, 8], '{"anchor":2,"focus":4}'])
    await expect(handle({ method: 'liveStart', seq: -1 })).rejects.toThrow('invalid live sequence')
    delete doc.startLive
    await expect(handle({ method: 'liveStart', seq: 0 })).rejects.toThrow('no live KDM state')
  })

  it('sends with each batch only the blobs added since the last accepted batch', async () => {
    // A KDM state whose version is its edit count; the base file's blob (9) came with the seed and
    // is never logged, a picture's blob is logged at the edit that added it.
    const edits: Array<number | null> = []
    let agreed = 0
    const since = vi.fn((version: Uint8Array) => new Uint8Array(version.length
      ? edits.slice(version[0]).filter((blob): blob is number => blob !== null)
      : [9, ...edits.filter((blob): blob is number => blob !== null)]))
    engine({
      version: () => new Uint8Array([edits.length]),
      blobsSince: since, blobs: () => new Uint8Array([9, ...edits.filter((blob): blob is number => blob !== null)]),
      addBlobs: () => {}, exportChanges: () => new Uint8Array(), importChanges: () => 'null',
      startLive: () => {}, receiveLive: () => 'null',
      exportLive: () => edits.length > agreed ? new Uint8Array([agreed, edits.length]) : new Uint8Array(),
      acceptLive: (_seq, bytes) => { agreed = bytes[1]! },
    })
    await open()
    await handle({ method: 'liveStart', seq: 0 })
    const batch = async () => {
      const exported = await handle({ method: 'liveExport' })
      const { changes, blobs } = exported.value as LiveExport
      return { changes, blobs: [...new Uint8Array(blobs)] }
    }

    edits.push(null)
    const first = await batch()
    expect(first.blobs).toEqual([])
    await handle({ method: 'liveAccept', seq: 1, changes: first.changes })

    edits.push(42)
    const second = await batch()
    expect(second.blobs).toEqual([42])
    // An exact retry before the host accepted it carries the same blob.
    expect((await batch()).blobs).toEqual([42])
    await handle({ method: 'liveAccept', seq: 2, changes: second.changes })

    edits.push(null)
    const third = await batch()
    expect(third.blobs).toEqual([])
    expect(since).not.toHaveBeenCalledWith(new Uint8Array())
  })
})

it('queries ordered batch bytes without importing them or detaching the caller’s buffers', async () => {
  const read = vi.fn((batches: Uint8Array[]) => JSON.stringify(batches.map(bytes => bytes.length ? ['object-a'] : [])))
  const { calls, state } = engine({ exportChanges: () => new Uint8Array(), touchedObjects: read })
  expect((await open(true)).value).toMatchObject({ touchedObjects: true })
  const batches = [changes(), new ArrayBuffer(0)]
  expect((await handle({ method: 'touchedObjects', batches })).value).toEqual([['object-a'], []])
  expect(read.mock.calls[0]![0].map(bytes => [...bytes])).toEqual([[7, 8], []])
  expect(batches[0]!.byteLength).toBe(2)
  expect(state.revision).toBe(0)
  expect(calls).toEqual([])
})
