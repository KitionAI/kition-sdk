import { describe, expect, it } from 'vitest'
import { KITION_HOST_ACTIONS, KitPeer, KitRpcError, hostRequestErrorReason, type HostPeer, type KitActionParams, type KitSidePeer } from '@kition/kit-ui-protocol'
import { createHostActionsClient, isHostActionUnavailable } from './hostActions'

const bytes = (...values: number[]) => new Uint8Array(values)
const buffer = (...values: number[]) => bytes(...values).buffer as ArrayBuffer

/** A host that answers `host/action` from `answers` (by id), and the kit's client on the other end; `sent` keeps each request. */
function connected(capabilities: string[], answers: Record<string, (params: Record<string, unknown>) => unknown>) {
  const channel = new MessageChannel()
  const host: HostPeer = new KitPeer(channel.port1, 'h')
  const kit: KitSidePeer = new KitPeer(channel.port2, 'k')
  const sent: KitActionParams[] = []
  host.handle('host/action', (params) => {
    sent.push(params)
    const answer = answers[params.id]
    if (!answer) throw new KitRpcError(-32000, 'not served', { reason: 'not-allowed' })
    return answer(params.params) as never
  })
  return { actions: createHostActionsClient(kit, capabilities), sent }
}

const every = KITION_HOST_ACTIONS.map((id) => `action:${id}`)

describe('createHostActionsClient', () => {
  it('names what the host offers, and asks nothing for an action it does not list', async () => {
    const { actions, sent } = connected(['files', 'print'], {})
    expect({ print: actions.canPrint, close: actions.canBeforeClose, sign: actions.canSign, mail: actions.canMail, scan: actions.canScan, convert: actions.canConvertToPdf }).toEqual({ print: false, close: false, sign: false, mail: false, scan: false, convert: false })
    for (const call of [() => actions.printers(), () => actions.submitPrint({ bytes: bytes(1), printer: 'p' }), () => actions.beforeClose('document.sanitize'), () => actions.signIdentities(), () => actions.mail({ bytes: bytes(1), name: 'a.pdf' }), () => actions.scan(), () => actions.convertToPdf()]) {
      const error = await call().catch((caught: unknown) => caught)
      expect(isHostActionUnavailable(error)).toBe(true)
    }
    // No policy: no administrator's defaults, not an error.
    expect(await actions.policy()).toEqual({ preferences: {}, locked: [] })
    expect(sent).toEqual([])
    // A print dialog needs all three print actions.
    expect(connected(['action:print.printers', 'action:print.submit'], {}).actions.canPrint).toBe(false)
  })

  it('lists printers and their options, checked, and submits a job with the PDF transferred', async () => {
    const { actions, sent } = connected(every, {
      'print.printers': () => ({ done: true, printers: [{ id: 'hp', name: 'Office HP', default: true }, { id: 3 }, { id: 'lab', name: 'Lab' }] }),
      'print.options': () => ({ done: true, options: { papers: [{ id: 'A4', name: 'A4' }, 'junk'], trays: [{ id: 'auto', name: 'Automatic' }], duplex: ['none', 'long-edge', 'sideways'], color: true, defaults: { paper: 'A4', tray: null, duplex: 'long-edge', grayscale: false } } }),
      'print.submit': (params) => ({ done: true, job: (params.bytes as ArrayBuffer).byteLength === 4 ? 'hp-17' : null }),
    })
    expect(actions.canPrint).toBe(true)
    expect(await actions.printers()).toEqual([{ id: 'hp', name: 'Office HP', default: true }, { id: 'lab', name: 'Lab', default: false }])
    expect(await actions.printerOptions('hp')).toEqual({ papers: [{ id: 'A4', name: 'A4' }], trays: [{ id: 'auto', name: 'Automatic' }], duplex: ['none', 'long-edge'], color: true, defaults: { paper: 'A4', tray: null, duplex: 'long-edge', grayscale: false } })
    const pdf = bytes(0x25, 0x50, 0x44, 0x46, 0x2d, 0x31)
    expect(await actions.submitPrint({ bytes: pdf.subarray(0, 4), printer: 'hp', copies: 2, pages: '1-3,5', duplex: 'long-edge' })).toEqual({ job: 'hp-17' })
    // The kit's own bytes are copied before they are transferred.
    expect(pdf.byteLength).toBe(6)
    expect(sent[2]).toEqual({ id: 'print.submit', params: { printer: 'hp', copies: 2, pages: '1-3,5', duplex: 'long-edge', bytes: expect.any(ArrayBuffer) } })
  })

  it('passes a refusal on with its reason', async () => {
    const { actions } = connected(every, {
      'print.printers': () => {
        throw new KitRpcError(-32000, 'needs a gesture', { reason: 'no-gesture' })
      },
    })
    const error = await actions.printers().catch((caught: unknown) => caught)
    expect(isHostActionUnavailable(error)).toBe(false)
    expect(hostRequestErrorReason(error)).toBe('no-gesture')
  })

  it('names a command before close, and withdraws it', async () => {
    const { actions, sent } = connected(['action:document.beforeClose'], { 'document.beforeClose': () => ({ done: true }) })
    await actions.beforeClose('document.removeHidden', { metadata: true })
    await actions.beforeClose(null)
    expect(sent).toEqual([
      { id: 'document.beforeClose', params: { command: 'document.removeHidden', params: { metadata: true } } },
      { id: 'document.beforeClose', params: { command: null } },
    ])
  })

  it('lists identities as DER bytes and signs a digest; a person who declined answers null', async () => {
    let declined = false
    const { actions, sent } = connected(every, {
      'sign.identities': () => ({ done: true, identities: [{ id: 'k1', name: 'Ann', certificate: buffer(48, 1), chain: [buffer(48, 2), 'junk'] }, { id: 'k2', name: 'No certificate' }] }),
      'sign.digest': () => (declined ? { done: false, message: 'The person did not sign.' } : { done: true, signature: buffer(9, 9), scheme: 'ecdsa', encoding: 'p1363' }),
    })
    expect(await actions.signIdentities()).toEqual([{ id: 'k1', name: 'Ann', certificate: bytes(48, 1), chain: [bytes(48, 2)] }])
    const digest = new Uint8Array(32).fill(7)
    expect(await actions.signDigest({ identity: 'k1', digest, hash: 'sha256', purpose: 'Sign Contract.pdf' })).toEqual({ signature: bytes(9, 9), scheme: 'ecdsa', encoding: 'p1363' })
    expect(sent[1]).toEqual({ id: 'sign.digest', params: { identity: 'k1', digest: expect.any(ArrayBuffer), hash: 'sha256', purpose: 'Sign Contract.pdf' } })
    declined = true
    expect(await actions.signDigest({ identity: 'k1', digest, hash: 'sha256' })).toBeNull()
  })

  it('mails, scans, converts and reads the policy', async () => {
    const { actions, sent } = connected(every, {
      'mail.send': () => ({ done: true }),
      'scan.scanners': () => ({ done: true, scanners: [{ id: 's1', name: 'Scanner', sources: ['flatbed', 2] }] }),
      'scan.acquire': () => ({ done: true, images: [{ name: 'Scan 1.png', mime: 'image/png', bytes: buffer(1, 2) }, { name: 'bad' }] }),
      'convert.toPdf': () => ({ done: true, files: [{ name: 'Letter.pdf', bytes: buffer(3) }] }),
      'policy.preferences': () => ({ done: true, preferences: { removeHiddenOnClose: true }, locked: ['removeHiddenOnClose', 4] }),
    })
    expect(await actions.mail({ bytes: bytes(1), name: 'Report.pdf', subject: 'Report', to: [] })).toBe(true)
    expect(sent[0]).toEqual({ id: 'mail.send', params: { bytes: expect.any(ArrayBuffer), name: 'Report.pdf', subject: 'Report' } })
    expect(await actions.scanners()).toEqual([{ id: 's1', name: 'Scanner', sources: ['flatbed'] }])
    expect(await actions.scan({ source: 'feeder', resolution: 300 })).toEqual([{ name: 'Scan 1.png', mime: 'image/png', bytes: bytes(1, 2) }])
    expect(await actions.convertToPdf({ multiple: true })).toEqual([{ name: 'Letter.pdf', bytes: bytes(3) }])
    expect(sent.at(-1)).toEqual({ id: 'convert.toPdf', params: { multiple: true } })
    expect(await actions.policy()).toEqual({ preferences: { removeHiddenOnClose: true }, locked: ['removeHiddenOnClose'] })
  })

  it('refuses a malformed answer', async () => {
    const { actions } = connected(every, { 'print.options': () => ({ done: true }), 'sign.digest': () => ({ done: true, signature: 'base64?' }) })
    await expect(actions.printerOptions('hp')).rejects.toThrow(/malformed/)
    await expect(actions.signDigest({ identity: 'k1', digest: new Uint8Array(32), hash: 'sha256' })).rejects.toThrow(/malformed/)
  })
})
