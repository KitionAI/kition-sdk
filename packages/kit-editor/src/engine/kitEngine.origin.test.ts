// @vitest-environment jsdom
/**
 * The engine worker runs a command as the origin the editor gives (an `ai/run` step runs as the
 * agent, KitModel M12a) when the engine runs commands as an origin, and as the host's person
 * otherwise.
 */
import { describe, expect, it, vi } from 'vitest'
import type { KitModuleManifest } from './kitModule'
import { KitEngineRefusal, KitParamsError, REVISION_REASON } from './refusal'

const fake = vi.hoisted(() => ({ doc: null as unknown }))
vi.mock('./kitModule', async (actual) => ({
  ...(await actual<typeof import('./kitModule')>()),
  loadKitModule: async () => ({}),
  openKitModuleDocument: () => fake.doc,
}))

const { handle } = await import('./kitEngine.worker')

function fakeDocument(withExecuteAs: boolean) {
  const calls: Array<[string, string, string | null]> = []
  fake.doc = {
    width: 1,
    height: 1,
    revision: 0n,
    dirty: false,
    render: () => new Uint8Array(),
    renderArea: () => new Uint8Array(),
    execute: (command: string, params: string) => {
      calls.push([command, params, null])
      return '{}'
    },
    ...(withExecuteAs
      ? {
          executeAs: (command: string, params: string, origin: string) => {
            calls.push([command, params, origin])
            return '{}'
          },
        }
      : {}),
    inspect: () => '{}',
    commands: () => JSON.stringify([{ id: 'edit.thing', title: 'Thing', menu: [], shortcut: null, enabled: true, mutates: true }]),
    save: () => new Uint8Array(),
    markSaved: () => undefined,
    free: () => undefined,
  }
  return calls
}

const open = () => handle({ method: 'open', manifest: { kitId: 'kit.test' } as KitModuleManifest, name: 'a.kit', bytes: new ArrayBuffer(1), lent: null })
const agent = { kind: 'agent', principal: 'user:test', label: 'ai/run' } as const
const system = { kind: 'system', principal: 'kdm', label: 'emailsync' } as const

describe('the engine worker running a command as an origin', () => {
  it('runs it as the origin given, in the engine’s form, and as the person when none is given', async () => {
    const calls = fakeDocument(true)
    await open()
    await handle({ method: 'execute', command: 'edit.thing', params: { a: 1 }, origin: agent })
    await handle({ method: 'execute', command: 'edit.thing', params: {} })
    expect(calls).toEqual([
      ['edit.thing', '{"a":1}', '["agent","user:test","ai/run"]'],
      ['edit.thing', '{}', null],
    ])
  })

  it('runs it as the host’s person on an engine that cannot take an origin', async () => {
    const calls = fakeDocument(false)
    await open()
    await handle({ method: 'execute', command: 'edit.thing', params: {}, origin: agent })
    expect(calls).toEqual([['edit.thing', '{}', null]])
  })

  it('runs a host’s change as the system origin with its label, and refuses it on an engine that cannot keep it out of the undo history', async () => {
    const calls = fakeDocument(true)
    await open()
    await handle({ method: 'execute', command: 'edit.thing', params: { a: 1 }, origin: system })
    expect(calls).toEqual([['edit.thing', '{"a":1}', '["system","kdm","emailsync"]']])

    const plain = fakeDocument(false)
    await open()
    const failure = await handle({ method: 'execute', command: 'edit.thing', params: {}, origin: system }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(KitEngineRefusal)
    expect(failure).toMatchObject({ reason: 'unsupported' })
    expect(plain).toEqual([])
  })

  it('runs a command meant for one revision only over that one, whatever the page has heard of', async () => {
    const calls = fakeDocument(false)
    await open()
    const undo = (revision: number) => handle({ method: 'execute', command: 'edit.undo', params: { scope: 'agent' }, revision })
    await undo(0)
    ;(fake.doc as { revision: bigint }).revision = 1n
    const failure = await undo(0).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(KitEngineRefusal)
    expect(failure).toMatchObject({ reason: REVISION_REASON })
    expect(calls).toHaveLength(1)
  })

  // regressions/issue-host-run-in-open-editor
  it('tells the engine that a host’s step is in the published form, and says nothing of any other step', async () => {
    fakeDocument(true)
    const given: unknown[][] = []
    ;(fake.doc as { executeAs: unknown }).executeAs = (...args: unknown[]) => {
      given.push(args)
      return 'null'
    }
    await open()
    await handle({ method: 'execute', command: 'edit.thing', params: {}, origin: system, published: true })
    await handle({ method: 'execute', command: 'edit.thing', params: {}, origin: system })
    await handle({ method: 'execute', command: 'edit.thing', params: {}, origin: agent })
    expect(given).toEqual([
      ['edit.thing', '{}', '["system","kdm","emailsync"]', true],
      ['edit.thing', '{}', '["system","kdm","emailsync"]'],
      ['edit.thing', '{}', '["agent","user:test","ai/run"]'],
    ])
  })

  it('answers an engine’s refusal of the parameters (kition_kit::schema::refusal) as its text and its errors', async () => {
    const errors = [{ path: '/values/Nmae', message: '`values` names no field `Nmae`', expected: 'a field of the table' }]
    fakeDocument(true)
    ;(fake.doc as { executeAs: unknown }).executeAs = () => {
      throw new Error(`${errors[0].message}\u001e${JSON.stringify(errors)}`)
    }
    await open()
    const failure = await handle({ method: 'execute', command: 'edit.thing', params: {}, origin: agent }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(KitParamsError)
    expect((failure as KitParamsError).message).toBe('`values` names no field `Nmae`')
    expect((failure as KitParamsError).errors).toEqual(errors)
    // Any other failure keeps its message.
    ;(fake.doc as { executeAs: unknown }).executeAs = () => {
      throw new Error('no such layer')
    }
    const other = await handle({ method: 'execute', command: 'edit.thing', params: {}, origin: agent }).catch((error: unknown) => error)
    expect(other).not.toBeInstanceOf(KitParamsError)
    expect((other as Error).message).toBe('no such layer')
  })

  it('tells the page whether the agent has an undo scope of its own (C3b): only an engine that runs commands as an origin', async () => {
    fakeDocument(true)
    expect(((await open()).value as { origins?: boolean }).origins).toBe(true)
    fakeDocument(false)
    expect(((await open()).value as { origins?: boolean }).origins).toBeUndefined()
  })
})

describe('the engine worker serving an agent through the editor', () => {
  it('reads and lists through the engine’s agent face (agentInspect, agentCommands), and the person’s without one', async () => {
    fakeDocument(true)
    const opened = (await open()).value as { agentFace?: boolean }
    expect(opened.agentFace).toBeUndefined()
    expect((await handle({ method: 'agentInspect' })).value).toEqual({})
    expect(((await handle({ method: 'agentCommands' })).value as Array<{ id: string }>).map((command) => command.id)).toEqual(['edit.thing'])

    fakeDocument(true)
    Object.assign(fake.doc as object, {
      agentInspect: () => '{"layers":["layer:1"],"canUndo":false,"canRedo":false}',
      agentCommands: () => JSON.stringify([{ id: 'layer.add', title: 'Add layer', menu: [], shortcut: null, enabled: true, mutates: true }]),
    })
    const faced = (await open()).value as { agentFace?: boolean }
    expect(faced.agentFace).toBe(true)
    expect((await handle({ method: 'agentInspect' })).value).toEqual({ layers: ['layer:1'], canUndo: false, canRedo: false })
    expect(((await handle({ method: 'agentCommands' })).value as Array<{ id: string }>).map((command) => command.id)).toEqual(['layer.add'])
  })

  // regressions/issue-open-summary-is-the-kits
  it("says the engine's one line on the document (summary), and that an engine has none", async () => {
    fakeDocument(true)
    expect(((await open()).value as { summary?: boolean }).summary).toBeUndefined()
    expect((await handle({ method: 'summary' })).value).toBeNull()
    fakeDocument(true)
    Object.assign(fake.doc as object, { summary: () => '2 tables, 14 records' })
    expect(((await open()).value as { summary?: boolean }).summary).toBe(true)
    expect((await handle({ method: 'summary' })).value).toBe('2 tables, 14 records')
  })

  it("checks as the agent reads it (agentCheck) for an agent, and as the person's (check) otherwise or without one", async () => {
    fakeDocument(true)
    Object.assign(fake.doc as object, { check: () => JSON.stringify({ diagnostics: [{ severity: 'error', message: 'shape 3 overflows' }] }) })
    await open()
    expect((await handle({ method: 'check', agent: true })).value).toEqual([{ severity: 'error', message: 'shape 3 overflows' }])
    fakeDocument(true)
    Object.assign(fake.doc as object, {
      check: () => JSON.stringify({ diagnostics: [{ severity: 'error', message: 'shape 3 overflows' }] }),
      agentCheck: () => JSON.stringify({ diagnostics: [{ severity: 'error', message: 'shape:slide-1/3 overflows' }] }),
    })
    expect(((await open()).value as { agentFace?: boolean }).agentFace).toBe(true)
    expect((await handle({ method: 'check', agent: true })).value).toEqual([{ severity: 'error', message: 'shape:slide-1/3 overflows' }])
    expect((await handle({ method: 'check' })).value).toEqual([{ severity: 'error', message: 'shape 3 overflows' }])
  })

  it('adds the stored values the schema does not allow (invalidValues, A21a) to a check, and answers them alone for an inspection', async () => {
    const stored = { code: 'film.invalid-value', severity: 'warning', target: { objectId: 'clip:4', path: 'speed' }, message: '`speed` stores "fast".' }
    const own = [{ code: 'film.missing-media', severity: 'error', target: {}, message: 'gone' }, { code: 'film.empty-track', severity: 'info', target: {}, message: 'empty' }]
    const engine = { check: () => JSON.stringify({ diagnostics: own }), invalidValues: vi.fn(() => JSON.stringify({ diagnostics: [stored] })) }
    fakeDocument(true)
    Object.assign(fake.doc as object, engine)
    expect(((await open()).value as { invalidValues?: boolean }).invalidValues).toBe(true)
    for (const agent of [true, undefined]) expect((await handle({ method: 'check', agent })).value).toEqual([own[0], stored, own[1]])
    expect((await handle({ method: 'invalidValues' })).value).toEqual([stored])
    expect(engine.invalidValues).toHaveBeenCalledTimes(3)
    // A document that has made no KDM state stores none, and is not made to; nor is an engine before the member asked.
    fakeDocument(true)
    Object.assign(fake.doc as object, engine)
    Object.defineProperty(fake.doc as object, 'hasKdmState', { value: false })
    await open()
    expect((await handle({ method: 'check' })).value).toEqual(own)
    fakeDocument(true)
    Object.assign(fake.doc as object, { check: engine.check })
    expect(((await open()).value as { invalidValues?: boolean }).invalidValues).toBeUndefined()
    expect((await handle({ method: 'check' })).value).toEqual(own)
    expect((await handle({ method: 'invalidValues' })).value).toEqual([])
    expect(engine.invalidValues).toHaveBeenCalledTimes(3)
  })
})
