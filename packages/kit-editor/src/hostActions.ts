/**
 * The kit's side of `KitHostActions 1.0` (Kition platform `docs/platform/sets/host-actions.md`; Kit UI
 * protocol section 7j): Kition Desktop's host actions, each a `host/action` id the host lists as the
 * capability `action:<id>`. Every helper checks the capability first and, when the host does not
 * list it, throws `KitHostActionUnavailable` without asking (`policy` answers empty instead), so a
 * kit falls back: its print dialog to the system's (`kitFiles.print`), signing to a `.p12` file,
 * mail to a `mailto:` link, scanning to "insert pages from images". A host's refusal is a
 * `KitRpcError` whose reason `hostRequestErrorReason` reads (`not-allowed`, `no-gesture`,
 * `not-found`, `failed`).
 */
import {
  HOST_ACTION_CAPABILITY_PREFIX,
  isArrayBuffer,
  type KitDigestHash,
  type KitDigestSignature,
  type KitDuplex,
  type KitionHostActionId,
  type KitionHostActions,
  type KitPrinter,
  type KitPrinterOptions,
  type KitPrintSubmitParams,
  type KitScanner,
  type KitScanParams,
  type KitSidePeer,
} from '@kition/kit-ui-protocol'

/** A helper asked for an action the host does not list (`action:<id>`): the kit falls back. */
export class KitHostActionUnavailable extends Error {
  readonly id: KitionHostActionId
  constructor(id: KitionHostActionId) {
    super(`the host does not offer ${id}`)
    this.name = 'KitHostActionUnavailable'
    this.id = id
  }
}

/** Whether `error` says the host does not offer the action (the kit falls back), not that it refused it. */
export const isHostActionUnavailable = (error: unknown): error is KitHostActionUnavailable => error instanceof KitHostActionUnavailable

/** A print job (`submitPrint`): the PDF the kit made and the settings the person chose in its dialog. */
export type KitPrintJob = Omit<KitPrintSubmitParams, 'bytes'> & { bytes: Uint8Array }
/** A signing identity, with its certificate and chain as DER bytes. */
export type KitIdentity = { id: string; name: string; certificate: Uint8Array; chain: Uint8Array[] }
/** A digest's signature (`signDigest`); an ECDSA one in `p1363` is `r || s`, which the kit encodes as DER. */
export type KitSignature = Omit<KitDigestSignature, 'signature'> & { signature: Uint8Array }
export type KitScannedImage = { name: string; mime: string; bytes: Uint8Array }
export type KitConvertedPdf = { name: string; bytes: Uint8Array }
/** The administrator's defaults for this kit, and the preference names the person may not change. */
export type KitPolicy = { preferences: Record<string, unknown>; locked: string[] }

export type KitHostActionsClient = {
  /** Whether the host lists the action (`action:<id>`). */
  has: (id: KitionHostActionId) => boolean
  /** The kit's own print dialog can list printers and submit (`print.printers`, `print.options`, `print.submit`); else it falls back to `kitFiles.print`. */
  canPrint: boolean
  /** The host runs a command before the document closes (`document.beforeClose`). */
  canBeforeClose: boolean
  /** The host signs digests with the system's identities (`sign.identities`, `sign.digest`). */
  canSign: boolean
  /** The host opens a new mail message with an attachment (`mail.send`). */
  canMail: boolean
  /** The host scans pages (`scan.scanners`, `scan.acquire`). */
  canScan: boolean
  /** Another kit of the host makes PDFs of files the person chooses (`convert.toPdf`). */
  canConvertToPdf: boolean
  /** The system's printers; from a gesture (HA2). */
  printers: () => Promise<KitPrinter[]>
  /** What a printer offers: papers, trays, two-sided modes, colour, and its defaults; from a gesture. */
  printerOptions: (printer: string) => Promise<KitPrinterOptions>
  /** Prints the PDF on a printer with the person's settings, without the system's dialog; from a gesture. Answers the system's job id, or null. */
  submitPrint: (job: KitPrintJob) => Promise<{ job: string | null }>
  /**
   * Names one of the kit's commands (and its params) for the host to run before the document
   * closes, then save; `null` withdraws it. Send it when the person's preference changes (no gesture needed).
   */
  beforeClose: (command: string | null, params?: Record<string, unknown>) => Promise<void>
  /** The system's signing identities; from a gesture. */
  signIdentities: () => Promise<KitIdentity[]>
  /**
   * Signs a digest the kit computed with an identity, once the person confirmed it in the host's own
   * dialog; from a gesture. Null when the person declined.
   */
  signDigest: (request: { identity: string; digest: Uint8Array; hash: KitDigestHash; purpose?: string }) => Promise<KitSignature | null>
  /** Opens a new message in the person's mail app with the bytes attached; they address and send it. From a gesture; answers whether it opened. */
  mail: (message: { bytes: Uint8Array; name: string; subject?: string; to?: string[] }) => Promise<boolean>
  /** The scanners the system reaches; from a gesture. */
  scanners: () => Promise<KitScanner[]>
  /** Scans pages, answered as images the kit inserts; from a gesture. Empty when nothing was scanned. */
  scan: (request?: KitScanParams) => Promise<KitScannedImage[]>
  /** The person chooses files another kit makes PDFs of, in the host's picker; answers the PDFs. From a gesture; empty when they chose nothing. */
  convertToPdf: (options?: { multiple?: boolean }) => Promise<KitConvertedPdf[]>
  /** The administrator's defaults for this kit; empty when the host has none or does not offer them. */
  policy: () => Promise<KitPolicy>
}

const toBuffer = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const named = (value: unknown): value is { id: string; name: string } => isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
const DUPLEX: readonly KitDuplex[] = ['none', 'long-edge', 'short-edge']
const isDuplex = (value: unknown): value is KitDuplex => (DUPLEX as readonly unknown[]).includes(value)
const malformed = (id: KitionHostActionId) => new Error(`the host answered ${id} with a malformed answer`)

/** Kition's host actions on a kit's connection; `capabilities` are the host's (`ui/initialize`). */
export function createHostActionsClient(peer: KitSidePeer, capabilities: readonly string[]): KitHostActionsClient {
  const has = (id: KitionHostActionId) => capabilities.includes(`${HOST_ACTION_CAPABILITY_PREFIX}${id}`)
  const all = (...ids: KitionHostActionId[]) => ids.every(has)
  /** Sends one action the host lists; one it does not list is unavailable, without asking. */
  const run = async <Id extends KitionHostActionId>(id: Id, params: KitionHostActions[Id][0], transfer = false): Promise<Record<string, unknown> & { done: boolean }> => {
    if (!has(id)) throw new KitHostActionUnavailable(id)
    const answer = await peer.request('host/action', { id, params: params as Record<string, unknown> }, transfer ? { transfer: true } : undefined)
    if (!isRecord(answer) || typeof answer.done !== 'boolean') throw malformed(id)
    return answer as Record<string, unknown> & { done: boolean }
  }
  return {
    has,
    canPrint: all('print.printers', 'print.options', 'print.submit'),
    canBeforeClose: has('document.beforeClose'),
    canSign: all('sign.identities', 'sign.digest'),
    canMail: has('mail.send'),
    canScan: all('scan.scanners', 'scan.acquire'),
    canConvertToPdf: has('convert.toPdf'),
    printers: async () =>
      list((await run('print.printers', {})).printers)
        .filter(named)
        .map((printer) => ({ id: printer.id, name: printer.name, default: (printer as { default?: unknown }).default === true })),
    printerOptions: async (printer) => {
      const options = (await run('print.options', { printer })).options
      if (!isRecord(options)) throw malformed('print.options')
      const defaults = isRecord(options.defaults) ? options.defaults : {}
      const text = (value: unknown) => (typeof value === 'string' ? value : null)
      return {
        papers: list(options.papers).filter(named).map(({ id, name }) => ({ id, name })),
        trays: list(options.trays).filter(named).map(({ id, name }) => ({ id, name })),
        duplex: list(options.duplex).filter(isDuplex),
        color: options.color === true,
        defaults: { paper: text(defaults.paper), tray: text(defaults.tray), duplex: isDuplex(defaults.duplex) ? defaults.duplex : 'none', grayscale: defaults.grayscale === true },
      }
    },
    submitPrint: async ({ bytes, ...settings }) => {
      const answer = await run('print.submit', { ...settings, bytes: toBuffer(bytes) }, true)
      return { job: typeof answer.job === 'string' ? answer.job : null }
    },
    beforeClose: async (command, params) => {
      await run('document.beforeClose', command === null ? { command: null } : { command, ...(params ? { params } : {}) })
    },
    signIdentities: async () =>
      list((await run('sign.identities', {})).identities)
        .filter((each): each is { id: string; name: string; certificate: ArrayBuffer; chain?: unknown } => named(each) && isArrayBuffer((each as { certificate?: unknown }).certificate))
        .map((each) => ({ id: each.id, name: each.name, certificate: new Uint8Array(each.certificate), chain: list(each.chain).filter(isArrayBuffer).map((der) => new Uint8Array(der)) })),
    signDigest: async ({ identity, digest, hash, purpose }) => {
      const answer = await run('sign.digest', { identity, digest: toBuffer(digest), hash, ...(purpose ? { purpose } : {}) }, true)
      if (!answer.done) return null
      const { signature, scheme, encoding } = answer
      if (!isArrayBuffer(signature) || (scheme !== 'rsa-pkcs1v15' && scheme !== 'ecdsa') || (encoding !== 'der' && encoding !== 'p1363')) throw malformed('sign.digest')
      return { signature: new Uint8Array(signature), scheme, encoding }
    },
    mail: async ({ bytes, name, subject, to }) => (await run('mail.send', { bytes: toBuffer(bytes), name, ...(subject ? { subject } : {}), ...(to?.length ? { to } : {}) }, true)).done,
    scanners: async () =>
      list((await run('scan.scanners', {})).scanners)
        .filter(named)
        .map((scanner) => ({ id: scanner.id, name: scanner.name, sources: list((scanner as { sources?: unknown }).sources).filter((source): source is string => typeof source === 'string') })),
    scan: async (request = {}) =>
      list((await run('scan.acquire', request)).images)
        .filter((image): image is { name: string; mime: string; bytes: ArrayBuffer } => isRecord(image) && typeof image.name === 'string' && typeof image.mime === 'string' && isArrayBuffer(image.bytes))
        .map((image) => ({ name: image.name, mime: image.mime, bytes: new Uint8Array(image.bytes) })),
    convertToPdf: async (options = {}) =>
      list((await run('convert.toPdf', options.multiple ? { multiple: true } : {})).files)
        .filter((file): file is { name: string; bytes: ArrayBuffer } => isRecord(file) && typeof file.name === 'string' && isArrayBuffer(file.bytes))
        .map((file) => ({ name: file.name, bytes: new Uint8Array(file.bytes) })),
    policy: async () => {
      if (!has('policy.preferences')) return { preferences: {}, locked: [] }
      const answer = await run('policy.preferences', {})
      return { preferences: isRecord(answer.preferences) ? answer.preferences : {}, locked: list(answer.locked).filter((name): name is string => typeof name === 'string') }
    },
  }
}
