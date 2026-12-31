/**
 * The embed server against a fake integrator (an HTTP server keeping files in memory and
 * checking every callback's signature): open tokens, sessions, permissions, and signed callbacks.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { mkdtemp, writeFile } from 'node:fs/promises'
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

async function setUp() {
  const fake = await integrator()
  const key = await keyPair()
  const embedDir = await mkdtemp(join(tmpdir(), 'kition-embed-'))
  await writeFile(join(embedDir, 'index.js'), 'export const KitionEmbed = {}')
  const service = await startEmbedServer({
    id: 'docs-test',
    secret: 'a'.repeat(32),
    integrators: [{ iss: 'acme.app', keys: [{ kid: 'k1', publicKey: key.publicKey, tenant: 'acme', iss: 'acme.app' }], callbackUrl: fake.url, secret: SECRET, origins: ['https://app.acme.test'] }],
    kits: [{ id: 'kit.note', path: 'note-ui/', extensions: ['.md'] }],
    kitsUrl: 'http://127.0.0.1:1/',
    embedDir,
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
