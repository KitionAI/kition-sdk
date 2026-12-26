// @vitest-environment jsdom
/**
 * `KitEmbed 1.3` (the fake kit's note starts empty): the person's review of an agent's draft (`editor.draft`), and the open editor as
 * an MCP server for the integrator's agent (`editor.agentPort`): the kit tools of
 * `kition-kits-mcp`, edits into a draft by default, never a merge.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KitRpcError } from '@kition/kit-host'
import { relayAgentPort, type JsonRpcMessage } from '../src/agent'
import { EmbedError } from '../src/errors'
import { EMBED_CAPABILITY_SETS, mountEmbed } from '../src/mount'
import type { EmbedOptions } from '../src/types'
import { fakeKit } from './fakeKit'
import { memoryStorage } from './memoryStorage'

const KIT = { id: 'kit.note', url: 'https://kits.example.com/note-ui/' }

function setUp(overrides: Partial<EmbedOptions> = {}, capabilities = ['ai', 'kdm-state', 'draft', 'check']) {
  const element = document.createElement('div')
  document.body.append(element)
  const files = memoryStorage({ f1: 'hello' })
  const kit = fakeKit('kit.note', capabilities)
  const options: EmbedOptions = { kit: KIT, file: { id: 'f1', name: 'Notes.note' }, storage: files.storage, ...overrides }
  const editor = mountEmbed(element, options, { mountKit: vi.fn(kit.mountKit) })
  return { files, kit, editor }
}

let ids = 0
const call = async (port: { handle: (message: JsonRpcMessage) => Promise<JsonRpcMessage | null> }, name: string, args: Record<string, unknown>) => {
  const reply = await port.handle({ jsonrpc: '2.0', id: (ids += 1), method: 'tools/call', params: { name, arguments: args } })
  return reply!.result as { isError: boolean; structuredContent: Record<string, any>; content: Array<{ type: string; text?: string }> }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('KitEmbed 1.3', () => {
  it('advertises KitEmbed 1.3', () => {
    expect(EMBED_CAPABILITY_SETS).toContain('KitEmbed 1.3')
  })

  it('answers MCP initialize and lists the kit tools the editor offers, named by the kit', async () => {
    const { editor } = setUp()
    const port = (await editor).agentPort()
    await (await editor).ready()
    const init = await port.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
    expect(init?.result).toMatchObject({ protocolVersion: '2025-03-26', serverInfo: { name: 'kition-embed' } })
    expect(await port.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull()
    const listed = (await port.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }))?.result as { tools: Array<{ name: string; inputSchema: any }> }
    expect(listed.tools.map((tool) => tool.name)).toEqual(['note_inspect', 'note_commands', 'note_run', 'note_draft_ready', 'note_draft_reopen', 'note_check'])
    expect(listed.tools[0]!.inputSchema.properties.path.enum).toEqual(['Notes.note'])
    const unknown = await port.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'note_query', arguments: {} } })
    expect(unknown?.error?.code).toBe(-32602)
  })

  it('runs the agent’s steps on a draft; the person reviews and merges it as the agent’s edit', async () => {
    const { editor, kit } = setUp()
    const opened = await editor
    await opened.ready()
    const heard: string[] = []
    opened.on('draft', (info) => heard.push(info.state))
    const port = opened.agentPort({ principal: 'agent:reviewer', label: 'Reviewer' })

    const ran = await call(port, 'note_run', { path: 'Notes.note', steps: [{ command: 'note.append', params: { text: ' world' } }] })
    expect(ran.isError).toBe(false)
    expect(ran.structuredContent).toMatchObject({ live: true, draft: { state: 'open', version: 'v: world' }, saved: false })
    expect(kit.last().text()).toBe('')
    expect((await call(port, 'note_inspect', { path: 'Notes.note', preview: false })).structuredContent.document.summary).toBe(' world')
    expect((await call(port, 'note_draft_ready', { path: 'Notes.note' })).structuredContent).toEqual({ path: 'Notes.note', state: 'ready', version: 'v: world' })
    // Read without changing it, by an inspect and by a check (KHP A12).
    for (const tool of ['note_inspect', 'note_check']) {
      expect((await call(port, tool, { path: 'Notes.note', draft: true })).structuredContent.draft).toEqual({ state: 'ready', version: 'v: world' })
    }
    expect(await opened.draft.state()).toEqual({ state: 'ready', revision: 1, version: 'v: world' })

    const compared = await opened.draft.compare()
    expect(compared.summary.texts[0]).toMatchObject({ before: '', after: ' world' })
    const merged = await opened.draft.merge()
    expect(merged.merged).toBe(true)
    expect(kit.last().text()).toBe(' world')
    expect(kit.last().merges).toEqual([{ kind: 'agent', principal: 'agent:reviewer', label: 'Reviewer' }])
    expect(await opened.draft.state()).toEqual({ state: 'none', revision: null, version: null })
    expect(heard).toEqual(['open', 'ready', 'none'])
  })

  it('acts for the person who started the agent unless the page names another principal', async () => {
    const { editor, kit } = setUp({ identity: { user: async () => ({ id: 'alice', name: 'Alice' }) } })
    const opened = await editor
    await opened.ready()
    const port = opened.agentPort()
    expect((await call(port, 'note_run', { path: 'Notes.note', steps: [{ command: 'note.append', params: { text: '!' } }] })).isError).toBe(false)
    await opened.draft.merge()
    expect(kit.last().merges).toEqual([{ kind: 'agent', principal: 'alice' }])
  })

  it('merges a draft made before any agent port opened as the person, when the page gives an identity', async () => {
    const { editor, kit } = setUp({ identity: { user: async () => ({ id: 'alice', name: 'Alice' }) } })
    const opened = await editor
    await opened.ready()
    // A draft the kit kept from an earlier session (or its own assistant made): no port yet.
    kit.last().draftText = 'hello!'
    kit.last().draftState = 'ready'
    await opened.draft.merge()
    // Never `agent`, which a sync server refuses as the principal of a person's token.
    expect(kit.last().merges).toEqual([{ kind: 'agent', principal: 'alice' }])
  })

  it("never runs an agent's steps as the page's own change, whatever the call passes", async () => {
    const { editor, kit } = setUp()
    const opened = await editor
    await opened.ready()
    const run = vi.spyOn(kit.last().connection.ai, 'run')
    const steps = [{ command: 'note.append', params: { text: '!' } }]
    expect((await call(opened.agentPort({ draft: false }), 'note_run', { path: 'Notes.note', steps, origin: 'system', originLabel: 'emailsync' })).isError).toBe(false)
    expect(run.mock.calls).toEqual([[steps, true, { times: 'seconds' }]])
  })

  it('refuses an argument a tool does not take, names the ones it takes, and runs nothing (KitAgent A1a)', async () => {
    const { editor, kit } = setUp({}, ['ai', 'kdm-state', 'draft', 'check', 'model'])
    const opened = await editor
    await opened.ready()
    const port = opened.agentPort()
    const run = vi.spyOn(kit.last().connection.ai, 'run')
    const tools = await port.tools()
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['note_inspect', 'note_commands', 'note_run', 'note_query', 'note_batch', 'note_check', 'note_draft_ready']))
    for (const tool of tools) {
      expect(tool.inputSchema.additionalProperties).toBe(false)
      const refused = await call(port, tool.name, { path: 'Notes.note', bar: 2 })
      expect(refused.isError).toBe(true)
      expect(refused.structuredContent.error).toMatchObject({ code: 'invalid-params', message: expect.stringContaining(`\`${tool.name}\` has no parameter \`bar\``) })
      for (const name of Object.keys(tool.inputSchema.properties as object)) expect(refused.structuredContent.error.message).toContain(`\`${name}\``)
    }
    const misspelt = await call(port, 'note_run', { path: 'Notes.note', steps: [{ command: 'note.append', params: { text: '!' } }], drafts: false })
    expect(misspelt.structuredContent.error).toMatchObject({ code: 'invalid-params', message: expect.stringContaining('Nothing was run') })
    expect(run).not.toHaveBeenCalled()
    expect(kit.last().text()).toBe('')
    // The context and the part a call reads the document in are its own arguments, and listed.
    const inspect = vi.spyOn(kit.last().connection.ai, 'inspect')
    expect((await call(port, 'note_inspect', { path: 'Notes.note', preview: false, part: 2, context: { time: 1 } })).isError).toBe(false)
    expect(inspect).toHaveBeenCalledWith({ times: 'seconds', part: 2, context: { time: 1 } })
  })

  it('has no tool that merges or discards, and refuses a merge with no draft', async () => {
    const { editor } = setUp()
    const opened = await editor
    await opened.ready()
    const port = opened.agentPort()
    const names = ((await port.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))?.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name)
    expect(names.some((name) => /merge|discard/.test(name))).toBe(false)
    await expect(opened.draft.merge()).rejects.toMatchObject({ code: 'no-draft' })
    expect((await call(port, 'note_draft_ready', { path: 'Notes.note' })).structuredContent.error.code).toBe('draft-required')
  })

  it('discards a draft and leaves the document as it was', async () => {
    const { editor, kit } = setUp()
    const opened = await editor
    await opened.ready()
    const port = opened.agentPort()
    await call(port, 'note_run', { path: 'Notes.note', steps: [{ command: 'note.append', params: { text: '!' } }] })
    expect(await opened.draft.discard()).toEqual({ state: 'none', revision: null, version: null })
    expect(kit.last().text()).toBe('')
  })

  it('checks the draft and the document, and answers structured errors like kition-kits-mcp', async () => {
    const { editor } = setUp()
    const opened = await editor
    await opened.ready()
    const port = opened.agentPort()
    await call(port, 'note_run', { path: 'Notes.note', steps: [{ command: 'note.append', params: { text: ' #REF!' } }] })
    const checked = await call(port, 'note_check', { path: 'Notes.note' })
    expect(checked.structuredContent.diagnostics).toEqual([expect.objectContaining({ code: 'note.broken', severity: 'error' })])
    expect(checked.content[0]!.text).toMatch(/^Checked your draft of `Notes.note`: 1 error/)
    expect((await call(port, 'note_check', { path: 'Notes.note', draft: false })).structuredContent.diagnostics).toEqual([])
    expect(await opened.check({ draft: true })).toHaveLength(1)

    const elsewhere = await call(port, 'note_inspect', { path: 'Other.note' })
    expect(elsewhere.isError).toBe(true)
    expect(elsewhere.structuredContent.error.code).toBe('not-open')
    const failing = await call(port, 'note_run', { path: 'Notes.note', steps: [{ command: 'note.nothing' }] })
    expect(failing.structuredContent.error.code).toBe('command-failed')
    expect((await call(port, 'note_run', { path: 'Notes.note', steps: [] })).structuredContent.error.code).toBe('invalid-params')
  })

  it("speaks seconds to the editor for the agent's runs, reads, batches and checks, on the document and on the draft (the page's own calls stay the kit's)", async () => {
    const { editor, kit } = setUp({}, ['ai', 'kdm-state', 'draft', 'draft-model', 'model', 'check'])
    const opened = await editor
    await opened.ready()
    const { connection } = kit.last()
    const [run, inspect, commands, check, batch] = [vi.spyOn(connection.ai, 'run'), vi.spyOn(connection.ai, 'inspect'), vi.spyOn(connection.ai, 'commands'), vi.spyOn(connection, 'check'), vi.spyOn(connection.model, 'batch')]
    const path = 'Notes.note'
    const steps = [{ command: 'note.append', params: { text: '!' } }]
    for (const draft of [false, true]) {
      const spoken = { times: 'seconds', ...(draft ? { draft: true } : {}) }
      const port = opened.agentPort({ draft })
      await call(port, 'note_run', { path, steps })
      await call(port, 'note_inspect', { path, preview: false })
      await call(port, 'note_check', { path })
      await call(port, 'note_commands', { path, query: 'note' })
      expect(run.mock.lastCall![2]).toEqual(spoken)
      expect(inspect.mock.lastCall![0]).toEqual(spoken)
      expect(check.mock.lastCall![0]).toEqual(spoken)
      expect(commands.mock.lastCall).toEqual(['note', { times: 'seconds' }])
      await call(port, 'note_query', { path })
      expect(batch.mock.lastCall![0]).toMatchObject({ ops: [], ...spoken })
      await call(port, 'note_batch', { path, ops: [{ op: 'text.set', target: 'root', field: 'body', value: 'A' }] })
      expect(batch.mock.lastCall![0]).toMatchObject({ ops: [{ op: 'text.set' }], ...spoken })
    }
    await opened.commands.run('note.append', { text: '?' })
    expect(run.mock.lastCall).toHaveLength(2)
    await opened.check()
    expect(check.mock.lastCall![0]).toBeUndefined()
    await opened.commands.list('note')
    expect(commands.mock.lastCall).toEqual(['note'])
  })

  it('answers a failed run with its step, what was taken back and what stayed, as every agent tool does', async () => {
    const { kit, editor } = setUp()
    const opened = await editor
    await opened.ready()
    const run = vi.spyOn(kit.last().connection.ai, 'run')
    const steps = ['one', 'two', 'three'].map((text) => ({ command: 'note.append', params: { text } }))
    const fails = async (data: Record<string, unknown>, draft: boolean, given = steps) => {
      run.mockRejectedValueOnce(new KitRpcError(-32000, 'The text is too long.', data))
      const answer = await call(opened.agentPort({ draft }), 'note_run', { path: 'Notes.note', steps: given })
      expect(answer.isError).toBe(true)
      // A client that reads only the text reads the same.
      const { error, ...rest } = answer.structuredContent
      for (const key of Object.keys(rest)) expect(answer.content[0]!.text).toContain(`"${key}":`)
      expect(answer.content[0]!.text).toContain(JSON.stringify(error))
      return answer.structuredContent
    }
    const done = { command: 'note.append', changed: true, result: {} }
    for (const draft of [false, true]) {
      const back = await fails({ command: 'note.append', step: 2, completed: [], rolledBack: [done, done] }, draft)
      expect(back).toMatchObject({ completed: [], rolledBack: [done, done], saved: false, error: { code: 'command-failed', index: 2 } })
      expect(back).not.toHaveProperty('editedMeanwhile')
    }
    expect(await fails({ step: 2, completed: [done], rolledBack: [done], editedMeanwhile: true }, false)).toMatchObject({ completed: [done], rolledBack: [done], editedMeanwhile: true, saved: false, error: { index: 2 } })
    // The save failed after the steps ran: no step failed, and the file may hold them.
    const unsaved = await fails({ completed: [done, done, done], savedUnknown: true }, false)
    expect(unsaved).toMatchObject({ completed: [done, done, done], saved: null, savedUnknown: true })
    expect(unsaved.error).not.toHaveProperty('index')
    // An editor that says nothing of the steps before the failing one is not said to have taken them back.
    const silent = await fails({ step: 2 }, false)
    expect(silent).not.toHaveProperty('completed')
    expect(silent.error).toMatchObject({ index: 2, message: expect.stringContaining('The editor did not say whether the steps before it (2) were rolled back') })
    expect((await fails({ step: 1, reason: 'held' }, false)).error).toMatchObject({ index: 1, message: expect.stringContaining('stay in the document (not rolled back)') })
    // With no step before the failing one there is nothing to say.
    expect((await fails({ step: 0 }, false)).error.message).toMatch(/The text is too long\.$/)
  })

  it('edits live only when the page allows it, and never past what the person may do', async () => {
    const live = setUp()
    const opened = await live.editor
    await opened.ready()
    const ran = await call(opened.agentPort({ draft: false }), 'note_run', { path: 'Notes.note', steps: [{ command: 'note.append', params: { text: '!' } }] })
    expect(ran.structuredContent).toMatchObject({ live: true, saved: true })
    expect(live.kit.last().text()).toBe('!')

    document.body.innerHTML = ''
    const viewing = setUp({ permissions: { mode: 'view' } })
    const viewer = await viewing.editor
    await viewer.ready()
    const refused = await call(viewer.agentPort(), 'note_run', { path: 'Notes.note', steps: [{ command: 'note.append', params: { text: '!' } }] })
    expect(refused.structuredContent.error.code).toBe('read-only')
    await expect(viewer.draft.discard()).rejects.toBeInstanceOf(EmbedError)
  })

  it('keeps the agent off the document where the page takes its edits as a draft only, whatever a call says', async () => {
    const { editor, kit } = setUp({}, ['ai', 'kdm-state', 'draft', 'check', 'model', 'draft-model'])
    const opened = await editor
    await opened.ready()
    const port = opened.agentPort({ draft: 'only' })
    const listed = Object.fromEntries((await port.tools()).map((tool) => [tool.name, Object.keys(tool.inputSchema.properties as object)]))
    expect(listed.note_run).not.toContain('draft')
    expect(listed.note_batch).not.toContain('draft')
    // A read says which of the two it is of.
    expect(listed.note_inspect).toContain('draft')
    const [run, batch] = [vi.spyOn(kit.last().connection.ai, 'run'), vi.spyOn(kit.last().connection.model, 'batch')]
    const steps = [{ command: 'note.append', params: { text: '!' } }]
    for (const refused of [
      await call(port, 'note_run', { path: 'Notes.note', steps, draft: false }),
      await call(port, 'note_batch', { path: 'Notes.note', ops: [{ op: 'command', id: 'note.append', params: { text: '!' } }], draft: false }),
    ]) {
      expect(refused.structuredContent.error).toMatchObject({ code: 'draft-required', message: expect.stringContaining('Nothing was run') })
    }
    expect([run.mock.calls, batch.mock.calls]).toEqual([[], []])
    expect((await call(port, 'note_run', { path: 'Notes.note', steps })).structuredContent).toMatchObject({ draft: { state: 'open' }, saved: false })
    expect(kit.last().text()).toBe('')
    expect((await call(port, 'note_inspect', { path: 'Notes.note', preview: false, draft: false })).structuredContent.document.summary).toBe('')
  })

  it('refuses drafts in a kit that keeps none', async () => {
    const { editor } = setUp({}, ['ai', 'kdm-state'])
    const opened = await editor
    await opened.ready()
    expect(await opened.draft.state()).toEqual({ state: 'none', revision: null, version: null })
    await expect(opened.draft.compare()).rejects.toMatchObject({ code: 'unsupported' })
    const ran = await call(opened.agentPort(), 'note_run', { path: 'Notes.note', steps: [{ command: 'note.append', params: { text: '!' } }] })
    expect(ran.structuredContent.error.code).toBe('unsupported')
  })

  it.each(['view', 'comment'] as const)('uses declared read commands without changing anything in %s mode (EM32)', async (mode) => {
    const { files, kit, editor } = setUp({ permissions: { mode } }, ['ai', 'draft', 'model', 'kdm-state'])
    const opened = await editor
    await opened.ready()
    const note = kit.last()
    const { ai, kdmState } = note.connection
    const path = 'Notes.note'
    const port = opened.agentPort()
    const read = { id: 'file.text', enabled: true, mutates: false }
    vi.spyOn(ai, 'commands').mockResolvedValue([
      { id: 'note.append', mutates: true }, { id: 'note.legacy' }, { id: 'file.hidden', enabled: false, mutates: false },
      { id: 'edit.undo', enabled: true, mutates: false }, read,
    ])
    const run = vi.spyOn(ai, 'run')
    const version = await kdmState.version()
    const stored = await files.storage.read('f1')
    const write = vi.spyOn(files.storage, 'write')
    const changed = vi.fn()
    const draft = vi.fn()
    opened.on('changed', changed)
    opened.on('draft', draft)
    note.ensure().body = 'Meeting on Friday'
    const result = { id: note.ensure().note, text: note.text() }
    const step = { command: read.id, params: { start: 0 } }

    for (const tool of (await port.tools()).filter((tool) => ['note_run', 'note_batch'].includes(tool.name))) {
      expect(tool.annotations.readOnlyHint).toBe(true)
      expect(tool.inputSchema.properties).not.toHaveProperty('draft')
      expect(tool.inputSchema.properties).not.toHaveProperty('save')
    }
    const ran = await call(port, 'note_run', { path, steps: [step], draft: true, save: true })
    expect(ran.structuredContent).toMatchObject({ completed: [{ command: read.id, changed: false, result }], saved: false })
    expect(run).toHaveBeenCalledWith([step], false, { times: 'seconds' })
    const batch = await call(port, 'note_batch', { path, ops: [{ op: 'command', id: read.id, ref: '$note', on: [result.id], at: { time: 0 }, params: step.params }], load: [{ target: '$note' }] })
    expect(batch.structuredContent).toMatchObject({ results: [result], loaded: [{ fields: { body: result.text } }], refs: { $note: result.id }, saved: false })
    expect(run).toHaveBeenLastCalledWith([{ ...step, context: { on: [result.id], time: 0 } }], false, { times: 'seconds' })
    expect(note.batches.every((batch) => (batch.ops as unknown[]).length === 0)).toBe(true)
    run.mockClear()
    for (const id of ['note.append', 'note.legacy', 'file.hidden', 'edit.undo', 'file.unknown']) {
      expect((await call(port, 'note_run', { path, steps: [step, { command: id }], draft: false })).structuredContent.error).toMatchObject({ code: 'read-only', index: 1 })
      expect((await call(port, 'note_batch', { path, ops: [{ op: 'command', id }] })).structuredContent.error).toMatchObject({ code: 'read-only' })
    }
    expect((await call(port, 'note_batch', { path, ops: [{ op: 'command', id: read.id }, { op: 'delete', target: 'root' }] })).structuredContent.error.code).toBe('read-only')
    expect(run).not.toHaveBeenCalled()
    expect((await call(port, 'note_commands', { path, query: '' })).structuredContent).toEqual({ commands: [read], total: 1 })
    const init = await port.handle({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    expect(init?.result).toMatchObject({ instructions: expect.stringMatching(/note_commands.*note_run.*read-only/) })
    expect(await opened.draft.state()).toMatchObject({ state: 'none' })
    expect(draft).not.toHaveBeenCalled()
    expect(note.text()).toBe('Meeting on Friday')
    expect(await kdmState.version()).toEqual(version)
    expect(note.dirty).toBe(false)
    expect(changed).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(await files.storage.read('f1')).toEqual(stored)
  })

  describe("a run's steps (KitAgent section 1.1)", () => {
    const path = 'Notes.note'
    /** The open editor lists these commands, and `run` hears what reaches it. */
    async function stepping(options: { draft?: boolean } = {}, capabilities = ['ai', 'kdm-state', 'draft', 'check', 'context', 'step-names']) {
      const { editor, kit } = setUp({}, capabilities)
      const opened = await editor
      await opened.ready()
      const { ai } = kit.last().connection
      vi.spyOn(ai, 'commands').mockResolvedValue([
        { id: 'edit.delete', mutates: true, schema: { type: 'object', properties: {}, 'x-khp-reads': ['selection'] } },
        { id: 'layer.delete', mutates: true, schema: { type: 'object', properties: { layers: { type: 'array', items: { type: 'string' }, 'x-khp-role': 'targets' } } } },
        { id: 'layer.rename', mutates: true, schema: { type: 'object', properties: { id: { type: 'integer', 'x-khp-role': 'targets' }, name: { type: 'string' } } } },
        { id: 'page.count', mutates: false, schema: { type: 'object', properties: {} } },
      ])
      const run = vi.spyOn(ai, 'run').mockResolvedValue({ completed: [], saved: false })
      return { port: opened.agentPort(options), run, kit }
    }

    it.each([true, false])('carries what a step acts on, its part and its name to the editor (draft: %s)', async (draft) => {
      const { port, run } = await stepping({ draft })
      const steps = [
        { command: 'edit.delete', on: ['layer:B'], at: { part: { id: 'comp:2' } } },
        { command: 'layer.delete', on: ['layer:B', 'layer:C'] },
        { command: 'layer.rename', on: ['12'], params: { name: 'Title' }, as: 'title' },
        { command: 'edit.delete', on: ['$title'] },
      ]
      expect((await call(port, 'note_run', { path, steps })).isError).toBe(false)
      expect(run.mock.calls[0]![0]).toEqual([
        // A command that acts on the selection: the agent's own selection, never the person's.
        { command: 'edit.delete', context: { on: ['layer:B'], part: { id: 'comp:2' } } },
        { command: 'layer.delete', params: { layers: ['layer:B', 'layer:C'] } },
        { command: 'layer.rename', params: { name: 'Title', id: 12 }, as: 'title' },
        { command: 'edit.delete', context: { on: ['$title'] } },
      ])
    })

    it('takes a member of a step given as `null` as left out', async () => {
      const { port, run } = await stepping({ draft: false }, ['ai', 'kdm-state', 'draft'])
      const ran = await call(port, 'note_run', { path, steps: [{ command: 'page.count', params: null, on: null, at: null, as: null }, { command: 'layer.delete', params: null, on: ['layer:B'] }] })
      expect(ran.structuredContent.error).toBeUndefined()
      expect(run.mock.calls[0]![0]).toEqual([{ command: 'page.count' }, { command: 'layer.delete', params: { layers: ['layer:B'] } }])
    })

    it.each([
      [{ command: 'edit.delete', ids: ['layer:B'] }, 'invalid-params', 'a step has no `ids`'],
      [{ command: 'edit.delete', context: { on: ['layer:B'] } }, 'invalid-params', 'a step has no `context`'],
      [{ command: 'edit.delete', on: 'layer:B' }, 'invalid-params', '`on`'],
      [{ command: 'edit.delete', on: [] }, 'invalid-params', '`on`'],
      [{ command: 'edit.delete', at: { time: 2 } }, 'invalid-params', '`at.time`'],
      [{ command: 'edit.delete', at: { page: 2 } }, 'invalid-params', '`at` has no `page`'],
      [{ command: 'edit.delete', params: 'layer:B' }, 'invalid-params', '`params`'],
      [{ command: 'layer.delete', on: ['layer:B'], params: { layers: ['layer:A'] } }, 'invalid-params', '`layers`'],
      [{ command: 'layer.rename', on: ['1', '2'] }, 'invalid-params', 'one object'],
      [{ command: 'page.count', on: ['layer:B'] }, 'invalid-params', 'acts on no object'],
    ])('refuses %j before anything runs', async (step, code, why) => {
      const { port, run } = await stepping({ draft: false })
      const refused = await call(port, 'note_run', { path, steps: [{ command: 'page.count' }, step] })
      expect(refused.structuredContent.error).toMatchObject({ code, index: 1, message: expect.stringContaining(why) })
      expect(run).not.toHaveBeenCalled()
    })

    it.each([
      [{ command: 'edit.delete', on: ['layer:B'] }, '`on`'],
      [{ command: 'layer.delete', params: { layers: ['layer:B'] }, at: { part: { id: 'comp:2' } } }, '`at.part`'],
      [{ command: 'layer.rename', as: 'title' }, '`as`'],
    ])('refuses %j on an editor that cannot carry it', async (step, why) => {
      const { port, run } = await stepping({ draft: false }, ['ai', 'kdm-state', 'draft'])
      expect((await call(port, 'note_run', { path, steps: [step] })).structuredContent.error).toMatchObject({ code: 'unsupported', index: 0, message: expect.stringContaining(why) })
      expect(run).not.toHaveBeenCalled()
      // Objects a command takes in its own parameter need nothing of the editor.
      expect((await call(port, 'note_run', { path, steps: [{ command: 'layer.delete', on: ['layer:B'] }] })).isError).toBe(false)
      expect(run.mock.calls[0]![0]).toEqual([{ command: 'layer.delete', params: { layers: ['layer:B'] } }])
    })

    it('lists every member a step takes, and no other', async () => {
      const { port } = await stepping()
      const { items } = ((await port.tools()).find((tool) => tool.name === 'note_run')!.inputSchema.properties as any).steps
      expect(Object.keys(items.properties)).toEqual(['command', 'params', 'on', 'at', 'as'])
      expect(items.additionalProperties).toBe(false)
    })
  })

  describe("an argument's value, checked against the tool's own schema before anything runs", () => {
    const steps = [{ command: 'note.append', params: { text: '!' } }]
    const ops = [{ op: 'command', id: 'note.append', params: { text: '!' } }]

    async function serving() {
      const { editor, kit, files } = setUp({}, ['ai', 'kdm-state', 'draft', 'check', 'model'])
      const opened = await editor
      await opened.ready()
      return { opened, kit: kit.last(), files }
    }

    it('refuses a `draft` or `save` that is not true or false: neither edits or saves the document itself', async () => {
      const { opened, kit, files } = await serving()
      const live = opened.agentPort({ draft: false })
      const write = vi.spyOn(files.storage, 'write')
      for (const given of [{ draft: 'true' }, { save: 'false' }, { draft: 1 }, { save: 0 }, { draft: 'true', save: 'false' }]) {
        for (const [tool, args] of [['note_run', { steps }], ['note_batch', { ops }]] as const) {
          const refused = await call(live, tool, { path: 'Notes.note', ...args, ...given })
          const [name, value] = Object.entries(given)[0]!
          expect(refused.structuredContent.error, `${tool} ${JSON.stringify(given)}`).toMatchObject({
            code: 'invalid-params',
            message: `\`${name}\` is \`true\` or \`false\` (a JSON boolean), not ${JSON.stringify(value)}. Nothing was run.`,
          })
        }
      }
      expect((await call(live, 'note_check', { path: 'Notes.note', draft: 'true' })).structuredContent.error.code).toBe('invalid-params')
      expect(kit.text()).toBe('')
      expect(kit.batches).toEqual([])
      expect(write).not.toHaveBeenCalled()
      expect(await opened.draft.state()).toMatchObject({ state: 'none' })
    })

    it('takes a value left out as `null` as left out', async () => {
      const { opened, kit } = await serving()
      const ran = await call(opened.agentPort(), 'note_run', { path: 'Notes.note', steps, draft: null, save: null })
      expect(ran.structuredContent).toMatchObject({ draft: { state: 'open' }, saved: false })
      expect(kit.text()).toBe('')
    })

    it.each([
      ['note_inspect', '`preview` is `true` or `false` (a JSON boolean), not "no"', { preview: 'no' }],
      ['note_inspect', '`part` is a whole number, not "2"', { part: '2' }],
      ['note_inspect', '`part` is a whole number, not 1.5', { part: 1.5 }],
      ['note_inspect', '`context` is an object, not [1]', { context: [1] }],
      ['note_commands', '`query` is a string, not ["text"]', { query: ['text'] }],
      ['note_query', '`objects` is a list, not "root"', { objects: 'root' }],
      ['note_query', '`objects[1]` is a string, not 5', { objects: ['root', 5] }],
      ['note_query', '`limit` is a whole number from 1 to 200, not 500', { limit: 500 }],
      ['note_query', '`limit` is a whole number from 1 to 200, not "all"', { limit: 'all' }],
      ['note_query', '`describe` is `true` or `false` (a JSON boolean), not "yes"', { describe: 'yes' }],
      ['note_run', '`steps` is a list of 1 to 50, not {"command":"note.append"}', { steps: { command: 'note.append' } }],
      ['note_run', '`steps` is a list of 1 to 50, not of 51', { steps: Array.from({ length: 51 }, () => ({ command: 'note.append' })) }],
      ['note_batch', '`load[0]` has no `target`', { ops, load: [{ fields: ['body'] }] }],
      ['note_batch', '`load[0].fields` is a list, not "body"', { ops, load: [{ target: 'root', fields: 'body' }] }],
    ])('%s: %s', async (tool, why, args) => {
      const { opened, kit } = await serving()
      const refused = await call(opened.agentPort({ draft: false }), tool, { path: 'Notes.note', ...args })
      expect(refused.structuredContent.error).toEqual({ code: 'invalid-params', message: `${why}. Nothing was run.` })
      expect(kit.text()).toBe('')
    })
  })

  it('refuses a batch that runs a command among other operations before anything runs (KHP A16, A18)', async () => {
    const { editor, kit } = setUp({}, ['ai', 'kdm-state', 'draft', 'check', 'model'])
    const opened = await editor
    await opened.ready()
    const port = opened.agentPort({ draft: false })
    const refused = await call(port, 'note_batch', {
      path: 'Notes.note',
      ops: [
        { op: 'command', id: 'note.append', params: { text: '!' } },
        { op: 'set', target: 'no-such-object', field: 'name', value: 'y' },
      ],
    })
    expect(refused.isError).toBe(true)
    expect(refused.structuredContent.error.code).toBe('unsupported')
    expect(refused.structuredContent.error.message).toContain('note_run')
    expect(kit.last().text()).toBe('')
  })

  it('relays messages from a transport into the port and its replies back', async () => {
    const { editor } = setUp()
    const opened = await editor
    await opened.ready()
    const inbox: Array<JsonRpcMessage | null> = [null, { jsonrpc: '2.0', id: 7, method: 'ping' }]
    const replies: JsonRpcMessage[] = []
    const stop = new AbortController()
    const relayed = relayAgentPort(
      opened.agentPort(),
      {
        next: async () => {
          if (!inbox.length) {
            stop.abort()
            return null
          }
          return inbox.shift()!
        },
        reply: async (message) => {
          replies.push(message)
        },
      },
      stop.signal,
    )
    await relayed
    expect(replies).toEqual([{ jsonrpc: '2.0', id: 7, result: {} }])
  })
})
