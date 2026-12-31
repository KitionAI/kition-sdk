/**
 * The embed server (docs/platform/url-embedding.md): `createEmbedServer(config)` answers a
 * Node `http` request handler.
 *
 * - `GET /v1/open?token=ko1…` verifies the integrator's open token (D-U1) and answers the editor
 *   page with a session (D-U2). `&toolbar=none` shows the document without the kit's ribbon
 *   tabs: a choice of interface, not a permission, so it is not part of the signed token.
 * - `GET /v1/file`, `GET /v1/file/stamp`, `PUT /v1/file`, `GET|PUT /v1/document-data` (bearer:
 *   the session) read and write through the integrator's signed callbacks (D-U3), under the
 *   token's permissions (D-U4): the file at `{callbackUrl}/files/{file}`, its document data (the
 *   KDM state and the comments part, committed together) at `{callbackUrl}/files/{file}/data`.
 *
 * The document data travels as one body (`documentDataBody`): the KDM state's length (4 bytes,
 * big-endian; 0 when there is none), the KDM state (the snapshot's length, 4 bytes big-endian, the
 * snapshot, the blobs), then the comments part: its JSON (`kition-comments/1`), the JSON `null` when
 * there is none (a commit deletes the kept one), or nothing when a commit leaves it out (the editor
 * made no part, e.g. the kept one is another kit's: the integrator keeps the part it has, and answers
 * it with the next read). `x-kition-file-stamp` is the version of the file the data belongs to, and
 * `x-kition-data-version` the data's own version, which a commit names as `if-match` (or
 * `if-none-match: *` when none was kept); the integrator answers a commit `{ version }`, `409` with
 * the kept `x-kition-data-version` when it is not the one named, and `501` when it keeps no
 * document data.
 * - `GET /assets/embed/…` serves `@kition/embed`'s built module.
 */
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeOpenToken, OpenTokenError, verifyOpenToken, type OpenTokenKey } from '@kition/sync/openToken'
import { COMMENTS_PART_LIMIT, parseKitionComments } from '@kition/kit-ui-protocol'
import { callbackHeaders, NAME_HEADER, VERSION_HEADER } from './callbacks'
import { commentsBy, CommentsRefusal } from './comments'
import { editorPage } from './page'
import { makeSession, readSession, type Session } from './session'

export type Integrator = {
  /** The issuer its open tokens name (`iss`). */
  iss: string
  /** Its keys: each bound to its tenant and to `iss`. */
  keys: OpenTokenKey[]
  /** Where its callbacks are (`{callbackUrl}/files/{file}`). */
  callbackUrl: string
  /** The secret callbacks are signed with (shared with the integrator). */
  secret: string
  /** Origins allowed to frame the editor (`frame-ancestors`). */
  origins: string[]
}

export type KitRoute = { id: string; path: string; extensions: string[] }

export type EmbedServerConfig = {
  /** The service's id: the `aud` its open tokens name. */
  id: string
  /** Signs sessions; at least 32 characters, never shared. */
  secret: string
  integrators: Integrator[]
  /** Which kit opens which files, by name extension; `path` is the kit package under `kitsUrl`. */
  kits: KitRoute[]
  /** Where kit packages are served: another origin than the service's (EM4). */
  kitsUrl: string
  /** Reads a kit package's `kit.json` (`path`: under `kitsUrl`); default: asks `kitsUrl` for it. */
  kitManifest?: (path: string) => Promise<unknown>
  /** `@kition/embed`'s built module directory (its `dist`); default: the installed `@kition/embed`'s. */
  embedDir?: string
  /** A session's life, seconds (default 8 hours). */
  sessionTtl?: number
  /** The largest document or KDM state a page may write, bytes (default 256 MiB). */
  maxBytes?: number
  fetch?: typeof fetch
  now?: () => number
}

const TYPES: Record<string, string> = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.map': 'application/json', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json' }

/** The installed `@kition/embed`'s `dist` (its module is `dist/index.js`). */
function installedEmbedDir() {
  try {
    return dirname(fileURLToPath(import.meta.resolve('@kition/embed')))
  } catch {
    throw new Error('@kition/embed is not installed next to @kition/embed-server: install it, or set embedDir')
  }
}

class Refusal extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/** What is kept is of another version than the one the page named: answered `409`, with the kept one in `header`. */
class Conflict extends Error {
  constructor(readonly header: string, readonly version: string | null) {
    super('changed elsewhere')
  }
}

const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === 'string')

/** How long a kit's `kit.json` is taken as read, seconds. */
const MANIFEST_SECS = 300

async function body(request: IncomingMessage, max: number) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    if (size > max) throw new Refusal(413, 'too large')
    chunks.push(chunk as Buffer)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

export function createEmbedServer(config: EmbedServerConfig) {
  if (config.secret.length < 32) throw new Error('the session secret needs at least 32 characters')
  const kitsOrigin = new URL(config.kitsUrl).origin
  const call = config.fetch ?? fetch
  const now = config.now ?? (() => Math.floor(Date.now() / 1000))
  const maxBytes = config.maxBytes ?? 256 * 1024 * 1024
  const embedDir = config.embedDir ?? installedEmbedDir()
  const integrator = (iss: string) => config.integrators.find((candidate) => candidate.iss === iss)

  /** Each kit's formats whose comments are in the comments part alone (`collaboration.comments.home`), and when that was read. */
  const homes = new Map<string, { at: number; extensions: string[] }>()

  /**
   * Whether the comments of `session`'s file are in the comments part alone, by the name the file was
   * opened with and its kit's `kit.json`. Refuses where they do not say: what a commenter may write is
   * not known then.
   */
  async function commentsAtHome(session: Session) {
    const extension = extname(session.fileName ?? '').toLowerCase()
    const kit = config.kits.find((route) => route.id === session.kit)
    if (!kit?.extensions.includes(extension)) throw new Refusal(403, 'this comment is not kept: open the file again')
    let home = homes.get(kit.id)
    if (!home || now() - home.at >= MANIFEST_SECS) {
      const path = `${kit.path.replace(/[?#].*$/, '').replace(/\/$/, '')}/kit.json`
      const fetched = async () => {
        const answer = await call(new URL(path, config.kitsUrl), { signal: AbortSignal.timeout(10_000) })
        return answer.ok ? ((await answer.json()) as unknown) : null
      }
      const read = config.kitManifest ?? fetched
      const manifest = (await read(path).catch(() => null)) as { id?: unknown; collaboration?: { comments?: { home?: unknown } } } | null
      const declared = manifest?.collaboration?.comments?.home
      const listed = declared === undefined ? [] : declared
      if (manifest?.id !== kit.id || !isTexts(listed)) throw new Refusal(502, `the kit.json of ${kit.id} does not read, so this comment is not kept`)
      home = { at: now(), extensions: listed.map((entry) => `.${entry.replace(/^\./, '').toLowerCase()}`) }
      homes.set(kit.id, home)
    }
    return home.extensions.includes(extension)
  }

  /**
   * What is written for a person who may only comment and sent `parts`, in a file whose comments are in the
   * comments part alone: the document data as it is kept, its KDM state and that state's file version too,
   * with this person's comments in the part (`commentsBy`). It goes over the version that was read here,
   * which is the one the page named (`409` otherwise). A part whose last comment is deleted stays, without
   * threads: the KDM state or the file may hold the comment still. Without a kept part that says `home`,
   * comments may be where only an engine reads them: what the page sent is written, beside the kept KDM state
   * when it sent none.
   */
  async function commentsWrite(session: Session, parts: DocumentParts, request: IncomingMessage) {
    const read = await callback(session, 'GET', '/data', null)
    if (read.status === 501) throw new Refusal(501, 'the integrator keeps no document data')
    if (!read.ok && read.status !== 404) throw new Refusal(502, `the integrator answered ${read.status}`)
    const version = read.ok ? read.headers.get(DATA_VERSION_HEADER) : null
    if (read.ok && !version) throw new Refusal(502, 'the integrator answered document data without a version')
    if (version ? request.headers['if-match'] !== version : request.headers['if-none-match'] !== '*') throw new Conflict(DATA_VERSION_HEADER, version)
    const kept: DocumentParts | null = read.ok ? splitDocumentData(new Uint8Array(await read.arrayBuffer())) : { kdmState: null }
    const stored = kept?.comments ? parseKitionComments(JSON.parse(new TextDecoder().decode(kept.comments))) : null
    if (!kept || (kept.comments && !stored)) throw new Refusal(502, 'the integrator answered document data that does not read, and nothing is written over it')
    const part = stored?.role === 'home' ? stored : null
    let next = parts.comments
    if (part) {
      if (next === undefined) throw new Refusal(400, 'this session writes comments, and the body has none')
      next = new TextEncoder().encode(JSON.stringify(commentsBy({ id: session.sub, name: session.name || session.sub }, next, part, now())))
      if (next.length > COMMENTS_PART_LIMIT) throw new Refusal(413, `the comments are more than ${COMMENTS_PART_LIMIT} bytes with those that are kept`)
    }
    const state = part || !parts.kdmState ? kept.kdmState : null
    const stamp = state ? read.headers.get(FILE_STAMP_HEADER) : request.headers[FILE_STAMP_HEADER]
    // Said to be of the file as it is now, an older KDM state would open over the file's own text.
    if (state && !stamp) throw new Refusal(502, 'the integrator answered a KDM state without the version of the file that it is of, and nothing is written beside it')
    return {
      payload: documentDataBody(state ?? (part ? null : parts.kdmState), next),
      headers: { ...(version ? { 'if-match': version } : { 'if-none-match': '*' }), ...(typeof stamp === 'string' ? { [FILE_STAMP_HEADER]: stamp } : {}) },
    }
  }

  /** One signed callback for `session`'s file (`suffix`: '' or '/data'). */
  async function callback(session: Session, method: string, suffix: string, payload: Uint8Array | null, headers: Record<string, string> = {}) {
    const target = integrator(session.iss)
    if (!target) throw new Refusal(401, 'unknown integrator')
    const url = new URL(`${target.callbackUrl.replace(/\/$/, '')}/files/${encodeURIComponent(session.file)}${suffix}`)
    const signed = callbackHeaders(target.secret, method, url.pathname + url.search, payload, { subject: session.sub, docKey: session.docKey }, now())
    return call(url, { method, headers: { ...headers, ...signed }, ...(payload ? { body: payload as BodyInit } : {}) })
  }

  async function open(token: string | null, toolbar: string | null, response: ServerResponse) {
    if (toolbar !== null && toolbar !== 'none' && toolbar !== 'full') throw new Refusal(400, 'toolbar is none or full')
    if (!token) throw new Refusal(400, 'no token')
    let claims
    try {
      const target = integrator(decodeOpenToken(token).iss)
      if (!target) throw new OpenTokenError('unknown-key')
      claims = await verifyOpenToken(token, target.keys, config.id, now())
    } catch (error) {
      throw new Refusal(401, error instanceof OpenTokenError ? `open token refused: ${error.code}` : 'open token refused')
    }
    const target = integrator(claims.iss)!
    const probe: Session = { iss: claims.iss, tenant: claims.tenant, sub: claims.sub, name: claims.name, file: claims.file, version: claims.version, docKey: claims.doc_key, perms: claims.perms, watermark: claims.watermark, kit: '', exp: 0 }
    const head = await callback(probe, 'HEAD', '', null)
    if (head.status === 404) throw new Refusal(404, 'no such file')
    if (!head.ok) throw new Refusal(502, `the integrator answered ${head.status}`)
    const name = head.headers.get(NAME_HEADER) || claims.file
    const ext = extname(name).toLowerCase()
    const kit = config.kits.find((route) => route.extensions.includes(ext))
    if (!kit) throw new Refusal(415, `no kit opens ${ext || 'this file'}`)
    const session: Session = { ...probe, fileName: name, version: head.headers.get(VERSION_HEADER) ?? claims.version, kit: kit.id, exp: now() + (config.sessionTtl ?? 8 * 3600) }
    const nonce = randomBytes(16).toString('base64')
    const html = editorPage({ session: makeSession(config.secret, session), claims: session, kitUrl: new URL(kit.path, config.kitsUrl).href, toolbar: toolbar === 'none' ? 'none' : 'full', embedModule: '/assets/embed/index.js', nonce, title: name })
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': [
        "default-src 'none'",
        `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`,
        `style-src 'nonce-${nonce}'`,
        "connect-src 'self'",
        `frame-src ${kitsOrigin}`,
        "img-src 'self' data: blob:",
        "base-uri 'none'",
        "form-action 'none'",
        `frame-ancestors ${target.origins.length ? target.origins.join(' ') : "'none'"}`,
      ].join('; '),
    })
    response.end(html)
  }

  async function file(request: IncomingMessage, response: ServerResponse, path: string) {
    const bearer = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1]
    const session = readSession(config.secret, bearer, now())
    if (!session) throw new Refusal(401, 'no session')
    if (request.method === 'GET' && path === '/v1/file') {
      const read = await callback(session, 'GET', '', null)
      if (!read.ok) throw new Refusal(read.status === 404 ? 404 : 502, `the integrator answered ${read.status}`)
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', [VERSION_HEADER]: read.headers.get(VERSION_HEADER) ?? '' })
      response.end(Buffer.from(await read.arrayBuffer()))
      return
    }
    if (request.method === 'GET' && path === '/v1/file/stamp') {
      const head = await callback(session, 'HEAD', '', null)
      if (head.status === 404) return json(response, 200, { version: null })
      if (!head.ok) throw new Refusal(502, `the integrator answered ${head.status}`)
      return json(response, 200, { version: head.headers.get(VERSION_HEADER) })
    }
    if (request.method === 'PUT' && (path === '/v1/file' || path === DATA_PATH)) {
      const data = path === DATA_PATH
      // A person who may only comment saves the document data, where their comments are, never the file.
      if (!session.perms.edit && !(data && session.perms.comment)) throw new Refusal(403, session.perms.comment ? 'this session may only comment' : 'this session is read-only')
      let payload = await body(request, maxBytes)
      const parts = data ? splitDocumentData(payload) : null
      if (data && !parts) throw new Refusal(400, 'the document data is the KDM state\'s length, the KDM state, then the comments part (JSON, `null`, or nothing)')
      let headers: Record<string, string> = {}
      for (const name of data ? ['if-match', 'if-none-match', FILE_STAMP_HEADER] : ['if-match']) {
        const value = request.headers[name]
        if (typeof value === 'string') headers[name] = value
      }
      if (parts && !session.perms.edit && (await commentsAtHome(session))) {
        ;({ payload, headers } = await commentsWrite(session, parts, request))
      }
      const written = await callback(session, 'PUT', data ? '/data' : '', payload, headers)
      if (written.status === 409) {
        const kept = data ? DATA_VERSION_HEADER : VERSION_HEADER
        throw new Conflict(kept, written.headers.get(kept))
      }
      if (data && written.status === 501) throw new Refusal(501, 'the integrator keeps no document data')
      if (!written.ok) throw new Refusal(502, `the integrator answered ${written.status}`)
      const answer = (await written.json().catch(() => ({}))) as { version?: unknown }
      if (typeof answer.version !== 'string') throw new Refusal(502, 'the integrator answered no version')
      return json(response, 200, { version: answer.version })
    }
    if (request.method === 'GET' && path === DATA_PATH) {
      const read = await callback(session, 'GET', '/data', null)
      if (read.status === 404 || read.status === 501) throw new Refusal(read.status, 'no document data')
      if (!read.ok) throw new Refusal(502, `the integrator answered ${read.status}`)
      const payload = new Uint8Array(await read.arrayBuffer())
      if (!splitDocumentData(payload)) throw new Refusal(502, 'the integrator answered document data that does not read')
      response.writeHead(200, {
        'content-type': 'application/octet-stream',
        'cache-control': 'no-store',
        [FILE_STAMP_HEADER]: read.headers.get(FILE_STAMP_HEADER) ?? '',
        [DATA_VERSION_HEADER]: read.headers.get(DATA_VERSION_HEADER) ?? '',
      })
      response.end(Buffer.from(payload))
      return
    }
    throw new Refusal(404, 'not found')
  }

  async function asset(path: string, response: ServerResponse) {
    const relative = normalize(decodeURIComponent(path.slice('/assets/embed/'.length)))
    if (relative.startsWith('..') || relative.includes(`${sep}..`) || relative.startsWith(sep)) throw new Refusal(404, 'not found')
    const bytes = await readFile(join(embedDir, relative)).catch(() => null)
    if (!bytes) throw new Refusal(404, 'not found')
    response.writeHead(200, { 'content-type': TYPES[extname(relative)] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=300' })
    response.end(bytes)
  }

  return async function handle(request: IncomingMessage, response: ServerResponse) {
    try {
      const url = new URL(request.url ?? '/', 'http://service')
      if (request.method === 'GET' && url.pathname === '/v1/open') return await open(url.searchParams.get('token'), url.searchParams.get('toolbar'), response)
      if (url.pathname.startsWith('/v1/')) return await file(request, response, url.pathname)
      if (request.method === 'GET' && url.pathname.startsWith('/assets/embed/')) return await asset(url.pathname, response)
      throw new Refusal(404, 'not found')
    } catch (error) {
      if (error instanceof Conflict) {
        response.writeHead(409, { [error.header]: error.version ?? '' })
        response.end()
        return
      }
      const refusal = error instanceof Refusal || error instanceof CommentsRefusal ? error : null
      const status = refusal?.status ?? 500
      if (!refusal) console.error('[kition-embed-server]', error)
      if (!response.headersSent) json(response, status, { error: refusal?.message ?? 'failed' })
      else response.end()
    }
  }
}

/** The service's route of a session's document data, and the headers that go with it. */
const DATA_PATH = '/v1/document-data'
export const FILE_STAMP_HEADER = 'x-kition-file-stamp'
export const DATA_VERSION_HEADER = 'x-kition-data-version'

/** The comments section of a document data body that says there is no comments part (a commit deletes the kept one). */
const NO_COMMENTS = new TextEncoder().encode('null')

/**
 * A document data body (see the module's notes): the KDM state's length (4 bytes, big-endian; 0:
 * none), the KDM state, then the comments part's JSON; `null` writes the JSON `null` (no part: a
 * commit deletes the kept one), `undefined` nothing (left out: the kept one stays).
 */
export function documentDataBody(kdmState: Uint8Array | null, comments: Uint8Array | null | undefined) {
  const state = kdmState ?? new Uint8Array()
  const rest = comments === undefined ? new Uint8Array() : (comments ?? NO_COMMENTS)
  const out = new Uint8Array(4 + state.length + rest.length)
  new DataView(out.buffer).setUint32(0, state.length)
  out.set(state, 4)
  out.set(rest, 4 + state.length)
  return out
}

/** The parts of a document data body (`splitDocumentData`). */
type DocumentParts = { kdmState: Uint8Array | null; comments?: Uint8Array | null }

/**
 * A document data body's KDM state (`null` when absent) and comments part: its JSON, `null` for the
 * JSON `null` (none), `undefined` when the body leaves it out. `null` when the body does not read
 * (a comments section that is not JSON).
 */
export function splitDocumentData(body: Uint8Array): DocumentParts | null {
  if (body.length < 4) return null
  const length = new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(0)
  if (4 + length > body.length) return null
  const kdmState = body.subarray(4, 4 + length)
  const comments = body.subarray(4 + length)
  if (!comments.length) return { kdmState: kdmState.length ? kdmState : null }
  let part: unknown
  try {
    part = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(comments))
  } catch {
    return null
  }
  if (part !== null && (typeof part !== 'object' || Array.isArray(part))) return null
  return { kdmState: kdmState.length ? kdmState : null, comments: part === null ? null : comments }
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify(value))
}
