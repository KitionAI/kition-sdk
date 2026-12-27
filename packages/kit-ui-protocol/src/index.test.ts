// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { HOST_SERVICES, KITION_COMMENTS_FORMAT, checkStoredDocumentData, fitComments, unreadableDocumentData, unreadableDocumentDataComments, parseKitionComments, isTemplateThumbnail, parseTemplate, parseTemplateList, TEMPLATE_LIST_LIMIT, TEMPLATE_THUMBNAIL_LIMIT, serviceAllowed, parseClipboardContent, parseCommentAnchor, parseServiceParams, parseDocumentPermissions, parseWatermark, GENERATE_PURPOSES, KitPeer, KitRpcError, hostRequestErrorReason, isDocumentRelativePath, isGeneratePurpose, linkPathFrom, LINK_TEXT_LIMIT, LINKS_CHANGED_LIMIT, parseLinksChanged, parseKitView, parseLinksPickParams, parsePeers, parsePresence, parseSchemaReport, PRESENCE_SELECTION_LIMIT, type HostPeer, type KitSidePeer } from './index'

/** A connected host/kit pair of peers, over a real `MessageChannel`. */
function peers() {
  const channel = new MessageChannel()
  const host: HostPeer = new KitPeer(channel.port1, 'h')
  const kit: KitSidePeer = new KitPeer(channel.port2, 'k')
  return { host, kit }
}

describe('kdmState/info and kdmState/changed', () => {
  it('answers kdmState/info with the KDM state\'s own id, or null when it has none', async () => {
    const { host, kit } = peers()
    kit.handle('kdmState/info', () => ({ docId: 'room-1' }))
    expect(await host.request('kdmState/info', {})).toEqual({ docId: 'room-1' })
    kit.handle('kdmState/info', () => ({ docId: null }))
    expect(await host.request('kdmState/info', {})).toEqual({ docId: null })
    host.close()
    kit.close()
  })

  it('carries kdmState/changed as a notification, not a request', async () => {
    const { host, kit } = peers()
    const heard: ArrayBuffer[] = []
    host.on('kdmState/changed', (params) => heard.push(params.version))
    kit.notify('kdmState/changed', { version: new Uint8Array([4, 2]).buffer })
    await vi.waitFor(() => expect(heard).toHaveLength(1))
    expect(new Uint8Array(heard[0])).toEqual(new Uint8Array([4, 2]))
    host.close()
    kit.close()
  })
})

describe('presence', () => {
  it('checks a presence and a peer list from the other side', () => {
    expect(parsePresence(null)).toBeNull()
    expect(parsePresence({})).toEqual({ selection: [] })
    const many = Array.from({ length: PRESENCE_SELECTION_LIMIT + 5 }, (_, index) => `id-${index}`)
    expect(parsePresence({ selection: many })?.selection).toHaveLength(PRESENCE_SELECTION_LIMIT)
    expect(parsePresence({ selection: ['a'], caret: { object: 'b', field: 'text', offset: 1.5 } })).toEqual({ selection: ['a'] })
    expect(
      parsePeers([
        { principal: 'p1', name: 'Alice', color: '#e5484d', selection: ['a'], caret: { object: 'b', field: 'text', offset: 2 } },
        { name: 'Nobody' },
        'Bob',
        { principal: 'p2', name: 'Bob', selection: [] },
      ]),
    ).toEqual([
      { principal: 'p1', name: 'Alice', color: '#e5484d', selection: ['a'], caret: { object: 'b', field: 'text', offset: 2 } },
      { principal: 'p2', name: 'Bob', color: '', selection: [] },
    ])
    expect(parsePeers('nobody')).toEqual([])
  })
})

describe('document/schema', () => {
  it('takes a report of a newer schema with whole numbers, and nothing else', () => {
    expect(parseSchemaReport({ reads: 1, newestAuthor: 2 })).toEqual({ reads: 1, newestAuthor: 2 })
    expect(parseSchemaReport({ reads: 2, newestAuthor: 2 })).toBeNull()
    expect(parseSchemaReport({ reads: 3, newestAuthor: 2 })).toBeNull()
    expect(parseSchemaReport({ reads: 1, newestAuthor: 2.5 })).toBeNull()
    expect(parseSchemaReport({ reads: '1', newestAuthor: 2 })).toBeNull()
    expect(parseSchemaReport(null)).toBeNull()
  })
})

describe('generation purposes', () => {
  it('are the defined ones, or the kit’s own as <kit>.<name>', () => {
    expect(GENERATE_PURPOSES).toEqual(['ai-field', 'rewrite'])
    for (const purpose of GENERATE_PURPOSES) expect(isGeneratePurpose(purpose)).toBe(true)
    expect(isGeneratePurpose('note.outline', 'kit.note')).toBe(true)
    expect(isGeneratePurpose('note.ask-2', 'kit.note')).toBe(true)
    expect(isGeneratePurpose('note.outline')).toBe(false)
    expect(isGeneratePurpose('note.outline', 'kit.table')).toBe(false)
    for (const purpose of ['note-rewrite', 'note.', 'note.Outline', 'note.a.b', 'note. x', '']) expect(isGeneratePurpose(purpose, 'kit.note'), purpose).toBe(false)
    expect(isGeneratePurpose(7, 'kit.note')).toBe(false)
  })
})

describe('host request refusals', () => {
  it('reads the reason of a refused host/generate or host/action, and nothing else', () => {
    expect(hostRequestErrorReason(new KitRpcError(-32000, 'no credits', { reason: 'quota' }))).toBe('quota')
    expect(hostRequestErrorReason(new KitRpcError(-32000, 'gone', { reason: 'not-found' }))).toBe('not-found')
    expect(hostRequestErrorReason(new KitRpcError(-32000, 'odd', { reason: 'held' }))).toBeNull()
    expect(hostRequestErrorReason(new KitRpcError(-32601, 'unsupported'))).toBeNull()
    expect(hostRequestErrorReason(new Error('plain'))).toBeNull()
  })

  it('checks a view: known members of their types, nothing else', () => {
    expect(parseKitView({ path: 'tables/3', page: 2, heading: ['Plan', 'Risks'], time: 1.5 })).toEqual({ path: 'tables/3', page: 2, heading: ['Plan', 'Risks'], time: 1.5 })
    expect(parseKitView({ objectId: 'o1', extra: 'x', slide: 0, sheet: 7, cell: '', heading: [1] })).toEqual({ objectId: 'o1' })
    expect(parseKitView({ extra: 1 })).toBeNull()
    expect(parseKitView(['path'])).toBeNull()
    expect(parseKitView('tables/3')).toBeNull()
    expect(parseKitView(undefined)).toBeNull()
  })
})

describe('picking a file to link', () => {
  it('checks links/pick params', () => {
    expect(parseLinksPickParams({ purpose: 'library', accept: ['KDESIGN', 'kdesign', 'fig'] })).toEqual({ purpose: 'library', accept: ['kdesign', 'fig'], multiple: false })
    expect(parseLinksPickParams({ purpose: 'pictures', accept: ['png'], multiple: true })).toEqual({ purpose: 'pictures', accept: ['png'], multiple: true })
    for (const value of [null, {}, { purpose: 'x' }, { purpose: 'x', accept: [] }, { purpose: 'x', accept: ['.png'] }, { purpose: 'x', accept: ['a/b'] }, { purpose: 1, accept: ['png'] }, { purpose: 'x', accept: [3] }]) {
      expect(parseLinksPickParams(value), JSON.stringify(value)).toBeNull()
    }
  })

  it("names a workspace file from the document's folder (HC-P2)", () => {
    expect(linkPathFrom('Home.kdesign', 'libraries/Icons.kdesign')).toBe('libraries/Icons.kdesign')
    expect(linkPathFrom('designs/Home.kdesign', 'designs/Icons.kdesign')).toBe('Icons.kdesign')
    expect(linkPathFrom('designs/app/Home.kdesign', 'libraries/Icons.kdesign')).toBe('../../libraries/Icons.kdesign')
    expect(linkPathFrom('designs/app/Home.kdesign', 'designs/lib/Icons.kdesign')).toBe('../lib/Icons.kdesign')
    expect(linkPathFrom('a/b.kdesign', 'a')).toBe('../a')
  })
})

describe('a document reports its links (links/changed, UI-N1)', () => {
  it('keeps well-formed links with document-relative targets and leaves the rest out', () => {
    const links = parseLinksChanged({
      links: [
        { id: 'item:5', kind: 'media', target: { path: '../clips/interview.mov' }, text: 'Interview' },
        { id: 'l2', kind: 'link', target: { name: 'Plan' } },
        { id: 'l3', kind: 'embed', target: { path: 'notes/Plan.md', fileId: 'd1' }, text: 'x'.repeat(300) },
        { id: 'abs', kind: 'media', target: { path: '/Users/me/clip.mov' } },
        { id: 'drive', kind: 'media', target: { path: 'C:/clip.mov' } },
        { id: 'url', kind: 'link', target: { path: 'https://example.com/a' } },
        { id: 'back', kind: 'media', target: { path: 'clips\\a.mov' } },
        { id: 'dot', kind: 'media', target: { path: './a.mov' } },
        { id: 'kind', kind: 'picture', target: { path: 'a.png' } },
        { id: '', kind: 'media', target: { path: 'a.png' } },
        { id: 'none', kind: 'media', target: {} },
        'not a link',
      ],
    })
    expect(links?.map((link) => link.id)).toEqual(['item:5', 'l2', 'l3'])
    expect(links?.[0]).toEqual({ id: 'item:5', kind: 'media', target: { path: '../clips/interview.mov' }, text: 'Interview' })
    expect(links?.[2].text).toHaveLength(LINK_TEXT_LIMIT)
    expect(parseLinksChanged({})).toBeNull()
    expect(parseLinksChanged(null)).toBeNull()
    const many = Array.from({ length: LINKS_CHANGED_LIMIT + 5 }, (_, i) => ({ id: `l${i}`, kind: 'media', target: { path: `f${i}.mov` } }))
    expect(parseLinksChanged({ links: many })).toHaveLength(LINKS_CHANGED_LIMIT)
  })

  it('tells a document-relative path from an absolute one', () => {
    for (const ok of ['a.mov', 'clips/a.mov', '../../media/a.mov']) expect(isDocumentRelativePath(ok), ok).toBe(true)
    for (const bad of ['', '/a.mov', 'C:/a.mov', 'file:a.mov', 'a//b.mov', 'a/./b.mov', 'a\\b.mov']) expect(isDocumentRelativePath(bad), bad).toBe(false)
  })
})

describe('document permissions and watermark (managed co-editing D2)', () => {
  it('allows everything when the host sends no permissions, and only true flags otherwise', () => {
    expect(parseDocumentPermissions(undefined)).toEqual({ download: true, export: true, share: true })
    expect(parseDocumentPermissions({ download: true, export: 1, share: false })).toEqual({ download: true, export: false, share: false })
    expect(parseDocumentPermissions('all')).toEqual({ download: false, export: false, share: false })
  })

  it('keeps copy optional for older hosts and accepts an explicit switch (EM33)', () => {
    for (const copy of [true, false]) expect(parseDocumentPermissions({ copy }).copy).toBe(copy)
    expect(parseDocumentPermissions({}).copy).toBeUndefined()
  })

  it('draws a checked watermark or none', () => {
    expect(parseWatermark({ text: ' Ann ' })).toEqual({ text: 'Ann' })
    expect(parseWatermark(null)).toBeNull()
    expect(parseWatermark({ text: '' })).toBeNull()
    expect(parseWatermark({ text: 'x'.repeat(257) })).toBeNull()
    expect(parseWatermark({ text: 'a\u0007b' })).toBeNull()
  })
})

describe('host services and comment anchors (D4)', () => {
  it('keeps well-formed anchors only', () => {
    expect(parseCommentAnchor({ ids: ['a', 'b'], range: { start: 1, end: 4 }, quote: 'abc', page: 's3', label: 'Slide 3' })).toEqual({ ids: ['a', 'b'], range: { start: 1, end: 4 }, quote: 'abc', page: 's3', label: 'Slide 3' })
    // One structure in every kit (KitCommon CM-C3): a field, a point, and a page without ids.
    expect(parseCommentAnchor({ ids: ['p1'], field: 'body', range: { start: 0, end: 2 }, extra: true })).toEqual({ ids: ['p1'], field: 'body', range: { start: 0, end: 2 } })
    expect(parseCommentAnchor({ page: 'artboard-1', point: { x: 12.5, y: -4 }, label: 'Artboard 1' })).toEqual({ page: 'artboard-1', point: { x: 12.5, y: -4 }, label: 'Artboard 1' })
    expect(parseCommentAnchor({ label: 'nowhere' })).toBeNull()
    expect(parseCommentAnchor({ page: 'p', point: { x: Number.NaN, y: 0 } })).toBeNull()
    expect(parseCommentAnchor({ ids: ['a'], field: '' })).toBeNull()
    expect(parseCommentAnchor({ ids: ['a'], page: 2 })).toBeNull()
    expect(parseCommentAnchor({ ids: [] })).toBeNull()
    expect(parseCommentAnchor({ ids: ['a', 3] })).toBeNull()
    expect(parseCommentAnchor({ ids: Array.from({ length: 257 }, (_, i) => `id${i}`) })).toBeNull()
    expect(parseCommentAnchor({ ids: ['a'], range: { start: 4, end: 1 } })).toBeNull()
    expect(parseCommentAnchor({ ids: ['a'], quote: 'x'.repeat(501) })).toBeNull()
    expect(parseCommentAnchor({ ids: ['a'], page: -1 })).toBeNull()
  })

  it('keeps an anchor\'s area, time and node (comments-by-hand-1216 D11)', () => {
    const anchor = { page: 'image', area: { x: 4, y: 5.5, width: 20, height: 0 }, time: 254016000000, node: 12 }
    expect(parseCommentAnchor(anchor)).toEqual(anchor)
    expect(parseCommentAnchor({ page: 'p', area: { x: 0, y: 0, width: -1, height: 2 } })).toBeNull()
    expect(parseCommentAnchor({ page: 'p', area: { x: 0, y: 0 } })).toBeNull()
    expect(parseCommentAnchor({ page: 'p', time: 1.5 })).toBeNull()
    expect(parseCommentAnchor({ page: 'p', node: -1 })).toBeNull()
  })

  it('checks every service`s params (UI-V3)', () => {
    expect(parseServiceParams({ service: 'people.mention', params: { query: 'an', limit: 5 } })).toEqual({ service: 'people.mention', params: { query: 'an', limit: 5 } })
    expect(parseServiceParams({ service: 'people.mention', params: { query: 'an', limit: 500 } })).toBeNull()
    expect(parseServiceParams({ service: 'people.notify', params: { people: ['u1'], message: 'look', anchor: { ids: ['p'] } } })).toMatchObject({ params: { anchor: { ids: ['p'] } } })
    expect(parseServiceParams({ service: 'people.notify', params: { people: [], message: 'look' } })).toBeNull()
    expect(parseServiceParams({ service: 'people.notify', params: { people: ['u1'], message: 'x'.repeat(2001) } })).toBeNull()
    expect(parseServiceParams({ service: 'file.saveAs', params: { bytes: new ArrayBuffer(2), name: 'Copy.docx' } })).not.toBeNull()
    expect(parseServiceParams({ service: 'file.saveAs', params: { name: 'Copy.docx' } })).toBeNull()
    expect(parseServiceParams({ service: 'access.request', params: { perm: 'owner' } })).toBeNull()
    expect(parseServiceParams({ service: 'share.open', params: { anything: 1 } })).toEqual({ service: 'share.open', params: {} })
    expect(parseServiceParams({ service: 'window.open', params: {} })).toBeNull()
    expect(parseServiceParams({ service: 'comment.create', params: { anchor: { ids: ['p'] }, text: 'hi' } })).not.toBeNull()
  })

  it("takes no params for the File menu's host services, dropping whatever is sent (CM-S1)", () => {
    for (const service of ['file.new', 'file.open', 'file.move', 'file.reveal', 'file.history', 'file.delete']) {
      expect(HOST_SERVICES, service).toContain(service)
      expect(parseServiceParams({ service, params: {} }), service).toEqual({ service, params: {} })
      expect(parseServiceParams({ service, params: { path: '/etc/passwd', anything: 1 } }), service).toEqual({ service, params: {} })
    }
    expect(parseServiceParams({ service: 'file.copy', params: {} })).toBeNull()
  })
})

describe('the clipboard service (clipboard.read)', () => {
  it('is an optional service that takes no params and needs edit rights', () => {
    expect(HOST_SERVICES).toContain('clipboard.read')
    expect(parseServiceParams({ service: 'clipboard.read', params: { path: '/etc/passwd' } })).toEqual({ service: 'clipboard.read', params: {} })
    expect(serviceAllowed('clipboard.read', { readOnly: false })).toBe(true)
    expect(serviceAllowed('clipboard.read', { readOnly: true, comments: { canComment: true } })).toBe(false)
  })

  it('checks what the host answers before a kit trusts it', () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer
    expect(parseClipboardContent({ files: [{ name: 'a.png', mime: 'image/png', bytes }], text: '/Users/a/a.png', html: '' })).toEqual({ files: [{ name: 'a.png', mime: 'image/png', bytes }], text: '/Users/a/a.png' })
    expect(parseClipboardContent({})).toEqual({ files: [] })
    // A malformed file is left out; the rest is kept.
    expect(parseClipboardContent({ files: [{ name: 'a\u202egnp.exe', mime: 'image/png', bytes }, { name: 'b.png', mime: 'image/png', bytes: [1] }, null, { name: 'c.txt', mime: 'text/plain', bytes }] })).toEqual({ files: [{ name: 'c.txt', mime: 'text/plain', bytes }] })
    expect(parseClipboardContent({ files: 'a.png' })).toBeNull()
    expect(parseClipboardContent({ files: [], text: 3 })).toBeNull()
    expect(parseClipboardContent(null)).toBeNull()
    expect(parseClipboardContent([])).toBeNull()
  })
})

describe('host services and the document`s permissions (UI-V3, UI-V4)', () => {
  it('allows each service only with the right it needs', () => {
    const viewer = { readOnly: true, permissions: { download: false, export: false, share: false } }
    const commenter = { readOnly: true, comments: { canComment: true }, permissions: { download: true, export: false, share: true } }
    const editor = { readOnly: false }
    expect(['comment.create', 'people.mention', 'people.notify', 'file.rename', 'image.insert', 'file.saveAs', 'share.open'].filter((id) => serviceAllowed(id as never, viewer))).toEqual([])
    expect(serviceAllowed('access.request', viewer)).toBe(true)
    expect(serviceAllowed('editor.close', viewer)).toBe(true)
    expect(serviceAllowed('comment.create', commenter)).toBe(true)
    expect(serviceAllowed('file.rename', commenter)).toBe(false)
    expect(serviceAllowed('file.saveAs', commenter)).toBe(true)
    expect(serviceAllowed('share.open', commenter)).toBe(true)
    expect(serviceAllowed('file.rename', editor)).toBe(true)
    expect(serviceAllowed('share.open', editor)).toBe(true)
  })

  it("allows File's Move and Delete with edit rights only, and New, Open, Show and Version History to anyone (CM-S1)", () => {
    const viewer = { readOnly: true, permissions: { download: false, export: false, share: false } }
    const commenter = { readOnly: true, comments: { canComment: true }, permissions: { download: true, export: true, share: true } }
    const editor = { readOnly: false }
    const files = ['file.new', 'file.open', 'file.move', 'file.reveal', 'file.history', 'file.delete'] as const
    expect(files.filter((id) => serviceAllowed(id, viewer))).toEqual(['file.new', 'file.open', 'file.reveal', 'file.history'])
    expect(files.filter((id) => serviceAllowed(id, commenter))).toEqual(['file.new', 'file.open', 'file.reveal', 'file.history'])
    expect(files.filter((id) => serviceAllowed(id, editor))).toEqual([...files])
  })

  it('refuses control and bidirectional formatting characters in what hosts show', () => {
    expect(parseCommentAnchor({ ids: ['p1'], quote: 'line one\nline two' })).not.toBeNull()
    expect(parseCommentAnchor({ ids: ['p1'], label: 'a\u202eb' })).toBeNull()
    expect(parseCommentAnchor({ ids: ['p\u0000'] })).toBeNull()
    expect(parseCommentAnchor({ ids: ['p1'], label: 'two\nlines' })).toBeNull()
    expect(parseServiceParams({ service: 'comment.create', params: { anchor: { ids: ['p'] }, text: 'ok\nfine' } })).not.toBeNull()
    expect(parseServiceParams({ service: 'comment.create', params: { anchor: { ids: ['p'] }, text: 'evil\u2066' } })).toBeNull()
    expect(parseServiceParams({ service: 'people.notify', params: { people: ['u1'], message: 'bell\u0007' } })).toBeNull()
    expect(parseServiceParams({ service: 'file.rename', params: { name: 'a\u202egpj.exe' } })).toBeNull()
  })
})

describe('fitComments', () => {
  const thread = (anchor: object, comment: object = {}) => ({
    id: 'thread:t1',
    anchor: { ids: ['p1'], field: 'body', range: { start: 2, end: 5 }, quote: 'abc', kitOwn: 7, ...anchor },
    resolved: false,
    comments: [{ id: 'comment:c1', author: 'u_42', name: 'Ada', body: '@Bo right?', mentions: [{ person: 'u_7', name: 'Bo', start: 0, length: 3 }], ...comment }],
  })
  const part = (threads: unknown[]) => parseKitionComments({ format: KITION_COMMENTS_FORMAT, role: 'home', file: { sha256: '0'.repeat(64) }, threads })
  const kept = (value: object) => part(fitComments([value]))!.threads[0]!

  it('leaves what a part holds as it is', () => {
    expect(fitComments([thread({})])).toEqual([thread({})])
  })

  // As the Rust `KitionComments::from_list` does (`what_a_part_does_not_hold_is_made_to_fit`).
  it('keeps a comment on a long passage, or with characters a part does not hold', () => {
    const long = thread({ quote: 'x'.repeat(501), label: 'y'.repeat(501) })
    expect(part([long])).toBeNull()
    expect(kept(long).anchor).toEqual({ ids: ['p1'], field: 'body', range: { start: 2, end: 5 }, quote: 'x'.repeat(500), label: 'y'.repeat(500), kitOwn: 7 })
    expect(kept(thread({ quote: `${'x'.repeat(499)}\u{1f600}` })).anchor.quote).toBe('x'.repeat(499))
    const odd = kept(thread({ quote: 'one\ntwo\u200e three', label: '\u202eall' })).anchor
    expect([odd.quote, 'label' in odd]).toEqual(['one\ntwo', false])

    const said = kept(thread({}, { body: '@Bo \u200fright\u000b', name: 'Ada\u202e L' })).comments[0]!
    expect([said.body, said.name, said.mentions?.length]).toEqual(['@Bo \u200bright\u200b', 'Ada L', 1])
    const cut = kept(thread({}, { body: `${'z'.repeat(9_999)}@Bo`, mentions: [{ person: 'u_7', name: 'Bo', start: 9_999, length: 3 }] })).comments[0]!
    expect([cut.body.length, cut.mentions]).toEqual([10_000, undefined])
  })

  it('leaves what a kit gets wrong for the part to refuse', () => {
    for (const wrong of [null, 'a thread', thread({}, { mentions: [{ person: 'u_7', name: 'Ada', start: 0, length: 3 }] }), thread({}, { body: 'a\u000b', mentions: [3] })]) {
      expect(part(fitComments([wrong]))).toBeNull()
    }
  })
})

describe('the template services (KitTemplates 1.0 TH1 to TH7, UI-V4, UI-V9)', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo='

  it('lists template.list, template.read and template.save among the host services', () => {
    expect(HOST_SERVICES).toEqual(expect.arrayContaining(['template.list', 'template.read', 'template.save']))
  })

  it('lets anyone list and read templates, and only a person who may download or export save one', () => {
    const viewer = { readOnly: true, permissions: { download: false, export: false, share: false } }
    const exporter = { readOnly: true, permissions: { download: false, export: true, share: false } }
    expect(serviceAllowed('template.list', viewer)).toBe(true)
    expect(serviceAllowed('template.read', viewer)).toBe(true)
    expect(serviceAllowed('template.save', viewer)).toBe(false)
    expect(serviceAllowed('template.save', exporter)).toBe(true)
    expect(serviceAllowed('template.save', { readOnly: false })).toBe(true)
  })

  it('checks the params: an id of 1 to 256 characters, a name that is one plain last segment, bytes as an ArrayBuffer', () => {
    expect(parseServiceParams({ service: 'template.list', params: { anything: 1 } })).toEqual({ service: 'template.list', params: {} })
    expect(parseServiceParams({ service: 'template.read', params: { id: 'tpl-1' } })).toEqual({ service: 'template.read', params: { id: 'tpl-1' } })
    expect(parseServiceParams({ service: 'template.read', params: { id: '' } })).toBeNull()
    expect(parseServiceParams({ service: 'template.read', params: { id: 'x'.repeat(257) } })).toBeNull()
    expect(parseServiceParams({ service: 'template.read', params: { id: 'a\nb' } })).toBeNull()
    const bytes = new ArrayBuffer(3)
    expect(parseServiceParams({ service: 'template.save', params: { name: 'Letter.docx', bytes } })).toEqual({ service: 'template.save', params: { name: 'Letter.docx', bytes } })
    expect(parseServiceParams({ service: 'template.save', params: { name: 'a/Letter.docx', bytes } })).toBeNull()
    expect(parseServiceParams({ service: 'template.save', params: { name: 'x'.repeat(256), bytes } })).toBeNull()
    expect(parseServiceParams({ service: 'template.save', params: { name: 'Letter\u202e.docx', bytes } })).toBeNull()
    expect(parseServiceParams({ service: 'template.save', params: { name: 'Letter.docx', bytes: new Uint8Array(3) } })).toBeNull()
  })

  it('takes a thumbnail only as a bounded data: picture of PNG, JPEG or WebP', () => {
    expect(isTemplateThumbnail(png)).toBe(true)
    expect(isTemplateThumbnail('data:image/jpeg;base64,/9j/4AAQ')).toBe(true)
    expect(isTemplateThumbnail('data:image/webp;base64,UklGRg==')).toBe(true)
    expect(isTemplateThumbnail('https://example.com/a.png')).toBe(false)
    expect(isTemplateThumbnail('blob:https://example.com/1')).toBe(false)
    expect(isTemplateThumbnail('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false)
    expect(isTemplateThumbnail('data:image/png,raw')).toBe(false)
    expect(isTemplateThumbnail(`data:image/png;base64,${'A'.repeat(TEMPLATE_THUMBNAIL_LIMIT)}`)).toBe(false)
  })

  it('parses a template list: bad entries left out, a bad thumbnail dropped, more than 1 000 refused', () => {
    const list = parseTemplateList({
      templates: [
        { id: 'a', name: 'Letter', thumbnail: png, category: 'Office' },
        { id: 'b', name: 'Memo', thumbnail: 'https://tracker.example/pixel.png' },
        { id: '', name: 'No id' },
        { id: 'c', name: '' },
        { id: 'd', name: 'Long category', category: 'x'.repeat(101) },
        { id: 'a', name: 'Same id again' },
        { id: 'e', name: '<b>Bold</b>' },
      ],
    })
    expect(list).toEqual({
      templates: [
        { id: 'a', name: 'Letter', thumbnail: png, category: 'Office' },
        { id: 'b', name: 'Memo' },
        { id: 'e', name: '<b>Bold</b>' },
      ],
    })
    expect(parseTemplateList({ templates: Array.from({ length: TEMPLATE_LIST_LIMIT }, (_, index) => ({ id: `t${index}`, name: 'T' })) })?.templates).toHaveLength(TEMPLATE_LIST_LIMIT)
    expect(parseTemplateList({ templates: Array.from({ length: TEMPLATE_LIST_LIMIT + 1 }, (_, index) => ({ id: `t${index}`, name: 'T' })) })).toBeNull()
    expect(parseTemplateList({})).toBeNull()
    expect(parseTemplateList([])).toBeNull()
  })

  it('parses a template read: a plain last-segment name and ArrayBuffer bytes', () => {
    const bytes = new ArrayBuffer(2)
    expect(parseTemplate({ name: 'Budget.xltx', bytes })).toEqual({ name: 'Budget.xltx', bytes })
    expect(parseTemplate({ name: '../Budget.xltx', bytes })).toBeNull()
    expect(parseTemplate({ name: 'Budget.xltx', bytes: 'AAAA' })).toBeNull()
  })
})

describe('the comments part (parseKitionComments)', () => {
  const part = (mention: Record<string, unknown>) => ({
    format: 'kition-comments/1',
    role: 'home',
    file: { sha256: 'a'.repeat(64) },
    threads: [{ id: 'thread:t1', anchor: { page: 'p1' }, resolved: false, comments: [{ id: 'comment:c1', author: 'u1', body: '😀 @Bo look', mentions: [mention] }] }],
  })

  it('takes a mention that covers `@` and its name, letter case aside (CM-C13)', () => {
    expect(parseKitionComments(part({ person: 'u7', name: 'Bo', start: 3, length: 3 }))?.threads[0]!.comments[0]!.mentions).toEqual([{ person: 'u7', name: 'Bo', start: 3, length: 3 }])
    expect(parseKitionComments(part({ person: 'u7', name: 'bo', start: 3, length: 3 }))).not.toBeNull()
  })

  it('refuses the whole part for a mention that does not cover `@` and its name', () => {
    expect(parseKitionComments(part({ person: 'u7', name: 'Ada', start: 3, length: 3 }))).toBeNull()
    expect(parseKitionComments(part({ person: 'u7', name: ' ', start: 3, length: 3 }))).toBeNull()
    expect(parseKitionComments(part({ person: 'u7', name: 'Bo', start: 4, length: 2 }))).toBeNull()
  })

  // The cases the Rust reader (`kition_kdm::comments_part::parse`) reads from the same file: a part
  // one side keeps must be one the other reads (an anchor member given as `null` is one not given).
  it('reads the shared comments part cases as the Rust reader does', () => {
    const fixture = JSON.parse(readFileSync(join(__dirname, '../../../crates/kition-kdm/tests/fixtures/comments-part-cases.json'), 'utf8')) as { cases: Array<{ name: string; valid: boolean; part: { threads: Array<{ anchor: Record<string, unknown> }> } }> }
    expect(fixture.cases.filter((entry) => entry.valid).length).toBeGreaterThan(0)
    expect(fixture.cases.filter((entry) => !entry.valid).length).toBeGreaterThan(0)
    for (const entry of fixture.cases) {
      const read = parseKitionComments(entry.part)
      expect(read !== null, entry.name).toBe(entry.valid)
      if (!read) continue
      // A checked member given as `null` is left out; the kit's own members stay as written.
      const written = entry.part.threads[0]!.anchor
      const kept = read.threads[0]!.anchor as Record<string, unknown>
      for (const [key, member] of Object.entries(written)) {
        if (member === null && key !== 'kitOwn') expect(key in kept, `${entry.name}: ${key}`).toBe(false)
        else expect(kept[key], `${entry.name}: ${key}`).toEqual(member)
      }
      expect(parseCommentAnchor(written), entry.name).not.toBeNull()
    }
  })
})

describe('checkStoredDocumentData: one verdict on stored document data for every reader (document-data D5, D19)', () => {
  const part = { format: 'kition-comments/1', role: 'home', file: { sha256: 'a'.repeat(64) }, threads: [] }
  const state = { snapshot: new ArrayBuffer(1), blobs: new ArrayBuffer(0), fileStamp: 'v1' }

  it('reads nothing stored, a comments part alone and a complete KDM state', () => {
    expect(checkStoredDocumentData(null)).toEqual({ readable: true, answer: null })
    expect(checkStoredDocumentData({ comments: part })).toEqual({ readable: true, answer: { comments: part } })
    for (const comments of [undefined, null, part]) {
      expect(checkStoredDocumentData({ ...state, ...(comments !== undefined ? { comments } : {}) })).toEqual({ readable: true, answer: { ...state, comments: comments ?? null } })
    }
  })

  it('reads everything else as stored data that cannot be read, and keeps a part that checks on its own', () => {
    for (const value of [undefined, 0, '', false, {}, [], { comments: null }, { comments: 0 }, { comments: { format: 'other' } }, { blobs: new ArrayBuffer(1), fileStamp: 'v1' }, { ...state, snapshot: new Uint8Array(1) }, { ...state, fileStamp: 7 }, { ...state, comments: { format: 'other' } }]) {
      expect(checkStoredDocumentData(value), JSON.stringify(value)).toMatchObject({ readable: false, comments: null })
    }
    expect(checkStoredDocumentData({ fileStamp: 'v1', comments: part })).toMatchObject({ readable: false, comments: part })
  })

  it('carries the part that checks in the read failure, and nothing else', () => {
    expect(unreadableDocumentDataComments(unreadableDocumentData('x', part as never))).toEqual(part)
    expect(unreadableDocumentDataComments(unreadableDocumentData('x'))).toBeNull()
    expect(unreadableDocumentDataComments(new KitRpcError(-32000, 'x', { reason: 'unreadable', comments: { format: 'other' } }))).toBeNull()
    expect(unreadableDocumentDataComments(new KitRpcError(-32000, 'x', { reason: 'conflict', comments: part }))).toBeNull()
  })
})
