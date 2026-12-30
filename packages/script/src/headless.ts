/**
 * Kition's kits from Node, through `kition-kits serve`: the Kits Service API every host language
 * uses (`docs/sdk/hosts.md`). This process starts one service for a workspace folder and opens,
 * edits, and saves its files by path; the service runs each kit's headless executable and serves
 * it the files over the Kit Process Protocol (handles, staged and atomic writes, version checks). A
 * kit that serves the object model is scripted with the same proxies as a page
 * (`HeadlessDocument.model()`).
 *
 * Wire: JSON-RPC 2.0, one message per line, on the service's standard input and output.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { BatchError, parseSchema, schemaOfDescription, type BatchErrorCode, type BatchRequest, type BatchResult, type Schema } from '@kition/kdm'
import { ModelDocument, type ModelBackend, type ModelDescription, type OpenOptions } from './document'
import { kitDescriptor } from './kits'
import type { ConflictEvent, KitCommandInfo, SavedEvent } from './port'
import type { CommandMap, ModelObject } from './proxy'

/** The Kits Service API version this client speaks (`kits.initialize`'s `serviceVersion`). */
export const KITS_SERVICE_VERSION = 1

/**
 * The Kits Service's codes of `template.new`'s refusals (`KitTemplates 1.0` section 10), with the
 * reasons `template_unsupported` and `template_invalid`. The Kit Process Protocol answers them as
 * -32050 and -32051, which this service gives `kit_unavailable` and `call_timeout`.
 */
export const KITS_SERVICE_TEMPLATE_CODES = { template_unsupported: -32053, template_invalid: -32054 } as const

/** The Kits Service's code of `call_timeout`, which this client also gives a request the service did not answer. */
const CALL_TIMEOUT = -32051
/** How long the service has to start and answer `kits.initialize`. */
const START_TIMEOUT_MS = 60_000
/**
 * How long one request may take: longer than the service gives a kit (`--call-timeout-secs`, 120), as
 * a request may be several calls to a kit and waits for those before it on its document.
 */
const REQUEST_TIMEOUT_MS = 600_000
/** The longest time a timer takes: a longer one would fire at once. */
const MAX_TIMER_MS = 2 ** 31 - 1
/** The largest message the service reads, in bytes without its line end (the protocol's `MAX_MESSAGE_BYTES`). */
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024
/** How long the answers that are on their way have when the connection to the service broke. */
const LAST_ANSWERS_MS = 1_000

/** A time limit as given, in milliseconds; `Infinity` is none. */
function limit(name: string, value: number | undefined, byDefault: number): number {
  const limit = value ?? byDefault
  if (!(limit > 0)) throw new RangeError(`${name} is a number of milliseconds above 0, or Infinity: ${limit}`)
  return limit
}

/**
 * An error the service answered: `reason` is the Kit Process Protocol's (`file_conflict`,
 * `command_not_found`, …) or the service's (`kit_unavailable`, `invalid_path`, `unknown_kit`).
 */
export class KitProtocolError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: { reason?: string; detail?: string; model?: { code: BatchErrorCode; index: number | null; message: string } } & Record<string, unknown>,
  ) {
    super(data?.detail ? `${message}: ${data.detail}` : message)
    this.name = 'KitProtocolError'
  }

  get reason(): string | undefined {
    return this.data?.reason
  }
}

type Pending = { method: string; resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> | null }

/** How long a request waits for its answer; `Infinity` waits for as long as the service runs. */
export type RequestOptions = { timeoutMs?: number }

/** The service closed its side: its process says why, when this client started it. */
class ServiceGone extends Error {}

/** What is wrong with a line of the service, with the start of the line. */
function malformed(what: string, line: string): Error {
  return new Error(`kition-kits answered ${what}: ${line.length > 200 ? `${line.slice(0, 200)}…` : line}`)
}

/** What the service's schema (`kits-service.schema.json`) says of a member an answer must have. */
type Members = Record<string, (value: unknown) => boolean>
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown) => typeof value === 'string'
const isName = (value: unknown) => isText(value) && value !== ''
const isKitId = (value: unknown) => typeof value === 'string' && /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/.test(value)
const isFlag = (value: unknown) => typeof value === 'boolean'
const isList = (holds: (value: unknown) => boolean) => (value: unknown) => Array.isArray(value) && value.every(holds)
const holds = (members: Members) => (value: unknown) => isObject(value) && Object.keys(members).every((name) => members[name](value[name]))
const DOCUMENT: Members = {
  kitId: isKitId,
  documentId: isName,
  path: (value) => value === null || isName(value),
  title: isText,
  format: isText,
  readOnly: isFlag,
  dirty: isFlag,
  canUndo: isFlag,
  canRedo: isFlag,
  conflict: isFlag,
  version: (value) => Number.isInteger(value) && (value as number) >= 0,
  summary: isText,
  details: isObject,
}
const KIT: Members = { id: isKitId, name: isText, extensions: isList(isText), creates: isList(isText), installed: isFlag }
const INITIALIZED: Members = { protocolVersion: Number.isInteger, workspace: isFlag, kits: isList(holds(KIT)) }
/** A command answers the document after it, or that it closed the document, and never both. */
const closes = (result: unknown) => isObject(result) && result.closed === true
const EXECUTED: Members = { changed: isFlag }

/** The answer to `method` when it has every one of `members`; nothing may be made of another one. */
function answered<T>(method: string, answer: unknown, members: Members): T {
  const missing = Object.keys(members).find((name) => !isObject(answer) || !members[name](answer[name]))
  if (missing !== undefined) throw malformed(`${method} without a valid \`${missing}\``, JSON.stringify(answer) ?? 'nothing')
  return answer as T
}

/**
 * A JSON-RPC connection over newline-delimited messages: the service's stdout in, stdin out. A
 * request that is not answered in its time fails with the reason `call_timeout`, and its answer is
 * dropped if it still comes. An answer that is not the protocol's fails its request; a line that does
 * not say whose answer it is, and is none of the protocol, ends the connection. An error of the
 * protocol that names no request (`id: null`: the service could not read one) ends nothing: the
 * request it was about waits for its time, for ever with `Infinity`, but for the first of a connection.
 */
export class KitProtocolConnection {
  private next = 1
  private pending = new Map<number, Pending>()
  private closedWith: Error | null = null
  /** The connection broke: no request is sent any more, and those the service has are answered until `lastAnswers`. */
  private noMore: Error | null = null
  private lastAnswers: ReturnType<typeof setTimeout> | null = null
  private readonly timeoutMs: number

  /**
   * The streams are the service's from its start, and this connection's alone. `timeoutMs` is the time
   * of a request that gives none of its own; ten minutes by default.
   */
  constructor(
    input: Readable,
    private readonly output: Writable,
    options: RequestOptions = {},
  ) {
    this.timeoutMs = limit('timeoutMs', options.timeoutMs, REQUEST_TIMEOUT_MS)
    const ended = () => this.fail(new ServiceGone('kition-kits closed the connection'))
    // The lines end with the stream, after the last of them; one that is destroyed only closes.
    createInterface({ input }).on('line', (line) => this.message(line)).on('close', ended)
    input.on('error', (error: Error) => this.fail(error))
    input.on('close', ended)
    // The service is gone, or closed its input: what is written now reaches nobody. A stream that was
    // ended is not broken: the service answers what it was asked before that, however long it takes.
    output.on('error', (error: Error) => this.broken(`cannot write to kition-kits: ${error.message}`))
    output.on('close', () => output.writableFinished || this.broken('kition-kits takes no more requests'))
  }

  /**
   * Sends a request; answers its `result`, or throws its `error` as a `KitProtocolError`. One that is
   * larger than the service reads (64 MiB) is not sent: the service could not say which one it refused.
   */
  request<T = unknown>(method: string, params: object = {}, options: RequestOptions = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const gone = this.closedWith ?? this.noMore ?? (this.output.writable ? null : new ServiceGone('kition-kits takes no more requests'))
      if (gone) throw gone
      const timeoutMs = limit('timeoutMs', options.timeoutMs, this.timeoutMs)
      // Taken before `params` is written out, which may run code that makes a request of its own.
      const id = this.next++
      const line = JSON.stringify({ jsonrpc: '2.0', id, method, params })
      const bytes = Buffer.byteLength(line)
      if (bytes > MAX_MESSAGE_BYTES) throw new RangeError(`${method} was not sent: its message has ${bytes} bytes, and kition-kits reads at most ${MAX_MESSAGE_BYTES}`)
      const late = () =>
        this.take(id)?.reject(new KitProtocolError(CALL_TIMEOUT, 'the call took too long', { reason: 'call_timeout', detail: `kition-kits did not answer ${method} in ${timeoutMs} ms` }))
      const timer = timeoutMs > MAX_TIMER_MS ? null : setTimeout(late, timeoutMs)
      this.pending.set(id, { method, resolve: resolve as (value: unknown) => void, reject, timer })
      this.output.write(`${line}\n`)
    })
  }

  /** Ends the connection: the service shuts its kits down and exits. */
  close() {
    this.fail(new Error('the connection is closed'))
    this.output.end()
  }

  /** The request `id` while it waits, which it no longer does then. */
  private take(id: number): Pending | undefined {
    const pending = this.pending.get(id)
    if (pending?.timer) clearTimeout(pending.timer)
    this.pending.delete(id)
    return pending
  }

  private message(line: string) {
    if (this.closedWith || line.trim() === '') return
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      return this.fail(malformed('a line that is not JSON', line))
    }
    if (!isObject(message)) return this.fail(malformed('a line that is no message', line))
    const { id, error } = message
    const waits = typeof id === 'number' && this.pending.has(id)
    // Answers come as they finish; each carries its request's id. One that is late has no request any
    // more, and is nothing to anybody, whatever is in it.
    if (!waits && Number.isInteger(id) && (id as number) >= 1 && (id as number) < this.next) return
    if (message.jsonrpc !== '2.0') {
      const wrong = malformed(waits ? `${this.pending.get(id)?.method} with a message that is not JSON-RPC 2.0` : 'a message that is not JSON-RPC 2.0', line)
      return waits ? this.take(id)?.reject(wrong) : this.fail(wrong)
    }
    // A notification asks for nothing, and this version of the service makes no requests.
    if (typeof message.method === 'string' && !waits) return
    const refusal = isObject(error) && typeof error.code === 'number' && typeof error.message === 'string'
      ? new KitProtocolError(error.code, error.message, (error.data ?? undefined) as KitProtocolError['data'])
      : null
    // The service could not read a request, does not say which, and goes on with the next one. Of one
    // request in all it was that one; else it may be of any, also of one whose time ran out.
    if (id === null && refusal) return this.next === 2 ? this.take(1)?.reject(refusal) : undefined
    const pending = waits ? this.take(id) : undefined
    if (!pending) return this.fail(refusal ?? malformed('a request that was not made', line))
    if (message.method !== undefined) pending.reject(malformed(`${pending.method} with a request`, line))
    else if (error !== undefined && 'result' in message) pending.reject(malformed(`${pending.method} with both a result and an error`, line))
    else if (refusal) pending.reject(refusal)
    else if (error === undefined && 'result' in message) pending.resolve(message.result)
    else pending.reject(malformed(`${pending.method} with neither a result nor an error`, line))
  }

  /** The service reads no more: no request is sent any more, and those it has are answered soon or not at all. */
  private broken(why: string) {
    if (this.closedWith || this.noMore) return
    const error = new ServiceGone(why)
    this.noMore = error
    this.lastAnswers = setTimeout(() => this.fail(error), LAST_ANSWERS_MS)
  }

  private fail(error: Error) {
    if (!this.closedWith) this.closedWith = error
    if (this.lastAnswers) clearTimeout(this.lastAnswers)
    for (const id of [...this.pending.keys()]) this.take(id)?.reject(error)
  }
}

/** Ends the service's process: asked first, and stopped when it has not gone two seconds later. */
async function stop(child: ChildProcess): Promise<void> {
  // One that never started, or that is gone, has nothing to end.
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  child.kill()
  const timer = setTimeout(() => child.kill('SIGKILL'), 2_000)
  await exited
  clearTimeout(timer)
}

/** A document open in a kit, as the service reports it. */
export type HeadlessDocumentState = {
  kitId: string
  documentId: string
  /** The workspace path, `/`-separated. */
  path: string | null
  title: string
  format: string
  readOnly: boolean
  /** The file opens only with a password: nothing is kept beside it (no history, no draft); absent: anybody opens it. */
  encrypted?: boolean
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  /** The file changed under unsaved edits: `save()` fails `file_conflict`; `reload()` or `saveAs()`. */
  conflict: boolean
  /** Counts the kit's changes, so a view knows when to refresh. */
  version: number
  summary: string
  details: Record<string, unknown>
}

/** A kit the service knows (`kits.list`). */
export type KitStatus = { id: string; name: string; extensions: string[]; creates: string[]; installed: boolean }

export type LaunchOptions = {
  /** The workspace folder: every path is relative to it, and no file outside it is reached. */
  workspace: string
  /** A folder with one folder per kit holding its `kit.json` (an SDK bundle's `kits/`). */
  kitsDir?: string
  /** Kit executables, each found with the `kit.json` above it that names it. */
  kits?: string[]
  /**
   * Folders whose fonts the kits are lent, before those installed on this machine: a document that
   * names one is drawn and exported with it. Each must be there.
   */
  fonts?: string[]
  /** The `kition-kits` executable: `KITION_KITS` by default, else `kition-kits` on the PATH. */
  executable?: string
  /**
   * Extra environment for the service. Its kits start with the launch environment of the Kit Process
   * Protocol (section 3): a private folder for their current folder, home and temporary folder,
   * and of these variables only `KITION_RESOURCES_DIR`, `SOURCE_DATE_EPOCH`, `RUST_LOG`,
   * `RUST_BACKTRACE` and the `KITION_KIT_*` ones.
   */
  env?: Record<string, string>
  /** `inherit` shows the service's and the kits' stderr; `ignore` (default) drops it. */
  stderr?: 'inherit' | 'ignore'
  /** How long the service has to start and answer; it is stopped when it does not. A minute by default; `Infinity` is no limit. */
  startTimeoutMs?: number
  /**
   * How long one request may take: one that takes longer fails with the reason `call_timeout`, and
   * may have changed the document or its file all the same. Ten minutes by default, more than the
   * service gives a kit; `Infinity` is no limit.
   */
  requestTimeoutMs?: number
}

export type HeadlessOpenOptions = {
  /** For a file that does not exist yet: options for the kit's new document (`width`, …). */
  create?: { options?: Record<string, unknown> }
  /** For an encrypted file: its password, which the service keeps in memory while it runs. */
  password?: string
}

/** The options of `KitsService.templateNew` (`KitTemplates 1.0` TI5). */
export type TemplateNewOptions = {
  /** The kit that makes the document (`kit.doc`); by default the kit that opens the template. */
  kit?: string
  /** The author's name and the title, written in formats that hold them. */
  properties?: { author?: string; title?: string }
  /** Keep the template's comments; `drop` by default. */
  comments?: 'keep' | 'drop'
  /** A package (absolute, or relative to the workspace) whose objects give attachment bytes. */
  assets?: string
}

/** An attachment a new document refers to (`kition-asset:<sha256>`). */
export type TemplateAsset = { asset: string; mime: string; name?: string; size?: number }

/**
 * What `KitsService.templateNew` made: the file's name and committed version, the format written,
 * what the document format could not hold, the attachments copied with it and those no package
 * held (which never fail), and the properties written. No id: the file is a new document.
 */
export type TemplateNewResult = {
  name: string
  version: string
  format: string
  lossy: Array<{ code: string; detail: string }>
  assets: { copied: TemplateAsset[]; missing: TemplateAsset[] }
  properties?: { author?: string; title?: string }
}

/** `kition-kits serve` for one workspace, with this process as its host. */
export class KitsService {
  private constructor(
    readonly connection: KitProtocolConnection,
    readonly workspace: string,
    readonly kits: KitStatus[],
    private readonly child: ChildProcess | null,
  ) {}

  /**
   * Starts `kition-kits serve` on `options.workspace` and initializes it. A service that does not
   * answer in `options.startTimeoutMs`, or answers something else than the protocol, is stopped.
   */
  static async launch(options: LaunchOptions): Promise<KitsService> {
    const workspace = resolve(options.workspace)
    const startTimeoutMs = limit('startTimeoutMs', options.startTimeoutMs, START_TIMEOUT_MS)
    const requestTimeoutMs = limit('requestTimeoutMs', options.requestTimeoutMs, REQUEST_TIMEOUT_MS)
    const args = ['serve', '--workspace', workspace]
    if (options.kitsDir) args.push('--kits-dir', resolve(options.kitsDir))
    for (const kit of options.kits ?? []) args.push('--kit', resolve(kit))
    for (const folder of options.fonts ?? []) args.push('--fonts', resolve(folder))
    const executable = options.executable ?? process.env.KITION_KITS ?? 'kition-kits'
    const child = spawn(executable, args, { env: { ...process.env, ...options.env }, stdio: ['pipe', 'pipe', options.stderr ?? 'ignore'] })
    // Why the service stopped, when it stopped before answering: its output may close first.
    const stopped = new Promise<Error>((resolve) => {
      child.once('error', (error) => resolve(new Error(`cannot start ${executable}: ${error.message}`)))
      child.once('exit', (code) => resolve(new Error(`${executable} exited (${code}) before it answered`)))
    })
    const connection = new KitProtocolConnection(child.stdout!, child.stdin!, { timeoutMs: requestTimeoutMs })
    try {
      return await Promise.race([KitsService.connect(connection, workspace, child, { timeoutMs: startTimeoutMs }), stopped.then((error) => Promise.reject(error))])
    } catch (error) {
      const why = error instanceof ServiceGone ? await Promise.race([stopped, new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000))]) : null
      connection.close()
      await stop(child)
      throw why ?? error
    }
  }

  /** Initializes a service over an existing connection (tests, or one another process started). */
  static async connect(connection: KitProtocolConnection, workspace: string, child: ChildProcess | null = null, options: RequestOptions = {}): Promise<KitsService> {
    const answer = await connection.request<{ serviceVersion?: unknown } | null>('kits.initialize', { client: { name: '@kition/sdk/script', version: '0' } }, options)
    try {
      if (typeof answer?.serviceVersion !== 'number') throw malformed('kits.initialize without its version', JSON.stringify(answer))
      if (answer.serviceVersion !== KITS_SERVICE_VERSION) throw new Error(`kition-kits speaks Kits Service API ${answer.serviceVersion}; this client speaks ${KITS_SERVICE_VERSION}`)
      const { kits } = answered<{ kits: KitStatus[] }>('kits.initialize', answer, INITIALIZED)
      return new KitsService(connection, resolve(workspace), kits, child)
    } catch (error) {
      connection.close()
      throw error
    }
  }

  /** The workspace path of `path` (absolute, or already relative to the workspace). */
  private relative(path: string): string {
    return relative(this.workspace, resolve(this.workspace, path)).split(sep).join('/')
  }

  /**
   * Opens the workspace file `path` in the kit that handles its extension. An encrypted file needs
   * its `password`: without it the code is `password_required`, with a wrong one `password_incorrect`.
   */
  async open(path: string, options: Pick<HeadlessOpenOptions, 'password'> = {}): Promise<HeadlessDocument> {
    const state = await this.connection.request('documents.open', { path: this.relative(path), ...(options.password === undefined ? {} : { password: options.password }) })
    return new HeadlessDocument(this, answered('documents.open', state, DOCUMENT))
  }

  /**
   * A new document at `path`, saved so the file exists. A new file never replaces one: when
   * `path` exists, the next free name (`Title 2.kslide`) is used; the document's `state.path` says.
   */
  async create(path: string, options: HeadlessOpenOptions['create'] = {}): Promise<HeadlessDocument> {
    const state = await this.connection.request('documents.create', { path: this.relative(path), options: options.options ?? {} })
    return new HeadlessDocument(this, answered('documents.create', state, DOCUMENT))
  }

  /**
   * A new document at `path` made from the workspace file `template` (a document of the kit, or a
   * package of one), as `kition template new` makes it: the kit writes the document, or a package of
   * it with the attachments it refers to, in the format a template format instantiates as. `path`
   * must not exist; nothing is written when the kit refuses (`template_unsupported`,
   * `template_invalid`, codes `KITS_SERVICE_TEMPLATE_CODES`), or does not list the feature
   * `template.instantiate` (`template_unsupported`).
   */
  async templateNew(template: string, path: string, options: TemplateNewOptions = {}): Promise<TemplateNewResult> {
    const { assets, ...rest } = options
    return this.connection.request<TemplateNewResult>('template.new', {
      template: this.relative(template),
      path: this.relative(path),
      ...rest,
      ...(assets ? { assets: this.relative(assets) } : {}),
    })
  }

  /** Ends the service, which shuts its kits down (documents close unsaved), and waits for it. */
  async shutdown(): Promise<void> {
    this.connection.close()
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
    const timer = setTimeout(() => void stop(child), 10_000)
    await exited
    clearTimeout(timer)
  }
}

/**
 * One document open in a kit. Several answers may arrive at once: each state is taken in the very step
 * its request resolves in, never after another `await`, so the state is that of the answer that came last.
 */
export class HeadlessDocument {
  private readonly savedListeners = new Set<(event: SavedEvent) => void>()
  private readonly conflictListeners = new Set<(event: ConflictEvent) => void>()

  constructor(
    readonly service: KitsService,
    private current: HeadlessDocumentState,
  ) {}

  get id(): string {
    return this.current.documentId
  }

  get kitId(): string {
    return this.current.kitId
  }

  /** The document's state as the service last answered it. */
  get state(): HeadlessDocumentState {
    return this.current
  }

  /** Asks the service for the document's state again. */
  async refresh(): Promise<HeadlessDocumentState> {
    this.current = answered('documents.get', await this.request('documents.get'), DOCUMENT)
    return this.current
  }

  /**
   * The object model over this document, served by the kit (`model.describe`, `model.batch`).
   * The schema is the one registered for the kit (`@kition/script/kits/*`), else the kit's own
   * (`model.describe`).
   */
  async model<Root extends ModelObject = ModelObject, C extends CommandMap = CommandMap>(options: OpenOptions = {}): Promise<ModelDocument<Root, C>> {
    const schema: Schema | object | undefined = options.schema ?? kitDescriptor(this.kitId)?.schema
    const parsed = schema ? parseSchema(schema) : schemaOfDescription(await this.request<ModelDescription>('model.describe'))
    return new ModelDocument<Root, C>(headlessBackend(this, parsed), options.origin)
  }

  /** `command.list` for this document. */
  async commands(): Promise<KitCommandInfo[]> {
    const answer = await this.request<{ commands: KitCommandInfo[] }>('command.list')
    return answer.commands
  }

  /**
   * Runs a command outside the object model: as the host's person (`user`), the agent, or the
   * host itself on the person's behalf (`system`, by the host feature `originLabel`, `emailsync`).
   * A `system` change is no undo step: neither the person's undo nor an agent's takes it back.
   */
  async execute(command: string, params: Record<string, unknown> = {}, origin: 'user' | 'agent' | 'system' = 'user', originLabel?: string): Promise<unknown> {
    const answer = await this.request('command.execute', { command, params, origin, ...(originLabel ? { originLabel } : {}) })
    const { result, document } = answered<{ result?: unknown; document?: unknown }>('command.execute', answer, EXECUTED)
    // A command that closed the document leaves none to tell of.
    if (!closes(result)) this.current = answered('command.execute', document, DOCUMENT)
    else if (document !== undefined) throw malformed('command.execute with a document that the command closed', JSON.stringify(answer))
    return result
  }

  /**
   * Writes the document to its file. The save commits only while the file is the version the
   * kit read: a file changed meanwhile is a `KitProtocolError` with reason `file_conflict`.
   */
  async save(): Promise<void> {
    try {
      this.current = answered('documents.save', await this.request('documents.save'), DOCUMENT)
    } catch (error) {
      if (error instanceof KitProtocolError && error.reason === 'file_conflict') for (const listener of [...this.conflictListeners]) listener({ message: error.message })
      throw error
    }
    this.saved()
  }

  /** Writes it to the workspace file `path`, in `format` or the file's; the document then lives there. */
  async saveAs(path: string, format?: string): Promise<void> {
    const to = relative(this.service.workspace, resolve(this.service.workspace, path)).split(sep).join('/')
    this.current = answered('documents.saveAs', await this.request('documents.saveAs', { path: to, ...(format ? { format } : {}) }), DOCUMENT)
    this.saved()
  }

  /** Reads the file again, dropping unsaved edits: resolves a conflict in favour of the file. */
  async reload(): Promise<void> {
    this.current = answered('documents.reload', await this.request('documents.reload'), DOCUMENT)
  }

  async close(discardChanges = false): Promise<void> {
    await this.request('documents.close', { discardChanges })
  }

  /** Hears this document's saves made through this handle. */
  onSaved(listener: (event: SavedEvent) => void): () => void {
    this.savedListeners.add(listener)
    return () => {
      this.savedListeners.delete(listener)
    }
  }

  /** Hears this handle's saves refused because the file changed since the kit read it. */
  onConflict(listener: (event: ConflictEvent) => void): () => void {
    this.conflictListeners.add(listener)
    return () => {
      this.conflictListeners.delete(listener)
    }
  }

  private saved() {
    for (const listener of [...this.savedListeners]) listener({ version: null, ...(this.current.path ? { uri: this.current.path } : {}) })
  }

  request<T>(method: string, params: object = {}, options: RequestOptions = {}): Promise<T> {
    return this.service.connection.request<T>(method, { kit: this.kitId, documentId: this.id, ...params }, options)
  }
}

/** The kit's object model as a `ModelBackend`: every batch is one `model.batch`. */
function headlessBackend(document: HeadlessDocument, schema: Schema): ModelBackend {
  const call = async <T>(method: string, params: object): Promise<T> => {
    try {
      return await document.request<T>(method, params)
    } catch (error) {
      const model = error instanceof KitProtocolError ? error.data?.model : undefined
      throw model ? new BatchError(model.code, model.index, model.message) : error
    }
  }
  return {
    kitId: document.kitId,
    schema,
    batch: async (request: BatchRequest) => {
      const answer = await call<BatchResult>('model.batch', request)
      if ((request.ops?.length ?? 0) > 0) await document.refresh()
      return answer
    },
    describe: () => call<ModelDescription>('model.describe', {}),
    commands: () => document.commands(),
    version: () => null,
    // Saves through this handle (`uri` is the file's workspace path), and saves refused because
    // the file changed meanwhile.
    events: ['saved', 'conflict'],
    on: (event, listener) => {
      if (event === 'saved') return document.onSaved(listener as (event: SavedEvent) => void)
      if (event === 'conflict') return document.onConflict(listener as (event: ConflictEvent) => void)
      return () => undefined
    },
  }
}

export type OpenHeadlessOptions = Omit<LaunchOptions, 'workspace' | 'kits'> &
  HeadlessOpenOptions & {
    /** The workspace folder; the file's folder by default. */
    workspace?: string
  }

/** A document in a service this call started: `shutdown()` stops it and its kits. */
export type OpenedHeadless = HeadlessDocument & { shutdown: () => Promise<void> }

/**
 * Starts `kition-kits serve` with the kit executable `binary` and opens `file` in it; a file that
 * does not exist yet is created by the kit for its extension, and saved.
 */
export async function openHeadless(binary: string, file: string, options: OpenHeadlessOptions = {}): Promise<OpenedHeadless> {
  const path = resolve(file)
  const service = await KitsService.launch({ ...options, kits: [binary], workspace: options.workspace ?? dirname(path) })
  try {
    const document = existsSync(path) ? await service.open(path, options) : await service.create(path, options.create)
    return Object.assign(document, { shutdown: () => service.shutdown() })
  } catch (error) {
    await service.shutdown()
    throw error
  }
}
