import { describe, expect, it, vi } from 'vitest'
import { KitPeer, KitRpcError, fileErrorReason, type HostPeer, type KitSidePeer } from '@kition/kit-ui-protocol'
import { createFilesClient } from './files'

const encode = (text: string) => new TextEncoder().encode(text)
const decode = (bytes: ArrayBuffer | Uint8Array) => new TextDecoder().decode(bytes)

/** A host that serves `files/*` from memory, and the kit's client on the other end. */
function connected(capabilities = ['files', 'files-pick', 'print']) {
  const channel = new MessageChannel()
  const host: HostPeer = new KitPeer(channel.port1, 'h')
  const kit: KitSidePeer = new KitPeer(channel.port2, 'k')
  const writes: Array<{ handle: string; text: string; offset: number; final?: boolean; expected?: string | null }> = []
  const stored = new Map<string, string>([['fh_in', 'abcdefgh']])
  const staged = new Map<string, string>()
  let next = 1
  host.handle('files/pick', () => ({ files: [{ handle: 'fh_in', name: 'in.pdf', kind: 'file', version: 'v1', rights: ['read'] }] }))
  host.handle('files/create', ({ suggestedName, mime, folder }) => ({ handle: `fh_new${next++}`, name: suggestedName, kind: 'file', version: null, rights: ['create'], ...(mime ? { mime } : {}), ...(folder ? { size: 0 } : {}) }))
  host.handle('files/stat', ({ handle }) => ({ handle, name: 'target.png', kind: 'file', version: 'v7', rights: ['write'] }))
  // At most three bytes per read, as a host with a small chunk limit answers.
  host.handle('files/read', ({ handle, offset = 0 }) => {
    const text = stored.get(handle) ?? ''
    return { bytes: encode(text.slice(offset, offset + 3)).buffer as ArrayBuffer, version: 'v1', size: text.length }
  })
  host.handle('files/list', () => ({ files: [] }))
  host.handle('files/write', ({ handle, bytes, offset, final, expected }) => {
    writes.push({ handle, text: decode(bytes), offset, final, expected })
    staged.set(handle, (staged.get(handle) ?? '') + decode(bytes))
    if (!final) return {}
    stored.set(handle, staged.get(handle)!)
    return { version: 'v2' }
  })
  host.handle('files/release', () => ({}))
  host.handle('files/print', (params) => {
    if ('handle' in params) throw new KitRpcError(-32000, 'no', { reason: 'not-allowed' })
    return { printed: decode(params.bytes).startsWith('%PDF') }
  })
  return { host, files: createFilesClient(kit, capabilities), writes, stored }
}

describe('createFilesClient', () => {
  it('names what the host serves', () => {
    const { files } = connected(['files'])
    expect({ served: files.served, canPick: files.canPick, canPrint: files.canPrint }).toEqual({ served: true, canPick: false, canPrint: false })
  })

  it('picks, and reads a whole file across short reads', async () => {
    const { files } = connected()
    const [picked] = await files.pick({ purpose: 'Insert pages', mode: 'open', accept: ['pdf'] })
    expect(picked!.handle).toBe('fh_in')
    expect(decode((await files.read('fh_in', { offset: 2, length: 3 })).bytes)).toBe('cde')
    const whole = await files.readAll('fh_in')
    expect({ text: decode(whole.bytes), version: whole.version }).toEqual({ text: 'abcdefgh', version: 'v1' })
  })

  it('writes in staged chunks and commits with the final one, carrying the expected version', async () => {
    const { files, writes, stored } = connected()
    const out = await files.create('Export.pdf', { mime: 'application/pdf' })
    expect(await files.write(out.handle, encode('hello world'), { chunkBytes: 4 })).toBe('v2')
    expect(writes.map(({ text, offset, final }) => [text, offset, final])).toEqual([['hell', 0, false], ['o wo', 4, false], ['rld', 8, true]])
    expect(stored.get(out.handle)).toBe('hello world')
    writes.length = 0
    await files.write('fh_old', encode('new'), { expected: 'v1' })
    expect(writes).toEqual([{ handle: 'fh_old', text: 'new', offset: 0, final: true, expected: 'v1' }])
    writes.length = 0
    await files.write('fh_empty', new Uint8Array())
    expect(writes, 'an empty file is one final chunk').toEqual([{ handle: 'fh_empty', text: '', offset: 0, final: true }])
  })

  it('writes an engine\'s outputs (E16) to new files or to the handles named for them', async () => {
    const { files, stored } = connected()
    const taken: string[] = []
    const written = await files.writeOutputs(
      [
        { id: 'o1', suggestedName: 'Layer 1.png', mime: 'image/png' },
        { id: 'o2', suggestedName: 'Layer 2.png' },
      ],
      (id) => {
        taken.push(id)
        return encode(`bytes of ${id}`)
      },
      { targets: { o2: 'fh_target' } },
    )
    expect(taken).toEqual(['o1', 'o2'])
    expect(written.map(({ handle, name, version, size }) => ({ handle, name, version, size }))).toEqual([
      { handle: 'fh_new1', name: 'Layer 1.png', version: 'v2', size: 11 },
      { handle: 'fh_target', name: 'target.png', version: 'v2', size: 11 },
    ])
    expect(stored.get('fh_target')).toBe('bytes of o2')
  })

  it('writes an output over the file the person picked only while it is the version they picked', async () => {
    const { files, host, stored } = connected()
    let version = 'v1'
    host.handle('files/pick', () => ({ files: [{ handle: 'fh_report', name: 'Report.pdf', kind: 'file', version, rights: ['write'] }] }))
    host.handle('files/stat', ({ handle }) => ({ handle, name: 'Report.pdf', kind: 'file', version, rights: ['write'] }))
    host.handle('files/write', ({ handle, bytes, expected }) => {
      if (expected !== version) throw new KitRpcError(-32000, 'the file changed', { reason: 'conflict' })
      stored.set(handle, decode(bytes))
      version = `${version}+`
      return { version }
    })
    const make = (text: string) => files.writeOutputs([{ id: 'o1', suggestedName: 'Report.pdf' }], () => encode(text), { targets: { o1: 'fh_report' } })
    await files.pick({ purpose: 'Extract', mode: 'save', accept: ['pdf'] })
    // Someone else saves the file while the command makes its output.
    stored.set('fh_report', 'theirs')
    version = 'v2'
    expect(fileErrorReason(await make('mine').catch((error: unknown) => error))).toBe('conflict')
    expect(stored.get('fh_report')).toBe('theirs')
    // Picked again, it is replaced, and written again over what this wrote itself.
    await files.pick({ purpose: 'Extract', mode: 'save', accept: ['pdf'] })
    await make('mine')
    await make('mine again')
    expect(stored.get('fh_report')).toBe('mine again')
  })

  it('writes an output again over the file the person picked on a host whose writes answer no version', async () => {
    const { files, host, stored } = connected()
    let version = 'v1'
    let asked: () => void = () => undefined
    host.handle('files/pick', () => ({ files: [{ handle: 'fh_report', name: 'Report.pdf', kind: 'file', version, rights: ['write'] }] }))
    host.handle('files/stat', ({ handle }) => {
      asked()
      return { handle, name: 'Report.pdf', kind: 'file', version, rights: ['write'] }
    })
    host.handle('files/write', ({ handle, bytes, expected }) => {
      if (expected !== version) throw new KitRpcError(-32000, 'the file changed', { reason: 'conflict' })
      stored.set(handle, decode(bytes))
      version = `${version}+`
      return {} as { version: string }
    })
    const make = (text: string) => files.writeOutputs([{ id: 'o1', suggestedName: 'Report.pdf' }], () => encode(text), { targets: { o1: 'fh_report' } })
    const pick = () => files.pick({ purpose: 'Extract', mode: 'save', accept: ['pdf'] })
    const refused = async (text: string) => fileErrorReason(await make(text).catch((error: unknown) => error))
    await pick()
    await make('mine')
    await make('mine again')
    expect(stored.get('fh_report')).toBe('mine again')

    // Only over what this wrote: not over what another program saved since.
    stored.set('fh_report', "another program's")
    version = 'theirs'
    expect(await refused('mine after theirs')).toBe('conflict')
    expect(stored.get('fh_report')).toBe("another program's")

    // A host that does not say it even when asked: the person chooses the file again.
    await pick()
    let stats = 0
    asked = () => {
      if (++stats === 2) throw new Error('the connection is gone')
    }
    await make('mine once more')
    expect(await refused('unasked')).toBe('conflict')
    expect(stored.get('fh_report')).toBe('mine once more')
    await pick()
    await make('chosen again')
    expect(stored.get('fh_report')).toBe('chosen again')
  })

  it('prints, surfaces a refusal\'s reason, and hears revoked handles', async () => {
    const { files, host } = connected()
    expect(await files.print({ bytes: encode('%PDF-1.7'), title: 'Report' })).toBe(true)
    const refusal = await files.print({ handle: 'fh_in', title: 'x' }).catch((error: unknown) => error)
    expect(fileErrorReason(refusal)).toBe('not-allowed')
    expect(fileErrorReason(new Error('other'))).toBeNull()
    const heard = vi.fn()
    const stop = files.onRevoked(heard)
    host.notify('files/revoked', { handles: ['fh_in'] })
    await vi.waitFor(() => expect(heard).toHaveBeenCalledWith(['fh_in']))
    stop()
    await files.release([])
    await files.release(['fh_in'])
  })
})

describe('bytes through the host (KitFiles 1.2)', () => {
  it('pickBytes reads each chosen file whole and releases its handle; keep holds it', async () => {
    const { files, host } = connected()
    const released: string[][] = []
    host.handle('files/release', ({ handles }) => (released.push(handles), {}))
    const [picked] = await files.pickBytes({ purpose: 'Insert pages', accept: ['pdf'] })
    expect({ name: picked!.name, text: decode(picked!.bytes), handle: picked!.handle }).toEqual({ name: 'in.pdf', text: 'abcdefgh', handle: 'fh_in' })
    expect(released).toEqual([['fh_in']])
    await files.pickBytes({ purpose: 'Insert pages', accept: ['pdf'], keep: true })
    expect(released).toHaveLength(1)
    host.handle('files/pick', () => ({ files: [] }))
    expect(await files.pickBytes({ purpose: 'Insert pages', accept: ['pdf'] })).toEqual([])
  })

  it('saveBytes saves where the person says, over the version a replaced file has; beside the document without a picker', async () => {
    const { files, host, writes } = connected()
    const asked: unknown[] = []
    host.handle('files/pick', (params) => (asked.push(params), { files: [{ handle: 'fh_old', name: 'Old.pdf', kind: 'file', version: 'v3', rights: ['write'] }] }))
    const saved = await files.saveBytes({ purpose: 'Save a copy', suggestedName: 'Copy.pdf', mime: 'application/pdf', bytes: encode('%PDF') })
    expect(asked).toEqual([{ purpose: 'Save a copy', mode: 'save', accept: ['pdf'], suggestedName: 'Copy.pdf' }])
    expect(saved).toMatchObject({ handle: 'fh_old', name: 'Old.pdf', version: 'v2', size: 4 })
    expect(writes.at(-1)).toMatchObject({ handle: 'fh_old', final: true, expected: 'v3' })
    host.handle('files/pick', () => ({ files: [] }))
    expect(await files.saveBytes({ purpose: 'Save a copy', suggestedName: 'Copy.pdf', bytes: encode('%PDF') })).toBeNull()
    const plain = connected(['files'])
    expect(await plain.files.saveBytes({ purpose: 'Save a copy', suggestedName: 'Copy.pdf', bytes: encode('%PDF') })).toMatchObject({ handle: 'fh_new1', name: 'Copy.pdf', version: 'v2' })
    expect(plain.stored.get('fh_new1')).toBe('%PDF')
  })

  it('saveFiles writes each file into the folder the person chose', async () => {
    const { files, host, stored } = connected()
    const creates: unknown[] = []
    host.handle('files/pick', (params) => {
      expect(params).toEqual({ purpose: 'Extract pages', mode: 'folder', accept: ['pdf', 'png'] })
      return { files: [{ handle: 'fh_folder', name: 'Out', kind: 'folder', version: null, rights: ['read', 'create'] }] }
    })
    host.handle('files/create', (params) => (creates.push(params), { handle: `fh_${params.suggestedName}`, name: params.suggestedName, kind: 'file', version: null, rights: ['create'] }))
    const written = await files.saveFiles([{ suggestedName: 'Page 1.pdf', bytes: encode('one') }, { suggestedName: 'Page 2.png', mime: 'image/png', bytes: encode('two') }], { purpose: 'Extract pages' })
    expect(written!.map((file) => file.name)).toEqual(['Page 1.pdf', 'Page 2.png'])
    expect(creates).toEqual([{ suggestedName: 'Page 1.pdf', folder: 'fh_folder' }, { suggestedName: 'Page 2.png', mime: 'image/png', folder: 'fh_folder' }])
    expect([stored.get('fh_Page 1.pdf'), stored.get('fh_Page 2.png')]).toEqual(['one', 'two'])
    host.handle('files/pick', () => ({ files: [] }))
    expect(await files.saveFiles([{ suggestedName: 'a.pdf', bytes: encode('a') }], { purpose: 'Extract pages' })).toBeNull()
  })

  it('openDocument hands the host bytes and a name, or a handle, and says whether it opened', async () => {
    const { files, host } = connected(['files', 'files-open'])
    expect(files.canOpen).toBe(true)
    const asked: unknown[] = []
    host.handle('files/openDocument', (params) => {
      asked.push('bytes' in params ? { ...params, bytes: decode(params.bytes) } : params)
      return { opened: true }
    })
    expect(await files.openDocument({ bytes: encode('%PDF'), name: 'Pages 2-3.pdf', mime: 'application/pdf' })).toBe(true)
    expect(await files.openDocument({ handle: 'fh_in' }, { placement: 'window' })).toBe(true)
    expect(asked).toEqual([{ bytes: '%PDF', name: 'Pages 2-3.pdf', mime: 'application/pdf' }, { handle: 'fh_in', placement: 'window' }])
    expect(connected(['files']).files.canOpen).toBe(false)
  })
})
