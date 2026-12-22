// @vitest-environment jsdom
import { KIT_UI_PROTOCOL, KitPeer, KitRpcError, type HostPeer, type KitUiConfig, unreadableDocumentDataComments } from '@kition/kit-ui-protocol'
import { describe, expect, it, vi } from 'vitest'
import { withObjectLease } from './lease'
import { applyTheme, connectHost } from './host'

const brand = { light: '#2b5fd9', dark: '#6b9bff' }

describe('applyTheme', () => {
  it('puts the kit brand over the host primary unless the host keeps its own', () => {
    const root = document.createElement('div')
    applyTheme({ colorScheme: 'dark', tokens: { '--kit-primary': '#5645d4', '--kit-surface': '#1b1e23' } }, brand, root)
    expect(root.style.getPropertyValue('--kit-primary')).toBe('#6b9bff')
    expect(root.style.getPropertyValue('--kit-primary-text')).toBe('#000000')
    expect(root.style.getPropertyValue('--kit-surface')).toBe('#1b1e23')
    expect(root.dataset.brand).toBe('kit')
    applyTheme({ colorScheme: 'light', tokens: { '--kit-primary': '#3a2bb8', '--kit-primary-text': '#ffffff' }, brand: 'host' }, brand, root)
    expect(root.style.getPropertyValue('--kit-primary')).toBe('#3a2bb8')
    expect(root.dataset.brand).toBe('host')
  })

  it('keeps the host primary for a kit without a brand', () => {
    const root = document.createElement('div')
    applyTheme({ colorScheme: 'light', tokens: { '--kit-primary': '#5645d4' } }, null, root)
    expect(root.style.getPropertyValue('--kit-primary')).toBe('#5645d4')
    expect(root.dataset.brand).toBe('host')
  })

  it('clears stale brand tokens when a later theme has the host keep its own', () => {
    const root = document.createElement('div')
    applyTheme({ colorScheme: 'dark', tokens: {} }, brand, root)
    applyTheme({ colorScheme: 'light', tokens: { '--kit-primary': '#5645d4' }, brand: 'host' }, brand, root)
    expect(root.style.getPropertyValue('--kit-primary')).toBe('#5645d4')
    expect(root.style.getPropertyValue('--kit-primary-text')).toBe('')
    expect(root.style.getPropertyValue('--kit-primary-soft')).toBe('')
  })
})

/** Opens the handshake and sends `ui/initialize`, as a host embedding a kit would. */
function connectForTest(kit: Parameters<typeof connectHost>[0], capabilities: string[] = ['customize'], ui?: KitUiConfig, documentExtra: Record<string, unknown> = {}) {
  const channel = new MessageChannel()
  const hostPeer = new KitPeer(channel.port1, 'h') as HostPeer
  const connectionPromise = connectHost(kit)
  window.dispatchEvent(new MessageEvent('message', { source: window, data: { kitionKitUi: 1, protocol: KIT_UI_PROTOCOL }, ports: [channel.port2] }))
  const initPromise = hostPeer.request('ui/initialize', {
    protocol: KIT_UI_PROTOCOL,
    host: { name: 'host', version: '1' },
    document: { path: 'a.psd', name: 'a.psd', bytes: new ArrayBuffer(1), version: 'v1', ...documentExtra },
    theme: { colorScheme: 'light', tokens: {} },
    locale: 'en-US',
    shortcuts: [],
    capabilities,
    ...(ui ? { ui } : {}),
  })
  return { hostPeer, connectionPromise, initPromise }
}

describe('connectHost', () => {
  it('offers checkpoints and view state only when the host lists them (Kit UI protocol sections 7m, 7n)', async () => {
    const plain = connectForTest({ id: 'kit.test', version: '2', capabilities: ['ai', 'kdm-state'] }, ['kdm-state'])
    const without = await plain.connectionPromise
    without.opened()
    await plain.initPromise
    expect(without.files.checkpoints).toBeUndefined()
    expect(without.files.viewState).toBeUndefined()
    without.close()
    plain.hostPeer.close()

    // Checkpoints only for a kit that keeps its KDM state with the host.
    const noKdmState = connectForTest({ id: 'kit.test', version: '2', capabilities: ['ai'] }, ['kdm-state', 'checkpoints', 'view-state'])
    const partial = await noKdmState.connectionPromise
    partial.opened()
    await noKdmState.initPromise
    expect(partial.files.checkpoints).toBeUndefined()
    expect(partial.files.viewState).toBeDefined()
    partial.close()
    noKdmState.hostPeer.close()

    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '2', capabilities: ['ai', 'kdm-state'] }, ['kdm-state', 'checkpoints', 'view-state'])
    const connection = await connectionPromise
    connection.opened()
    await initPromise
    const checkpoint = { id: 'c1', time: 1, origin: 'kit', label: 'Sent', version: 'AQ==' }
    const asked: unknown[] = []
    const versions: number[][] = []
    hostPeer.handle('host/kdmStateWrite', (params) => {
      versions.push([...new Uint8Array(params.version)])
      asked.push(params.checkpoint)
      return params.checkpoint ? { checkpoint } : {}
    })
    hostPeer.handle('host/checkpointList', (params) => {
      asked.push(params)
      return { checkpoints: [checkpoint], more: false }
    })
    hostPeer.handle('host/checkpointRead', (params) => {
      asked.push(params)
      return { checkpoint, blobs: new Uint8Array([5]).buffer, snapshot: new Uint8Array([6]).buffer }
    })
    let kept: { state: Record<string, unknown> | null; bytes?: ArrayBuffer } = { state: null }
    hostPeer.handle('host/viewStateRead', () => kept)
    hostPeer.handle('host/viewStateWrite', ({ state, bytes }) => {
      kept = bytes ? { state, bytes } : { state }
      return {}
    })
    try {
      const kdmState = { snapshot: new ArrayBuffer(1), blobs: new ArrayBuffer(1), fileStamp: 'v2', version: new Uint8Array([7]).buffer }
      expect(await connection.files.kdmStateWrite!('a.psd', kdmState, { label: 'Sent' })).toEqual(checkpoint)
      expect(await connection.files.kdmStateWrite!('a.psd', { snapshot: new ArrayBuffer(1), blobs: new ArrayBuffer(1), fileStamp: 'v3', version: new Uint8Array([8]).buffer })).toBeNull()
      // The version taken with the snapshot travels with the write (UI-R6).
      expect(versions).toEqual([[7], [8]])
      expect(await connection.files.checkpoints!.list('a.psd', { labelled: true })).toEqual({ checkpoints: [checkpoint], more: false })
      // A read answers the snapshot the checkpoint keeps.
      const read1 = await connection.files.checkpoints!.read('a.psd', 'c1')
      expect([...new Uint8Array(read1.snapshot)]).toEqual([6])
      expect(asked).toEqual([{ label: 'Sent' }, undefined, { path: 'a.psd', labelled: true }, { path: 'a.psd', id: 'c1' }])
      expect(await connection.files.viewState!.read('a.psd')).toEqual({ state: null })
      await connection.files.viewState!.write('a.psd', { state: { zoom: 2 }, bytes: new Uint8Array([4]).buffer })
      const read = await connection.files.viewState!.read('a.psd')
      expect(read.state).toEqual({ zoom: 2 })
      expect(new Uint8Array(read.bytes!)).toEqual(new Uint8Array([4]))
    } finally {
      connection.close()
      hostPeer.close()
    }
  })

  it('reads stored document data that does not check as unreadable, never as nothing stored (D5)', async () => {
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '2', capabilities: ['ai', 'kdm-state'] }, ['kdm-state'])
    const connection = await connectionPromise
    connection.opened()
    await initPromise
    const part = { format: 'kition-comments/1', role: 'home', file: { sha256: 'a'.repeat(64) }, threads: [] }
    const state = { snapshot: new ArrayBuffer(1), blobs: new ArrayBuffer(1), fileStamp: 'v1' }
    let answer: unknown = null
    hostPeer.handle('host/kdmStateRead', () => answer as never)
    try {
      const read = () => connection.files.kdmStateRead!('a.psd')
      // What checks reads as it is; nothing stored reads as none.
      expect(await read()).toBeNull()
      answer = { comments: part }
      expect(await read()).toEqual({ comments: part })
      answer = { ...state, comments: part }
      expect(await read()).toMatchObject({ fileStamp: 'v1', comments: part })
      // A comments part that is not a kition-comments/1 part, alone or with a KDM state.
      for (const comments of [{ ...part, file: { sha256: 'abc' } }, { format: 'other' }]) {
        answer = { comments }
        await expect(read()).rejects.toThrow(/comments part/)
        answer = { ...state, comments }
        await expect(read()).rejects.toThrow(/comments part/)
      }
      // A KDM state whose bytes are not ArrayBuffers, or whose file stamp is not a string.
      for (const bad of [{ snapshot: new Uint8Array(1) }, { blobs: new Uint8Array(1) }, { fileStamp: 7 }, { fileStamp: undefined }]) {
        answer = { ...state, ...bad, comments: null }
        await expect(read()).rejects.toThrow(/KDM state/)
      }
    } finally {
      connection.close()
      hostPeer.close()
    }
  })

  it('reads a KDM state without its snapshot, and a falsy value that is not null, as unreadable (D5)', async () => {
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '2', capabilities: ['ai', 'kdm-state'] }, ['kdm-state'])
    const connection = await connectionPromise
    connection.opened()
    await initPromise
    const part = { format: 'kition-comments/1', role: 'home', file: { sha256: 'a'.repeat(64) }, threads: [] }
    let answer: unknown = null
    hostPeer.handle('host/kdmStateRead', () => answer as never)
    try {
      const read = () => connection.files.kdmStateRead!('a.psd')
      for (const bad of [{ blobs: new ArrayBuffer(1), fileStamp: 'v1' }, { fileStamp: 'v1', comments: part }, 0, '', false, { comments: null }, { comments: 0 }]) {
        answer = bad
        await expect(read(), JSON.stringify(bad)).rejects.toThrow()
      }
      // The comments part that checks on its own goes with the failure, for the kit to reconcile (D19).
      answer = { blobs: new ArrayBuffer(1), fileStamp: 'v1', comments: part }
      const refused = await read().catch((error: unknown) => error)
      expect(unreadableDocumentDataComments(refused)).toEqual(part)
    } finally {
      connection.close()
      hostPeer.close()
    }
  })

  it('forwards the saved file version to a third-party host without refreshing it', async () => {
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '2' }, [])
    const connection = await connectionPromise
    connection.opened()
    await initPromise
    const writes: unknown[] = []
    hostPeer.handle('host/write', (params) => {
      writes.push(params.expected)
      if (params.expected !== 'v1') throw new Error('missing or stale expected version')
      return { path: params.path, version: 'v2' }
    })
    try {
      const file = await connection.files.read('a.psd')
      await expect(connection.files.write('a.psd', new Uint8Array([2]), file.stamp)).resolves.toBe('v2')
      expect(writes).toEqual(['v1'])
    } finally {
      connection.close()
      hostPeer.close()
    }
  })

  it('gives the saved bytes to the host without a copy, and only the view of a larger buffer', async () => {
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '2' }, [])
    const connection = await connectionPromise
    connection.opened()
    await initPromise
    const received: number[][] = []
    hostPeer.handle('host/write', (params) => {
      received.push([...new Uint8Array(params.bytes)])
      return { path: params.path, version: 'v2' }
    })
    try {
      const whole = new Uint8Array([1, 2, 3])
      await connection.files.write('a.psd', whole, 'v1')
      expect(whole.buffer.byteLength, 'the buffer itself went').toBe(0)
      const shared = new Uint8Array([9, 4, 5, 9])
      await connection.files.write('a.psd', shared.subarray(1, 3), 'v1')
      expect([...shared], 'the rest of a larger buffer is not given away').toEqual([9, 4, 5, 9])
      expect(received).toEqual([[1, 2, 3], [4, 5]])
    } finally {
      connection.close()
      hostPeer.close()
    }
  })

  it("names the kit and its default display mode, and takes the host's modes", async () => {
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '2', display: 'classic' }, [], { modes: { allowed: ['menus', 'classic'], default: 'menus' } })
    const connection = await connectionPromise
    connection.opened()
    await initPromise
    expect(connection.kit).toEqual({ id: 'kit.test', version: '2' })
    expect(connection.display).toBe('classic')
    expect(connection.ui.get().modes).toEqual({ allowed: ['menus', 'classic'], default: 'menus' })
    connection.close()
    hostPeer.close()
  })

  it('blocks document output before kit listeners and restores the frame on close (EM33)', async () => {
    const clipboard = { writeText: vi.fn(), write: vi.fn() }
    const original = { ...clipboard }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '1' }, ['files', 'print', 'action:print.submit'], undefined, {
      permissions: { download: false, export: false, copy: false, share: false },
    })
    const connection = await connectionPromise
    connection.opened()
    await initPromise
    const sink = document.createElement('textarea')
    const search = document.createElement('input')
    const bar = document.createElement('div')
    bar.className = 'kui-find-host'
    bar.append(search)
    document.body.append(sink, bar)
    const listener = vi.fn()
    sink.addEventListener('copy', listener)
    const fire = (at: Element, type: string) => at.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))
    const refused = { data: { reason: 'not-allowed' } }
    try {
      for (const type of ['copy', 'cut', 'dragstart']) {
        expect(fire(sink, type)).toBe(false)
        expect(fire(search, type)).toBe(true)
      }
      expect(listener).not.toHaveBeenCalled()
      for (const key of ['c', 'x', 'p', 'E']) {
        for (const modifier of ['metaKey', 'ctrlKey']) {
          expect(sink.dispatchEvent(new KeyboardEvent('keydown', { key, [modifier]: true, shiftKey: key === 'E', bubbles: true, cancelable: true }))).toBe(false)
        }
      }
      await expect(navigator.clipboard.writeText('document')).rejects.toMatchObject({ name: 'NotAllowedError' })
      await expect(navigator.clipboard.write([])).rejects.toMatchObject({ name: 'NotAllowedError' })
      expect(original.writeText).not.toHaveBeenCalled()
      expect(original.write).not.toHaveBeenCalled()
      await expect(connection.exportFile('out.pdf', new Uint8Array())).rejects.toMatchObject(refused)
      await expect(connection.kitFiles.saveBytes({ purpose: 'export', bytes: new Uint8Array(), suggestedName: 'out.pdf' })).rejects.toMatchObject(refused)
      await expect(connection.kitFiles.print({ title: '', bytes: new Uint8Array() })).rejects.toMatchObject(refused)
      expect(connection.kitFiles.canPrint).toBe(false)
      expect(connection.hostActions.has('print.submit')).toBe(false)
    } finally {
      connection.close()
      hostPeer.close()
      bar.remove()
      sink.remove()
      Reflect.deleteProperty(navigator, 'clipboard')
    }
    expect(clipboard).toEqual(original)
    expect(fire(document.body, 'copy')).toBe(true)
  })

  it('allows everything and draws no watermark when the host withholds nothing', async () => {
    const { connectionPromise } = connectForTest({ id: 'kit.test', version: '2' }, [])
    const connection = await connectionPromise
    expect(connection.permissions).toEqual({ download: true, export: true, share: true })
    expect(connection.watermark).toBeNull()
  })

  it("takes the open token's display permissions and watermark, checked (D2)", async () => {
    const { connectionPromise } = connectForTest({ id: 'kit.test', version: '2' }, [], undefined, { permissions: { download: false, export: 'yes', share: true }, watermark: { text: '  Alice 2026-11-03 ' } })
    const connection = await connectionPromise
    expect(connection.permissions).toEqual({ download: false, export: false, share: true })
    expect(connection.watermark).toEqual({ text: 'Alice 2026-11-03' })
  })

  it('asks the host only for the services it lists, and relays comment anchors (D4)', async () => {
    const { hostPeer, connectionPromise } = connectForTest({ id: 'kit.doc', version: '2', capabilities: ['ai', 'comment-anchors'] }, ['service:people.mention', 'comment-anchors'])
    const connection = await connectionPromise
    hostPeer.handle('host/service', (params) => ({ people: [{ id: 'u1', name: `found ${(params.params as { query: string }).query}` }] }) as never)
    expect(connection.hasService('people.mention')).toBe(true)
    expect(connection.hasService('share.open')).toBe(false)
    expect(await connection.service('people.mention', { query: 'an' })).toEqual({ people: [{ id: 'u1', name: 'found an' }] })
    await expect(connection.service('share.open', {})).rejects.toMatchObject({ code: -32000, data: { reason: 'not-allowed' } })
    expect(connection.commentAnchors).toBe(true)

    const shown: unknown[] = []
    connection.onComments((threads) => shown.push(threads))
    hostPeer.notify('comments/show', { threads: [{ id: 't1', anchor: { ids: ['p1'] }, resolved: true, count: 3 }, { id: 't2', anchor: { ids: [] } as never, resolved: false, count: 1 }] })
    await vi.waitFor(() => expect(shown).toEqual([[{ id: 't1', anchor: { ids: ['p1'] }, resolved: true, count: 3 }]]))
    connection.locateComments((anchors) => anchors.map((anchor) => anchor.ids?.[0] === 'p1'))
    expect(await hostPeer.request('comments/locate', { anchors: [{ ids: ['p1'] }, { ids: [] } as never, { ids: ['x'] }] })).toEqual({ found: [true, false, false] })
    const activated: unknown[] = []
    hostPeer.on('comments/activated', (params) => activated.push(params))
    connection.activateComment('t1')
    await vi.waitFor(() => expect(activated).toEqual([{ id: 't1' }]))
  })

  it('describes files through the host only when it lists describe-file, checked (section 7i)', async () => {
    const plain = connectForTest({ id: 'kit.note', version: '2' }, [])
    const without = await plain.connectionPromise
    let asked = false
    plain.hostPeer.handle('host/describe', () => {
      asked = true
      return { exists: true }
    })
    expect(await without.describeFile('notes/Title.kmotion')).toBeNull()
    expect(asked).toBe(false)

    const { hostPeer, connectionPromise } = connectForTest({ id: 'kit.note', version: '2' }, ['describe-file'])
    const connection = await connectionPromise
    const paths: string[] = []
    hostPeer.handle('host/describe', ({ path }) => {
      paths.push(path)
      if (path.endsWith('.bin')) return { exists: 'yes' } as never
      return path.endsWith('Gone.kmotion') ? { exists: false } : { exists: true, kit: { name: 'motion', title: 'Motion' } }
    })
    expect(await connection.describeFile('notes/Title.kmotion')).toEqual({ exists: true, kit: { name: 'motion', title: 'Motion' } })
    expect(await connection.describeFile('notes/Gone.kmotion')).toEqual({ exists: false })
    await expect(connection.describeFile('notes/data.bin')).rejects.toMatchObject({ code: -32603 })
    expect(paths).toEqual(['notes/Title.kmotion', 'notes/Gone.kmotion', 'notes/data.bin'])
  })

  it('marks host comment threads only when both the host and the kit list comment-anchors (D4)', async () => {
    const cases: Array<[string[] | undefined, string[], boolean]> = [
      [['ai', 'comment-anchors'], ['comment-anchors'], true],
      // The host keeps threads, but the kit keeps them in its document (no `comment-anchors`).
      [['ai', 'kdm-state'], ['comment-anchors'], false],
      [undefined, ['comment-anchors'], false],
      // The kit anchors host threads, but this host keeps none.
      [['ai', 'comment-anchors'], [], false],
    ]
    for (const [kitCapabilities, hostCapabilities, expected] of cases) {
      const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.doc', version: '2', ...(kitCapabilities && { capabilities: kitCapabilities }) }, hostCapabilities)
      const connection = await connectionPromise
      connection.opened()
      await initPromise
      expect(connection.commentAnchors, `kit ${kitCapabilities}, host ${hostCapabilities}`).toBe(expected)
      connection.close()
      hostPeer.close()
    }
  })

  it('opens at no view by default, and hears checked reveals', async () => {
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '2' }, [])
    const connection = await connectionPromise
    connection.opened()
    await initPromise
    expect(connection.view).toBeNull()
    const heard: unknown[] = []
    const stop = connection.onReveal((view) => heard.push(view))
    hostPeer.notify('document/reveal', { view: { path: 'tables/2', extra: 1 } as never })
    hostPeer.notify('document/reveal', { view: 'tables/3' as never })
    await vi.waitFor(() => expect(heard).toEqual([{ path: 'tables/2' }]))
    stop()
    connection.close()
    hostPeer.close()
  })

  it('ignores a default kit.json cannot name', async () => {
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '2', display: 'focus' }, [])
    const connection = await connectionPromise
    connection.opened()
    await initPromise
    expect(connection.display).toBeNull()
    connection.close()
    hostPeer.close()
  })

  it('wires the host connection: brand, declared UI, configuration, personal hides, and host actions', async () => {
    const brand = { light: '#2b5fd9', dark: '#6b9bff' }
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '1', brand, ui: { panels: [] } }, ['customize'], { hide: ['menu:Help'] })

    const connection = await connectionPromise
    expect(connection.brand).toEqual(brand)
    expect(connection.declaration).toEqual({ panels: [] })
    expect(connection.ui.get().hide).toEqual(['menu:Help'])
    expect(connection.ui.customizable).toBe(true)
    expect(document.documentElement.dataset.brand).toBe('kit')

    connection.opened()
    const answer = await initPromise
    expect(answer.capabilities).toContain('ui-config')

    hostPeer.notify('ui/configure', { ui: { disable: ['action:save'] } })
    await vi.waitFor(() => expect(connection.ui.get().disable).toEqual(['action:save']))
    // Malformed params configure nothing instead of throwing.
    hostPeer.notify('ui/configure', null as never)
    await vi.waitFor(() => expect(connection.ui.get().disable).toEqual([]))

    const customizeCalls: unknown[] = []
    hostPeer.handle('host/customize', (params) => {
      customizeCalls.push(params)
      return {}
    })
    await connection.ui.setPersonal(['tool:Brush'])
    expect(customizeCalls).toEqual([{ personal: { hide: ['tool:Brush'] } }])

    const actions: unknown[] = []
    hostPeer.on('ui/action', (params) => actions.push(params))
    connection.ui.action({ id: 'x', document: { path: 'a.psd', dirty: false, revision: 0 } })
    await vi.waitFor(() => expect(actions).toEqual([{ id: 'x', document: { path: 'a.psd', dirty: false, revision: 0 } }]))

    connection.close()
    hostPeer.close()
  })

  it('does not announce ui-config without a declared UI', async () => {
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '1' }, [])

    const connection = await connectionPromise
    connection.opened()
    const answer = await initPromise
    expect(answer.capabilities).not.toContain('ui-config')

    connection.close()
    hostPeer.close()
  })

  it('offers the files client the host\'s capabilities name', async () => {
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '1' }, ['files', 'print'])
    const connection = await connectionPromise
    connection.opened()
    await initPromise
    expect({ served: connection.kitFiles.served, canPick: connection.kitFiles.canPick, canPrint: connection.kitFiles.canPrint }).toEqual({ served: true, canPick: false, canPrint: true })
    hostPeer.handle('files/create', ({ suggestedName }) => ({ handle: 'fh_1', name: suggestedName, kind: 'file', version: null, rights: ['create'] }))
    expect(await connection.kitFiles.create('Out.pdf')).toMatchObject({ handle: 'fh_1', name: 'Out.pdf' })
    connection.close()
    hostPeer.close()
  })

  it('offers Kition\'s host actions the host lists, and none it does not', async () => {
    const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '1' }, ['print', 'action:mail.send', 'action:policy.preferences'])
    const connection = await connectionPromise
    connection.opened()
    await initPromise
    expect({ print: connection.hostActions.canPrint, mail: connection.hostActions.canMail }).toEqual({ print: false, mail: true })
    hostPeer.handle('host/action', ({ id }) => (id === 'policy.preferences' ? { done: true, preferences: { a: 1 }, locked: [] } : { done: true }))
    expect(await connection.hostActions.policy()).toEqual({ preferences: { a: 1 }, locked: [] })
    await expect(connection.hostActions.printers()).rejects.toThrow('the host does not offer print.printers')
    connection.close()
    hostPeer.close()
  })
})

it('installs version outlines before the canvas opens and refuses invalid replacements atomically', async () => {
  const capabilities = ['history-authors']
  const kit = { id: 'drawing', version: '1', capabilities }
  for (const readOnly of [false, true]) {
    const { hostPeer, connectionPromise, initPromise } = connectForTest(kit, capabilities, undefined, { readOnly })
    const connection = await connectionPromise
    connection.opened()
    try {
      expect((await initPromise).capabilities.includes('history-authors')).toBe(readOnly)
      const entries = [{ author: { principal: 'a', name: 'Ada' }, objects: ['square'] }]
      if (readOnly) {
        await expect(hostPeer.request('history/showAuthors', entries)).resolves.toEqual({})
        const malformed = [{ author: entries[0]!.author, objects: [42] }] as unknown as typeof entries
        await expect(hostPeer.request('history/showAuthors', malformed)).rejects.toMatchObject({ code: -32602 })
        expect(connection.historyAuthors!.get()).toEqual(entries)
        await expect(hostPeer.request('history/clearAuthors', {})).resolves.toEqual({})
        expect(connection.historyAuthors!.get()).toEqual([])
      } else {
        await expect(hostPeer.request('history/showAuthors', entries)).rejects.toMatchObject({ code: -32601 })
      }
    } finally {
      connection.close()
      hostPeer.close()
    }
  }
})

it('colors a lease refusal for a host that displays swatches without adding color to the holder', async () => {
  const { hostPeer, connectionPromise, initPromise } = connectForTest({ id: 'kit.test', version: '1' }, ['lease', 'notice-color'])
  const connection = await connectionPromise
  const holder = { principalId: 'id27', name: 'Lee', self: false }
  hostPeer.handle('host/leases', () => ({ leases: [{ scope: 'box', holder }] }))
  hostPeer.handle('host/leaseAcquire', () => { throw new KitRpcError(-32000, 'held', { reason: 'held', lease: { scope: 'box', holder } }) })
  const received = vi.fn()
  hostPeer.on('host/notify', received)
  connection.opened()
  await initPromise
  try {
    const edit = vi.fn()
    expect(await withObjectLease(connection, 'box', edit)).toEqual({ granted: false, reason: 'held', holder })
    expect(edit).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(received).toHaveBeenCalledWith({ level: 'info', title: 'Lee is editing this object', color: '#5c7c9b' }))
  } finally {
    connection.close()
    hostPeer.close()
  }
})
