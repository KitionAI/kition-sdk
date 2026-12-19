// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { KitModuleManifest } from './kitModule'
import calls from '../../../../cases/regressions/issue-live-plan-state/steps.json'
import { handle } from './kitEngine.worker'

const module = vi.hoisted(() => ({ Counter: null as unknown }))
vi.mock('./kitModule', async (actual) => ({
  ...(await actual<typeof import('./kitModule')>()),
  loadKitModule: async () => module,
}))

const increment = { command: 'increment', params: {} }
it.each([
  { name: 'two increments on a kit requiring file bytes', steps: [increment, increment], needsFile: true },
  { name: '34 steps with all-slide background', steps: calls[14] },
  { name: '32 steps with numeric ids and onSlide', steps: calls[16] },
  { name: '14 steps with persistent ids', steps: calls[17] },
])('plans $name on the current KDM state when undo history prevents a direct fork', async ({ steps, needsFile }) => {
  class Counter {
    width = 1
    height = 1
    dirty = false
    value = 0
    part = 1
    get revision() { return BigInt(this.value) }
    get docId() { return 'counter' }
    static open() { return live }
    static openWithKdmState(_name: string, bytes: Uint8Array, snapshot: Uint8Array, blobs: Uint8Array) {
      expect(Array.from(blobs)).toEqual([42])
      if (needsFile && !bytes.length) throw new Error('file bytes required')
      // Reopening exported file bytes records an import on top of the snapshot.
      copy.value = snapshot[0]! + (bytes.length && !needsFile ? 1 : 0)
      return copy
    }
    version() { return Uint8Array.of(this.value) }
    snapshot() { return this.version() }
    blobs() { return Uint8Array.of(42) }
    save() { return Uint8Array.of(this.value) }
    inspect() { return '{}' }
    commands() { return '[]' }
    applied: unknown[] = []
    executeAs(command: string, params: string) {
      this.applied.push({ command, params: JSON.parse(params) })
      this.value += this.part
      return '{}'
    }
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
  const first = await plan({ action: 'begin', steps: [steps[0]] }) as { token: string }
  try {
    expect(first).toMatchObject({ token: expect.any(String), changes: { delta: 3 }, beforeState: { part: 3 }, state: { part: 3 } })
    for (const [index, step] of steps.slice(1).entries()) {
      expect(await plan({ action: 'advance', token: first.token, steps: [step] })).toMatchObject({
        token: first.token, changes: { delta: 3 * (index + 2) },
      })
    }
    expect(copy.applied).toEqual(steps)
    expect(copy.value).toBe(3 * (1 + steps.length))
    expect(live.value).toBe(3)
  } finally {
    await plan({ action: 'end', token: first.token })
  }
  expect(copy.free).toHaveBeenCalledOnce()
  expect(live.free).not.toHaveBeenCalled()
})
