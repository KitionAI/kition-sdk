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

  /** A host whose files are as large as `sizes` says, by the digit their hash is made of. */
  function sized(sizes: Record<string, number>) {
    const asked: string[] = []
    const service = async (_name: string, { hash }: { hash: string }) => {
      asked.push(hash[0]!)
      const size = sizes[hash[0]!]
      return { asset: size === undefined ? null : { bytes: new ArrayBuffer(size), mime: 'audio/wav' } }
    }
    const from = { hasService: () => true, service } as never as Parameters<typeof getAsset>[0]
    return { asked, get: (digit: string) => getAsset(from, `kition-asset:${digit.repeat(64)}`) }
  }
  const MIB = 1024 * 1024

  it('does not keep a large file it has read: it is read again, and calls at once share one read', async () => {
    const { asked, get } = sized({ 1: 33 * MIB, 2: 2 })
    const [one, other] = await Promise.all([get('1'), get('1')])
    expect(one!.bytes.byteLength).toBe(33 * MIB)
    // Compared here: a failure would print all the bytes.
    expect(other!.bytes === one!.bytes).toBe(true)
    expect(asked).toEqual(['1'])
    await get('2')
    const again = await get('1')
    expect(again!.bytes === one!.bytes).toBe(false)
    expect(asked).toEqual(['1', '2', '1'])
    // It pushed no small one out.
    await get('2')
    expect(asked).toEqual(['1', '2', '1'])
  })

  it('keeps the small files read last, 32 MiB in all, and asks again for one it did not find', async () => {
    const { asked, get } = sized({ 1: 12 * MIB, 2: 12 * MIB, 3: 12 * MIB })
    for (const digit of ['1', '2', '1']) await get(digit)
    expect(asked).toEqual(['1', '2'])
    // The third is one too many: the one that was not asked for longest goes.
    for (const digit of ['3', '1', '3']) await get(digit)
    expect(asked).toEqual(['1', '2', '3'])
    await get('2')
    expect(asked).toEqual(['1', '2', '3', '2'])
    expect([await get('4'), await get('4')]).toEqual([null, null])
    expect(asked.slice(4)).toEqual(['4', '4'])
  })

  it('reads a file again whose bytes a caller gave away', async () => {
    const { asked, get } = sized({ 1: 8 })
    const first = await get('1')
    structuredClone(first!.bytes, { transfer: [first!.bytes] })
    expect((await get('1'))!.bytes.byteLength).toBe(8)
    expect(asked).toEqual(['1', '1'])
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
