// @vitest-environment node
// New documents from templates in the page (KitTemplates 1.0 sections 3 to 5, UI-V8, UI-V9): a
// package unpacked (TA6, TA7), the engine's instantiateFormat run with `now` (TF2), attachments put
// with asset.put (TA1 to TA4), the result opened as a new, unsaved document (TH5, FA19), and a
// document saved as a template packed with its attachments (TA9, TH7).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KitRpcError, type KitHostService } from '@kition/kit-ui-protocol'
import {
  documentAssetHashes,
  heldAssetHashes,
  holdNewDialog,
  instantiateTemplate,
  KitTemplateError,
  newDocumentFlow,
  openTemplate,
  packTemplate,
  relinkTextAssets,
  saveAsTemplate,
  templateAssetStore,
  sha256Hex,
  templateGestureAllowed,
  unpackTemplatePackage,
  type KitManifestFormat,
  type KitTemplateEngine,
} from './templates'
import { crc32, openZip, writeZip } from './zip'

const encoder = new TextEncoder()
const text = (value: string) => encoder.encode(value)
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
const json = (value: unknown) => text(JSON.stringify(value))

const FORMATS: KitManifestFormat[] = [
  { id: 'kdoc', extensions: ['kdoc'], role: 'edit', mime: 'application/x-kdoc' },
  { id: 'kdot', extensions: ['kdot'], role: 'edit', instantiatesAs: 'kdoc' },
  { id: 'md', extensions: ['md'], role: 'edit', mime: 'text/markdown' },
]

/** An engine that writes `instantiatesAs` (or the format given) and marks the bytes it was given. */
function engine(options: { lossy?: Array<{ code: string; detail: string }>; answer?: string; throws?: { reason: string } } = {}) {
  const calls: Array<{ format: string; params: Record<string, unknown> }> = []
  const instantiate: KitTemplateEngine = {
    // These files embed no KDM state: the fork is the same bytes.
    forkFile: (bytes) => bytes,
    instantiateFormat: (bytes, format, params) => {
      const parsed = JSON.parse(params) as Record<string, unknown>
      calls.push({ format, params: parsed })
      if (options.throws) throw Object.assign(new Error('instantiateFormat: no'), options.throws)
      return { bytes: new Uint8Array([...bytes, ...text('|new')]), report: JSON.stringify({ format: options.answer ?? parsed.instantiatesAs ?? format, lossy: options.lossy ?? [] }) }
    },
  }
  return { engine: instantiate, calls }
}

const objectBytes = text('a picture')

async function hashOf(bytes: Uint8Array) {
  return sha256Hex(bytes)
}

async function packageOf(files: Record<string, Uint8Array>) {
  return writeZip(Object.entries(files).map(([name, bytes]) => ({ name, bytes })))
}

/** A ZIP of one entry compressed with deflate (the form a `.docx`'s parts take). */
async function deflatedZip(name: string, content: Uint8Array) {
  const compressed = new Uint8Array(await new Response(new Blob([content as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
  const stored = writeZip([{ name, bytes: compressed }])
  const view = new DataView(stored.buffer)
  // Turn the stored entry into a deflated one: method 8, the uncompressed size and CRC.
  view.setUint16(8, 8, true)
  view.setUint32(14, crc32(content), true)
  view.setUint32(22, content.length, true)
  const central = 30 + name.length + compressed.length
  view.setUint16(central + 10, 8, true)
  view.setUint32(central + 16, crc32(content), true)
  view.setUint32(central + 24, content.length, true)
  return stored
}

function comments(role: 'home' | 'mirror') {
  return json({ format: 'kition-comments/1', role, file: { sha256: '0'.repeat(64) }, threads: [{ id: 't1', anchor: { ids: ['p1'] }, resolved: false, comments: [{ id: 'c1', author: 'u1', body: 'From the author' }] }] })
}

describe('zip', () => {
  it('writes stored entries that read back, and inflates a deflated one', async () => {
    const zip = openZip(writeZip([{ name: 'a.txt', bytes: text('one') }, { name: 'b/c.bin', bytes: new Uint8Array([1, 2, 3]) }]))!
    expect(zip.entries.map((entry) => entry.name)).toEqual(['a.txt', 'b/c.bin'])
    expect(decode((await zip.read('a.txt'))!)).toBe('one')
    expect(await zip.read('../a.txt')).toBeNull()
    const deflated = openZip(await deflatedZip('word/document.xml', text('hello hello hello')))!
    expect(decode((await deflated.read('word/document.xml'))!)).toBe('hello hello hello')
    await expect(deflated.read('word/document.xml', 4)).rejects.toThrow(/too large/)
  })
})

describe('instantiating a template in the page (section 3)', () => {
  it('writes a template format as its document format, with now, the comments dropped by default, and the new name', async () => {
    const { engine: kit, calls } = engine({ lossy: [{ code: 'macros_dropped', detail: 'The macros were left out.' }] })
    const result = await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: kit, name: 'Letter.KDOT', bytes: text('template'), now: '2026-12-19T09:30:00Z' })
    expect(calls).toEqual([{ format: 'kdot', params: { instantiatesAs: 'kdoc', now: '2026-12-19T09:30:00Z', properties: {}, comments: 'drop' } }])
    expect(result).toMatchObject({ name: 'Letter.kdoc', format: 'kdoc', lossy: [{ code: 'macros_dropped', detail: 'The macros were left out.' }], assets: { copied: [], missing: [] }, comments: null })
    expect(decode(result.bytes)).toBe('template|new')
    // A format without instantiatesAs instantiates as itself; `now` defaults to the clock, to the second.
    await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: kit, name: 'Note.md', bytes: text('# x') })
    expect(calls[1]).toMatchObject({ format: 'md', params: { comments: 'drop' } })
    expect(calls[1]!.params.now).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    expect(calls[1]!.params).not.toHaveProperty('instantiatesAs')
  })

  it('refuses a file of no format of the kit as template-unsupported, and passes the engine\'s reasons on', async () => {
    const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => (error instanceof KitTemplateError ? error.reason : String(error)))
    expect(await refusal(instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: engine().engine, name: 'a.pdf', bytes: text('x') }))).toBe('template-unsupported')
    expect(await refusal(instantiateTemplate({ kit: 'kit.doc', formats: [{ id: 'kdot', extensions: ['kdot'], instantiatesAs: 'gone' }], engine: engine().engine, name: 'a.kdot', bytes: text('x') }))).toBe('template-unsupported')
    expect(await refusal(instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: engine({ throws: { reason: 'template_invalid' } }).engine, name: 'a.kdoc', bytes: text('x') }))).toBe('template-invalid')
    expect(await refusal(instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: engine({ throws: { reason: 'template_unsupported' } }).engine, name: 'a.kdoc', bytes: text('x') }))).toBe('template-unsupported')
    // The engine answering another format is the kit's mistake: no template reason.
    expect(await refusal(instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: engine({ answer: 'md' }).engine, name: 'a.kdot', bytes: text('x') }))).toMatch(/answered the format "md"/)
  })

  it('unpacks a package: puts the objects the new document refers to, skips a damaged one, reports what is missing (TA2, TA4, TA7)', async () => {
    const good = await hashOf(objectBytes)
    const damaged = await hashOf(text('the real bytes'))
    const absent = 'f'.repeat(64)
    const elsewhere = 'e'.repeat(64)
    const document = text(`body kition-asset:${good} kition-asset:${damaged.toUpperCase()} kition-asset:${absent} kition-asset:${elsewhere} kition-asset:${'1'.repeat(65)}`)
    const bytes = await packageOf({
      'kition.json': json({ format: 'kition-package/2', kit: 'kit.doc', document: 'document/Report.kdot' }),
      'document/Report.kdot': document,
      [`objects/sha256/${good}`]: objectBytes,
      [`objects/sha256/${good}.json`]: json({ mime: 'Image/PNG', size: objectBytes.length }),
      [`objects/sha256/${damaged}`]: text('other bytes'),
      'history/1.json': text('never read'),
      'comments.json': comments('home'),
    })
    const put: Array<{ mime: string; size: number }> = []
    const result = await instantiateTemplate({
      kit: 'kit.doc',
      formats: FORMATS,
      engine: engine().engine,
      name: 'Report.kdot',
      bytes,
      putAsset: async (data, mime) => (put.push({ mime, size: data.length }), hashOf(data)),
      hasAsset: async (hash) => hash === elsewhere,
    })
    expect(put).toEqual([{ mime: 'image/png', size: objectBytes.length }])
    expect(result.assets).toEqual({
      copied: [{ asset: `kition-asset:${good}`, mime: 'image/png', size: objectBytes.length }],
      missing: [
        { asset: `kition-asset:${damaged}`, mime: 'application/octet-stream' },
        { asset: `kition-asset:${absent}`, mime: 'application/octet-stream' },
      ].sort((a, b) => a.asset.localeCompare(b.asset)),
    })
    expect(result.name).toBe('Report.kdoc')
    // The new document is the plain document: the page put the objects, so there is nothing to pack.
    expect(decode(result.bytes).endsWith('|new')).toBe(true)
    expect(result.comments).toBeNull()
  })

  it('skips an object the storage already holds: not put again, not listed as copied, not missing (TA2)', async () => {
    const held = await hashOf(objectBytes)
    const fresh = await hashOf(text('another picture'))
    const bytes = await packageOf({
      'kition.json': json({ format: 'kition-package/2', kit: 'kit.doc', document: 'document/Report.kdot' }),
      'document/Report.kdot': text(`kition-asset:${held} kition-asset:${fresh}`),
      [`objects/sha256/${held}`]: objectBytes,
      [`objects/sha256/${fresh}`]: text('another picture'),
    })
    const put: string[] = []
    const result = await instantiateTemplate({
      kit: 'kit.doc',
      formats: FORMATS,
      engine: engine().engine,
      name: 'Report.kdot',
      bytes,
      putAsset: async (data) => {
        const hash = await hashOf(data)
        put.push(hash)
        return hash
      },
      hasAsset: async (hash) => hash === held,
    })
    expect(put).toEqual([fresh])
    expect(result.assets.copied.map((ref) => ref.asset)).toEqual([`kition-asset:${fresh}`])
    expect(result.assets.missing).toEqual([])
  })

  it('skips an object only when the storage is known to hold it: without asset.get, or when it fails, every object is put and listed as kept (TA2)', async () => {
    const one = await hashOf(objectBytes)
    const two = await hashOf(text('another picture'))
    const bytes = await packageOf({
      'kition.json': json({ format: 'kition-package/2', kit: 'kit.doc', document: 'document/Report.kdot' }),
      'document/Report.kdot': text(`kition-asset:${one} kition-asset:${two}`),
      [`objects/sha256/${one}`]: objectBytes,
      [`objects/sha256/${two}`]: text('another picture'),
    })
    const hostWith = (services: string[], answer: (service: string, params: unknown) => Promise<unknown>) => {
      const sent: string[] = []
      const host = { hasService: (service: string) => services.includes(service), service: async (service: string, params: unknown) => (sent.push(service), answer(service, params)) } as unknown as Parameters<typeof templateAssetStore>[0]
      return { host, sent }
    }
    // The host keeps `one` under its hash and answers another hash for `two`.
    const putAnswer = async (params: unknown) => {
      const hash = await hashOf(new Uint8Array((params as { bytes: ArrayBuffer }).bytes))
      return { hash: hash === one ? one : 'e'.repeat(64) }
    }
    const without = hostWith(['asset.put'], (_service, params) => putAnswer(params))
    const store = templateAssetStore(without.host)
    expect(store.hasAsset).toBeUndefined()
    const put = await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: engine().engine, name: 'Report.kdot', bytes, ...store })
    expect(without.sent).toEqual(['asset.put', 'asset.put'])
    expect(put.assets.copied.map((ref) => ref.asset)).toEqual([`kition-asset:${one}`])
    expect(put.assets.missing.map((ref) => ref.asset)).toEqual([`kition-asset:${two}`])

    // An asset.get that fails does not tell presence: the object is put, not skipped.
    const failing = hostWith(['asset.put', 'asset.get'], async (service, params) => {
      if (service === 'asset.get') throw new Error('the store is away')
      return putAnswer(params)
    })
    const unknown = await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: engine().engine, name: 'Report.kdot', bytes, ...templateAssetStore(failing.host) })
    expect(failing.sent.filter((service) => service === 'asset.put')).toHaveLength(2)
    expect(unknown.assets.copied.map((ref) => ref.asset)).toEqual([`kition-asset:${one}`])

    // Known present through asset.get: neither put nor listed.
    const present = hostWith(['asset.put', 'asset.get'], async (service, params) => (service === 'asset.get' ? { asset: (params as { hash: string }).hash === one ? { bytes: objectBytes.slice().buffer, mime: 'image/png' } : null } : putAnswer(params)))
    const skipped = await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: engine().engine, name: 'Report.kdot', bytes, ...templateAssetStore(present.host) })
    expect(present.sent.filter((service) => service === 'asset.get')).toHaveLength(2)
    expect(present.sent.filter((service) => service === 'asset.put')).toHaveLength(1)
    expect(skipped.assets.copied).toEqual([])
    expect(skipped.assets.missing.map((ref) => ref.asset)).toEqual([`kition-asset:${two}`])
  })

  it('leaves out an attachment the file carries inside itself: neither copied nor missing (TA1, TA2, D15)', async () => {
    const inside = await hashOf(objectBytes)
    const wrong = await hashOf(text('the real bytes'))
    const absent = 'f'.repeat(64)
    const content = text(`{"tile":"kition-asset:${inside}","other":"kition-asset:${wrong}","gone":"kition-asset:${absent}"}`)
    // A kit's own ZIP container with its attachment as `assets/<hash>`; one entry's bytes do not hash to its name.
    const bytes = writeZip([
      { name: 'content.json', bytes: content },
      { name: `assets/${inside}`, bytes: objectBytes },
      { name: `assets/${wrong}`, bytes: text('other bytes') },
    ])
    const unchanged: KitTemplateEngine = { forkFile: (file) => file, instantiateFormat: (file, format) => ({ bytes: file, report: JSON.stringify({ format, lossy: [] }) }) }
    const put: string[] = []
    const result = await instantiateTemplate({
      kit: 'kit.doc',
      formats: FORMATS,
      engine: unchanged,
      name: 'Tiles.kdoc',
      bytes,
      putAsset: async (data) => {
        const hash = await hashOf(data)
        put.push(hash)
        return hash
      },
      hasAsset: async () => false,
    })
    expect(put).toEqual([])
    expect(result.assets).toEqual({
      copied: [],
      missing: [
        { asset: `kition-asset:${wrong}`, mime: 'application/octet-stream' },
        { asset: `kition-asset:${absent}`, mime: 'application/octet-stream' },
      ].sort((a, b) => a.asset.localeCompare(b.asset)),
    })
    expect([...(await heldAssetHashes(bytes))]).toEqual([inside])
    expect([...(await heldAssetHashes(content))]).toEqual([])
  })

  it('holds an attachment only under assets/<hash> at the top of the archive (TA1, D15)', async () => {
    const hash = await hashOf(objectBytes)
    const content = text(`kition-asset:${hash}`)
    // The same bytes under the hash in another folder, or deeper, are no attachment the file holds.
    for (const name of [`media/${hash}`, `x/assets/${hash}`, hash]) {
      const bytes = writeZip([{ name: 'content.json', bytes: content }, { name, bytes: objectBytes }])
      expect([...(await heldAssetHashes(bytes))], name).toEqual([])
      const result = await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: { forkFile: (file) => file, instantiateFormat: (file, format) => ({ bytes: file, report: JSON.stringify({ format, lossy: [] }) }) }, name: 'Tiles.kdoc', bytes })
      expect(result.assets.missing.map((asset) => asset.asset), name).toEqual([`kition-asset:${hash}`])
    }
    expect([...(await heldAssetHashes(writeZip([{ name: `assets/${hash}`, bytes: objectBytes }])))]).toEqual([hash])
  })

  it('keeps a package\'s home comments part only with keep, bound to the new bytes; a mirror part is not carried (TI5)', async () => {
    const pack = (role: 'home' | 'mirror') => packageOf({ 'kition.json': json({ format: 'kition-package/2', kit: 'kit.doc', document: 'document/N.md' }), 'document/N.md': text('# n'), 'comments.json': comments(role) })
    const kept = await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: engine().engine, name: 'N.md', bytes: await pack('home'), comments: 'keep' })
    expect(kept.comments?.threads.map((thread) => thread.id)).toEqual(['t1'])
    expect(kept.comments?.file.sha256).toBe(await hashOf(kept.bytes))
    expect((await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: engine().engine, name: 'N.md', bytes: await pack('home') })).comments).toBeNull()
    expect((await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: engine().engine, name: 'N.md', bytes: await pack('mirror'), comments: 'keep' })).comments).toBeNull()
  })

  it('reads a text document\'s package, turning its relative links back into references (TA7)', async () => {
    const hash = await hashOf(objectBytes)
    const bytes = await packageOf({ 'kition.json': json({ format: 'kition-package/2', kit: 'kit.note', assets: 'assets/', document: 'Trip.md' }), 'Trip.md': text(`![a](assets/${hash}.png)`), [`assets/${hash}.png`]: objectBytes })
    const unpacked = await unpackTemplatePackage(bytes)
    expect(decode(unpacked!.document)).toBe(`![a](kition-asset:${hash})`)
    expect(unpacked!.objects.get(hash)).toEqual({ bytes: objectBytes, mime: 'image/png' })
  })

  it('turns every link of a text package back, also one whose entry is missing, and reports that one missing (TA4, TA7)', async () => {
    const hash = await hashOf(objectBytes)
    const absent = 'e'.repeat(64)
    const body = `![a](assets/${hash}.png) ![gone](assets/${absent}.jpg) <img src="assets/${absent}.webp"> x/assets/${absent}.png myassets/${absent}.png assets/${absent}. assets/${'E'.repeat(64)}.png`
    const bytes = await packageOf({ 'kition.json': json({ format: 'kition-package/2', kit: 'kit.note', assets: 'assets/', document: 'Trip.md' }), 'Trip.md': text(body), [`assets/${hash}.png`]: objectBytes })
    const unpacked = await unpackTemplatePackage(bytes)
    // A link inside another path, without an extension or with upper-case digits is no link.
    expect(decode(unpacked!.document)).toBe(`![a](kition-asset:${hash}) ![gone](kition-asset:${absent}) <img src="kition-asset:${absent}"> x/assets/${absent}.png myassets/${absent}.png assets/${absent}. assets/${'E'.repeat(64)}.png`)
    expect([...unpacked!.objects.keys()]).toEqual([hash])
    expect(decode(relinkTextAssets(text('assets/x.png')))).toBe('assets/x.png')
    const result = await instantiateTemplate({ kit: 'kit.note', formats: FORMATS, engine: engine().engine, name: 'Trip.md', bytes, putAsset: async (data) => hashOf(data) })
    expect(result.assets).toEqual({
      copied: [{ asset: `kition-asset:${hash}`, mime: 'image/png', size: objectBytes.length }],
      missing: [{ asset: `kition-asset:${absent}`, mime: 'application/octet-stream' }],
    })
  })

  it('refuses a kition-package/1 with a message naming the format read (P2)', async () => {
    const old = await packageOf({ 'kition.json': json({ format: 'kition-package/1', kit: 'kit.note', document: 'document/a.md' }), 'document/a.md': text('x') })
    const error = await unpackTemplatePackage(old).then(() => null, (thrown: KitTemplateError) => thrown)
    expect(error?.reason).toBe('template-invalid')
    expect(error?.message).toBe('the package\'s kition.json names the format "kition-package/1", not kition-package/2')
  })

  it('takes a ZIP without kition.json as a document, and refuses a package that claims to be one and is not (TA6)', async () => {
    expect(await unpackTemplatePackage(await packageOf({ '[Content_Types].xml': text('<Types/>') }))).toBeNull()
    expect(await unpackTemplatePackage(text('plain'))).toBeNull()
    const reason = (promise: Promise<unknown>) => promise.then(() => null, (error: KitTemplateError) => error.reason)
    expect(await reason(unpackTemplatePackage(await packageOf({ 'kition.json': text('{nope') })))).toBe('template-invalid')
    expect(await reason(unpackTemplatePackage(await packageOf({ 'kition.json': json({ format: 'kition-package/9', document: 'document/a.kdoc' }) })))).toBe('template-invalid')
    expect(await reason(unpackTemplatePackage(await packageOf({ 'kition.json': json({ format: 'kition-package/2', document: 'document/../a.kdoc' }) })))).toBe('template-invalid')
    expect(await reason(unpackTemplatePackage(await packageOf({ 'kition.json': json({ format: 'kition-package/2', document: 'document/a.kdoc' }) })))).toBe('template-invalid')
    // A comments part that does not read is checked only when it would be carried (keep).
    const badComments = await packageOf({ 'kition.json': json({ format: 'kition-package/2', document: 'document/a.kdoc' }), 'document/a.kdoc': text('x'), 'comments.json': text('[') })
    expect(await unpackTemplatePackage(badComments)).not.toBeNull()
    expect(await reason(unpackTemplatePackage(badComments, { comments: true }))).toBe('template-invalid')
    // Another kit's document is template-invalid; a package naming no kit is accepted.
    const other = await packageOf({ 'kition.json': json({ format: 'kition-package/2', kit: 'kit.sheet', document: 'document/a.kdoc' }), 'document/a.kdoc': text('x') })
    expect(await reason(instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine: engine().engine, name: 'a.kdoc', bytes: other }))).toBe('template-invalid')
  })

  it('finds references in a container\'s compressed entries (TA1)', async () => {
    const hash = 'a'.repeat(64)
    expect([...(await documentAssetHashes(await deflatedZip('content.xml', text(`<img src="kition-asset:${hash}"/>`))))]).toEqual([hash])
  })
})

/**
 * An engine whose `.kdoc` and `.kdot` files embed a KDM state as a first line `id:<internal id>`:
 * `forkFile` writes a new id there (as `KitDocument::fork_file` does through the shared Rust fork),
 * leaves other files alone, and refuses a damaged line; `instantiateFormat` records what it was given.
 */
function forkingEngine() {
  const steps: string[] = []
  const given: string[] = []
  let next = 0
  const engine: KitTemplateEngine = {
    forkFile: (bytes, format) => {
      steps.push(`fork ${format}`)
      const body = decode(bytes)
      if (format === 'md') return bytes
      if (!body.startsWith('id:')) throw new Error('the file\'s KDM state is damaged')
      next += 1
      return text(`id:forked-${next}${body.slice(body.indexOf('\n'))}`)
    },
    instantiateFormat: (bytes, format, params) => {
      steps.push(`instantiate ${format}`)
      given.push(decode(bytes))
      return { bytes, report: JSON.stringify({ format: (JSON.parse(params) as { instantiatesAs?: string }).instantiatesAs ?? format, lossy: [] }) }
    },
  }
  return { engine, steps, given }
}

const internalId = (bytes: Uint8Array) => decode(bytes).split('\n')[0]

describe('a new internal id in the page (TI1)', () => {
  it('forks the template before the format function, so two documents and the template carry three internal ids', async () => {
    const { engine, steps, given } = forkingEngine()
    const template = text('id:template-1\ncontent')
    const first = await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine, name: 'Report.kdot', bytes: template })
    const second = await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine, name: 'Report.kdot', bytes: template })
    expect(steps).toEqual(['fork kdot', 'instantiate kdot', 'fork kdot', 'instantiate kdot'])
    // The format function reads the forked bytes, never the template's.
    expect(given.map((body) => body.split('\n')[0])).toEqual(['id:forked-1', 'id:forked-2'])
    expect(new Set([internalId(template), internalId(first.bytes), internalId(second.bytes)]).size).toBe(3)
    expect(decode(first.bytes).endsWith('\ncontent')).toBe(true)
  })

  it('leaves a file without a KDM state unchanged, and refuses one whose KDM state is damaged as template-invalid', async () => {
    const { engine } = forkingEngine()
    const plain = await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine, name: 'Notes.md', bytes: text('# notes') })
    expect(decode(plain.bytes)).toBe('# notes')
    const refused = await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine, name: 'Broken.kdoc', bytes: text('no id') }).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(KitTemplateError)
    expect((refused as KitTemplateError).reason).toBe('template-invalid')
  })

  it('forks the document inside a package (TA6)', async () => {
    const { engine } = forkingEngine()
    const bytes = await packageOf({ 'kition.json': json({ format: 'kition-package/2', kit: 'kit.doc', document: 'document/Report.kdot' }), 'document/Report.kdot': text('id:template-1\nbody') })
    const result = await instantiateTemplate({ kit: 'kit.doc', formats: FORMATS, engine, name: 'Report.kdot', bytes })
    expect(internalId(result.bytes)).toBe('id:forked-1')
  })
})

describe('saving a document as a template (TA9)', () => {
  it('saves a document that refers to no attachment as itself, and one that does as a package that unpacks again', async () => {
    const plain = text('no references')
    expect(await packTemplate({ kit: 'kit.doc', name: 'A.kdoc', bytes: plain, getAsset: async () => null })).toBe(plain)
    const hash = await hashOf(objectBytes)
    const document = text(`see kition-asset:${hash} and kition-asset:${'b'.repeat(64)}`)
    const packed = await packTemplate({ kit: 'kit.doc', name: 'A.kdoc', bytes: document, getAsset: async (wanted) => (wanted === hash ? { bytes: objectBytes, mime: 'image/png' } : null) })
    const unpacked = await unpackTemplatePackage(packed)
    expect(unpacked).toMatchObject({ format: 'kition-package/2', kit: 'kit.doc', fileName: 'A.kdoc' })
    expect(decode(unpacked!.document)).toBe(decode(document))
    expect([...unpacked!.objects.keys()]).toEqual([hash])
  })
})

/** A host connection that serves `services` and records each request. */
function fakeHost(services: Partial<Record<KitHostService, (params: never) => unknown>>) {
  const requests: Array<{ service: string; params: unknown }> = []
  const opened: Array<{ name: string; mime?: string; bytes: string }> = []
  return {
    requests,
    opened,
    host: {
      hasService: (service: KitHostService) => service in services,
      service: async (service: KitHostService, params: unknown) => {
        requests.push({ service, params })
        return services[service]!(params as never) as never
      },
      kitFiles: {
        openDocument: async (source: { bytes: Uint8Array; name: string; mime?: string }) => (opened.push({ name: source.name, ...(source.mime ? { mime: source.mime } : {}), bytes: decode(source.bytes) }), true),
      },
    },
  }
}

describe('the page flows (TH4, TH5, TH7)', () => {
  it('lets the host\'s file.new win over the gallery (UI-V8)', () => {
    expect(newDocumentFlow({ hasService: (service) => service === 'file.new' || service === 'template.list' })).toBe('host')
    expect(newDocumentFlow({ hasService: (service) => service === 'template.list' })).toBe('gallery')
    expect(newDocumentFlow({ hasService: () => false })).toBe('none')
  })

  it('reads the chosen template, puts its attachments, and opens the result as a new, unsaved document', async () => {
    const hash = await hashOf(objectBytes)
    const template = await packageOf({ 'kition.json': json({ format: 'kition-package/2', kit: 'kit.doc', document: 'document/Invoice.kdot' }), 'document/Invoice.kdot': text(`kition-asset:${hash}`), [`objects/sha256/${hash}`]: objectBytes })
    const store = new Map<string, Uint8Array>()
    const { host, requests, opened } = fakeHost({
      'template.read': ({ id }: { id: string }) => ({ name: id === 'inv' ? 'Invoice.kdot' : 'x', bytes: template.slice().buffer }),
      'asset.put': async ({ bytes }: { bytes: ArrayBuffer }) => {
        const hashed = await hashOf(new Uint8Array(bytes))
        store.set(hashed, new Uint8Array(bytes))
        return { hash: hashed }
      },
      'asset.get': ({ hash: wanted }: { hash: string }) => ({ asset: store.has(wanted) ? { bytes: store.get(wanted)!.slice().buffer, mime: 'image/png' } : null }),
    })
    const { opened: shown, result } = await openTemplate(host, 'inv', { kit: 'kit.doc', formats: FORMATS, engine: engine().engine, now: '2026-12-19T09:30:00Z' })
    expect(shown).toBe(true)
    // TA2: the storage is asked first; the object is put only because it does not hold it.
    expect(requests.map((request) => request.service)).toEqual(['template.read', 'asset.get', 'asset.put'])
    expect(opened).toEqual([{ name: 'Invoice.kdoc', mime: 'application/x-kdoc', bytes: `kition-asset:${hash}|new` }])
    expect(result.assets.copied).toHaveLength(1)
    expect(store.has(hash)).toBe(true)
  })

  it('saves as a template through template.save, packed, and answers null when the person declines', async () => {
    const hash = await hashOf(objectBytes)
    const saved: Array<{ name: string; bytes: Uint8Array }> = []
    let decline = false
    const { host } = fakeHost({
      'asset.get': () => ({ asset: { bytes: objectBytes.slice().buffer, mime: 'image/png' } }),
      'template.save': ({ name, bytes }: { name: string; bytes: ArrayBuffer }) => {
        if (decline) throw new KitRpcError(-32000, 'declined', { reason: 'cancelled' })
        saved.push({ name, bytes: new Uint8Array(bytes) })
        return { id: 'tpl-9' }
      },
    })
    expect(await saveAsTemplate(host, { kit: 'kit.doc', name: 'Mine.kdoc', bytes: text(`kition-asset:${hash}`) })).toBe('tpl-9')
    expect(saved[0]!.name).toBe('Mine.kdoc')
    expect((await unpackTemplatePackage(saved[0]!.bytes))?.objects.has(hash)).toBe(true)
    decline = true
    expect(await saveAsTemplate(host, { kit: 'kit.doc', name: 'Mine.kdoc', bytes: text('plain') })).toBeNull()
    const failing = fakeHost({ 'template.save': () => Promise.reject(new KitRpcError(-32000, 'no', { reason: 'failed' })) })
    await expect(saveAsTemplate(failing.host, { kit: 'kit.doc', name: 'Mine.kdoc', bytes: text('plain') })).rejects.toThrow('no')
  })
})

describe('the gesture rule on the kit\'s side (TH2, UI-V1)', () => {
  let active = true
  const stubActivation = () => vi.stubGlobal('navigator', { userActivation: { get isActive() { return active } } })
  afterEach(() => {
    vi.unstubAllGlobals()
    active = true
  })

  it('lets template.list go out again while a New dialog a gesture opened shows, and read and save only from a gesture', () => {
    stubActivation()
    active = false
    expect(holdNewDialog()).toBeNull()
    for (const service of ['template.list', 'template.read', 'template.save'] as const) expect(templateGestureAllowed(service), service).toBe(false)
    active = true
    const release = holdNewDialog()!
    expect(release).toBeTypeOf('function')
    active = false
    expect(templateGestureAllowed('template.list')).toBe(true)
    expect(templateGestureAllowed('template.read')).toBe(false)
    release()
    release()
    expect(templateGestureAllowed('template.list')).toBe(false)
  })

  it('refuses openTemplate and saveAsTemplate without a gesture before asking the host', async () => {
    stubActivation()
    active = false
    const { host, requests } = fakeHost({ 'template.read': () => ({ name: 'a.kdoc', bytes: new ArrayBuffer(1) }), 'template.save': () => ({ id: 'x' }) })
    for (const refused of [openTemplate(host, 'a', { kit: 'kit.doc', formats: FORMATS, engine: engine().engine }), saveAsTemplate(host, { kit: 'kit.doc', name: 'a.kdoc', bytes: text('a') })]) {
      expect(await refused.catch((error: unknown) => error)).toMatchObject({ code: -32000, data: { reason: 'no-gesture' } })
    }
    expect(requests).toEqual([])
  })

  it('keeps a flow\'s gesture for its one request while it waits on the document\'s save', async () => {
    stubActivation()
    let finish: (bytes: Uint8Array) => void = () => undefined
    const later = new Promise<Uint8Array>((resolve) => (finish = resolve))
    const allowed: boolean[] = []
    const { host } = fakeHost({ 'template.save': () => ({ id: 'tpl-1' }) })
    const service = host.service
    host.service = (async (name: never, params: never) => {
      allowed.push(templateGestureAllowed(name))
      return service(name, params)
    }) as typeof host.service
    const saving = saveAsTemplate(host, { kit: 'kit.doc', name: 'a.kdoc', bytes: () => later })
    // The gesture ends while the engine saves: the flow's request still goes out, once.
    active = false
    finish(text('a'))
    expect(await saving).toBe('tpl-1')
    expect(allowed).toEqual([true])
    expect(templateGestureAllowed('template.save')).toBe(false)
  })
})
