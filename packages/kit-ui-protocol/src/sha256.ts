/**
 * SHA-256, the name of a file's content in the protocol (`comments.file.sha256`, an attachment's
 * hash, a template package's objects). A browser has Web Crypto's (`crypto.subtle`) only on a page
 * served over HTTPS or from the machine itself; a page of a network address without HTTPS computes
 * it here, slower and with the same answer.
 */

/** The first `count` primes. */
const primes = (count: number) => {
  const found: number[] = []
  for (let candidate = 2; found.length < count; candidate += 1) if (found.every((prime) => candidate % prime)) found.push(candidate)
  return found
}
const fraction = (root: number) => ((root - Math.floor(root)) * 2 ** 32) | 0

/** The first 32 bits of the fractional parts of the cube roots of the first 64 primes (FIPS 180-4). */
const ROUND = /* @__PURE__ */ Int32Array.from(/* @__PURE__ */ primes(64), (prime) => fraction(Math.cbrt(prime)))
/** Those of the square roots of the first 8. */
const START = /* @__PURE__ */ Int32Array.from(/* @__PURE__ */ primes(8), (prime) => fraction(Math.sqrt(prime)))

/** One 64-byte block of `data` at `at`, taken into `state`. */
function block(state: Int32Array, words: Int32Array, data: Uint8Array, at: number) {
  for (let i = 0; i < 16; i += 1, at += 4) words[i] = (data[at]! << 24) | (data[at + 1]! << 16) | (data[at + 2]! << 8) | data[at + 3]!
  for (let i = 16; i < 64; i += 1) {
    const x = words[i - 15]!
    const y = words[i - 2]!
    const low = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)
    const high = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)
    words[i] = (words[i - 16]! + low + words[i - 7]! + high) | 0
  }
  let a = state[0]!
  let b = state[1]!
  let c = state[2]!
  let d = state[3]!
  let e = state[4]!
  let f = state[5]!
  let g = state[6]!
  let h = state[7]!
  for (let i = 0; i < 64; i += 1) {
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
    const one = (h + s1 + ((e & f) ^ (~e & g)) + ROUND[i]! + words[i]!) | 0
    const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
    const two = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0
    h = g
    g = f
    f = e
    e = (d + one) | 0
    d = c
    c = b
    b = a
    a = (one + two) | 0
  }
  ;[a, b, c, d, e, f, g, h].forEach((word, i) => void (state[i] = (state[i]! + word) | 0))
}

function digest(data: Uint8Array): Uint8Array {
  const state = START.slice()
  const words = new Int32Array(64)
  const whole = data.length - (data.length % 64)
  for (let at = 0; at < whole; at += 64) block(state, words, data, at)
  // The rest, a 1 bit, zeros, and the length in bits.
  const rest = data.length - whole
  const end = new Uint8Array(rest < 56 ? 64 : 128)
  end.set(data.subarray(whole))
  end[rest] = 0x80
  const view = new DataView(end.buffer)
  view.setUint32(end.length - 8, Math.floor(data.length / 2 ** 29))
  view.setUint32(end.length - 4, (data.length << 3) >>> 0)
  for (let at = 0; at < end.length; at += 64) block(state, words, end, at)
  const out = new DataView(new ArrayBuffer(32))
  state.forEach((word, i) => out.setInt32(i * 4, word))
  return new Uint8Array(out.buffer)
}

/**
 * The lowercase hex SHA-256 of `bytes`. Web Crypto takes the view itself: the browser copies what
 * it hashes, and a copy of our own would be the file once more.
 */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle as SubtleCrypto | undefined
  const hash = subtle ? new Uint8Array(await subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)) : digest(bytes)
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
