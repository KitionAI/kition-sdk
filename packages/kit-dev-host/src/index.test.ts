// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KitPeerPresence, MountOptions } from '@kition/kit-host'

/** Each mountKit call's options, and the connection it answered. */
const mounted = vi.hoisted(() => ({ calls: [] as Array<{ options: MountOptions; connection: { peersChanged: ReturnType<typeof vi.fn>; configure: ReturnType<typeof vi.fn> } }>, version: [1], restores: [] as unknown[] }))
vi.mock('@kition/kit-host', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kition/kit-host')>()),
  mountKit: async (_frame: HTMLIFrameElement, options: MountOptions) => {
    // `kdmState.version` answers the kit's KDM state version, as `kdmState/version` does; `kdmState.restore` notes what `kdmState/restore` carried.
    const restore = async (snapshot: ArrayBuffer, blobs: ArrayBuffer, origin: unknown) => {
      mounted.restores.push({ snapshot: [...new Uint8Array(snapshot)], blobs: [...new Uint8Array(blobs)], origin })
      return { damage: { kind: 'full' } }
    }
    const connection = { kit: { id: 'kit.test', version: '1' }, capabilities: [], close: vi.fn(), configure: vi.fn(), setTheme: vi.fn(), peersChanged: vi.fn(), kdmState: { version: async () => new Uint8Array(mounted.version).buffer, restore } }
    mounted.calls.push({ options, connection })
    return connection
  },
}))

const { modesInit, resolveLink, startDevHost } = await import('./index')

/** The page a kit's `dev.html` gives the host, in an automated browser as Playwright's are (`navigator.webdriver`). */
function page(search = '') {
  Object.defineProperty(navigator, 'webdriver', { value: true, configurable: true })
  document.body.innerHTML = '<header><span id="status"></span></header><iframe id="kit"></iframe><input id="file" type="file">'
  history.replaceState(null, '', `/dev.html${search}`)
}

afterEach(() => {
  mounted.calls = []
  mounted.restores = []
  document.body.innerHTML = ''
})

const alice: KitPeerPresence = { principal: 'p1', name: 'Alice', color: '#d4456b', selection: ['shape-1'] }

describe('startDevHost', () => {
  it('serves the template services with templates, and opens the kit\'s own edit formats new without kitFiles (KitTemplates 1.0, FA19)', async () => {
    page()
    startDevHost({
      templates: [{ id: 'letter', name: 'Letter.kdot', bytes: new Uint8Array([1]).buffer, thumbnail: 'data:image/png;base64,iVBORw0KGgo=' }],
      formats: [{ id: 'kdoc', extensions: ['kdoc'], role: 'edit' }, { id: 'kdot', extensions: ['.KDOT'], role: 'edit' }, { id: 'pdf', extensions: ['pdf'], role: 'view' }],
    })
    await window.devHost.open('a.kdoc', new ArrayBuffer(1))
    const options = mounted.calls[0]!.options
    expect(options.capabilitySets).toContain('KitTemplates 1.0')
    expect(options.files?.manifest).toEqual({ edit: ['kdoc', 'kdot'] })
    const services = options.handlers.services!
    expect(await services['template.list']!({} as never)).toEqual({ templates: [{ id: 'letter', name: 'Letter.kdot', thumbnail: 'data:image/png;base64,iVBORw0KGgo=' }] })
    expect((await services['template.read']!({ id: 'letter' })).name).toBe('Letter.kdot')
    expect(await services['template.save']!({ name: 'Mine.kdoc', bytes: new ArrayBuffer(2) })).toEqual({ id: 'saved-1' })
    window.devHost.templates!.saveAnswer = false
    expect(await Promise.resolve(services['template.save']!({ name: 'Two.kdoc', bytes: new ArrayBuffer(2) })).catch((error: { data?: { reason?: string } }) => error.data?.reason)).toBe('cancelled')
    expect(window.devHost.templates!.saved.map((saved) => saved.name)).toEqual(['Mine.kdoc'])

    // ?templates=0 serves none.
    mounted.calls = []
    page('?templates=0')
    startDevHost({ templates: [{ id: 'letter', name: 'Letter.kdot', bytes: new ArrayBuffer(1) }] })
    await window.devHost.open('a.kdoc', new ArrayBuffer(1))
    expect(mounted.calls[0]!.options.handlers.services?.['template.list']).toBeUndefined()
    expect(mounted.calls[0]!.options.files).toBeUndefined()
    expect(window.devHost.templates).toBeNull()
  })

  it('with ?modes= allows only those display modes and opens in the first', async () => {
    expect(modesInit('classic')).toEqual({ allowed: ['classic'], default: 'classic' })
    expect(modesInit('menus, classic')).toEqual({ allowed: ['menus', 'classic'], default: 'menus' })
    expect(modesInit(null)).toBeUndefined()
    expect(modesInit('')).toBeUndefined()
    // An unknown name is dropped, with a warning: Single line and Focus are not modes.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(modesInit('clasic,menus')).toEqual({ allowed: ['menus'], default: 'menus' })
    expect(modesInit('ribbon')).toBeUndefined()
    expect(modesInit('line,focus')).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(4)
    expect(String(warn.mock.calls[0]![0])).toContain('clasic')
    warn.mockRestore()
    page('?modes=classic,menus')
    startDevHost()
    await window.devHost.open('a.test', new ArrayBuffer(1))
    expect(mounted.calls[0]!.options.ui?.modes).toEqual({ allowed: ['classic', 'menus'], default: 'classic' })
    // A configuration applied later keeps the page's modes unless it names its own.
    window.devHost.configure({ hide: ['menu:Help'] })
    expect(mounted.calls[0]!.connection.configure).toHaveBeenLastCalledWith(expect.objectContaining({ modes: { allowed: ['classic', 'menus'], default: 'classic' } }))
  })

  it('keeps every document/schema the editor sends, and serves no presence by default', async () => {
    page()
    startDevHost()
    await window.devHost.open('a.test', new ArrayBuffer(1))
    const { handlers } = mounted.calls[0]!.options
    expect(handlers.presence).toBeUndefined()
    handlers.schema?.({ reads: 2, newestAuthor: 3 })
    expect(window.devHost.schemas).toEqual([{ reads: 2, newestAuthor: 3 }])
    window.devHost.setPeers([alice])
    expect(mounted.calls[0]!.connection.peersChanged).not.toHaveBeenCalled()
  })

  it('with ?presence=1 serves presence: keeps what the editor shares and plays the other people', async () => {
    page('?presence=1')
    startDevHost()
    await window.devHost.open('a.test', new ArrayBuffer(1))
    const first = mounted.calls[0]!
    expect(first.options.handlers.presence).toBeTypeOf('function')
    first.options.handlers.presence!({ selection: ['shape-2'], caret: { object: 'text-1', field: 'text', offset: 3 } })
    expect(window.devHost.presences).toEqual([{ selection: ['shape-2'], caret: { object: 'text-1', field: 'text', offset: 3 } }])
    window.devHost.setPeers([alice])
    expect(first.connection.peersChanged).toHaveBeenCalledWith([alice])
    // An editor opened again hears the people already there.
    await window.devHost.open('b.test', new ArrayBuffer(1))
    expect(mounted.calls[1]!.connection.peersChanged).toHaveBeenCalledWith([alice])
  })

  it('serves presence when the page asks for it in its options', async () => {
    page()
    startDevHost({ presence: true })
    await window.devHost.open('a.test', new ArrayBuffer(1))
    expect(mounted.calls[0]!.options.handlers.presence).toBeTypeOf('function')
  })

  it('serves no generation by default; with ?generate=1 it answers from its script and refuses as unavailable after', async () => {
    page()
    startDevHost()
    await window.devHost.open('a.test', new ArrayBuffer(1))
    expect(mounted.calls[0]!.options.handlers.generate).toBeUndefined()

    page('?generate=1')
    startDevHost()
    await window.devHost.open('a.test', new ArrayBuffer(1))
    const { generate } = mounted.calls[1]!.options.handlers
    expect(generate).toBeTypeOf('function')
    const asked = { purpose: 'rewrite' as const, output: 'text' as const, messages: [{ role: 'user' as const, parts: [{ type: 'text' as const, text: 'Shorten' }] }] }
    window.devHost.scriptGenerate({ text: 'Short.' }, (params) => ({ text: `for ${params.purpose}` }), { refuse: 'quota' })
    expect(await generate!(asked)).toEqual({ text: 'Short.' })
    expect(await generate!({ ...asked, purpose: 'test.outline' })).toEqual({ text: 'for test.outline' })
    const reason = (error: unknown) => (error as { data?: { reason?: string } }).data?.reason
    expect(reason(await Promise.resolve(generate!(asked)).catch((error: unknown) => error))).toBe('quota')
    expect(reason(await Promise.resolve(generate!(asked)).catch((error: unknown) => error))).toBe('unavailable')
    expect(window.devHost.generated.map((params) => params.purpose)).toEqual(['rewrite', 'test.outline', 'rewrite', 'rewrite'])
  })

  it('offers only the policy of Kition Desktop\'s host actions by default, so a kit falls back; with ?host-actions= it offers the ones named', async () => {
    page()
    startDevHost({ policy: { preferences: { removeHiddenOnClose: true }, locked: ['removeHiddenOnClose'] } })
    await window.devHost.open('a.test', new ArrayBuffer(1))
    const { actions } = mounted.calls[0]!.options.handlers
    expect(Object.keys(actions ?? {})).toEqual(['policy.preferences'])
    expect(await actions!['policy.preferences']!({})).toEqual({ done: true, preferences: { removeHiddenOnClose: true }, locked: ['removeHiddenOnClose'] })

    page('?host-actions=print.printers,print.options,print.submit,teleport')
    startDevHost()
    await window.devHost.open('a.test', new ArrayBuffer(1))
    const served = mounted.calls[1]!.options.handlers.actions!
    expect(Object.keys(served)).toEqual(['policy.preferences', 'print.printers', 'print.options', 'print.submit'])
    expect(await served['policy.preferences']!({})).toEqual({ done: true, preferences: {}, locked: [] })
    expect(await served['print.printers']!({})).toEqual({ done: true, printers: [{ id: 'dev-printer', name: 'Development printer', default: true }] })
    expect(await served['print.submit']!({ bytes: new ArrayBuffer(5), printer: 'dev-printer', title: 'Report', copies: 2 })).toEqual({ done: true, job: 'dev-1' })
    expect(window.devHost.printJobs).toEqual([{ printer: 'dev-printer', title: 'Report', size: 5, settings: { copies: 2 } }])
    expect(window.devHost.hostActionRequests.map((request) => request.id)).toEqual(['policy.preferences', 'print.printers', 'print.submit'])

    page()
    startDevHost({ hostActions: true })
    await window.devHost.open('a.test', new ArrayBuffer(1))
    expect(window.devHost.hostActionsServed).toHaveLength(11)
  })

  it('serves no opening by default; with ?open=1 it keeps each request, resolves links, and creates when asked', async () => {
    page()
    startDevHost()
    await window.devHost.open('a.test', new ArrayBuffer(1))
    expect(mounted.calls[0]!.options.handlers.open).toBeUndefined()
    expect(mounted.calls[0]!.options.handlers.openUrl).toBeUndefined()

    page('?open=1')
    startDevHost()
    window.devHost.files.set('notes/Plan.md', { bytes: new ArrayBuffer(1), version: 1 })
    await window.devHost.open('notes/Today.md', new ArrayBuffer(1))
    const { open, openUrl } = mounted.calls[1]!.options.handlers
    const reason = (error: unknown) => (error as { data?: { reason?: string } }).data?.reason
    expect(await open!({ link: { name: 'Plan' }, view: { heading: ['Goals'] }, placement: 'tab' })).toEqual({ opened: true })
    expect(reason(await Promise.resolve(open!({ link: { name: 'Ideas' }, placement: 'tab' })).catch((error: unknown) => error))).toBe('not-found')
    expect(await open!({ link: { name: 'Ideas' }, placement: 'beside', create: { kit: 'kit.note' } })).toEqual({ opened: true })
    expect(window.devHost.files.has('notes/Ideas.md')).toBe(true)
    window.devHost.openAnswer = false
    expect(await openUrl!({ url: 'https://example.com' })).toEqual({ opened: false })
    expect(window.devHost.opens.map((request) => request.method)).toEqual(['host/open', 'host/open', 'host/open', 'host/openUrl'])
  })

  it('serves no describing by default; with ?describe=1 it answers existence from its workspace and the kit from describeKits', async () => {
    page()
    startDevHost()
    await window.devHost.open('a.test', new ArrayBuffer(1))
    expect(mounted.calls[0]!.options.handlers.describe).toBeUndefined()

    page('?describe=1')
    startDevHost({ describe: { '.KMOTION': { name: 'motion', title: 'Motion' } } })
    window.devHost.files.set('notes/Title.kmotion', { bytes: new ArrayBuffer(1), version: 1 })
    window.devHost.files.set('notes/data.bin', { bytes: new ArrayBuffer(1), version: 1 })
    await window.devHost.open('notes/Today.md', new ArrayBuffer(1))
    const { describe } = mounted.calls[1]!.options.handlers
    expect(await describe!({ path: 'notes/Title.kmotion' })).toEqual({ exists: true, kit: { name: 'motion', title: 'Motion' } })
    expect(await describe!({ path: 'notes/Gone.kmotion' })).toEqual({ exists: false, kit: { name: 'motion', title: 'Motion' } })
    expect(await describe!({ path: 'notes/data.bin' })).toEqual({ exists: true })
    window.devHost.describeKits.bin = { name: 'hex', title: 'Hex' }
    expect(await describe!({ path: 'notes/data.bin' })).toEqual({ exists: true, kit: { name: 'hex', title: 'Hex' } })
    expect(window.devHost.describes).toEqual(['notes/Title.kmotion', 'notes/Gone.kmotion', 'notes/data.bin', 'notes/data.bin'])
  })

  it('serves links/pick from its workspace: the pickable files the request accepts, or the scripted answers, never the document', async () => {
    page()
    startDevHost({ pickable: /^libraries\/[^/]+\.kdesign$/ })
    await window.devHost.open('designs/Home.kdesign', new ArrayBuffer(1))
    window.devHost.files.set('libraries/Design System.kdesign', { bytes: new ArrayBuffer(2), version: 3 })
    window.devHost.files.set('libraries/Icons.kdesign', { bytes: new ArrayBuffer(2), version: 1 })
    window.devHost.files.set('libraries/notes.md', { bytes: new ArrayBuffer(2), version: 1 })
    const { pickLinks } = mounted.calls[0]!.options.handlers
    expect(await pickLinks!({ purpose: 'library', accept: ['kdesign'] })).toEqual([
      { path: 'libraries/Design System.kdesign', version: '3' },
      { path: 'libraries/Icons.kdesign', version: '1' },
    ])
    window.devHost.scriptLinkPick(['libraries/Icons.kdesign'], [])
    expect(await pickLinks!({ purpose: 'library', accept: ['kdesign'] })).toEqual([{ path: 'libraries/Icons.kdesign', version: '1' }])
    expect(await pickLinks!({ purpose: 'library', accept: ['kdesign'] }), 'the person cancelled').toEqual([])
    expect(window.devHost.linkPicks).toHaveLength(3)
  })

  it('keeps the links the document reported last (links/changed)', async () => {
    page()
    startDevHost({})
    await window.devHost.open('films/Cut.kfilm', new ArrayBuffer(1))
    expect(window.devHost.links()).toEqual([])
    const { linksChanged } = mounted.calls[0]!.options.handlers
    linksChanged!([{ id: 'item:8', kind: 'media', target: { path: '../clips/bars.mp4' } }])
    expect(window.devHost.links()).toEqual([{ id: 'item:8', kind: 'media', target: { path: '../clips/bars.mp4' } }])
  })

  it('resolves links from the document’s folder, by path or by name', () => {
    const files = new Set(['notes/Plan.md', 'notes/plan.png', 'Readme.md', 'pictures/a.png'])
    expect(resolveLink({ path: 'Plan.md' }, 'notes/Today.md', files)).toEqual({ path: 'notes/Plan.md', exists: true })
    expect(resolveLink({ path: '../pictures/a.png' }, 'notes/Today.md', files)).toEqual({ path: 'pictures/a.png', exists: true })
    expect(resolveLink({ path: '/Readme.md' }, 'notes/Today.md', files)).toEqual({ path: 'Readme.md', exists: true })
    expect(resolveLink({ path: '../../outside.md' }, 'notes/Today.md', files)).toBeNull()
    expect(resolveLink({ name: 'plan' }, 'notes/Today.md', files)).toEqual({ path: 'notes/Plan.md', exists: true })
    expect(resolveLink({ name: 'Ideas' }, 'notes/Today.md', files)).toEqual({ path: 'notes/Ideas.md', exists: false })
    expect(resolveLink({ fileId: 'd1' }, 'notes/Today.md', files)).toBeNull()
  })

  it('serves KitFiles with kitFiles: a scripted picker, a recording printer, the grant log, and checkNoPaths', async () => {
    page()
    startDevHost({ kitFiles: { read: ['png'], create: ['pdf'], print: true } })
    window.devHost.files.set('pictures/a.png', { bytes: new ArrayBuffer(2), version: 1 })
    await window.devHost.open('talks/Launch.slide', new ArrayBuffer(1))
    const files = mounted.calls[0]!.options.files!
    expect(files.manifest).toEqual({ read: ['png'], create: ['pdf'], print: true })
    window.devHost.scriptPick(['pictures/a.png'], () => [])
    expect(await files.pick!({ purpose: 'Picture', mode: 'open', accept: ['png'] })).toEqual(['pictures/a.png'])
    expect(await files.pick!({ purpose: 'Picture', mode: 'open', accept: ['png'] })).toEqual([])
    expect(await files.pick!({ purpose: 'Picture', mode: 'open', accept: ['png'] }), 'nothing scripted: the person cancels').toEqual([])
    expect(files.storage.child(null, 'Out.pdf'), 'new files go beside the document').toBe('talks/Out.pdf')
    window.devHost.printAnswer = false
    expect(await files.print!({ bytes: new Uint8Array(3), title: 'Launch' })).toBe(false)
    expect(window.devHost.prints).toEqual([{ title: 'Launch', size: 3 }])
    files.log!({ handle: 'fh_1', session: 's', kit: 'dev-kit', principal: 'dev-person', flow: 'pick', rights: ['read'], kind: 'file', name: 'a.png' })
    expect(window.devHost.grants).toHaveLength(1)
    files.trace!('files/create', { suggestedName: 'exports/Out.pdf' })
    expect(window.devHost.checkNoPaths()).toEqual([{ method: 'files/create', at: 'suggestedName', value: 'exports/Out.pdf' }])
  })

  it('serves no KDM state, checkpoints or view state by default; with ?checkpoints=1&view-state=1 keeps them across a reload, and open starts a file alone', async () => {
    page()
    startDevHost()
    await window.devHost.open('a.test', new ArrayBuffer(1))
    const plain = mounted.calls[0]!.options.handlers
    expect([plain.kdmStateRead, plain.kdmStateWrite, plain.checkpoints, plain.viewState]).toEqual([undefined, undefined, undefined, undefined])
    page('?kdm-state=1')
    startDevHost()
    await window.devHost.open('a.test', new ArrayBuffer(1))
    const kdmStateOnly = mounted.calls[1]!.options.handlers
    expect(kdmStateOnly.kdmStateRead).toBeTypeOf('function')
    expect(kdmStateOnly.checkpoints).toBeUndefined()

    page('?checkpoints=1&view-state=1')
    startDevHost()
    const path = 'art/Poster.kdesign'
    await window.devHost.open(path, new ArrayBuffer(1))
    const first = mounted.calls[2]!.options.handlers
    expect(first.kdmStateRead).toBeTypeOf('function')
    expect(first.checkpoints).toBeDefined()
    expect(first.viewState).toBeDefined()
    // The kit saves the file, then its KDM state (with the version taken with it) and a checkpoint, then its view state.
    mounted.version = [7]
    const written = await first.write({ path, bytes: new ArrayBuffer(2), mode: 'save' })
    const answer = await first.kdmStateWrite!({ path, snapshot: new Uint8Array([1]).buffer, blobs: new Uint8Array([2]).buffer, fileStamp: written.version, version: new Uint8Array([7]).buffer, checkpoint: { origin: 'kit', label: 'V1' } })
    expect(answer).toMatchObject({ checkpoint: { origin: 'kit', label: 'V1', version: 'Bw==' } })
    await first.viewState!.write({ path, state: { v: 1, page: 2 } })
    // The host's own checkpoint at a later version.
    mounted.version = [8]
    expect(await window.devHost.recordCheckpoint({ origin: 'save' })).toMatchObject({ origin: 'save', version: 'CA==' })
    // Reloaded: the file as saved, its KDM state, checkpoints and view state.
    await window.devHost.reload()
    const again = mounted.calls[3]!.options
    expect(again.document).toMatchObject({ path, version: '2' })
    expect(again.document.bytes!.byteLength).toBe(2)
    expect(await again.handlers.kdmStateRead!({ path })).toMatchObject({ fileStamp: '2' })
    const listed = await again.handlers.checkpoints!.list({ path })
    expect(listed.checkpoints.map((checkpoint) => checkpoint.origin)).toEqual(['save', 'kit'])
    expect(await again.handlers.viewState!.read({ path })).toEqual({ state: { v: 1, page: 2 } })
    // Changed outside the editor and reopened: new bytes at a new version, the KDM state handed
    // over under its earlier stamp (UI-R1).
    await window.devHost.reopenChanged(new Uint8Array([5, 6, 7]).buffer)
    const changed = mounted.calls[4]!.options
    expect((mounted.calls[3]!.connection as unknown as { close: ReturnType<typeof vi.fn> }).close).toHaveBeenCalled()
    expect(changed.document).toMatchObject({ path, version: '3' })
    expect([...new Uint8Array(changed.document.bytes!)]).toEqual([5, 6, 7])
    expect(await changed.handlers.kdmStateRead!({ path })).toMatchObject({ fileStamp: '2' })
    await changed.handlers.kdmStateWrite!({ path, snapshot: new Uint8Array([3]).buffer, blobs: new Uint8Array([4]).buffer, fileStamp: '3', version: new Uint8Array([9]).buffer })
    expect(window.devHost.history.checkpoints(path).map((checkpoint) => checkpoint.origin)).toEqual(['save', 'kit'])
    // Restoring the kit's checkpoint hands its snapshot and blobs to the kit as one step of the person.
    const kept = window.devHost.history.checkpoints(path).find((checkpoint) => checkpoint.origin === 'kit')!
    expect(await window.devHost.restoreCheckpoint(kept.id)).toEqual({ damage: { kind: 'full' } })
    expect(mounted.restores).toEqual([{ snapshot: [1], blobs: [2], origin: { kind: 'person', principal: 'person:dev', label: 'Restore' } }])
    expect(await changed.handlers.viewState!.read({ path })).toEqual({ state: { v: 1, page: 2 } })
    // Opened alone: no KDM state; the checkpoints and the person's view state stay.
    await window.devHost.open(path, new ArrayBuffer(1))
    expect(window.devHost.history.kdmState(path)).toBeNull()
    expect(window.devHost.history.checkpoints(path)).toHaveLength(2)
    expect(window.devHost.history.viewState(path)).toEqual({ state: { v: 1, page: 2 } })
  })

  it('serves no KitFiles without kitFiles', async () => {
    page()
    startDevHost()
    await window.devHost.open('a.test', new ArrayBuffer(1))
    expect(mounted.calls[0]!.options.files).toBeUndefined()
  })
})

it('records the requested export names before the host resolves collisions', async () => {
  page()
  startDevHost({ kitFiles: { create: ['png'] } })
  await window.devHost.open('plans/Plan.test', new ArrayBuffer(1))
  const { handlers, files } = mounted.calls[0]!.options
  const params = { mode: 'export' as const, path: 'plans/Proof.png', bytes: new ArrayBuffer(1) }
  await handlers.write(params)
  expect((await handlers.write(params)).path).toBe('plans/Proof 2.png')
  files!.trace!('files/create', { suggestedName: 'Page.png' })
  expect(window.devHost.exportNames).toEqual(['Proof.png', 'Proof.png', 'Page.png'])
})
