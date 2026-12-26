/** An engine that traps is asked nothing more, and the page is told: its state may be half changed. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KitEngineRequest } from './kitEngine'
import { KitEngine } from './kitEngine'
import type { KitModuleDocument, KitModuleManifest } from './kitModule'
import { isTrap, watched } from './engineStopped'

const module = vi.hoisted(() => ({ doc: null as unknown }))
vi.mock('./kitModule', async (actual) => ({
  ...(await actual<typeof import('./kitModule')>()),
  loadKitModule: async () => ({}),
  openKitModuleDocument: () => module.doc,
  kitModuleResources: async () => null,
  kitModuleResourcesToOpen: async () => [],
}))

const manifest: KitModuleManifest = { kitId: 'kit.test', dir: 'test-kit', module: 'kition_test_kit', documentClass: 'TestDocument' }
const trap = () => new WebAssembly.RuntimeError('unreachable')

describe('watched', () => {
  it('tells of a trap also where the caller takes it for a refusal, and of nothing else', async () => {
    const told: unknown[] = []
    const refusal = new Error('no such command')
    class Engine {
      #width = 3
      get width() {
        return this.#width
      }
      set width(value: number) {
        this.#width = value
      }
      get height(): number {
        throw trap()
      }
      execute(command: string) {
        if (command === 'trap') throw trap()
        if (command === 'refuse') throw refusal
        return `${command} ${this.#width}`
      }
      async export() {
        throw new RangeError('Maximum call stack size exceeded')
      }
    }
    const doc = watched(new Engine(), (error) => told.push(error))
    doc.width = 5
    expect([doc.width, doc.execute('draw'), doc instanceof Engine, doc.execute === doc.execute]).toEqual([5, 'draw 5', true, true])
    expect(() => doc.execute('refuse')).toThrow(refusal)
    expect(told).toEqual([])
    expect(() => doc.execute('trap')).toThrow('unreachable')
    expect(() => doc.height).toThrow('unreachable')
    await expect(doc.export()).rejects.toThrow('call stack')
    expect(told).toHaveLength(3)
    expect([isTrap(new RangeError('Invalid typed array length: -1')), isTrap(refusal)]).toEqual([false, false])
  })
})

describe('the worker', () => {
  const posted: Array<Record<string, unknown>> = []
  let worker: { onmessage?: (event: { data: unknown }) => void; postMessage: (message: Record<string, unknown>) => void }
  beforeEach(async () => {
    vi.resetModules()
    posted.length = 0
    worker = { postMessage: (message) => void posted.push(message) }
    vi.stubGlobal('self', worker)
    await import('./kitEngine.worker')
  })
  afterEach(() => vi.unstubAllGlobals())

  /** Asks the worker and answers what it said to it. */
  const ask = async (id: number, request: KitEngineRequest) => {
    worker.onmessage?.({ data: { id, request } })
    await new Promise((resolve) => setTimeout(resolve, 20))
    return posted.filter((message) => message.id === id || 'stopped' in message)
  }

  it('answers nothing after its engine trapped, not even a save', async () => {
    const save = vi.fn(() => new Uint8Array([1]))
    module.doc = {
      width: 1, height: 1, revision: 0n, dirty: false,
      execute: () => {
        throw trap()
      },
      inspect: () => '{}', commands: () => '[]', render: () => new Uint8Array(), renderArea: () => new Uint8Array(),
      save, markSaved: () => undefined, free: () => undefined,
    } satisfies KitModuleDocument
    const opened = await ask(1, { method: 'open', manifest, name: 'a.test', bytes: new ArrayBuffer(1), lent: null, kdmState: null } as unknown as KitEngineRequest)
    expect(opened).toMatchObject([{ id: 1, ok: true }])
    expect((await ask(2, { method: 'execute', command: 'draw', params: {} }))[0]).toEqual({ stopped: 'unreachable' })
    expect(await ask(3, { method: 'save' } as KitEngineRequest)).toEqual([{ stopped: 'unreachable' }])
    expect(save).not.toHaveBeenCalled()
  })
})

describe('the page', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('refuses what waits and what comes after, and says that the document stopped', async () => {
    const made: FakeWorker[] = []
    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      terminated = false
      constructor() {
        made.push(this)
      }
      postMessage({ id, request }: { id: number; request: KitEngineRequest }) {
        if (request.method === 'open') queueMicrotask(() => this.onmessage?.({ data: { id, ok: true, value: { width: 1 } } } as MessageEvent))
      }
      terminate() {
        this.terminated = true
      }
    }
    vi.stubGlobal('Worker', FakeWorker)
    const engine = await KitEngine.open(manifest, 'a.test', new ArrayBuffer(1))
    const heard = vi.fn()
    engine.onStop(heard)
    const waiting = engine.commands()
    made[0]!.onmessage?.({ data: { stopped: 'unreachable' } } as MessageEvent)
    await expect(waiting).rejects.toMatchObject({ name: 'KitEngineStopped' })
    await expect(engine.save()).rejects.toThrow('unreachable')
    expect([engine.stopped, made[0]!.terminated, heard.mock.calls.length]).toEqual([true, true, 1])
    engine.dispose()
    expect(heard).toHaveBeenCalledTimes(1)
  })
})
