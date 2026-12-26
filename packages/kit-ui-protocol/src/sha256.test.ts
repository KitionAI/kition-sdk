import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sha256Hex } from './index'

const ascii = (text: string) => new TextEncoder().encode(text)
const other = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('sha256Hex', () => {
  afterEach(() => vi.unstubAllGlobals())

  describe.each([
    ['with Web Crypto', false],
    ['on a page without HTTPS, which has no crypto.subtle', true],
  ])('%s', (_, bare) => {
    const hash = (bytes: Uint8Array) => {
      if (bare) vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
      return sha256Hex(bytes)
    }

    it('answers the published values', async () => {
      expect(await hash(ascii(''))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
      expect(await hash(ascii('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
      expect(await hash(ascii('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1')
      expect(await hash(ascii('a'.repeat(1_000_000)))).toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0')
    })

    it('answers every length around a block, and a view into a larger buffer', async () => {
      const bytes = Uint8Array.from({ length: 400 }, (_, i) => (i * 167 + 13) & 255)
      for (let length = 0; length <= 130; length += 1) expect(await hash(bytes.subarray(7, 7 + length))).toBe(other(bytes.subarray(7, 7 + length)))
    })
  })
})
