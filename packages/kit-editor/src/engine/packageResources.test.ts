// @vitest-environment jsdom
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KitEngine, type KitEngineEvent, type KitEngineRequest, type KitEngineResponse } from './kitEngine'
import { loadKitModule, type KitModuleManifest } from './kitModule'
import { PackageResources, parseResources } from './packageResources'

/** Engine contract E9c, the page's side: the files an engine asks for, read from its package. */
describe('the files a kit brings', () => {
  const folder = 'https://kits.example/doc/resources/'

  it('reads the files at once and gives them in the order the engine listed them', async () => {
    const waiting = new Map<string, (bytes: Uint8Array) => void>()
    const resources = new PackageResources(new URL(folder), (url) => new Promise((resolve) => waiting.set(url, resolve)))
    const given: [string, number][] = []
    const done = resources.give(['fonts/Latin.ttf', 'fonts/Song Ti.ttf'], (path, bytes) => given.push([path, bytes[0]]) > 0)
    expect([...waiting.keys()], 'both are being read').toEqual([`${folder}fonts/Latin.ttf`, `${folder}fonts/Song%20Ti.ttf`])
    waiting.get(`${folder}fonts/Song%20Ti.ttf`)!(new Uint8Array([2]))
    waiting.get(`${folder}fonts/Latin.ttf`)!(new Uint8Array([1]))
    expect(await done).toEqual({ added: 2, settled: true })
    expect(given).toEqual([['fonts/Latin.ttf', 1], ['fonts/Song Ti.ttf', 2]])
  })

  it('reads a file that failed again the next time, and after three times has the engine do without it', async () => {
    const read = vi.fn(async (): Promise<Uint8Array | null> => {
      throw new Error('offline')
    })
    const resources = new PackageResources(new URL(folder), read)
    const add = vi.fn((_path: string, bytes: Uint8Array) => bytes.length > 0)
    for (let i = 0; i < 2; i++) expect(await resources.give(['fonts/Song.ttf'], add)).toEqual({ added: 0, settled: false })
    expect(add).not.toHaveBeenCalled()
    expect(await resources.give(['fonts/Song.ttf'], add)).toEqual({ added: 0, settled: true })
    expect(add).toHaveBeenCalledWith('fonts/Song.ttf', new Uint8Array(0))

    read.mockImplementation(async () => new Uint8Array([3]))
    expect(await new PackageResources(new URL(folder), read).give(['fonts/Song.ttf'], add)).toEqual({ added: 1, settled: true })
  })

  it('takes only paths of files in the folder', () => {
    const outside = ['../secret.ttf', 'fonts/../../secret.ttf', '/secret.ttf', 'fonts//a.ttf', 'fonts/', 'fonts/.hidden', '.hidden', 'a\\b.ttf', 'https://other.example/a.ttf', '', 7]
    expect(parseResources(JSON.stringify(['fonts/Carlito-Bold.ttf', ...outside, 'instruments/piano.opus']))).toEqual(['fonts/Carlito-Bold.ttf', 'instruments/piano.opus'])
    expect(parseResources('not json')).toEqual([])
    expect(parseResources(undefined)).toEqual([])
  })
})

describe('a worker with an engine that asks for files of its package', () => {
  afterEach(() => vi.unstubAllGlobals())

  type Module = { files: { given: [string, number | undefined][]; laidOutWith: number[]; came: number[]; atCommand?: number; atOpen?: number } }

  async function opened(kitId: string, text: string, folder: Record<string, number>, name = 'a.notes') {
    const read: string[] = []
    const slow = new Map<string, Promise<void>>()
    vi.stubGlobal('fetch', async (url: string) => {
      const file = decodeURIComponent(url.split('/src/engine/resources/')[1])
      read.push(file)
      await slow.get(file)
      return file in folder ? { ok: true, arrayBuffer: async () => new Uint8Array([folder[file]]).buffer } : { ok: false }
    })
    const manifest: KitModuleManifest = {
      kitId,
      base: pathToFileURL(path.join(import.meta.dirname, 'fixtures') + '/').href,
      module: 'package_resources_engine',
      documentClass: 'PackagedDocument',
      runtime: 'ts-worker',
    }
    const { afterRequest, beforeRequest, handle } = await import('./kitEngine.worker')
    const { files } = (await loadKitModule(manifest)) as unknown as Module
    files.given.length = 0
    files.laidOutWith.length = 0
    files.came.length = 0
    const open = { method: 'open', manifest, name, bytes: new TextEncoder().encode(text).buffer as ArrayBuffer, lent: null } as const
    await handle(open)
    await afterRequest(open)
    return { files, read, slow, beforeRequest, async run(params: Record<string, unknown>) {
      const execute = { method: 'execute', command: 'text.insert', params } as const
      await beforeRequest(execute)
      await handle(execute)
      await afterRequest(execute)
    }, afterRequest }
  }

  it('reads what the document needs before it is first laid out, and nothing else', async () => {
    const { files, read } = await opened('kit.packageFontsLatin', 'Report', { 'fonts/Latin.ttf': 1, 'fonts/Song.ttf': 2 })
    expect(read).toEqual(['fonts/Latin.ttf'])
    expect(files.given).toEqual([['fonts/Latin.ttf', 1]])
    expect(files.laidOutWith.length).toBeGreaterThan(0)
    expect(Math.min(...files.laidOutWith), 'its fonts were there each time it was laid out').toBe(1)
  })

  it('reads what a command needs before it runs', async () => {
    const { files, read, run } = await opened('kit.packageFontsCommand', 'Report', { 'fonts/Latin.ttf': 1, 'fonts/Song.ttf': 2 })
    await run({ text: '中文' })
    expect(read).toEqual(['fonts/Latin.ttf', 'fonts/Song.ttf'])
    expect(files.atCommand, 'the engine had both when the command ran').toBe(2)
    await run({ text: '更多' })
    expect(read, 'each file once').toHaveLength(2)
  })

  it('reads what an engine measures an import with before it opens it', async () => {
    const folder = { 'fonts/Latin.ttf': 1, 'fonts/Song.ttf': 2 }
    const own = await opened('kit.packageFontsOwn', '中文', folder)
    expect(own.files.atOpen, 'its own file names them once it is open').toBe(0)
    vi.unstubAllGlobals()
    const imported = await opened('kit.packageFontsImport', '中文', folder, 'a.svg')
    expect(imported.files.atOpen).toBe(1)
    expect(imported.read).toEqual(['fonts/Song.ttf', 'fonts/Latin.ttf'])
  })

  it('has a command wait for a file its text is measured with, however slow', async () => {
    const { files, slow, run } = await opened('kit.packageFontsMeasured', 'Report', { 'fonts/Latin.ttf': 1, 'fonts/Song.ttf': 2 })
    slow.set('fonts/Song.ttf', new Promise((resolve) => setTimeout(resolve, 400)))
    await run({ text: '中文' })
    expect(files.atCommand, 'it only writes the text').toBe(1)
    await run({ text: '更多', measured: true })
    expect(files.atCommand, 'on its way already').toBe(2)
  })

  it('goes on while a file is on its way, reads it once, and saves only when it is in', async () => {
    const { files, read, slow, run, beforeRequest, afterRequest } = await opened('kit.packageFontsSlow', 'Report', { 'fonts/Latin.ttf': 1, 'fonts/Song.ttf': 2 })
    let arrive = () => {}
    slow.set('fonts/Song.ttf', new Promise((resolve) => (arrive = resolve)))
    await run({ text: '中文' })
    expect(files.atCommand, 'the command did not wait for it').toBe(1)
    await run({ text: '更多' })
    await afterRequest({ method: 'info' })
    expect(read, 'it is read once').toEqual(['fonts/Latin.ttf', 'fonts/Song.ttf'])
    const saving = beforeRequest({ method: 'save' }).then(() => files.given.length)
    arrive()
    expect(await saving, 'the engine had it when the document was saved').toBe(2)
    expect(read).toHaveLength(2)
  })

  it('tells the document that its fonts came, before the next request', async () => {
    const { files, slow, run, beforeRequest } = await opened('kit.packageFontsCame', 'Report', { 'fonts/Latin.ttf': 1, 'fonts/Song.ttf': 2 })
    expect(files.came, 'once it opened').toEqual([1])
    let arrive = () => {}
    slow.set('fonts/Song.ttf', new Promise((resolve) => (arrive = resolve)))
    await run({ text: '中文' })
    expect(files.came, 'the text was drawn without it').toEqual([1])
    const saving = beforeRequest({ method: 'save' }).then(() => [...files.came])
    arrive()
    expect(await saving, 'it is drawn again before the document is saved').toEqual([1, 2])
  })

  it('has the engine take its next font for a file that cannot be read', async () => {
    const { files, read, afterRequest } = await opened('kit.packageFontsMissing', '中文', { 'fonts/Latin.ttf': 1, 'fonts/Both.ttf': 3 })
    // Each request the page makes (a frame) tries again.
    const render = { method: 'render', x: 0, y: 0, scale: 1, width: 1, height: 1 } as const
    for (let i = 0; i < 4; i++) await afterRequest(render)
    expect(read.filter((file) => file === 'fonts/Song.ttf')).toHaveLength(3)
    expect(files.given).toEqual([['fonts/Latin.ttf', 1], ['fonts/Song.ttf', undefined], ['fonts/Both.ttf', 3]])
  })
})

describe('files nothing on the page waits for', () => {
  afterEach(() => vi.unstubAllGlobals())

  const PIANO = 'instruments/piano.opus'

  /** A document that plays a piano, whose recording comes when `arrive` is called; what the worker posts to its page. */
  async function song(kitId: string, folder: Record<string, number>) {
    const { afterRequest, beforeRequest, handle } = await import('./kitEngine.worker')
    const posted: unknown[] = []
    // A worker has no window; what it says goes to its page.
    vi.stubGlobal('window', undefined)
    vi.stubGlobal('self', { postMessage: (message: unknown) => posted.push(message) })
    const read: string[] = []
    let arrive = () => {}
    vi.stubGlobal('fetch', async (url: string) => {
      const path = decodeURIComponent(url.split('/src/engine/resources/')[1])
      read.push(path)
      if (path === PIANO) await new Promise<void>((resolve) => (arrive = resolve))
      return path in folder ? { ok: true, arrayBuffer: async () => new Uint8Array([folder[path]]).buffer } : { ok: false }
    })
    const manifest: KitModuleManifest = { kitId, base: pathToFileURL(path.join(import.meta.dirname, 'fixtures') + '/').href, module: 'package_resources_engine', documentClass: 'PackagedDocument', runtime: 'ts-worker' }
    const { files } = (await loadKitModule(manifest)) as unknown as { files: { given: [string, number | undefined][]; came: number[] } }
    files.given.length = 0
    files.came.length = 0
    const open = { method: 'open', manifest, name: 'a.notes', bytes: new TextEncoder().encode('A piano').buffer as ArrayBuffer, lent: null } as const
    await handle(open)
    await afterRequest(open)
    const background = () => posted.flatMap((message) => ((message as { background?: unknown }).background ? [(message as { background: unknown }).background] : []))
    return { files, read, background, posted, beforeRequest, afterRequest, arrive: () => arrive() }
  }

  it('are read while the document is in use: it opens and is saved without them', async () => {
    const { files, read, background, posted, beforeRequest, afterRequest, arrive } = await song('kit.background', { 'fonts/Latin.ttf': 1, [PIANO]: 5 })
    expect(files.given, 'open, and only its font is in').toEqual([['fonts/Latin.ttf', 1]])
    expect(background()).toEqual([{ waiting: [PIANO], failed: [] }])
    await beforeRequest({ method: 'save' })
    await afterRequest({ method: 'info' })
    expect(read.filter((path) => path === PIANO), 'it is read once').toHaveLength(1)
    const came = files.came.length
    arrive()
    await vi.waitFor(() => expect(background().at(-1)).toEqual({ waiting: [], failed: [] }))
    expect(files.given.at(-1)).toEqual([PIANO, 5])
    expect(files.came, 'the document hears of it').toHaveLength(came + 1)
    expect(posted, 'and the page').toContainEqual({ resourcesCame: true })
  })

  it('are read again after a while when that failed, whatever is asked meanwhile, and the engine is not told', async () => {
    const folder: Record<string, number> = { 'fonts/Latin.ttf': 1 }
    const { files, read, background, afterRequest, arrive } = await song('kit.backgroundLost', folder)
    arrive()
    await vi.waitFor(() => expect(background().at(-1)).toEqual({ waiting: [], failed: [PIANO] }))
    await afterRequest({ method: 'info' })
    expect(read.filter((path) => path === PIANO), 'not with every request').toHaveLength(1)
    expect(files.given.map(([path]) => path)).toEqual(['fonts/Latin.ttf'])
    folder[PIANO] = 5
    await vi.waitFor(() => expect(background().at(-1), 'on its way again').toEqual({ waiting: [PIANO], failed: [PIANO] }), 3000)
    arrive()
    await vi.waitFor(() => expect(background().at(-1)).toEqual({ waiting: [], failed: [] }))
    expect(files.given.at(-1)).toEqual([PIANO, 5])
    expect(read.filter((path) => path === PIANO)).toHaveLength(2)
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
