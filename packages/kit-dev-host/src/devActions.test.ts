import { describe, expect, it } from 'vitest'
import { DevHostActions, hostActionsParam } from './devActions'

const reason = (error: unknown) => (error as { data?: { reason?: string } }).data?.reason

describe('DevHostActions', () => {
  it('reads ?host-actions=: every id, or the known ids of a list', () => {
    expect(hostActionsParam('1')).toHaveLength(11)
    expect(hostActionsParam('all')).toEqual(hostActionsParam('1'))
    expect(hostActionsParam('mail.send, scan.acquire,fly')).toEqual(['mail.send', 'scan.acquire'])
    expect(hostActionsParam(null)).toEqual([])
  })

  it('answers as a desktop with one printer, no identities and no scanners', async () => {
    const actions = new DevHostActions(hostActionsParam('1'))
    const run = actions.handlers()
    expect((await run['print.options']!({ printer: 'dev-printer' })).options).toMatchObject({ papers: [{ id: 'A4', name: 'A4' }, { id: 'Letter', name: 'Letter' }], color: true })
    expect(reason(await run['print.options']!({ printer: 'elsewhere' }).catch((error: unknown) => error))).toBe('not-found')
    expect(reason(await run['print.submit']!({ printer: 'dev-printer' }).catch((error: unknown) => error))).toBe('not-allowed')
    expect(await run['sign.identities']!({})).toEqual({ done: true, identities: [] })
    expect(reason(await run['sign.digest']!({ identity: 'k1' }).catch((error: unknown) => error))).toBe('not-found')
    expect(await run['mail.send']!({ bytes: new ArrayBuffer(3), name: 'Report.pdf', subject: 'Q3' })).toEqual({ done: true })
    expect(actions.mails).toEqual([{ name: 'Report.pdf', size: 3, subject: 'Q3' }])
    expect(await run['scan.scanners']!({})).toEqual({ done: true, scanners: [] })
    expect(await run['scan.acquire']!({})).toEqual({ done: false, images: [] })
    expect(await run['convert.toPdf']!({})).toEqual({ done: false, files: [] })
  })

  it('keeps the command before close, and withdraws it', async () => {
    const actions = new DevHostActions(['document.beforeClose'])
    const run = actions.handlers()
    await run['document.beforeClose']!({ command: 'document.removeHidden', params: { metadata: true } })
    expect(actions.beforeClose).toEqual({ command: 'document.removeHidden', params: { metadata: true } })
    await run['document.beforeClose']!({ command: null })
    expect(actions.beforeClose).toBeNull()
    expect(reason(await run['document.beforeClose']!({ command: 7 }).catch((error: unknown) => error))).toBe('not-allowed')
  })

  it('answers from its script first: answers, refusals, and functions of the params', async () => {
    const actions = new DevHostActions(['sign.identities', 'sign.digest'])
    const identity = { id: 'k1', name: 'Ann', certificate: new ArrayBuffer(2), chain: [] }
    actions.script('sign.identities', { done: true, identities: [identity] })
    actions.script('sign.digest', { refuse: 'no-gesture' }, (params) => ({ done: true, signature: params.digest as ArrayBuffer, scheme: 'rsa-pkcs1v15', encoding: 'der' }), { done: false })
    const run = actions.handlers()
    expect(await run['sign.identities']!({})).toEqual({ done: true, identities: [identity] })
    expect(reason(await run['sign.digest']!({}).catch((error: unknown) => error))).toBe('no-gesture')
    const digest = new ArrayBuffer(32)
    expect((await run['sign.digest']!({ digest })).signature).toBe(digest)
    expect(await run['sign.digest']!({})).toEqual({ done: false })
    // The queue is spent: as the development desktop, which has no identity.
    expect(reason(await run['sign.digest']!({}).catch((error: unknown) => error))).toBe('not-found')
    expect(actions.requests.map((request) => request.id)).toEqual(['sign.identities', 'sign.digest', 'sign.digest', 'sign.digest', 'sign.digest'])
  })
})
