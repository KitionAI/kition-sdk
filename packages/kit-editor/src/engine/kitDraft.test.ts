/**
 * The agent's draft of an open document (protocol section 7d): opened on demand, ready and open
 * again, compared, merged once, discarded, and gone with the document.
 */
import { describe, expect, it, vi } from 'vitest'
import type { DraftInfo } from '@kition/kit-ui-protocol'
import { KitDraft, previewPng, type KitDraftHost } from './kitDraft'
import type { KitEngine } from './kitEngine'

const summary = { created: [{ id: 's', type: 'Slide', fields: ['shapes'] }], changed: [], deleted: [], texts: [] }

function fakeEngine() {
  const engine = {
    info: { revision: 1, kdmState: new Uint8Array([1, 5]) },
    width: 0,
    height: 0,
    disposed: false,
    exported: [] as ArrayBuffer[],
    kdmStateExport: vi.fn(async (since: ArrayBuffer) => {
      engine.exported.push(since)
      return { changes: new Uint8Array([7]).buffer, blobs: new ArrayBuffer(0) }
    }),
    render: vi.fn(async () => {
      throw new Error('no canvas here')
    }),
    dispose: vi.fn(() => {
      engine.disposed = true
    }),
  }
  return engine
}

function draftOf() {
  const engines: Array<ReturnType<typeof fakeEngine>> = []
  const heard: DraftInfo[] = []
  const merged: unknown[] = []
  const host: KitDraftHost = {
    open: vi.fn(async () => {
      const engine = fakeEngine()
      engines.push(engine)
      return { engine: engine as unknown as KitEngine, base: new Uint8Array([1, 2]).buffer }
    }),
    merge: vi.fn(async (changes, _blobs, origin) => {
      merged.push({ changes: [...new Uint8Array(changes)], origin })
      return summary
    }),
    compare: vi.fn(async () => summary),
    preview: vi.fn(async () => 'before'),
    mergedPreview: vi.fn(async (): Promise<string | null> => null),
    changed: (info) => heard.push(info),
  }
  return { draft: new KitDraft(host), host, engines, heard, merged }
}

describe('KitDraft', () => {
  it('opens on the first run, once, and refuses other calls without one', async () => {
    const { draft, host, heard } = draftOf()
    expect(draft.info()).toEqual({ state: 'none', revision: null, version: null })
    await expect(draft.engine(false)).rejects.toThrow(/no draft/)
    await expect(draft.ready()).rejects.toThrow(/no draft/)
    await expect(draft.merge({ kind: 'agent', principal: 'u' })).rejects.toThrow(/no draft/)
    const [first, second] = await Promise.all([draft.engine(true), draft.engine(true)])
    expect(first).toBe(second)
    expect(host.open).toHaveBeenCalledTimes(1)
    expect(heard).toEqual([{ state: 'open', revision: 1, version: expect.stringMatching(/./) }])
  })

  it('goes ready, back to the agent, and back to open when the agent edits a ready draft', async () => {
    const { draft, heard } = draftOf()
    await draft.engine(true)
    expect(await draft.ready()).toEqual({ state: 'ready', revision: 1, version: expect.stringMatching(/./) })
    expect(await draft.reopen()).toEqual({ state: 'open', revision: 1, version: expect.stringMatching(/./) })
    await draft.ready()
    draft.edited()
    expect(heard.map((info) => info.state)).toEqual(['open', 'ready', 'open', 'ready', 'open'])
  })

  it("names the version of its content: kept by ready and reopen, moved by the draft's state, never another draft's (KHP A12)", async () => {
    const { draft, engines } = draftOf()
    await draft.engine(true)
    const { version } = draft.info()
    expect((await draft.ready()).version).toBe(version)
    expect((await draft.reopen()).version).toBe(version)
    // The engine's revision also moves with what is not content.
    engines[0].info.revision += 1
    expect(draft.info().version).toBe(version)
    engines[0].info.kdmState = new Uint8Array([1, 6])
    draft.edited()
    expect(draft.info().version).not.toBe(version)
    // Another draft forked from the same state, with as many changes.
    await draft.discard()
    await draft.engine(true)
    expect(draft.info().version).not.toBe(version)
  })

  it('compares with the document, with both sides rendered when they can be', async () => {
    const { draft, host } = draftOf()
    await draft.engine(true)
    expect(await draft.compare(256)).toEqual({ summary, before: 'before', after: null })
    expect(host.compare).toHaveBeenCalledWith(expect.any(ArrayBuffer))
    expect(host.preview).toHaveBeenCalledWith(256)
  })

  it("draws the merge as accepting gives it, the kit's repair included, never the draft's own engine (regressions/issue-draft-picture-repaired)", async () => {
    // The draft parents an object to one the person deleted since: the repair clears the parent,
    // so the merge changes nothing, and the picture must be the document's, not the draft's world.
    const { draft, host, engines } = draftOf()
    const nothing = { created: [], changed: [], deleted: [], texts: [] }
    vi.mocked(host.compare).mockResolvedValue(nothing)
    vi.mocked(host.mergedPreview).mockResolvedValue('merged and repaired')
    await draft.engine(true)
    expect(await draft.compare(256)).toEqual({ summary: nothing, before: 'before', after: 'merged and repaired' })
    expect(host.mergedPreview).toHaveBeenCalledTimes(1)
    const [changes, blobs, maxSize] = vi.mocked(host.mergedPreview).mock.calls[0]
    expect([...new Uint8Array(changes)]).toEqual([7])
    expect(blobs.byteLength).toBe(0)
    expect(maxSize).toBe(256)
    expect(engines[0].render).not.toHaveBeenCalled()
    expect(engines[0].disposed).toBe(false)
  })

  it('compares and merges a draft after the person edited the document meanwhile, without the merged picture (regressions/issue-draft-after-person-edit)', async () => {
    const { draft, host, merged } = draftOf()
    await draft.engine(true)
    // The scratch engine for the picture starts its change log after the draft's base.
    host.mergedPreview = vi.fn(async () => {
      throw new Error('drawing KDM state: stale: the version is older than this KDM state\'s change log')
    })
    await expect(draft.compare(256)).resolves.toEqual({ summary, before: 'before', after: null })
    expect(host.compare).toHaveBeenCalledTimes(1)
    await expect(draft.merge({ kind: 'agent', principal: 'agent:test' })).resolves.toEqual({ merged: true, summary })
    expect(merged).toHaveLength(1)
  })

  it('draws a preview at 4096 pixels at most, whatever size is asked', async () => {
    const engine = Object.assign(fakeEngine(), { width: 100_000, height: 50_000 })
    await previewPng(engine as unknown as KitEngine, 1_000_000).catch(() => undefined)
    expect(engine.render).toHaveBeenLastCalledWith(0, 0, 0.04096, 4096, 2048)
    await previewPng(engine as unknown as KitEngine, 1000).catch(() => undefined)
    expect(engine.render).toHaveBeenLastCalledWith(0, 0, 0.01, 1000, 500)
  })

  it('merges its changes since the fork once, then is gone', async () => {
    const { draft, engines, merged, heard } = draftOf()
    await draft.engine(true)
    await draft.ready()
    const origin = { kind: 'agent', principal: 'user:a', label: 'Merged' } as const
    expect(await draft.merge(origin)).toEqual({ merged: true, summary })
    expect([...new Uint8Array(engines[0].exported[0])]).toEqual([1, 2])
    expect(merged).toEqual([{ changes: [7], origin }])
    expect(engines[0].disposed).toBe(true)
    expect(heard.at(-1)).toEqual({ state: 'none', revision: null, version: null })
    await expect(draft.merge(origin)).rejects.toThrow(/no draft/)
  })

  // regressions/issue-draft-takes-no-password
  it('refuses a run that set a password on the draft, and gives nothing of it until it is off again', async () => {
    const { draft, engines, merged } = draftOf()
    const info = (await draft.engine(true)).info as { encrypted?: boolean }
    const protect = draft.work(true, async () => {
      info.encrypted = true
      return 'done'
    })
    await expect(protect).rejects.toMatchObject({ reason: 'unsupported', message: expect.stringContaining('a draft takes no password') })
    await draft.ready()
    await expect(draft.merge({ kind: 'agent', principal: 'agent' })).rejects.toMatchObject({ reason: 'unsupported' })
    expect(merged).toEqual([])
    expect(await draft.work(true, async () => ((info.encrypted = false), 'undone'))).toBe('undone')
    expect(engines).toHaveLength(1)
  })

  it('discards without touching the document, and closes with it', async () => {
    const { draft, engines, merged, host } = draftOf()
    await draft.engine(true)
    expect(await draft.discard()).toEqual({ state: 'none', revision: null, version: null })
    expect(engines[0].disposed).toBe(true)
    expect(merged).toEqual([])
    await draft.engine(true)
    draft.dispose()
    expect(engines[1].disposed).toBe(true)
    await expect(draft.engine(true)).rejects.toThrow(/closed/)
    expect(host.open).toHaveBeenCalledTimes(2)
    draft.attach()
    await draft.engine(true)
    expect(host.open).toHaveBeenCalledTimes(3)
  })
})
