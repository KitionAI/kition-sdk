// @vitest-environment jsdom
/**
 * Saving as the host sees it: the session, the document and the connection are the editor's own, the
 * engine is a stand-in that keeps the worker's rule of what is saved, and the host has a disk. What
 * the host is told while a write is out decides whether it closes the document without asking.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { KIT_UI_PROTOCOL, KitPeer, type HostPeer } from '@kition/kit-ui-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { VIEW_STATE_MS } from './engine/kdmState'
import type { KitModuleManifest } from './engine/kitModule'
import { connectHost, type HostConnection } from './host'
import { useKitSession } from './useKitSession'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const fake = vi.hoisted(() => ({ open: null as unknown as (bytes: ArrayBuffer) => unknown }))
vi.mock('./engine/kitEngine', async (actual) => ({
  ...(await actual<typeof import('./engine/kitEngine')>()),
  KitEngine: class {
    static open = async (_manifest: unknown, _name: string, bytes: ArrayBuffer) => fake.open(bytes)
  },
}))

const encode = (text: string) => new TextEncoder().encode(text)
const decode = (bytes: ArrayBuffer | Uint8Array) => new TextDecoder().decode(bytes)

/** An engine over a list of edits. It compares with the state last called saved, and a file that holds another one leaves the document unsaved, as the worker does. */
function engineOf(bytes: ArrayBuffer) {
  const edits = decode(bytes).split(',').filter(Boolean)
  const content = () => edits.join(',')
  let revision = 0
  let saved = content()
  let fileMovedOn = false
  const snapshot = () => ({ revision, dirty: content() !== saved || fileMovedOn, width: 1, height: 1, canUndo: false, canRedo: false, inspected: {}, origins: true })
  const engine = {
    info: snapshot(),
    commands: async () => [],
    agentReply: async <T,>(value: T) => value,
    takeOutput: async () => null,
    execute: async (command: string) => {
      if (command === 'edit.undo') edits.pop()
      else edits.push(command)
      revision += 1
      engine.info = snapshot()
      return null
    },
    serialize: async () => ({ bytes: encode(content()), revision }),
    markSaved: async (of?: number) => {
      fileMovedOn = of != null && of !== revision
      if (!fileMovedOn) saved = content()
      engine.info = snapshot()
    },
    dispose: () => undefined,
  }
  return engine
}

const manifest = { kitId: 'kit.test' } as KitModuleManifest
const describeNothing = () => null

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  vi.useRealTimers()
})

/** A held answer, and what lets it go. */
function gate() {
  let open: () => void = () => undefined
  const held = new Promise<void>((resolve) => (open = resolve))
  return { held, open }
}

const turn = () => act(async () => new Promise((resolve) => setImmediate(resolve)))
/** Waits in turns of their own: React runs an effect only once the `act` it belongs to ended. */
async function until(met: () => boolean) {
  for (let left = 200; left > 0; left -= 1) {
    if (met()) return
    await turn()
  }
  throw new Error('it did not come about')
}

async function mount() {
  fake.open = engineOf
  const disk = { content: '', stamp: 'v0', writes: [] as string[] }
  /** What the next calls wait for: a write before the file is there, its answer after it is, and the view state's. */
  const waits = { landing: null as Promise<void> | null, answer: null as Promise<void> | null, view: null as Promise<void> | null }
  const channel = new MessageChannel()
  const hostPeer = new KitPeer(channel.port1, 'h') as HostPeer
  hostPeer.handle('host/read', () => ({ bytes: encode(disk.content).buffer as ArrayBuffer, version: disk.stamp, size: disk.content.length }))
  hostPeer.handle('host/stamp', () => ({ version: disk.stamp }))
  hostPeer.handle('host/viewStateRead', () => ({ state: null }))
  hostPeer.handle('host/viewStateWrite', async () => {
    await waits.view
    return {}
  })
  hostPeer.handle('host/write', async ({ path, bytes }) => {
    const answer = waits.answer
    waits.answer = null
    await waits.landing
    disk.content = decode(bytes)
    disk.writes.push(disk.content)
    disk.stamp = `v${disk.writes.length}`
    const version = disk.stamp
    await answer
    return { path, version }
  })
  const heard: boolean[] = []
  hostPeer.on('document/changed', ({ dirty }) => heard.push(dirty))
  const connection = connectHost({ id: 'kit.test', version: '1', ui: { panels: [] } })
  window.dispatchEvent(new MessageEvent('message', { source: window, data: { kitionKitUi: 1, protocol: KIT_UI_PROTOCOL }, ports: [channel.port2] }))
  const opened = hostPeer.request('ui/initialize', {
    protocol: KIT_UI_PROTOCOL,
    host: { name: 'host', version: '1' },
    document: { path: 'a.kit', name: 'a.kit', bytes: new ArrayBuffer(0), version: 'v0' },
    theme: { colorScheme: 'light', tokens: {} },
    locale: 'en-US',
    shortcuts: [],
    capabilities: ['view-state'],
  })
  const host = await connection
  const current: { session: ReturnType<typeof useKitSession<null>> | null } = { session: null }
  const viewState = () => ({ state: { zoom: 2 } })
  function Probe({ connection: to }: { connection: HostConnection }) {
    current.session = useKitSession(to, manifest, describeNothing, { viewState })
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe connection={host} />))
  let ready = false
  void opened.then(() => (ready = true))
  await until(() => ready)
  cleanups.push(() => {
    act(() => root.unmount())
    host.close()
    hostPeer.close()
  })
  const kit = () => current.session!
  const edit = (command: string) => act(async () => void (await kit().run(command)))
  /** Lets the messages under way arrive and the editor draw. */
  const settle = async () => {
    for (let left = 5; left > 0; left -= 1) await turn()
  }
  const state = () => hostPeer.request('document/state', {})
  return { disk, waits, hostPeer, heard, kit, edit, settle, state }
}

describe('a document edited while its file is written', () => {
  // regressions/issue-undo-while-saving-is-unsaved
  it.each(['answer', 'view'] as const)('is unsaved for the host when it is back at what was saved before (held: the %s)', async (held) => {
    const { disk, waits, hostPeer, heard, kit, edit, settle, state } = await mount()
    const { held: until, open: release } = gate()
    waits[held] = until
    await edit('edit.one')
    let first: Promise<unknown> = Promise.resolve()
    await act(async () => {
      first = kit().save()
      await vi.waitFor(() => expect(disk.writes).toEqual(['edit.one']))
    })
    await edit('edit.undo')
    await settle()
    // The file has the edit, the document has not: closing now would keep what the person took back.
    expect(await state()).toMatchObject({ dirty: true })
    expect(heard.at(-1)).toBe(true)
    expect(kit().dirty).toBe(true)
    release()
    await act(async () => void (await first))
    await settle()
    expect(await state()).toMatchObject({ dirty: true })
    await act(async () => void (await hostPeer.request('document/save', {})))
    await settle()
    expect(disk.content).toBe('')
    expect([await state(), heard.at(-1), kit().dirty]).toEqual([expect.objectContaining({ dirty: false }), false, false])
  })

  // regressions/issue-undo-while-saving-is-unsaved
  it("is written again for an agent's run that ends with a save", async () => {
    const { disk, waits, hostPeer, kit, edit } = await mount()
    const { held, open: release } = gate()
    waits.answer = held
    await edit('edit.one')
    await act(async () => {
      const first = kit().save()
      await vi.waitFor(() => expect(disk.writes).toEqual(['edit.one']))
      const run = hostPeer.request('ai/run', { steps: [{ command: 'edit.undo' }], save: true })
      setTimeout(release, 5)
      expect(await run).toMatchObject({ saved: true })
      await first
    })
    expect(disk.content).toBe('')
  })
})

describe('a save that waited for another one', () => {
  /** A document whose first write is on the disk and not answered yet. */
  async function writing() {
    const mounted = await mount()
    const { held, open } = gate()
    mounted.waits.answer = held
    await mounted.edit('edit.one')
    let first: Promise<unknown> = Promise.resolve()
    await act(async () => {
      first = mounted.kit().save()
      await vi.waitFor(() => expect(mounted.disk.writes).toEqual(['edit.one']))
    })
    return { ...mounted, first, release: open }
  }

  // regressions/issue-waiting-save-reads-the-file
  it('is refused when another program has replaced the file since', async () => {
    const { disk, kit, first, release, settle } = await writing()
    disk.content = 'of another program'
    disk.stamp = 'other'
    await act(async () => {
      const second = kit().save()
      release()
      await first
      await expect(second).rejects.toThrow()
    })
    await settle()
    expect(disk.content).toBe('of another program')
    expect(kit().conflict).toBe(true)
  })

  // regressions/issue-host-save-always-writes
  it("writes when the host asked for it: the host may have another place for the bytes (Save As)", async () => {
    const { disk, hostPeer, first, release } = await writing()
    await act(async () => {
      const second = hostPeer.request('document/save', {})
      release()
      await first
      expect(await second).toMatchObject({ saved: true })
    })
    expect(disk.writes).toEqual(['edit.one', 'edit.one'])
  })
})

describe('a view state the host never answers', () => {
  // regressions/issue-save-after-unanswered-view-state
  it('holds no later save', async () => {
    const { disk, waits, kit, edit } = await mount()
    waits.view = new Promise(() => undefined)
    await edit('edit.one')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => {
      const first = kit().save()
      await vi.waitFor(() => expect(disk.writes).toEqual(['edit.one']))
      await kit().run('edit.two')
      const second = kit().save()
      await vi.advanceTimersByTimeAsync(VIEW_STATE_MS)
      await first
      await vi.waitFor(() => expect(disk.writes).toEqual(['edit.one', 'edit.one,edit.two']))
      await vi.advanceTimersByTimeAsync(VIEW_STATE_MS)
      await second
    })
    expect(kit().dirty).toBe(false)
  })
})

describe('a document opened again while it was written', () => {
  // regressions/issue-save-of-a-closed-opening
  it('keeps the version it was read at, so the file written since is not replaced unseen', async () => {
    const { disk, waits, kit, edit, settle } = await mount()
    const { held, open: release } = gate()
    waits.landing = held
    await edit('edit.one')
    let first: Promise<unknown> = Promise.resolve()
    await act(async () => {
      first = kit().save()
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
    expect(disk.writes).toEqual([])
    const before = kit().doc
    await act(async () => kit().reopen())
    await until(() => kit().doc !== before)
    await act(async () => {
      release()
      await first
    })
    await settle()
    expect(disk.content).toBe('edit.one')
    await edit('edit.two')
    await act(async () => void (await expect(kit().save()).rejects.toThrow()))
    expect(disk.content).toBe('edit.one')
    expect(kit().conflict).toBe(true)
  })
})
