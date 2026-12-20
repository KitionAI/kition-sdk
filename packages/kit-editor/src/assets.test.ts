import { describe, expect, it, vi } from 'vitest'
import { parseServiceParams, serviceAllowed } from '@kition/kit-ui-protocol'
import { assetHashOf, assetRef, getAsset, hostKeepsAssets, putAsset, putAssetRef } from './assets'

const HASH = 'a'.repeat(64)

function host(served = true) {
  const store = new Map<string, { bytes: ArrayBuffer; mime: string }>([[HASH, { bytes: new Uint8Array([1, 2]).buffer, mime: 'image/png' }]])
  const service = vi.fn(async (name: string, params: Record<string, unknown>) => {
    if (name === 'asset.put') return { hash: HASH }
    return { asset: store.get(params.hash as string) ?? null }
  })
  return { hasService: (name: string) => served && name.startsWith('asset.'), service } as never as Parameters<typeof putAsset>[0] & { service: typeof service }
}

describe('assets (kition-asset references)', () => {
  it('writes and reads references', () => {
    expect(assetRef(HASH)).toBe(`kition-asset:${HASH}`)
    expect(assetHashOf(`kition-asset:${HASH.toUpperCase()}`)).toBe(HASH)
    expect(assetHashOf('kition-asset:abc')).toBeNull()
    expect(assetHashOf('https://example.com/a.png')).toBeNull()
  })

  it('keeps bytes through the host and reads them back once per page', async () => {
    const served = host()
    expect(hostKeepsAssets(served)).toBe(true)
    expect(await putAsset(served, new Uint8Array([1, 2]), 'image/png', 'a.png')).toBe(`kition-asset:${HASH}`)
    expect(await putAssetRef(served, new Uint8Array([1, 2]), 'image/png', 'a.png')).toEqual({ asset: `kition-asset:${HASH}`, mime: 'image/png', name: 'a.png', size: 2 })
    expect(await putAssetRef(host(false), new Uint8Array([1, 2]), 'image/png')).toBeNull()
    const first = await getAsset(served, `kition-asset:${HASH}`)
    await getAsset(served, `kition-asset:${HASH}`)
    expect(first?.mime).toBe('image/png')
    expect(served.service.mock.calls.filter(([name]) => name === 'asset.get')).toHaveLength(1)
  })

  it('answers null when the host keeps no assets', async () => {
    const plain = host(false)
    expect(await putAsset(plain, new Uint8Array([1]), 'image/png')).toBeNull()
    expect(await getAsset(plain, `kition-asset:${HASH}`)).toBeNull()
  })

  it('reads through a host that offers only asset.get, and keeps nothing there (UI-V4)', async () => {
    const reader = host()
    const only = { hasService: (name: string) => name === 'asset.get', service: reader.service } as never as Parameters<typeof putAsset>[0]
    expect(hostKeepsAssets(only)).toBe(false)
    expect((await getAsset(only, `kition-asset:${HASH}`))?.mime).toBe('image/png')
    expect(await putAsset(only, new Uint8Array([1]), 'image/png')).toBeNull()
    expect(reader.service.mock.calls.map(([name]) => name)).toEqual(['asset.get'])
  })

  it('inserts nothing through a host that offers only asset.put: a reference it cannot give back is not kept (K4)', async () => {
    const writer = host()
    const only = { hasService: (name: string) => name === 'asset.put', service: writer.service } as never as Parameters<typeof putAsset>[0]
    expect(hostKeepsAssets(only)).toBe(false)
    expect(await putAsset(only, new Uint8Array([1]), 'image/png')).toBeNull()
    expect(await putAssetRef(only, new Uint8Array([1]), 'image/png')).toBeNull()
    expect(writer.service).not.toHaveBeenCalled()
  })

  it('checks the services as the protocol does: put needs edit rights, get a well-formed hash', () => {
    expect(serviceAllowed('asset.put', { readOnly: true })).toBe(false)
    expect(serviceAllowed('asset.get', { readOnly: true })).toBe(true)
    expect(parseServiceParams({ service: 'asset.get', params: { hash: HASH, extra: 1 } })).toEqual({ service: 'asset.get', params: { hash: HASH } })
    expect(parseServiceParams({ service: 'asset.get', params: { hash: '../x' } })).toBeNull()
    expect(parseServiceParams({ service: 'asset.put', params: { bytes: new ArrayBuffer(1), mime: 'image/png' } })).not.toBeNull()
    expect(parseServiceParams({ service: 'asset.put', params: { bytes: 'x', mime: 'image/png' } })).toBeNull()
  })
})
