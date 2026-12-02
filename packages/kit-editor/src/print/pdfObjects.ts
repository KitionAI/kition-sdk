/**
 * Read the structural objects of a kit's generated print PDF by xref offset. Page content,
 * embedded fonts and pictures stay opaque. Incremental updates and compressed objects are
 * common even in freshly generated PDFs. No source PDF actions or content operators run here.
 */
export type PdfValue = string | PdfValue[] | PdfDict
export type PdfDict = Map<string, PdfValue>
const invalid = () => new Error('Invalid or unsupported print PDF')
const whitespace = /[\0\t\n\f\r ]/
const delimiter = /[\0\t\n\f\r ()<>[\]{}/%]/

export function binaryText(bytes: Uint8Array) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return text
}
export const binaryBytes = (s: string) => Uint8Array.from(s, char => char.charCodeAt(0))

class Reader {
  constructor(readonly text: string, public at = 0) {}
  skipWhitespaceAndComments() {
    while (this.at < this.text.length) {
      if (this.text[this.at] === '%') {
        while (this.at < this.text.length && !/[\r\n]/.test(this.text[this.at])) this.at++
      } else if (whitespace.test(this.text[this.at])) this.at++
      else break
    }
  }
  token(): string {
    this.skipWhitespaceAndComments()
    const start = this.at
    if (start >= this.text.length) throw invalid()
    const first = this.text[this.at++]
    if (first === '(') {
      let depth = 1
      while (depth && this.at < this.text.length) {
        const char = this.text[this.at++]
        if (char === '\\') this.at++
        else if (char === '(') depth++
        else if (char === ')') depth--
      }
      if (depth) throw invalid()
    } else if ((first === '<' || first === '>') && this.text[this.at] === first) {
      this.at++
    } else if (first === '<') {
      const end = this.text.indexOf('>', this.at)
      if (end < 0) throw invalid()
      this.at = end + 1
    } else if (first === '/' || !delimiter.test(first)) {
      while (this.at < this.text.length && !delimiter.test(this.text[this.at])) this.at++
    }
    return this.text.slice(start, this.at)
  }
  value(depth = 0): PdfValue {
    if (depth > 100) throw invalid()
    const token = this.token()
    if (token === '<<') {
      const dict: PdfDict = new Map()
      for (let key = this.token(); key !== '>>'; key = this.token()) {
        if (!key.startsWith('/')) throw invalid()
        dict.set(key, this.value(depth + 1))
      }
      return dict
    }
    if (token === '[') {
      const array = []
      this.skipWhitespaceAndComments()
      while (this.text[this.at] !== ']') {
        array.push(this.value(depth + 1))
        this.skipWhitespaceAndComments()
      }
      this.at++
      return array
    }
    if (/^\d+$/.test(token)) {
      const next = this.at
      this.skipWhitespaceAndComments()
      if (/\d/.test(this.text[this.at] ?? '')) {
        const generation = this.token()
        this.skipWhitespaceAndComments()
        if (/^\d+$/.test(generation) && this.text[this.at] === 'R') {
          this.at++
          return token + ' ' + generation + ' R'
        }
      }
      this.at = next
    }
    return token
  }
}
export function pdfText(value: PdfValue): string {
  if (value instanceof Map) return '<< ' + [...value].map(([key, val]) => key + ' ' + pdfText(val)).join(' ') + ' >>'
  if (Array.isArray(value)) return '[ ' + value.map(pdfText).join(' ') + ' ]'
  return value
}
export function dictionary(value?: PdfValue): PdfDict {
  if (!(value instanceof Map)) throw invalid()
  return value
}
function integer(value?: PdfValue) {
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw invalid()
  return Number(value)
}

type Resolve = (value?: PdfValue) => Promise<PdfValue | undefined>

async function streamData(reader: Reader, dict: PdfDict, resolve?: Resolve) {
  if (reader.token() !== 'stream') throw invalid()
  const eol = reader.text[reader.at] === '\r' && reader.text[reader.at + 1] === '\n' ? 2 : 1
  const start = reader.at + eol
  const lengthValue = dict.get('/Length')
  const length = integer(resolve ? await resolve(lengthValue) : lengthValue)
  if (start + length > reader.text.length) throw invalid()
  const raw = binaryBytes(reader.text.slice(start, start + length))
  const filter = resolve ? await resolve(dict.get('/Filter')) : dict.get('/Filter')
  if (!filter) return raw
  if ((Array.isArray(filter) ? filter.join() : filter) !== '/FlateDecode') throw invalid()
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await stream.read()
    if (done) break
    size += value.length
    if (size > 64 * 1024 * 1024) { await stream.cancel(); throw invalid() }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
  const params = dict.get('/DecodeParms')
  const options = Array.isArray(params) ? params[0] : params
  if (!(options instanceof Map) || integer(options.get('/Predictor') ?? '1') === 1) return bytes
  // Xref streams commonly use PNG prediction on one row of byte fields per entry.
  const columns = integer(options.get('/Columns') ?? '1')
  if (integer(options.get('/Predictor')) < 10 || !columns || size % (columns + 1) !== 0 ||
      integer(options.get('/Colors') ?? '1') !== 1 || integer(options.get('/BitsPerComponent') ?? '8') !== 8) throw invalid()
  const decoded = new Uint8Array(size / (columns + 1) * columns)
  let dest = 0
  for (let row = 0; row < size; row += columns + 1) {
    const filter = bytes[row]
    for (let col = 0; col < columns; col++, dest++) {
      const left = col ? decoded[dest - 1] : 0
      const up = row ? decoded[dest - columns] : 0
      const corner = col && row ? decoded[dest - columns - 1] : 0
      const p = left + up - corner
      const dl = Math.abs(p - left), du = Math.abs(p - up), dc = Math.abs(p - corner)
      const paeth = dl <= du && dl <= dc ? left : du <= dc ? up : corner
      const prediction = [0, left, up, Math.floor((left + up) / 2), paeth][filter]
      if (prediction === undefined) throw invalid()
      decoded[dest] = bytes[row + col + 1] + prediction
    }
  }
  return decoded
}

type Entry = { kind: number; offset: number; generation: number }
export async function printPdfObjects(bytes: Uint8Array) {
  const text = binaryText(bytes)
  const end = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text.slice(-1024))
  if (!end) throw invalid()
  const start = Number(end[1])
  const entries = new Map<number, Entry>()
  const visited = new Set<number>()
  const trailer: PdfDict = new Map()
  async function readIndex(at: number, supplemental = false) {
    if (visited.has(at) || at >= bytes.length) throw invalid()
    visited.add(at)
    const reader = new Reader(text, at)
    const first = reader.token()
    // A hybrid table can contain free placeholders for entries in its supplemental stream.
    // Combine the two before looking at earlier revisions, whose entries never take priority.
    const section = new Map<number, Entry>()
    let dict: PdfDict
    if (first === 'xref') {
      let key = reader.token()
      while (key !== 'trailer') {
        const base = integer(key), count = integer(reader.token())
        for (let i = 0; i < count; i++) {
          const offset = integer(reader.token()), generation = integer(reader.token()), flag = reader.token()
          section.set(base + i, { kind: flag === 'n' ? 1 : 0, offset, generation })
        }
        key = reader.token()
      }
      dict = dictionary(reader.value())
    } else {
      reader.token()
      if (reader.token() !== 'obj') throw invalid()
      dict = dictionary(reader.value())
      const widths = dict.get('/W'), ranges = dict.get('/Index') ?? ['0', dict.get('/Size')!]
      if (dict.get('/Type') !== '/XRef' || !Array.isArray(widths) || widths.length !== 3 || !Array.isArray(ranges) || ranges.length % 2) throw invalid()
      const sizes = widths.map(integer)
      if (!sizes.some(Boolean) || sizes.some(w => w > 8)) throw invalid()
      const data = await streamData(reader, dict)
      let cursor = 0
      const field = (width: number, fallback = 0) => {
        if (!width) return fallback
        if (cursor + width > data.length) throw invalid()
        let n = 0
        for (let i = 0; i < width; i++) n = n * 256 + data[cursor++]
        return n
      }
      for (let r = 0; r < ranges.length; r += 2) {
        const base = integer(ranges[r]), count = integer(ranges[r + 1])
        for (let i = 0; i < count; i++) {
          const entry = { kind: field(sizes[0], 1), offset: field(sizes[1]), generation: field(sizes[2]) }
          section.set(base + i, entry)
        }
      }
    }
    for (const [key, value] of dict) if (!trailer.has(key)) trailer.set(key, value)
    if (!supplemental && dict.has('/XRefStm')) await readIndex(integer(dict.get('/XRefStm')), true)
    for (const [id, entry] of section) if (!entries.has(id)) entries.set(id, entry)
    if (!supplemental && dict.has('/Prev') && !visited.has(integer(dict.get('/Prev')))) await readIndex(integer(dict.get('/Prev')))
  }
  await readIndex(start)
  if (trailer.has('/Encrypt')) throw invalid()
  const streams = new Map<number, { text: string; offsets: Map<number, number> }>()
  const loading = new Set<number>()
  function objectAt(id: number, generation: number) {
    const entry = entries.get(id)
    if (entry?.kind !== 1 || entry.generation !== generation) throw invalid()
    const reader = new Reader(text, entry.offset)
    if (integer(reader.token()) !== id || integer(reader.token()) !== generation || reader.token() !== 'obj') throw invalid()
    return reader
  }
  async function resolve(value?: PdfValue): Promise<PdfValue | undefined> {
    if (typeof value !== 'string' || !/^\d+ \d+ R$/.test(value)) return value
    const [id, gen] = value.split(' ').map(Number)
    const entry = entries.get(id)
    if (entry?.kind !== 2) return objectAt(id, gen).value()
    let objects = streams.get(entry.offset)
    if (!objects) {
      if (loading.has(entry.offset)) throw invalid()
      loading.add(entry.offset)
      const reader = objectAt(entry.offset, 0)
      const header = dictionary(reader.value())
      const count = integer(header.get('/N'))
      const first = integer(header.get('/First'))
      const contents = binaryText(await streamData(reader, header, resolve))
      const index = new Reader(contents)
      const offsets = new Map<number, number>()
      for (let i = 0; i < count; i++) {
        const number = integer(index.token())
        offsets.set(number, first + integer(index.token()))
      }
      objects = { text: contents, offsets }
      streams.set(entry.offset, objects)
      loading.delete(entry.offset)
    }
    const at = objects.offsets.get(id)
    if (at === undefined || gen !== 0) throw invalid()
    return new Reader(objects.text, at).value()
  }
  return { resolve, trailer, size: integer(trailer.get('/Size')), start }
}
