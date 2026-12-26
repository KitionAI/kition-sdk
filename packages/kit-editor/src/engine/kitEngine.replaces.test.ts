// @vitest-environment jsdom
/**
 * The next value of an edit under way (`KitRunOptions.replaces`, `takeBack`, `KitLiveStep`): the
 * page's engine and its worker, over a fake kit document whose picture is one pixel, the strength of
 * its filter. What a value takes back is the step its own handle made (engine contract E14b): the
 * fake numbers the person's steps, keeps what Undo took back for Redo, and has a revision that a
 * view change, a co-editor and a font move without a step of the person's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KitAgentStep, KitEngineRequest, KitLiveStep } from './kitEngine'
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

type Engine = typeof KitEngine.prototype
type Step = { number: number; amount: number }

/** The document's undo steps, each the filter's strength it left; `filter.blur` with the strength it has changes nothing. */
function document() {
  const state = { steps: [] as Step[], redo: [] as Step[], ran: [] as string[], revision: 0, others: 0, zoom: 1 }
  let made = 0
  const strength = () => state.steps.at(-1)?.amount ?? 0
  const takeBack = () => {
    const step = state.steps.pop()
    if (step) state.revision += 1
    return step
  }
  const doc = {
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
      if (command === 'edit.undo') {
        const step = takeBack()
        if (step) state.redo.push(step)
      } else if (command === 'view.zoom') {
        state.zoom = amount
        state.revision += 1
      } else if (amount < 0) throw new Error('`amount` is from 0 to 100')
      else if (amount === strength()) return '{"changed":false}'
      else {
        state.steps.push({ number: ++made, amount })
        state.redo = []
        state.revision += 1
      }
      return '{}'
    },
    // A host's change and an agent's step go to no history of the person's.
    executeAs: () => {
      state.others += 1
      state.revision += 1
      return '{}'
    },
    editorState: () => '{}',
    restoreEditorState: () => undefined,
    setContext: () => undefined,
    undoStep: (): bigint | undefined => BigInt(state.steps.at(-1)?.number ?? 0),
    takeBackStep: (step: bigint) => {
      if (step === 0n || BigInt(state.steps.at(-1)?.number ?? 0) !== step) return false
      takeBack()
      return true
    },
    inspect: () => JSON.stringify({ canUndo: state.steps.length > 0, canRedo: state.redo.length > 0 }),
    commands: () => '[]',
    save: () => new Uint8Array([1]),
    markSaved: () => undefined,
    free: () => undefined,
  }
  return { doc, state, amounts: () => state.steps.map(({ amount }) => amount) }
}

async function open(change: (doc: Record<string, unknown>) => void = () => undefined, readOnly = false) {
  const kit = document()
  change(kit.doc)
  fake.doc = kit.doc
  vi.stubGlobal('Worker', WorkerHere)
  const engine = await KitEngine.open({ kitId: 'kit.test' } as KitModuleManifest, 'a.kit', new ArrayBuffer(1), null, null, readOnly)
  const show = (amount: number, live: KitLiveStep) => engine.execute('filter.blur', { amount }, undefined, undefined, undefined, undefined, live)
  return { engine, show, ...kit }
}

describe('a run that replaces the step before it', () => {
  it('shows no picture without the step, whoever asks for pixels meanwhile', async () => {
    const { engine, amounts, state, show } = await open()
    const live: KitLiveStep = { step: null }
    await show(10, live)
    const seen: Array<Promise<Uint8Array>> = []
    for (const amount of [20, 30, 40]) {
      const shown = show(amount, live)
      seen.push(engine.render(0, 0, 1, 1, 1))
      await shown
      seen.push(engine.renderArea(0, 0, 1, 1, 1, 1))
    }
    expect((await Promise.all(seen)).map(([pixel]) => pixel)).toEqual([20, 20, 30, 30, 40, 40])
    // One step for the whole gesture, nothing to redo, at the revision the page knows.
    expect([amounts(), state.redo]).toEqual([[40], []])
    expect(live.step).toBe(state.steps[0].number)
    expect(engine.info.revision).toBe(state.revision)
  })

  it.each([
    ['a view change of the person', (engine: Engine) => engine.execute('view.zoom', { amount: 2 })],
    ["a host's change", (engine: Engine) => engine.execute('edit.fill', {}, { kind: 'system', principal: 'host' })],
    ["an agent's step", (engine: Engine) => engine.execute('edit.fill', {}, { kind: 'agent', principal: 'agent' }, { state: { state: null }, set: null } as KitAgentStep)],
  ])('takes its own step back after %s moved the revision, and leaves that', async (_, other) => {
    const { engine, amounts, state, show } = await open()
    const live: KitLiveStep = { step: null }
    await show(10, live)
    const moved = state.revision
    await other(engine)
    expect(state.revision).toBeGreaterThan(moved)
    await show(20, live)
    expect([amounts(), state.redo]).toEqual([[20], []])
    // Only by its own step: Undo, which would have taken what is last and left it to Redo, never ran.
    expect(state.ran).not.toContain('edit.undo')
    expect(state.zoom + state.others).toBe(2)
  })

  it('never takes back a step the person made since', async () => {
    const { engine, amounts, show } = await open()
    const live: KitLiveStep = { step: null }
    await show(10, live)
    await engine.execute('filter.sharpen', { amount: 70 })
    await show(20, live)
    expect(amounts()).toEqual([10, 70, 20])
    await show(30, live)
    expect(amounts()).toEqual([10, 70, 30])
  })

  it('takes no other step back when the person took its own back with Undo', async () => {
    const { engine, amounts, show } = await open()
    await engine.execute('filter.sharpen', { amount: 70 })
    const live: KitLiveStep = { step: null }
    await show(10, live)
    await engine.execute('edit.undo')
    await show(20, live)
    expect(amounts()).toEqual([70, 20])
  })

  it.each([
    ['changes nothing', 'filter.blur', { amount: 70 }],
    ['moves only the view', 'view.zoom', { amount: 3 }],
  ])('has no step after a value that %s, and takes none of the others back for it', async (_, command, params) => {
    const { engine, amounts, state, show } = await open()
    await engine.execute('filter.sharpen', { amount: 70 })
    const live: KitLiveStep = { step: null }
    await show(10, live)
    await engine.execute(command, params, undefined, undefined, undefined, undefined, live)
    expect([amounts(), live.step, state.redo]).toEqual([[70], null, []])
    await show(20, live)
    expect(amounts()).toEqual([70, 20])
  })

  it('leaves the document without the step when the value is refused, and the page knows it', async () => {
    const { engine, amounts, state, show } = await open()
    await engine.execute('filter.sharpen', { amount: 70 })
    const live: KitLiveStep = { step: null }
    await show(10, live)
    await expect(show(-1, live)).rejects.toThrow('from 0 to 100')
    expect([amounts(), state.redo, engine.info.revision]).toEqual([[70], [], state.revision])
    await show(20, live)
    expect(amounts()).toEqual([70, 20])
  })

  it('counts no step of a document that was opened before', async () => {
    const first = await open()
    const live: KitLiveStep = { step: null }
    await first.show(10, live)
    // The file opened again: its first step has the number the handle holds.
    const again = await open()
    await again.engine.execute('filter.sharpen', { amount: 70 })
    expect(again.state.steps[0].number).toBe(live.step)
    expect(await again.engine.takeBack(live)).toBe(false)
    await again.show(20, live)
    expect(again.amounts()).toEqual([70, 20])
  })
})

describe('a value given up (takeBack)', () => {
  it('leaves the document as before the first one, with nothing to redo', async () => {
    const { engine, amounts, state, show } = await open()
    await engine.execute('filter.sharpen', { amount: 70 })
    const live: KitLiveStep = { step: null }
    await show(10, live)
    await show(20, live)
    await engine.execute('view.zoom', { amount: 2 })
    expect(await engine.takeBack(live)).toBe(true)
    expect([amounts(), state.redo, live.step]).toEqual([[70], [], null])
    expect(engine.info).toMatchObject({ revision: state.revision, inspected: { canUndo: true, canRedo: false } })
    // Given up once: the step before it is not the handle's.
    expect(await engine.takeBack(live)).toBe(false)
    expect(amounts()).toEqual([70])
  })

  it('keeps a value the person worked on after', async () => {
    const { engine, amounts, show } = await open()
    const live: KitLiveStep = { step: null }
    await show(10, live)
    await engine.execute('filter.sharpen', { amount: 70 })
    expect(await engine.takeBack(live)).toBe(false)
    expect(amounts()).toEqual([10, 70])
  })
})

describe('what cannot be a value of the person', () => {
  const agent = { state: { state: null }, set: null } as KitAgentStep

  it.each([
    ['another origin', { kind: 'system', principal: 'host' } as const, undefined],
    ['the agent', { kind: 'agent', principal: 'agent' } as const, agent],
    ["the agent's state without an origin", undefined, agent],
  ])('refuses the run of %s before anything ran', async (_, origin, step) => {
    const { engine, amounts, state, show } = await open()
    const live: KitLiveStep = { step: null }
    await show(10, live)
    const before = { ran: [...state.ran], revision: state.revision, step: live.step }
    await expect(engine.execute('filter.blur', { amount: 20 }, origin, step, undefined, undefined, live)).rejects.toThrow("is the person's own step")
    expect({ ran: state.ran, revision: state.revision, step: live.step }).toEqual(before)
    expect([amounts(), state.others]).toEqual([[10], 0])
  })

  it('refuses one in a read-only session', async () => {
    const { state, show } = await open(undefined, true)
    await expect(show(10, { step: null })).rejects.toThrow('read-only')
    expect(state.ran).toEqual([])
  })

  it.each([
    ['has neither member', (doc: Record<string, unknown>) => { delete doc.undoStep; delete doc.takeBackStep }],
    ['cannot tell', (doc: Record<string, unknown>) => { doc.undoStep = () => undefined }],
  ])('refuses it for a kit that %s, rather than guess by the revision', async (_, change) => {
    const { state, show } = await open(change)
    await expect(show(10, { step: null })).rejects.toThrow('does not tell its undo steps apart')
    expect(state.ran).toEqual([])
  })
})
