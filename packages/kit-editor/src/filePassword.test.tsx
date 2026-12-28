// @vitest-environment jsdom
/**
 * An encrypted file in the editor (UI-K12, engine contract E25, document data D21): the session, the
 * document, the engine's worker and the connection are the editor's own; the kit's engine module is a
 * stand-in whose files are `LOCKED <password>\n<text>`, and the host has a disk.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { KIT_UI_PROTOCOL, KitPeer, PASSWORD_REQUIRED_REASON, type HostPeer } from '@kition/kit-ui-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { putAsset } from './assets'
import { createKitStrings, KitEditorProvider, useKitEditorState } from './editor'
import type { KitEngineRequest } from './engine/kitEngine'
import type { KitModuleManifest } from './engine/kitModule'
import { connectHost } from './host'
import { useKitSession } from './useKitSession'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SECRET = 'correct horse'
const encode = (text: string) => new TextEncoder().encode(text)
const decode = (bytes: ArrayBuffer | Uint8Array) => new TextDecoder().decode(bytes)

/** What the engine module was asked to open, and how. */
const engine = vi.hoisted(() => ({ opened: [] as string[] }))

class NoteDocument {
  width = 1
  height = 1
  revision = 0n
  dirty = false
  private constructor(private text: string, private password: string | null) {}
  static openWithPassword(_name: string, bytes: Uint8Array, password?: string) {
    engine.opened.push(password === undefined ? 'open' : 'open with a password')
    const [, locked, text] = /^LOCKED ([^\n]*)\n([^]*)$/.exec(decode(bytes)) ?? []
    if (locked === undefined) return new NoteDocument(decode(bytes), null)
    if (password === undefined) throw new Error('password-required')
    if (password !== locked) throw new Error('password-incorrect')
    return new NoteDocument(text!, locked)
  }
  static open(name: string, bytes: Uint8Array) {
    return NoteDocument.openWithPassword(name, bytes)
  }
  static openWithKdmState(name: string, bytes: Uint8Array, snapshot: Uint8Array) {
    engine.opened.push(`open with stored ${decode(snapshot)}`)
    return NoteDocument.openWithPassword(name, bytes)
  }
  get encrypted() {
    return this.password !== null
  }
  execute(command: string) {
    if (command === 'file.protect' || command === 'text.insert') {
      if (command === 'file.protect') this.password = SECRET
      this.text += '!'
      this.revision += 1n
      this.dirty = true
    }
    return '{}'
  }
  inspect = () => JSON.stringify({ text: this.text })
  commands = () => JSON.stringify([{ id: 'text.insert', title: 'Insert', menu: ['Edit'], shortcut: null, enabled: true, mutates: true }, { id: 'file.protect', title: 'Protect', menu: ['Edit'], shortcut: null, enabled: true, mutates: true }])
  disabledCommands = () => '[]'
  render = () => new Uint8Array()
  renderArea = () => new Uint8Array()
  save = () => encode(this.password === null ? this.text : `LOCKED ${this.password}\n${this.text}`)
  markSaved() {
    this.dirty = false
  }
  version = () => new Uint8Array([Number(this.revision)])
  snapshot = () => encode(`state of ${this.text}`)
  blobs = () => new Uint8Array()
  exportChanges = () => encode(this.text)
  importChanges = () => 'null'
  touchedObjects = () => '[]'
  modelBatch = () => '{}'
  modelDescribe = () => '{}'
  free = () => undefined
}

vi.mock('./engine/kitModule', async (actual) => ({
  ...(await actual<typeof import('./engine/kitModule')>()),
  loadKitModule: async () => ({ default: async () => undefined, NoteDocument }),
}))
await import('./engine/kitEngine.worker')
/** The worker's own code; the page's messages to itself are not the worker's. */
const work = self.onmessage as unknown as (event: { data: unknown }) => void
self.onmessage = null

/** The page's worker, which is that code: the last one started has the document. */
class LocalWorker {
  static last: LocalWorker
  onmessage: ((event: MessageEvent) => void) | null = null
  constructor() {
    LocalWorker.last = this
  }
  postMessage(data: { id: number; request: KitEngineRequest }) {
    work({ data })
  }
  terminate() {}
}

const manifest: KitModuleManifest = { kitId: 'kit.note', dir: 'note', module: 'kition_note', documentClass: 'NoteDocument' }
const strings = createKitStrings({}, 'en-US')

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
  engine.opened = []
})

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))

/** The editor on `file`, with a KDM state stored beside it when `stored`. */
async function editorOn(file: string, stored = false, viewState?: () => { state: { page: number } }) {
  const reply = window.postMessage.bind(window)
  vi.stubGlobal('Worker', LocalWorker)
  vi.spyOn(window, 'postMessage').mockImplementation(((data: { id?: unknown; ok?: unknown }, ...rest: never[]) => {
    if ('ok' in data || !('kitionKitUi' in data)) return void LocalWorker.last.onmessage?.({ data } as MessageEvent)
    reply(data, ...(rest as []))
  }) as typeof window.postMessage)
  const channel = new MessageChannel()
  const hostPeer = new KitPeer(channel.port1, 'h') as HostPeer
  const disk = { text: file, stamp: 'v1' }
  /** Every message the host got. */
  const told: string[] = []
  const heard = (method: string, params: unknown) => void told.push(`${method} ${JSON.stringify(params, (_key, value) => (value instanceof ArrayBuffer ? decode(value) : value))}`)
  hostPeer.handle('host/read', () => ({ bytes: encode(disk.text).buffer as ArrayBuffer, version: disk.stamp, size: disk.text.length }))
  hostPeer.handle('host/stamp', () => ({ version: disk.stamp }))
  hostPeer.handle('host/write', (params) => {
    heard('host/write', params)
    Object.assign(disk, { text: decode(params.bytes), stamp: `${disk.stamp}+` })
    return { path: params.path, version: disk.stamp }
  })
  hostPeer.handle('host/kdmStateRead', () => (stored ? { fileStamp: 'v1', version: new ArrayBuffer(1), blobs: new ArrayBuffer(0), snapshot: encode('what was kept').buffer as ArrayBuffer, comments: null } : null) as never)
  hostPeer.handle('host/kdmStateWrite', (params) => {
    heard('host/kdmStateWrite', params)
    return {} as never
  })
  hostPeer.handle('host/service', (params) => {
    heard('host/service', params)
    return { closed: true, hash: 'a'.repeat(64) } as never
  })
  for (const method of ['document/passwordRequired', 'kdmState/changed', 'document/changed'] as const) hostPeer.on(method, (params) => heard(method, params))
  const connection = connectHost({ id: 'kit.note', version: '1', capabilities: ['ai', 'kdm-state'], ui: { panels: [] } })
  window.dispatchEvent(new MessageEvent('message', { source: window, data: { kitionKitUi: 1, protocol: KIT_UI_PROTOCOL }, ports: [channel.port2] }))
  const answer = { capabilities: null as string[] | null, failed: null as null | { message: string; data?: unknown } }
  hostPeer
    .request('ui/initialize', {
      protocol: KIT_UI_PROTOCOL,
      host: { name: 'host', version: '1' },
      document: { path: 'a.note', name: 'a.note', bytes: encode(file).buffer as ArrayBuffer, version: 'v1' },
      theme: { colorScheme: 'light', tokens: {} },
      locale: 'en-US',
      shortcuts: [],
      capabilities: ['kdm-state', 'live-editing', 'service:editor.close', 'service:asset.put', 'service:asset.get'],
    })
    .then(
      ({ capabilities }) => void (answer.capabilities = capabilities),
      (error) => void (answer.failed = error),
    )
  const host = await connection
  const current = {} as { session: ReturnType<typeof useKitSession<unknown>> }
  function Kit() {
    current.session = useKitSession(host, manifest, (info) => info.inspected, { viewState })
    return <KitEditorProvider editor={useKitEditorState(current.session, host, strings, 'k')}>{null}</KitEditorProvider>
  }
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  cleanups.push(() => act(() => root.unmount()), () => hostPeer.close())
  await act(async () => root.render(<Kit />))
  await settle()
  return { answer, disk, host, hostPeer, told, session: () => current.session }
}

/** Types `password` and presses Open. */
async function give(password: string) {
  const field = byTestId('kit-password-field') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, password)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => byTestId('kit-password-open')!.click())
  await settle()
}

describe('an encrypted file in the editor', () => {
  it('keeps the view only while the saved file opens without a password', async () => {
    const view = vi.fn(() => ({ state: { page: 3 } }))
    const { host, session } = await editorOn('plain text', false, view)
    const write = vi.fn(async () => undefined)
    host.files.viewState = { read: async () => ({ state: null }), write }
    for (const command of ['text.insert', 'file.protect', 'text.insert']) {
      await act(async () => void (await session().run(command)))
      await act(async () => void (await session().save()))
      expect(view).toHaveBeenCalledTimes(1)
      expect(write).toHaveBeenCalledTimes(1)
    }
    expect(write).toHaveBeenCalledWith('a.note', { state: { page: 3 } })
  })

  it('asks for its password, asks again for a wrong one, and opens with the right one', async () => {
    const log = [vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(console, 'log')]
    const { answer, disk, host, told, session } = await editorOn(`LOCKED ${SECRET}\nsecret text`, true)
    // The host hears that the person is asked, and waits.
    expect(told).toEqual(['document/passwordRequired {}'])
    expect(answer).toEqual({ capabilities: null, failed: null })
    expect(byTestId('kit-password-field')?.getAttribute('type')).toBe('password')
    expect(byTestId('kit-password')?.textContent).toContain('a.note is encrypted')
    expect(byTestId('kit-password-incorrect')).toBeNull()

    await give('wrong')
    expect(byTestId('kit-password-incorrect')?.textContent).toBe('This password does not open the file. Try again.')
    expect(session().failure).toBeNull()

    await give(SECRET)
    expect(byTestId('kit-password')).toBeNull()
    expect(session().state).toEqual({ text: 'secret text' })
    expect(session().dataProblem).toBeNull()
    // What is stored beside it, from before it was encrypted, does not come in.
    expect(engine.opened.at(-1)).toBe('open with a password')
    // The host may keep nothing of it: no draft, no live editing, no changes handed out.
    expect(answer.capabilities).toContain('model')
    for (const kept of ['draft', 'draft-model', 'live-editing', 'touched-objects']) expect(answer.capabilities).not.toContain(kept)

    await act(async () => void (await session().run('text.insert')))
    await act(async () => void (await session().save()))
    expect(disk.text).toBe(`LOCKED ${SECRET}\nsecret text!`)
    // The file as it was needed the password too: a host may keep it.
    expect(told.filter((line) => line.startsWith('host/write') && line.includes('"protects":true'))).toEqual([])
    expect(session().dirty).toBe(false)
    expect(told.filter((line) => /^(host\/kdmStateWrite|kdmState)/.test(line))).toEqual([])
    await expect(session().kdmState.exportChanges(new ArrayBuffer(0))).rejects.toThrow('encrypted')
    await expect(session().draft.open()).rejects.toThrow('encrypted')
    expect(await putAsset(host, encode('a picture of it'), 'image/png')).toBeNull()
    // Nobody but the engine heard the password: it is in the file the stand-in writes, and nowhere else.
    expect(told.filter((line) => line.includes(SECRET) && !line.startsWith('host/write'))).toEqual([])
    expect(log.flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(' '))).filter((line) => line.includes(SECRET))).toEqual([])
  })

  it('closes when the person gives none, and says why it did not open', async () => {
    const { answer, told, session } = await editorOn(`LOCKED ${SECRET}\nsecret text`)
    await act(async () => byTestId('kit-password-cancel')!.click())
    await settle()
    expect(byTestId('kit-password')).toBeNull()
    expect(told).toContain('host/service {"service":"editor.close","params":{}}')
    expect(answer.failed).toMatchObject({ message: 'The file is encrypted, and it opens only with its password.', data: { reason: PASSWORD_REQUIRED_REASON } })
    expect(session().failure).toBe('The file is encrypted, and it opens only with its password.')
  })

  it('leaves the open document alone when its file is encrypted meanwhile, until the person loads it', async () => {
    const { disk, hostPeer, told, session } = await editorOn('plain text')
    expect(told).not.toContain('document/passwordRequired {}')
    Object.assign(disk, { text: `LOCKED ${SECRET}\nsecret text`, stamp: 'v2' })
    const tries = () => engine.opened.filter((how) => how === 'open').length
    const before = tries()
    hostPeer.notify('document/fileChanged', { version: 'v2' })
    await settle()
    hostPeer.notify('document/fileChanged', { version: 'v2' })
    await settle()
    // Tried once, and nobody is interrupted: the conflict says that the file changed.
    expect(tries()).toBe(before + 1)
    expect(byTestId('kit-password')).toBeNull()
    expect(session().state).toEqual({ text: 'plain text' })
    expect(session().conflict).toBe(true)

    await act(async () => session().reopen())
    await settle()
    expect(byTestId('kit-password-incorrect')).toBeNull()
    await give(SECRET)
    expect(session().state).toEqual({ text: 'secret text' })
    expect(session().conflict).toBe(false)
  })

  // regressions/issue-encrypted-stored-data
  it('tells the host which save gives the file its password, and which file it is not known of', async () => {
    const { disk, hostPeer, told, session } = await editorOn('plain text', true)
    const saves = async (command: string) => {
      told.length = 0
      await act(async () => void (await session().run(command)))
      await act(async () => void (await session().save()))
      expect(disk.text.startsWith(`LOCKED ${SECRET}\n`)).toBe(true)
      expect(told.some((line) => line.startsWith('host/kdmStateWrite'))).toBe(false)
      return told.some((line) => line.startsWith('host/write') && line.includes('"protects":true'))
    }
    expect(await saves('file.protect')).toBe(true)
    expect(await saves('text.insert')).toBe(false)
    // Another program's file, which the person saves over: nobody asked it for a password.
    Object.assign(disk, { text: 'another plan', stamp: 'v2' })
    await act(async () => void (await session().run('text.insert')))
    hostPeer.notify('document/fileChanged', { version: 'v2' })
    await settle()
    expect(session().conflict).toBe(true)
    await act(async () => void (await session().keepMine()))
    expect(await saves('text.insert')).toBe(true)
  })

  it('keeps document data of a file anybody opens, as before', async () => {
    const { host, told, session } = await editorOn('plain text', true)
    expect(engine.opened[0]).toBe('open with stored what was kept')
    await act(async () => void (await session().run('text.insert')))
    await act(async () => void (await session().save()))
    expect(told.some((line) => line.startsWith('host/kdmStateWrite'))).toBe(true)
    expect(await putAsset(host, encode('a picture'), 'image/png')).toBe(`kition-asset:${'a'.repeat(64)}`)
  })
})
