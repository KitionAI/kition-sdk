// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { KitModuleManifest } from './kitModule'
import { handle } from './kitEngine.worker'

const module = vi.hoisted(() => ({ Counter: null as unknown }))
vi.mock('./kitModule', async (actual) => ({
  ...(await actual<typeof import('./kitModule')>()),
  loadKitModule: async () => module,
}))

it('plans on the current replica when undo history prevents a direct fork', async () => {
  class Counter {
    width = 1
    height = 1
    dirty = false
    value = 0
    part = 1
    get revision() { return BigInt(this.value) }
    get docId() { return 'counter' }
    static open() { return live }
    static openWithReplica(_name: string, _bytes: Uint8Array, snapshot: Uint8Array, blobs: Uint8Array) {
      expect(Array.from(blobs)).toEqual([42])
      copy.value = snapshot[0]!
      return copy
    }
    version() { return Uint8Array.of(this.value) }
    snapshot() { return this.version() }
    blobs() { return Uint8Array.of(42) }
    save() { return new Uint8Array() }
    inspect() { return '{}' }
    commands() { return '[]' }
    executeAs() { this.value += this.part; return '{}' }
    changesSince(before: Uint8Array) { return JSON.stringify({ changes: { delta: this.value - before[0]! } }) }
    editorState() { return JSON.stringify({ part: this.part }) }
    restoreEditorState(state: string) { this.part = JSON.parse(state).part }
    setContext() {}
    forkForPremises() { throw new Error('premise snapshot requires a clean session without undo history or a live gesture') }
    free = vi.fn()
  }
  const live = new Counter()
  const copy = new Counter()
  module.Counter = Counter
  const manifest = { kitId: 'kit.counter', documentClass: 'Counter' } as KitModuleManifest
  await handle({ method: 'open', manifest, name: 'a.counter', bytes: new ArrayBuffer(0), lent: null })
  live.part = 3
  await handle({ method: 'execute', command: 'increment', params: {}, origin: { kind: 'agent', principal: 'test' } })
  const plan = async (params: Record<string, unknown>) => (await handle({ method: 'premiseRead', name: 'plan', params })).value
  const steps = [{ command: 'increment' }]
  const first = await plan({ action: 'begin', steps }) as { token: string }
  try {
    expect(first).toMatchObject({ token: expect.any(String), changes: { delta: 3 }, beforeState: { part: 3 }, state: { part: 3 } })
    expect(await plan({ action: 'advance', token: first.token, steps })).toMatchObject({ token: first.token, changes: { delta: 6 } })
    expect(copy.value).toBe(9)
    expect(live.value).toBe(3)
  } finally {
    await plan({ action: 'end', token: first.token })
  }
  expect(copy.free).toHaveBeenCalledOnce()
  expect(live.free).not.toHaveBeenCalled()
})
