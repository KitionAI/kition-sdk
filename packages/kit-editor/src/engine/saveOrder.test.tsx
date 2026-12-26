// @vitest-environment jsdom
/**
 * Save takes the document's bytes after the commands and engine tool events still on their way
 * (a command finished with Enter, then Save at once), and marks it saved only when nothing reached
 * the engine after those bytes: the engine answers which revision it serialized.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KitHost } from './kitHost'
import type { KitModuleManifest } from './kitModule'
import { orderCommands, useKitDocument } from './useKitDocument'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const fake = vi.hoisted(() => ({ engine: null as unknown, written: [] as string[], writing: null as Promise<void> | null, stamp: null as string | null, failing: null as Error | null }))
vi.mock('./kitEngine', () => ({ KitEngine: { open: async () => fake.engine } }))
vi.mock('./kdmState', async (actual) => ({
  ...(await actual<typeof import('./kdmState')>()),
  kdmStateToOpen: async () => null,
  writeWithKdmState: async (_host: unknown, _path: string, bytes: Uint8Array) => {
    const failing = fake.failing
    fake.failing = null
    if (!failing) {
      fake.written.push(new TextDecoder().decode(bytes))
      if (fake.stamp !== null) fake.stamp = `stamp ${fake.written.length}`
    }
    const stamp = fake.stamp
    await fake.writing
    if (failing) throw failing
    return stamp
  },
}))

/**
 * An engine answering in order after a delay, as its worker does: `info` (the page's copy) moves
 * only when an answer arrives, so a command still on its way has not moved it yet. `edit.undo` takes
 * the last edit back at a new revision, and the document is unsaved while its content is not the
 * one last called saved: undone back to that one, it is clean at another revision, as a kit is.
 */
function workerEngine(delay: number) {
  const state = { edits: [] as string[], revision: 0, saved: '' }
  const content = () => state.edits.join(',')
  let queue: Promise<unknown> = Promise.resolve()
  const answer = <T,>(work: () => T) => {
    const next = queue.then(() => new Promise<T>((resolve) => setTimeout(() => resolve(work()), delay)))
    queue = next
    return next
  }
  const snapshot = () => ({ revision: state.revision, dirty: content() !== state.saved, width: 1, height: 1, canUndo: false, canRedo: false, inspected: {} })
  const engine = {
    info: snapshot(),
    execute: vi.fn(async (command: string) => {
      engine.info = await answer(() => {
        if (command === 'edit.undo') state.edits.pop()
        else state.edits.push(command)
        state.revision += 1
        return snapshot()
      })
      return null
    }),
    serialize: vi.fn(() => answer(() => ({ bytes: new TextEncoder().encode(content()), revision: state.revision }))),
    saveWithKdmState: vi.fn(),
    markSaved: vi.fn(async (revision?: number) => {
      engine.info = await answer(() => {
        if (revision == null || revision === state.revision) state.saved = content()
        return snapshot()
      })
    }),
    saveDropped: vi.fn(async () => void (await answer(() => undefined))),
    dispose: vi.fn(),
  }
  fake.engine = engine
  return engine
}

const host: KitHost = { read: async () => ({ bytes: new ArrayBuffer(1), stamp: fake.stamp }), stamp: async () => fake.stamp, write: async () => null } as unknown as KitHost
const manifest = { kitId: 'kit.test' } as KitModuleManifest

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  fake.written = []
  fake.writing = null
  fake.stamp = null
  fake.failing = null
})

async function mount(options: { readOnly?: boolean } = {}) {
  const engine = workerEngine(5)
  const current = {} as { session: ReturnType<typeof useKitDocument<null>> }
  function Probe() {
    current.session = useKitDocument(host, manifest, 'a.kit', false, () => null, options)
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  await act(async () => undefined)
  cleanups.push(() => act(() => root.unmount()))
  return { engine, session: () => current.session }
}

describe('useKitDocument save order', () => {
  it('saves after a command still on its way, and the document is saved', async () => {
    const { session } = await mount()
    await act(async () => {
      const ran = session().run('command.finish', {})
      await session().save()
      await ran
    })
    expect(fake.written).toEqual(['command.finish'])
    expect(session().dirty).toBe(false)
    expect(session().info?.dirty).toBe(false)
  })

  it('keeps the document unsaved when an edit lands while the file is written', async () => {
    const { session } = await mount()
    let release = () => undefined as void
    fake.writing = new Promise<void>((resolve) => {
      release = resolve
    })
    await act(async () => void (await session().run('edit.one', {})))
    await act(async () => {
      const saved = session().save()
      await vi.waitFor(() => expect(fake.written).toHaveLength(1))
      await session().run('edit.two', {})
      release()
      await saved
    })
    expect(fake.written).toEqual(['edit.one'])
    expect(session().dirty).toBe(true)
  })

  it('tells the engine once that bytes it gave did not reach the file, and never of those that did', async () => {
    fake.stamp = 'stamp 0'
    const { session, engine } = await mount()
    await act(async () => void (await session().run('edit.one', {})))
    fake.failing = new Error('the disk is full')
    await act(async () => void (await expect(session().save()).rejects.toThrow('the disk is full')))
    expect(engine.serialize).toHaveBeenCalledTimes(1)
    expect(engine.saveDropped).toHaveBeenCalledTimes(1)
    expect(engine.markSaved).not.toHaveBeenCalled()
    expect(session().dirty).toBe(true)

    await act(async () => void (await session().save()))
    expect(engine.markSaved).toHaveBeenCalledTimes(1)
    expect(engine.saveDropped).toHaveBeenCalledTimes(1)

    // Refused before the engine gave any bytes: nothing was prepared.
    fake.stamp = 'of another program'
    await act(async () => void (await expect(session().save()).rejects.toThrow()))
    expect(engine.serialize).toHaveBeenCalledTimes(2)
    expect(engine.saveDropped).toHaveBeenCalledTimes(1)
  })

  it('refuses to save a read-only document', async () => {
    const { session, engine } = await mount({ readOnly: true })
    await expect(session().save()).rejects.toThrow()
    expect(engine.serialize).not.toHaveBeenCalled()
  })
})

describe('a save asked for while another is under way', () => {
  /** An edited document whose file has a stamp that every write moves, and its first save held in the write; `failing` is how that write ends. */
  async function saving(failing: Error | null = null) {
    fake.stamp = 'stamp 0'
    const { session, engine } = await mount()
    let release = () => undefined as void
    fake.writing = new Promise<void>((resolve) => {
      release = resolve
    })
    await act(async () => void (await session().run('edit.one', {})))
    fake.failing = failing
    let first: Promise<unknown> = Promise.resolve()
    await act(async () => {
      first = session().save({ auto: true })
      first.catch(() => undefined)
      await vi.waitFor(() => expect([fake.written.length, fake.failing]).toEqual([failing ? 0 : 1, null]))
    })
    return { session, engine, first, release: () => release() }
  }

  it('waits for that one: both succeed, with no conflict and nothing written twice', async () => {
    const { session, first, release } = await saving()
    await act(async () => {
      const second = session().save()
      await new Promise((resolve) => setTimeout(resolve, 20))
      release()
      await Promise.all([first, second])
    })
    expect(fake.written).toEqual(['edit.one'])
    expect([session().conflict, session().dirty, session().saving]).toEqual([false, false, false])
  })

  it('writes what was edited meanwhile', async () => {
    const { session, first, release } = await saving()
    await act(async () => {
      const edited = session().run('edit.two', {})
      const second = session().save()
      release()
      await Promise.all([first, second, edited])
    })
    expect(fake.written).toEqual(['edit.one', 'edit.one,edit.two'])
    expect([session().conflict, session().dirty]).toEqual([false, false])
  })

  it('writes what was undone meanwhile, though the engine calls it saved', async () => {
    const { session, engine, first, release } = await saving()
    await act(async () => {
      await session().run('edit.undo', {})
      expect(engine.info.dirty).toBe(false)
      const second = session().save()
      release()
      await Promise.all([first, second])
    })
    // The file held the edit; it holds the document again.
    expect(fake.written).toEqual(['edit.one', ''])
    expect([session().conflict, session().dirty]).toEqual([false, false])
  })

  it('saves after one that failed, whatever the engine says of the document', async () => {
    const { session, engine, first, release } = await saving(new Error('the disk is full'))
    await act(async () => {
      // Nothing is left to save as far as the engine knows: only the failed write says otherwise.
      await session().run('edit.undo', {})
      expect(engine.info.dirty).toBe(false)
      const second = session().save()
      release()
      await expect(first).rejects.toThrow('the disk is full')
      await second
    })
    expect(fake.written).toEqual([''])
  })

  it('fails as the one before it for a file somebody else changed', async () => {
    fake.stamp = 'stamp 0'
    const { session } = await mount()
    fake.stamp = 'of another program'
    await act(async () => {
      // An unedited document: neither save may pass for one because the engine is clean.
      const both = await Promise.allSettled([session().save(), session().save()])
      expect(both.map((save) => save.status)).toEqual(['rejected', 'rejected'])
    })
    expect(fake.written).toEqual([])
    expect(session().conflict).toBe(true)
  })

  it('fails when the document was opened again meanwhile: what it was to save is gone', async () => {
    const { session, first, release } = await saving()
    let second: Promise<unknown> = Promise.resolve()
    await act(async () => {
      await session().run('edit.two', {})
      second = session().save()
      second.catch(() => undefined)
    })
    const opened = workerEngine(5)
    await act(async () => session().reopen())
    await act(async () => void (await vi.waitFor(() => expect(session().doc).toBe(opened))))
    await act(async () => {
      release()
      await first
      await expect(second).rejects.toThrow('was not saved')
    })
    expect(fake.written).toEqual(['edit.one'])
  })

  it('still finds a file somebody else changed', async () => {
    const { session, first, release } = await saving()
    await act(async () => {
      await session().run('edit.two', {})
      const second = session().save()
      // Changed as soon as the first one's file is there: the second sees another stamp than that one left.
      fake.stamp = 'of another program'
      release()
      await first
      await expect(second).rejects.toThrow()
    })
    expect(fake.written).toEqual(['edit.one'])
    expect(session().conflict).toBe(true)
  })
})

describe('useKitDocument disabledCommands', () => {
  it('asks the engine after the tool events still waiting, as a command runs', async () => {
    const { engine, session } = await mount()
    const asked = vi.fn(async () => ['edit.delete'])
    Object.assign(engine, { disabledCommands: asked })
    // A tool event (the click that selects) still waits: work queued behind it waits too.
    let release = () => undefined as void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    const stop = orderCommands(session().tool, (work) => pending.then(work))
    cleanups.push(stop)
    let answer: string[] | null = null
    await act(async () => {
      void session().disabledCommands().then((off) => {
        answer = off
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(asked).not.toHaveBeenCalled()
    await act(async () => {
      release()
      await vi.waitFor(() => expect(answer).toEqual(['edit.delete']))
    })
  })
})
