/**
 * The embed server against a fake integrator (an HTTP server keeping files in memory and
 * checking every callback's signature): open tokens, sessions, permissions, and signed callbacks.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { signOpenToken, type OpenPerms } from '@kition/sync/openToken'
import { documentDataBody, splitDocumentData, startEmbedServer, verifyCallback } from '../src/index'
import { makeSession, readSession } from '../src/session'
import { signCallback } from '../src/callbacks'

// Test-only value shared by the fake integrator and service.
const SECRET = 'integrator-secret'
const closers: Array<() => Promise<unknown>> = []
afterEach(async () => {
  while (closers.length) await closers.pop()!()
})

type Stored = { bytes: Uint8Array; version: number; name: string }

/** A fake integrator: files in memory; every callback must verify, or it answers 401. */
async function integrator() {
  const files = new Map<string, Stored>([['res-1', { bytes: new TextEncoder().encode('hello'), version: 1, name: 'Plan.md' }]])
  const kdmStates = new Map<string, { body: Uint8Array; stamp: string; version: string }>()
  const seen: Array<{ method: string; path: string; subject: string; docKey: string; ifMatch?: string }> = []
  const read = async (request: IncomingMessage) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    return new Uint8Array(Buffer.concat(chunks))
  }
  const server: Server = createServer(async (request, response) => {
    const body = await read(request)
    const path = request.url ?? '/'
    if (!verifyCallback(SECRET, { method: request.method ?? 'GET', path, headers: request.headers, body })) {
      response.writeHead(401).end()
      return
    }
    seen.push({ method: request.method!, path, subject: String(request.headers['x-kition-subject']), docKey: String(request.headers['x-kition-doc-key']), ...(request.headers['if-match'] ? { ifMatch: String(request.headers['if-match']) } : {}) })
    const match = /^\/cb\/files\/([^/]+)(\/data)?$/.exec(path)
    const file = match ? files.get(decodeURIComponent(match[1]!)) : undefined
    if (!match || !file) {
      response.writeHead(404).end()
      return
    }
    const id = decodeURIComponent(match[1]!)
    if (match[2]) {
      if (request.method === 'PUT') {
        // A commit names the data's version it read (`if-match`), or none (`if-none-match: *`).
        const kept = kdmStates.get(id)
        if ((kept ? request.headers['if-match'] !== kept.version : request.headers['if-none-match'] !== '*')) {
          response.writeHead(409, { 'x-kition-data-version': kept?.version ?? '' }).end()
          return
        }
        const version = `d${kdmStates.size + 1}-${Date.now()}`
        // A commit that leaves the comments part out keeps the one kept (the body's comments section is empty).
        const parts = splitDocumentData(body)!
        const comments = parts.comments === undefined && kept ? splitDocumentData(kept.body)!.comments : parts.comments
        kdmStates.set(id, { body: documentDataBody(parts.kdmState, comments), stamp: String(request.headers['x-kition-file-stamp']), version })
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ version }))
      } else {
        const kept = kdmStates.get(id)
        if (!kept) response.writeHead(404).end()
        else response.writeHead(200, { 'x-kition-file-stamp': kept.stamp, 'x-kition-data-version': kept.version }).end(Buffer.from(kept.body))
      }
      return
    }
    const headers = { 'x-kition-version': `v${file.version}`, 'x-kition-name': file.name }
    if (request.method === 'HEAD') return void response.writeHead(200, headers).end()
    if (request.method === 'GET') return void response.writeHead(200, headers).end(Buffer.from(file.bytes))
    if (request.method === 'PUT') {
      if (request.headers['if-match'] !== `v${file.version}`) return void response.writeHead(409, headers).end()
      files.set(id, { ...file, bytes: body, version: file.version + 1 })
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ version: `v${file.version + 1}` }))
      return
    }
    response.writeHead(405).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(() => new Promise((resolve) => server.close(resolve)))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/cb`, files, kdmStates, seen }
}

async function keyPair() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair
  const raw = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url')
  return { privateKey: pair.privateKey, publicKey: raw }
}

const EDIT: OpenPerms = { edit: true, comment: true, download: true, share: false, export: true }
const VIEW: OpenPerms = { edit: false, comment: false, download: false, share: false, export: false }
const COMMENT: OpenPerms = { ...VIEW, comment: true }

/** The note kit's `kit.json`, of what the service reads of it: a Markdown file holds no comments. */
const MANIFEST: unknown = { id: 'kit.note', collaboration: { comments: { home: ['.md'] } } }

const manifestAnswer = (manifest: unknown) => (manifest instanceof Response ? manifest : Response.json(manifest))

/** The service for the fake integrator; with `kitsDir`, it serves that directory, where the note kit is at `path`. */
async function setUp(manifest: () => unknown = () => MANIFEST, { path = 'note-ui/', kitsDir }: { path?: string; kitsDir?: string } = {}) {
  const fake = await integrator()
  const key = await keyPair()
  const embedDir = await mkdtemp(join(tmpdir(), 'kition-embed-'))
  await writeFile(join(embedDir, 'index.js'), 'export const KitionEmbed = {}')
  const service = await startEmbedServer({
    id: 'docs-test',
    secret: 'a'.repeat(32),
    integrators: [{ iss: 'acme.app', keys: [{ kid: 'k1', publicKey: key.publicKey, tenant: 'acme', iss: 'acme.app' }], callbackUrl: fake.url, secret: SECRET, origins: ['https://app.acme.test'] }],
    kits: [{ id: 'kit.note', path, extensions: ['.md'] }],
    ...(kitsDir ? { kitsDir } : { kitsUrl: 'http://127.0.0.1:1/' }),
    embedDir,
    fetch: async (input, init) => (String(input) === 'http://127.0.0.1:1/note-ui/kit.json' ? manifestAnswer(manifest()) : fetch(input, init)),
  })
  closers.push(service.close)
  const token = (overrides: Record<string, unknown> = {}) => {
    const now = Math.floor(Date.now() / 1000)
    return signOpenToken({ iss: 'acme.app', aud: 'docs-test', tenant: 'acme', sub: 'u-ann', name: 'Ann', file: 'res-1', version: 'v1', doc_key: 'g1', perms: EDIT, watermark: { text: 'Ann · Acme' }, iat: now, exp: now + 300, ...overrides } as never, 'k1', key.privateKey)
  }
  /** Opens the editor page; answers the page and the session it carries. */
  const open = async (tokenText: string, query = '') => {
    const response = await fetch(`${service.url}/v1/open?token=${encodeURIComponent(tokenText)}${query}`)
    const html = await response.text()
    const config = /<script type="application\/json" id="kition-config">(.*?)<\/script>/s.exec(html)?.[1]
    return { response, html, config: config ? (JSON.parse(config) as { session: string; kit: { id: string; url: string }; mode: string; display: unknown; user: unknown; file: unknown; toolbar: string }) : null }
  }
  return { service, fake, token, open, key }
}

describe('the embed server (URL embedding, L8)', () => {
  it('opens the editor page for a valid open token, with a session and the token`s permissions', async () => {
    const { open, token, fake } = await setUp()
    const page = await open(await token())
    expect(page.response.status).toBe(200)
    const csp = page.response.headers.get('content-security-policy')!
    expect(csp).toContain("frame-ancestors https://app.acme.test")
    expect(csp).toContain('frame-src http://127.0.0.1:1')
    expect(page.response.headers.get('cache-control')).toBe('no-store')
    expect(page.config).toMatchObject({ kit: { id: 'kit.note', url: 'http://127.0.0.1:1/note-ui/' }, mode: 'edit', file: { id: 'res-1', name: 'Plan.md' }, user: { id: 'u-ann', name: 'Ann' }, display: { permissions: { download: true, export: true, share: false }, watermark: { text: 'Ann · Acme' } } })
    expect(page.html).not.toContain('ko1.')
    expect(fake.seen[0]).toMatchObject({ method: 'HEAD', subject: 'u-ann', docKey: 'g1' })
  })

  it('refuses forged, expired, misaddressed and unknown tokens', async () => {
    const { open, token } = await setUp()
    const good = await token()
    const forged = `${good.slice(0, good.lastIndexOf('.'))}.${Buffer.alloc(64).toString('base64url')}`
    expect((await open(forged)).response.status).toBe(401)
    const now = Math.floor(Date.now() / 1000)
    expect((await open(await token({ iat: now - 400, exp: now - 100 }))).response.status).toBe(401)
    expect((await open(await token({ aud: 'another-service' }))).response.status).toBe(401)
    expect((await open(await token({ iss: 'other.app' }))).response.status).toBe(401)
    expect((await open('not-a-token')).response.status).toBe(401)
    expect((await fetch(`${(await setUp()).service.url}/v1/open`)).status).toBe(400)
  })

  it('reads and writes the file through signed callbacks, conditionally', async () => {
    const { open, token, fake, service } = await setUp()
    const { config } = await open(await token())
    const auth = { authorization: `Bearer ${config!.session}` }
    const read = await fetch(`${service.url}/v1/file`, { headers: auth })
    expect(read.headers.get('x-kition-version')).toBe('v1')
    expect(await read.text()).toBe('hello')
    expect(await (await fetch(`${service.url}/v1/file/stamp`, { headers: auth })).json()).toEqual({ version: 'v1' })
    const written = await fetch(`${service.url}/v1/file`, { method: 'PUT', headers: { ...auth, 'if-match': 'v1' }, body: 'hello there' })
    expect(await written.json()).toEqual({ version: 'v2' })
    expect(new TextDecoder().decode(fake.files.get('res-1')!.bytes)).toBe('hello there')
    expect(fake.seen.at(-1)).toMatchObject({ method: 'PUT', ifMatch: 'v1', subject: 'u-ann', docKey: 'g1' })
    const stale = await fetch(`${service.url}/v1/file`, { method: 'PUT', headers: { ...auth, 'if-match': 'v1' }, body: 'lost?' })
    expect(stale.status).toBe(409)
    expect(stale.headers.get('x-kition-version')).toBe('v2')
    expect(new TextDecoder().decode(fake.files.get('res-1')!.bytes)).toBe('hello there')
    // The document data (the KDM state and the comments part), kept next to the file by the integrator.
    expect((await fetch(`${service.url}/v1/document-data`, { headers: auth })).status).toBe(404)
    const data = documentDataBody(new Uint8Array([0, 0, 0, 1, 9, 8]), new TextEncoder().encode('{"format":"kition-comments/1"}'))
    const committed = await fetch(`${service.url}/v1/document-data`, { method: 'PUT', headers: { ...auth, 'if-none-match': '*', 'x-kition-file-stamp': 'v2' }, body: data })
    const { version } = (await committed.json()) as { version: string }
    const kdmState = await fetch(`${service.url}/v1/document-data`, { headers: auth })
    expect(kdmState.headers.get('x-kition-file-stamp')).toBe('v2')
    expect(kdmState.headers.get('x-kition-data-version')).toBe(version)
    expect([...new Uint8Array(await kdmState.arrayBuffer())]).toEqual([...data])
    expect(splitDocumentData(data)).toEqual({ kdmState: new Uint8Array([0, 0, 0, 1, 9, 8]), comments: new TextEncoder().encode('{"format":"kition-comments/1"}') })
    // A commit over a version it did not read is refused, and the kept version told.
    const overwrite = await fetch(`${service.url}/v1/document-data`, { method: 'PUT', headers: { ...auth, 'if-none-match': '*', 'x-kition-file-stamp': 'v2' }, body: data })
    expect(overwrite.headers.get('x-kition-data-version')).toBe(version)
    expect(overwrite.status).toBe(409)
    // A commit that leaves the comments part out keeps the kept one; the JSON `null` deletes it (review 2 #10).
    const state = new Uint8Array([0, 0, 0, 1, 7, 6])
    const omitted = documentDataBody(state, undefined)
    expect(splitDocumentData(omitted)).toEqual({ kdmState: state })
    expect('comments' in splitDocumentData(omitted)!).toBe(false)
    const left = await fetch(`${service.url}/v1/document-data`, { method: 'PUT', headers: { ...auth, 'if-match': version, 'x-kition-file-stamp': 'v2' }, body: omitted })
    const { version: leftVersion } = (await left.json()) as { version: string }
    const keptPart = splitDocumentData(new Uint8Array(await (await fetch(`${service.url}/v1/document-data`, { headers: auth })).arrayBuffer()))!
    expect(keptPart.kdmState).toEqual(state)
    expect(new TextDecoder().decode(keptPart.comments!)).toBe('{"format":"kition-comments/1"}')
    const deleting = documentDataBody(state, null)
    expect(splitDocumentData(deleting)).toEqual({ kdmState: state, comments: null })
    await fetch(`${service.url}/v1/document-data`, { method: 'PUT', headers: { ...auth, 'if-match': leftVersion, 'x-kition-file-stamp': 'v2' }, body: deleting })
    expect(splitDocumentData(new Uint8Array(await (await fetch(`${service.url}/v1/document-data`, { headers: auth })).arrayBuffer()))!.comments).toBeNull()
    // A comments section that is not JSON (or not an object) does not read.
    expect(splitDocumentData(documentDataBody(state, new TextEncoder().encode('{oops')))).toBeNull()
    expect(splitDocumentData(documentDataBody(state, new TextEncoder().encode('[]')))).toBeNull()
    const bad = await fetch(`${service.url}/v1/document-data`, { method: 'PUT', headers: { ...auth, 'if-match': leftVersion, 'x-kition-file-stamp': 'v2' }, body: documentDataBody(state, new TextEncoder().encode('{oops')) })
    expect(bad.status).toBe(400)
  })

  it('keeps a viewer`s session read-only, and refuses calls without a valid session', async () => {
    const { open, token, service, fake } = await setUp()
    const { config } = await open(await token({ perms: VIEW, watermark: null }))
    expect(config!.mode).toBe('view')
    const auth = { authorization: `Bearer ${config!.session}` }
    expect((await fetch(`${service.url}/v1/file`, { headers: auth })).status).toBe(200)
    expect((await fetch(`${service.url}/v1/file`, { method: 'PUT', headers: { ...auth, 'if-match': 'v1' }, body: 'x' })).status).toBe(403)
    expect(fake.files.get('res-1')!.version).toBe(1)
    expect((await fetch(`${service.url}/v1/file`)).status).toBe(401)
    const tampered = config!.session.replace(/\.[^.]+$/, `.${Buffer.alloc(32).toString('base64url')}`)
    expect((await fetch(`${service.url}/v1/file`, { headers: { authorization: `Bearer ${tampered}` } })).status).toBe(401)
  })

  it('lets a person who may only comment save the document data, and refuses their write of the file', async () => {
    const { open, token, service, fake } = await setUp()
    const { config } = await open(await token({ perms: COMMENT }))
    expect(config!.mode).toBe('comment')
    const auth = { authorization: `Bearer ${config!.session}` }
    const file = await fetch(`${service.url}/v1/file`, { method: 'PUT', headers: { ...auth, 'if-match': 'v1' }, body: 'not a comment' })
    expect(file.status).toBe(403)
    expect(fake.files.get('res-1')!.version).toBe(1)
    expect(new TextDecoder().decode(fake.files.get('res-1')!.bytes)).toBe('hello')
    expect(fake.seen.some((call) => call.method === 'PUT')).toBe(false)
    const comments = new TextEncoder().encode(
      JSON.stringify({ format: 'kition-comments/1', role: 'home', file: { sha256: 'a'.repeat(64) }, threads: [{ id: 'thread:t1', anchor: { ids: ['note'] }, resolved: false, comments: [{ id: 'comment:c1', author: 'u-ann', name: 'Ann', body: 'Why?', created: '2026-01-02T03:04:05Z' }] }] }),
    )
    const saved = await fetch(`${service.url}/v1/document-data`, { method: 'PUT', headers: { ...auth, 'if-none-match': '*', 'x-kition-file-stamp': 'v1' }, body: documentDataBody(null, comments) })
    expect(saved.status).toBe(200)
    expect(splitDocumentData(fake.kdmStates.get('res-1')!.body)!.comments).toEqual(comments)
  })

  it('shows a viewer without the kit`s ribbon tabs when the page asks for toolbar=none, and refuses other values', async () => {
    const { open, token } = await setUp()
    const viewer = await open(await token({ perms: VIEW, watermark: null }), '&toolbar=none')
    expect(viewer.config).toMatchObject({ mode: 'view', toolbar: 'none' })
    expect(viewer.html).toContain('ui: { toolbar: config.toolbar }')
    expect((await open(await token())).config!.toolbar).toBe('full')
    expect((await open(await token(), '&toolbar=hidden')).response.status).toBe(400)
  })

  it('serves the embed module, and nothing outside its directory', async () => {
    const { service } = await setUp()
    const module = await fetch(`${service.url}/assets/embed/index.js`)
    expect(module.headers.get('content-type')).toContain('javascript')
    expect(await module.text()).toContain('KitionEmbed')
    expect((await fetch(`${service.url}/assets/embed/%2e%2e/%2e%2e/package.json`)).status).toBe(404)
  })
})

type Sent = { id: string; author?: string; name?: string; body?: string; created?: string; mentions?: unknown[] }
const comment = ({ id, ...rest }: Sent) => ({ id: `comment:${id}`, author: 'u-ann', name: 'Ann', body: id, created: '2026-01-02T03:04:05Z', ...rest })
const thread = (id: string, comments: Sent[], rest: Record<string, unknown> = {}) => ({ id: `thread:${id}`, anchor: { ids: ['note'] }, resolved: false, ...rest, comments: comments.map(comment) })
const part = (...threads: unknown[]) => ({ format: 'kition-comments/1', role: 'home', file: { sha256: 'a'.repeat(64) }, threads })
const BOB = { author: 'u-bob', name: 'Bob' }

describe('a person who may only comment, in a file whose comments are in the comments part alone (issue-embed-comments-alone)', () => {
  /** An editor's KDM state (made of file version v7), with `threads` as the comments part. */
  const STATE = new Uint8Array([0, 0, 0, 1, 9, 8])
  /** The KDM state that a page sends of its own. */
  const SENT = new Uint8Array([0, 0, 0, 1, 6, 6, 6])
  /** `threads`: the comments part that is kept; `null`: the word that there are no comments; absent: no word on them. */
  async function commenting({ threads, state = STATE, manifest, claims = {} }: { threads?: unknown[] | null; state?: Uint8Array | null; manifest?: () => unknown; claims?: Record<string, unknown> } = {}) {
    const up = await setUp(manifest)
    if (threads || state) up.fake.kdmStates.set('res-1', { body: documentDataBody(state, threads ? new TextEncoder().encode(JSON.stringify(part(...threads))) : threads), stamp: 'v7', version: 'd0' })
    const { config } = await up.open(await up.token({ perms: COMMENT, ...claims }))
    /** What the page of this session sends: `sent`, with a KDM state of its own unless `own` is `null`. */
    const write = async (sent: unknown, headers: Record<string, string> = up.fake.kdmStates.has('res-1') ? { 'if-match': up.fake.kdmStates.get('res-1')!.version } : { 'if-none-match': '*' }, own: Uint8Array | null = SENT) => {
      const comments = sent === undefined ? undefined : sent === null ? null : new TextEncoder().encode(JSON.stringify(sent))
      const response = await fetch(`${up.service.url}/v1/document-data`, { method: 'PUT', headers: { authorization: `Bearer ${config!.session}`, 'x-kition-file-stamp': 'v1', ...headers }, body: documentDataBody(own, comments) })
      const body = (await response.json().catch(() => null)) as { version?: string; error?: string } | null
      return { status: response.status, version: response.headers.get('x-kition-data-version'), ...body }
    }
    const kept = () => {
      const data = up.fake.kdmStates.get('res-1')
      const parts = data && splitDocumentData(data.body)!
      return parts && { stamp: data.stamp, state: parts.kdmState, comments: parts.comments ? (JSON.parse(new TextDecoder().decode(parts.comments)) as ReturnType<typeof part>) : null }
    }
    return { ...up, write, kept }
  }
  const TEAM = [thread('t1', [{ id: 'c1', ...BOB, body: 'Is this right?' }, { id: 'c2', body: 'Mine' }], { anchor: { ids: ['note'], quote: 'this' } })]

  it('writes the comments and leaves the kept KDM state and its file version as they are', async () => {
    const { write, kept } = await commenting({ threads: TEAM })
    const sent = part(thread('t1', [{ id: 'c1', ...BOB, body: 'Is this right?' }, { id: 'c2', body: 'Mine, and more' }, { id: 'c3', body: 'A reply to @Bob', mentions: [{ person: 'u-bob', name: 'Bob', start: 11, length: 4 }] }], { anchor: { ids: ['note'], quote: 'this' }, resolved: true }), thread('t2', [{ id: 'c4' }]))
    expect((await write(sent)).status).toBe(200)
    expect(kept()).toEqual({ stamp: 'v7', state: STATE, comments: sent })
  })

  it('keeps what others wrote whatever the page sends of it, and refuses a comment in another name', async () => {
    const { write, kept } = await commenting({ threads: TEAM })
    // Another's text, place and comment: as kept. Theirs left out: still there.
    expect((await write(part(thread('t1', [{ id: 'c1', ...BOB, body: 'All is right.' }, { id: 'c2', author: 'u-bob', name: 'Bob', body: 'Mine' }], { anchor: { ids: ['elsewhere'] } })))).status).toBe(200)
    expect(kept()!.comments).toEqual(part(...TEAM))
    expect((await write(null)).status).toBe(200)
    expect(kept()!.comments).toEqual(part(thread('t1', [{ id: 'c1', ...BOB, body: 'Is this right?' }], { anchor: { ids: ['note'], quote: 'this' } })))
    const before = kept()
    const forged = await write(part(thread('t1', [{ id: 'c1', ...BOB, body: 'Is this right?' }, { id: 'c9', ...BOB, body: 'Approved' }])))
    expect(forged).toMatchObject({ status: 403, error: expect.stringMatching(/in the name of the person/) })
    expect((await write(part(thread('t9', [{ id: 'c9', author: '', name: 'Ann' }])))).status).toBe(403)
    expect(kept()).toEqual(before)
  })

  it('gives a new comment the name of the session and a time that has been', async () => {
    const { write, kept } = await commenting({ threads: [] })
    await write(part(thread('t1', [{ id: 'c1', name: 'The boss' }, { id: 'c2', created: '2999-01-01T00:00:00Z' }, { id: 'c3', created: 'long ago' }])))
    const [first, second, third] = kept()!.comments!.threads.flatMap((one) => (one as { comments: Array<{ name: string; created: string }> }).comments)
    expect(first).toMatchObject({ name: 'Ann', created: '2026-01-02T03:04:05Z' })
    for (const { created } of [second!, third!]) expect(Math.abs(Date.now() - Date.parse(created))).toBeLessThan(60_000)
  })

  it('moves a thread of this person alone, and leaves the KDM state and its file version as they are', async () => {
    const { write, kept } = await commenting({ threads: [thread('t1', [{ id: 'c1' }])] })
    const moved = part(thread('t1', [{ id: 'c1' }], { anchor: { ids: ['elsewhere'] } }))
    await write(moved)
    expect(kept()).toEqual({ stamp: 'v7', state: STATE, comments: moved })
  })

  it('knows a person by the account, not by a name that somebody else may have too', async () => {
    const named = [thread('t1', [{ id: 'c1', author: 'alex', name: 'Alex', body: 'Theirs' }, { id: 'c2', author: 'Ann', name: 'Ann', body: 'Theirs too' }])]
    const { write, kept } = await commenting({ threads: named, claims: { sub: 'u-other', name: 'alex' } })
    expect((await write(null)).status).toBe(200)
    expect(kept()!.comments).toEqual(part(...named))
    // One that has the name alone, as they have it: not theirs to change, and they hear so.
    const same = [thread('t1', [{ id: 'c1', author: 'alex', name: 'alex', body: 'Theirs' }])]
    const other = await commenting({ threads: same, claims: { sub: 'u-other', name: 'alex' } })
    for (const sent of [null, part(thread('t1', [{ id: 'c1', author: 'alex', name: 'alex', body: 'Mine now' }]))]) {
      expect(await other.write(sent)).toMatchObject({ status: 403, error: expect.stringMatching(/has a name and no account/) })
    }
    expect(other.kept()!.comments).toEqual(part(...same))
    const reply = part(thread('t1', [{ id: 'c1', author: 'alex', name: 'alex', body: 'Theirs' }, { id: 'c5', author: 'u-other', name: 'alex' }]))
    expect((await other.write(reply)).status).toBe(200)
    expect(other.kept()!.comments).toEqual(reply)
    // One that names their account as its name, and none of its own, is as little theirs to change.
    const account = await commenting({ threads: [thread('t1', [{ id: 'c1', author: '', name: 'alex', body: 'Whose?' }])], claims: { sub: 'alex', name: 'Alex Chen' } })
    expect((await account.write(part(thread('t1', [{ id: 'c1', author: '', name: 'alex', body: 'Mine now' }])))).status).toBe(403)
    // Its thread moves, as in an editor.
    const placed = part(thread('t1', [{ id: 'c1', author: '', name: 'alex', body: 'Whose?' }], { anchor: { ids: ['elsewhere'] } }))
    expect((await account.write(placed)).status).toBe(200)
    expect(account.kept()!.comments).toEqual(placed)
    // An agent's session writes none, not even one that names itself.
    const agent = await commenting({ threads: named, claims: { sub: 'agent:alex', name: 'Alex' } })
    expect(await agent.write(part(...named, thread('t2', [{ id: 'c4', author: 'agent:alex' }])))).toMatchObject({ status: 403, error: expect.stringMatching(/by a person/) })
    expect(agent.kept()!.comments).toEqual(part(...named))
  })

  it('gives a comment whose deletion was undone the name that the person has now', async () => {
    const { write, kept } = await commenting({ threads: [thread('t1', [{ id: 'c1' }])], claims: { name: 'Alice' } })
    expect((await write(null)).status).toBe(200)
    // What the page has from before says `Ann`, and nothing that is kept says that it was so.
    expect((await write(part(thread('t1', [{ id: 'c1' }])))).status).toBe(200)
    expect(kept()!.comments).toEqual(part(thread('t1', [{ id: 'c1', name: 'Alice' }])))
  })

  it('puts a comment whose deletion was undone back in its place, and changes the order of no other', async () => {
    const asked = [thread('t1', [{ id: 'c1' }, { id: 'c2', ...BOB }, { id: 'c3', ...BOB }])]
    const { write, kept } = await commenting({ threads: asked })
    await write(part(thread('t1', [{ id: 'c2', ...BOB }, { id: 'c3', ...BOB }])))
    expect(kept()!.comments).toEqual(part(thread('t1', [{ id: 'c2', ...BOB }, { id: 'c3', ...BOB }])))
    await write(part(...asked))
    expect(kept()!.comments).toEqual(part(...asked))
    await write(part(thread('t1', [{ id: 'c3', ...BOB }, { id: 'c4' }, { id: 'c2', ...BOB }, { id: 'c1' }])))
    expect(kept()!.comments).toEqual(part(thread('t1', [{ id: 'c1' }, { id: 'c2', ...BOB }, { id: 'c3', ...BOB }, { id: 'c4' }])))
  })

  it('says that no comment is left once the last one is deleted, whether a KDM state is kept or the file alone', async () => {
    for (const state of [STATE, null]) {
      const { write, kept } = await commenting({ threads: [thread('t1', [{ id: 'c1' }])], state })
      expect((await write(null)).status).toBe(200)
      expect(kept()).toMatchObject({ state, comments: part() })
      // Another person's first comment comes beside it.
      const again = part(thread('t2', [{ id: 'c4' }]))
      expect((await write(again)).status).toBe(200)
      expect(kept()).toMatchObject({ state, comments: again })
    }
  })

  it('writes what the page sends where no comments part is kept, and keeps a KDM state that the page did not send', async () => {
    // Bob's is where only an engine reads it: the page has it from there.
    const read = part(thread('t1', [{ id: 'c1', ...BOB }, { id: 'c2' }]))
    for (const threads of [undefined, null]) {
      const beside = await commenting({ threads })
      expect((await beside.write(read, undefined, null)).status).toBe(200)
      expect(beside.kept()).toEqual({ stamp: 'v7', state: STATE, comments: read })
      // From now on the part is what is kept: Bob's stays.
      expect((await beside.write(part(), undefined, null)).status).toBe(200)
      expect(beside.kept()!.comments).toEqual(part(thread('t1', [{ id: 'c1', ...BOB }])))
      const whole = await commenting({ threads })
      expect((await whole.write(read)).status).toBe(200)
      expect(whole.kept()).toEqual({ stamp: 'v1', state: SENT, comments: read })
      // The last one was deleted from a file or a KDM state that holds it: the state without it is written.
      const last = await commenting({ threads })
      expect((await last.write(null)).status).toBe(200)
      expect(last.kept()).toEqual({ stamp: 'v1', state: SENT, comments: null })
    }
    // Nothing is kept yet, and the file may hold comments that the page took out.
    const none = await commenting({ state: null })
    expect((await none.write(part(), undefined, null)).status).toBe(200)
    expect(none.kept()).toEqual({ stamp: 'v1', state: null, comments: part() })
  })

  it('writes what the page sends over a kept part that is not said to be where the comments are', async () => {
    const { write, kept, fake } = await commenting()
    // A part of a file that held its comments: Bob's was deleted since, in the KDM state that the page has.
    fake.kdmStates.get('res-1')!.body = documentDataBody(STATE, new TextEncoder().encode(JSON.stringify({ ...part(...TEAM), role: 'mirror' })))
    const sent = part(thread('t2', [{ id: 'c4' }]))
    expect((await write(sent)).status).toBe(200)
    expect(kept()).toEqual({ stamp: 'v1', state: SENT, comments: sent })
  })

  it('writes nothing beside a KDM state whose file version the integrator does not say', async () => {
    const { write, kept, fake } = await commenting({ threads: TEAM })
    fake.kdmStates.get('res-1')!.stamp = ''
    expect(await write(part(...TEAM, thread('t2', [{ id: 'c4' }])))).toMatchObject({ status: 502, error: expect.stringMatching(/without the version of the file/) })
    expect(kept()!.comments).toEqual(part(...TEAM))
  })

  it('goes over the version the page read, so of two who comment at once the second reads the first', async () => {
    const { write, kept, fake } = await commenting({ threads: TEAM })
    expect((await write(part(thread('t2', [{ id: 'c4' }])), { 'if-match': 'd-1' }))).toMatchObject({ status: 409, version: 'd0' })
    expect((await write(part(thread('t2', [{ id: 'c4' }])), { 'if-none-match': '*' }))).toMatchObject({ status: 409, version: 'd0' })
    expect((await write(part(thread('t2', [{ id: 'c4' }])), {})).status).toBe(409)
    expect(kept()!.comments).toEqual(part(...TEAM))
    expect(fake.seen.some((call) => call.method === 'PUT')).toBe(false)
  })

  it('writes nothing for a body without comments, a part that does not check, or over data that does not read', async () => {
    const { write, kept, fake } = await commenting({ threads: TEAM })
    const [threadId, commentId] = [{ ...thread('t2', [{ id: 'c4' }]), id: 't2' }, { ...thread('t2', []), comments: [{ ...comment({ id: 'c4' }), id: 'comment:' }] }]
    for (const sent of [undefined, { format: 'kition-comments/1' }, { ...part(), role: 'mirror' }, part(...TEAM, threadId), part(...TEAM, commentId)]) expect((await write(sent)).status).toBe(400)
    expect(kept()!.comments).toEqual(part(...TEAM))
    fake.kdmStates.set('res-1', { body: documentDataBody(STATE, new TextEncoder().encode('{"format":"kition-comments/2"}')), stamp: 'v7', version: 'd0' })
    expect(await write(part(thread('t2', [{ id: 'c4' }])))).toMatchObject({ status: 502, error: expect.stringMatching(/nothing is written over it/) })
    expect(fake.seen.some((call) => call.method === 'PUT')).toBe(false)
  })

  it('refuses where the kit does not say where the comments are, and asks again next time', async () => {
    let manifest: unknown
    const { write, kept } = await commenting({ threads: TEAM, manifest: () => manifest })
    const sent = part(...TEAM, thread('t2', [{ id: 'c4' }]))
    for (const other of [{ id: 'kit.doc' }, null, { id: 'kit.note', collaboration: { comments: { home: '.md' } } }, { id: 'kit.note', collaboration: { comments: { home: [1] } } }, { id: 'kit.note', collaboration: { comments: { home: null } } }]) {
      manifest = other
      expect(await write(sent)).toMatchObject({ status: 502, error: expect.stringMatching(/kit\.json of kit\.note/) })
    }
    manifest = new Response(JSON.stringify(MANIFEST), { status: 500 })
    expect((await write(sent)).status).toBe(502)
    expect(kept()!.comments).toEqual(part(...TEAM))
    manifest = MANIFEST
    expect((await write(sent)).status).toBe(200)
    expect(kept()!.comments).toEqual(sent)
  })

  it('goes by the name the file was opened with, and keeps nothing for a page that was opened without one', async () => {
    const { write, kept, fake, service } = await commenting({ threads: TEAM })
    fake.files.set('res-1', { ...fake.files.get('res-1')!, name: 'res-1' })
    const sent = part(...TEAM, thread('t2', [{ id: 'c4' }]))
    expect((await write(sent)).status).toBe(200)
    expect(kept()).toEqual({ stamp: 'v7', state: STATE, comments: sent })
    const older = makeSession('a'.repeat(32), { iss: 'acme.app', tenant: 'acme', sub: 'u-ann', name: 'Ann', file: 'res-1', version: 'v1', docKey: 'g1', perms: COMMENT, watermark: null, kit: 'kit.note', exp: Math.floor(Date.now() / 1000) + 60 })
    const refused = await fetch(`${service.url}/v1/document-data`, { method: 'PUT', headers: { authorization: `Bearer ${older}`, 'if-match': fake.kdmStates.get('res-1')!.version }, body: documentDataBody(null, null) })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ error: expect.stringMatching(/open the file again/) })
    expect(kept()!.comments).toEqual(sent)
  })

  it('leaves the document data of an editor, and of a file that holds its comments, as it is sent', async () => {
    const editor = await commenting({ threads: TEAM, claims: { perms: EDIT } })
    expect((await editor.write(null)).status).toBe(200)
    expect(editor.kept()).toEqual({ stamp: 'v1', state: SENT, comments: null })
    const mirror = await commenting({ threads: TEAM, manifest: () => ({ id: 'kit.note', collaboration: { comments: {} } }) })
    expect((await mirror.write(null)).status).toBe(200)
    expect(mirror.kept()).toMatchObject({ stamp: 'v1', comments: null })
  })

  it('reads the kit.json that it serves itself, at the address the page takes the kit from', async () => {
    const kitsDir = await mkdtemp(join(tmpdir(), 'kition-kits-'))
    await mkdir(join(kitsDir, 'note ui'))
    await writeFile(join(kitsDir, 'note ui', 'kit.json'), JSON.stringify(MANIFEST))
    const { open, token, service, fake } = await setUp(undefined, { path: 'note%20ui/', kitsDir })
    const { config } = await open(await token({ perms: COMMENT }))
    expect(await (await fetch(new URL('kit.json', config!.kit.url))).json()).toEqual(MANIFEST)
    fake.kdmStates.set('res-1', { body: documentDataBody(STATE, new TextEncoder().encode(JSON.stringify(part()))), stamp: 'v7', version: 'd0' })
    const comments = new TextEncoder().encode(JSON.stringify(part(thread('t2', [{ id: 'c4' }]))))
    const saved = await fetch(`${service.url}/v1/document-data`, { method: 'PUT', headers: { authorization: `Bearer ${config!.session}`, 'if-match': 'd0', 'x-kition-file-stamp': 'v1' }, body: documentDataBody(SENT, comments) })
    expect(saved.status).toBe(200)
    expect(splitDocumentData(fake.kdmStates.get('res-1')!.body)).toEqual({ kdmState: STATE, comments })
  })

  it('tells the page why a write was refused', async () => {
    const { open, token } = await commenting()
    const source = /async function failed\(response\) \{.*?\n\}/s.exec((await open(await token({ perms: COMMENT }))).html)![0]
    const failed = new Function(`return ${source}`)() as (response: Response) => Promise<never>
    await expect(failed(Response.json({ error: 'in the name of the person' }, { status: 403 }))).rejects.toThrow('the embed server answered 403: in the name of the person')
    await expect(failed(new Response('', { status: 502 }))).rejects.toThrow(/^the embed server answered 502$/)
  })
})

describe('sessions and callback signatures', () => {
  const session = { iss: 'a', tenant: 'acme', sub: 's', name: 'S', file: 'f', version: 'v1', docKey: 'g', perms: EDIT, watermark: null, kit: 'kit.note', exp: 2_000 }

  it('reads back its own sessions until they expire, and nothing else', () => {
    const token = makeSession('x'.repeat(32), session)
    expect(readSession('x'.repeat(32), token, 1_000)).toEqual(session)
    expect(readSession('x'.repeat(32), token, 2_000)).toBeNull()
    expect(readSession('y'.repeat(32), token, 1_000)).toBeNull()
    const [, segment, mac] = token.split('.')
    const edited = Buffer.from(JSON.stringify({ ...session, perms: { ...EDIT, share: true } })).toString('base64url')
    expect(readSession('x'.repeat(32), `kds1.${edited}.${mac}`, 1_000)).toBeNull()
    expect(segment).toBeTruthy()
  })

  it('verifies a callback only with its secret, body, path and a fresh timestamp', () => {
    const body = new TextEncoder().encode('bytes')
    const headers = { 'x-kition-timestamp': '1000', 'x-kition-signature': signCallback(SECRET, 'PUT', '/cb/files/f', 1000, body) }
    expect(verifyCallback(SECRET, { method: 'PUT', path: '/cb/files/f', headers, body }, 1100)).toBe(true)
    expect(verifyCallback('other', { method: 'PUT', path: '/cb/files/f', headers, body }, 1100)).toBe(false)
    expect(verifyCallback(SECRET, { method: 'PUT', path: '/cb/files/g', headers, body }, 1100)).toBe(false)
    expect(verifyCallback(SECRET, { method: 'PUT', path: '/cb/files/f', headers, body: new Uint8Array([1]) }, 1100)).toBe(false)
    expect(verifyCallback(SECRET, { method: 'PUT', path: '/cb/files/f', headers, body }, 1400)).toBe(false)
  })
})
