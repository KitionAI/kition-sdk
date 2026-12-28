// @vitest-environment jsdom
import { FileChangedError } from './engine/useKitDocument'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { KIT_UI_PROTOCOL, KitPeer, KitRpcError, LEASE_HELD_REASON, personColor, type HostPeer, type KitLease, type KitNotifications, type KitUiConfig } from '@kition/kit-ui-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connectHost, type HostConnection } from './host'
import { kitModuleCommands, type KitCommand, type KitModuleManifest } from './engine/kitModule'
import { AUTOSAVE_HOLD_MS, useKitSession, type KitSessionOptions } from './useKitSession'
import { KitCommandFailure, KitEngineRefusal, KitParamsError, KitPlanStepError, REVISION_REASON } from './engine/refusal'
import { KitModelError } from './engine/kitModel'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const command = (id: string, menu: string[]): KitCommand => ({ id, title: id, description: null, group: id.split('.')[0], menu, shortcut: null, mutates: true, enabled: true })
const COMMANDS = [command('image.crop', ['Image']), command('filter.blur', ['Filter']), command('layer.new', ['Layer']), { ...command('view.zoomIn', ['View']), mutates: true }, { ...command('edit.undo', ['Edit']), mutates: false }]

/** A deferred `commands()` answer the test resolves when it chooses. */
type Pending = { resolve: (list: KitCommand[]) => void }

/**
 * The fake `useKitDocument` session: a document whose `commands()` answers at once, or waits for
 * the test when `hold`; a recording `run`; and a `save` spy.
 */
const fake = vi.hoisted(() => ({ session: null as unknown }))
vi.mock('./engine/useKitDocument', async (original) => ({ ...(await original<typeof import('./engine/useKitDocument')>()), useKitDocument: () => fake.session }))

function fakeSession(hold: boolean) {
  const pending: Pending[] = []
  const ran: string[] = []
  const doc = {
    agentReply: async <T,>(value: T) => value,
    info: { revision: 0, dirty: false, width: 1, height: 1, canUndo: false, canRedo: false, inspected: null },
    commands: vi.fn(() => (hold ? new Promise<KitCommand[]>((resolve) => pending.push({ resolve })) : Promise.resolve(COMMANDS))),
    check: vi.fn(async () => [{ code: 'test.live', severity: 'warning', target: {}, message: 'On the document.' }]),
  }
  const session = {
    doc,
    failure: null,
    change: { revision: 0, damage: null },
    dirty: false,
    run: vi.fn(async (id: string, ..._rest: unknown[]): Promise<string | null> => {
      ran.push(id)
      doc.info.revision += 1
      doc.info.dirty = true
      return null
    }),
    save: vi.fn(async () => undefined),
    checkFile: vi.fn(async () => undefined),
    draft: {
      open: vi.fn(async () => ({ engine: draftEngine, base: new Uint8Array([9]).buffer })),
      merge: vi.fn(async () => ({ created: [], changed: [{ id: 'p', type: 'Page', fields: ['title'] }], deleted: [], texts: [] })),
      compare: vi.fn(async () => ({ created: [], changed: [], deleted: [], texts: [] })),
    },
  }
  /** The agent's draft: a second engine its runs go to (protocol section 7d). */
  const draftRan: string[] = []
  const draftEngine = {
    agentReply: async <T,>(value: T) => value,
    info: { revision: 0, dirty: false, width: 1, height: 1, canUndo: false, canRedo: false, inspected: { slides: 1 } },
    width: 1,
    height: 1,
    execute: vi.fn(async (id: string) => {
      draftRan.push(id)
      draftEngine.info.revision += 1
      return '{"ok":true}'
    }),
    kdmStateExport: vi.fn(async () => ({ changes: new Uint8Array([5]).buffer, blobs: new ArrayBuffer(0) })),
    modelBatch: vi.fn(async (request: { ops?: unknown[] }) => ({ refs: {}, results: (request.ops ?? []).map(() => null), loaded: [], version: null })),
    check: vi.fn(async () => [{ code: 'test.draft', severity: 'info', target: {}, message: 'On the draft.' }]),
    dispose: vi.fn(),
  }
  fake.session = session
  return { doc, session, pending, ran, draftEngine, draftRan }
}

/** Opens the handshake and sends `ui/initialize`, as a host embedding a kit would (as in host.test.ts). */
async function connect(ui?: KitUiConfig, readOnly = false, canComment = false, capabilities: string[] = [], agent?: { editorOnly?: Record<string, unknown>; details?: Record<string, unknown> }) {
  const channel = new MessageChannel()
  const hostPeer = new KitPeer(channel.port1, 'h') as HostPeer
  const connection = connectHost({ id: 'kit.test', version: '1', ui: { panels: [] }, ...(agent ? { agent } : {}) })
  window.dispatchEvent(new MessageEvent('message', { source: window, data: { kitionKitUi: 1, protocol: KIT_UI_PROTOCOL }, ports: [channel.port2] }))
  const initialized = hostPeer.request('ui/initialize', {
    protocol: KIT_UI_PROTOCOL,
    host: { name: 'host', version: '1' },
    document: { path: 'a.psd', name: 'a.psd', bytes: new ArrayBuffer(1), version: 'v1', ...(readOnly ? { readOnly } : {}), ...(canComment ? { comments: { me: 'carol', canComment: true } } : {}) },
    theme: { colorScheme: 'light', tokens: {} },
    locale: 'en-US',
    shortcuts: [],
    capabilities,
    ...(ui ? { ui } : {}),
  })
  return { hostPeer, initialized, host: await connection }
}

/** Lets `engine` say what changed since a version of its KDM state (`info.changes`): `content` is all it holds. */
function saysWhatChanged(engine: object, content: () => readonly string[]) {
  const same = (since: string) => since === JSON.stringify(content())
  const known = engine as { info: object; modelVersion: () => Promise<string>; modelChanges: (since: string) => Promise<unknown> }
  Object.assign(known.info, { changes: true, kdmState: new Uint8Array([1]) })
  known.modelVersion = async () => JSON.stringify(content())
  known.modelChanges = async (since) => ({ version: await known.modelVersion(), changes: { created: [], changed: same(since) ? [] : [{ id: 'page' }], moved: [], deleted: [] } })
  return { version: () => known.modelVersion(), changes: (since: string) => known.modelChanges(since) }
}

/**
 * An engine's commands over a document of the names of what ran, with an undo history of the
 * agent's: `joins` are the commands the kit joins to the undo step before them, as typing is.
 * `view.zoomIn` moves the revision alone, and `image.crop` fails.
 */
function joining(info: { revision: number }, joins: string[], redoes = true) {
  const made: string[] = []
  const history: string[][] = []
  const undone: string[][] = []
  const run = async (id: string) => {
    if (id === 'image.crop') throw new Error('broken')
    if (id === 'view.zoomIn') {
      info.revision += 1
      return null
    }
    if (id === 'edit.undo') {
      const step = history.pop()
      if (!step) return null
      made.splice(made.length - step.length)
      undone.push(step)
    } else if (id === 'edit.redo') {
      const step = redoes ? undone.pop() : undefined
      if (!step) return null
      made.push(...step)
      history.push(step)
    } else {
      made.push(id)
      if (joins.includes(id) && history.length) history[history.length - 1] = [...history[history.length - 1]!, id]
      else history.push([id])
    }
    info.revision += 1
    return null
  }
  return { made, run }
}

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
})

/** Mounts `useKitSession` over the fake document and returns the session it answers. */
async function mount(ui?: KitUiConfig, hold = false, readOnly = false, options: KitSessionOptions = {}, commenter: { canComment: boolean; commentCommands: string[] } | null = null, capabilities: string[] = [], agent?: { editorOnly?: Record<string, unknown>; details?: Record<string, unknown> }) {
  const fakes = fakeSession(hold)
  const { hostPeer, initialized, host } = await connect(ui, readOnly, commenter?.canComment ?? false, capabilities, agent)
  const manifest = { kitId: 'kit.test', ...(commenter ? { commentCommands: commenter.commentCommands } : {}) } as KitModuleManifest
  const current: { session: ReturnType<typeof useKitSession<null>> | null } = { session: null }
  function Probe({ connection }: { connection: HostConnection }) {
    current.session = useKitSession(connection, manifest, () => null, options)
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe connection={host} />))
  // The session answers `ui/initialize` once the document is open.
  const opened = await initialized
  /** Renders again over the fake session as it is now (`fake.session`). */
  const rerender = () => act(async () => root.render(<Probe connection={host} />))
  cleanups.push(() => {
    act(() => root.unmount())
    host.close()
    hostPeer.close()
  })
  return { ...fakes, hostPeer, rerender, opened, kit: () => current.session! }
}

describe('useKitSession', () => {
  it("tells the host of the engine's changes only: a refresh without a new revision or dirty state sends no document/changed", async () => {
    const { hostPeer, rerender, session, doc } = await mount()
    const heard: Array<{ revision: number; dirty: boolean }> = []
    hostPeer.on('document/changed', (params) => heard.push({ revision: params.revision, dirty: params.dirty }))
    // The editor refreshed (its change counter moved) while the engine's revision stayed.
    fake.session = { ...session, change: { revision: 7, damage: null } }
    await rerender()
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(heard).toEqual([])
    doc.info.revision += 1
    doc.info.dirty = true
    fake.session = { ...session, change: { revision: 8, damage: null } }
    await rerender()
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(heard).toEqual([{ revision: 1, dirty: true }])
  })

  it('tells the host of unsaved work while something is held that the document does not have yet', async () => {
    const { hostPeer, rerender, session } = await mount()
    const heard: boolean[] = []
    hostPeer.on('document/changed', ({ dirty }) => heard.push(dirty))
    const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    fake.session = { ...session, held: true }
    await rerender()
    await settle()
    expect(heard).toEqual([true])
    expect(await hostPeer.request('document/state', {})).toMatchObject({ dirty: true })
    expect(await hostPeer.request('document/save', {})).toMatchObject({ saved: false })
    fake.session = { ...session, held: false }
    await rerender()
    await settle()
    expect(heard).toEqual([true, false])
    expect(await hostPeer.request('document/save', {})).toMatchObject({ saved: true })
  })

  it('tells the host of unsaved work while document data a commit did not keep is nowhere', async () => {
    const { hostPeer, rerender, session } = await mount()
    const heard: boolean[] = []
    hostPeer.on('document/changed', ({ dirty }) => heard.push(dirty))
    const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    fake.session = { ...session, dataUnkept: true }
    await rerender()
    await settle()
    expect(heard).toEqual([true])
    expect(await hostPeer.request('document/state', {})).toMatchObject({ dirty: true })
    // What the save says of the data counts, whether the editor has drawn it yet or not.
    session.save.mockResolvedValueOnce(false as never)
    expect(await hostPeer.request('document/save', {})).toMatchObject({ saved: false })
    session.save.mockResolvedValueOnce(true as never)
    expect(await hostPeer.request('document/save', {})).toMatchObject({ saved: true })
    fake.session = { ...session, dataUnkept: false }
    await rerender()
    await settle()
    expect(heard).toEqual([true, false])
  })

  it("answers an agent's run as not saved when its save did not keep the document data", async () => {
    const { hostPeer, session, doc } = await mount()
    session.save.mockImplementationOnce(async () => {
      doc.info.dirty = false
      return false as never
    })
    const answer = await hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }], save: true })
    expect(answer).toMatchObject({ completed: [{ command: 'layer.new' }], saved: false })
  })

  it('tells the host once of each newer schema a document was written under (document/schema)', async () => {
    const { hostPeer, rerender, session, doc } = await mount()
    const heard: unknown[] = []
    hostPeer.on('document/schema', (params) => heard.push(params))
    const show = async (schema: { reads: number; newestAuthor: number | null } | null) => {
      ;(doc.info as { schema?: unknown }).schema = schema
      doc.info.revision += 1
      fake.session = { ...session, change: { revision: doc.info.revision, damage: null } }
      await rerender()
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    }
    await show({ reads: 2, newestAuthor: 2 })
    await show({ reads: 2, newestAuthor: null })
    expect(heard).toEqual([])
    await show({ reads: 2, newestAuthor: 3 })
    await show({ reads: 2, newestAuthor: 3 })
    await show({ reads: 2, newestAuthor: 4 })
    expect(heard).toEqual([
      { reads: 2, newestAuthor: 3 },
      { reads: 2, newestAuthor: 4 },
    ])
  })

  it('passes the refresh option through to the document', async () => {
    const { kit, session } = await mount()
    await act(async () => void (await kit().run('image.crop', {}, null, { refresh: 'none' })))
    expect(session.run).toHaveBeenCalledWith('image.crop', {}, null, { refresh: 'none' })
  })

  it('keeps runs in call order while the menu map loads, with one commands() call', async () => {
    const { kit, pending, ran, doc } = await mount(undefined, true)
    const first = kit().run('image.crop')
    const second = kit().run('layer.new')
    await act(async () => {
      // Held `commands()` calls are answered last first, so an implementation that loaded the
      // menus once per run would run these out of order.
      for (const item of [...pending].reverse()) item.resolve(COMMANDS)
    })
    await Promise.all([first, second])
    expect(ran).toEqual(['image.crop', 'layer.new'])
    expect(doc.commands).toHaveBeenCalledTimes(1)
  })

  it('refuses a host-hidden command run through the session', async () => {
    const { kit, session } = await mount({ hide: ['menu:Filter'] })
    const failure = await kit().run('filter.blur').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(KitRpcError)
    expect((failure as KitRpcError).data).toMatchObject({ reason: 'not-allowed', command: 'filter.blur' })
    expect(session.run).not.toHaveBeenCalled()
  })

  it('refuses an ai/run with a host-hidden step before running any', async () => {
    const { hostPeer, session } = await mount({ hide: ['menu:Filter'] })
    const failure = await hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }, { command: 'filter.blur' }], save: false }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(KitRpcError)
    expect((failure as KitRpcError).code).toBe(-32000)
    expect((failure as KitRpcError).data).toMatchObject({ reason: 'not-allowed', command: 'filter.blur', step: 1 })
    expect(session.run).not.toHaveBeenCalled()
  })

  it('live_command_annotations reach the guard in the ai/commands schema', async () => {
    const wire = JSON.parse(readFileSync(join(__dirname, '../../../cases/regressions/issue-live-command-annotations/command.json'), 'utf8'))
    const { doc, hostPeer } = await mount()
    const commands = kitModuleCommands(JSON.stringify([wire]))
    doc.commands.mockResolvedValue(commands)
    const [command] = await hostPeer.request('ai/commands', { query: '' })
    expect(command.schema).toEqual(wire.paramsSchema)
    expect(commands[0].schema).toEqual(wire.schema)
  })

  it('omits host-hidden commands from ai/commands and lists host-disabled ones as not enabled', async () => {
    const { hostPeer } = await mount({ hide: ['command:image.crop'], disable: ['menu:Filter'] })
    const listed = await hostPeer.request('ai/commands', { query: '' })
    expect(listed.map((item) => [item.id, item.enabled])).toEqual([
      ['filter.blur', false],
      ['layer.new', true],
      ['view.zoomIn', true],
      ['edit.undo', true],
    ])
  })

  it("reads and lists through the kit's agent face (agentInspect, agentCommands) when the engine has one, as its headless executable serves", async () => {
    const plain = await mount()
    expect((await plain.hostPeer.request('ai/inspect', {})).details).toBeNull()
    const { doc, hostPeer } = await mount()
    const agentInspect = vi.fn(async () => ({ layers: ['layer:1'], canUndo: false, canRedo: false }))
    const agentCommands = vi.fn(async () => [command('layer.add', ['Layer'])])
    Object.assign(doc, { agentInspect, agentCommands })
    Object.assign(doc.info, { agentFace: true })
    expect((await hostPeer.request('ai/inspect', {})).details).toEqual({ layers: ['layer:1'], canUndo: false, canRedo: false })
    expect((await hostPeer.request('ai/commands', { query: '' })).map((item) => item.id)).toEqual(['layer.add'])
  })

  it("answers the host's own list (`origin: 'system'`) with the person's commands and their keys, and an agent's with neither", async () => {
    const { doc, hostPeer } = await mount({ hide: ['command:layer.new'] })
    const agentCommands = vi.fn(async () => [{ ...command('image.crop', ['Image']), shortcut: 'Mod+K' }])
    Object.assign(doc, { agentCommands })
    Object.assign(doc.info, { agentFace: true })
    // One only the person has (`agent.editorOnly`), which cannot run now, with two keys.
    doc.commands.mockResolvedValue([command('image.crop', ['Image']), { ...command('format.alignRight', ['Format']), enabled: false, shortcut: 'Mod+R', moreShortcuts: ['Mod+Alt+R'] }, command('layer.new', ['Layer'])])
    const own = await hostPeer.request('ai/commands', { query: '', origin: 'system' })
    expect(own.map(({ id, enabled, shortcut, moreShortcuts }) => ({ id, enabled, shortcut, moreShortcuts }))).toEqual([
      { id: 'image.crop', enabled: true, shortcut: null, moreShortcuts: undefined },
      { id: 'format.alignRight', enabled: false, shortcut: 'Mod+R', moreShortcuts: ['Mod+Alt+R'] },
    ])
    const [offered, ...others] = await hostPeer.request('ai/commands', { query: '' })
    expect([offered.id, others.length, 'shortcut' in offered]).toEqual(['image.crop', 0, false])
    const refused = await hostPeer.request('ai/commands', { query: '', origin: 'agent' as 'system' }).catch((error: unknown) => error)
    expect(refused).toMatchObject({ code: -32602 })
  })

  // regressions/issue-open-summary-is-the-kits
  it("sums the document up in the engine's own words (summary), as its closed file is, and by its size without them", async () => {
    const plain = await mount()
    const { width, height } = plain.doc.info
    expect((await plain.hostPeer.request('ai/inspect', {})).summary).toBe(`${width} × ${height}`)
    const { doc, hostPeer } = await mount()
    Object.assign(doc, { summary: vi.fn(async () => '“Plan”: 2 tables, 14 records') })
    Object.assign(doc.info, { summary: true })
    expect((await hostPeer.request('ai/inspect', {})).summary).toBe('“Plan”: 2 tables, 14 records')
    Object.assign(doc.info, { dirty: true })
    expect((await hostPeer.request('ai/inspect', { origin: 'system' })).summary).toBe('“Plan”: 2 tables, 14 records, unsaved')
  })

  it("tells an agent's inspection the stored values the schema does not allow (A21a), when there are any", async () => {
    const { doc, hostPeer } = await mount()
    const stored = [{ code: 'film.invalid-value', severity: 'warning', target: { objectId: 'clip:4', path: 'speed' }, message: '`speed` stores "fast".' }]
    const invalidValues = vi.fn(async () => stored)
    Object.assign(doc, { invalidValues })
    expect(await hostPeer.request('ai/inspect', {})).not.toHaveProperty('diagnostics')
    expect(invalidValues).not.toHaveBeenCalled()
    Object.assign(doc.info, { invalidValues: true })
    expect((await hostPeer.request('ai/inspect', {})).diagnostics).toEqual(stored)
    expect(await hostPeer.request('ai/inspect', { origin: 'system' })).not.toHaveProperty('diagnostics')
    invalidValues.mockResolvedValue([])
    expect(await hostPeer.request('ai/inspect', {})).not.toHaveProperty('diagnostics')
  })

  it("answers the host's own read (`origin: 'system'`) with the person's editor state, and an agent's with the agent face", async () => {
    const { doc, hostPeer } = await mount()
    const agentInspect = vi.fn(async () => ({ layers: ['layer:1'], canUndo: false, canRedo: false }))
    Object.assign(doc, { agentInspect })
    Object.assign(doc.info, { agentFace: true, inspected: { layers: ['layer:1'], selection: ['layer:1'], tool: 'pen' } })
    const agent = await hostPeer.request('ai/inspect', {})
    expect(agent.details).toEqual({ layers: ['layer:1'], canUndo: false, canRedo: false })
    expect(agentInspect).toHaveBeenCalledTimes(1)
    const person = await hostPeer.request('ai/inspect', { origin: 'system' })
    expect(person.details).toEqual({ layers: ['layer:1'], selection: ['layer:1'], tool: 'pen' })
    expect(agentInspect).toHaveBeenCalledTimes(1)
    expect(person).toMatchObject({ kit: agent.kit, revision: agent.revision, dirty: agent.dirty })
    // In a call context too: the agent's read is its face, the host's the person's.
    const inspectAt = vi.fn(async () => ({ details: {} }))
    Object.assign(doc, { inspectAt })
    await hostPeer.request('ai/inspect', { context: { part: { page: 2 } } })
    await hostPeer.request('ai/inspect', { context: { part: { page: 2 } }, origin: 'system' })
    expect(inspectAt.mock.calls).toEqual([[{ part: { page: 2 } }, undefined, true], [{ part: { page: 2 } }, undefined, false]])
    // document/check likewise: the agent's check is in its face, the host's the person's.
    const check = vi.fn(async () => [])
    Object.assign(doc, { check })
    await hostPeer.request('document/check', {})
    await hostPeer.request('document/check', { origin: 'system' })
    expect(check.mock.calls).toEqual([[true], [false]])
    // Only `system` is a host's read, and it reads the person's document, not the agent's draft.
    await expect(hostPeer.request('ai/inspect', { origin: 'agent' } as never)).rejects.toMatchObject({ code: -32602 })
    await expect(hostPeer.request('ai/inspect', { origin: 'system', draft: true })).rejects.toMatchObject({ code: -32602 })
  })

  describe('read-only (document.readOnly)', () => {
    it('refuses editing commands with the reason read-only and runs viewing ones', async () => {
      const { kit, ran } = await mount(undefined, false, true)
      for (const id of ['layer.new', 'edit.undo']) {
        const failure = await kit().run(id).catch((error: unknown) => error)
        expect(failure).toBeInstanceOf(KitRpcError)
        expect((failure as KitRpcError).data).toEqual({ reason: 'read-only', command: id })
      }
      await act(async () => void (await kit().run('view.zoomIn')))
      expect(ran).toEqual(['view.zoomIn'])
    })

    it("runs a commenter's comment commands and refuses them for a viewer", async () => {
      const commenter = await mount(undefined, false, true, {}, { canComment: true, commentCommands: ['layer.new', 'edit.undo'] })
      await act(async () => void (await commenter.kit().run('layer.new')))
      expect(commenter.ran).toEqual(['layer.new'])
      // Undo and Redo reach the engine worker, which takes back only the commenter's own comments
      // (kitEngine.readOnly.test.ts); every other edit stays refused here.
      await act(async () => void (await commenter.kit().run('edit.undo')))
      expect(commenter.ran).toEqual(['layer.new', 'edit.undo'])
      const crop = await commenter.kit().run('image.crop').catch((error: unknown) => error)
      expect((crop as KitRpcError).data).toEqual({ reason: 'read-only', command: 'image.crop' })
      expect(commenter.ran).toEqual(['layer.new', 'edit.undo'])
      const listed = await commenter.hostPeer.request('ai/commands', { query: 'layer' })
      expect(listed.map((item) => [item.id, item.enabled])).toEqual([['layer.new', true]])
      const viewer = await mount(undefined, false, true, {}, { canComment: false, commentCommands: ['layer.new'] })
      const failure = await viewer.kit().run('layer.new').catch((error: unknown) => error)
      expect((failure as KitRpcError).data).toEqual({ reason: 'read-only', command: 'layer.new' })
      expect(viewer.ran).toEqual([])
    })

    it('answers a refusal from the engine with the reason read-only', async () => {
      const { kit, session } = await mount(undefined, false, true)
      session.run.mockRejectedValueOnce(Object.assign(new Error('`view.zoomIn` is not allowed: the document is read-only'), { reason: 'read-only' }))
      const failure = await kit().run('view.zoomIn').catch((error: unknown) => error)
      expect((failure as KitRpcError).data).toEqual({ reason: 'read-only', command: 'view.zoomIn' })
    })

    it('passes the engine worker’s reason for a refusal on, not only that the document is read-only (comments-by-hand-1216 shared-2)', async () => {
      const { kit, session, hostPeer } = await mount(undefined, false, true, {}, { canComment: true, commentCommands: ['layer.new'] })
      const because = '`layer.new` is not allowed: it changed more than comments, and the document is read-only'
      session.run.mockRejectedValueOnce(Object.assign(new Error(because), { reason: 'read-only' }))
      const failure = (await kit().run('layer.new').catch((error: unknown) => error)) as KitRpcError
      expect(failure.message).toBe(because)
      expect(failure.data).toEqual({ reason: 'read-only', command: 'layer.new' })
      session.run.mockRejectedValueOnce(Object.assign(new Error(because), { reason: 'read-only' }))
      const step = (await hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }], save: false }).catch((error: unknown) => error)) as KitRpcError
      expect(step.message).toBe('step 0 (`layer.new`) is not allowed: it changed more than comments, and the document is read-only')
      expect(step.data).toMatchObject({ reason: 'read-only', command: 'layer.new', step: 0 })
    })

    it('lists editing commands as not enabled and refuses an ai/run with one before running any', async () => {
      const { hostPeer, session } = await mount(undefined, false, true)
      const listed = await hostPeer.request('ai/commands', { query: '' })
      expect(listed.map((item) => [item.id, item.enabled])).toEqual([
        ['image.crop', false],
        ['filter.blur', false],
        ['layer.new', false],
        ['view.zoomIn', true],
        ['edit.undo', false],
      ])
      const failure = await hostPeer.request('ai/run', { steps: [{ command: 'view.zoomIn' }, { command: 'layer.new' }], save: false }).catch((error: unknown) => error)
      expect((failure as KitRpcError).data).toEqual({ reason: 'read-only', command: 'layer.new', step: 1 })
      expect(session.run).not.toHaveBeenCalled()
    })

    it("has a commenter's comments that were not kept written again by the host's document/save", async () => {
      const { hostPeer, session, rerender } = await mount(undefined, false, true, {}, { canComment: true, commentCommands: ['layer.new'] })
      fake.session = { ...session, dataUnkept: true }
      await rerender()
      expect(await hostPeer.request('document/state', {})).toMatchObject({ dirty: true })
      ;(session.save as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false)
      expect(await hostPeer.request('document/save', {})).toEqual({ saved: false, version: null })
      ;(session.save as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true)
      expect(await hostPeer.request('document/save', {})).toEqual({ saved: true, version: null })
    })

    it('does not save for the agent, and refuses the host\'s document/save', async () => {
      const { hostPeer, session } = await mount(undefined, false, true)
      let answer: { saved: boolean } | null = null
      await act(async () => {
        answer = await hostPeer.request('ai/run', { steps: [{ command: 'view.zoomIn' }], save: true })
      })
      expect(answer!.saved).toBe(false)
      const refused = await hostPeer.request('document/save', {}).catch((error: unknown) => error)
      expect((refused as KitRpcError).data).toEqual({ reason: 'read-only' })
      expect(session.save).not.toHaveBeenCalled()
    })
  })

  it('runs each ai/run step as the agent (its own undo steps, KitModel M12a), with a full repaint by default', async () => {
    const { hostPeer, session } = await mount()
    await act(async () => {
      await hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }, { command: 'layer.new' }], save: false })
    })
    const origin = expect.objectContaining({ kind: 'agent', label: 'ai/run' })
    expect(session.run).toHaveBeenNthCalledWith(1, 'image.crop', {}, null, { origin })
    expect(session.run).toHaveBeenNthCalledWith(2, 'layer.new', {}, null, { origin })
  })

  it('returns terminal close without saving, replying through the model, or running later steps', async () => {
    const { hostPeer, session } = await mount()
    const reply = vi.fn(async () => { throw new Error('closed model') })
    Object.assign(session.doc, {agentReply:reply})
    Object.assign(session, {run:vi.fn(async () => JSON.stringify({closed:true}))})
    let answer: unknown
    await act(async () => {
      answer = await hostPeer.request('ai/run', {steps:[{command:'image.crop'},{command:'layer.new'}],save:true})
    })
    expect(answer).toMatchObject({closed:true,saved:false,notRun:1,completed:[{command:'image.crop',result:{closed:true}}]})
    expect(session.run).toHaveBeenCalledTimes(1)
    expect(session.save).not.toHaveBeenCalled()
    expect(reply).not.toHaveBeenCalled()
  })

  it("converts an agent's seconds to the kit's ticks and back when it speaks seconds (`times: 'seconds'`), and leaves the kit's ticks alone otherwise", async () => {
    const SECOND = 254_016_000_000
    const details = { type: 'object', properties: { playhead: { type: 'integer', unit: 'tick' } } }
    const { hostPeer, session, pending, doc } = await mount(undefined, true, false, {}, null, [], { details })
    const tick = { type: 'integer', unit: 'tick' }
    const marker = { ...command('marker.add', ['Marker']), paramsSchema: { type: 'object', properties: { start: tick, name: { type: 'string' } } }, outputSchema: { type: 'object', properties: { start: tick } } }
    await act(async () => {
      for (const waiting of pending.splice(0)) waiting.resolve([...COMMANDS, marker])
    })
    session.run.mockImplementation(async (_id: string, ...rest: unknown[]) => JSON.stringify({ start: (rest[0] as { start: number }).start }))
    const answer = await hostPeer.request('ai/run', { steps: [{ command: 'marker.add', params: { start: 2, name: 'Intro' } }], save: false, times: 'seconds' })
    expect(session.run).toHaveBeenLastCalledWith('marker.add', { start: 2 * SECOND, name: 'Intro' }, null, expect.anything())
    expect(answer.completed[0].result).toEqual({ start: 2 })
    // Kition's tools convert before: without `times`, the kit's ticks pass as they are.
    const raw = await hostPeer.request('ai/run', { steps: [{ command: 'marker.add', params: { start: 2 * SECOND } }], save: false })
    expect(session.run).toHaveBeenLastCalledWith('marker.add', { start: 2 * SECOND }, null, expect.anything())
    expect(raw.completed[0].result).toEqual({ start: 2 * SECOND })
    // A run that fails tells the step it took back in seconds too (it was in ticks).
    const failing = (times?: 'seconds') => hostPeer.request('ai/run', { steps: [{ command: 'marker.add', params: { start: times ? 2 : 2 * SECOND } }, { command: 'layer.none' }], save: false, times }).catch((error: unknown) => error)
    const answers = session.run.getMockImplementation()!
    session.run.mockImplementation(async (id: string, ...rest: unknown[]) => {
      if (id === 'layer.none') throw new Error('no such layer')
      return answers(id, ...rest)
    })
    const told = (await failing('seconds')) as KitRpcError
    expect(told.data).toMatchObject({ completed: [], rolledBack: [{ command: 'marker.add', result: { start: 2 } }] })
    expect(((await failing()) as KitRpcError).data).toMatchObject({ rolledBack: [{ command: 'marker.add', result: { start: 2 * SECOND } }] })
    session.run.mockImplementation(answers)
    // A time in another form is refused before anything runs.
    const runs = session.run.mock.calls.length
    await expect(hostPeer.request('ai/run', { steps: [{ command: 'marker.add', params: { start: '2' } }], save: false, times: 'seconds' })).rejects.toMatchObject({ code: -32000, data: { reason: 'invalid-params', step: 0 } })
    expect(session.run.mock.calls.length).toBe(runs)
    // The details' times (kit.json agent.details) and a diagnostic's time read in seconds.
    Object.assign(doc.info, { inspected: { playhead: 3 * SECOND } })
    expect((await hostPeer.request('ai/inspect', { times: 'seconds' })).details).toEqual({ playhead: 3 })
    expect((await hostPeer.request('ai/inspect', {})).details).toEqual({ playhead: 3 * SECOND })
    doc.check.mockImplementation(async () => [{ code: 'gap', severity: 'warning', target: { time: SECOND / 2 }, message: 'A gap.' }])
    expect((await hostPeer.request('document/check', { times: 'seconds' })).diagnostics[0].target).toEqual({ time: 0.5 })
    expect((await hostPeer.request('document/check', {})).diagnostics[0].target).toEqual({ time: SECOND / 2 })
  })

  it("tells the command list and the object model in seconds to an agent that speaks them, and in the kit's ticks otherwise", async () => {
    const SECOND = 254_016_000_000
    const { hostPeer, session, pending, doc } = await mount(undefined, true)
    const tick = { type: 'integer', unit: 'tick' }
    const trim = { ...command('clip.trim', ['Clip']), paramsSchema: { type: 'object', properties: { duration: tick } }, outputSchema: { type: 'object', properties: { end: tick } } }
    await act(async () => {
      for (const waiting of pending.splice(0)) waiting.resolve([...COMMANDS, trim])
    })
    doc.commands.mockImplementation(async () => [...COMMANDS, trim])
    const clip = { id: 'clip:1', type: 'Clip', fields: { start: 3 * SECOND } }
    const batch = vi.fn(async (request: { ops?: Array<Record<string, unknown>> }) => ({ refs: {}, results: (request.ops ?? []).map((op) => (op.op === 'command' ? { end: 5 * SECOND } : null)), loaded: [clip], version: null }))
    Object.assign(doc.info, { model: { schema: null } })
    Object.assign(session, { model: { describe: vi.fn(async () => ({ root: 'Clip', types: { Clip: { fields: { start: { kind: 'integer', unit: 'tick' } } } } })), batch } })

    const listed = (times?: 'seconds') => hostPeer.request('ai/commands', { query: 'clip.trim', ...(times ? { times } : {}) }) as Promise<Array<{ schema: { properties: { duration: unknown } } }>>
    expect((await listed('seconds'))[0]).toMatchObject({ schema: { properties: { duration: { type: 'number', unit: 's' } } } })
    expect((await listed())[0].schema.properties.duration).toEqual(tick)
    // Nor is the host's own list.
    expect((await hostPeer.request('ai/commands', { query: 'clip.trim', origin: 'system', times: 'seconds' }))[0]).toMatchObject({ schema: { properties: { duration: tick } } })

    const set = (value: unknown) => ({ op: 'set', target: 'clip:1', field: 'start', value })
    const ops = (start: unknown, duration: unknown) => [set(start), { op: 'command', id: 'clip.trim', params: { duration } }]
    const load = [{ target: 'clip:1' }]
    expect(await hostPeer.request('model/batch', { ops: ops(1.5, 2), load, times: 'seconds' })).toMatchObject({ results: [null, { end: 5 }], loaded: [{ fields: { start: 3 } }] })
    expect(batch).toHaveBeenLastCalledWith({ ops: ops(1.5 * SECOND, 2 * SECOND), load })
    // Kition's tools convert before: without `times`, the kit's ticks pass as they are.
    expect(await hostPeer.request('model/batch', { ops: ops(SECOND, SECOND), load })).toMatchObject({ results: [null, { end: 5 * SECOND }], loaded: [clip] })
    expect(batch).toHaveBeenLastCalledWith({ ops: ops(SECOND, SECOND), load })
    expect(await hostPeer.request('model/batch', { ops: [], load, times: 'seconds' })).toMatchObject({ loaded: [{ fields: { start: 3 } }] })
    // The host's own change is never converted.
    expect(await hostPeer.request('model/batch', { origin: { kind: 'system' }, ops: [], load, times: 'seconds' })).toMatchObject({ loaded: [clip] })
    // A time in another form is refused before anything runs, naming its operation.
    const calls = batch.mock.calls.length
    const refused = await hostPeer.request('model/batch', { ops: [set(1), set('2')], times: 'seconds' }).catch((error: unknown) => error)
    expect((refused as KitRpcError).data).toMatchObject({ code: 'invalid-value', index: 1 })
    expect(batch.mock.calls.length).toBe(calls)
  })

  it('converts a set of the object model by the type of its object, and refuses one of an object nobody knows', async () => {
    const SECOND = 254_016_000_000
    const { hostPeer, session, pending, doc } = await mount(undefined, true)
    await act(async () => {
      for (const waiting of pending.splice(0)) waiting.resolve(COMMANDS)
    })
    doc.commands.mockImplementation(async () => COMMANDS)
    const types: Record<string, string> = { 'clip:1': 'Clip', 'paragraph:1': 'Paragraph' }
    const written: unknown[] = []
    const batch = vi.fn(async ({ ops, load = [] }: { ops: unknown[]; load?: Array<{ target: string }> }) => {
      if (load.some(({ target }) => !types[target])) throw new Error('not found')
      written.push(...ops)
      return { refs: {}, results: ops.map(() => null), loaded: load.map(({ target }) => ({ id: target, type: types[target], fields: {} })), version: null }
    })
    Object.assign(doc.info, { model: { schema: null } })
    Object.assign(session, { model: { describe: vi.fn(async () => ({ root: 'Clip', types: { Clip: { fields: { start: { kind: 'integer', unit: 'tick' } } }, Paragraph: { fields: { start: { kind: 'integer' } } } } })), batch } })

    const set = (target: string, value: number) => ({ op: 'set', target, field: 'start', value })
    await hostPeer.request('model/batch', { ops: [set('clip:1', 2), set('paragraph:1', 2)], times: 'seconds' })
    expect(written).toEqual([set('clip:1', 2 * SECOND), set('paragraph:1', 2)])
    const refused = await hostPeer.request('model/batch', { ops: [set('clip:1', 3), set('gone:1', 3)], times: 'seconds' }).catch((error: unknown) => error)
    expect((refused as KitRpcError).data).toMatchObject({ code: 'invalid-value', index: 1 })
    expect(written, 'nothing of it was run').toHaveLength(2)
  })

  it('runs an ai/run step whose command only reads (mutates: false) as a read, so a read that changes nothing refreshes nothing (Stage S of PDF usable by hand)', async () => {
    const { hostPeer, session, pending } = await mount(undefined, true)
    await act(async () => {
      for (const waiting of pending.splice(0)) waiting.resolve([...COMMANDS, { ...command('comment.list', ['Comment']), mutates: false }])
    })
    await act(async () => {
      await hostPeer.request('ai/run', { steps: [{ command: 'comment.list' }, { command: 'layer.new' }, { command: 'edit.undo' }], save: false })
    })
    const origin = expect.objectContaining({ kind: 'agent' })
    expect(session.run).toHaveBeenNthCalledWith(1, 'comment.list', {}, null, { origin, reads: true })
    // An edit, and Undo whatever its catalog says, run as before.
    expect(session.run).toHaveBeenNthCalledWith(2, 'layer.new', {}, null, { origin })
    expect(session.run).toHaveBeenNthCalledWith(3, 'edit.undo', {}, null, { origin })
  })

  describe("the person's edit during an agent's step that only reads (mutates: false)", () => {
    /** An `ai/run` whose `comment.list` waits, as a read does behind keys pressed before it, until the person's key has landed. */
    async function reading(steps: string[]) {
      const mounted = await mount(undefined, true)
      await act(async () => {
        for (const waiting of mounted.pending.splice(0)) waiting.resolve([...COMMANDS, { ...command('comment.list', ['Comment']), mutates: false }])
      })
      const heard: Array<{ revision: number; by?: string }> = []
      mounted.hostPeer.on('document/changed', ({ revision, by }) => heard.push({ revision, by }))
      const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      let release: () => void = () => undefined
      const held = new Promise<void>((resolve) => (release = resolve))
      mounted.session.run.mockImplementation(async (id: string) => {
        mounted.ran.push(id)
        if (id === 'comment.list') await held
        else if (id === 'image.crop') throw new Error('broken')
        else mounted.doc.info.revision += 1
        return null
      })
      let answer: Promise<unknown> = Promise.resolve()
      await act(async () => {
        answer = mounted.hostPeer.request('ai/run', { steps: steps.map((id) => ({ command: id })), save: false }).catch((error: unknown) => error)
        await vi.waitFor(() => expect(mounted.ran).toContain('comment.list'))
      })
      // What the run did so far is on the screen, then the person's key.
      await mounted.rerender()
      mounted.doc.info.revision += 1
      await mounted.rerender()
      await settle()
      const during = { heard: [...heard], editedBy: mounted.kit().editedBy }
      release()
      await act(async () => void (await answer))
      await mounted.rerender()
      await settle()
      return { ...mounted, heard, during, answer: await answer }
    }

    it("is no change of the step, and stays the person's", async () => {
      const { answer, heard, kit } = await reading(['comment.list'])
      expect(answer).toEqual({ completed: [{ command: 'comment.list', changed: false, result: null }], saved: false })
      expect(heard).toEqual([{ revision: 1, by: 'person' }])
      expect(kit().editedBy).toBeNull()
    })

    it("does not make the run's own edit before it the person's, nor the person's the run's", async () => {
      const { answer, heard, during, kit } = await reading(['layer.new', 'comment.list'])
      expect(answer).toMatchObject({ completed: [{ command: 'layer.new', changed: true }, { command: 'comment.list', changed: false }] })
      expect(during.heard).toEqual([{ revision: 1, by: 'agent' }, { revision: 2, by: 'person' }])
      expect(heard).toEqual(during.heard)
      expect([during.editedBy, kit().editedBy]).toEqual([null, null])
    })

    it('is not rolled back with the run, whose edits alone are counted', async () => {
      const { answer, ran, doc } = await reading(['layer.new', 'comment.list', 'image.crop'])
      // This engine cannot take back the agent's steps alone, so nothing is undone and the answer says why.
      expect((answer as KitRpcError).data).toMatchObject({ editedMeanwhile: true, completed: [{ command: 'layer.new', changed: true }, { command: 'comment.list', changed: false }] })
      expect(ran).toEqual(['layer.new', 'comment.list', 'image.crop'])
      expect(doc.info.revision).toBe(2)
    })

    // regressions/issue-agent-attribution-ends-with-the-step
    it.each(['the version the run begins at is read', "a later step's file is kept"])("made while %s is the person's", async (preparing) => {
      let release: () => void = () => undefined
      const held = new Promise<void>((resolve) => (release = resolve))
      const waits = vi.fn(async () => held)
      const beginning = preparing.startsWith('the version')
      const agentAttachments: KitSessionOptions['agentAttachments'] = async (id) => (id === 'filter.blur' ? (await waits(), null) : null)
      const mounted = await mount(undefined, false, false, beginning ? {} : { agentAttachments })
      const { doc, session, hostPeer, rerender, kit } = mounted
      if (beginning) {
        Object.assign(doc.info, { changes: true, kdmState: new Uint8Array([1]) })
        Object.assign(session, { model: { version: async () => (await waits(), 'v'), changes: async () => ({ version: 'v', changes: null }) } })
      }
      const heard: Array<{ revision: number; by?: string }> = []
      hostPeer.on('document/changed', ({ revision, by }) => heard.push({ revision, by }))
      const steps = [...(beginning ? [] : [{ command: 'layer.new' }]), { command: 'filter.blur' }]
      let answer: Promise<unknown> = Promise.resolve()
      await act(async () => {
        answer = hostPeer.request('ai/run', { steps, save: false })
        await vi.waitFor(() => expect(waits).toHaveBeenCalled())
      })
      await rerender()
      const made = doc.info.revision
      doc.info.revision += 1
      await rerender()
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      expect(heard.at(-1)).toEqual({ revision: made + 1, by: 'person' })
      expect(kit().editedBy).toBeNull()
      release()
      await act(async () => void (await answer))
      await rerender()
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      // The step itself is the agent's as before.
      expect(heard.at(-1)).toEqual({ revision: made + 2, by: 'agent' })
      expect(kit().editedBy).toEqual({ by: 'agent' })
    })

    // regressions/issue-agent-named-read
    it('gives the name of the read no object the person made meanwhile', async () => {
      const mounted = await mount(undefined, true)
      const { doc, session, hostPeer } = mounted
      await act(async () => {
        for (const waiting of mounted.pending.splice(0)) waiting.resolve([...COMMANDS, { ...command('comment.list', ['Comment']), mutates: false }])
      })
      const made: Array<{ id: string }> = []
      Object.assign(doc.info, { changes: true })
      Object.assign(doc, { modelVersion: async () => 'v', modelChanges: async () => ({ version: 'v', changes: { created: made, changed: [], moved: [], deleted: [] } }) })
      session.run.mockImplementation(async (id: string) => {
        doc.info.revision += 1
        if (id === 'comment.list') made.push({ id: 'layer:person' })
        return null
      })
      const steps = [{ command: 'comment.list', as: 'list' }, { command: 'layer.new', params: { at: '$list' } }]
      const failure = (await hostPeer.request('ai/run', { steps, save: false }).catch((error: unknown) => error)) as KitRpcError
      expect(failure).toMatchObject({ data: { reason: 'invalid-params', command: 'layer.new', step: 1 } })
      expect(session.run.mock.calls.map(([id]) => id)).toEqual(['comment.list'])
      // The same answer from a command that edits still names the one object it made.
      made.length = 0
      session.run.mockImplementation(async (id: string) => {
        doc.info.revision += 1
        if (id === 'layer.new') made.push({ id: 'layer:agent' })
        return null
      })
      await act(async () => void (await hostPeer.request('ai/run', { steps: [{ command: 'layer.new', as: 'top' }, { command: 'image.crop', params: { at: '$top' } }], save: false })))
      expect(session.run).toHaveBeenLastCalledWith('image.crop', { at: 'layer:agent' }, null, expect.anything())
    })

    it("leaves the undo of a run that fails after the read the agent's", async () => {
      const mounted = await mount(undefined, true)
      await act(async () => {
        for (const waiting of mounted.pending.splice(0)) waiting.resolve([...COMMANDS, { ...command('comment.list', ['Comment']), mutates: false }])
      })
      Object.assign(mounted.doc.info, { origins: true })
      const heard: Array<{ revision: number; by?: string }> = []
      mounted.hostPeer.on('document/changed', ({ revision, by }) => heard.push({ revision, by }))
      mounted.session.run.mockImplementation(async (id: string) => {
        if (id !== 'comment.list') {
          mounted.doc.info.revision += 1
          await mounted.rerender()
        }
        return null
      })
      // The read answers no object its name could stand for: the run fails before the last step runs.
      const steps = [{ command: 'layer.new' }, { command: 'comment.list', as: 'list' }, { command: 'layer.new', params: { at: '$list' } }]
      // Outside `act`, so each change is on the screen while its step runs.
      const failure = await mounted.hostPeer.request('ai/run', { steps, save: false }).catch((error: unknown) => error)
      expect(failure).toMatchObject({ data: { completed: [], rolledBack: [{ changed: true }, { changed: false }] } })
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      expect(heard).toEqual([{ revision: 1, by: 'agent' }, { revision: 2, by: 'agent' }])
    })
  })

  it("a kit that opts in (agentSkipsUnchangedPaint) runs each ai/run step so that one which changes neither the revision nor inspect() does not repaint", async () => {
    const { hostPeer, session } = await mount(undefined, false, false, { agentSkipsUnchangedPaint: true })
    await act(async () => {
      await hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }, { command: 'layer.new' }], save: false })
    })
    const origin = expect.objectContaining({ kind: 'agent' })
    expect(session.run).toHaveBeenNthCalledWith(1, 'image.crop', {}, null, { skipUnchangedPaint: true, origin })
    expect(session.run).toHaveBeenNthCalledWith(2, 'layer.new', {}, null, { skipUnchangedPaint: true, origin })
  })

  it('does not save for the agent when the host disables action:save', async () => {
    const { hostPeer, session } = await mount({ disable: ['action:save'] })
    let answer: { saved: boolean } | null = null
    await act(async () => {
      answer = await hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }], save: true })
    })
    expect(session.run).toHaveBeenCalledTimes(1)
    expect(answer!.saved).toBe(false)
    expect(session.save).not.toHaveBeenCalled()
  })

  describe("a host's change (ai/run with origin system)", () => {
    const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

    it('runs each step as the system origin with its label, tells the host by system, and says the app edited it, not the agent', async () => {
      const { hostPeer, session, kit, rerender } = await mount()
      const heard: unknown[] = []
      hostPeer.on('document/changed', (params) => heard.push(params))
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }], save: false, origin: 'system', originLabel: 'emailsync' })
      })
      await settle()
      // KDM `system(label)`: no step of the person's undo history or of an agent's (KitModel M12a).
      expect(session.run).toHaveBeenCalledWith('layer.new', {}, null, { origin: { kind: 'system', principal: 'kdm', label: 'emailsync' } })
      expect(kit().editedBy).toEqual({ by: 'system', originLabel: 'emailsync' })
      expect(heard.at(-1)).toEqual({ dirty: true, revision: 1, title: 'a.psd', by: 'system', originLabel: 'emailsync' })
      // The person's next edit is theirs again.
      await act(async () => void (await kit().run('image.crop')))
      await rerender()
      await settle()
      expect(kit().editedBy).toBeNull()
      expect(heard.at(-1)).toEqual({ dirty: true, revision: 2, title: 'a.psd', by: 'person' })
    })

    // regressions/issue-host-run-in-open-editor
    it('runs the steps in the published form when the host says they are in it, and only a host may say so', async () => {
      const { hostPeer, session } = await mount()
      const step = { steps: [{ command: 'layer.new' }], save: false }
      await act(async () => {
        await hostPeer.request('ai/run', { ...step, origin: 'system', originLabel: 'emailsync', form: 'published' })
      })
      await settle()
      expect(session.run).toHaveBeenLastCalledWith('layer.new', {}, null, { origin: { kind: 'system', principal: 'kdm', label: 'emailsync' }, published: true })
      const ran = session.run.mock.calls.length
      for (const params of [
        { ...step, origin: 'system', form: 'editor' },
        { ...step, form: 'published' },
      ]) {
        const failure = await hostPeer.request('ai/run', params as never).catch((error: unknown) => error)
        expect(failure, JSON.stringify(params)).toBeInstanceOf(KitRpcError)
        expect((failure as KitRpcError).code, JSON.stringify(params)).toBe(-32602)
      }
      expect(session.run.mock.calls.length).toBe(ran)
    })

    it('labels the change host when the host names no feature, and an agent step still says agent', async () => {
      const { hostPeer, session, kit } = await mount()
      const heard: unknown[] = []
      hostPeer.on('document/changed', (params) => heard.push(params))
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }], save: false, origin: 'system' })
      })
      await settle()
      expect(session.run).toHaveBeenLastCalledWith('layer.new', {}, null, { origin: { kind: 'system', principal: 'kdm', label: 'host' } })
      expect(kit().editedBy).toEqual({ by: 'system', originLabel: 'host' })
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }], save: false })
      })
      await settle()
      expect(kit().editedBy).toEqual({ by: 'agent' })
      expect(heard.at(-1)).toEqual({ dirty: true, revision: 2, title: 'a.psd', by: 'agent' })
    })

    it('refuses an origin other than system, a malformed label, a label without the origin, and a host change on the draft, running nothing', async () => {
      const { hostPeer, session, draftRan } = await mount()
      const step = { steps: [{ command: 'layer.new' }], save: false }
      for (const params of [
        { ...step, origin: 'agent' },
        { ...step, origin: 'person' },
        { ...step, origin: 'system', originLabel: 'mail sync' },
        { ...step, origin: 'system', originLabel: '' },
        { ...step, origin: 'system', originLabel: 'x'.repeat(65) },
        { ...step, originLabel: 'emailsync' },
        { ...step, origin: 'system', draft: true },
      ]) {
        const failure = await hostPeer.request('ai/run', params as never).catch((error: unknown) => error)
        expect(failure, JSON.stringify(params)).toBeInstanceOf(KitRpcError)
        expect((failure as KitRpcError).code, JSON.stringify(params)).toBe(-32602)
      }
      expect(session.run).not.toHaveBeenCalled()
      expect(draftRan).toEqual([])
    })
  })

  it("answers an engine's refusal of a step's parameters with reason invalid-params and its errors, the message without them (kition_kit::schema::refusal)", async () => {
    const { hostPeer, session } = await mount()
    const errors = [{ path: '/values/Nmae', message: '`values` names no field `Nmae`', expected: 'a field of the table: Name, Email' }]
    session.run.mockRejectedValueOnce(new KitParamsError(errors[0].message, errors))
    const failure = await hostPeer.request('ai/run', { steps: [{ command: 'layer.new', params: { values: { Nmae: 'a' } } }], save: false }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(KitRpcError)
    expect(failure).toMatchObject({ code: -32000, data: { reason: 'invalid-params', command: 'layer.new', step: 0, errors } })
    expect((failure as Error).message).toBe('step 0 (`layer.new`) failed: `values` names no field `Nmae`')
  })

  it('serves kdmState/info from the engine\'s docId when the host declares the KDM state capability', async () => {
    const docId = vi.fn(async () => 'doc-77')
    const { session } = fakeSession(false)
    fake.session = { ...session, kdmState: { docId } }

    const channel = new MessageChannel()
    const hostPeer = new KitPeer(channel.port1, 'h') as HostPeer
    const connection = connectHost({ id: 'kit.test', version: '1', capabilities: ['kdm-state'] })
    window.dispatchEvent(new MessageEvent('message', { source: window, data: { kitionKitUi: 1, protocol: KIT_UI_PROTOCOL }, ports: [channel.port2] }))
    const initialized = hostPeer.request('ui/initialize', {
      protocol: KIT_UI_PROTOCOL,
      host: { name: 'host', version: '1' },
      document: { path: 'a.psd', name: 'a.psd', bytes: new ArrayBuffer(1), version: 'v1' },
      theme: { colorScheme: 'light', tokens: {} },
      locale: 'en-US',
      shortcuts: [],
      capabilities: ['kdm-state'],
    })
    const host = await connection
    const manifest = { kitId: 'kit.test' } as KitModuleManifest
    function Probe({ connection }: { connection: HostConnection }) {
      useKitSession(connection, manifest, () => null)
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(<Probe connection={host} />))
    await initialized

    expect(await hostPeer.request('kdmState/info', {})).toEqual({ docId: 'doc-77' })
    expect(docId).toHaveBeenCalled()

    act(() => root.unmount())
    host.close()
    hostPeer.close()
  })

  it('checks the file at once when the host says it changed (document/fileChanged)', async () => {
    const { hostPeer, session } = await mount()
    expect(session.checkFile).not.toHaveBeenCalled()
    hostPeer.notify('document/fileChanged', { version: 'v2' })
    await vi.waitFor(() => expect(session.checkFile).toHaveBeenCalledTimes(1))
  })

  describe("the agent's draft", () => {
    it('runs ai/run with draft: true on the draft, leaving the document alone, and merges it on request', async () => {
      const { hostPeer, session, ran, draftRan, draftEngine } = await mount()
      const heard: unknown[] = []
      hostPeer.on('draft/changed', (info) => heard.push(info))
      const changed: unknown[] = []
      hostPeer.on('document/changed', (state) => changed.push(state))
      expect(await hostPeer.request('draft/state', {})).toEqual({ state: 'none', revision: null, version: null })
      const answer = await hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }, { command: 'layer.new' }], save: true, draft: true })
      expect(answer).toEqual({ completed: [{ command: 'image.crop', changed: true, result: { ok: true } }, { command: 'layer.new', changed: true, result: { ok: true } }], saved: false })
      expect(draftRan).toEqual(['image.crop', 'layer.new'])
      expect(ran).toEqual([])
      expect(session.save).not.toHaveBeenCalled()
      expect(session.draft.open).toHaveBeenCalledTimes(1)
      expect(await hostPeer.request('ai/inspect', { draft: true })).toMatchObject({ revision: 2, summary: expect.stringContaining('draft'), draft: { state: 'open', revision: 2, version: expect.stringMatching(/./) } })
      // `document/check` checks the document, or with `draft: true` the agent's draft.
      expect((await hostPeer.request('document/check', {})).diagnostics.map((found) => found.code)).toEqual(['test.live'])
      expect((await hostPeer.request('document/check', { draft: true })).diagnostics.map((found) => found.code)).toEqual(['test.draft'])
      expect(await hostPeer.request('draft/ready', {})).toEqual({ state: 'ready', revision: 2, version: expect.stringMatching(/./) })

      const merged = await act(async () => hostPeer.request('draft/merge', { origin: { kind: 'agent', principal: 'user:a', label: 'Merged' }, schema: { kdm: 1 } }))
      expect(merged).toEqual({ merged: true, summary: expect.objectContaining({ changed: [expect.objectContaining({ id: 'p' })] }) })
      expect(session.draft.merge).toHaveBeenCalledWith(expect.any(ArrayBuffer), expect.any(ArrayBuffer), { kind: 'agent', principal: 'user:a', label: 'Merged' })
      expect(draftEngine.dispose).toHaveBeenCalled()
      await vi.waitFor(() => expect(heard.map((info) => (info as { state: string }).state)).toEqual(['open', 'open', 'ready', 'none']))
      expect(await hostPeer.request('draft/state', {})).toEqual({ state: 'none', revision: null, version: null })
    })

    // regressions (kition-motion, 2026-12-11): an agent's run on the draft ran with no origin, so
    // the kit served it the person's editor commands and refused the agent's forms.
    it("runs an agent's steps on the draft as the agent, as on the document", async () => {
      const { hostPeer, draftEngine } = await mount()
      await hostPeer.request('ai/run', { steps: [{ command: 'image.crop', params: { x: 1 } }], save: false, draft: true })
      expect(draftEngine.execute).toHaveBeenCalledWith('image.crop', { x: 1 }, expect.objectContaining({ kind: 'agent', label: 'ai/run' }))
    })

    it("runs a call on the draft in an editor state of the agent's own, a new one each call, each step with its context", async () => {
      const { hostPeer, draftEngine } = await mount()
      Object.assign(draftEngine.info, { context: true })
      const states: Array<string | null> = []
      draftEngine.execute.mockImplementation((async (_id: string, _params: unknown, _origin: unknown, agent?: { state: { state: string | null } }) => {
        states.push(agent ? agent.state.state : 'none given')
        if (agent) agent.state.state = `after ${states.length}`
        return null
      }) as never)
      const steps = [{ command: 'layer.new', context: { part: { id: 'p2' } } }, { command: 'image.crop' }]
      await hostPeer.request('ai/run', { steps, save: false, draft: true })
      await hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }], save: false, draft: true })
      expect(states).toEqual([null, 'after 1', null])
      expect(draftEngine.execute).toHaveBeenNthCalledWith(1, 'layer.new', {}, expect.anything(), expect.objectContaining({ set: { part: { id: 'p2' } } }))
    })

    describe('a run on it that fails (KHP A53)', () => {
      /** A draft that keeps what each command made in `made`; `image.crop` fails, and undo takes the last one back while there is one. */
      async function drafting() {
        const mounted = await mount()
        const { draftEngine, hostPeer } = mounted
        const made: string[] = []
        const fails = { crop: true, undo: false }
        saysWhatChanged(draftEngine, () => made)
        draftEngine.execute.mockImplementation(async (id: string) => {
          if (id === 'image.crop' && fails.crop) throw new Error('broken')
          if (id === 'edit.undo') {
            if (fails.undo || !made.pop()) return '{}'
          } else made.push(id)
          draftEngine.info.revision += 1
          return '{}'
        })
        const heard: string[] = []
        hostPeer.on('draft/changed', (info) => heard.push(info.state))
        const run = (...commands: string[]) => hostPeer.request('ai/run', { steps: commands.map((id) => ({ command: id })), save: false, draft: true }).catch((error: unknown) => error)
        return { ...mounted, made, heard, run, fails }
      }

      it('leaves the draft as it was, so the run can be made again whole', async () => {
        const { hostPeer, draftEngine, made, heard, run, fails } = await drafting()
        await run('filter.blur')
        await hostPeer.request('draft/ready', {})
        const failure = (await run('layer.new', 'filter.blur', 'image.crop')) as KitRpcError
        expect(made).toEqual(['filter.blur'])
        expect(failure.message).toBe('step 2 (`image.crop`) failed on the draft: broken The 2 step(s) before it were rolled back: the draft is as it was before the run.')
        const step = (id: string) => ({ command: id, changed: true, result: {} })
        expect(failure.data).toEqual({ command: 'image.crop', step: 2, completed: [], rolledBack: [step('layer.new'), step('filter.blur')] })
        // Each step is undone as the agent's own, and a draft that did not change keeps its state.
        expect(draftEngine.execute).toHaveBeenLastCalledWith('edit.undo', { scope: 'agent' }, expect.objectContaining({ kind: 'agent', label: 'ai/run' }))
        expect(await hostPeer.request('draft/state', {})).toMatchObject({ state: 'ready' })
        expect(heard).toEqual(['open', 'open', 'ready'])
        fails.crop = false
        await run('layer.new', 'filter.blur', 'image.crop')
        expect(made).toEqual(['filter.blur', 'layer.new', 'filter.blur', 'image.crop'])
      })

      it('says which steps stay when they cannot be taken back, and that the draft changed', async () => {
        const { made, heard, run, fails } = await drafting()
        fails.undo = true
        const failure = (await run('layer.new', 'image.crop')) as KitRpcError
        expect(made).toEqual(['layer.new'])
        expect(failure.message).toContain('they stay in the draft')
        expect(failure.data).toMatchObject({ step: 1, completed: [{ command: 'layer.new' }] })
        expect(heard).toEqual(['open', 'open'])
      })

      // A kit that joins an agent's step to the undo step before it (typing) undoes both at once.
      describe('takes back no step of an earlier run when the kit undoes', () => {
        it.each([
          { joined: 'two of its steps', earlier: 'layer.new', steps: ['layer.new', 'filter.blur', 'image.crop'] },
          { joined: 'its three steps', earlier: 'layer.new', steps: ['layer.new', 'filter.blur', 'filter.blur', 'image.crop'] },
          { joined: 'nothing of a step that left no undo step and the others', earlier: 'layer.new', steps: ['view.zoomIn', 'image.crop'] },
        ])('$joined together', async ({ earlier, steps }) => {
          const { hostPeer, draftEngine } = await mount()
          const engine = joining(draftEngine.info, ['filter.blur'])
          saysWhatChanged(draftEngine, () => engine.made)
          draftEngine.execute.mockImplementation(engine.run as never)
          const run = (commands: string[]) => hostPeer.request('ai/run', { steps: commands.map((id) => ({ command: id })), save: false, draft: true }).catch((error: unknown) => error)
          await run([earlier])
          await hostPeer.request('draft/ready', {})
          const failure = (await run(steps)) as KitRpcError
          expect(engine.made).toEqual([earlier])
          expect(failure.message).toContain('the draft is as it was before the run')
          expect(failure.data).toMatchObject({ completed: [], rolledBack: steps.slice(0, -1).map((id) => ({ command: id })) })
          expect(await hostPeer.request('draft/state', {})).toMatchObject({ state: 'ready' })
        })
      })

      describe('never says the draft is as it was when the kit undoes its first step together with', () => {
        it.each([
          { redoes: true, holds: ['layer.new', 'filter.blur'], says: 'they stay in the draft' },
          { redoes: false, holds: [], says: 'is not known' },
        ])("an earlier run's (redone: $redoes)", async ({ redoes, holds, says }) => {
          const { hostPeer, draftEngine } = await mount()
          const engine = joining(draftEngine.info, ['filter.blur'], redoes)
          saysWhatChanged(draftEngine, () => engine.made)
          draftEngine.execute.mockImplementation(engine.run as never)
          const run = (commands: string[]) => hostPeer.request('ai/run', { steps: commands.map((id) => ({ command: id })), save: false, draft: true }).catch((error: unknown) => error)
          await run(['layer.new'])
          await hostPeer.request('draft/ready', {})
          const failure = (await run(['filter.blur', 'image.crop'])) as KitRpcError
          expect(engine.made).toEqual(holds)
          expect(failure.message).toContain(says)
          expect(failure.message).not.toContain('as it was before the run.')
          expect(failure.data).toEqual({ command: 'image.crop', step: 1, ...(redoes ? { completed: [{ command: 'filter.blur', changed: true, result: null }] } : {}) })
          // The draft changed: it is the agent's again, and the host hears it.
          expect(await hostPeer.request('draft/state', {})).toMatchObject({ state: 'open' })
        })
      })

      it('does not say the draft is as it was on an engine that cannot say what changed', async () => {
        const { hostPeer, draftEngine } = await mount()
        const engine = joining(draftEngine.info, [])
        draftEngine.execute.mockImplementation(engine.run as never)
        const failure = (await hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }, { command: 'image.crop' }], save: false, draft: true }).catch((error: unknown) => error)) as KitRpcError
        expect(failure.message).toContain('is not known')
        expect(failure.data).toEqual({ command: 'image.crop', step: 1 })
      })

      it('is compared, merged and edited by another call only before it began or after it was taken back', async () => {
        const { hostPeer, draftEngine, made, run, session } = await drafting()
        await run('filter.blur')
        const seen: string[][] = []
        draftEngine.kdmStateExport.mockImplementation(async () => {
          seen.push([...made])
          return { changes: new ArrayBuffer(0), blobs: new ArrayBuffer(0) }
        })
        const failing = run('layer.new', 'image.crop')
        const next = run('filter.blur')
        const merged = act(async () => hostPeer.request('draft/merge', { origin: { kind: 'agent', principal: 'user:a' } }))
        await Promise.all([failing, next, merged])
        expect(seen).toEqual([['filter.blur', 'filter.blur']])
        expect(session.draft.merge).toHaveBeenCalledTimes(1)
      })
    })

    it('tells the kit of a merged draft (draftMerged), and of none when the merge is refused', async () => {
      const draftMerged = vi.fn()
      const { hostPeer } = await mount(undefined, false, false, { draftMerged })
      await hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }], save: false, draft: true })
      await act(async () => hostPeer.request('draft/merge', { origin: { kind: 'agent', principal: 'user:a' } }))
      expect(draftMerged).toHaveBeenCalledTimes(1)
      expect(draftMerged).toHaveBeenCalledWith({ summary: expect.objectContaining({ changed: [expect.objectContaining({ id: 'p' })] }) })
      const viewer = await mount(undefined, false, true, { draftMerged })
      await viewer.hostPeer.request('draft/merge', { origin: { kind: 'agent', principal: 'u' } }).catch(() => undefined)
      expect(draftMerged).toHaveBeenCalledTimes(1)
    })

    it('runs object-model batches with draft: true on the draft, and lists draft-model', async () => {
      const fakes = fakeSession(false)
      const documentBatch = vi.fn(async () => ({ refs: {}, results: [null], loaded: [], version: null }))
      Object.assign(fakes.doc.info, { model: { schema: null } })
      Object.assign(fakes.session, { model: { describe: vi.fn(async () => ({ root: 'Page' })), batch: documentBatch } })
      fake.session = fakes.session
      const { hostPeer, initialized, host } = await connect()
      const current: { session: ReturnType<typeof useKitSession<null>> | null } = { session: null }
      function Probe({ connection }: { connection: HostConnection }) {
        current.session = useKitSession(connection, { kitId: 'kit.test' } as KitModuleManifest, () => null)
        return null
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe connection={host} />))
      cleanups.push(() => {
        act(() => root.unmount())
        host.close()
        hostPeer.close()
      })
      expect((await initialized).capabilities).toEqual(expect.arrayContaining(['model', 'draft', 'draft-model', 'check']))
      // Reading the draft before there is one is refused; a write opens it.
      const early = await hostPeer.request('model/batch', { ops: [], load: [{ target: 'root' }], draft: true }).catch((error: unknown) => error)
      expect(String((early as Error).message)).toContain('no draft')
      const set = { op: 'set', target: 'root', field: 'title', value: 'Q3' }
      const answer = await hostPeer.request('model/batch', { origin: { kind: 'agent', principal: 'local' }, ops: [set], draft: true })
      expect(answer.results).toEqual([null])
      expect(fakes.draftEngine.modelBatch).toHaveBeenCalledWith({ origin: { kind: 'agent', principal: 'local' }, ops: [set] })
      expect(documentBatch).not.toHaveBeenCalled()
      expect(await hostPeer.request('draft/state', {})).toMatchObject({ state: 'open' })
      await hostPeer.request('model/batch', { ops: [set] })
      expect(documentBatch).toHaveBeenCalledTimes(1)
    })

    it('refuses a host-hidden step on the draft, and any draft on a read-only document', async () => {
      const hidden = await mount({ hide: ['menu:Filter'] })
      const failure = await hidden.hostPeer.request('ai/run', { steps: [{ command: 'filter.blur' }], save: false, draft: true }).catch((error: unknown) => error)
      expect((failure as KitRpcError).data).toMatchObject({ reason: 'not-allowed' })
      expect(hidden.session.draft.open).not.toHaveBeenCalled()
      const viewer = await mount(undefined, false, true)
      const refused = await viewer.hostPeer.request('ai/run', { steps: [{ command: 'view.zoomIn' }], save: false, draft: true }).catch((error: unknown) => error)
      expect((refused as KitRpcError).data).toMatchObject({ reason: 'read-only' })
      expect(viewer.session.draft.open).not.toHaveBeenCalled()
      expect((await viewer.hostPeer.request('draft/merge', { origin: { kind: 'agent', principal: 'u' } }).catch((error: unknown) => error)) as KitRpcError).toMatchObject({ data: { reason: 'read-only' } })
    })
  })

  describe("an agent step's lease (agentLeaseScope)", () => {
    const alice: KitLease = { scope: '*', holder: { principalId: 'p1', name: 'Alice', self: false } }
    /** A host serving leases: records the calls in order beside the steps the engine ran. */
    async function leased(options: KitSessionOptions, acquire?: (params: { scope: string; ttl?: number }) => unknown, capabilities = ['lease']) {
      const mounted = await mount(undefined, false, false, options, null, capabilities)
      const calls: string[] = []
      const notices: KitNotifications['host/notify'][] = []
      mounted.hostPeer.handle('host/leases', () => ({ leases: [] }))
      mounted.hostPeer.handle('host/leaseAcquire', (params) => {
        calls.push(`acquire ${params.scope} ${params.ttl ?? '-'}`)
        return acquire ? (acquire(params) as { lease: KitLease | null }) : { lease: { scope: params.scope, holder: { principalId: 'me', name: 'Me', self: true } } }
      })
      mounted.hostPeer.handle('host/leaseRelease', (params) => {
        calls.push(`release ${params.scope}`)
        return {}
      })
      mounted.hostPeer.on('host/notify', (notice) => notices.push(notice))
      mounted.session.run.mockImplementation(async (id: string) => {
        calls.push(`run ${id}`)
        mounted.doc.info.revision += 1
        return null
      })
      return { ...mounted, calls, notices }
    }
    const rewrites = (command: string) => (command === 'image.crop' ? '*' : null)

    it('guards a declared comment command with its thread lease, including a host refusal', async () => {
      const { hostPeer, session } = await mount(undefined, false, true, { agentLeaseScope: () => 'thread:42' }, { canComment: true, commentCommands: ['layer.new'] }, ['lease'])
      const calls: string[] = []
      let denied = false
      hostPeer.handle('host/leases', () => ({ leases: [] }))
      hostPeer.handle('host/leaseAcquire', ({ scope }) => {
        calls.push('take ' + scope)
        if (denied) throw new KitRpcError(-32000, 'read-only', { reason: 'read-only' })
        return { lease: { scope, holder: { principalId: 'carol', name: 'Carol', self: true } } }
      })
      hostPeer.handle('host/leaseRelease', () => { calls.push('release'); return {} })
      session.run.mockImplementation(async () => { calls.push('edit'); return null })
      const run = () => hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }], save: false })
      await act(async () => { await run() })
      expect(calls).toEqual(['take thread:42', 'edit', 'release'])
      denied = true
      await act(async () => { await expect(run()).rejects.toMatchObject({ data: { reason: 'read-only', step: 0 } }) })
      expect(calls).toEqual(['take thread:42', 'edit', 'release', 'take thread:42'])
    })

    it('takes the lease the kit names before the step and releases it after, through the host', async () => {
      const scope = vi.fn(rewrites)
      const { hostPeer, calls } = await leased({ agentLeaseScope: scope, agentLeaseTtl: 15_000 })
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }, { command: 'image.crop', params: { x: 1 } }], save: false })
      })
      expect(calls).toEqual(['run layer.new', 'acquire * 15000', 'run image.crop', 'release *'])
      expect(scope).toHaveBeenNthCalledWith(2, 'image.crop', { x: 1 }, expect.objectContaining({ info: expect.any(Object) }))
    })

    /** `leased` over an engine with the object model, whose batches are recorded beside the calls. */
    async function batched(options: KitSessionOptions, acquire?: (params: { scope: string }) => unknown) {
      const mounted = await leased(options, acquire)
      Object.assign(mounted.doc.info, { model: { schema: null } })
      Object.assign(mounted.session, {
        model: {
          batch: vi.fn(async () => {
            mounted.calls.push('batch')
            return { results: [] }
          }),
        },
      })
      return mounted
    }

    it("runs an agent's batch under the leases its commands need, all taken before it and released after", async () => {
      const { hostPeer, calls } = await batched({ agentLeaseScope: rewrites })
      const ops = [{ op: 'set', target: 'root', field: 'title', value: 'Q3' }, { op: 'command', id: 'image.crop' }, { op: 'command', id: 'image.crop' }]
      await act(async () => {
        await hostPeer.request('model/batch', { ops })
      })
      expect(calls).toEqual(['acquire * -', 'batch', 'release *'])
    })

    it("runs nothing of an agent's batch while another session holds the document", async () => {
      const { hostPeer, calls, notices } = await batched({ agentLeaseScope: rewrites }, () => {
        throw new KitRpcError(-32000, 'held', { reason: LEASE_HELD_REASON, lease: alice })
      })
      const failure = await act(async () => hostPeer.request('model/batch', { ops: [{ op: 'command', id: 'layer.new' }, { op: 'command', id: 'image.crop' }] }).catch((error: unknown) => error))
      expect((failure as Error).message).toContain('Alice holds the lease')
      expect((failure as KitRpcError).data).toMatchObject({ index: 1 })
      // The whole document held: an operation that needs no lease of its own is refused too.
      hostPeer.notify('lease/changed', { leases: [alice] })
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      const plain = await act(async () => hostPeer.request('model/batch', { ops: [{ op: 'set', target: 'root', field: 'title', value: 'Q3' }] }).catch((error: unknown) => error))
      expect((plain as Error).message).toContain('Alice holds the lease')
      expect(calls).toEqual(['acquire * -'])
      expect(notices.length).toBe(2)
      // A read needs no lease.
      await act(async () => hostPeer.request('model/batch', { ops: [], load: [{ target: 'root' }] }))
      expect(calls).toEqual(['acquire * -', 'batch'])
    })

    // regressions/issue-agent-batch-object-lease
    it("holds the leases the kit names for the objects an agent's batch writes, once each, and lets them go after", async () => {
      const asked = vi.fn((op: Record<string, unknown>) => (op.op === 'delete' ? ['shape:2', 'shape:3'] : [`${op.target}`]))
      const { hostPeer, calls } = await batched({ agentLeaseScope: () => 'shape:9', agentObjectScopes: asked })
      const ops = [{ op: 'set', target: 'shape:1', field: 'x', value: 1 }, { op: 'raw', target: 'shape:1' }, { op: 'delete', target: 'shape:2' }, { op: 'command', id: 'layer.new' }]
      await act(async () => {
        await hostPeer.request('model/batch', { ops })
      })
      expect(asked.mock.calls.map(([op]) => op.op)).toEqual(['set', 'raw', 'delete'])
      expect(calls).toEqual(['acquire shape:1 -', 'acquire shape:2 -', 'acquire shape:3 -', 'acquire shape:9 -', 'batch', 'release shape:9', 'release shape:3', 'release shape:2', 'release shape:1'])
    })

    it("holds the whole document for an agent's object operation the kit cannot place", async () => {
      const create = { op: 'create', type: 'Shape', in: 'root.shapes', fields: {} }
      const failing = () => {
        throw new Error('no such object')
      }
      for (const options of [{}, { agentLeaseScope: rewrites }, { agentObjectScopes: () => null }, { agentObjectScopes: () => [] }, { agentObjectScopes: failing }] as KitSessionOptions[]) {
        const { hostPeer, calls } = await batched(options)
        await act(async () => {
          await hostPeer.request('model/batch', { ops: [{ op: 'command', id: 'layer.new' }, create] })
        })
        expect(calls).toEqual(['acquire * -', 'batch', 'release *'])
      }
    })

    it("refuses an agent's object operation on what another session holds, and one it cannot place while anything is held", async () => {
      const bob: KitLease = { scope: 'shape:1', holder: { principalId: 'p2', name: 'Bob', self: false } }
      const { hostPeer, calls, notices } = await batched({ agentLeaseScope: rewrites, agentObjectScopes: (op) => (op.op === 'create' ? null : [`${op.target}`]) })
      hostPeer.notify('lease/changed', { leases: [bob] })
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      const send = (ops: Array<Record<string, unknown>>) => act(async () => hostPeer.request('model/batch', { ops }).catch((error: unknown) => error))
      const free = { op: 'set', target: 'shape:2', field: 'x', value: 1 }
      const held = await send([free, { op: 'delete', target: 'shape:1' }])
      expect((held as KitRpcError).message).toContain('Bob holds the lease on `shape:1`')
      expect((held as KitRpcError).data).toMatchObject({ index: 1 })
      const unplaced = await send([{ op: 'create', type: 'Shape', in: 'root.shapes', fields: {} }])
      expect((unplaced as KitRpcError).data).toMatchObject({ index: 0 })
      expect(calls).toEqual([])
      expect(notices).toHaveLength(2)
      await send([free])
      expect(calls).toEqual(['acquire shape:2 -', 'batch', 'release shape:2'])
    })

    // regressions/issue-agent-lease-unknown
    it("holds the whole document for an agent's edit the kit cannot place, alone and in a batch", async () => {
      const failing = () => {
        throw new Error('no such object')
      }
      const { hostPeer, calls } = await batched({ agentLeaseScope: failing })
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }], save: false })
        await hostPeer.request('model/batch', { ops: [{ op: 'command', id: 'layer.new' }] })
        // Undo edits, whatever the catalogue says.
        await hostPeer.request('ai/run', { steps: [{ command: 'edit.undo' }], save: false })
      })
      expect(calls).toEqual(['acquire * -', 'run layer.new', 'release *', 'acquire * -', 'batch', 'release *', 'acquire * -', 'run edit.undo', 'release *'])
    })

    it('releases the lease when the step fails', async () => {
      const { hostPeer, calls, session } = await leased({ agentLeaseScope: rewrites })
      session.run.mockImplementation(async (id: string) => {
        calls.push(`run ${id}`)
        throw new Error('broken')
      })
      const failure = await act(async () => hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }], save: false }).catch((error: unknown) => error))
      expect((failure as Error).message).toContain('step 0 (`image.crop`) failed')
      expect(calls).toEqual(['acquire * -', 'run image.crop', 'release *'])
    })

    it('refuses a step whose lease another session holds, running nothing, and tells the person', async () => {
      const { hostPeer, calls } = await leased({ agentLeaseScope: rewrites }, () => {
        throw new KitRpcError(-32000, 'held', { reason: LEASE_HELD_REASON, lease: alice })
      })
      const failure = await act(async () => hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }, { command: 'image.crop' }, { command: 'filter.blur' }], save: false }).catch((error: unknown) => error))
      expect(failure).toBeInstanceOf(KitRpcError)
      expect((failure as KitRpcError).message).toContain('Alice holds the lease')
      expect((failure as KitRpcError).data).toEqual({ reason: LEASE_HELD_REASON, command: 'image.crop', step: 1, scope: '*', holder: alice.holder })
      // The steps before ran; the refused one and the rest did not, and nothing is released.
      expect(calls).toEqual(['run layer.new', 'acquire * -'])
    })

    it('shows the person a notice naming who holds the lease', async () => {
      const { hostPeer, notices } = await leased({ agentLeaseScope: rewrites }, () => {
        throw new KitRpcError(-32000, 'held', { reason: LEASE_HELD_REASON, lease: alice })
      })
      await act(async () => hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }], save: false }).catch(() => undefined))
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      expect(notices).toEqual([{ level: 'warning', title: expect.stringContaining('Alice') }])
    })

    it('sends the resolved holder color when the host refuses a thread lease', async () => {
      const scope = 'thread:42'
      const holder = { ...alice.holder, color: '#aBc' }
      const { hostPeer, calls, notices } = await leased({ agentLeaseScope: () => scope }, () => {
        throw new KitRpcError(-32000, 'held', { reason: LEASE_HELD_REASON, lease: { scope, holder } })
      })
      await act(async () => {
        await expect(hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }], save: false })).rejects.toMatchObject({
          data: { reason: LEASE_HELD_REASON, step: 0, scope, holder },
        })
      })
      expect(calls).toEqual(['acquire thread:42 -'])
      expect(notices).toEqual([{ level: 'warning', title: expect.stringContaining('Alice'), color: '#aabbcc' }])
    })

    it("refuses an edit with no lease of its own while another session holds the whole document; what does not edit runs", async () => {
      const { hostPeer, calls, notices } = await leased({ agentLeaseScope: rewrites }, undefined, ['lease', 'notice-color'])
      // The session hears the document's leases from the start, before any step.
      hostPeer.notify('lease/changed', { leases: [alice] })
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      const failure = await act(async () => hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }], save: false }).catch((error: unknown) => error))
      expect((failure as KitRpcError).data).toMatchObject({ reason: LEASE_HELD_REASON, command: 'layer.new', step: 0, scope: '*' })
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'edit.undo' }], save: false })
      })
      expect(calls).toEqual(['run edit.undo'])
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      expect(notices).toHaveLength(1)
      expect(notices[0]).toMatchObject({ title: expect.stringContaining('Alice'), color: personColor(alice.holder.principalId) })
    })

    it('treats an error asking for the scope as the whole document', async () => {
      const { hostPeer, calls } = await leased({
        agentLeaseScope: () => {
          throw new Error('no extra')
        },
      })
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }], save: false })
      })
      expect(calls).toEqual(['acquire * -', 'run image.crop', 'release *'])
    })

    it('asks nothing for what a read-only document runs when the kit cannot say, whatever its flag', async () => {
      const { hostPeer, calls } = await leased({
        agentLeaseScope: () => {
          throw new Error('no extra')
        },
      })
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'view.zoomIn' }], save: false })
      })
      expect(calls).toEqual(['run view.zoomIn'])
    })

    it('runs what a read-only document runs while another session holds the whole document', async () => {
      const { hostPeer, calls } = await leased({ agentLeaseScope: rewrites })
      hostPeer.notify('lease/changed', { leases: [alice] })
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'view.zoomIn' }], save: false })
      })
      expect(calls).toEqual(['run view.zoomIn'])
    })

    it('asks nothing when the host serves no leases, or for the draft', async () => {
      const scope = vi.fn(rewrites)
      const { hostPeer, calls, draftRan } = await leased({ agentLeaseScope: scope }, undefined, [])
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }], save: false })
      })
      expect(calls).toEqual(['run image.crop'])
      const leasing = await leased({ agentLeaseScope: scope })
      await act(async () => {
        await leasing.hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }], save: false, draft: true })
      })
      expect(leasing.draftRan).toEqual(['image.crop'])
      expect(leasing.calls).toEqual([])
      expect(scope).not.toHaveBeenCalled()
      expect(draftRan).toEqual([])
    })
  })

  // sdk.agent.export-outputs/open-editor
  describe("the files an agent's run answers as outputs (E16, ai/takeOutput)", () => {
    /** An engine that keeps `files` by id until they are taken whole. */
    const keeping = () => {
      const files = new Map<string, number[]>()
      const takeOutput = vi.fn(async (id: string, max = Infinity) => {
        const left = files.get(id)
        if (!left) throw new Error(`there is no output ${id}`)
        const chunk = left.splice(0, max)
        if (!left.length) files.delete(id)
        return new Uint8Array(chunk)
      })
      let made = 0
      const make = () => {
        const id = `out-${(made += 1)}`
        files.set(id, [1, 2, 3, 4, 5])
        return JSON.stringify({ outputs: [{ id, suggestedName: 'Song.wav', mime: 'audio/wav', size: 5 }] })
      }
      return { files, takeOutput, make }
    }
    const taken = async (peer: HostPeer, output: string, options: { max?: number; draft?: boolean } = {}) => [...new Uint8Array((await peer.request('ai/takeOutput', { output, ...options })).bytes)]
    const exporting = { steps: [{ command: 'image.crop' }], save: false }

    it('are handed over in chunks, and dropped by the next run', async () => {
      const { hostPeer, doc, session, kit } = await mount()
      const engine = keeping()
      Object.assign(doc, { takeOutput: engine.takeOutput })
      session.run.mockImplementation(async () => engine.make())
      await act(async () => void (await hostPeer.request('ai/run', exporting)))
      expect(await taken(hostPeer, 'out-1', { max: 3 })).toEqual([1, 2, 3])
      expect(await taken(hostPeer, 'out-1', { max: 3 })).toEqual([4, 5])
      await expect(taken(hostPeer, 'out-1')).rejects.toThrow(/no output out-1/)
      await act(async () => void (await hostPeer.request('ai/run', exporting)))
      await act(async () => void (await hostPeer.request('ai/run', exporting)))
      expect([...engine.files.keys()]).toEqual(['out-3'])
      // What the person exports is theirs: no agent's run made it.
      await act(async () => void (await kit().run('image.crop')))
      await expect(taken(hostPeer, 'out-4')).rejects.toThrow(/no output out-4/)
      expect(engine.files.has('out-4')).toBe(true)
    })

    it("come from the agent's draft when it made them", async () => {
      const { hostPeer, draftEngine } = await mount()
      const engine = keeping()
      Object.assign(draftEngine, { takeOutput: engine.takeOutput })
      draftEngine.execute.mockImplementation((async () => engine.make()) as never)
      await act(async () => void (await hostPeer.request('ai/run', { ...exporting, draft: true })))
      await expect(taken(hostPeer, 'out-1')).rejects.toThrow(/no output out-1/)
      expect(await taken(hostPeer, 'out-1', { draft: true })).toEqual([1, 2, 3, 4, 5])
    })
  })

  // regressions/issue-agent-attachment-in-editor
  describe("an agent's command that brings an attachment (agentAttachments)", () => {
    const HASH = 'c'.repeat(64)
    const asset = { asset: `kition-asset:${HASH}`, mime: 'text/plain', name: 'a.txt', size: 2 }
    const agentAttachments: KitSessionOptions['agentAttachments'] = (id, params) =>
      id === 'layer.new' && typeof params.data === 'string'
        ? { files: [{ bytes: new TextEncoder().encode(params.data), mime: 'text/plain', name: 'a.txt' }], params: ([kept]) => ({ table: params.table, asset: kept }) }
        : null
    const given = { command: 'layer.new', params: { table: 'table:1', data: 'hi' } }
    const engineParams = { table: 'table:1', asset }

    async function keeping(services: string[], options: KitSessionOptions = {}) {
      const mounted = await mount(undefined, false, false, { agentAttachments, ...options }, null, services)
      const put: Array<Record<string, unknown>> = []
      mounted.hostPeer.handle('host/service', (request) => {
        put.push(request as never)
        return { hash: HASH } as never
      })
      const batch = vi.fn(async () => ({ refs: {}, results: [null], loaded: [] }))
      Object.assign(mounted.doc.info, { model: { schema: null } })
      Object.assign(mounted.session, { model: { batch } })
      const premiseRead = vi.fn(async () => ({}))
      Object.assign(mounted.doc, { premiseRead })
      return { ...mounted, put, batch, premiseRead }
    }
    const both = ['service:asset.put', 'service:asset.get']

    it('has the host keep the bytes and gives the engine the reference: in a run, a batch and a plan', async () => {
      const { hostPeer, session, put, batch, premiseRead } = await keeping(both)
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [given, { command: 'image.crop', params: { x: 1 } }], save: false })
      })
      expect(put).toEqual([{ service: 'asset.put', params: { bytes: expect.anything(), mime: 'text/plain', name: 'a.txt' } }])
      expect([...((put[0]?.params as { bytes: Uint8Array }).bytes)]).toEqual([104, 105])
      expect(session.run.mock.calls.map(([id, params]) => [id, params])).toEqual([['layer.new', engineParams], ['image.crop', { x: 1 }]])
      const op = { op: 'command', id: given.command, params: given.params }
      await act(async () => {
        await hostPeer.request('model/batch', { ops: [op] })
        await hostPeer.request('ai/premise', { method: 'plan', params: { action: 'begin', ops: [op], steps: [given], step: 1 } })
      })
      expect(batch).toHaveBeenCalledWith({ ops: [{ ...op, params: engineParams }] })
      expect(premiseRead).toHaveBeenCalledWith('plan', { action: 'begin', ops: [{ ...op, params: engineParams }], steps: [{ ...given, params: engineParams }], step: 1 })
    })

    it("does the same on the agent's draft", async () => {
      const { hostPeer, draftEngine, put } = await keeping(both)
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [given], save: false, draft: true })
      })
      expect(put).toHaveLength(1)
      expect(draftEngine.execute).toHaveBeenCalledWith('layer.new', engineParams, expect.objectContaining({ kind: 'agent' }))
    })

    it('waits for a kit that hands the file to its engine, and runs nothing when the engine refuses it', async () => {
      const order: string[] = []
      const handing = (refused: boolean): KitSessionOptions['agentAttachments'] => (_id, params, engine) => ({
        files: [{ bytes: new TextEncoder().encode(String(params.data)), mime: 'text/plain' }],
        params: async ([kept]) => {
          await Promise.resolve()
          order.push(`given to ${engine === undefined ? 'none' : 'the engine'}`)
          if (refused) throw new Error('unsupported-format: this is no sound')
          return { asset: kept }
        },
      })
      const good = await keeping(both, { agentAttachments: handing(false) })
      good.session.run.mockImplementation(async () => {
        order.push('run')
        return null
      })
      await act(async () => {
        await good.hostPeer.request('ai/run', { steps: [given], save: false })
      })
      expect(order).toEqual(['given to the engine', 'run'])
      expect(good.session.run.mock.calls[0]?.[1]).toEqual({ asset: { asset: `kition-asset:${HASH}`, mime: 'text/plain', size: 2 } })

      const bad = await keeping(both, { agentAttachments: handing(true) })
      const failure = (await act(async () => bad.hostPeer.request('ai/run', { steps: [given], save: false }).catch((error: unknown) => error))) as KitRpcError
      expect(failure.message).toContain('this is no sound')
      expect(bad.session.run).not.toHaveBeenCalled()
    })

    it('refuses the command and says why where the host keeps no attachments, or cannot give them back', async () => {
      for (const services of [[], ['service:asset.put'], ['service:asset.get']]) {
        const { hostPeer, session, put, batch } = await keeping(services)
        const failure = (await act(async () => hostPeer.request('ai/run', { steps: [given], save: false }).catch((error: unknown) => error))) as KitRpcError
        expect(failure.message).toContain('it does not offer both asset.put and asset.get')
        expect(failure.data).toMatchObject({ reason: 'unsupported', command: 'layer.new', step: 0 })
        const refused = (await act(async () => hostPeer.request('model/batch', { ops: [{ op: 'command', id: given.command, params: given.params }] }).catch((error: unknown) => error))) as KitRpcError
        expect(refused.message).toContain('it does not offer both asset.put and asset.get')
        expect(refused.data).toMatchObject({ code: 'command-failed', index: 0 })
        expect([put, session.run.mock.calls, batch.mock.calls]).toEqual([[], [], []])
      }
    })

    it("leaves the host's own change as it is", async () => {
      const { hostPeer, session, put } = await keeping(both)
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [given], save: false, origin: 'system' })
      })
      expect(put).toEqual([])
      expect(session.run.mock.calls[0]?.[1]).toEqual(given.params)
    })
  })

  /**
   * A failed `ai/run` on the live document is atomic (KHP A53, C3b): the editor undoes the
   * agent's earlier steps in the agent's undo scope. The runs are shared with the Rust server's
   * tests (`crates/kition-kits/tests/fixtures/live-runs.json`), which answer `editor` from a fake
   * editor window, so the two sides cannot drift apart.
   */
  describe('a failed ai/run (live-runs.json)', () => {
    type Script = { fails: number; unchanged: string[]; personEditsBefore: number[]; origins: boolean; undoChanges: boolean }
    type Step = { command: string; params?: Record<string, unknown> }
    // `steps` are the agent's call; `editorSteps`, where given, are what the server hands the editor.
    type LiveRun = { name: string; steps: Step[]; editorSteps?: Step[]; script: Script; calls: string[]; editor: { message: string; data: unknown } }
    const fixture = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'crates', 'kition-kits', 'tests', 'fixtures', 'live-runs.json'), 'utf8')) as { runs: LiveRun[] }

    /**
     * The editor over the script: the engine runs each command (the failing step throws, an
     * unchanged one moves nothing), and the person edits between the agent's steps. The person's
     * edit lands where nothing of the agent's is under way: while the editor asks the kit which
     * lease the next step needs.
     */
    async function scripted(run: LiveRun) {
      const calls: string[] = []
      const person = { edit: () => undefined as void }
      const mounted = await mount(undefined, false, false, {
        agentLeaseScope: () => {
          const next = calls.filter((call) => call !== 'person').length
          if (run.script.personEditsBefore.includes(next) && !calls.includes('person')) person.edit()
          return null
        },
      }, null, ['lease'])
      person.edit = () => {
        calls.push('person')
        mounted.doc.info.revision += 1
      }
      ;(mounted.doc.info as Record<string, unknown>).origins = run.script.origins
      mounted.hostPeer.handle('host/leases', () => ({ leases: [] }))
      mounted.session.run.mockImplementation(async (id: string) => {
        calls.push(id)
        const steps = calls.filter((call) => call !== 'person')
        if (steps.length - 1 === run.script.fails && id === run.steps[run.script.fails].command) throw new Error('broken')
        if (run.script.unchanged.includes(id)) return null
        if (id === 'edit.undo' && steps.length > run.script.fails + 1 && !run.script.undoChanges) return null
        mounted.doc.info.revision += 1
        return null
      })
      return { ...mounted, calls }
    }

    for (const run of fixture.runs) {
      it(`${run.name}: answers the run the server expects`, async () => {
        const { hostPeer, calls, session } = await scripted(run)
        const failure = await act(async () => hostPeer.request('ai/run', { steps: run.editorSteps ?? run.steps, save: true }).catch((error: unknown) => error))
        expect(failure).toBeInstanceOf(KitRpcError)
        expect((failure as KitRpcError).message).toBe(run.editor.message)
        expect((failure as KitRpcError).data).toEqual(run.editor.data)
        expect(calls).toEqual(run.calls)
        // Every undo is the agent's, in the agent's undo scope; nothing is saved.
        for (const [index, call] of calls.filter((name) => name !== 'person').entries()) {
          if (index > run.script.fails && call === 'edit.undo') expect(session.run).toHaveBeenNthCalledWith(index + 1, 'edit.undo', { scope: 'agent' }, null, { origin: expect.objectContaining({ kind: 'agent' }) })
        }
        expect(session.save).not.toHaveBeenCalled()
      })
    }

    // regressions/issue-agent-save-refused
    it('rolls the steps back when the save is refused because the file changed, and says they stay when the file may hold them', async () => {
      for (const { error, undone } of [{ error: new FileChangedError('art/Poster.psd'), undone: true }, { error: new Error('the connection closed'), undone: false }]) {
        const { hostPeer, session, doc } = await mount()
        ;(doc.info as Record<string, unknown>).origins = true
        ;(doc.info as Record<string, unknown>).dirty = true
        const calls: string[] = []
        session.run.mockImplementation(async (id: string) => {
          calls.push(id)
          doc.info.revision += 1
          return null
        })
        session.save.mockRejectedValueOnce(error)
        const failure = (await act(async () => hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }, { command: 'image.crop' }], save: true }).catch((caught: unknown) => caught))) as KitRpcError
        const steps = [{ command: 'layer.new', changed: true, result: null }, { command: 'image.crop', changed: true, result: null }]
        expect(failure).toBeInstanceOf(KitRpcError)
        expect(failure.message).toContain('the steps ran, but the document could not be saved')
        if (undone) {
          expect(calls).toEqual(['layer.new', 'image.crop', 'edit.undo', 'edit.undo'])
          expect(failure.data).toMatchObject({ completed: [], rolledBack: steps })
          // No step failed: the save did.
          expect(failure.data).not.toHaveProperty('step')
          expect(failure.data).not.toHaveProperty('command')
        } else {
          expect(calls).toEqual(['layer.new', 'image.crop'])
          expect(failure.data).toEqual({ completed: steps, savedUnknown: true })
          expect(failure.message).toContain('stay in the open document')
        }
      }
    })

    // regressions/issue-agent-attribution-ends-with-the-step
    it("leaves what the person does after a refused save's rollback the person's", async () => {
      const { hostPeer, session, doc, rerender, kit } = await mount()
      Object.assign(doc.info, { origins: true })
      session.save.mockRejectedValueOnce(new FileChangedError('art/Poster.psd'))
      const heard: Array<{ revision: number; by?: string }> = []
      hostPeer.on('document/changed', ({ revision, by }) => heard.push({ revision, by }))
      await act(async () => void (await hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }], save: true }).catch(() => undefined)))
      await rerender()
      expect(session.run.mock.calls.map(([id]) => id)).toEqual(['layer.new', 'edit.undo'])
      doc.info.revision += 1
      await rerender()
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      expect(heard.at(-1)).toEqual({ revision: 3, by: 'person' })
      expect(kit().editedBy).toBeNull()
    })

    it('undoes only as many steps as it can, and says which stay', async () => {
      const run: LiveRun = { name: 'partial', steps: [{ command: 'layer.new' }, { command: 'filter.blur' }, { command: 'image.crop' }], script: { fails: 2, unchanged: [], personEditsBefore: [], origins: true, undoChanges: true }, calls: [], editor: { message: '', data: null } }
      const mounted = await scripted(run)
      let undos = 0
      mounted.session.run.mockImplementation(async (id: string) => {
        mounted.calls.push(id)
        if (id === 'image.crop') throw new Error('broken')
        // The second undo finds nothing more of the agent's.
        if (id === 'edit.undo' && ++undos > 1) return null
        mounted.doc.info.revision += 1
        return null
      })
      const failure = (await act(async () => mounted.hostPeer.request('ai/run', { steps: run.steps, save: false }).catch((error: unknown) => error))) as KitRpcError
      expect(failure.message).toBe('step 2 (`image.crop`) failed: broken Only 1 of the 2 step(s) that changed the document could be rolled back (the kit had nothing more to undo): the first 1 step(s) stay in the document.')
      expect(failure.data).toEqual({
        command: 'image.crop',
        step: 2,
        completed: [{ command: 'layer.new', changed: true, result: null }],
        rolledBack: [{ command: 'filter.blur', changed: true, result: null }],
      })
    })

    describe('takes back no step of an earlier run when the kit undoes', () => {
      it.each([
        { joined: 'its steps', steps: ['layer.new', 'filter.blur', 'image.crop'], holds: ['layer.new'], says: 'the document is as it was before the run' },
        { joined: "its first step and an earlier run's", steps: ['filter.blur', 'image.crop'], holds: ['layer.new', 'filter.blur'], says: 'they stay in the document' },
      ])('$joined together', async ({ steps, holds, says }) => {
        const { hostPeer, session, doc } = await mount()
        const engine = joining(doc.info, ['filter.blur'])
        Object.assign(session, { model: saysWhatChanged(doc, () => engine.made) })
        session.run.mockImplementation(engine.run)
        const run = (commands: string[]) => act(async () => hostPeer.request('ai/run', { steps: commands.map((id) => ({ command: id })), save: false }).catch((error: unknown) => error))
        await run(['layer.new'])
        const failure = (await run(steps)) as KitRpcError
        expect(engine.made).toEqual(holds)
        expect(failure.message).toContain(says)
        expect(failure.data).toMatchObject({ completed: holds.slice(1).map((id) => ({ command: id })) })
      })
    })

    describe("stops before the person's edit on an engine whose undo takes back whoever's edit is last", () => {
      it.each([
        { edits: 'while the version is asked for', at: 'version', heard: true, holds: ['layer.new', 'filter.blur', 'person'], stay: 2, says: 'they stay in the document' },
        { edits: 'then, and the page has not heard of it yet', at: 'version', heard: false, holds: ['layer.new', 'filter.blur', 'person'], stay: 2, says: 'they stay in the document' },
        { edits: 'after the first undo', at: 'changes', heard: true, holds: ['layer.new', 'person'], stay: 1, says: 'Only 1 of the 2 step(s) that changed the document could be rolled back' },
        { edits: "while the last step's lease is given back", at: 'lease', heard: true, holds: ['layer.new', 'filter.blur', 'person'], stay: 2, says: 'they stay in the document' },
      ])('$edits', async ({ at, heard, holds, stay, says }) => {
        const { hostPeer, session, doc } = await mount(undefined, false, false, { agentLeaseScope: () => 'page' }, null, ['lease'])
        const inner = { revision: doc.info.revision }
        const engine = joining(inner, [])
        let asked = 0
        /** The person edits the second time this is asked for: in the rollback, or after the second step. */
        const person = (what: string) => {
          if (what !== at || (asked += 1) !== 2) return
          void engine.run('person')
          if (heard) doc.info.revision = inner.revision
        }
        const model = saysWhatChanged(doc, () => engine.made)
        Object.assign(session, {
          model: {
            version: () => model.version().finally(() => person('version')),
            changes: (since: string) => model.changes(since).finally(() => person('changes')),
          },
        })
        hostPeer.handle('host/leases', () => ({ leases: [] }))
        hostPeer.handle('host/leaseAcquire', ({ scope }) => ({ lease: { scope, holder: { principalId: 'me', name: 'Me', self: true } } }))
        hostPeer.handle('host/leaseRelease', () => (person('lease'), {}))
        session.run.mockImplementation(async (id: string, _params, _damage, options) => {
          const { revision } = (options ?? {}) as { revision?: number }
          // As the engine's worker compares it, in order with the person's edits.
          if (revision !== undefined && revision !== inner.revision) throw new KitEngineRefusal(REVISION_REASON, 'the document changed since')
          const answer = await engine.run(id)
          doc.info.revision = inner.revision
          return answer
        })
        const steps = ['layer.new', 'filter.blur', 'image.crop'].map((id) => ({ command: id }))
        const failure = (await act(async () => hostPeer.request('ai/run', { steps, save: false }).catch((error: unknown) => error))) as KitRpcError
        expect(engine.made).toEqual(holds)
        expect(failure.message).toContain(says)
        expect(failure.message).toContain('someone else edited the document')
        expect(failure.data).toMatchObject({ editedMeanwhile: true, completed: steps.slice(0, stay) })
        expect((failure.data as { rolledBack?: unknown[] }).rolledBack ?? []).toHaveLength(2 - stay)
      })
    })

    it("runs one agent run at a time, so one run's rollback never takes back another's steps", async () => {
      const { hostPeer, session, doc } = await mount()
      const order: string[] = []
      let release: () => void = () => undefined
      const held = new Promise<void>((resolve) => (release = resolve))
      session.run.mockImplementation(async (id: string) => {
        order.push(`start ${id}`)
        if (id === 'layer.new') await held
        doc.info.revision += 1
        order.push(`end ${id}`)
        return null
      })
      const first = hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }], save: false })
      await vi.waitFor(() => expect(order).toEqual(['start layer.new']))
      const second = hostPeer.request('ai/run', { steps: [{ command: 'image.crop' }], save: false })
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
      expect(order).toEqual(['start layer.new'])
      release()
      await act(async () => {
        await Promise.all([first, second])
      })
      expect(order).toEqual(['start layer.new', 'end layer.new', 'start image.crop', 'end image.crop'])
    })
  })
  describe("the document's own saves (autosave) while an agent's run is under way", () => {
    /** The document whose `image.crop` waits for the test and then runs or fails; `saved` is the revisions the file got. */
    async function waiting(fails: boolean) {
      const mounted = await mount()
      const { doc, session } = mounted
      Object.assign(doc.info, { origins: true })
      const order: string[] = []
      const saved: string[] = []
      let release: () => void = () => undefined
      const held = new Promise<void>((resolve) => (release = resolve))
      session.run.mockImplementation(async (id: string) => {
        order.push(id)
        if (id === 'image.crop') {
          await held
          if (fails) throw new Error('broken')
        }
        doc.info.revision += 1
        doc.info.dirty = true
        return null
      })
      session.save.mockImplementation(async () => {
        saved.push(order.join(' '))
        doc.info.dirty = false
      })
      const autosave = () => mounted.kit().save({ auto: true })
      return { ...mounted, order, saved, release, autosave }
    }

    it.each([
      { ends: 'ends', fails: false, holds: 'layer.new image.crop' },
      { ends: 'was taken back', fails: true, holds: 'layer.new image.crop edit.undo' },
    ])('waits until the run $ends, and then saves what is there, once', async ({ fails, holds }) => {
      const { hostPeer, order, saved, release, autosave } = await waiting(fails)
      const run = hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }, { command: 'image.crop' }], save: false }).catch((error: unknown) => error)
      await vi.waitFor(() => expect(order).toEqual(['layer.new', 'image.crop']))
      const saves = [autosave(), autosave()]
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
      expect(saved).toEqual([])
      release()
      await act(async () => void (await Promise.all([run, ...saves])))
      expect(saved).toEqual([holds])
    })

    it('waits two minutes at most: a run that hangs holds no more of them', async () => {
      const { hostPeer, order, saved, release, autosave, doc } = await waiting(false)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      try {
        const run = hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }, { command: 'image.crop' }], save: false })
        await vi.waitFor(() => expect(order).toEqual(['layer.new', 'image.crop']))
        const save = autosave()
        await act(async () => void (await vi.advanceTimersByTimeAsync(AUTOSAVE_HOLD_MS - 1000)))
        expect(saved).toEqual([])
        await act(async () => void (await vi.advanceTimersByTimeAsync(1000)))
        await save
        expect(saved).toEqual(['layer.new image.crop'])
        // The run still hangs: what the person did since is not held another two minutes.
        doc.info.dirty = true
        const next = autosave()
        await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
        await next
        expect(saved).toHaveLength(2)
        release()
        await act(async () => void (await run))
        // The turn those saves had after the run finds nothing more than what the run did since.
        await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
        expect(doc.info.dirty).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it('writes one at a time, and one waits, however many were asked for while a run hung', async () => {
      const { hostPeer, order, release, autosave, session, doc } = await waiting(false)
      let writing = 0
      const files: number[] = []
      const written: Array<() => void> = []
      session.save.mockImplementation(async () => {
        writing += 1
        files.push(writing)
        await new Promise<void>((resolve) => written.push(resolve))
        writing -= 1
        doc.info.dirty = false
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      try {
        const run = hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }, { command: 'image.crop' }], save: true })
        await vi.waitFor(() => expect(order).toEqual(['layer.new', 'image.crop']))
        const asked: Array<Promise<unknown>> = []
        for (let edits = 0; edits < 3; edits += 1) {
          asked.push(autosave())
          await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
        }
        await act(async () => void (await vi.advanceTimersByTimeAsync(AUTOSAVE_HOLD_MS)))
        expect(files).toEqual([1])
        // Asked for while the file is being written: one more, after it. The run's own save is no second beside it.
        asked.push(autosave(), autosave())
        release()
        await act(async () => void (await vi.advanceTimersByTimeAsync(5000)))
        expect(files).toEqual([1])
        written.shift()!()
        await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
        // What was edited meanwhile: once more, for all who asked.
        doc.info.dirty = true
        asked.push(autosave(), autosave())
        await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
        expect(files).toEqual([1, 1])
        written.shift()!()
        await act(async () => void (await Promise.all([run, ...asked])))
        expect(files).toEqual([1, 1])
        expect(doc.info.dirty).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it('starts no run while such a save is taking the document, and holds no save the person asked for', async () => {
      const { hostPeer, order, saved, release, autosave, session, kit, doc } = await waiting(false)
      let written: () => void = () => undefined
      const writing = new Promise<void>((resolve) => (written = resolve))
      session.save.mockImplementationOnce(async () => {
        saved.push(order.join(' '))
        await writing
        doc.info.dirty = false
      })
      doc.info.dirty = true
      const save = autosave()
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
      const run = hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }, { command: 'image.crop' }], save: false })
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
      expect(order).toEqual([])
      written()
      await vi.waitFor(() => expect(order).toEqual(['layer.new', 'image.crop']))
      await act(async () => void (await kit().save()))
      expect(saved).toEqual(['', 'layer.new image.crop'])
      release()
      await act(async () => void (await Promise.all([save, run])))
    })
  })
  /**
   * An agent step's call context on the live document (C3b): on an engine that holds an editor
   * state of the agent's own (`info.context`), each agent step runs in it with the step's
   * `context`, so the person's selection, part and time never move; an engine without one
   * refuses a step with a context rather than ignore it.
   */
  describe("an agent step's call context", () => {
    it('lists the capability context when the engine holds an editor state of its own', async () => {
      const fakes = fakeSession(false)
      Object.assign(fakes.doc.info, { context: true })
      fake.session = fakes.session
      const { initialized, host } = await connect()
      function Probe({ connection }: { connection: HostConnection }) {
        useKitSession(connection, { kitId: 'kit.test' } as KitModuleManifest, () => null)
        return null
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe connection={host} />))
      cleanups.push(() => {
        act(() => root.unmount())
        host.close()
      })
      expect((await initialized).capabilities).toEqual(expect.arrayContaining(['context']))
    })

    it("runs every agent step in the agent's own editor state, each with its context, one state through the run", async () => {
      const { hostPeer, session, doc } = await mount()
      Object.assign(doc.info, { context: true })
      const states: unknown[] = []
      session.run.mockImplementation(async (_id: string, ...rest: unknown[]) => {
        const { agent } = rest[2] as { agent?: { state: { state: string | null } } }
        states.push(agent?.state.state)
        if (agent) agent.state.state = `after ${states.length}`
        doc.info.revision += 1
        return null
      })
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'layer.new', context: { part: { slide: 2 } } }, { command: 'image.crop', params: { x: 1 } }], save: false })
      })
      const origin = expect.objectContaining({ kind: 'agent' })
      const first = session.run.mock.calls[0][3] as { agent: { state: unknown } }
      expect(session.run).toHaveBeenNthCalledWith(1, 'layer.new', {}, null, { origin, agent: { state: first.agent.state, set: { part: { slide: 2 } } } })
      expect(session.run).toHaveBeenNthCalledWith(2, 'image.crop', { x: 1 }, null, { origin, agent: { state: first.agent.state, set: null } })
      // The first step starts from the person's state; the second from the agent's after the first.
      expect(states).toEqual([null, 'after 1'])
    })

    it('runs the steps the server plans (live-context.json) each with its own context', async () => {
      type Planned = { name: string; editorSteps: Array<{ command: string; params?: Record<string, unknown>; context?: Record<string, unknown> }> }
      const shared = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'crates', 'kition-kits', 'tests', 'fixtures', 'live-context.json'), 'utf8')) as { runs: Planned[] }
      for (const planned of shared.runs) {
        const { hostPeer, session, doc } = await mount()
        Object.assign(doc.info, { context: true })
        await act(async () => {
          await hostPeer.request('ai/run', { steps: planned.editorSteps, save: false })
        })
        const own = (session.run.mock.calls[0][3] as { agent: { state: unknown } }).agent.state
        planned.editorSteps.forEach((step, index) => {
          expect(session.run, planned.name).toHaveBeenNthCalledWith(index + 1, step.command, step.params ?? {}, null, { origin: expect.objectContaining({ kind: 'agent' }), agent: { state: own, set: step.context ?? null } })
        })
      }
    })

    it("refuses a step with a context on an engine that cannot hold the agent's own state, before any step runs", async () => {
      const { hostPeer, session } = await mount()
      const failure = await hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }, { command: 'image.crop', context: { on: ['s1'] } }], save: false }).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(KitRpcError)
      expect((failure as KitRpcError).data).toEqual({ reason: 'unsupported', command: 'image.crop', step: 1 })
      expect((failure as KitRpcError).message).toBe("step 1 (`image.crop`) cannot run in a call context: this kit's engine keeps no editor state of the agent's own, so its `on`, `part` and `time` cannot be set without moving the person's")
      expect(session.run).not.toHaveBeenCalled()
    })

    it("refuses a step with a context on a draft whose engine cannot hold the agent's own state, before any step runs", async () => {
      const { hostPeer, draftEngine } = await mount()
      const failure = await hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }, { command: 'image.crop', context: { on: ['s1'] } }], save: false, draft: true }).catch((error: unknown) => error)
      expect((failure as KitRpcError).data).toEqual({ reason: 'unsupported', command: 'image.crop', step: 1 })
      expect(draftEngine.execute).not.toHaveBeenCalled()
    })

    it("rolls a failed run back in the agent's own editor state too", async () => {
      const { hostPeer, session, doc } = await mount()
      Object.assign(doc.info, { context: true, origins: true })
      session.run.mockImplementation(async (id: string) => {
        if (id === 'image.crop') throw new Error('broken')
        doc.info.revision += 1
        return null
      })
      await act(async () => hostPeer.request('ai/run', { steps: [{ command: 'layer.new' }, { command: 'image.crop' }], save: false }).catch(() => undefined))
      const first = session.run.mock.calls[0][3] as { agent: { state: unknown } }
      expect(session.run).toHaveBeenLastCalledWith('edit.undo', { scope: 'agent' }, null, { origin: expect.objectContaining({ kind: 'agent' }), agent: { state: first.agent.state, set: null } })
    })
  })
  /**
   * A premise plan (`ai/premise` `plan`) stopped by one of its steps answers that step's own
   * error with the step it names (`data.step`), as `ai/run` answers a failed step, so the host
   * answers it rather than a failure to plan; the plan's own failure names no step.
   */
  describe("a premise plan's failed step", () => {
    it('answers the step, its reason or code, and the engine\'s errors', async () => {
      const { hostPeer, doc } = await mount()
      const errors = [{ path: '/shade', message: '`shade` is one of `light`, `dark`, not "grey"', expected: 'one of `light`, `dark`' }]
      const failures: unknown[] = [
        new KitPlanStepError(1, 'shape.shade', new KitParamsError(errors[0].message, errors)),
        new KitPlanStepError(0, 'shape.lock', new KitCommandFailure('command_disabled', 'the shape is locked')),
        new KitPlanStepError(2, undefined, new KitModelError({ code: 'invalid-value', index: 2, message: '`opacity` is a ratio from 0 to 1' })),
        new Error('premise plan limit'),
      ]
      Object.assign(doc, { premiseRead: vi.fn(async () => { throw failures.shift() }) })
      const ask = () => act(async () => hostPeer.request('ai/premise', { method: 'plan', params: { action: 'begin', steps: [] } }).catch((error: unknown) => error)) as Promise<KitRpcError>
      const invalid = await ask()
      expect(invalid).toBeInstanceOf(KitRpcError)
      expect(invalid.message).toBe(errors[0].message)
      expect(invalid.data).toEqual({ reason: 'invalid-params', step: 1, command: 'shape.shade', errors })
      expect((await ask()).data).toEqual({ reason: 'command_disabled', step: 0, command: 'shape.lock' })
      expect((await ask()).data).toEqual({ code: 'invalid-value', index: 2, message: '`opacity` is a ratio from 0 to 1', step: 2 })
      const planning = await ask()
      expect(planning.message).toBe('premise plan limit')
      expect(planning.data).toBeUndefined()
    })
  })

  /**
   * Receipts on the live document (C3b): an engine that keeps a KDM state (`info.changes`) answers
   * the KDM state's version and the change set since one, so the agent's write in the open editor
   * says what it changed, as on the headless path.
   */
  describe('what an agent write changed', () => {
    it('lists the capability changes and answers ai/version and ai/changes from the document', async () => {
      const fakes = fakeSession(false)
      Object.assign(fakes.doc.info, { changes: true })
      const version = vi.fn(async () => 'djE=')
      const changes = vi.fn(async () => ({ changes: { created: [], changed: [], moved: [], deleted: [] }, version: 'djI=' }))
      Object.assign(fakes.session, { model: { version, changes } })
      fake.session = fakes.session
      const { hostPeer, initialized, host } = await connect()
      function Probe({ connection }: { connection: HostConnection }) {
        useKitSession(connection, { kitId: 'kit.test' } as KitModuleManifest, () => null)
        return null
      }
      const root = createRoot(document.createElement('div'))
      await act(async () => root.render(<Probe connection={host} />))
      cleanups.push(() => {
        act(() => root.unmount())
        host.close()
        hostPeer.close()
      })
      expect((await initialized).capabilities).toEqual(expect.arrayContaining(['changes']))
      expect(await hostPeer.request('ai/version', {})).toEqual({ version: 'djE=' })
      const schema = { types: {} }
      expect(await hostPeer.request('ai/changes', { since: 'djE=', schema })).toEqual({ changes: { created: [], changed: [], moved: [], deleted: [] }, version: 'djI=' })
      expect(changes).toHaveBeenCalledWith('djE=')
    })

    it('does not list changes for an engine without a KDM state, and refuses ai/changes', async () => {
      const { hostPeer } = await mount()
      const failure = await hostPeer.request('ai/changes', { since: 'djE=' }).catch((error: unknown) => error)
      expect((failure as Error).message).toContain('keeps no KDM state')
    })
  })

  describe("a step's name (`as`) and a later step's `$name`, as the headless run takes them (SDK round 7)", () => {
    /** The live document's run: `layer.new` answers the new layer's id, every other command nothing. */
    const naming = (session: ReturnType<typeof fakeSession>['session'], doc: ReturnType<typeof fakeSession>['doc'], answers: Record<string, string | null>) =>
      session.run.mockImplementation(async (id: string) => {
        doc.info.revision += 1
        doc.info.dirty = true
        return answers[id] ?? null
      })

    it('lists the capability step-names', async () => {
      const { opened } = await mount()
      expect((opened as { capabilities: string[] }).capabilities).toContain('step-names')
    })

    it('puts the id a named step answered into a later step, in its params and its context, and answers the name and the id', async () => {
      const { hostPeer, session, doc } = await mount()
      naming(session, doc, { 'layer.new': '{"id":"layer:7"}' })
      Object.assign(doc.info, { context: true })
      let answer: { completed: Array<Record<string, unknown>> } | undefined
      await act(async () => {
        answer = await hostPeer.request('ai/run', {
          steps: [
            { command: 'layer.new', params: { name: 'Sky' }, as: 'sky' },
            { command: 'image.crop', params: { layer: '$sky', also: ['$sky', 'sky'], cells: { $sky: 1 }, text: 'a $sky' }, context: { on: ['$sky'] } },
          ],
          save: false,
        })
      })
      expect(session.run).toHaveBeenNthCalledWith(
        2,
        'image.crop',
        { layer: 'layer:7', also: ['layer:7', 'sky'], cells: { 'layer:7': 1 }, text: 'a $sky' },
        null,
        expect.objectContaining({ agent: expect.objectContaining({ set: { on: ['layer:7'] } }) }),
      )
      expect(answer!.completed[0]).toMatchObject({ command: 'layer.new', as: 'sky', id: 'layer:7' })
      expect(answer!.completed[1]).not.toHaveProperty('as')
    })

    it("binds a name to the one id of a result's ids, and a step's name to the one top-level object it created on an engine that says what changed", async () => {
      const { hostPeer, session, doc } = await mount()
      naming(session, doc, { 'layer.new': '{"ids":[3]}', 'filter.blur': null })
      Object.assign(doc.info, { changes: true })
      const engine = doc as unknown as { modelVersion: () => Promise<string>; modelChanges: (since: string) => Promise<unknown> }
      engine.modelVersion = vi.fn(async () => 'v0')
      engine.modelChanges = vi.fn(async () => ({ version: 'v1', changes: { created: [{ id: 'o1', type: 'Layer', fields: [] }, { id: 'o2', type: 'Mask', fields: [], at: { parent: 'o1', field: 'masks', index: 0 } }], changed: [], moved: [], deleted: [] } }))
      await act(async () => {
        await hostPeer.request('ai/run', {
          steps: [
            { command: 'layer.new', as: 'a' },
            { command: 'filter.blur', as: 'b' },
            { command: 'image.crop', params: { first: '$a', second: '$b' } },
          ],
          save: false,
        })
      })
      expect(session.run).toHaveBeenNthCalledWith(3, 'image.crop', { first: 3, second: 'o1' }, null, expect.anything())
      // The first step's result named its object: what changed was not read for it.
      expect(engine.modelChanges).toHaveBeenCalledTimes(1)
    })

    it('refuses a $name no earlier step defines, a name given twice and a name that is no word, before any step runs', async () => {
      const { hostPeer, session } = await mount()
      const refused = async (steps: unknown[]) => (await hostPeer.request('ai/run', { steps, save: false } as never).catch((error: unknown) => error)) as KitRpcError
      const later = await refused([{ command: 'image.crop', params: { id: '$sky' } }, { command: 'layer.new', as: 'sky' }])
      expect(later.message).toBe(
        'step 0: `$sky` is the name of step 1, which runs later: a step can use only the names of the steps before it; no step before it has a name (`as`). Give the step that creates the object `as: "sky"` and put it first, or use an id the inspect tool lists',
      )
      expect(later.data).toEqual({ reason: 'invalid-params', command: 'image.crop', step: 0 })
      const twice = await refused([{ command: 'layer.new', as: 'sky' }, { command: 'layer.new', as: 'sky' }])
      expect(twice.message).toBe('step 1: `as` is `sky`, the name step 0 already has: give each step its own name; the names defined before it are `sky` (step 0)')
      const word = await refused([{ command: 'layer.new', as: '1sky' }])
      expect(word.message).toBe(
        'step 0: `as` is "1sky": a name of letters, digits, `_` and `-` that starts with a letter or `_` (for example "card"), which later steps write as `"$card"` where they give an object id',
      )
      expect(session.run).not.toHaveBeenCalled()
    })

    it('fails the step that uses a name whose step created no single object, and rolls the run back', async () => {
      const { hostPeer, session, doc } = await mount()
      naming(session, doc, {})
      const failure = (await hostPeer
        .request('ai/run', { steps: [{ command: 'layer.new', as: 'sky' }, { command: 'image.crop', params: { id: '$sky' } }], save: false })
        .catch((error: unknown) => error)) as KitRpcError
      expect(failure.message).toBe(
        'step 1 (`image.crop`) uses a name that stands for no object: step 0 (`layer.new`), named `sky`, created no object and its result has no `id`: `as` names the object a step creates. Name the step that creates it, or use an id the inspect tool lists The 1 step(s) before it were rolled back: the document is as it was before the run.',
      )
      expect(failure.data).toMatchObject({ reason: 'invalid-params', command: 'image.crop', step: 1, completed: [] })
      expect(session.run.mock.calls.map(([id]) => id)).toEqual(['layer.new', 'edit.undo'])
    })

    it('names steps on the draft too', async () => {
      const { hostPeer, draftEngine } = await mount()
      draftEngine.execute.mockImplementation(async (id: string) => {
        draftEngine.info.revision += 1
        return id === 'layer.new' ? '{"id":12}' : '{"ok":true}'
      })
      let answer: { completed: Array<Record<string, unknown>> } | undefined
      await act(async () => {
        answer = await hostPeer.request('ai/run', { steps: [{ command: 'layer.new', as: 'top' }, { command: 'image.crop', params: { id: '$top' } }], save: false, draft: true })
      })
      expect(draftEngine.execute).toHaveBeenNthCalledWith(2, 'image.crop', { id: 12 }, expect.anything())
      expect(answer!.completed[0]).toMatchObject({ as: 'top', id: 12 })
    })
  })

  describe("a parameter the kit keeps for a person (`agent.editorOnly` `<command>#<parameter>`), as Kition's agent tools refuse it (SDK round 7)", () => {
    const editorOnly = { 'layer.new#activate': 'layer.new {name?}, then name the new layer in each command\'s own `layer`', 'comment.add#created': false }

    it('refuses an agent step that gives one, live and on the draft, before any step runs', async () => {
      const { hostPeer, session, draftEngine } = await mount(undefined, false, false, {}, null, [], { editorOnly })
      for (const draft of [false, true]) {
        const failure = (await hostPeer
          .request('ai/run', { steps: [{ command: 'image.crop' }, { command: 'layer.new', params: { activate: true } }], save: false, ...(draft ? { draft } : {}) })
          .catch((error: unknown) => error)) as KitRpcError
        expect(failure).toBeInstanceOf(KitRpcError)
        expect(failure.message).toBe("step 1: `activate` of `layer.new` is the editor's, not an agent's parameter: use layer.new {name?}, then name the new layer in each command's own `layer`. Nothing was run.")
        expect(failure.data).toEqual({ reason: 'invalid-params', command: 'layer.new', step: 1 })
      }
      expect(session.run).not.toHaveBeenCalled()
      expect(draftEngine.execute).not.toHaveBeenCalled()
    })

    it("refuses the comment members Kition closes in every kit unless the kit opens one, and runs the step without the kept parameter", async () => {
      const { hostPeer, session } = await mount(undefined, false, false, {}, null, [], { editorOnly })
      const author = (await hostPeer.request('ai/run', { steps: [{ command: 'comment.add', params: { body: 'b', author: 'x' } }], save: false }).catch((error: unknown) => error)) as KitRpcError
      expect(author.message).toBe("step 0: `author` of `comment.add` is the editor's, not an agent's parameter: use comment.add without it: a comment is written as you. Nothing was run.")
      expect(session.run).not.toHaveBeenCalled()
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'comment.add', params: { body: 'b', created: '2026-12-12T00:00:00Z' } }, { command: 'layer.new', params: { name: 'n' } }], save: false })
      })
      expect(session.run.mock.calls.map(([id]) => id)).toEqual(['comment.add', 'layer.new'])
    })

    it("leaves a host's own change (origin system) alone", async () => {
      const { hostPeer, session, doc } = await mount(undefined, false, false, {}, null, [], { editorOnly })
      Object.assign(doc.info, { origins: true })
      await act(async () => {
        await hostPeer.request('ai/run', { steps: [{ command: 'layer.new', params: { activate: true } }], save: false, origin: 'system' })
      })
      expect(session.run.mock.calls.map(([id]) => id)).toEqual(['layer.new'])
    })
  })
})
