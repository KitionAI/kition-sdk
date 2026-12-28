// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KitEngine, type KitEngineEvent, type KitEngineRequest, type KitEngineResponse } from './kitEngine'
import { kitResourceAddress, loadKitModule, type KitModuleManifest } from './kitModule'
import { PackageResources, integrityOf, nameOf, parseLock, parseResources, type ResourceAnswer } from './packageResources'
import { sharedResources, shareResources } from './sharedResources'

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const LATIN = new Uint8Array([1])
const SONG = new Uint8Array([2])
const PIANO = new Uint8Array([5])
const lockOf = (files: Record<string, Uint8Array>) =>
  JSON.stringify({ format: 1, files: Object.entries(files).map(([path, bytes]) => ({ path, sha256: sha256(bytes), size: bytes.length, install: 'use', from: '@kition/resource-x@1.0.0' })) })
const LOCK = lockOf({ 'fonts/Latin.ttf': LATIN, 'fonts/Song.ttf': SONG, 'instruments/piano.opus': PIANO })
const SHARED = 'https://host.example/resources/'

/** Engine contract E9c, the page's side: the files an engine asks for, read by their content. */
describe('a lock', () => {
  it('names each file by its kind and its content, with the integrity a browser checks', () => {
    const file = parseLock(LOCK).get('fonts/Song.ttf')!
    expect(nameOf(file)).toBe(`fonts/${sha256(SONG)}.ttf`)
    expect(integrityOf(file.sha256)).toBe(`sha256-${createHash('sha256').update(SONG).digest('base64')}`)
  })

  it('is refused when this editor cannot read it', () => {
    expect(() => parseLock('{"format":2,"files":[]}')).toThrow('format 2')
    expect(() => parseLock('{"format":1,"files":[{"path":"fonts/a.ttf","sha256":"abc","size":1}]}')).toThrow('sha256')
  })
})

describe('files read by their content', () => {
  afterEach(() => vi.useRealTimers())

  it('are read at once and given in the order the engine listed them', async () => {
    const waiting = new Map<string, (answer: ResourceAnswer) => void>()
    const given: [string, number][] = []
    const add = (path: string, bytes: Uint8Array) => given.push([path, bytes[0]]) > 0
    const resources = new PackageResources(parseLock(LOCK), new URL(SHARED), add, (url) => new Promise((resolve) => waiting.set(url, resolve)))
    const [latin, song] = [LATIN, SONG].map((bytes) => `${SHARED}fonts/${sha256(bytes)}.ttf`)
    const done = resources.give(['fonts/Latin.ttf', 'fonts/Song.ttf'])
    expect([...waiting.keys()], 'both are being read').toEqual([latin, song])
    waiting.get(song)!({ bytes: SONG })
    waiting.get(latin)!({ bytes: LATIN })
    expect(await done).toEqual({ added: 2, settled: true })
    expect(given).toEqual([['fonts/Latin.ttf', 1], ['fonts/Song.ttf', 2]])
  })

  it('come from the folder the host shares, and one that cannot be had is not given up', async () => {
    vi.useFakeTimers()
    let answer: ResourceAnswer = { why: 'no connection', gone: false }
    const read = vi.fn(async (_url: string, _sha256: string) => answer)
    const add = vi.fn((_path: string, bytes: Uint8Array) => bytes.length > 0)
    const resources = new PackageResources(parseLock(LOCK), new URL(SHARED), add, read)
    for (let tries = 1; tries <= 5; tries++) {
      expect(await resources.give(['fonts/Song.ttf'])).toEqual({ added: 0, settled: false })
      expect(read).toHaveBeenCalledTimes(tries)
      expect(await resources.give(['fonts/Song.ttf']), 'not again at once').toEqual({ added: 0, settled: false })
      expect(read).toHaveBeenCalledTimes(tries)
      vi.advanceTimersByTime(resources.again(['fonts/Song.ttf'])!)
    }
    expect(read).toHaveBeenLastCalledWith(`${SHARED}fonts/${sha256(SONG)}.ttf`, sha256(SONG))
    expect(add, 'the engine is never told that the font does not exist').not.toHaveBeenCalled()
    expect(resources.missing(['fonts/Song.ttf', 'fonts/Latin.ttf'])).toEqual([{ path: 'fonts/Song.ttf', why: 'no connection' }])

    answer = { bytes: SONG }
    expect(await resources.give(['fonts/Song.ttf'])).toEqual({ added: 1, settled: true })
    expect(resources.missing(['fonts/Song.ttf'])).toEqual([])
    expect(resources.again(['fonts/Song.ttf'])).toBeNull()
  })

  it('are asked for again at once when the connection is back', async () => {
    const read = vi.fn(async (): Promise<ResourceAnswer> => ({ why: 'no connection', gone: false }))
    const resources = new PackageResources(parseLock(LOCK), new URL(SHARED), () => true, read)
    await resources.give(['fonts/Song.ttf'])
    resources.retry()
    await resources.give(['fonts/Song.ttf'])
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('has the engine do without one the lock does not list', async () => {
    const add = vi.fn((_path: string, bytes: Uint8Array) => bytes.length > 0)
    const resources = new PackageResources(parseLock(LOCK), new URL(SHARED), add, async () => ({ bytes: SONG }))
    expect(await resources.give(['fonts/Other.ttf'])).toEqual({ added: 0, settled: true })
    expect(add).toHaveBeenCalledWith('fonts/Other.ttf', new Uint8Array(0))
  })
})

describe('what an engine asks for', () => {
  it('takes only paths of files in the folder', () => {
    const outside = ['../secret.ttf', 'fonts/../../secret.ttf', '/secret.ttf', 'fonts//a.ttf', 'fonts/', 'fonts/.hidden', '.hidden', 'a\\b.ttf', 'https://other.example/a.ttf', '', 7]
    expect(parseResources(JSON.stringify(['fonts/Carlito-Bold.ttf', ...outside, 'instruments/piano.opus']))).toEqual(['fonts/Carlito-Bold.ttf', 'instruments/piano.opus'])
    expect(parseResources('not json')).toEqual([])
    expect(parseResources(undefined)).toEqual([])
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

describe('a worker with an engine that asks for files of its package', () => {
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
    host = new Map([[`fonts/${sha256(LATIN)}.ttf`, LATIN]])
    read = []
    slow = new Map()
    vi.stubGlobal('fetch', async (url: string | URL) => {
      const name = String(url).split('/').slice(-2).join('/')
      if (name.endsWith('/resources.lock.json')) return new Response(LOCK)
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
    const manifest: KitModuleManifest = { kitId, base, module: 'package_resources_engine', documentClass: 'PackagedDocument', runtime: 'ts-worker' }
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
    const { files, manifest } = await opened('kit.packagedLatin', 'Report')
    expect(read).toEqual([`${SHARED}fonts/${sha256(LATIN)}.ttf`])
    expect(files.given).toEqual([['fonts/Latin.ttf', 1]])
    expect(await kitResourceAddress(manifest, 'fonts/Latin.ttf', SHARED)).toBe(read[0])
    expect(await kitResourceAddress(manifest, 'fonts/Latin.ttf', null), "without a host's folder, its package's").toBe(new URL(`../resources/fonts/${sha256(LATIN)}.ttf`, base).href)
    expect(await kitResourceAddress(manifest, 'fonts/Other.ttf', SHARED)).toBeNull()
  })

  it('reads what the document needs before it is first laid out, and what a command needs before it runs, each once', async () => {
    host.set(`fonts/${sha256(SONG)}.ttf`, SONG)
    const { files } = await opened('kit.packagedOnce', 'Report')
    expect(files.given).toEqual([['fonts/Latin.ttf', 1]])
    expect(files.laidOutWith.length).toBeGreaterThan(0)
    expect(Math.min(...files.laidOutWith), 'its fonts were there each time it was laid out').toBe(1)
    await insert('中文')
    expect(files.atCommand, 'the engine had both when the command ran').toBe(2)
    await insert('更多')
    expect(read).toEqual([LATIN, SONG].map((bytes) => `${SHARED}fonts/${sha256(bytes)}.ttf`))
  })

  it('goes on while a file is on its way, reads it once, and tells the document that it came', async () => {
    const { files } = await opened('kit.packagedSlow', 'Report')
    expect(files.came, 'once it opened').toEqual([1])
    const name = `fonts/${sha256(SONG)}.ttf`
    host.set(name, SONG)
    let arrive = () => {}
    slow.set(name, new Promise((resolve) => (arrive = resolve)))
    await insert('中文')
    expect(files.atCommand, 'the command did not wait for it').toBe(1)
    await insert('更多')
    expect(read, 'it is read once').toHaveLength(2)
    expect(files.came, 'the text was drawn without it').toEqual([1])
    arrive()
    await vi.waitFor(() => expect(files.came).toEqual([1, 2]))
    expect(read).toHaveLength(2)
  })

  it('opens and edits a document without a font that cannot be had, says so, and draws it once it can', async () => {
    const { files, answer } = await opened('kit.packagedOffline', '中文')
    expect(answer.ok).toBe(true)
    expect(missing()).toEqual([{ path: 'fonts/Song.ttf', why: 'kits.kition.ai cannot be reached' }])
    expect((await insert('更多')).ok, 'typing goes on').toBe(true)
    expect((await insert('更多', {}, { measured: true })).ok, 'also what is measured').toBe(true)
    expect(files.given.map(([file]) => file), 'the engine is not told the font does not exist').toEqual(['fonts/Latin.ttf'])
    const came = files.came.length
    host.set(`fonts/${sha256(SONG)}.ttf`, SONG)
    self.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(files.given.at(-1)).toEqual(['fonts/Song.ttf', 2]))
    expect(files.came.length).toBeGreaterThan(came)
    await vi.waitFor(() => expect(missing()).toEqual([]))
    expect(posted).toContainEqual({ resourcesCame: true })
  })

  it("reads it again by itself, without the browser's word that the connection is back", async () => {
    const { files } = await opened('kit.packagedRetry', '中文')
    host.set(`fonts/${sha256(SONG)}.ttf`, SONG)
    await vi.waitFor(() => expect(files.given.at(-1)).toEqual(['fonts/Song.ttf', 2]), 4000)
  })

  it("refuses an agent's text that is measured and a file that is written without its font, and changes nothing", async () => {
    const { files } = await opened('kit.packagedRefuses', 'Report')
    const refused = await insert('中文', AGENT, { measured: true })
    expect(refused).toMatchObject({ ok: false, reason: 'resources-unavailable', error: expect.stringContaining('fonts/Song.ttf (kits.kition.ai cannot be reached)') })
    expect(files.atCommand, 'it did not run').toBeUndefined()
    expect(held(), 'the page heard that it waited, and that it no longer does').toEqual([1, 0])
    expect(await ask({ method: 'execute', command: 'file.export', params: { text: '中文' } })).toMatchObject({ ok: false, reason: 'resources-unavailable' })
    expect((await ask({ method: 'execute', command: 'file.inspect', params: { text: '中文' }, ...AGENT })).ok, 'what only reads the document is answered').toBe(true)
    expect((await insert('Q4', AGENT)).ok, 'what measures nothing runs').toBe(true)
    host.set(`fonts/${sha256(SONG)}.ttf`, SONG)
    expect((await insert('中文', AGENT, { measured: true })).ok, 'and again once the font can be had').toBe(true)
    expect(files.atCommand).toBe(2)
  })

  it("has an agent's command wait for a font on its way, and the person's work go on meanwhile", async () => {
    const { files } = await opened('kit.packagedWaits', 'Report')
    const name = `fonts/${sha256(SONG)}.ttf`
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
    const { files } = await opened('kit.packagedSlow', 'Report')
    const name = `fonts/${sha256(SONG)}.ttf`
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

  describe('what changes the document after a change that waits', () => {
    const SONG_FILE = `fonts/${sha256(SONG)}.ttf`
    const place = (text: string, params: Record<string, unknown> = {}) => ask({ method: 'execute', command: 'file.place', params: { text, ...params } })
    const written = async () => ((await ask({ method: 'info' })) as { value: { inspected: { title: string } } }).value.inspected.title
    /** Has the font take until `arrive`. */
    function slowly() {
      let arrive = () => {}
      host.set(SONG_FILE, SONG)
      slow.set(SONG_FILE, new Promise((resolve) => (arrive = resolve)))
      return () => arrive()
    }

    it('checks Undo after the first change gets its font', async () => {
      await opened('kit.packagedFirstUndo', 'Report ')
      const arrive = slowly()
      const placed = place('中', { measured: true })
      const disabled = ask({ method: 'disabledCommands' })
      expect(await written()).toBe('Report ')
      arrive()
      expect((await placed).ok).toBe(true)
      const answer = await disabled
      expect(answer).toMatchObject({ ok: true, value: [] })
      expect(await written()).toBe('Report 中')
      expect((await ask({ method: 'execute', command: 'edit.undo', params: {} })).ok).toBe(true)
      expect(await written()).toBe('Report ')
      expect(await ask({ method: 'disabledCommands' })).toMatchObject({ value: ['edit.undo'] })
    })

    it('comes after it: a file placed with a text to measure, then what is typed', async () => {
      const { files } = await opened('kit.packagedTurns', 'Report ')
      const arrive = slowly()
      const placed = place('中', { measured: true })
      const typed = [insert('b'), insert('c')]
      expect((await ask({ method: 'info' })).ok, 'what is drawn and read goes on').toBe(true)
      expect((await ask({ method: 'save' })).ok).toBe(true)
      expect(files.atCommand, 'nothing ran yet').toBeUndefined()
      arrive()
      expect((await Promise.all([placed, ...typed])).every(({ ok }) => ok)).toBe(true)
      expect(await written()).toBe('Report 中bc')
    })

    it('comes after it: a file command that waits for the fonts of the text before it', async () => {
      await opened('kit.packagedTurnsFonts', 'Report ')
      const arrive = slowly()
      await insert('中')
      const all = [place('a'), insert('b'), ask({ method: 'execute', command: 'file.place', params: { text: 'c' } }), insert('d')]
      await ask({ method: 'info' })
      arrive()
      expect((await Promise.all(all)).every(({ ok }) => ok)).toBe(true)
      expect(await written()).toBe('Report 中abcd')
    })

    it("comes after it among an agent's, while the person's goes on", async () => {
      await opened('kit.packagedTurnsAgent', 'Report ')
      const arrive = slowly()
      const first = insert('中', AGENT, { measured: true })
      const second = insert('b', AGENT)
      expect((await insert('Q4 ')).ok).toBe(true)
      expect(await written(), "only the person's").toBe('Report Q4 ')
      arrive()
      await Promise.all([first, second])
      expect(await written()).toBe('Report Q4 中b')
    })

    it('goes on when it is refused', async () => {
      await opened('kit.packagedTurnsRefused', 'Report ')
      const refused = place('中', { measured: true })
      const typed = insert('b')
      expect(await refused).toMatchObject({ ok: false, reason: 'resources-unavailable' })
      expect((await typed).ok).toBe(true)
      expect(await written()).toBe('Report b')
    })

    it('is refused with it when the document closed, and holds nothing of the next one', async () => {
      const { manifest } = await opened('kit.packagedTurnsClosed', 'Report ')
      const arrive = slowly()
      const waiting = [place('中', { measured: true }), insert('c')]
      await ask({ method: 'info' })
      await ask({ method: 'open', manifest, name: 'b.notes', bytes: new TextEncoder().encode('Other').buffer as ArrayBuffer, lent: null, resources: SHARED })
      expect((await insert(' text')).ok, 'the next document does not wait for it').toBe(true)
      arrive()
      expect((await Promise.all(waiting)).map(({ ok }) => ok)).toEqual([false, false])
      expect(await written()).toBe('Other text')
    }, 15_000)

    // regressions/issue-change-waits-unsaved
    it('counts as unsaved until it is made: a save without it saved not everything', async () => {
      await opened('kit.packagedTurnsUnsaved', 'Report ')
      const arrive = slowly()
      const dirty = async () => ((await ask({ method: 'info' })) as { value: { dirty: boolean } }).value.dirty
      const told = () => posted.flatMap((message) => ('unsaved' in message ? [message.unsaved] : []))
      expect(await dirty()).toBe(false)
      const placed = place('中', { measured: true })
      expect(await dirty(), 'it waits').toBe(true)
      expect(told(), 'the page hears it without asking').toEqual([true])
      const { value: saved } = (await ask({ method: 'save' })) as { value: { bytes: ArrayBuffer; revision: number } }
      expect(new TextDecoder().decode(saved.bytes), 'a save does not wait').toBe('Report ')
      expect(await ask({ method: 'markSaved', revision: saved.revision })).toMatchObject({ value: { dirty: true } })
      arrive()
      expect((await placed).ok).toBe(true)
      expect(told()).toHaveLength(2)
      expect(await written()).toBe('Report 中')
    })

    it('counts no more once it is refused', async () => {
      await opened('kit.packagedTurnsUnsavedRefused', 'Report ')
      expect((await place('中', { measured: true })).ok).toBe(false)
      expect(await ask({ method: 'info' })).toMatchObject({ value: { dirty: false } })
      expect(posted.flatMap((message) => ('unsaved' in message ? [message.unsaved] : []))).toEqual([true, false])
    })

    // regressions/issue-waiting-change-other-document
    it('is refused when another document was opened just before its turn', async () => {
      const { manifest } = await opened('kit.packagedTurnsSwapped', 'Report ')
      const arrive = slowly()
      const waiting = place('中', { measured: true })
      await ask({ method: 'info' })
      // The next document is asked for before the font is there, and opens while the change takes its place behind it.
      let openNext = () => {}
      const other = `fonts/${sha256(LATIN)}.ttf`
      slow.set(other, new Promise((resolve) => (openNext = resolve)))
      const next = ask({ method: 'open', manifest: { ...manifest, kitId: 'kit.packagedTurnsSwappedNext' }, name: 'b.notes', bytes: new TextEncoder().encode('Other').buffer as ArrayBuffer, lent: null, resources: SHARED })
      arrive()
      await new Promise((resolve) => setTimeout(resolve, 20))
      openNext()
      expect((await next).ok).toBe(true)
      expect(await waiting).toMatchObject({ ok: false, error: expect.stringContaining('closed') })
      expect(await written(), 'the next document is as its file').toBe('Other')
    })
  })

  // regressions/issue-host-fonts-unanswered
  it('goes on without a font of the host when the host does not answer', async () => {
    const manifest: KitModuleManifest = { kitId: 'kit.lentUnanswered', base, module: 'lent_fonts_engine', documentClass: 'FontedDocument', runtime: 'ts-worker' }
    await import('./kitEngine.worker')
    const asked = () => posted.flatMap((message) => ('lendFonts' in message ? [(message.lendFonts as { fontFamilies: unknown }).fontFamilies] : []))
    expect((await ask({ method: 'open', manifest, name: 'a.notes', bytes: new TextEncoder().encode('Carlito').buffer as ArrayBuffer, lent: null, lendsFonts: true })).ok).toBe(true)
    const one = ask({ method: 'execute', command: 'text.insert', params: { fontFamily: 'Song' }, ...AGENT })
    const behind = ask({ method: 'execute', command: 'text.insert', params: {}, ...AGENT })
    expect((await Promise.all([one, behind])).map(({ ok }) => ok), 'the command and what is behind it').toEqual([true, true])
    expect(asked()).toContainEqual([{ fontFamily: 'Song' }])
    // Its answers come after all: they are taken, and nothing waits for them any more.
    const answered = new Set<unknown>()
    await vi.waitFor(() => {
      const open = posted.flatMap((message) => ('lendFonts' in message ? [(message.lendFonts as { id: number }).id] : [])).filter((id) => !answered.has(id))
      for (const id of open) {
        answered.add(id)
        self.onmessage!.call(self, new MessageEvent('message', { data: { lentFonts: { id, faces: [] } } }))
      }
      expect(open).toEqual([])
    })
  }, 15_000)

  it('does not open an import it cannot measure', async () => {
    const { files, answer } = await opened('kit.packagedImport', '中文', 'a.svg')
    expect(answer).toMatchObject({ ok: false, reason: 'resources-unavailable' })
    expect(files.atOpen).toBeUndefined()
    host.set(`fonts/${sha256(SONG)}.ttf`, SONG)
    const again = await opened('kit.packagedImport', '中文', 'a.svg')
    expect(again.answer.ok).toBe(true)
    expect(again.files.atOpen).toBe(1)
  })

  describe('that nothing on the page waits for', () => {
    const piano = `instruments/${sha256(PIANO)}.opus`
    const background = () => posted.flatMap((message) => ('background' in message ? [message.background] : []))
    const times = () => read.filter((url) => url.endsWith(piano)).length

    it('reads them while the document is in use: it opens and is saved without them', async () => {
      host.set(piano, PIANO)
      let arrive = () => {}
      slow.set(piano, new Promise((resolve) => (arrive = resolve)))
      const { files } = await opened('kit.background', 'A piano')
      expect(files.given, 'open, and only its font is in').toEqual([['fonts/Latin.ttf', 1]])
      expect(background()).toEqual([{ waiting: ['instruments/piano.opus'], failed: [] }])
      expect((await ask({ method: 'save' })).ok).toBe(true)
      expect(times(), 'it is read once').toBe(1)
      const came = files.came.length
      arrive()
      await vi.waitFor(() => expect(background().at(-1)).toEqual({ waiting: [], failed: [] }))
      expect(files.given.at(-1)).toEqual(['instruments/piano.opus', 5])
      expect(files.came, 'the document hears of it').toHaveLength(came + 1)
      expect(posted, 'and the page').toContainEqual({ resourcesCame: true })
    })

    it('reads them again after a while when that failed, whatever is asked meanwhile, and does not tell the engine', async () => {
      const { files } = await opened('kit.backgroundLost', 'A piano')
      await vi.waitFor(() => expect(background().at(-1)).toEqual({ waiting: [], failed: ['instruments/piano.opus'] }))
      await ask({ method: 'info' })
      expect(times(), 'not with every request').toBe(1)
      expect(files.given.map(([path]) => path)).toEqual(['fonts/Latin.ttf'])
      host.set(piano, PIANO)
      let arrive = () => {}
      slow.set(piano, new Promise((resolve) => (arrive = resolve)))
      await vi.waitFor(() => expect(background().at(-1), 'on its way again').toEqual({ waiting: ['instruments/piano.opus'], failed: ['instruments/piano.opus'] }), 3000)
      arrive()
      await vi.waitFor(() => expect(background().at(-1)).toEqual({ waiting: [], failed: [] }))
      expect(files.given.at(-1)).toEqual(['instruments/piano.opus', 5])
      expect(times()).toBe(2)
    })
  })
})

describe('KitEngine and files that came', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('tells its listeners each time the engine took some, once it knows the document as it is now', async () => {
    let worker: FakeWorker | null = null
    let width = 1
    class FakeWorker {
      onmessage: ((event: MessageEvent<KitEngineResponse | KitEngineEvent>) => void) | null = null
      onerror: unknown = null
      constructor() {
        worker = this
      }
      say(data: KitEngineResponse | KitEngineEvent) {
        this.onmessage?.({ data } as MessageEvent)
      }
      postMessage({ id }: { id: number; request: KitEngineRequest }) {
        const value = { width, height: 1, pinned: { left: 0, top: 0 }, revision: 0, dirty: false, canUndo: false, canRedo: false, inspected: {} }
        queueMicrotask(() => this.say({ id, ok: true, value }))
      }
      terminate() {}
    }
    vi.stubGlobal('Worker', FakeWorker)
    const engine = await KitEngine.open({ kitId: 'kit.fonts', module: 'package_resources_engine', documentClass: 'PackagedDocument' }, 'a.notes', new ArrayBuffer(1))
    const heard: number[] = []
    const stop = engine.onResources(() => heard.push(engine.info.width))
    width = 2
    worker!.say({ resourcesCame: true })
    await vi.waitFor(() => expect(heard).toEqual([2]))
    worker!.say({ resourcesCame: true })
    await vi.waitFor(() => expect(heard).toEqual([2, 2]))
    stop()
    worker!.say({ resourcesCame: true })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(heard).toEqual([2, 2])
    engine.dispose()
  })

  // regressions/issue-change-waits-unsaved
  it('is unsaved from when a change waits, and tells its listeners without being asked', async () => {
    let worker: { onmessage: ((event: MessageEvent) => void) | null } | null = null
    vi.stubGlobal('Worker', class {
      onmessage: ((event: MessageEvent) => void) | null = null
      constructor() {
        worker = this
      }
      postMessage({ id }: { id: number }) {
        const value = { width: 1, height: 1, revision: 0, dirty: false, canUndo: false, canRedo: false, inspected: {} }
        queueMicrotask(() => this.onmessage?.({ data: { id, ok: true, value } } as MessageEvent))
      }
      terminate() {}
    })
    const engine = await KitEngine.open({ kitId: 'kit.fonts', module: 'package_resources_engine', documentClass: 'PackagedDocument' }, 'a.notes', new ArrayBuffer(1))
    const heard: boolean[] = []
    engine.onUnsaved(() => heard.push(engine.info.dirty))
    worker!.onmessage!({ data: { unsaved: true } } as MessageEvent)
    worker!.onmessage!({ data: { unsaved: false } } as MessageEvent)
    expect(heard).toEqual([true, false])
    engine.dispose()
  })

  it('waits for the files read in the background, those the last change needs too', async () => {
    let worker: FakeWorker | null = null
    class FakeWorker {
      onmessage: ((event: MessageEvent<KitEngineResponse | KitEngineEvent>) => void) | null = null
      onerror: unknown = null
      constructor() {
        worker = this
      }
      say(data: KitEngineResponse | KitEngineEvent) {
        this.onmessage?.({ data } as MessageEvent)
      }
      postMessage({ id, request }: { id: number; request: KitEngineRequest }) {
        const value = { width: 1, height: 1, pinned: { left: 0, top: 0 }, revision: 0, dirty: false, canUndo: false, canRedo: false, inspected: {} }
        // What the change before needs is told before this is answered.
        if (request.method === 'info') queueMicrotask(() => this.say({ background: { waiting: ['instruments/piano.opus', 'instruments/flute.opus'], failed: [] } }))
        queueMicrotask(() => this.say({ id, ok: true, value }))
      }
      terminate() {}
    }
    vi.stubGlobal('Worker', FakeWorker)
    const open = () => KitEngine.open({ kitId: 'kit.background', module: 'package_resources_engine', documentClass: 'PackagedDocument' }, 'a.notes', new ArrayBuffer(1))
    const engine = await open()
    let missing: readonly string[] | null = null
    const settled = engine.backgroundSettled().then((failed) => (missing = failed))
    await vi.waitFor(() => expect(engine.background.waiting).toHaveLength(2))
    worker!.say({ background: { waiting: ['instruments/flute.opus'], failed: [] } })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(missing, 'one is still on its way').toBeNull()
    worker!.say({ background: { waiting: [], failed: ['instruments/flute.opus'] } })
    expect(await settled).toEqual(['instruments/flute.opus'])
    engine.dispose()

    const closed = await open()
    const never = closed.backgroundSettled()
    await vi.waitFor(() => expect(closed.background.waiting).toHaveLength(2))
    closed.dispose()
    await never
  })
})
