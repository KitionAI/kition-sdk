// @vitest-environment jsdom
// A new document from a template through the development host (KitTemplates 1.0 TH1, TH5, TH8;
// FA19), the kit's side played by @kition/sdk/editor's own template flow: the host lists its
// templates, the kit reads the one chosen, instantiates it and opens the result with
// files/openDocument; a new tab of the page opens it as a new, unsaved document (no file, no
// document data), and its first save makes the workspace file.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openFileSession, type MountOptions } from '@kition/kit-host'
import type { KitHostService, KitHostServices } from '@kition/kit-ui-protocol'
import { listTemplates, openTemplate, type KitTemplateEngine } from '../../kit-editor/src/templates'

const mounted = vi.hoisted(() => ({ calls: [] as Array<{ options: MountOptions }> }))
vi.mock('@kition/kit-host', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kition/kit-host')>()),
  mountKit: async (_frame: HTMLIFrameElement, options: MountOptions) => {
    mounted.calls.push({ options })
    return { kit: { id: 'kit.doc', version: '1' }, capabilities: [], close: vi.fn(), configure: vi.fn(), setTheme: vi.fn(), peersChanged: vi.fn() }
  },
}))

const { startDevHost } = await import('./index')
const { OPEN_DOCUMENT_PARAM } = await import('./devFiles')

const encode = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer
const decode = (bytes: ArrayBuffer | Uint8Array) => new TextDecoder().decode(bytes)
const FORMATS = [
  { id: 'kdoc', extensions: ['kdoc'], role: 'edit', mime: 'application/x-kdoc' },
  { id: 'kdot', extensions: ['kdot'], role: 'edit', instantiatesAs: 'kdoc' },
]
const TEMPLATES = [{ id: 'letter', name: 'Letter.kdot', bytes: encode('a letter'), category: 'Personal' }]
/** The kit's engine statics: the fork keeps these bytes, and the format function marks them. */
const ENGINE: KitTemplateEngine = {
  forkFile: (bytes) => bytes,
  instantiateFormat: (bytes, _format, params) => ({ bytes: new Uint8Array([...bytes, ...new TextEncoder().encode(' (new)')]), report: JSON.stringify({ format: (JSON.parse(params) as { instantiatesAs: string }).instantiatesAs, lossy: [] }) }),
}

function page(search = '') {
  Object.defineProperty(navigator, 'webdriver', { value: true, configurable: true })
  document.body.innerHTML = '<header><span id="status"></span></header><iframe id="kit"></iframe><input id="file" type="file">'
  history.replaceState(null, '', `/dev.html${search}`)
}

afterEach(() => {
  mounted.calls = []
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('a new document from a template at the development host', () => {
  it('lists, reads the chosen template, opens the result unsaved in a new tab, and makes the file on the first save', async () => {
    page()
    startDevHost({ templates: TEMPLATES, formats: FORMATS })
    await window.devHost.open('Plan.kdoc', encode('the plan'))
    const options = mounted.calls[0]!.options
    // The kit's host connection, as connectHost and the file session give it.
    const services = options.handlers.services!
    const files = openFileSession({ ...options.files!, gesture: () => true })
    const host = {
      hasService: (service: KitHostService) => typeof services[service] === 'function',
      service: async <S extends KitHostService>(service: S, params: KitHostServices[S][0]) => (await services[service]!(params as never)) as KitHostServices[S][1],
      kitFiles: { openDocument: async (source: { bytes: Uint8Array; name: string; mime?: string }) => (await files.serve('files/openDocument', { bytes: source.bytes.slice().buffer as ArrayBuffer, name: source.name, ...(source.mime ? { mime: source.mime } : {}) })).opened },
    }
    const addresses: string[] = []
    vi.spyOn(window, 'open').mockImplementation((url) => (addresses.push(String(url)), {} as Window))

    expect((await listTemplates(host)).map((template) => template.id)).toEqual(['letter'])
    const { opened, result } = await openTemplate(host, 'letter', { kit: 'kit.doc', formats: FORMATS, engine: ENGINE })
    expect(opened).toBe(true)
    expect(result.name).toBe('Letter.kdoc')
    expect(window.devHost.openedDocuments).toEqual([{ name: 'Letter.kdoc', size: result.bytes.byteLength, mime: 'application/x-kdoc', placement: 'tab', file: false }])
    expect(window.devHost.files.has('Letter.kdoc')).toBe(false)

    // The new tab claims the bytes and opens them as a new, unsaved document.
    const token = new URL(addresses[0]!).searchParams.get(OPEN_DOCUMENT_PARAM)!
    mounted.calls = []
    page(`?${OPEN_DOCUMENT_PARAM}=${token}`)
    startDevHost({ templates: TEMPLATES, formats: FORMATS, kdmState: true, checkpoints: true })
    await vi.waitFor(() => expect(mounted.calls).toHaveLength(1))
    const tab = mounted.calls[0]!.options
    expect(tab.document).toMatchObject({ path: 'Letter.kdoc', name: 'Letter.kdoc', version: null, unsaved: true })
    expect(decode(tab.document.bytes!)).toBe('a letter (new)')
    // TH8: no file and no document data before the first save.
    expect(window.devHost.files.has('Letter.kdoc')).toBe(false)
    // The kit may keep a KDM state, so its first save hands the comments over, but none is read or kept yet.
    expect(await tab.handlers.kdmStateRead!({ path: 'Letter.kdoc' })).toBeNull()
    const kdmState = { snapshot: encode('state'), blobs: new ArrayBuffer(0), version: new ArrayBuffer(0), comments: { format: 'kition-comments/1', role: 'home', file: { sha256: '0'.repeat(64) }, threads: [] } } as const
    await expect(Promise.resolve().then(() => tab.handlers.kdmStateWrite!({ path: 'Letter.kdoc', fileStamp: '1', ...kdmState } as never))).rejects.toMatchObject({ data: { reason: 'not-allowed' } })
    expect(window.devHost.history.kdmState('Letter.kdoc')).toBeNull()
    expect(tab.handlers.checkpoints).toBeUndefined()
    expect(await tab.handlers.stamp!({ path: 'Letter.kdoc' })).toEqual({ version: null })

    // The first save makes the file, and its own KDM state write keeps the comments for it; a later save writes it.
    expect(await tab.handlers.write!({ path: 'Letter.kdoc', bytes: encode('typed'), mode: 'save' })).toEqual({ path: 'Letter.kdoc', version: '1' })
    expect(decode(window.devHost.files.get('Letter.kdoc')!.bytes)).toBe('typed')
    await tab.handlers.kdmStateWrite!({ path: 'Letter.kdoc', fileStamp: '1', ...kdmState } as never)
    expect(window.devHost.history.kdmState('Letter.kdoc')).toMatchObject({ fileStamp: '1', comments: { role: 'home' } })
    expect(await tab.handlers.write!({ path: 'Letter.kdoc', bytes: encode('typed more'), mode: 'save' })).toEqual({ path: 'Letter.kdoc', version: '2' })
  })
})
