/**
 * The kit's side of KitFiles 1.2 (Kition platform `docs/platform/sets/files.md`; Kit UI protocol section 7g):
 * files beyond the document, through the handles the host grants. The kit never names a path: it
 * asks the host to pick or create a file, and reads and writes the handle it answers. Bytes in and
 * out in one call: `pickBytes` (choose files, get their names and bytes), `saveBytes` (save bytes
 * as a file the person names), `saveFiles` (several files into a folder the person chooses), and
 * `openDocument` (bytes as a new document of the host, in a new tab).
 */
import { KitRpcError, type KitFileStat, type KitFilesPickParams, type KitSidePeer } from '@kition/kit-ui-protocol'

/** A file the person chose, read whole (`pickBytes`): its display name (untrusted text), type, bytes, and the handle it was read through. */
export type KitPickedBytes = { name: string; mime?: string; bytes: Uint8Array; handle: string; version: string }

/** Bytes to save as one file (`saveBytes`, `saveFiles`): the name the host suggests, with its extension, and the type. */
export type KitBytesToSave = { suggestedName: string; mime?: string; bytes: Uint8Array }

/** Bytes per `files/write` chunk: bounded memory on both sides, under the headless binding's 8 MiB. */
export const FILE_CHUNK_BYTES = 4 * 1024 * 1024

/** A file an engine command produced (standard E16): the binding takes its bytes with `takeOutput(id)`. */
export type KitEngineOutput = { id: string; suggestedName: string; mime?: string }

export type KitFilesClient = {
  /** The host serves `files` (create, read, write, …); hide what needs it otherwise (UI-F3). */
  served: boolean
  /** The host shows a picker (`files-pick`). */
  canPick: boolean
  /** The host prints (`print`). */
  canPrint: boolean
  /** The host opens bytes as a new document (`files-open`, FA19). */
  canOpen: boolean
  /** The host shows a file it wrote where the person keeps their files (`files-reveal`; KitCommon CM-H2). */
  canReveal: boolean
  /** Shows the host's picker; send it only from a click or key handler (FA6). Empty when the person cancels. */
  pick: (params: KitFilesPickParams) => Promise<KitFileStat[]>
  /** A new file beside the document, or in a folder handle with right `create`; the host picks an unused name (FA7). */
  create: (suggestedName: string, options?: { mime?: string; folder?: string }) => Promise<KitFileStat>
  stat: (handle: string) => Promise<KitFileStat>
  /** One ranged read; the host may answer fewer bytes than asked. */
  read: (handle: string, range?: { offset?: number; length?: number }) => Promise<{ bytes: ArrayBuffer; version: string; size: number }>
  /** The whole file, read on until its size. */
  readAll: (handle: string) => Promise<{ bytes: Uint8Array; version: string }>
  list: (folder: string) => Promise<KitFileStat[]>
  /**
   * Writes `bytes` to a handle in staged chunks and commits them (FA9); answers the new version.
   * Replacing an existing file (right `write`) needs the version it replaces (`expected`).
   */
  write: (handle: string, bytes: Uint8Array, options?: { expected?: string; chunkBytes?: number }) => Promise<string>
  release: (handles: string[]) => Promise<void>
  /** Prints a PDF through the system's dialog (FA11), from a gesture; answers whether the person printed. */
  print: (source: { bytes: Uint8Array; title: string } | { handle: string; title: string }) => Promise<boolean>
  /**
   * Writes an engine command's outputs (E16) to handles: the one `targets` names for an output, or a
   * new file `create` makes (in `folder` when given). A file the person picked (`pick`) that changed
   * since is refused (`conflict`), never replaced. Answers each written file's stat.
   */
  writeOutputs: (outputs: KitEngineOutput[], takeOutput: (id: string) => Uint8Array | Promise<Uint8Array>, options?: { targets?: Record<string, string>; folder?: string }) => Promise<KitFileStat[]>
  /**
   * Asks the person for files (the host's picker, FA6; send it from a click or key handler) and
   * reads each whole. Empty when the person cancels. The handles are released once read, unless
   * `keep` (to name them in an engine command, E15).
   */
  pickBytes: (params: { purpose: string; accept: string[]; multiple?: boolean; keep?: boolean }) => Promise<KitPickedBytes[]>
  /**
   * Saves bytes as one file: where and under what name the person says in the host's save dialog
   * (`files/pick` mode `save`), or beside the document under an unused name when the host has no
   * picker (`files/create`). Answers the written file's stat (its handle stays granted, to open it
   * with `openDocument`, until released); null when the person cancelled.
   */
  saveBytes: (file: KitBytesToSave & { purpose: string }) => Promise<KitFileStat | null>
  /**
   * Saves several files into one folder the person chooses (`files/pick` mode `folder`, the
   * manifest's `folders`), each under an unused name; beside the document when the host has no
   * picker. Answers the written files' stats; null when the person cancelled.
   */
  saveFiles: (files: KitBytesToSave[], options: { purpose: string }) => Promise<KitFileStat[] | null>
  /**
   * Opens bytes as a new, unsaved document of the host (a first save asks where), or the file a
   * handle names, in a new tab or window (FA19); from a gesture. Answers whether it opened.
   */
  openDocument: (source: { bytes: Uint8Array; name: string; mime?: string } | { handle: string }, options?: { placement?: 'tab' | 'window' }) => Promise<boolean>
  /**
   * Shows a written file or its chosen export folder (`files/reveal`) from a gesture.
   * Pass the path returned by `exportFile`, the committed file handle, or the folder handle used to create it.
   */
  reveal: (target: { path: string } | { handle: string }) => Promise<boolean>
  /** Hears `files/revoked`: the host revoked handles, or they expired (FA4). Answers an unsubscribe. */
  onRevoked: (listener: (handles: string[]) => void) => () => void
}

/** A name's extension, lower case, without the dot; empty when it has none. */
export const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

const toBuffer = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

/** The `files/*` client on a kit's connection; `capabilities` are the host's (`ui/initialize`). */
export function createFilesClient(peer: KitSidePeer, capabilities: readonly string[], allowExport = true): KitFilesClient {
  const requireExport = () => {
    if (!allowExport) throw new KitRpcError(-32000, 'Export is disabled for this document', { reason: 'not-allowed' })
  }
  const stat = (handle: string) => peer.request('files/stat', { handle })
  /** The version of each file the person picked to replace, by its handle: the one they saw, or the one this client wrote since ('' when the host did not say). */
  const picked = new Map<string, string>()
  const write: KitFilesClient['write'] = async (handle, bytes, options = {}) => {
    requireExport()
    const size = Math.max(1, options.chunkBytes ?? FILE_CHUNK_BYTES)
    let offset = 0
    for (;;) {
      const end = Math.min(bytes.byteLength, offset + size)
      const final = end === bytes.byteLength
      const chunk = toBuffer(bytes.subarray(offset, end))
      const params = final && options.expected !== undefined ? { handle, bytes: chunk, offset, final, expected: options.expected } : { handle, bytes: chunk, offset, final }
      const answer = await peer.request('files/write', params, { transfer: true })
      if (final) {
        if (!picked.has(handle)) return answer.version ?? ''
        // A host that answers no version is asked for it at once: a later look may find what another program wrote since.
        const version = answer.version || (await stat(handle).catch(() => null))?.version || ''
        picked.set(handle, version)
        return version
      }
      offset = end
    }
  }
  const client: KitFilesClient = {
    served: capabilities.includes('files'),
    canPick: capabilities.includes('files-pick'),
    canPrint: allowExport && capabilities.includes('print'),
    canOpen: capabilities.includes('files-open'),
    canReveal: capabilities.includes('files-reveal'),
    pick: async (params) => {
      if (params.mode === 'save') requireExport()
      const { files } = await peer.request('files/pick', params)
      if (params.mode === 'save') for (const file of files) if (file.version) picked.set(file.handle, file.version)
      return files
    },
    create: async (suggestedName, options = {}) => {
      requireExport()
      return peer.request('files/create', { suggestedName, ...options })
    },
    stat,
    read: (handle, range = {}) => peer.request('files/read', { handle, ...range }),
    readAll: async (handle) => {
      const parts: Uint8Array[] = []
      let at = 0
      let version = ''
      for (;;) {
        const answer = await peer.request('files/read', { handle, offset: at })
        version = answer.version
        parts.push(new Uint8Array(answer.bytes))
        at += answer.bytes.byteLength
        if (at >= answer.size || answer.bytes.byteLength === 0) break
      }
      const bytes = new Uint8Array(at)
      let offset = 0
      for (const part of parts) {
        bytes.set(part, offset)
        offset += part.byteLength
      }
      return { bytes, version }
    },
    list: async (folder) => (await peer.request('files/list', { handle: folder })).files,
    write,
    release: async (handles) => {
      for (const handle of handles) picked.delete(handle)
      if (handles.length) await peer.request('files/release', { handles })
    },
    print: async (source) => {
      requireExport()
      const params = 'handle' in source ? { handle: source.handle, title: source.title } : { bytes: toBuffer(source.bytes), mime: 'application/pdf' as const, title: source.title }
      return (await peer.request('files/print', params, { transfer: true })).printed === true
    },
    writeOutputs: async (outputs, takeOutput, options = {}) => {
      requireExport()
      const written: KitFileStat[] = []
      for (const output of outputs) {
        const target = options.targets?.[output.id]
        const file = target ? await stat(target) : await client.create(output.suggestedName, { ...(output.mime ? { mime: output.mime } : {}), ...(options.folder ? { folder: options.folder } : {}) })
        const bytes = await takeOutput(output.id)
        if (picked.get(file.handle) === '') throw new KitRpcError(-32000, `What "${file.name}" holds since it was last written is not known: choose the file again`, { reason: 'conflict' })
        // A target the kit may replace commits over the version the person picked, else the one it has now (FA9).
        const version = await write(file.handle, bytes, file.rights.includes('create') || file.version === null ? {} : { expected: picked.get(file.handle) ?? file.version })
        written.push({ ...file, version, size: bytes.byteLength })
      }
      return written
    },
    pickBytes: async ({ purpose, accept, multiple, keep }) => {
      const picked = await client.pick({ purpose, mode: 'open', accept, ...(multiple ? { multiple: true } : {}) })
      const out: KitPickedBytes[] = []
      try {
        for (const file of picked) {
          const { bytes, version } = await client.readAll(file.handle)
          out.push({ name: file.name, ...(file.mime ? { mime: file.mime } : {}), bytes, handle: file.handle, version })
        }
      } finally {
        if (!keep) await client.release(picked.map((file) => file.handle)).catch(() => undefined)
      }
      return out
    },
    saveBytes: async ({ purpose, suggestedName, mime, bytes }) => {
      const extension = extensionOf(suggestedName)
      let target: KitFileStat | undefined
      if (client.canPick) {
        ;[target] = await client.pick({ purpose, mode: 'save', accept: extension ? [extension] : [], suggestedName })
        if (!target) return null
      } else target = await client.create(suggestedName, mime ? { mime } : {})
      // A file the person chose to replace commits over the version it has now (FA9).
      const replace = target.rights.includes('write') && target.version !== null
      const version = await write(target.handle, bytes, replace ? { expected: target.version! } : {})
      return { ...target, version, size: bytes.byteLength }
    },
    saveFiles: async (files, { purpose }) => {
      requireExport()
      let folder: KitFileStat | undefined
      if (client.canPick) {
        const accept = [...new Set(files.map((file) => extensionOf(file.suggestedName)).filter(Boolean))]
        ;[folder] = await client.pick({ purpose, mode: 'folder', accept })
        if (!folder) return null
      }
      const written: KitFileStat[] = []
      for (const file of files) {
        const target = await client.create(file.suggestedName, { ...(file.mime ? { mime: file.mime } : {}), ...(folder ? { folder: folder.handle } : {}) })
        const version = await write(target.handle, file.bytes)
        written.push({ ...target, version, size: file.bytes.byteLength })
      }
      if (folder) await client.release([folder.handle]).catch(() => undefined)
      return written
    },
    openDocument: async (source, options = {}) => {
      const placement = options.placement ? { placement: options.placement } : {}
      const params = 'handle' in source ? { handle: source.handle, ...placement } : { bytes: toBuffer(source.bytes), name: source.name, ...(source.mime ? { mime: source.mime } : {}), ...placement }
      return (await peer.request('files/openDocument', params, { transfer: true })).opened === true
    },
    reveal: async (target) => (await peer.request('files/reveal', target)).revealed === true,
    onRevoked: (listener) => peer.on('files/revoked', (params) => listener(Array.isArray(params?.handles) ? params.handles : [])),
  }
  return client
}
