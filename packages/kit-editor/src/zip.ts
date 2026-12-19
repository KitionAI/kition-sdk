/**
 * The little of ZIP a page needs for templates (`KitTemplates 1.0` section 4.1): reading a
 * package's entries, inflating a container's compressed entries to scan them for attachment
 * references (TA1), and writing a package with its entries stored (TA9). Reading keeps the bounds of
 * every archive the SDK reads (section 11): at most 100 000 entries, 2 GiB an entry, 4 GiB in all;
 * an entry is found only by its exact name, so a name that climbs is never reached.
 */

export const ZIP_MAX_ENTRIES = 100_000
export const ZIP_MAX_ENTRY = 2 * 1024 ** 3
export const ZIP_MAX_TOTAL = 4 * 1024 ** 3

/** Whether `bytes` start with a ZIP local file header. */
export function looksLikeZip(bytes: Uint8Array) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
}

/** An entry of a ZIP's central directory. */
export type ZipEntry = { name: string; method: number; compressedSize: number; size: number; offset: number; encrypted: boolean }

/** A ZIP's central directory, and its entries read one by one within the bounds. */
export type ZipReader = {
  entries: ZipEntry[]
  /** The entry's bytes, or `null` when there is none of that name; throws when it is damaged or over `limit`. */
  read: (name: string, limit?: number) => Promise<Uint8Array | null>
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

/**
 * The ZIP `bytes` hold, or `null` when they are no ZIP whose central directory reads (a file that
 * merely starts like one). More than 100 000 entries throws.
 */
export function openZip(bytes: Uint8Array): ZipReader | null {
  if (!looksLikeZip(bytes) || bytes.length < 22) return null
  const data = view(bytes)
  // The end of central directory record, within the last 64 KiB and its own 22 bytes.
  let end = -1
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at -= 1) {
    if (data.getUint32(at, true) === 0x06054b50) {
      end = at
      break
    }
  }
  if (end < 0) return null
  const count = data.getUint16(end + 10, true)
  const directory = data.getUint32(end + 16, true)
  if (count > ZIP_MAX_ENTRIES) throw new Error(`the package has more than ${ZIP_MAX_ENTRIES} entries`)
  const decoder = new TextDecoder()
  const entries: ZipEntry[] = []
  let at = directory
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > bytes.length || data.getUint32(at, true) !== 0x02014b50) return null
    const flags = data.getUint16(at + 8, true)
    const nameLength = data.getUint16(at + 28, true)
    const extraLength = data.getUint16(at + 30, true)
    const commentLength = data.getUint16(at + 32, true)
    if (at + 46 + nameLength > bytes.length) return null
    entries.push({
      name: decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)),
      method: data.getUint16(at + 10, true),
      compressedSize: data.getUint32(at + 20, true),
      size: data.getUint32(at + 24, true),
      offset: data.getUint32(at + 42, true),
      encrypted: (flags & 1) === 1,
    })
    at += 46 + nameLength + extraLength + commentLength
  }
  let total = 0
  const read = async (name: string, limit = ZIP_MAX_ENTRY) => {
    const entry = entries.find((candidate) => candidate.name === name)
    if (!entry) return null
    const content = await entryBytes(bytes, entry, Math.min(limit, ZIP_MAX_ENTRY))
    total += content.length
    if (total > ZIP_MAX_TOTAL) throw new Error('the package unpacks to more than its limit')
    return content
  }
  return { entries, read }
}

/** One entry's bytes, inflated when it is compressed. */
export async function entryBytes(bytes: Uint8Array, entry: ZipEntry, limit = ZIP_MAX_ENTRY): Promise<Uint8Array> {
  const data = view(bytes)
  if (entry.encrypted) throw new Error(`the package's ${entry.name} is encrypted`)
  if (entry.size > limit) throw new Error(`the package's ${entry.name} is too large`)
  const at = entry.offset
  if (at + 30 > bytes.length || data.getUint32(at, true) !== 0x04034b50) throw new Error(`the package's ${entry.name} does not read`)
  const start = at + 30 + data.getUint16(at + 26, true) + data.getUint16(at + 28, true)
  const raw = bytes.subarray(start, start + entry.compressedSize)
  if (raw.length !== entry.compressedSize) throw new Error(`the package's ${entry.name} is cut short`)
  if (entry.method === 0) return raw
  if (entry.method !== 8) throw new Error(`the package's ${entry.name} is compressed in a way this reader does not read`)
  return inflate(raw, limit, entry.name)
}

async function inflate(raw: Uint8Array, limit: number, name: string): Promise<Uint8Array> {
  const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const parts: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > limit) {
        await reader.cancel()
        throw new Error(`the package's ${name} is too large`)
      }
      parts.push(value)
    }
  } catch (error) {
    if (error instanceof Error && error.message.endsWith('too large')) throw error
    throw new Error(`the package's ${name} does not read`)
  }
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

/** The CRC-32 of `bytes`, as ZIP records it. */
export function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff
  for (let index = 0; index < bytes.length; index += 1) crc = CRC_TABLE[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * A ZIP of `files` in order, every entry stored (not compressed), with a fixed time so the same
 * files give the same bytes. Each file is under 4 GiB.
 */
export function writeZip(files: Array<{ name: string; bytes: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder()
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  // 1980-01-01 00:00, the earliest time ZIP holds.
  const time = 0
  const date = (0 << 9) | (1 << 5) | 1
  for (const file of files) {
    const name = encoder.encode(file.name)
    const crc = crc32(file.bytes)
    const local = new Uint8Array(30 + name.length)
    const l = view(local)
    l.setUint32(0, 0x04034b50, true)
    l.setUint16(4, 20, true)
    l.setUint16(6, 0x0800, true)
    l.setUint16(8, 0, true)
    l.setUint16(10, time, true)
    l.setUint16(12, date, true)
    l.setUint32(14, crc, true)
    l.setUint32(18, file.bytes.length, true)
    l.setUint32(22, file.bytes.length, true)
    l.setUint16(26, name.length, true)
    local.set(name, 30)
    const central = new Uint8Array(46 + name.length)
    const c = view(central)
    c.setUint32(0, 0x02014b50, true)
    c.setUint16(4, 20, true)
    c.setUint16(6, 20, true)
    c.setUint16(8, 0x0800, true)
    c.setUint16(10, 0, true)
    c.setUint16(12, time, true)
    c.setUint16(14, date, true)
    c.setUint32(16, crc, true)
    c.setUint32(20, file.bytes.length, true)
    c.setUint32(24, file.bytes.length, true)
    c.setUint16(28, name.length, true)
    c.setUint32(42, offset, true)
    central.set(name, 46)
    locals.push(local, file.bytes)
    centrals.push(central)
    offset += local.length + file.bytes.length
  }
  const directorySize = centrals.reduce((sum, part) => sum + part.length, 0)
  const end = new Uint8Array(22)
  const e = view(end)
  e.setUint32(0, 0x06054b50, true)
  e.setUint16(8, files.length, true)
  e.setUint16(10, files.length, true)
  e.setUint32(12, directorySize, true)
  e.setUint32(16, offset, true)
  const out = new Uint8Array(offset + directorySize + end.length)
  let at = 0
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at)
    at += part.length
  }
  return out
}
