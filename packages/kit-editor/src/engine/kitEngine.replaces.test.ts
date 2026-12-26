// @vitest-environment jsdom
/**
 * The next value of an edit under way (`KitRunOptions.replaces`, `KitLiveStep`): the page's engine
 * and its worker, over a fake kit document whose picture is one pixel, the strength of its filter.
 * The step the last value left is taken back in the turn that runs the command, so the picture
 * without a filter is in no answer the worker gives meanwhile.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KitEngineRequest, KitLiveStep } from './kitEngine'
import type { KitModuleManifest } from './kitModule'

const fake = vi.hoisted(() => ({ doc: null as unknown }))
vi.mock('./kitModule', async (actual) => ({
  ...(await actual<typeof import('./kitModule')>()),
  loadKitModule: async () => ({}),
  openKitModuleDocument: () => fake.doc,
}))

const { handle } = await import('./kitEngine.worker')
const { KitEngine } = await import('./kitEngine')

/** The engine worker in the test's own thread: one request after another, as the real one takes them. */
class WorkerHere {
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  private queue: Promise<unknown> = Promise.resolve()
  postMessage({ id, request }: { id: number; request: KitEngineRequest }) {
    this.queue = this.queue.then(async () => {
      const answer = await handle(structuredClone(request)).then(({ value }) => ({ ok: true, value }), (error: Error) => ({ ok: false, error: error.message }))
      this.onmessage?.({ data: { id, ...answer } } as MessageEvent)
    })
  }
  terminate() {}
}

afterEach(() => vi.unstubAllGlobals())

/** The document's steps, each the filter's strength it left; `filter.blur` with the strength it has changes nothing. */
async function open() {
  const state = { steps: [] as number[], ran: [] as string[], revision: 0 }
  const strength = () => state.steps.at(-1) ?? 0
  fake.doc = {
    width: 1,
    height: 1,
    get revision() {
      return BigInt(state.revision)
    },
    get dirty() {
      return state.steps.length > 0
    },
    render: () => new Uint8Array([strength()]),
    renderArea: () => new Uint8Array([strength()]),
    execute: (command: string, text: string) => {
      state.ran.push(command)
      const { amount = 0 } = JSON.parse(text) as { amount?: number }
      if (command === 'edit.undo' || command === 'history.deleteState') state.steps.pop()
      else if (amount < 0) throw new Error('`amount` is from 0 to 100')
      else if (amount === strength()) return '{"changed":false}'
      else state.steps.push(amount)
      state.revision += 1
      return '{}'
    },
    inspect: () => '{"canUndo":true,"canRedo":false}',
    commands: () => '[]',
    save: () => new Uint8Array([1]),
    markSaved: () => undefined,
    free: () => undefined,
  }
  vi.stubGlobal('Worker', WorkerHere)
  const engine = await KitEngine.open({ kitId: 'kit.test' } as KitModuleManifest, 'a.kit', new ArrayBuffer(1))
  const show = (amount: number, live: KitLiveStep) => engine.execute('filter.blur', { amount }, undefined, undefined, undefined, undefined, live)
  return { engine, state, show }
}

describe('a run that replaces the step before it', () => {
  it('shows no picture without the step, whoever asks for pixels meanwhile', async () => {
    const { engine, state, show } = await open()
    const live: KitLiveStep = { revision: null }
    await show(10, live)
    const seen: Array<Promise<Uint8Array>> = []
    for (const amount of [20, 30, 40]) {
      const shown = show(amount, live)
      seen.push(engine.render(0, 0, 1, 1, 1))
      await shown
      seen.push(engine.renderArea(0, 0, 1, 1, 1, 1))
    }
    expect((await Promise.all(seen)).map(([pixel]) => pixel)).toEqual([20, 20, 30, 30, 40, 40])
    // One step for the whole gesture, at the revision the page knows.
    expect(state.steps).toEqual([40])
    expect(live.revision).toBe(engine.info.revision)
  })

  it('takes back with the command the kit names', async () => {
    const { state, show } = await open()
    const live: KitLiveStep = { revision: null, takeBack: 'history.deleteState' }
    await show(10, live)
    await show(20, live)
    expect(state.ran).toEqual(['filter.blur', 'history.deleteState', 'filter.blur'])
  })

  it('never takes back a step made since', async () => {
    const { engine, state, show } = await open()
    const live: KitLiveStep = { revision: null }
    await show(10, live)
    await engine.execute('filter.sharpen', { amount: 70 })
    await show(20, live)
    expect(state.steps).toEqual([10, 70, 20])
    await show(30, live)
    expect(state.steps).toEqual([10, 70, 30])
  })

  it('has no step after a value that changes nothing, and takes none of the others back for it', async () => {
    const { engine, state, show } = await open()
    await engine.execute('filter.sharpen', { amount: 70 })
    const live: KitLiveStep = { revision: null }
    await show(10, live)
    await show(70, live)
    expect([state.steps, live.revision]).toEqual([[70], null])
    await show(20, live)
    expect(state.steps).toEqual([70, 20])
  })

  it('leaves the document without the step when the value is refused, and the page knows it', async () => {
    const { engine, state, show } = await open()
    const live: KitLiveStep = { revision: null }
    await show(10, live)
    await expect(show(-1, live)).rejects.toThrow('from 0 to 100')
    expect([state.steps, live.revision, engine.info.revision]).toEqual([[], null, state.revision])
  })
})
