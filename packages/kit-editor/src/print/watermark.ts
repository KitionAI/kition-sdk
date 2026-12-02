import { watermarkTile } from '../watermarkTile'
import { binaryBytes, dictionary, pdfText, printPdfObjects, type PdfDict, type PdfValue } from './pdfObjects'

/** A stencil for the one repeating tile. The browser's font fallback also covers Unicode names. */
function printTile(text: string) {
  const { lines, width, height, angle, fontSize, lineHeight } = watermarkTile(text)
  const canvas = document.createElement('canvas')
  canvas.width = width * 2
  canvas.height = height * 2
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not draw the print watermark')
  context.scale(2, 2)
  context.translate(width / 2, height / 2)
  context.rotate(angle * Math.PI / 180)
  context.textAlign = 'center'
  context.font = fontSize + 'px sans-serif'
  lines.forEach((line, i) => context.fillText(line, 0, (i - (lines.length - 1) / 2) * lineHeight))
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  // The width is a multiple of eight, so every mask row ends at a byte boundary.
  const mask = new Uint8Array(canvas.width * canvas.height / 8)
  for (let pixel = 0; pixel < mask.length * 8; pixel++) {
    if (data[pixel * 4 + 3] >= 96) mask[pixel >> 3] |= 128 >> (pixel % 8)
  }
  const hex = Array.from(mask, byte => byte.toString(16).padStart(2, '0')).join('')
  // CSS pixels to points at the default 96 dpi.
  const w = width * 0.75, h = height * 0.75
  const drawing = 'q /Fade gs 0 g ' + w + ' 0 0 ' + h + ' 0 0 cm\n' +
    'BI /W ' + canvas.width + ' /H ' + canvas.height + ' /IM true /BPC 1 /D [1 0] /F /AHx ID\n' + hex + '>\nEI Q'
  return pdfStream(drawing, '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 ' + w + ' ' + h +
    '] /XStep ' + w + ' /YStep ' + h + ' /Resources << /ExtGState << /Fade << /ca 0.17 >> >> >>')
}

function pdfStream(content: string, attributes = '') {
  return '<< ' + attributes + ' /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream'
}

/**
 * Add a content stream above each page of the print job in an incremental PDF update. Original
 * pages, fonts, sizes, crop boxes and print options survive. Leave the saved document untouched.
 */
export async function watermarkPrintPdf(bytes: Uint8Array, text: string) {
  const { resolve, trailer, start, size } = await printPdfObjects(bytes)
  let nextId = size
  const additions: string[] = ['\n']
  let position = bytes.length + 1
  const offsets: Array<{ id: number; generation: number; offset: number }> = []
  const append = (ref: string, body: string) => {
    const [id, generation] = ref.split(' ').map(Number)
    offsets.push({ id, generation, offset: position })
    const entry = id + ' ' + generation + ' obj\n' + body + '\nendobj\n'
    additions.push(entry)
    position += entry.length
  }
  const add = (body: string) => {
    const ref = nextId++ + ' 0 R'
    append(ref, body)
    return ref
  }
  const pattern = add(printTile(text))
  const save = add(pdfStream('q'))
  const visited = new Set<string>()
  async function pages(ref: PdfValue | undefined, inheritedResources?: PdfValue, inheritedBox?: PdfValue) {
    if (typeof ref !== 'string' || !/^\d+ \d+ R$/.test(ref) || visited.has(ref)) throw new Error('Invalid print PDF page tree')
    visited.add(ref)
    const page = dictionary(await resolve(ref))
    const resources = page.get('/Resources') ?? inheritedResources
    const box = page.get('/MediaBox') ?? inheritedBox
    if (page.get('/Type') === '/Pages') {
      const kids = await resolve(page.get('/Kids'))
      if (!Array.isArray(kids)) throw new Error('Missing print PDF pages')
      for (const child of kids) await pages(child, resources, box)
      return
    }
    if (page.get('/Type') !== '/Page') throw new Error('Invalid print PDF page')
    const bounds = await resolve(box)
    if (!Array.isArray(bounds) || bounds.length !== 4) throw new Error('Missing print PDF page bounds')
    const [x0, y0, x1, y1] = await Promise.all(bounds.map(async item => Number(await resolve(item))))
    if (![x0, x1, y0, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) throw new Error('Invalid print PDF page bounds')
    const own: PdfDict = new Map(resources ? dictionary(await resolve(resources)) : [])
    const patterns: PdfDict = new Map(own.has('/Pattern') ? dictionary(await resolve(own.get('/Pattern'))) : [])
    let name = '/KitionWatermark'
    while (patterns.has(name)) name += '_'
    patterns.set(name, pattern)
    own.set('/Pattern', patterns)
    page.set('/Resources', own)
    const old = page.get('/Contents')
    const contents = await resolve(old)
    const original = Array.isArray(contents) ? contents : old && old !== 'null' ? [old] : []
    const stamp = add(pdfStream('Q q /Pattern cs ' + name + ' scn ' + [x0, y0, x1 - x0, y1 - y0].join(' ') + ' re f Q'))
    page.set('/Contents', [save, ...original, stamp])
    append(ref, pdfText(page))
  }
  const root = dictionary(await resolve(trailer.get('/Root')))
  await pages(root.get('/Pages'))
  const xref = position
  additions.push('xref\n')
  for (const { id, generation, offset } of offsets.sort((a, b) => a.id - b.id)) {
    additions.push(id + ' 1\n' + String(offset).padStart(10, '0') + ' ' + String(generation).padStart(5, '0') + ' n \n')
  }
  const updated: PdfDict = new Map([['/Size', String(nextId)], ['/Root', trailer.get('/Root')!], ['/Prev', String(start)]])
  for (const key of ['/ID', '/Info']) if (trailer.has(key)) updated.set(key, trailer.get(key)!)
  additions.push('trailer\n', pdfText(updated), '\nstartxref\n', String(xref), '\n%%EOF\n')
  const tail = binaryBytes(additions.join(''))
  const result = new Uint8Array(bytes.length + tail.length)
  result.set(bytes)
  result.set(tail, bytes.length)
  return result
}
