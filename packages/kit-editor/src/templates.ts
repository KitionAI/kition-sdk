/**
 * New documents from templates in the page (`KitTemplates 1.0` sections 3 to 5; Kit UI protocol
 * section 7k, UI-V8): the host's templates (`template.list`, `template.read`), a template
 * instantiated in the kit's WebAssembly engine (`instantiateFormat`, engine rule E23), its
 * attachments put into the host's asset store (`asset.put`), and the result opened as a new,
 * unsaved document (`files/openDocument`, FA19). Saving a document as a template packs it with the
 * attachments it refers to (TA9) and hands it to the host (`template.save`).
 *
 * The page writes nothing to the host's file storage and keeps no document data: the new document
 * becomes a file when the person first saves it (TH5, TH8).
 */
import { ASSET_HASH, ASSET_REF_PREFIX, KitRpcError, parseKitionComments, parseTemplate, parseTemplateList, type KitionComments, type KitHostService, type KitHostServices, type KitTemplateEntry, type KitTemplateErrorReason } from '@kition/kit-ui-protocol'
import { entryBytes, looksLikeZip, openZip, writeZip, ZIP_MAX_ENTRIES } from './zip'

/** A format entry of the kit's manifest (`kit.json` `formats`, TF1): a template format has `instantiatesAs`. */
export type KitManifestFormat = { id: string; extensions: readonly string[]; role?: string; mime?: string; instantiatesAs?: string }

/**
 * The engine's static members (`export_kit_document!`): `forkFile` (TI1, `KitDocument::fork_file`:
 * a file that embeds a KDM state under a new internal id, any other unchanged) and
 * `instantiateFormat` (E23, K3b: `params` as JSON, the answer's `report` as JSON
 * `{ format, lossy, properties? }`).
 */
export type KitTemplateEngine = {
  forkFile: (bytes: Uint8Array, format: string) => Uint8Array
  instantiateFormat: (bytes: Uint8Array, format: string, params: string) => { bytes: Uint8Array; report: string }
}

/** An attachment reference as the result lists it (`kdm.AssetRef`, M30): no `name` (TA1). */
export type KitTemplateAssetRef = { asset: string; mime: string; size?: number }

/** What instantiating answers in the page: section 3.2's result without `version` (nothing is committed, TH5). */
export type KitInstantiatedTemplate = {
  /** The new document's name: the template's, with the document format's first extension. */
  name: string
  bytes: Uint8Array
  /** The manifest `id` of the format written. */
  format: string
  lossy: Array<{ code: string; detail: string }>
  assets: { copied: KitTemplateAssetRef[]; missing: KitTemplateAssetRef[] }
  properties?: { author?: string; title?: string }
  /**
   * With `comments: "keep"`, a package's comments part whose role is `home`, bound to the new bytes
   * (TI5): the new document's comments part once it is saved. `null` otherwise.
   */
  comments: KitionComments | null
}

/** A template that cannot be made into a document (section 10): `reason` is the Kit UI protocol's. */
export class KitTemplateError extends Error {
  readonly reason: KitTemplateErrorReason
  constructor(reason: KitTemplateErrorReason, message: string) {
    super(message)
    this.name = 'KitTemplateError'
    this.reason = reason
  }
}

const invalid = (message: string) => new KitTemplateError('template-invalid', message)
const unsupported = (message: string) => new KitTemplateError('template-unsupported', message)

const PACKAGE_FORMATS = ['kition-package/1', 'kition-package/2']
const MANIFEST = 'kition.json'
const COMMENTS = 'comments.json'
const DOCUMENT_DIR = 'document/'
const OBJECTS_DIR = 'objects/sha256/'
const TEXT_ASSETS_DIR = 'assets/'
/** Where a kit's own container keeps the attachments it holds inside itself (D15). */
const HELD_ASSETS_DIR = 'assets/'
const MAX_MANIFEST = 64 * 1024
const DEFAULT_MIME = 'application/octet-stream'
const COMMENTS_LIMIT = 16 * 1024 * 1024

/** The time of instantiation as `params.now` takes it: ISO 8601 in UTC to the second. */
export function templateNow(date = new Date()) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** The lowercase hex SHA-256 of `bytes`. */
export async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

const isFileName = (name: string) => name.length > 0 && name !== '.' && name !== '..' && !/[/\\:]/.test(name) && !/\p{Cc}/u.test(name)

/** An object a package holds: its bytes, checked against its hash, and its media type. */
export type KitPackageObject = { bytes: Uint8Array; mime: string }

/** A package (TA6): the document in it by its file name, its objects by hash, and with `comments` its comments part. */
export type KitTemplatePackage = { format: string; kit: string; fileName: string; document: Uint8Array; comments: Uint8Array | null; objects: Map<string, KitPackageObject> }

const cleanMime = (mime: unknown) => {
  if (typeof mime !== 'string') return DEFAULT_MIME
  const clean = mime.trim().toLowerCase()
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(clean) ? clean : DEFAULT_MIME
}

const EXTENSION_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp', tiff: 'image/tiff', tif: 'image/tiff',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac',
  pdf: 'application/pdf', json: 'application/json', txt: 'text/plain', csv: 'text/csv',
}

function replaceAll(haystack: Uint8Array, from: Uint8Array, to: Uint8Array) {
  const out: number[] = []
  let at = 0
  outer: while (at <= haystack.length - from.length) {
    for (let index = 0; index < from.length; index += 1) {
      if (haystack[at + index] !== from[index]) {
        out.push(haystack[at]!)
        at += 1
        continue outer
      }
    }
    for (const byte of to) out.push(byte)
    at += from.length
  }
  for (; at < haystack.length; at += 1) out.push(haystack[at]!)
  return new Uint8Array(out)
}

const TEXT_ASSETS_BYTES = new TextEncoder().encode('assets/')
const isLowerHex = (byte: number | undefined) => byte !== undefined && ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x61 && byte <= 0x66))
const isAlphanumeric = (byte: number | undefined) => byte !== undefined && ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a))
/** A byte of a file or folder name: a link that comes after one is part of another path. */
const isNameByte = (byte: number | undefined) => isAlphanumeric(byte) || byte === 0x2e || byte === 0x5f || byte === 0x2d || byte === 0x2f || byte === 0x5c

/**
 * A text package's document with every link `assets/<hash>.<extension>` written back as
 * `kition-asset:<hash>` (TA7), whether or not the package holds the entry: a link starts where no
 * name character (`A-Z a-z 0-9 . _ - / \`) comes before it, names a hash of 64 lower-case
 * hexadecimal digits, and has an extension of letters and digits. A link to a missing entry thus
 * becomes a reference the instantiation reports missing (TA4). The same rule as
 * `kition_package::relink_text_assets`.
 */
export function relinkTextAssets(document: Uint8Array): Uint8Array {
  const out: number[] = []
  let kept = 0
  outer: for (let at = 0; at + TEXT_ASSETS_BYTES.length <= document.length; at += 1) {
    for (let index = 0; index < TEXT_ASSETS_BYTES.length; index += 1) if (document[at + index] !== TEXT_ASSETS_BYTES[index]) continue outer
    if (at > 0 && isNameByte(document[at - 1])) continue
    const hashStart = at + TEXT_ASSETS_BYTES.length
    for (let index = hashStart; index < hashStart + 64; index += 1) if (!isLowerHex(document[index])) continue outer
    if (document[hashStart + 64] !== 0x2e) continue
    let end = hashStart + 65
    while (isAlphanumeric(document[end])) end += 1
    if (end === hashStart + 65) continue
    for (let index = kept; index < at; index += 1) out.push(document[index]!)
    for (const byte of PREFIX) out.push(byte)
    for (let index = hashStart; index < hashStart + 64; index += 1) out.push(document[index]!)
    kept = end
    at = end - 1
  }
  if (kept === 0) return document
  for (let index = kept; index < document.length; index += 1) out.push(document[index]!)
  return new Uint8Array(out)
}

/**
 * The package `bytes` are (TA6), or `null` when they are a document: no ZIP, or a ZIP without a
 * `kition.json` (a `.docx`). A package that does not read throws `template-invalid`. Objects whose
 * bytes do not match their hash are left out (TA2). A text document's package (`"assets":
 * "assets/"`) has its relative links turned back into `kition-asset:<hash>` (TA7). The comments
 * part is read, and checked, only with `comments`; `history/` never is.
 */
export async function unpackTemplatePackage(bytes: Uint8Array, options: { comments?: boolean } = {}): Promise<KitTemplatePackage | null> {
  if (!looksLikeZip(bytes)) return null
  let zip
  try {
    zip = openZip(bytes)
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : String(error))
  }
  if (!zip || !zip.entries.some((entry) => entry.name === MANIFEST)) return null
  try {
    const raw = await zip.read(MANIFEST, MAX_MANIFEST)
    let manifest: Record<string, unknown>
    try {
      manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw!)) as Record<string, unknown>
    } catch {
      throw invalid(`the package's ${MANIFEST} is not JSON`)
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw invalid(`the package's ${MANIFEST} is not an object`)
    const format = typeof manifest.format === 'string' ? manifest.format : ''
    if (!PACKAGE_FORMATS.includes(format)) throw invalid(`the package's ${MANIFEST} names the format ${JSON.stringify(format)}, not kition-package/1 or kition-package/2`)
    const text = manifest.assets === TEXT_ASSETS_DIR
    const named = typeof manifest.document === 'string' ? manifest.document : ''
    const fileName = text ? named : named.startsWith(DOCUMENT_DIR) ? named.slice(DOCUMENT_DIR.length) : ''
    if (!isFileName(fileName)) throw invalid('the package names no document')
    let document = await zip.read(named)
    if (!document) throw invalid("the package's document is missing")
    let comments: Uint8Array | null = null
    if (format === 'kition-package/2' && options.comments) {
      comments = await zip.read(COMMENTS, COMMENTS_LIMIT)
      if (comments) {
        let part: unknown = null
        try {
          part = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(comments))
        } catch {
          part = null
        }
        if (!parseKitionComments(part)) throw invalid(`the package's ${COMMENTS} does not read`)
      }
    }
    const objects = new Map<string, KitPackageObject>()
    const encoder = new TextEncoder()
    for (const entry of zip.entries) {
      let hash: string
      let extension: string | null = null
      if (entry.name.startsWith(OBJECTS_DIR) && ASSET_HASH.test(entry.name.slice(OBJECTS_DIR.length))) {
        hash = entry.name.slice(OBJECTS_DIR.length)
      } else if (text && entry.name.startsWith(TEXT_ASSETS_DIR)) {
        const file = entry.name.slice(TEXT_ASSETS_DIR.length)
        const dot = file.indexOf('.')
        if (dot < 0) continue
        hash = file.slice(0, dot)
        extension = file.slice(dot + 1)
        if (!ASSET_HASH.test(hash) || !extension || /[/\\.]/.test(extension)) continue
      } else continue
      const data = await zip.read(entry.name)
      if (!data) continue
      if (extension !== null) document = replaceAll(document, encoder.encode(`${TEXT_ASSETS_DIR}${hash}.${extension}`), encoder.encode(`${ASSET_REF_PREFIX}${hash}`))
      if ((await sha256Hex(data)) !== hash) continue
      let mime = DEFAULT_MIME
      if (extension !== null) mime = EXTENSION_MIME[extension.toLowerCase()] ?? DEFAULT_MIME
      else {
        const record = await zip.read(`${entry.name}.json`, MAX_MANIFEST)
        if (record) {
          try {
            mime = cleanMime((JSON.parse(new TextDecoder().decode(record)) as { mime?: unknown })?.mime)
          } catch {
            mime = DEFAULT_MIME
          }
        }
      }
      objects.set(hash, { bytes: data, mime })
    }
    // A link whose attachment the package does not hold is turned back too, so the reference is
    // found and reported missing (TA4) rather than left as a dead relative link.
    if (text) document = relinkTextAssets(document)
    return { format, kit: typeof manifest.kit === 'string' ? manifest.kit : '', fileName, document, comments, objects }
  } catch (error) {
    if (error instanceof KitTemplateError) throw error
    throw invalid(error instanceof Error ? error.message : String(error))
  }
}

const PREFIX = new TextEncoder().encode(ASSET_REF_PREFIX)
const isHex = (byte: number | undefined) => byte !== undefined && ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x46) || (byte >= 0x61 && byte <= 0x66))

/** Every `kition-asset:` followed by exactly 64 hexadecimal digits in `bytes`, lowercase (TA1). */
export function scanAssetHashes(bytes: Uint8Array, found = new Set<string>()) {
  const last = bytes.length - PREFIX.length - 64
  outer: for (let at = 0; at <= last; at += 1) {
    for (let index = 0; index < PREFIX.length; index += 1) if (bytes[at + index] !== PREFIX[index]) continue outer
    const start = at + PREFIX.length
    for (let index = start; index < start + 64; index += 1) if (!isHex(bytes[index])) continue outer
    if (isHex(bytes[start + 64])) continue
    found.add(String.fromCharCode(...bytes.subarray(start, start + 64)).toLowerCase())
    at = start - 1
  }
  return found
}

const MAX_SCANNED_ENTRY = 256 * 1024 * 1024

/** The attachment hashes a document refers to: in its bytes and, for a ZIP container, in each compressed entry (TA1). */
export async function documentAssetHashes(bytes: Uint8Array) {
  const found = scanAssetHashes(bytes)
  if (!looksLikeZip(bytes)) return found
  let zip
  try {
    zip = openZip(bytes)
  } catch {
    return found
  }
  for (const entry of zip?.entries.slice(0, ZIP_MAX_ENTRIES) ?? []) {
    if (entry.method === 0 || entry.name.endsWith('/')) continue
    const inflated = await entryBytes(bytes, entry, MAX_SCANNED_ENTRY).catch(() => null)
    if (inflated) scanAssetHashes(inflated, found)
  }
  return found
}

/**
 * The attachments a ZIP document carries inside itself (TA1, TA2; document data D15): the hash of
 * every entry named exactly `assets/<hash>`, at the archive's top level, whose bytes hash to it (as
 * `kition_package::held_objects` finds them); the same name in any other folder holds nothing. They
 * travel with the file's bytes: neither copied nor missing when a template is instantiated. Empty
 * for any other document.
 */
export async function heldAssetHashes(bytes: Uint8Array) {
  const held = new Set<string>()
  if (!looksLikeZip(bytes)) return held
  let zip
  try {
    zip = openZip(bytes)
  } catch {
    return held
  }
  for (const entry of zip?.entries.slice(0, ZIP_MAX_ENTRIES) ?? []) {
    if (!entry.name.startsWith(HELD_ASSETS_DIR)) continue
    const name = entry.name.slice(HELD_ASSETS_DIR.length).toLowerCase()
    if (!ASSET_HASH.test(name) || entry.size > MAX_SCANNED_ENTRY) continue
    const data = await entryBytes(bytes, entry, MAX_SCANNED_ENTRY).catch(() => null)
    if (data && (await sha256Hex(data)) === name) held.add(name)
  }
  return held
}

const extensionOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '')
const baseOf = (name: string) => (name.includes('.') && name.lastIndexOf('.') > 0 ? name.slice(0, name.lastIndexOf('.')) : name)

/** The manifest format a file name is in, by its extension, compared without regard to case (TI2). */
export function templateFormatOf(formats: readonly KitManifestFormat[], name: string) {
  const extension = extensionOf(name)
  if (!extension) return null
  return formats.find((format) => format.extensions.some((candidate) => candidate.replace(/^\./, '').toLowerCase() === extension)) ?? null
}

/** The new document's name (TH5): the template's name, with the document format's first extension. */
export function instantiatedName(name: string, written: KitManifestFormat) {
  const extension = written.extensions[0]?.replace(/^\./, '')
  return extension ? `${baseOf(name)}.${extension}` : name
}

export type InstantiateTemplateOptions = {
  /** The kit's id (`kit.json` `id`): a package of another kit's document is `template-invalid`. */
  kit: string
  /** The kit manifest's `formats`. */
  formats: readonly KitManifestFormat[]
  engine: KitTemplateEngine
  /** The template's name (its file name; for a package, the document's inside it is used) and bytes. */
  name: string
  bytes: Uint8Array
  /** The time of instantiation; now by default. */
  now?: string
  properties?: { author?: string; title?: string }
  /** Default `drop` (TI5). */
  comments?: 'drop' | 'keep'
  /**
   * Puts an object into the new document's storage (`asset.put`), answering the hash the host
   * computed. Absent: the host keeps no attachments, and every reference is missing.
   */
  putAsset?: (bytes: Uint8Array, mime: string) => Promise<string>
  /** Whether the new document's storage already holds `hash`: such an object is not put again nor listed as copied (TA2). */
  hasAsset?: (hash: string) => Promise<boolean>
}

/**
 * Instantiates a template in the page (section 3): unpacks a package (TA6, TA7), finds the
 * format (TI2), forks the file with the engine's `forkFile` (TI1: the same Rust code as headless
 * `file.fork`, so a file that embeds a KDM state gets a new internal id), runs the engine's
 * `instantiateFormat` on the forked bytes (TF2), checks its answer, and puts the attachments the
 * new document refers to into the storage (TA1 to TA4). Writes no file: the answer is the new
 * document's bytes, which the caller opens as a new, unsaved document.
 */
export async function instantiateTemplate(options: InstantiateTemplateOptions): Promise<KitInstantiatedTemplate> {
  const keep = options.comments === 'keep'
  const template = options.bytes
  const unpacked = await unpackTemplatePackage(template, { comments: keep })
  if (unpacked && unpacked.kit && unpacked.kit !== options.kit) throw invalid(`the package holds a document of ${unpacked.kit}, not of ${options.kit}`)
  const name = unpacked ? unpacked.fileName : options.name
  const document = unpacked ? unpacked.document : template
  const format = templateFormatOf(options.formats, name)
  if (!format) throw unsupported(`${name} is in no format this kit instantiates`)
  const written = format.instantiatesAs ? options.formats.find((candidate) => candidate.id === format.instantiatesAs) : format
  if (!written) throw unsupported(`${format.id} instantiates as ${format.instantiatesAs}, which is no format of this kit`)
  const params = { ...(format.instantiatesAs ? { instantiatesAs: format.instantiatesAs } : {}), now: options.now ?? templateNow(), properties: options.properties ?? {}, comments: keep ? 'keep' : 'drop' }
  // TI1 first: the forked bytes are what the format function reads. A KDM state the kit's
  // container refuses or that does not load is the template's fault, as headless answers it.
  let forked: Uint8Array
  try {
    forked = new Uint8Array(options.engine.forkFile(document, format.id))
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : String(error))
  }
  let answer: { bytes: Uint8Array; report: string }
  try {
    answer = options.engine.instantiateFormat(forked, format.id, JSON.stringify(params))
  } catch (error) {
    const reason = (error as { reason?: unknown } | null)?.reason
    const message = error instanceof Error ? error.message : String(error)
    if (reason === 'template_unsupported') throw unsupported(message)
    if (reason === 'template_invalid') throw invalid(message)
    throw error
  }
  const report = JSON.parse(answer.report) as { format?: unknown; lossy?: unknown; properties?: unknown }
  // The kit's mistake, not the template's: an internal error that names the wrong answer (TF2).
  if (report.format !== written.id) throw new Error(`instantiateFormat answered the format ${JSON.stringify(report.format)} where ${JSON.stringify(written.id)} was asked for`)
  const bytes = new Uint8Array(answer.bytes)
  const lossy = Array.isArray(report.lossy) ? (report.lossy as Array<{ code: string; detail: string }>).filter((entry) => typeof entry?.code === 'string' && typeof entry?.detail === 'string').map(({ code, detail }) => ({ code, detail })) : []
  const properties = report.properties && typeof report.properties === 'object' && Object.keys(report.properties).length ? (report.properties as { author?: string; title?: string }) : undefined

  // TA1 to TA4: every hash the new document refers to. One the storage already holds is skipped
  // (TA2: nothing written, not listed as copied); an absent one is put from the package when it is
  // there and listed as copied only once the host kept it under that hash; any other is missing.
  // One the file carries inside itself travels with its bytes: neither copied nor missing (D15).
  const copied: KitTemplateAssetRef[] = []
  const missing: KitTemplateAssetRef[] = []
  const referred = [...(await documentAssetHashes(bytes))].sort()
  const held = referred.length ? await heldAssetHashes(bytes) : new Set<string>()
  for (const hash of referred) {
    if (held.has(hash)) continue
    if (options.hasAsset && (await options.hasAsset(hash).catch(() => false))) continue
    const object = unpacked?.objects.get(hash)
    if (object && options.putAsset) {
      const stored = await options.putAsset(object.bytes, object.mime).catch(() => null)
      if (stored === hash) {
        copied.push({ asset: `${ASSET_REF_PREFIX}${hash}`, mime: object.mime, size: object.bytes.length })
        continue
      }
    }
    missing.push({ asset: `${ASSET_REF_PREFIX}${hash}`, mime: DEFAULT_MIME })
  }

  // TI5: with `keep`, a package's comments part that is the comments' home goes along, bound to the new bytes.
  let comments: KitionComments | null = null
  if (keep && unpacked?.comments) {
    const part = parseKitionComments(JSON.parse(new TextDecoder().decode(unpacked.comments)))
    if (part?.role === 'home') comments = { ...part, file: { sha256: await sha256Hex(bytes) } }
  }
  return { name: instantiatedName(options.name, written), bytes, format: written.id, lossy, assets: { copied, missing }, ...(properties ? { properties } : {}), comments }
}

/**
 * A document saved as a template (TA9): the document itself when it refers to no attachment, else a
 * `kition-package/2` of it with every object the storage gives (`getAsset`), as File ▸ Send a Copy
 * packs one. An object the storage lacks is left out (it is missing when the template is used).
 */
export async function packTemplate(options: { kit: string; name: string; bytes: Uint8Array; getAsset: (hash: string) => Promise<{ bytes: Uint8Array; mime: string } | null> }): Promise<Uint8Array> {
  if (!isFileName(options.name)) throw new Error('a package needs the document\'s file name')
  const objects: Array<{ hash: string; bytes: Uint8Array; mime: string }> = []
  for (const hash of [...(await documentAssetHashes(options.bytes))].sort()) {
    const object = await options.getAsset(hash).catch(() => null)
    if (object && (await sha256Hex(object.bytes)) === hash) objects.push({ hash, ...object })
  }
  if (!objects.length) return options.bytes
  const encoder = new TextEncoder()
  const json = (value: unknown) => encoder.encode(`${JSON.stringify(value, null, 2)}\n`)
  const document = `${DOCUMENT_DIR}${options.name}`
  return writeZip([
    { name: MANIFEST, bytes: json({ format: 'kition-package/2', kit: options.kit, document }) },
    { name: document, bytes: options.bytes },
    ...objects.flatMap(({ hash, bytes, mime }) => [
      { name: `${OBJECTS_DIR}${hash}`, bytes },
      { name: `${OBJECTS_DIR}${hash}.json`, bytes: json({ mime, size: bytes.length }) },
    ]),
  ])
}

/** The template services a kit sends only from a person's gesture (TH2, UI-V1). */
export type KitTemplateService = 'template.list' | 'template.read' | 'template.save'
const TEMPLATE_SERVICES: ReadonlySet<string> = new Set<KitTemplateService>(['template.list', 'template.read', 'template.save'])
export const isTemplateService = (service: string): service is KitTemplateService => TEMPLATE_SERVICES.has(service)

/**
 * Whether the page has a person's gesture now (transient user activation); a browser that cannot
 * tell counts as one. That fallback is deliberate (KitTemplates 1.0, Open (2)): a browser without
 * `navigator.userActivation` would otherwise never offer the gallery or Save as Template, and the
 * host checks TH2 again on its side (UI-V1), so the kit's check is a courtesy, not the boundary.
 */
export function personGesture() {
  return (globalThis.navigator as (Navigator & { userActivation?: { isActive: boolean } }) | undefined)?.userActivation?.isActive ?? true
}

/** New dialogs a gesture opened and that still show; flows a gesture started and whose service is not sent yet. */
const gestures = { dialogs: 0, leases: [] as Array<{ service: KitTemplateService }> }

const noGesture = (service: string) => new KitRpcError(-32000, `${service} needs a person's gesture in the kit`, { reason: 'no-gesture' })

/**
 * Opens the New dialog's window of the gesture (TH2): call it from the gesture that opens the
 * dialog. While it is held, `template.list` may be sent again (as `people.mention` while the person
 * types after `@`, UI-V1). Answers its release, for when the dialog closes; `null` without a gesture.
 */
export function holdNewDialog(): (() => void) | null {
  if (!personGesture()) return null
  gestures.dialogs += 1
  let held = true
  return () => {
    if (!held) return
    held = false
    gestures.dialogs -= 1
  }
}

/**
 * Whether the kit may send the template service `service` now (TH2): `template.list` while a New
 * dialog shows, any of them from a person's gesture or from a flow one started
 * (`openTemplate`, `saveAsTemplate`, which may wait on the engine and the asset store before they
 * send). A flow's gesture is used up by its one request. `connectHost`'s `service` refuses the
 * others with `no-gesture` before it asks the host.
 */
export function templateGestureAllowed(service: KitTemplateService) {
  if (service === 'template.list' && gestures.dialogs > 0) return true
  const lease = gestures.leases.findIndex((entry) => entry.service === service)
  if (lease >= 0) {
    gestures.leases.splice(lease, 1)
    return true
  }
  return personGesture()
}

/** The gesture of a flow the person started, kept for its one request of `service`; answers its release (for a flow that ends without sending). */
function takeGesture(service: KitTemplateService) {
  if (!personGesture()) throw noGesture(service)
  const lease = { service }
  gestures.leases.push(lease)
  return () => {
    const at = gestures.leases.indexOf(lease)
    if (at >= 0) gestures.leases.splice(at, 1)
  }
}

/** What the template flows need of the host connection. */
export type KitTemplateHost = {
  hasService: (service: KitHostService) => boolean
  service: <S extends KitHostService>(service: S, params: KitHostServices[S][0]) => Promise<KitHostServices[S][1]>
}

/**
 * Who draws File ▸ New (TH4, UI-V8): `host` when the host lists `file.new` (it runs its own flow,
 * templates included, and wins when it lists both), `gallery` when it lists only `template.list`
 * (the shared gallery), `none` otherwise.
 */
export function newDocumentFlow(host: Pick<KitTemplateHost, 'hasService'>): 'host' | 'gallery' | 'none' {
  if (host.hasService('file.new')) return 'host'
  return host.hasService('template.list') ? 'gallery' : 'none'
}

/** The host's templates (`template.list`), checked (UI-V9). Send it from the gesture that opens the New dialog, or while it shows (TH2). */
export async function listTemplates(host: KitTemplateHost): Promise<KitTemplateEntry[]> {
  if (gestures.dialogs === 0 && !personGesture()) throw noGesture('template.list')
  const list = parseTemplateList(await host.service('template.list', {}))
  if (!list) throw new Error('the host answered a template list that does not check (UI-V9)')
  return list.templates
}

/**
 * The asset store calls `instantiateTemplate` takes, from the host's `asset.put` and `asset.get`
 * when it serves them. The Kit UI protocol has no presence service (no `asset.has` or `asset.stat`),
 * so presence is asked with `asset.get`, which transfers the object when the host holds it. TA2
 * skips an object only when the storage is known to hold it: a host without `asset.get`, or whose
 * `asset.get` fails, gets every referred object the package holds put, and `assets.copied` lists
 * what `asset.put` kept under the hash asked for (the host stores by hash and keeps one copy).
 */
export function templateAssetStore(host: KitTemplateHost): Pick<InstantiateTemplateOptions, 'putAsset' | 'hasAsset'> {
  return {
    ...(host.hasService('asset.put') ? { putAsset: async (bytes: Uint8Array, mime: string) => (await host.service('asset.put', { bytes: bytes.slice().buffer as ArrayBuffer, mime })).hash } : {}),
    ...(host.hasService('asset.get') ? { hasAsset: async (hash: string) => (await host.service('asset.get', { hash })).asset !== null } : {}),
  }
}

/**
 * After the person chose a template (TH5, from their gesture): reads it (`template.read`),
 * instantiates it in the page with the template's comments dropped, and opens the result as a new,
 * unsaved document (`files/openDocument` with its bytes). Answers whether the host opened it, and
 * the result (its losses and missing attachments, for the kit to tell the person). Call it in the
 * gesture's handler itself: `engine` may be a loader, awaited after the read.
 */
export async function openTemplate(
  host: KitTemplateHost & { kitFiles: { openDocument: (source: { bytes: Uint8Array; name: string; mime?: string }, options?: { placement?: 'tab' | 'window' }) => Promise<boolean> } },
  id: string,
  options: { kit: string; formats: readonly KitManifestFormat[]; engine: KitTemplateEngine | (() => Promise<KitTemplateEngine | null>); placement?: 'tab' | 'window'; now?: string },
): Promise<{ opened: boolean; result: KitInstantiatedTemplate }> {
  const release = takeGesture('template.read')
  let answer: unknown
  try {
    answer = await host.service('template.read', { id })
  } finally {
    release()
  }
  const template = parseTemplate(answer)
  if (!template) throw new Error('the host answered a template that does not check (UI-V9)')
  const engine = typeof options.engine === 'function' ? await options.engine() : options.engine
  if (!engine) throw unsupported('this kit does not instantiate templates in the page')
  const result = await instantiateTemplate({ kit: options.kit, formats: options.formats, engine, name: template.name, bytes: new Uint8Array(template.bytes), ...(options.now ? { now: options.now } : {}), comments: 'drop', ...templateAssetStore(host) })
  const mime = options.formats.find((format) => format.id === result.format)?.mime
  const opened = await host.kitFiles.openDocument({ bytes: result.bytes, name: result.name, ...(mime ? { mime } : {}) }, options.placement ? { placement: options.placement } : {})
  return { opened, result }
}

/**
 * File ▸ Save as Template… (TH7, from the person's gesture): packs the document with the
 * attachments it refers to (TA9) and hands it to the host (`template.save`), which confirms it in
 * its own dialog. Answers the new template's id, or `null` when the person declined (`cancelled`).
 * Call it in the gesture's handler itself: `bytes` may be the document's save, awaited after.
 */
export async function saveAsTemplate(host: KitTemplateHost, options: { kit: string; name: string; bytes: Uint8Array | (() => Promise<Uint8Array>) }): Promise<string | null> {
  const release = takeGesture('template.save')
  try {
    return await saveTemplate(host, { ...options, bytes: typeof options.bytes === 'function' ? await options.bytes() : options.bytes })
  } finally {
    release()
  }
}

async function saveTemplate(host: KitTemplateHost, options: { kit: string; name: string; bytes: Uint8Array }): Promise<string | null> {
  const bytes = await packTemplate({
    kit: options.kit,
    name: options.name,
    bytes: options.bytes,
    getAsset: async (hash) => {
      if (!host.hasService('asset.get')) return null
      const { asset } = await host.service('asset.get', { hash })
      return asset ? { bytes: new Uint8Array(asset.bytes), mime: asset.mime } : null
    },
  })
  try {
    const { id } = await host.service('template.save', { name: options.name, bytes: bytes.slice().buffer as ArrayBuffer })
    return id
  } catch (error) {
    if ((error as { data?: { reason?: unknown } } | null)?.data?.reason === 'cancelled') return null
    throw error
  }
}
