// @vitest-environment jsdom
/**
 * The engine worker's save answers the revision it serialized, and `markSaved` with a revision
 * marks the document saved only while it is still at that revision.
 */
import { describe, expect, it, vi } from 'vitest'
import type { KitModuleManifest } from './kitModule'

const fake = vi.hoisted(() => ({ doc: null as unknown }))
vi.mock('./kitModule', async (actual) => ({
  ...(await actual<typeof import('./kitModule')>()),
  loadKitModule: async () => ({}),
  openKitModuleDocument: () => fake.doc,
}))

const { handle } = await import('./kitEngine.worker')

function fakeDocument() {
  const state = { revision: 0, saved: 0 }
  fake.doc = {
    width: 1,
    height: 1,
    get revision() {
      return BigInt(state.revision)
    },
    get dirty() {
      return state.revision !== state.saved
    },
    render: () => new Uint8Array(),
    renderArea: () => new Uint8Array(),
    execute: () => {
      state.revision += 1
      return '{}'
    },
    inspect: () => '{}',
    commands: () => JSON.stringify([{ id: 'edit.thing', title: 'Thing', menu: [], shortcut: null, enabled: true, mutates: true }]),
    save: () => new Uint8Array([state.revision]),
    markSaved: () => {
      state.saved = state.revision
    },
    free: () => undefined,
  }
  return state
}

async function open() {
  await handle({ method: 'open', manifest: { kitId: 'kit.test' } as KitModuleManifest, name: 'a.kit', bytes: new ArrayBuffer(1), lent: null })
}

const edit = () => handle({ method: 'execute', command: 'edit.thing', params: {} })

describe('the engine worker saving', () => {
  it('answers the revision it serialized, with or without the KDM state', async () => {
    fakeDocument()
    await open()
    await edit()
    expect((await handle({ method: 'save' })).value).toMatchObject({ revision: 1 })
    expect((await handle({ method: 'saveWithKdmState' })).value).toMatchObject({ revision: 1, kdmState: null })
  })

  it('hashes the file it opens and the file it saves where they are, without a copy', async () => {
    fakeDocument()
    const bytes = new Uint8Array([1])
    Object.assign(fake.doc as object, { save: () => bytes, snapshot: () => new Uint8Array([7]), blobs: () => new Uint8Array(0), version: () => new Uint8Array(0) })
    const file = new ArrayBuffer(1)
    const digest = vi.spyOn(crypto.subtle, 'digest')
    try {
      await handle({ method: 'open', manifest: { kitId: 'kit.test' } as KitModuleManifest, name: 'a.kit', bytes: file, lent: null })
      await handle({ method: 'saveWithKdmState' })
      const hashed = digest.mock.calls.map(([, data]) => (ArrayBuffer.isView(data) ? data.buffer : data))
      expect(hashed).toHaveLength(2)
      expect(hashed[0]).toBe(file)
      expect(hashed[1]).toBe(bytes.buffer)
    } finally {
      digest.mockRestore()
    }
  })

  // regressions/issue-save-dropped
  it('tells the document that a save did not reach the file: a copy at once, the file when the page says so', async () => {
    fakeDocument()
    const told: string[] = []
    const doc = fake.doc as { save: () => Uint8Array; markSaved: () => void; saveDropped?: () => void }
    const { save, markSaved } = doc
    Object.assign(doc, {
      save: () => (told.push('save'), save()),
      markSaved: () => (told.push('written'), markSaved()),
      saveDropped: () => told.push('dropped'),
    })
    await open()
    await edit()
    await handle({ method: 'save', copy: true })
    expect(told.splice(0)).toEqual(['save', 'dropped'])
    await handle({ method: 'saveWithKdmState', copy: true })
    expect(told.splice(0)).toEqual(['save', 'dropped'])

    await handle({ method: 'save' })
    expect((await handle({ method: 'saveDropped' })).value).toMatchObject({ dirty: true })
    expect(told.splice(0)).toEqual(['save', 'dropped'])
    await handle({ method: 'saveWithKdmState' })
    expect((await handle({ method: 'markSaved' })).value).toMatchObject({ dirty: false })
    expect(told.splice(0)).toEqual(['save', 'written'])

    // A copy while the file's save has no answer yet says nothing of it: the engine would take it for the file's.
    await handle({ method: 'save' })
    await handle({ method: 'save', copy: true })
    await handle({ method: 'saveWithKdmState', copy: true })
    expect(told.splice(0)).toEqual(['save', 'save', 'save'])
    await handle({ method: 'markSaved' })
    await handle({ method: 'save', copy: true })
    expect(told.splice(0)).toEqual(['written', 'save', 'dropped'])

    // An engine built before the call has nothing to be told.
    delete doc.saveDropped
    await handle({ method: 'save', copy: true })
    await handle({ method: 'saveDropped' })
    expect(told).toEqual(['save'])
  })

  it('marks the document saved only at the revision it was saved at', async () => {
    const state = fakeDocument()
    await open()
    await edit()
    const { revision } = (await handle({ method: 'save' })).value as { revision: number }
    await edit()
    expect((await handle({ method: 'markSaved', revision })).value).toMatchObject({ dirty: true })
    expect(state.saved).toBe(0)
    expect((await handle({ method: 'markSaved', revision: 2 })).value).toMatchObject({ dirty: false })
    await edit()
    expect((await handle({ method: 'markSaved' })).value).toMatchObject({ dirty: false })
  })

  it('is unsaved while the file holds an edit undone since, though the engine is as it was saved', async () => {
    const state = fakeDocument()
    await open()
    await edit()
    const { revision } = (await handle({ method: 'save' })).value as { revision: number }
    // The edit is undone while the file is written: a new revision, and nothing to save for the engine.
    await edit()
    Object.defineProperty(fake.doc, 'dirty', { get: () => false })
    expect((await handle({ method: 'info' })).value).toMatchObject({ dirty: false })
    expect((await handle({ method: 'markSaved', revision })).value).toMatchObject({ dirty: true })
    expect((await handle({ method: 'info' })).value).toMatchObject({ dirty: true })
    // The next save puts the document on the disk.
    expect((await handle({ method: 'markSaved', revision: state.revision })).value).toMatchObject({ dirty: false })
    // Nor is another document that is opened unsaved for it.
    await edit()
    await handle({ method: 'markSaved', revision })
    await open()
    expect((await handle({ method: 'info' })).value).toMatchObject({ dirty: false })
  })

  it('takes the store snapshot, its blobs and its version after the file bytes', async () => {
    fakeDocument()
    const calls: string[] = []
    const doc = fake.doc as Record<string, unknown>
    const save = doc.save as () => Uint8Array
    Object.assign(doc, {
      save: () => (calls.push('save'), save()),
      snapshot: () => (calls.push('snapshot'), new Uint8Array([7])),
      blobs: () => (calls.push('blobs'), new Uint8Array(0)),
      version: () => (calls.push('version'), new Uint8Array(0)),
    })
    await open()
    calls.length = 0
    await handle({ method: 'save' })
    expect(calls).toEqual(['save'])
    calls.length = 0
    const saved = (await handle({ method: 'saveWithKdmState' })).value as { kdmState: { snapshot: ArrayBuffer } | null }
    expect(calls).toEqual(['save', 'snapshot', 'blobs', 'version'])
    expect(new Uint8Array(saved.kdmState!.snapshot)).toEqual(new Uint8Array([7]))
  })

  it('takes the version the snapshot holds in the same step as the bytes (UI-R6)', async () => {
    const state = fakeDocument()
    Object.assign(fake.doc as Record<string, unknown>, {
      snapshot: () => new Uint8Array([state.revision]),
      blobs: () => new Uint8Array(0),
      version: () => new Uint8Array([100 + state.revision]),
    })
    await open()
    await edit()
    const saved = (await handle({ method: 'saveWithKdmState' })).value as { bytes: ArrayBuffer; kdmState: { snapshot: ArrayBuffer; version: ArrayBuffer } }
    // An edit after the save moves the document on; the save's version stays the saved one.
    await edit()
    expect(new Uint8Array(saved.bytes)).toEqual(new Uint8Array([1]))
    expect(new Uint8Array(saved.kdmState.snapshot)).toEqual(new Uint8Array([1]))
    expect(new Uint8Array(saved.kdmState.version)).toEqual(new Uint8Array([101]))
  })
})
