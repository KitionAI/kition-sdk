import { describe, expect, it, vi } from 'vitest'
import { GATEWAY_PAGE_PROTOCOL, gatewayPageAddress, isGatewayPageMessage } from '../src/index'
import { answer, backoff, events, failure, type BridgeEditor } from '../src/page/bridge'
import { bootstrapPath, cleanPath, encodePath, GatewayError, gatewayRoot } from '../src/page/gateway'
import { type Held, hostHandlers, packKdmState, packViewState, readable, unpackKdmState, unpackViewState } from '../src/page/host'
import type { Gateway } from '../src/page/gateway'
import { agentInspect } from '../src/page/inspect'
import { chooseKit, extensionOf, shortcutsFrom } from '../src/page/kits'

describe('the gateway page: addresses and the kit a file opens in', () => {
  it('finds the gateway root before page/, under any prefix and through a signed page address', () => {
    expect(gatewayRoot('/page/')).toBe('/')
    expect(gatewayRoot('/page/review')).toBe('/')
    expect(gatewayRoot('/kition/page/')).toBe('/kition/')
    expect(gatewayRoot('/a/b/page/review')).toBe('/a/b/')
    expect(gatewayRoot('/_signed/4102444800.6.abcdef/page/')).toBe('/')
    expect(gatewayRoot('/proxy/_signed/1.6.ab/page/review')).toBe('/proxy/')
  })

  it('trades only a bootstrap its own gateway signed, never an address from elsewhere', () => {
    const nonce = 'ab'.repeat(32)
    const signed = `/_signed/4102444800.${32 + nonce.length}.${'0f'.repeat(32)}/api/v1/gateway/page-session/${nonce}`
    expect(bootstrapPath(signed)).toBe(signed.slice(1))
    for (const elsewhere of ['', '//evil.example/x', `//evil.example${signed}`, `https://evil.example${signed}`, `/\\evil.example${signed}`, `${signed}/../../kits`, `${signed}?x`, '/api/v1/kits', signed.replace('page-session', 'sign')]) {
      expect(bootstrapPath(elsewhere), elsewhere).toBeNull()
    }
  })

  it('names workspace files relatively, refusing ways out', () => {
    expect(cleanPath('notes/a b.md')).toBe('notes/a b.md')
    for (const refused of ['', '/etc/passwd', '../x.md', 'a/../../x', 'a//b', './a', 'C:/x', 'a\\..\\b']) expect(cleanPath(refused), refused).toBeNull()
    expect(encodePath('notes/a b#1.md')).toBe('notes/a%20b%231.md')
    expect(() => readable('.kition/drafts/x', 'a.md')).toThrow(/not readable/)
    expect(() => readable('art/.hidden.png', 'a.md')).toThrow(/not readable/)
    expect(readable('art/photo.png', 'a.md')).toBe('art/photo.png')
  })

  it('gives a file to the kit that edits it over one that views it', () => {
    const kits = [
      { id: 'kit.doc', edit: ['docx'], view: ['html', 'htm'] },
      { id: 'kit.html', edit: ['html', 'htm'] },
      { id: 'kit.vector', edit: ['kvector'], view: ['svg'] },
    ]
    expect(chooseKit(kits, 'site/index.HTML')).toEqual({ id: 'kit.html', edits: true })
    expect(chooseKit(kits, 'a.htm')).toEqual({ id: 'kit.html', edits: true })
    expect(chooseKit(kits, 'logo.svg')).toEqual({ id: 'kit.vector', edits: false })
    expect(chooseKit(kits, 'report.docx')).toEqual({ id: 'kit.doc', edits: true })
    expect(chooseKit(kits, 'README')).toBeNull()
    expect(chooseKit(kits, 'x.ktable')).toBeNull()
    expect(extensionOf('a/b.c/.hidden')).toBe('')
  })

  it('takes the host shortcuts a framing host adds from the address, and nothing else', () => {
    expect(gatewayPageAddress('/kition/', 'a.md', { keys: ['Cmd+Alt+,', 'Cmd+Alt+W'] })).toBe('/kition/page/?path=a.md&keys=Cmd%2BAlt%2B%2C+Cmd%2BAlt%2BW')
    expect(shortcutsFrom('Cmd+Alt+, Cmd+Alt+W Cmd+Alt+W')).toEqual(['Cmd+Alt+,', 'Cmd+Alt+W'])
    expect(shortcutsFrom('a Cmd+ <script> Alt+F12 Shift+Enter')).toEqual(['Alt+F12', 'Shift+Enter'])
    expect(shortcutsFrom(null)).toEqual([])
  })

  it('builds the addresses a host frames and reads only its own messages', () => {
    expect(gatewayPageAddress('/kition', 'notes/plan.md', { theme: 'dark', locale: 'zh' })).toBe('/kition/page/?path=notes%2Fplan.md&theme=dark&locale=zh')
    expect(gatewayPageAddress('/', 'a.ktable', { view: 'review' })).toBe('/page/review?path=a.ktable')
    expect(isGatewayPageMessage({ kitionGatewayPage: GATEWAY_PAGE_PROTOCOL, type: 'theme', theme: 'dark' })).toBe(true)
    for (const other of [null, 'x', { type: 'theme' }, { kitionGatewayPage: 2, type: 'save' }, { kitionKitUi: 1, ready: 'x' }]) expect(isGatewayPageMessage(other)).toBe(false)
  })

  it('keeps a KDM state as its snapshot length, snapshot and blobs', () => {
    const snapshot = new Uint8Array([1, 2, 3]).buffer
    const blobs = new Uint8Array([9, 8]).buffer
    const packed = packKdmState({ snapshot, blobs })
    expect(new Uint8Array(packed)).toEqual(new Uint8Array([3, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 9, 8]))
    const back = unpackKdmState(packed, '"stamp"')!
    expect([new Uint8Array(back.snapshot), new Uint8Array(back.blobs), back.fileStamp]).toEqual([new Uint8Array([1, 2, 3]), new Uint8Array([9, 8]), '"stamp"'])
    expect(unpackKdmState(new Uint8Array([99, 0, 0, 0, 0, 0, 0, 0]).buffer, '')).toBeNull()
  })

  it('keeps the comments part at the end of the KDM state body, and leaves out one that does not check (document-data-1218 phase 5A)', () => {
    const comments = { format: 'kition-comments/1', role: 'home', file: { sha256: 'a'.repeat(64) }, threads: [{ id: 'thread:t1', anchor: { page: 'p1' }, resolved: false, comments: [{ id: 'comment:c1', author: 'u1', body: 'Why?' }] }] }
    const part = new TextEncoder().encode(JSON.stringify(comments))
    const packed = packKdmState({ snapshot: new Uint8Array([1, 2, 3]).buffer, blobs: new Uint8Array([9, 8]).buffer }, part)
    const back = unpackKdmState(packed, '"stamp"', part.byteLength)!
    expect([new Uint8Array(back.snapshot), new Uint8Array(back.blobs), back.comments]).toEqual([new Uint8Array([1, 2, 3]), new Uint8Array([9, 8]), comments])
    const torn = packKdmState({ snapshot: new Uint8Array([1]).buffer, blobs: new ArrayBuffer(0) }, new TextEncoder().encode('{}'))
    expect(unpackKdmState(torn, '', 2)?.comments).toBeNull()
    expect(unpackKdmState(packed, '', packed.byteLength)).toBeNull()
  })

  it('keeps a view state as its JSON length, JSON and bytes, and reads a damaged one as none (sdk.ui.view-state)', () => {
    const packed = packViewState({ state: { z: 1 }, bytes: new Uint8Array([7]).buffer })
    expect(new Uint8Array(packed)).toEqual(new Uint8Array([7, 0, 0, 0, 0, 0, 0, 0, ...new TextEncoder().encode('{"z":1}'), 7]))
    const back = unpackViewState(packed)
    expect(back.state).toEqual({ z: 1 })
    expect(new Uint8Array(back.bytes!)).toEqual(new Uint8Array([7]))
    expect(unpackViewState(packViewState({ state: { z: 2 } }))).toEqual({ state: { z: 2 } })
    expect(unpackViewState(new Uint8Array([99, 0, 0, 0, 0, 0, 0, 0]).buffer)).toEqual({ state: null })
    expect(unpackViewState(packed.slice(0, 10))).toEqual({ state: null })
    expect(unpackViewState(packViewState({ state: [1] as never }))).toEqual({ state: null })
  })
})

/** A kit connection that records what the bridge asks of it. */
function connection(capabilities: string[]) {
  const asked: Array<[string, unknown]> = []
  const fake = {
    capabilities,
    save: async () => ({ saved: true, version: 'v' }),
    check: async (options: unknown) => (asked.push(['check', options]), [{ code: 'x' }]),
    ai: {
      inspect: async (options: unknown) => (asked.push(['inspect', options]), { summary: 'two cells', details: { cells: 2, selection: 'A1', revision: 4 } }),
      commands: async () => [{ id: 'cell.set' }],
      run: async (steps: unknown, save: boolean, options: unknown) => (asked.push(['run', { steps, save, options }]), { completed: [{ command: 'cell.set', changed: true, result: null }], saved: save }),
      preview: async () => ({ png: 'iVBOR' }),
      version: async () => (asked.push(['version', null]), 'AQID'),
      changes: async (since: string, schema?: object) => (asked.push(['changes', { since, schema }]), { changes: { created: [] }, version: 'AQIE' }),
      premise: async (method: string, params: unknown) => (asked.push(['premise', { method, params }]), method === 'none' ? undefined : { unproven: [] }),
    },
    model: {
      describe: async () => ({ root: 'Table', types: {} }),
      batch: async (params: unknown) => (asked.push(['batch', params]), { results: [null], loaded: [], version: 'secret' }),
    },
    draft: { ready: async () => ({ state: 'ready' }), reopen: async () => ({ state: 'open' }) },
  }
  return { fake, asked }
}

function editors(capabilities: string[], readOnly = false) {
  const { fake, asked } = connection(capabilities)
  const editor: BridgeEditor = {
    path: 'tables/tasks.ktable',
    kit: 'kit.table',
    connection: fake as never,
    revision: () => 7,
    dirty: () => true,
    readOnly,
    inspected: (answer) => agentInspect(answer, ['selection']),
  }
  return { map: new Map([[editor.path, editor]]), asked }
}

describe('the gateway page: the Kit AI bridge', () => {
  it('lists the open document with the kit’s capabilities', async () => {
    const { map } = editors(['context', 'changes', 'model'])
    expect(await answer(map, 'kit/documents', {})).toEqual({ documents: [{ path: 'tables/tasks.ktable', kit: 'kit.table', dirty: true, revision: 7, capabilities: ['context', 'changes', 'model'] }] })
  })

  it('answers version, changes and premise from the editor, and runs with the call context the gateway planned', async () => {
    const { map, asked } = editors(['context', 'changes', 'model', 'premises'])
    const call = (tool: string, args: Record<string, unknown>) => answer(map, 'kit/call', { path: './tables/tasks.ktable', kit: 'kit.table', tool, arguments: args })
    expect(await call('version', {})).toEqual({ version: 'AQID' })
    expect(await call('changes', { since: 'AQID' })).toEqual({ changes: { created: [] }, version: 'AQIE' })
    expect(await call('premise', { method: 'identity', params: { ids: ['a'] } })).toEqual({ unproven: [] })
    expect(await call('premise', { method: 'none' })).toBeNull()
    const steps = [{ command: 'cell.set', params: { value: 1 }, context: { on: ['cell:A1'], part: { sheet: 1 } } }]
    const ran = (await call('run', { steps, save: false })) as Record<string, unknown>
    expect(ran.completed).toEqual([{ command: 'cell.set', changed: true, result: null }])
    // The document as the headless path answers it: no selection, no session bookkeeping.
    expect(ran.document).toEqual({ summary: 'two cells', details: { cells: 2 } })
    expect(asked.find(([what]) => what === 'run')?.[1]).toEqual({ steps, save: false, options: {} })
    const inspected = await call('inspect', { context: { part: { sheet: 2 } }, part: 2 })
    expect(inspected).toEqual({ document: { summary: 'two cells', details: { cells: 2 } } })
    expect(asked.filter(([what]) => what === 'inspect').at(-1)?.[1]).toEqual({ context: { part: { sheet: 2 } }, part: 2 })
    const batch = (await call('batch', { ops: [{ op: 'set' }], load: [], save: true })) as Record<string, unknown>
    expect(batch).toEqual({ results: [null], loaded: [], saved: true })
  })

  // sdk.agent.export-outputs/open-editor
  it('hands over the next chunk of a file a run answered, from the document or the draft', async () => {
    const { map } = editors(['outputs', 'draft'])
    const asked: unknown[] = []
    Object.assign(map.get('tables/tasks.ktable')!.connection.ai, {
      takeOutput: async (output: string, options: unknown) => (asked.push([output, options]), new Uint8Array([0, 255, 7]).buffer),
    })
    const take = (args: Record<string, unknown>) => answer(map, 'kit/call', { path: 'tables/tasks.ktable', kit: 'kit.table', tool: 'take_output', arguments: args })
    expect(await take({ output: 'out-1' })).toEqual({ data: 'AP8H' })
    await take({ output: 'out-2', draft: true })
    expect(asked).toEqual([['out-1', {}], ['out-2', { draft: true }]])
    const { map: without } = editors([])
    const refused = await answer(without, 'kit/call', { path: 'tables/tasks.ktable', tool: 'take_output', arguments: { output: 'out-1' } }).catch((error: unknown) => failure(error))
    expect(refused).toMatchObject({ code: -32000, data: { code: 'unsupported' } })
  })

  it('runs a host’s system write as the app it names', async () => {
    const { map, asked } = editors(['context', 'changes', 'model'])
    const steps = [{ command: 'cell.set', params: { value: 1 } }]
    await answer(map, 'kit/call', { path: 'tables/tasks.ktable', kit: 'kit.table', tool: 'run', arguments: { steps, save: false, origin: 'system', originLabel: 'emailsync' } })
    expect(asked.find(([what]) => what === 'run')?.[1]).toEqual({ steps, save: false, options: { origin: 'system', originLabel: 'emailsync' } })
  })

  // regressions/issue-host-run-in-open-editor
  it('passes on the form a host’s system write is in', async () => {
    const { map, asked } = editors(['context', 'changes', 'model'])
    const steps = [{ command: 'record.add', params: { table: 'table:1' } }]
    await answer(map, 'kit/call', { path: 'tables/tasks.ktable', kit: 'kit.table', tool: 'run', arguments: { steps, save: false, origin: 'system', originLabel: 'emailsync', form: 'published' } })
    expect(asked.find(([what]) => what === 'run')?.[1]).toEqual({ steps, save: false, options: { origin: 'system', originLabel: 'emailsync', form: 'published' } })
  })

  it('refuses what the kit does not list, with a code the gateway reads', async () => {
    const { map } = editors([])
    const call = (tool: string) => answer(map, 'kit/call', { path: 'tables/tasks.ktable', tool, arguments: {} })
    for (const tool of ['version', 'changes', 'batch', 'describe', 'check']) {
      const refused = await call(tool).catch((error: unknown) => failure(error))
      expect(refused, tool).toMatchObject({ code: -32000, data: { code: 'unsupported' } })
    }
    await expect(answer(map, 'kit/call', { path: 'other.ktable', tool: 'inspect' })).rejects.toThrow(/not open in a kit editor here/)
    await expect(answer(map, 'kit/call', { path: 'tables/tasks.ktable', kit: 'kit.note', tool: 'inspect' })).rejects.toThrow(/open in kit\.table/)
    await expect(answer(map, 'kit/other', {})).rejects.toThrow(/unknown bridge method/)
    const { map: readOnly } = editors([], true)
    const refused = await answer(readOnly, 'kit/call', { path: 'tables/tasks.ktable', tool: 'run', arguments: { steps: [{ command: 'x' }] } }).catch((error: unknown) => failure(error))
    expect(refused).toMatchObject({ data: { code: 'read-only' } })
  })

  it('reads server-sent events across chunks and backs off when the stream breaks', () => {
    const first = events('data: {"a":1}\n\ndata: {"b"')
    expect(first.messages).toEqual(['{"a":1}'])
    expect(events(`${first.rest}:2}\r\n\r\n: keep-alive\n\n`).messages).toEqual(['{"b":2}'])
    expect([0, 1, 2, 3, 10].map(backoff)).toEqual([500, 1000, 2000, 4000, 10000])
  })
})

describe('the gateway page keeps a commenter\'s comments (Kit UI protocol UI-R7)', () => {
  it('stores the KDM state a read-only document\'s kit writes, as it stores a save\'s', async () => {
    const sent: Array<{ path: string; method?: string; headers: Headers }> = []
    const gateway = {
      fetch: async (path: string, init: RequestInit = {}) => {
        sent.push({ path, method: init.method, headers: new Headers(init.headers) })
        // As the gateway answers: 204 to a read while nothing is stored, 200 to a write.
        if (init.method !== 'PUT') return new Response(null, { status: 204 })
        return new Response(JSON.stringify({ code: 0, data: null }), { status: 200 })
      },
    } as unknown as Gateway
    const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', true, { version: null })
    await host.kdmStateWrite!({ path: 'notes/a.md', snapshot: new ArrayBuffer(3), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(0) })
    // No read came before this write, so the page first learns the stored data version (D7); then the one PUT.
    expect(sent).toHaveLength(2)
    expect(sent[0].method ?? 'GET').toBe('GET')
    expect(sent[1].method).toBe('PUT')
    expect(sent[1].path).toBe(`api/v1/kits/kdm-state?${new URLSearchParams({ path: 'notes/a.md', kit: 'kit.note' })}`)
    expect(sent[1].headers.get('Kition-File-Stamp')).toBe('v1')
    expect(sent[1].headers.get('Kition-Comments-Length')).toBeNull()
    // `null` deletes the stored part (a length of 0); absent, above, keeps it (document-data-1218 review fix #7).
    await host.kdmStateWrite!({ path: 'notes/a.md', snapshot: new ArrayBuffer(3), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(0), comments: null })
    expect(sent).toHaveLength(3)
    expect(sent[2].method).toBe('PUT')
    expect(sent[2].headers.get('Kition-Comments-Length')).toBe('0')
    // Still only its own document.
    await expect(host.kdmStateWrite!({ path: 'notes/b.md', snapshot: new ArrayBuffer(3), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(0) })).rejects.toThrow(/not this editor's document/)
  })
})

describe('the gateway page reads a comments part kept alone (document-data-1218 review fix #7)', () => {
  it('answers `{ comments }` when the gateway keeps no KDM state of this kit', async () => {
    const comments = { format: 'kition-comments/1', role: 'home', file: { sha256: 'a'.repeat(64) }, threads: [] }
    const part = new TextEncoder().encode(JSON.stringify(comments))
    const gateway = {
      fetch: async () =>
        new Response(packKdmState({ snapshot: new ArrayBuffer(0), blobs: new ArrayBuffer(0) }, part), {
          status: 200,
          headers: { 'Kition-Comments-Length': String(part.byteLength), 'Kition-Kdm-State': 'none' },
        }),
    } as unknown as Gateway
    const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, { version: null })
    expect(await host.kdmStateRead!({ path: 'notes/a.md' })).toEqual({ comments })
  })
})

describe('the gateway page commits the document data over the version it read (document-data D7)', () => {
  it('sends the data version it read, and turns the gateway\'s conflict into the editor\'s', async () => {
    let stored: string | null = null
    const sent: Array<{ method?: string; headers: Headers }> = []
    const gateway = {
      fetch: async (_path: string, init: RequestInit = {}) => {
        const headers = new Headers(init.headers)
        sent.push({ method: init.method, headers })
        if (init.method !== 'PUT') return new Response(null, { status: 204, headers: stored ? { 'Kition-Data-Version': stored } : {} })
        const expected = headers.get('Kition-Expected-Data-Version')
        if (expected !== null && expected !== (stored ?? 'none')) {
          return new Response(JSON.stringify({ code: 40914, message: 'changed since it was read', data: { reason: 'conflict', version: stored } }), { status: 409 })
        }
        stored = headers.get('Kition-Kdm-State-Version')
        return new Response(JSON.stringify({ code: 0, data: { version: stored } }), { status: 200 })
      },
    } as unknown as Gateway
    const write = async (host: ReturnType<typeof hostHandlers>, version: number) =>
      await host.kdmStateWrite!({ path: 'notes/a.md', snapshot: new ArrayBuffer(3), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new Uint8Array([version]).buffer })
    const first = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, { version: null })
    const second = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, { version: null })
    // Both editors open the document: nothing is stored yet.
    expect(await first.kdmStateRead!({ path: 'notes/a.md' })).toBeNull()
    expect(await second.kdmStateRead!({ path: 'notes/a.md' })).toBeNull()
    await write(first, 1)
    expect(sent.at(-1)?.headers.get('Kition-Expected-Data-Version')).toBe('none')
    // The second commits over data it did not read: the editor's conflict, and nothing is written.
    const refused = await write(second, 2).catch((error: unknown) => error)
    expect(refused).toMatchObject({ code: -32000, data: { reason: 'conflict' } })
    expect(stored).toBe('AQ==')
    // Read again, it commits over what the first wrote; the first, behind now, is refused.
    await second.kdmStateRead!({ path: 'notes/a.md' })
    await write(second, 2)
    expect(sent.at(-1)?.headers.get('Kition-Expected-Data-Version')).toBe('AQ==')
    expect(stored).toBe('Ag==')
    await expect(write(first, 3)).rejects.toMatchObject({ data: { reason: 'conflict' } })
  })
})

describe('the gateway page saves over a file that was moved or deleted', () => {
  it('answers the refusal as a conflict, and makes the file anew only for a save over no version', async () => {
    let stamp: string | null = null
    const puts: URLSearchParams[] = []
    const gateway = {
      fetch: async () => new Response(null, stamp ? { status: 200, headers: { etag: stamp } } : { status: 404 }),
      json: async (path: string) => {
        const query = new URLSearchParams(path.split('?')[1])
        puts.push(query)
        if (query.has('document') && query.get('expected') !== stamp) throw new GatewayError('`notes/a.md` changed since the editor read it', 409, 'file_conflict')
        if (!query.has('document') && stamp) throw new GatewayError('`notes/a.md` exists already', 400, null)
        return { version: (stamp = `"${puts.length}"`) }
      },
    } as unknown as Gateway
    const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, { version: '"0"' })
    const save = (expected: string | null) => Promise.resolve(host.write!({ path: 'notes/a.md', bytes: new ArrayBuffer(1), mode: 'save', expected }))
    await expect(save('"0"')).rejects.toMatchObject({ code: -32000, data: { reason: 'conflict' } })
    expect(stamp).toBeNull()
    // The person kept the edits: a new file, which replaces none.
    expect(await save(null)).toEqual({ path: 'notes/a.md', version: '"2"' })
    expect(puts.at(-1)!.has('document')).toBe(false)
    // Over no version while a file is there: the version this page holds of it, as ever.
    await save(null)
    expect(Object.fromEntries(puts.at(-1)!)).toEqual({ path: 'notes/a.md', document: 'notes/a.md', expected: '"2"' })
    // Bytes that give the file its password are said to: the gateway keeps no copy of the file as it was.
    await host.write!({ path: 'notes/a.md', bytes: new ArrayBuffer(1), mode: 'save', expected: stamp, protects: true })
    expect(puts.at(-1)!.get('protects')).toBe('true')
  })
})

describe('the gateway page reads the stored document data as the kit checks it (document-data D5, D7)', () => {
  const part = (anchor: unknown) => ({ format: 'kition-comments/1', role: 'home', file: { sha256: 'a'.repeat(64) }, threads: [{ id: 'thread:t1', anchor, resolved: false, comments: [{ id: 'comment:c1', author: 'u1', body: 'Why?' }] }] })
  const answering = (body: ArrayBuffer | null, headers: Record<string, string>, status = 200) => {
    const sent: Array<{ method?: string; headers: Headers }> = []
    const gateway = {
      fetch: async (_path: string, init: RequestInit = {}) => {
        sent.push({ method: init.method, headers: new Headers(init.headers) })
        if (init.method === 'PUT') return new Response(JSON.stringify({ code: 0, data: { version: 'd3' } }), { status: 200 })
        return new Response(body, { status, headers })
      },
    } as unknown as Gateway
    return { gateway, sent }
  }
  const write = (host: ReturnType<typeof hostHandlers>) => host.kdmStateWrite!({ path: 'notes/a.md', snapshot: new ArrayBuffer(3), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(0), comments: null })

  it('answers a part or a body that does not check as data that cannot be read, holds no data version for it, and writes nothing after it', async () => {
    const bad = new TextEncoder().encode(JSON.stringify(part({ page: 'p', field: '' })))
    const good = new TextEncoder().encode(JSON.stringify(part({ page: 'p' })))
    const nothing = new TextEncoder().encode('null')
    const state = (snapshot: number, blobs: number, comments: Uint8Array | null) => packKdmState({ snapshot: new ArrayBuffer(snapshot), blobs: new ArrayBuffer(blobs) }, comments)
    const cases: Array<[string, ArrayBuffer, Record<string, string>]> = [
      ['a comments part alone that does not check', state(0, 0, bad), { 'Kition-Comments-Length': String(bad.byteLength), 'Kition-Kdm-State': 'none', 'Kition-Data-Version': 'd2' }],
      ['a KDM state with a part that does not check', state(2, 0, bad), { 'Kition-Comments-Length': String(bad.byteLength), 'Kition-File-Stamp': 'v1', 'Kition-Data-Version': 'd2' }],
      ['a part that is not JSON', state(2, 0, new Uint8Array([123])), { 'Kition-Comments-Length': '1', 'Kition-File-Stamp': 'v1', 'Kition-Data-Version': 'd2' }],
      ['a body that does not unpack', new Uint8Array([1, 2, 3]).buffer, { 'Kition-File-Stamp': 'v1', 'Kition-Data-Version': 'd2' }],
      ['a KDM state whose part length is not a number', state(2, 0, good), { 'Kition-Comments-Length': 'bad', 'Kition-File-Stamp': 'v1', 'Kition-Data-Version': 'd2' }],
      ['a KDM state whose part length is not a whole number', state(2, 0, good), { 'Kition-Comments-Length': `${good.byteLength}.0`, 'Kition-File-Stamp': 'v1', 'Kition-Data-Version': 'd2' }],
      ['a KDM state whose part length is longer than the body', state(2, 0, good), { 'Kition-Comments-Length': String(good.byteLength + 20), 'Kition-File-Stamp': 'v1', 'Kition-Data-Version': 'd2' }],
      ['a KDM state whose advertised part is null', state(2, 0, nothing), { 'Kition-Comments-Length': '4', 'Kition-File-Stamp': 'v1', 'Kition-Data-Version': 'd2' }],
      ['a part alone whose advertised part is null', state(0, 0, nothing), { 'Kition-Comments-Length': '4', 'Kition-Kdm-State': 'none', 'Kition-Data-Version': 'd2' }],
      ['a part alone whose frame names a snapshot', state(1, 0, good), { 'Kition-Comments-Length': String(good.byteLength), 'Kition-Kdm-State': 'none', 'Kition-Data-Version': 'd2' }],
      ['a part alone whose frame holds blobs too', state(0, 2, good), { 'Kition-Comments-Length': String(good.byteLength), 'Kition-Kdm-State': 'none', 'Kition-Data-Version': 'd2' }],
      ['a part alone without its frame', good.slice().buffer as ArrayBuffer, { 'Kition-Comments-Length': String(good.byteLength), 'Kition-Kdm-State': 'none', 'Kition-Data-Version': 'd2' }],
      ['a part alone with no part', state(0, 0, null), { 'Kition-Kdm-State': 'none', 'Kition-Data-Version': 'd2' }],
    ]
    for (const [what, body, headers] of cases) {
      const { gateway, sent } = answering(body, headers)
      const held: Held = { version: null }
      const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, held)
      await expect(host.kdmStateRead!({ path: 'notes/a.md' }), what).rejects.toMatchObject({ data: { reason: 'unreadable' } })
      expect(held.data, what).toBeUndefined()
      // A write after the read that failed goes nowhere: not over the data version it saw.
      await expect(write(host), what).rejects.toMatchObject({ data: { reason: 'unreadable' } })
      expect(sent.filter((request) => request.method === 'PUT'), what).toEqual([])
    }
  })

  it('reads an anchor whose optional member is null as the store does', async () => {
    const stored = part({ page: 'p', field: null })
    const bytes = new TextEncoder().encode(JSON.stringify(stored))
    const { gateway } = answering(packKdmState({ snapshot: new ArrayBuffer(0), blobs: new ArrayBuffer(0) }, bytes), { 'Kition-Comments-Length': String(bytes.byteLength), 'Kition-Kdm-State': 'none', 'Kition-Data-Version': 'd2' })
    const held: Held = { version: null }
    const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, held)
    expect(await host.kdmStateRead!({ path: 'notes/a.md' })).toEqual({ comments: part({ page: 'p' }) })
    expect(held.data).toBe('d2')
  })

  it('still gives a comments part that checks with a KDM state that does not read', async () => {
    const good = part({ page: 'p' })
    const bytes = new TextEncoder().encode(JSON.stringify(good))
    // The comments part is longer than what follows the snapshot it names.
    const body = packKdmState({ snapshot: new ArrayBuffer(0), blobs: new ArrayBuffer(0) }, bytes)
    new DataView(body).setBigUint64(0, BigInt(body.byteLength), true)
    const { gateway } = answering(body, { 'Kition-Comments-Length': String(bytes.byteLength), 'Kition-File-Stamp': 'v1', 'Kition-Data-Version': 'd2' })
    const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, { version: null })
    await expect(host.kdmStateRead!({ path: 'notes/a.md' })).rejects.toMatchObject({ data: { reason: 'unreadable', comments: good } })
  })

  it('writes before any read only where the gateway confirms nothing is stored for the editor, over that version', async () => {
    // Nothing stored, or nothing of this kit's (another kit's state without comments): the editor had nothing to read.
    for (const [headers, expected] of [[{}, 'none'], [{ 'Kition-Data-Version': 'd2' }, 'd2']] as const) {
      const { gateway, sent } = answering(null, headers, 204)
      const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, { version: null })
      await host.kdmStateWrite!({ path: 'notes/a.md', snapshot: new ArrayBuffer(3), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(0) })
      expect(sent.map((request) => request.method ?? 'GET')).toEqual(['GET', 'PUT'])
      expect(sent[1].headers.get('Kition-Expected-Data-Version')).toBe(expected)
    }
    // Stored data the editor did not read (whether it reads or not): knowing its version is no
    // permission; the write is refused, and so is the next, without asking again.
    const comments = new TextEncoder().encode(JSON.stringify(part({ page: 'p' })))
    for (const [what, body, headers] of [
      ['an empty answer', new ArrayBuffer(0), { 'Kition-Data-Version': 'd2' }],
      ['a KDM state', packKdmState({ snapshot: new ArrayBuffer(2), blobs: new ArrayBuffer(0) }, comments), { 'Kition-Comments-Length': String(comments.byteLength), 'Kition-File-Stamp': 'v1', 'Kition-Data-Version': 'd2' }],
      ['a comments part alone', packKdmState({ snapshot: new ArrayBuffer(0), blobs: new ArrayBuffer(0) }, comments), { 'Kition-Comments-Length': String(comments.byteLength), 'Kition-Kdm-State': 'none', 'Kition-Data-Version': 'd2' }],
    ] as const) {
      const { gateway, sent } = answering(body, headers)
      const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, { version: null })
      await expect(write(host), what).rejects.toMatchObject({ data: { reason: 'unreadable' } })
      await expect(write(host), what).rejects.toMatchObject({ data: { reason: 'unreadable' } })
      expect(sent.map((request) => request.method ?? 'GET'), what).toEqual(['GET'])
      // A read that succeeds gives the permission back.
      if (what !== 'an empty answer') {
        await host.kdmStateRead!({ path: 'notes/a.md' })
        await write(host)
        expect(sent.at(-1)?.method, what).toBe('PUT')
        expect(sent.at(-1)?.headers.get('Kition-Expected-Data-Version'), what).toBe('d2')
      }
    }
    // A version it cannot learn: nothing is written.
    const sent: string[] = []
    const failing = {
      fetch: async (_path: string, init: RequestInit = {}) => {
        sent.push(init.method ?? 'GET')
        return new Response(JSON.stringify({ code: 50013, message: 'does not read', data: { reason: 'unreadable' } }), { status: 500 })
      },
    } as unknown as Gateway
    const host = hostHandlers(failing, 'kit.note', 'notes/a.md', false, { version: null })
    await expect(host.kdmStateWrite!({ path: 'notes/a.md', snapshot: new ArrayBuffer(3), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(0) })).rejects.toThrow()
    expect(sent).toEqual(['GET'])
  })

  it('writes over the empty data version it wrote, not over none', async () => {
    let stored: string | null = null
    const sent: Headers[] = []
    const gateway = {
      fetch: async (_path: string, init: RequestInit = {}) => {
        const headers = new Headers(init.headers)
        if (init.method !== 'PUT') return new Response(null, { status: 204 })
        sent.push(headers)
        if (headers.get('Kition-Expected-Data-Version') !== (stored ?? 'none')) return new Response(JSON.stringify({ code: 40914, message: 'changed', data: { reason: 'conflict', version: stored } }), { status: 409 })
        stored = ''
        return new Response(JSON.stringify({ code: 0, data: { version: '' } }), { status: 200 })
      },
    } as unknown as Gateway
    const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, { version: null })
    expect(await host.kdmStateRead!({ path: 'notes/a.md' })).toBeNull()
    const write = () => host.kdmStateWrite!({ path: 'notes/a.md', snapshot: new ArrayBuffer(3), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(0) })
    await write()
    await write()
    expect(sent.map((headers) => headers.get('Kition-Expected-Data-Version'))).toEqual(['none', ''])
  })
})

describe('the gateway page follows the gateway\'s answers on the document data (document-data D5, D7, D19)', () => {
  const part = { format: 'kition-comments/1', role: 'home', file: { sha256: 'a'.repeat(64) }, threads: [{ id: 'thread:t1', anchor: { page: 'p' }, resolved: false, comments: [{ id: 'comment:c1', author: 'u1', body: 'Why?' }] }] }
  const write = (host: ReturnType<typeof hostHandlers>) => host.kdmStateWrite!({ path: 'notes/a.md', snapshot: new ArrayBuffer(3), blobs: new ArrayBuffer(0), fileStamp: 'v1', version: new ArrayBuffer(0) })

  it('takes the next data version from the write\'s answer: nothing stored there is none', async () => {
    const sent: Headers[] = []
    const answers: unknown[] = [{ version: null }, {}, { version: '7' }]
    const gateway = {
      fetch: async (_path: string, init: RequestInit = {}) => {
        if (init.method !== 'PUT') return new Response(null, { status: 204, headers: { 'Kition-Data-Version': '5' } })
        sent.push(new Headers(init.headers))
        return new Response(JSON.stringify({ code: 0, data: answers.shift() }), { status: 200 })
      },
    } as unknown as Gateway
    const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, { version: null })
    expect(await host.kdmStateRead!({ path: 'notes/a.md' })).toBeNull()
    for (let i = 0; i < 4; i += 1) await write(host)
    expect(sent.map((headers) => headers.get('Kition-Expected-Data-Version'))).toEqual(['5', 'none', 'none', '7'])
  })

  it('takes the version of a write the gateway committed with warnings, and logs the warnings', async () => {
    const sent: Headers[] = []
    const answers: unknown[] = [{ version: '8', warnings: ['the KDM state of `notes/a.md` was kept, then: no checkpoint'] }, { version: '9' }]
    const gateway = {
      fetch: async (_path: string, init: RequestInit = {}) => {
        if (init.method !== 'PUT') return new Response(null, { status: 204, headers: { 'Kition-Data-Version': '7' } })
        sent.push(new Headers(init.headers))
        return new Response(JSON.stringify({ code: 0, data: answers.shift() }), { status: 200 })
      },
    } as unknown as Gateway
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const held: Held = { version: null }
      const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, held)
      expect(await host.kdmStateRead!({ path: 'notes/a.md' })).toBeNull()
      await write(host)
      expect(held.data).toBe('8')
      expect(warn.mock.calls.some((call) => JSON.stringify(call).includes('no checkpoint'))).toBe(true)
      await write(host)
      expect(sent.map((headers) => headers.get('Kition-Expected-Data-Version'))).toEqual(['7', '8'])
    } finally {
      warn.mockRestore()
    }
  })

  it('answers a state that does not read, beside a comments part that does, as data that cannot be read with that part', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(part))
    const sent: string[] = []
    const gateway = {
      fetch: async (_path: string, init: RequestInit = {}) => {
        sent.push(init.method ?? 'GET')
        return new Response(packKdmState({ snapshot: new ArrayBuffer(0), blobs: new ArrayBuffer(0) }, bytes), {
          status: 200,
          headers: { 'Kition-Comments-Length': String(bytes.byteLength), 'Kition-Kdm-State': 'unreadable', 'Kition-Data-Version': '4' },
        })
      },
    } as unknown as Gateway
    const held: Held = { version: null }
    const host = hostHandlers(gateway, 'kit.note', 'notes/a.md', false, held)
    await expect(host.kdmStateRead!({ path: 'notes/a.md' })).rejects.toMatchObject({ code: -32000, data: { reason: 'unreadable', comments: part } })
    // No data version is held for it, and a write that comes anyway does not go over it: the
    // failed read is remembered, so the page does not even ask again.
    expect(held.data).toBeUndefined()
    await expect(write(host)).rejects.toMatchObject({ data: { reason: 'unreadable' } })
    expect(sent).toEqual(['GET'])
  })
})
