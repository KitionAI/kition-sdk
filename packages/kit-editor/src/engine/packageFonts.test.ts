// @vitest-environment jsdom
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KitEngine, type KitEngineEvent, type KitEngineRequest, type KitEngineResponse } from './kitEngine'
import { loadKitModule, type KitModuleManifest } from './kitModule'
import { PackageFonts, parsePackageFonts } from './packageFonts'

/** Engine contract E9c, the page's side: the files an engine asks for, read from its package. */
describe('package fonts', () => {
  const folder = 'https://kits.example/doc/fonts/'

  it('reads the files at once and gives them in the order the engine listed them', async () => {
    const waiting = new Map<string, (bytes: Uint8Array) => void>()
    const fonts = new PackageFonts(folder, (url) => new Promise((resolve) => waiting.set(url, resolve)))
    const given: [string, number][] = []
    const done = fonts.give(['Latin.ttf', 'Song Ti.ttf'], (file, bytes) => given.push([file, bytes[0]]) && 1)
    expect([...waiting.keys()], 'both are being read').toEqual([`${folder}Latin.ttf`, `${folder}Song%20Ti.ttf`])
    waiting.get(`${folder}Song%20Ti.ttf`)!(new Uint8Array([2]))
    waiting.get(`${folder}Latin.ttf`)!(new Uint8Array([1]))
    expect(await done).toEqual({ added: 2, settled: true })
    expect(given).toEqual([['Latin.ttf', 1], ['Song Ti.ttf', 2]])
  })

  it('reads a file that failed again the next time, and after three times has the engine do without it', async () => {
    const read = vi.fn(async (): Promise<Uint8Array | null> => {
      throw new Error('offline')
    })
    const fonts = new PackageFonts(folder, read)
    const add = vi.fn((_file: string, bytes: Uint8Array) => (bytes.length ? 1 : 0))
    for (let i = 0; i < 2; i++) expect(await fonts.give(['Song.ttf'], add)).toEqual({ added: 0, settled: false })
    expect(add).not.toHaveBeenCalled()
    expect(await fonts.give(['Song.ttf'], add)).toEqual({ added: 0, settled: true })
    expect(add).toHaveBeenCalledWith('Song.ttf', new Uint8Array(0))

    read.mockImplementation(async () => new Uint8Array([3]))
    expect(await new PackageFonts(folder, read).give(['Song.ttf'], add)).toEqual({ added: 1, settled: true })
  })

  it('takes only names of files in the folder', () => {
    expect(parsePackageFonts('["Carlito-Bold.ttf","../secret.ttf","a/b.ttf",".hidden","",7]')).toEqual(['Carlito-Bold.ttf'])
    expect(parsePackageFonts('not json')).toEqual([])
    expect(parsePackageFonts(undefined)).toEqual([])
  })
})

describe('a worker with an engine that asks for its package’s fonts', () => {
  afterEach(() => vi.unstubAllGlobals())

  type Module = { fonts: { given: [string, number | undefined][]; laidOutWith: number[]; came: number[]; atCommand?: number; atOpen?: number } }

  async function opened(kitId: string, text: string, files: Record<string, number>, name = 'a.notes') {
    const read: string[] = []
    const slow = new Map<string, Promise<void>>()
    vi.stubGlobal('fetch', async (url: string) => {
      const file = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1))
      read.push(file)
      await slow.get(file)
      return file in files ? { ok: true, arrayBuffer: async () => new Uint8Array([files[file]]).buffer } : { ok: false }
    })
    const manifest: KitModuleManifest = {
      kitId,
      base: pathToFileURL(path.join(import.meta.dirname, 'fixtures') + '/').href,
      module: 'package_fonts_engine',
      documentClass: 'PackagedDocument',
      runtime: 'ts-worker',
      packageFonts: 'https://kits.example/doc/fonts',
    }
    const { afterRequest, beforeRequest, handle } = await import('./kitEngine.worker')
    const { fonts } = (await loadKitModule(manifest)) as unknown as Module
    fonts.given.length = 0
    fonts.laidOutWith.length = 0
    fonts.came.length = 0
    const open = { method: 'open', manifest, name, bytes: new TextEncoder().encode(text).buffer as ArrayBuffer, lent: null } as const
    await handle(open)
    await afterRequest(open)
    return { fonts, read, slow, beforeRequest, async run(params: Record<string, unknown>) {
      const execute = { method: 'execute', command: 'text.insert', params } as const
      await beforeRequest(execute)
      await handle(execute)
      await afterRequest(execute)
    }, afterRequest }
  }

  it('reads what the document needs before it is first laid out, and nothing else', async () => {
    const { fonts, read } = await opened('kit.packageFontsLatin', 'Report', { 'Latin.ttf': 1, 'Song.ttf': 2 })
    expect(read).toEqual(['Latin.ttf'])
    expect(fonts.given).toEqual([['Latin.ttf', 1]])
    expect(fonts.laidOutWith.length).toBeGreaterThan(0)
    expect(Math.min(...fonts.laidOutWith), 'its fonts were there each time it was laid out').toBe(1)
  })

  it('reads what a command needs before it runs', async () => {
    const { fonts, read, run } = await opened('kit.packageFontsCommand', 'Report', { 'Latin.ttf': 1, 'Song.ttf': 2 })
    await run({ text: '中文' })
    expect(read).toEqual(['Latin.ttf', 'Song.ttf'])
    expect(fonts.atCommand, 'the engine had both when the command ran').toBe(2)
    await run({ text: '更多' })
    expect(read, 'each file once').toHaveLength(2)
  })

  it('reads what an engine measures an import with before it opens it', async () => {
    const files = { 'Latin.ttf': 1, 'Song.ttf': 2 }
    const own = await opened('kit.packageFontsOwn', '中文', files)
    expect(own.fonts.atOpen, 'its own file names them once it is open').toBe(0)
    vi.unstubAllGlobals()
    const imported = await opened('kit.packageFontsImport', '中文', files, 'a.svg')
    expect(imported.fonts.atOpen).toBe(1)
    expect(imported.read).toEqual(['Song.ttf', 'Latin.ttf'])
  })

  it('has a command wait for a file its text is measured with, however slow', async () => {
    const { fonts, slow, run } = await opened('kit.packageFontsMeasured', 'Report', { 'Latin.ttf': 1, 'Song.ttf': 2 })
    slow.set('Song.ttf', new Promise((resolve) => setTimeout(resolve, 400)))
    await run({ text: '中文' })
    expect(fonts.atCommand, 'it only writes the text').toBe(1)
    await run({ text: '更多', measured: true })
    expect(fonts.atCommand, 'on its way already').toBe(2)
  })

  it('goes on while a file is on its way, reads it once, and saves only when it is in', async () => {
    const { fonts, read, slow, run, beforeRequest, afterRequest } = await opened('kit.packageFontsSlow', 'Report', { 'Latin.ttf': 1, 'Song.ttf': 2 })
    let arrive = () => {}
    slow.set('Song.ttf', new Promise((resolve) => (arrive = resolve)))
    await run({ text: '中文' })
    expect(fonts.atCommand, 'the command did not wait for it').toBe(1)
    await run({ text: '更多' })
    await afterRequest({ method: 'info' })
    expect(read, 'it is read once').toEqual(['Latin.ttf', 'Song.ttf'])
    const saving = beforeRequest({ method: 'save' }).then(() => fonts.given.length)
    arrive()
    expect(await saving, 'the engine had it when the document was saved').toBe(2)
    expect(read).toHaveLength(2)
  })

  it('tells the document that its fonts came, before the next request', async () => {
    const { fonts, slow, run, beforeRequest } = await opened('kit.packageFontsCame', 'Report', { 'Latin.ttf': 1, 'Song.ttf': 2 })
    expect(fonts.came, 'once it opened').toEqual([1])
    let arrive = () => {}
    slow.set('Song.ttf', new Promise((resolve) => (arrive = resolve)))
    await run({ text: '中文' })
    expect(fonts.came, 'the text was drawn without it').toEqual([1])
    const saving = beforeRequest({ method: 'save' }).then(() => [...fonts.came])
    arrive()
    expect(await saving, 'it is drawn again before the document is saved').toEqual([1, 2])
  })

  it('has the engine take its next font for a file that cannot be read', async () => {
    const { fonts, read, afterRequest } = await opened('kit.packageFontsMissing', '中文', { 'Latin.ttf': 1, 'Both.ttf': 3 })
    // Each request the page makes (a frame) tries again.
    const render = { method: 'render', x: 0, y: 0, scale: 1, width: 1, height: 1 } as const
    for (let i = 0; i < 4; i++) await afterRequest(render)
    expect(read.filter((file) => file === 'Song.ttf')).toHaveLength(3)
    expect(fonts.given).toEqual([['Latin.ttf', 1], ['Song.ttf', undefined], ['Both.ttf', 3]])
  })
})

describe('KitEngine and fonts that came', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('tells its listeners each time the engine added faces, once it knows the document as it is now', async () => {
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
    const engine = await KitEngine.open({ kitId: 'kit.fonts', module: 'package_fonts_engine', documentClass: 'PackagedDocument' }, 'a.notes', new ArrayBuffer(1))
    const heard: number[] = []
    const stop = engine.onFonts(() => heard.push(engine.info.width))
    width = 2
    worker!.say({ facesAdded: 1 })
    await vi.waitFor(() => expect(heard).toEqual([2]))
    worker!.say({ facesAdded: 3 })
    await vi.waitFor(() => expect(heard).toEqual([2, 2]))
    stop()
    worker!.say({ facesAdded: 1 })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(heard).toEqual([2, 2])
    engine.dispose()
  })
})
