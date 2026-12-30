/// <reference types="node" />
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { BatchError, parseSchema, type BatchRequest, type Origin } from '@kition/kdm'
import { afterEach, describe, expect, it } from 'vitest'
import { KITS_SERVICE_TEMPLATE_CODES, KitProtocolConnection, KitProtocolError, KitsService, openHeadless } from '../src/node'
import type { ModelList, ModelObject, ModelText } from '../src/index'
import { FakeKitModel } from './fakeKitModel'

const schema = parseSchema(readFileSync(fileURLToPath(new URL('./fixtures/test-schema.json', import.meta.url)), 'utf8'))
const fakeKits = fileURLToPath(new URL('./fixtures/fake-kits.mjs', import.meta.url))

interface Shape extends ModelObject {
  kind: 'rect' | 'ellipse'
  x: number
  y: number
  fill: string | null
  get label(): ModelText
  set label(value: string)
}
interface Page extends ModelObject {
  title: string
  readonly shapes: ModelList<Shape, { kind: 'rect' | 'ellipse'; x: number; y: number }>
}

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kition-sdk-headless-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/**
 * `kition-kits serve` in this process: one document in one kit, its object model answered by a
 * test kit's document, errors in the service's shape, over a pair of streams.
 */
async function fakeService() {
  const dir = scratchDir()
  const ran: Array<{ id: string; origin: Origin }> = []
  const kdmState = new FakeKitModel(schema, 'page', { title: 'One' }, {
    commands: [{ id: 'page.clear', title: 'Clear', mutates: true, enabled: true }],
    command: (id, _params, origin, kit) => {
      ran.push({ id, origin })
      kit.set('page', 'title', '')
      return { cleared: true }
    },
  })
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  let dirty = false
  let conflict = false
  let path = ''
  const state = () => ({ kitId: 'kit.test', documentId: '7', path, title: 'Page', format: 'test', readOnly: false, dirty, canUndo: false, canRedo: false, conflict, version: 0, summary: '', details: {} })
  const handle = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    calls.push({ method, params })
    if (method === 'kits.initialize') return { serviceVersion: 1, protocolVersion: 1, workspace: true, kits: [{ id: 'kit.test', name: 'Test', extensions: ['test'], creates: [], installed: true }] }
    if (method === 'documents.open' || method === 'documents.create') {
      path = params.path as string
      return state()
    }
    if (method === 'template.new') {
      if (params.template === 'notes.txt') throw { code: -32053, message: 'template unsupported', data: { reason: 'template_unsupported', detail: 'notes.txt is in no format this kit instantiates' } }
      return { name: (params.path as string).split('/').at(-1), version: 'v1', format: 'test', lossy: [{ code: 'macros_dropped', detail: 'No macros.' }], assets: { copied: [], missing: [] } }
    }
    if (params.kit !== 'kit.test') throw { code: -32602, message: 'unknown kit', data: { reason: 'unknown_kit' } }
    if (params.documentId !== '7') throw { code: -32010, message: 'document not found', data: { reason: 'document_not_found' } }
    switch (method) {
      case 'documents.get':
        return state()
      case 'command.list':
        return { commands: [{ id: 'page.clear', title: 'Clear', group: 'page', params: {}, mutates: true, enabled: true }] }
      case 'command.execute':
        dirty = true
        return { changed: true, result: { origin: params.origin }, document: state() }
      case 'model.describe':
        return kdmState.describe()
      case 'model.batch': {
        const { kit: _, documentId: __, ...request } = params
        try {
          const answer = await kdmState.batch(request as BatchRequest)
          if (((request.ops as unknown[] | undefined)?.length ?? 0) > 0) dirty = true
          return answer
        } catch (error) {
          if (!(error instanceof BatchError)) throw error
          throw { code: -32022, message: 'invalid command parameters', data: { reason: 'invalid_params', detail: error.message, model: { code: error.code, index: error.index, message: error.message } } }
        }
      }
      case 'documents.reload':
        conflict = false
        dirty = false
        return state()
      case 'documents.save':
        if (conflict) throw { code: -32015, message: 'the file changed since it was read', data: { reason: 'file_conflict' } }
        dirty = false
        return state()
      case 'documents.saveAs':
        path = params.path as string
        dirty = false
        return state()
      default:
        throw { code: -32601, message: `method not found: ${method}` }
    }
  }
  const toService = new PassThrough()
  const fromService = new PassThrough()
  let buffer = ''
  toService.setEncoding('utf8')
  toService.on('data', async (chunk: string) => {
    buffer += chunk
    let end: number
    while ((end = buffer.indexOf('\n')) >= 0) {
      const { id, method, params } = JSON.parse(buffer.slice(0, end)) as { id: number; method: string; params: Record<string, unknown> }
      buffer = buffer.slice(end + 1)
      try {
        fromService.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: await handle(method, params) })}\n`)
      } catch (error) {
        fromService.write(`${JSON.stringify({ jsonrpc: '2.0', id, error })}\n`)
      }
    }
  })
  const open = async () => {
    const connection = new KitProtocolConnection(fromService, toService)
    cleanups.push(() => connection.close())
    return KitsService.connect(connection, dir)
  }
  return { dir, kdmState, ran, calls, open, conflictNext: () => (conflict = true) }
}

/** What the service's schema requires of its answers. */
const contract = (JSON.parse(readFileSync(fileURLToPath(new URL('../../../base/schemas/kits-service.schema.json', import.meta.url)), 'utf8')) as { $defs: Record<'initializeResult' | 'kit' | 'document' | 'executeResult', { required: string[] }> & { kitId: { pattern: string } } }).$defs

/** A state of the test kit's document, as the service answers it. */
const pageState = { kitId: 'kit.test', documentId: '7', path: 'page.test', title: 'Page', format: 'test', readOnly: false, dirty: true, canUndo: true, canRedo: false, conflict: false, version: 3, summary: '', details: {} }

/** A connection whose service the test speaks for: what was sent, and what it says. */
function wire() {
  const toService = new PassThrough()
  const fromService = new PassThrough()
  const connection = new KitProtocolConnection(fromService, toService)
  cleanups.push(() => connection.close())
  const sent: Array<[number, string]> = []
  let buffer = ''
  const read = () => {
    buffer += (toService.read() as Buffer | null)?.toString() ?? ''
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const { id, method } = JSON.parse(line) as { id: number; method: string }
      sent.push([id, method])
    }
    return sent
  }
  const line = (text: string) => void fromService.write(`${text}\n`)
  /** Several answers that arrive as one chunk. */
  const say = (...answers: object[]) => line(answers.map((answer) => JSON.stringify({ jsonrpc: '2.0', ...answer })).join('\n'))
  return { connection, toService, fromService, sent: read, line, say }
}

/** The test kit's document, open over a connection whose service the test speaks for; two requests were made. */
async function openPage() {
  const spoken = wire()
  const connecting = KitsService.connect(spoken.connection, scratchDir())
  spoken.say({ id: 1, result: { serviceVersion: 1, protocolVersion: 1, workspace: true, kits: [] } })
  const opening = (await connecting).open('page.test')
  spoken.say({ id: 2, result: pageState })
  return { ...spoken, file: await opening }
}

describe('@kition/script/node headless kits (kition-kits serve)', () => {
  it('opens an encrypted file with the password it is given', async () => {
    const fake = await fakeService()
    const service = await fake.open()
    await service.open(join(fake.dir, 'pages', 'locked.test'), { password: 'correct horse' })
    expect(fake.calls.at(-1)).toEqual({ method: 'documents.open', params: { path: 'pages/locked.test', password: 'correct horse' } })
  })

  it('scripts a document through the kit’s own model.describe and model.batch', async () => {
    const fake = await fakeService()
    const service = await fake.open()
    expect(service.kits.map((kit) => kit.id)).toEqual(['kit.test'])
    const file = await service.open(join(fake.dir, 'pages', 'page.test'))
    expect(fake.calls.at(-1)).toEqual({ method: 'documents.open', params: { path: 'pages/page.test' } })
    expect(file.state).toMatchObject({ documentId: '7', dirty: false, path: 'pages/page.test' })
    // No registered schema: the handle takes the kit's (`model.describe`).
    const doc = await file.model<Page>({ origin: { kind: 'extension', principal: 'test:headless' } })
    const events: string[] = []
    doc.on('changed', (event) => events.push(event.origin))
    const answer = await doc.run(async (context) => {
      const shape = context.root.shapes.add({ kind: 'ellipse', x: 3, y: 4 })
      shape.label = 'Hi'
      context.root.title = 'Two'
      context.commands.run('page.clear', {})
      context.root.load(['title', 'shapes'])
      shape.load(['label', 'x'])
      await context.sync()
      return { id: shape.id, label: shape.label.toString(), x: shape.x, title: context.root.title, count: context.root.shapes.length }
    })
    expect(answer).toMatchObject({ label: 'Hi', x: 3, title: '', count: 1 })
    expect(fake.kdmState.text(answer.id, 'label')).toBe('Hi')
    expect(fake.ran).toEqual([{ id: 'page.clear', origin: { kind: 'extension', principal: 'test:headless' } }])
    expect(events).toEqual(['local'])
    expect(file.state.dirty).toBe(true)
    expect(await doc.commands.enabled('page.clear')).toBe(true)
    expect(await doc.describe()).toMatchObject({ kit: 'kit.test', rootId: 'page', commands: [{ id: 'page.clear' }] })
    const saved: unknown[] = []
    doc.on('saved', (event) => saved.push(event))
    await file.save()
    expect(file.state.dirty).toBe(false)
    expect(saved).toEqual([{ version: null, uri: 'pages/page.test' }])
    // The host acting for the person: a command as `system`.
    expect(await file.execute('page.clear', {}, 'system')).toEqual({ origin: 'system' })
    await file.execute('page.clear', {}, 'system', 'emailsync')
    expect(fake.calls.at(-1)).toMatchObject({ method: 'command.execute', params: { origin: 'system', originLabel: 'emailsync' } })
    await file.saveAs(join(fake.dir, 'copy.test'))
    expect(fake.calls.at(-1)).toMatchObject({ method: 'documents.saveAs', params: { path: 'copy.test' } })
  })

  it('makes a new document from a template by workspace paths (template.new)', async () => {
    const fake = await fakeService().then(async (fake) => ({ ...fake, service: await fake.open() }))
    const made = await fake.service.templateNew(join(fake.dir, 'templates', 'lease.testtpl'), 'contracts/flat.test', {
      kit: 'kit.test',
      properties: { title: 'Flat 4' },
      comments: 'keep',
      assets: join(fake.dir, 'pictures.zip'),
    })
    expect(fake.calls.at(-1)).toEqual({
      method: 'template.new',
      params: { template: 'templates/lease.testtpl', path: 'contracts/flat.test', kit: 'kit.test', properties: { title: 'Flat 4' }, comments: 'keep', assets: 'pictures.zip' },
    })
    expect(made).toEqual({ name: 'flat.test', version: 'v1', format: 'test', lossy: [{ code: 'macros_dropped', detail: 'No macros.' }], assets: { copied: [], missing: [] } })
    await fake.service.templateNew('a.testtpl', 'b.test')
    expect(fake.calls.at(-1)).toEqual({ method: 'template.new', params: { template: 'a.testtpl', path: 'b.test' } })
    await expect(fake.service.templateNew('notes.txt', 'c.test')).rejects.toMatchObject({ name: 'KitProtocolError', reason: 'template_unsupported', code: KITS_SERVICE_TEMPLATE_CODES.template_unsupported })
  })

  it('answers object-model errors as BatchError, others as KitProtocolError, and a conflict as an event', async () => {
    const fake = await fakeService()
    const service = await fake.open()
    const file = await service.open('page.test')
    const doc = await file.model()
    const missing = await doc.batch({ ops: [], load: [{ target: 'nope' }] }).catch((error: unknown) => error)
    expect(missing).toBeInstanceOf(BatchError)
    expect(missing).toMatchObject({ code: 'not-found' })
    expect((await doc.batch({ load: [{ target: 'root', fields: ['title'] }] })).loaded[0].fields.title).toBe('One')
    const error = await service.connection.request('documents.save', { kit: 'kit.test', documentId: '8' }).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(KitProtocolError)
    expect((error as KitProtocolError).reason).toBe('document_not_found')
    const conflicts: unknown[] = []
    doc.on('conflict', (event) => conflicts.push(event))
    fake.conflictNext()
    await expect(file.save()).rejects.toMatchObject({ name: 'KitProtocolError', reason: 'file_conflict' })
    expect(conflicts).toHaveLength(1)
    expect((await file.refresh()).conflict).toBe(true)
    await file.reload()
    expect(file.state).toMatchObject({ conflict: false, dirty: false })
  })

  it('starts kition-kits serve on a workspace, opens a new file, and shuts it down', async () => {
    const root = scratchDir()
    const service = await KitsService.launch({ workspace: root, kits: ['/kits/kition-fake'], executable: fakeKits })
    expect(service.kits).toEqual([{ id: 'kit.fake', name: 'Fake', extensions: ['fake'], creates: ['fake'], installed: true, from: ['/kits/kition-fake'] }])
    const file = await service.create(join(root, 'a.fake'))
    expect(file.state.path).toBe('a.fake')
    const described = await (await file.model()).describe()
    expect(described).toMatchObject({ root: 'Presentation', rootId: 'slide' })
    await service.shutdown()
    await expect(service.connection.request('kits.ping')).rejects.toThrow()

    const opened = await openHeadless('/kits/kition-fake', join(root, 'b.fake'), { executable: fakeKits })
    expect(opened.state.path).toBe('b.fake')
    await opened.shutdown()
    expect(existsSync(join(root, 'b.fake'))).toBe(false)
  })

  it('names the font folders to the service', async () => {
    const root = scratchDir()
    const service = await KitsService.launch({ workspace: root, fonts: [join(root, 'ours'), 'more'], executable: fakeKits })
    expect(service.kits).toMatchObject([{ fonts: [join(root, 'ours'), resolve('more')] }])
    await service.shutdown()
  })

  it('reports a service that exits before it answers', async () => {
    const root = scratchDir()
    await expect(KitsService.launch({ workspace: root, executable: fakeKits, env: { FAKE_KITS_EXIT: '3' } })).rejects.toThrow(/exited \(3\) before it answered/)
  })

  it('stops a service that starts and never answers', async () => {
    const root = scratchDir()
    const pid = join(root, 'pid')
    const started = Date.now()
    // It has time to start, so that it is there to be stopped: it holds its streams open and ignores being asked to end.
    const launch = KitsService.launch({ workspace: root, executable: fakeKits, startTimeoutMs: 1_500, env: { FAKE_KITS_START: 'silent', FAKE_KITS_PID: pid } })
    await expect(launch).rejects.toMatchObject({ name: 'KitProtocolError', reason: 'call_timeout', message: expect.stringContaining('did not answer kits.initialize in 1500 ms') })
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(() => process.kill(Number(readFileSync(pid, 'utf8')), 0)).toThrow(/ESRCH/)
  }, 15_000)

  it('stops a service whose first answer is not the protocol', async () => {
    const root = scratchDir()
    const answering = (line: string) => KitsService.launch({ workspace: root, executable: fakeKits, env: { FAKE_KITS_START: line } })
    await expect(answering('Starting the kits...')).rejects.toThrow('kition-kits answered a line that is not JSON: Starting the kits...')
    await expect(answering('[]')).rejects.toThrow('a line that is no message')
    await expect(answering('{"jsonrpc":"2.0","id":1}')).rejects.toThrow('kits.initialize with neither a result nor an error')
    await expect(answering('{"jsonrpc":"2.0","id":1,"error":"no"}')).rejects.toThrow('kits.initialize with neither a result nor an error')
    await expect(answering('{"jsonrpc":"2.0","id":1,"result":null}')).rejects.toThrow('kits.initialize without its version')
    await expect(answering('{"jsonrpc":"2.0","id":9,"result":{}}')).rejects.toThrow('a request that was not made')
    await expect(answering('{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"not JSON"}}')).rejects.toMatchObject({ name: 'KitProtocolError', code: -32700 })
  }, 15_000)

  it('fails a request that is not answered in its time, and goes on with the others', async () => {
    const toService = new PassThrough()
    const fromService = new PassThrough()
    const answer = (id: number, result: unknown) => fromService.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
    const connection = new KitProtocolConnection(fromService, toService, { timeoutMs: 50 })
    cleanups.push(() => connection.close())
    const patient = connection.request('documents.preview', {}, { timeoutMs: Infinity })
    await expect(connection.request('documents.save')).rejects.toMatchObject({ code: -32051, reason: 'call_timeout', message: expect.stringContaining('did not answer documents.save in 50 ms') })
    // The late answer is for nobody; the connection goes on, and a request with no limit still waits.
    answer(2, 'late')
    const next = connection.request('kits.ping', {}, { timeoutMs: 5_000 })
    answer(3, {})
    expect(await next).toEqual({})
    // A notification and an empty line are no answers.
    fromService.write('\n{"jsonrpc":"2.0","method":"kits.changed"}\n')
    answer(1, null)
    expect(await patient).toBeNull()
    await expect(connection.request('kits.ping', {}, { timeoutMs: 0 })).rejects.toThrow(RangeError)
  })

  it('ends the connection on a line that is not the protocol: whose answer it was is not known', async () => {
    const toService = new PassThrough()
    const fromService = new PassThrough()
    const connection = new KitProtocolConnection(fromService, toService)
    const waiting = [connection.request('documents.save'), connection.request('documents.get')].map((request) => request.catch((error: Error) => error.message))
    fromService.write('{"jsonrpc":"2.0","id":1,"resu\n')
    expect(await Promise.all(waiting)).toEqual(Array(2).fill('kition-kits answered a line that is not JSON: {"jsonrpc":"2.0","id":1,"resu'))
    await expect(connection.request('kits.ping')).rejects.toThrow('a line that is not JSON')
  })

  it('fails its requests when the service takes no more input', async () => {
    const toService = new PassThrough()
    const connection = new KitProtocolConnection(new PassThrough(), toService)
    const waiting = connection.request('documents.save')
    toService.destroy(new Error('EPIPE'))
    await expect(waiting).rejects.toThrow('cannot write to kition-kits: EPIPE')
  })

  it('does not send a request larger than the service reads, and goes on with the others', async () => {
    const { connection, sent, say } = wire()
    const saving = connection.request('documents.save')
    // What the service reads: 64 MiB of a message, without its line end.
    const room = 64 * 1024 * 1024 - Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'model.batch', params: { text: '' } }))
    await expect(connection.request('model.batch', { text: 'x'.repeat(room + 1) })).rejects.toThrow(/model\.batch was not sent: its message has 67108865 bytes, and kition-kits reads at most 67108864/)
    // Bytes count, not characters.
    await expect(connection.request('model.batch', { text: '\u00e9'.repeat(room / 2 + 1) })).rejects.toThrow(RangeError)
    expect(sent()).toEqual([[1, 'documents.save']])
    const batch = connection.request('model.batch', { text: 'x'.repeat(room) })
    // The two that were not sent had an id each.
    expect(sent()).toEqual([[1, 'documents.save'], [4, 'model.batch']])
    say({ id: 4, result: 'batch' })
    say({ id: 1, result: 'saved' })
    expect([await batch, await saving]).toEqual(['batch', 'saved'])
  }, 20_000)

  it('goes on after an error that names no request', async () => {
    const { connection, say } = wire()
    const parse = { id: null, error: { code: -32700, message: 'parse error' } }
    // Two wait: nobody knows whose it is, and both are answered.
    const waiting = [connection.request('documents.save'), connection.request('model.batch')]
    say(parse)
    say({ id: 1, result: 'saved' })
    say({ id: 2, result: 'batch' })
    expect(await Promise.all(waiting)).toEqual(['saved', 'batch'])
    // One waits: it may still be of another, whose time ran out or which was answered. It waits for its own answer.
    const waits = connection.request('documents.get')
    say(parse)
    say({ id: 3, result: 'state' })
    expect(await waits).toBe('state')
    // The request it was about is never answered: it has its time, and the connection goes on.
    const stranded = connection.request('documents.preview', {}, { timeoutMs: 5 })
    say(parse)
    await expect(stranded).rejects.toMatchObject({ name: 'KitProtocolError', reason: 'call_timeout' })
    const ping = connection.request('kits.ping')
    say({ id: 5, result: 'pong' })
    expect(await ping).toBe('pong')
    // The only request a connection ever made is the one it is about.
    const first = wire()
    const refused = first.connection.request('kits.initialize', {}, { timeoutMs: Infinity })
    first.say(parse)
    await expect(refused).rejects.toMatchObject({ name: 'KitProtocolError', code: -32700 })
  })

  it('drops an answer that comes too late, whatever is in it', async () => {
    const { connection, say, line } = wire()
    await expect(connection.request('documents.preview', {}, { timeoutMs: 5 })).rejects.toMatchObject({ reason: 'call_timeout' })
    const saving = connection.request('documents.save')
    line('{"id":1,"result":{}}')
    line('{"jsonrpc":"1.0","id":1}')
    line('{"jsonrpc":"2.0","id":1,"error":"no"}')
    say({ id: 2, result: 'saved' })
    expect(await saving).toBe('saved')
  })

  it('gives a request made while another is written out an id of its own', async () => {
    const { connection, say, sent } = wire()
    let inner: Promise<unknown> | undefined
    const outer = connection.request('model.batch', { toJSON: () => ((inner = connection.request('documents.get')), {}) }, { timeoutMs: 1_000 })
    const ids = Object.fromEntries(sent().map(([id, method]) => [method, id]))
    expect(new Set(Object.values(ids)).size).toBe(2)
    say({ id: ids['documents.get'], result: 'state' }, { id: ids['model.batch'], result: 'batch' })
    expect([await inner, await outer]).toEqual(['state', 'batch'])
  })

  it('takes no answer that is not JSON-RPC 2.0, and fails the request it names', async () => {
    const { connection, say, line } = wire()
    const other = connection.request('documents.get')
    const failed = async (answer: (id: number) => object) => {
      const request = connection.request('documents.save')
      line(JSON.stringify(answer(asked++)))
      return request.then(() => 'answered', (error: Error) => error.message)
    }
    let asked = 2
    expect(await failed((id) => ({ jsonrpc: '1.0', id, result: {} }))).toMatch(/^kition-kits answered documents\.save with a message that is not JSON-RPC 2\.0: /)
    expect(await failed((id) => ({ id, result: {} }))).toMatch(/with a message that is not JSON-RPC 2\.0/)
    expect(await failed((id) => ({ jsonrpc: '2.0', id, method: 'documents.save', result: {} }))).toMatch(/documents\.save with a request/)
    expect(await failed((id) => ({ jsonrpc: '2.0', id, result: {}, error: { code: 1, message: 'no' } }))).toMatch(/with both a result and an error/)
    // What the service asks for by itself is nobody's answer.
    line('{"jsonrpc":"2.0","id":99,"method":"kits.changed"}')
    say({ id: 1, result: 'state' })
    expect(await other).toBe('state')
    // Nobody's message of another protocol: whose answer it was is not known.
    const last = connection.request('documents.get')
    line('{"level":"info","message":"started"}')
    await expect(last).rejects.toThrow('a message that is not JSON-RPC 2.0')
    await expect(connection.request('kits.ping')).rejects.toThrow('a message that is not JSON-RPC 2.0')
  })

  it('starts with no service whose first answer lacks what the schema requires', async () => {
    const root = scratchDir()
    const launch = (line: string) => KitsService.launch({ workspace: root, executable: fakeKits, env: { FAKE_KITS_START: line } })
    await expect(launch('{"jsonrpc":"1.0","id":1,"result":{"serviceVersion":1}}')).rejects.toThrow('not JSON-RPC 2.0')
    await expect(launch('{"jsonrpc":"2.0","id":1,"result":{"serviceVersion":1}}')).rejects.toThrow('kits.initialize without a valid')
    const kit = { id: 'kit.test', name: 'Test', extensions: ['test'], creates: [], installed: true }
    const answer: Record<string, unknown> = { serviceVersion: 1, protocolVersion: 1, workspace: true, kits: [kit] }
    const connect = (result: unknown) => {
      const { connection, say } = wire()
      const service = KitsService.connect(connection, root)
      say({ id: 1, result })
      return service
    }
    expect((await connect(answer)).kits).toEqual([kit])
    expect(contract.initializeResult.required.length).toBeGreaterThan(3)
    for (const name of contract.initializeResult.required) {
      await expect(connect({ ...answer, [name]: undefined }), name).rejects.toThrow('kits.initialize without')
      await expect(connect({ ...answer, [name]: 'no' }), name).rejects.toThrow('kits.initialize without')
    }
    for (const name of contract.kit.required) await expect(connect({ ...answer, kits: [kit, { ...kit, [name]: undefined }] }), name).rejects.toThrow('without a valid `kits`')
  }, 15_000)

  it('has saved nothing, and keeps the state it knows, when the answer is no document', async () => {
    const { connection, say } = wire()
    const state = pageState
    let id = 1
    const next = <T>(request: Promise<T>, result: unknown) => {
      say({ id: id++, result })
      return request
    }
    const service = await next(KitsService.connect(connection, scratchDir()), { serviceVersion: 1, protocolVersion: 1, workspace: true, kits: [] })
    await expect(next(service.open('page.test'), {})).rejects.toThrow('documents.open without a valid `kitId`: {}')
    const file = await next(service.open('page.test'), state)
    const saved: unknown[] = []
    file.onSaved((event) => saved.push(event))
    const { required } = contract.document
    expect(required.length).toBeGreaterThan(12)
    const wrong = [{}, null, [], ...required.flatMap((name) => [{ ...state, dirty: false, [name]: undefined }, { ...state, dirty: false, [name]: name === 'details' ? [] : name === 'version' ? -1 : ['no'] }])]
    for (const answer of wrong) {
      await expect(next(file.save(), answer), JSON.stringify(answer)).rejects.toThrow('kition-kits answered documents.save without a valid')
      expect([file.state, saved]).toEqual([state, []])
    }
    for (const request of [() => file.saveAs('b.test'), () => file.reload(), () => file.refresh(), () => file.execute('page.clear')]) await expect(next(request(), {})).rejects.toThrow('without a valid')
    expect([file.state, saved]).toEqual([state, []])
    // A command that closed the document has no state of it to give.
    expect(await next(file.execute('file.close'), { changed: false, result: { closed: true } })).toEqual({ closed: true })
    await next(file.save(), { ...state, dirty: false })
    expect([file.state.dirty, saved]).toEqual([false, [{ version: null, uri: 'page.test' }]])
  })

  it('has the state of the last answer when several arrive at once', async () => {
    const { file, say } = await openPage()
    const saved = { ...pageState, dirty: false, version: 4 }
    const edited = { ...pageState, dirty: true, version: 5 }
    // Each pair is asked at once and answered in one chunk, in the order of the requests.
    let id = 3
    const both = async (first: Promise<unknown>, second: Promise<unknown>, answers: [unknown, unknown]) => {
      say({ id: id++, result: answers[0] }, { id: id++, result: answers[1] })
      await Promise.all([first, second])
      return file.state
    }
    const edit = () => file.execute('page.clear')
    const executed = { changed: true, document: edited }
    expect(await both(file.save(), edit(), [saved, executed])).toEqual(edited)
    expect(await both(edit(), file.save(), [executed, saved])).toEqual(saved)
    for (const read of [() => file.saveAs('b.test'), () => file.reload(), () => file.refresh()]) {
      expect(await both(read(), edit(), [saved, executed])).toEqual(edited)
      expect(await both(edit(), read(), [executed, saved])).toEqual(saved)
    }
  })

  it('takes a command’s answer only as the schema has it', async () => {
    const { file, say } = await openPage()
    let id = 3
    const execute = (result: unknown) => {
      const running = file.execute('page.clear')
      say({ id: id++, result })
      return running
    }
    const document = { ...pageState, version: 9 }
    expect(contract.executeResult.required).toEqual(['changed'])
    await expect(execute({ document })).rejects.toThrow('command.execute without a valid `changed`')
    await expect(execute({ changed: 'yes', document })).rejects.toThrow('command.execute without a valid `changed`')
    await expect(execute({ result: { closed: true } })).rejects.toThrow('command.execute without a valid `changed`')
    // The document, or that it closed: one of them, and not both.
    await expect(execute({ changed: true })).rejects.toThrow('command.execute without a valid')
    await expect(execute({ changed: true, result: { closed: false } })).rejects.toThrow('command.execute without a valid')
    await expect(execute({ changed: true, result: { closed: true }, document })).rejects.toThrow('command.execute with a document that the command closed')
    const pattern = new RegExp(contract.kitId.pattern)
    for (const kitId of ['test', 'Kit.test', 'kit.', 'kit.Test', '1.test', 'kit test', 'kit.test\n']) {
      expect(pattern.test(kitId), kitId).toBe(false)
      await expect(execute({ changed: true, document: { ...document, kitId } }), kitId).rejects.toThrow('without a valid `kitId`')
    }
    expect(file.state).toEqual(pageState)
    for (const kitId of ['kit.test', 'kit.test-2', 'org.example.kit']) {
      expect(pattern.test(kitId), kitId).toBe(true)
      await execute({ changed: true, document: { ...document, kitId } })
      expect(file.state.kitId).toBe(kitId)
    }
  })

  it('settles its requests when the stream to the service closes without an error', async () => {
    const { connection, toService, say } = wire()
    const waiting = [connection.request('documents.save', {}, { timeoutMs: Infinity }), connection.request('documents.get', {}, { timeoutMs: Infinity })].map((request) => request.catch((error: Error) => error.message))
    toService.destroy()
    // Not one more is sent, from this moment on.
    await expect(connection.request('kits.ping')).rejects.toThrow('kition-kits takes no more requests')
    // An answer that was on its way still counts.
    setTimeout(() => say({ id: 1, result: 'saved' }), 20)
    expect(await Promise.all(waiting)).toEqual(['saved', 'kition-kits takes no more requests'])
    await expect(connection.request('kits.ping')).rejects.toThrow('kition-kits takes no more requests')
    const gone = new PassThrough()
    gone.destroy()
    await new Promise((done) => setTimeout(done, 0))
    await expect(new KitProtocolConnection(new PassThrough(), gone).request('kits.ping', {}, { timeoutMs: Infinity })).rejects.toThrow('kition-kits takes no more requests')
  })

  it('waits for what it asked before the stream to the service was ended', async () => {
    const { connection, toService, fromService, sent, say } = wire()
    const waiting = [connection.request('documents.save', {}, { timeoutMs: Infinity }), connection.request('documents.get', {}, { timeoutMs: 1_500 }), connection.request('documents.preview', {}, { timeoutMs: Infinity })]
      .map((request) => request.catch((error: Error) => error.message))
    toService.end()
    await expect(connection.request('kits.ping')).rejects.toThrow('kition-kits takes no more requests')
    // The service reads its input to the end, which closes the stream in order, and finishes what it was asked.
    expect(sent()).toHaveLength(3)
    await new Promise((done) => setTimeout(done, 1_300))
    expect(toService.closed).toBe(true)
    say({ id: 1, result: 'saved' })
    expect(await waiting[0]).toBe('saved')
    // Each has its own time, and none outlives what the service says.
    expect(await waiting[1]).toMatch('did not answer documents.get in 1500 ms')
    fromService.end()
    expect(await waiting[2]).toBe('kition-kits closed the connection')
    await expect(connection.request('kits.ping')).rejects.toThrow('kition-kits closed the connection')
  }, 10_000)

  it('settles its requests when the service ends its side, after its last line, also of a stream that never says it closed', async () => {
    const fromService = new PassThrough({ emitClose: false })
    const connection = new KitProtocolConnection(fromService, new PassThrough())
    const waiting = [1, 2].map(() => connection.request('documents.save', {}, { timeoutMs: Infinity }).catch((error: Error) => error.message))
    // The last line may have no end of its own.
    fromService.end('{"jsonrpc":"2.0","id":1,"result":"saved"}')
    expect(await Promise.all(waiting)).toEqual(['saved', 'kition-kits closed the connection'])
    await expect(connection.request('kits.ping')).rejects.toThrow('kition-kits closed the connection')
  })
})
