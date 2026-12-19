// @vitest-environment jsdom
// A template handed in place of a document (`document.template`, KitEmbed 1.11 EM35): the kit
// instantiates it in the page before it opens, opens the result under the document format's name
// as a new, unsaved document, and lists the capability `template`; a template it cannot instantiate
// fails `ui/initialize` with the template reason.
import { KIT_UI_PROTOCOL, KitPeer, type HostPeer } from '@kition/kit-ui-protocol'
import { describe, expect, it, vi } from 'vitest'

const calls: Array<{ format: string; params: Record<string, unknown> }> = []
vi.mock('./engine/kitModule', () => ({
  loadKitModule: async () => ({
    Doc: {
      forkFile: (bytes: Uint8Array) => bytes,
      instantiateFormat: (bytes: Uint8Array, format: string, params: string) => {
        const parsed = JSON.parse(params) as Record<string, unknown>
        calls.push({ format, params: parsed })
        return { bytes: new Uint8Array([...bytes, 9]), report: JSON.stringify({ format: parsed.instantiatesAs ?? format, lossy: [] }) }
      },
    },
  }),
}))

const { connectHost } = await import('./host')

const FORMATS = [
  { id: 'kdoc', extensions: ['kdoc'], role: 'edit' },
  { id: 'kdot', extensions: ['kdot'], role: 'edit', instantiatesAs: 'kdoc' },
]

function connect(name: string, capabilities: string[] = []) {
  const channel = new MessageChannel()
  const hostPeer = new KitPeer(channel.port1, 'h') as HostPeer
  const connectionPromise = connectHost({ id: 'kit.doc', version: '1', capabilities: ['ai'], formats: FORMATS, engine: { kitId: 'kit.doc', module: 'doc', documentClass: 'Doc' } })
  window.dispatchEvent(new MessageEvent('message', { source: window, data: { kitionKitUi: 1, protocol: KIT_UI_PROTOCOL }, ports: [channel.port2] }))
  const initPromise = hostPeer.request('ui/initialize', {
    protocol: KIT_UI_PROTOCOL,
    host: { name: 'embed', version: '1' },
    document: { path: name, name, bytes: new Uint8Array([1, 2]).buffer, template: true },
    theme: { colorScheme: 'light', tokens: {} },
    locale: 'en-US',
    shortcuts: [],
    capabilities,
  })
  return { hostPeer, connectionPromise, initPromise }
}

describe('a template handed in place of a document (EM35)', () => {
  it('opens the instantiated result, new and unsaved, under the document format\'s name, and lists template', async () => {
    const { hostPeer, connectionPromise, initPromise } = connect('Letter.kdot')
    const connection = await connectionPromise
    expect(calls).toEqual([{ format: 'kdot', params: expect.objectContaining({ instantiatesAs: 'kdoc', comments: 'drop' }) }])
    expect(connection.init.document).toMatchObject({ path: 'Letter.kdoc', name: 'Letter.kdoc', version: null })
    expect(connection.init.document).not.toHaveProperty('template')
    expect(connection.template).toMatchObject({ name: 'Letter.kdoc', format: 'kdoc' })
    const read = await connection.files.read('Letter.kdoc')
    expect([...new Uint8Array(read.bytes)]).toEqual([1, 2, 9])
    expect(read.stamp).toBeNull()
    connection.opened()
    expect((await initPromise).capabilities).toContain('template')
    connection.close()
    hostPeer.close()
  })

  it('marks the document it opens unsaved, as a host marks one opened by files/openDocument (TH8)', async () => {
    const { hostPeer, connectionPromise, initPromise } = connect('Letter.kdot')
    const connection = await connectionPromise
    expect(connection.init.document.unsaved).toBe(true)
    connection.opened()
    await initPromise
    connection.close()
    hostPeer.close()
  })

  it('fails ui/initialize with template-unsupported for a file of no format of the kit', async () => {
    const { hostPeer, initPromise } = connect('Sheet.xlsx')
    expect(await initPromise.catch((error: unknown) => error)).toMatchObject({ code: -32000, data: { reason: 'template-unsupported' } })
    hostPeer.close()
  })
})

describe('the template services from a gesture only (TH2, UI-V1)', () => {
  it('refuses template.read and template.save without a gesture before asking the host; template.list only while a New dialog shows', async () => {
    let active = true
    Object.defineProperty(navigator, 'userActivation', { configurable: true, get: () => ({ isActive: active }) })
    const { hostPeer, connectionPromise, initPromise } = connect('Letter.kdoc', ['service:template.list', 'service:template.read', 'service:template.save'])
    const asked: string[] = []
    hostPeer.handle('host/service', ((params: { service: string }) => {
      asked.push(params.service)
      return params.service === 'template.list' ? { templates: [] } : { id: 'x' }
    }) as never)
    const connection = await connectionPromise
    active = false
    for (const request of [connection.service('template.read', { id: 't' }), connection.service('template.save', { name: 'a.kdoc', bytes: new ArrayBuffer(1) }), connection.service('template.list', {})]) {
      expect(await request.catch((error: unknown) => error)).toMatchObject({ code: -32000, data: { reason: 'no-gesture' } })
    }
    expect(asked).toEqual([])
    active = true
    const { holdNewDialog } = await import('./templates')
    const release = holdNewDialog()!
    active = false
    expect(await connection.service('template.list', {})).toEqual({ templates: [] })
    release()
    expect(asked).toEqual(['template.list'])
    connection.opened()
    await initPromise
    connection.close()
    hostPeer.close()
  })
})
