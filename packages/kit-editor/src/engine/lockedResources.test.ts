// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KitEngineRequest, KitEngineResponse } from './kitEngine'
import { kitResourceAddress, loadKitModule, type KitModuleManifest } from './kitModule'
import { LockedResources, integrityOf, nameOf, parseLock, type ResourceAnswer } from './lockedResources'
import { sharedResources, shareResources } from './sharedResources'

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const LATIN = new Uint8Array([1])
const SONG = new Uint8Array([2])
const lockOf = (files: Record<string, Uint8Array>) =>
  JSON.stringify({ format: 1, files: Object.entries(files).map(([path, bytes]) => ({ path, sha256: sha256(bytes), size: bytes.length, install: 'use', from: '@kition/resource-x@1.0.0' })) })
const LOCK = lockOf({ 'fonts/Latin.ttf': LATIN, 'fonts/Song.ttf': SONG })
const SHARED = 'https://host.example/resources/'

/** Engine contract E9c with a `resources.lock.json`: the files are read by their content. */
describe('a lock', () => {
  it('names each file by its content, with the integrity a browser checks', () => {
    const file = parseLock(LOCK).get('fonts/Song.ttf')!
    expect(nameOf(file)).toBe(`${sha256(SONG)}.ttf`)
    expect(integrityOf(file.sha256)).toBe(`sha256-${createHash('sha256').update(SONG).digest('base64')}`)
  })

  it('is refused when this editor cannot read it', () => {
    expect(() => parseLock('{"format":2,"files":[]}')).toThrow('format 2')
    expect(() => parseLock('{"format":1,"files":[{"path":"fonts/a.ttf","sha256":"abc","size":1}]}')).toThrow('sha256')
  })
})

describe('files read by their content', () => {
  afterEach(() => vi.useRealTimers())

  it('come from the folder the host shares, and one that cannot be had is not given up', async () => {
    vi.useFakeTimers()
    let answer: ResourceAnswer = { why: 'no connection', gone: false }
    const read = vi.fn(async (_url: string, _sha256: string) => answer)
    const resources = new LockedResources(parseLock(LOCK), new URL(SHARED), read)
    const add = vi.fn((_path: string, bytes: Uint8Array) => bytes.length > 0)
    for (let tries = 1; tries <= 5; tries++) {
      expect(await resources.give(['fonts/Song.ttf'], add)).toEqual({ added: 0, settled: false })
      expect(read).toHaveBeenCalledTimes(tries)
      expect(await resources.give(['fonts/Song.ttf'], add), 'not again at once').toEqual({ added: 0, settled: false })
      expect(read).toHaveBeenCalledTimes(tries)
      vi.advanceTimersByTime(resources.again(['fonts/Song.ttf'])!)
    }
    expect(read).toHaveBeenLastCalledWith(`${SHARED}${sha256(SONG)}.ttf`, sha256(SONG))
    expect(add, 'the engine is never told that the font does not exist').not.toHaveBeenCalled()
    expect(resources.missing(['fonts/Song.ttf', 'fonts/Latin.ttf'])).toEqual([{ path: 'fonts/Song.ttf', why: 'no connection' }])

    answer = { bytes: SONG }
    expect(await resources.give(['fonts/Song.ttf'], add)).toEqual({ added: 1, settled: true })
    expect(resources.missing(['fonts/Song.ttf'])).toEqual([])
    expect(resources.again(['fonts/Song.ttf'])).toBeNull()
  })

  it('are asked for again at once when the connection is back', async () => {
    const read = vi.fn(async (): Promise<ResourceAnswer> => ({ why: 'no connection', gone: false }))
    const resources = new LockedResources(parseLock(LOCK), new URL(SHARED), read)
    await resources.give(['fonts/Song.ttf'], () => true)
    resources.retry()
    await resources.give(['fonts/Song.ttf'], () => true)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('has the engine do without one the lock does not list', async () => {
    const add = vi.fn((_path: string, bytes: Uint8Array) => bytes.length > 0)
    const resources = new LockedResources(parseLock(LOCK), new URL(SHARED), async () => ({ bytes: SONG }))
    expect(await resources.give(['fonts/Other.ttf'], add)).toEqual({ added: 0, settled: true })
    expect(add).toHaveBeenCalledWith('fonts/Other.ttf', new Uint8Array(0))
  })
})

describe('the folder a host shares', () => {
  afterEach(() => shareResources(null))

  it('is a folder of http(s), or none', () => {
    shareResources(SHARED)
    expect(sharedResources()).toBe(SHARED)
    for (const other of ['https://host.example/resources', 'javascript:alert(1)/', 'data:text/plain,/', 7, undefined]) {
      shareResources(other)
      expect(sharedResources(), String(other)).toBeNull()
    }
  })
})

describe('a worker whose package has a lock', () => {
  const base = pathToFileURL(path.join(import.meta.dirname, 'fixtures') + '/').href
  type Files = { given: [string, number | undefined][]; laidOutWith: number[]; came: number[]; atCommand?: number; atOpen?: number }
  let posted: Record<string, unknown>[] = []
  /** What the host has, by name; one it has not cannot be had now. */
  let host: Map<string, Uint8Array>
  let read: string[] = []
  /** Holds the host's answer for a name back. */
  let slow: Map<string, Promise<void>>

  beforeEach(() => {
    posted = []
    host = new Map([[`${sha256(LATIN)}.ttf`, LATIN]])
    read = []
    slow = new Map()
    vi.stubGlobal('fetch', async (url: string | URL) => {
      const name = String(url).split('/').pop()!
      if (name === 'resources.lock.json') return new Response(LOCK)
      read.push(String(url))
      await slow.get(name)
      const bytes = host.get(name)
      return bytes ? new Response(bytes.slice().buffer as ArrayBuffer) : new Response('kits.kition.ai cannot be reached', { status: 503 })
    })
    // What the worker says goes to its page, and a worker has no window.
    vi.spyOn(self, 'postMessage').mockImplementation((message: unknown) => void posted.push(message as Record<string, unknown>))
    vi.stubGlobal('window', undefined)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  let next = 1
  /** Sends the worker a request as its page does; the answer, whenever it comes. */
  function ask(request: KitEngineRequest): Promise<KitEngineResponse> {
    const id = next++
    self.onmessage!.call(self, new MessageEvent('message', { data: { id, request } }))
    return vi.waitFor(() => {
      const answer = posted.find((message) => message.id === id)
      if (!answer) throw new Error(`no answer to ${request.method}`)
      return answer as KitEngineResponse
    }, 5000)
  }

  async function opened(kitId: string, text: string, name = 'a.notes') {
    const manifest: KitModuleManifest = { kitId, base, module: 'package_resources_engine', documentClass: 'PackagedDocument', runtime: 'ts-worker', locked: true }
    await import('./kitEngine.worker')
    const { files } = (await loadKitModule(manifest)) as unknown as { files: Files }
    Object.assign(files, { given: [], laidOutWith: [], came: [], atCommand: undefined, atOpen: undefined })
    const answer = await ask({ method: 'open', manifest, name, bytes: new TextEncoder().encode(text).buffer as ArrayBuffer, lent: null, resources: SHARED })
    return { files, answer, manifest }
  }
  const insert = (text: string, more: Partial<Extract<KitEngineRequest, { method: 'execute' }>> = {}, params: Record<string, unknown> = {}) => ask({ method: 'execute', command: 'text.insert', params: { text, ...params }, ...more })
  const AGENT = { origin: { kind: 'agent', principal: 'agent' } } as const
  const held = () => posted.flatMap((message) => ('held' in message ? [message.held] : []))
  const missing = () => posted.flatMap((message) => ('missing' in message ? [message.missing] : [])).at(-1)

  it('reads a file from the host by its content, and its page finds it there too', async () => {
    const { files, manifest } = await opened('kit.lockedLatin', 'Report')
    expect(read).toEqual([`${SHARED}${sha256(LATIN)}.ttf`])
    expect(files.given).toEqual([['fonts/Latin.ttf', 1]])
    expect(await kitResourceAddress(manifest, 'fonts/Latin.ttf', SHARED)).toBe(read[0])
    expect(await kitResourceAddress(manifest, 'fonts/Latin.ttf', null), "without a host's folder, its package's").toBe(new URL(`../resources/${sha256(LATIN)}.ttf`, base).href)
    expect(await kitResourceAddress(manifest, 'fonts/Other.ttf', SHARED)).toBeNull()
  })

  it('opens and edits a document without a font that cannot be had, says so, and draws it once it can', async () => {
    const { files, answer } = await opened('kit.lockedOffline', '中文')
    expect(answer.ok).toBe(true)
    expect(missing()).toEqual([{ path: 'fonts/Song.ttf', why: 'kits.kition.ai cannot be reached' }])
    expect((await insert('更多')).ok, 'typing goes on').toBe(true)
    expect((await insert('更多', {}, { measured: true })).ok, 'also what is measured').toBe(true)
    expect(files.given.map(([file]) => file), 'the engine is not told the font does not exist').toEqual(['fonts/Latin.ttf'])
    const came = files.came.length
    host.set(`${sha256(SONG)}.ttf`, SONG)
    self.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(files.given.at(-1)).toEqual(['fonts/Song.ttf', 2]))
    expect(files.came.length).toBeGreaterThan(came)
    await vi.waitFor(() => expect(missing()).toEqual([]))
    expect(posted).toContainEqual({ resourcesCame: true })
  })

  it("reads it again by itself, without the browser's word that the connection is back", async () => {
    const { files } = await opened('kit.lockedRetry', '中文')
    host.set(`${sha256(SONG)}.ttf`, SONG)
    await vi.waitFor(() => expect(files.given.at(-1)).toEqual(['fonts/Song.ttf', 2]), 4000)
  })

  it("refuses an agent's text that is measured and a file that is written without its font, and changes nothing", async () => {
    const { files } = await opened('kit.lockedRefuses', 'Report')
    const refused = await insert('中文', AGENT, { measured: true })
    expect(refused).toMatchObject({ ok: false, reason: 'resources-unavailable', error: expect.stringContaining('fonts/Song.ttf (kits.kition.ai cannot be reached)') })
    expect(files.atCommand, 'it did not run').toBeUndefined()
    expect(held(), 'the page heard that it waited, and that it no longer does').toEqual([1, 0])
    expect(await ask({ method: 'execute', command: 'file.export', params: { text: '中文' } })).toMatchObject({ ok: false, reason: 'resources-unavailable' })
    expect((await ask({ method: 'execute', command: 'file.inspect', params: { text: '中文' }, ...AGENT })).ok, 'what only reads the document is answered').toBe(true)
    expect((await insert('Q4', AGENT)).ok, 'what measures nothing runs').toBe(true)
    host.set(`${sha256(SONG)}.ttf`, SONG)
    expect((await insert('中文', AGENT, { measured: true })).ok, 'and again once the font can be had').toBe(true)
    expect(files.atCommand).toBe(2)
  })

  it("has an agent's command wait for a font on its way, and the person's work go on meanwhile", async () => {
    const { files } = await opened('kit.lockedWaits', 'Report')
    const name = `${sha256(SONG)}.ttf`
    host.set(name, SONG)
    let arrive = () => {}
    slow.set(name, new Promise((resolve) => (arrive = resolve)))
    const waiting = insert('中文', AGENT, { measured: true })
    expect((await insert('Q4')).ok).toBe(true)
    expect(files.atCommand, 'with one file').toBe(1)
    arrive()
    expect((await waiting).ok).toBe(true)
    expect(files.atCommand, 'with both').toBe(2)
  })

  it('holds what a page asks after an edit back once for a font on its way, not each question; saves meanwhile, and answers an agent with the font', async () => {
    const { files } = await opened('kit.lockedSlow', 'Report')
    const name = `${sha256(SONG)}.ttf`
    host.set(name, SONG)
    let arrive = () => {}
    slow.set(name, new Promise((resolve) => (arrive = resolve)))
    const started = Date.now()
    await insert('中文')
    const reading = ask({ method: 'agentInspect' })
    const asked = Array.from({ length: 20 }, () => ask({ method: 'info' }))
    expect((await Promise.all(asked)).every(({ ok }) => ok)).toBe(true)
    expect(Date.now() - started, 'a fifth of a second for all of them').toBeLessThan(1000)
    expect((await insert('Q4')).ok, 'typing goes on').toBe(true)
    expect((await ask({ method: 'save' })).ok).toBe(true)
    expect(files.given, 'the font is still on its way').toHaveLength(1)
    arrive()
    await reading
    expect(files.given, 'the agent read the document with it').toHaveLength(2)
  })

  it('does not open an import it cannot measure', async () => {
    const { files, answer } = await opened('kit.lockedImport', '中文', 'a.svg')
    expect(answer).toMatchObject({ ok: false, reason: 'resources-unavailable' })
    expect(files.atOpen).toBeUndefined()
    host.set(`${sha256(SONG)}.ttf`, SONG)
    const again = await opened('kit.lockedImport', '中文', 'a.svg')
    expect(again.answer.ok).toBe(true)
    expect(again.files.atOpen).toBe(1)
  })
})
