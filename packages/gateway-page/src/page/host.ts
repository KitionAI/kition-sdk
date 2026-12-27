/**
 * The workspace as a kit editor's host (Kit UI protocol `host/*`, Kition's `KitFrame.tsx` and
 * `kitionHost.ts`), through the gateway:
 *
 * - `host/read`, `host/stamp`: `GET`/`HEAD /kit-files/<path>` (a stamp is one `HEAD`, the file's
 *   `ETag`; the kit asks every two seconds), for its document and the files beside it a kit may
 *   read: never a hidden path (`.kition/`, rule LR2);
 * - `host/write`: a save writes its own document only, through `PUT /api/v1/kits/files`, atomically
 *   and only over the version the editor holds (`expected`), answering the new version; a new file
 *   or an export goes under a name not taken yet;
 * - `host/kdmStateRead`, `host/kdmStateWrite`: the KDM state the editor keeps for its document and
 *   the comments part written with it (UI-R8), in the workspace's document data
 *   (`/api/v1/kits/kdm-state`, the part at the body's end, `Kition-Comments-Length`); a state the gateway cannot read or
 *   keep is an error the kit tells the person about, never "none" (with the comments part when the
 *   gateway still reads it, `Kition-Kdm-State: unreadable`); a write goes over the data's
 *   version the editor last read or wrote (`Kition-Expected-Data-Version`, document-data standard
 *   D7); after a read that failed nothing is written, and before any read only where the gateway
 *   confirms nothing is stored for the editor to read (D5). One the gateway refuses because another
 *   editor committed since is the editor's `conflict`: it reads the data again and saves once more
 *   (the page tells the person itself when the kit's editor does not say it does,
 *   `DATA_CONFLICT_CAPABILITY`); the gateway keeps no checkpoints (no capability `checkpoints`);
 * - `host/listFonts`, `host/matchFonts`: the fonts of the gateway's machine (`/api/v1/kits/fonts`), the
 *   same it lends the kits it runs without a page; none under `--no-system-fonts`;
 * - `host/viewStateRead`, `host/viewStateWrite`: the person's view state of the document, in the
 *   gateway's own data outside the workspace (`/api/v1/kits/view-state`).
 */
import { fontsOver, KitRpcError, parseKitionComments, type KdmStateAndComments, type KitHostHandlers, type KitViewState } from '@kition/kit-host'
import { checkStoredDocumentData, COMMENTS_PART_LIMIT, DOCUMENT_DATA_UNREADABLE, unreadableDocumentData } from '@kition/kit-ui-protocol'
import { cleanPath, encodePath, type Gateway, GatewayError, read } from './gateway'

/** A version stamp from an answer's headers: its `ETag`, or its time and size. */
export function stampOf(headers: Headers) {
  return headers.get('etag') || [headers.get('last-modified'), headers.get('content-length')].filter(Boolean).join('|') || null
}

/** `wanted`, checked: a workspace path the kit editing `document` may read (its own, or a visible one). */
export function readable(wanted: string, document: string) {
  const path = cleanPath(wanted)
  if (!path) throw new Error(`${wanted} is outside the workspace`)
  if (path !== document && path.split('/').some((part) => part.startsWith('.'))) throw new Error(`${wanted} is not readable by a kit`)
  return path
}

/** The workspace file `path`: its bytes and stamp; `null` when it is not there. */
export async function readFile(gateway: Gateway, path: string, range?: { offset: number; length?: number }) {
  const headers: Record<string, string> = {}
  if (range && (range.offset > 0 || range.length !== undefined)) headers.Range = `bytes=${range.offset}-${range.length !== undefined ? range.offset + range.length - 1 : ''}`
  const response = await gateway.fetch(`kit-files/${encodePath(path)}`, { headers })
  if (response.status === 404) return null
  if (!response.ok) throw new GatewayError(`could not read ${path} (${response.status})`, response.status, null)
  const total = /\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1]
  const bytes = await response.arrayBuffer()
  return { bytes, stamp: stampOf(response.headers), size: total ? Number(total) : bytes.byteLength }
}

/** The stamp of the workspace file `path`, `null` when it is not there. */
export async function stampFile(gateway: Gateway, path: string) {
  const response = await gateway.fetch(`kit-files/${encodePath(path)}`, { method: 'HEAD' })
  return response.ok ? stampOf(response.headers) : null
}

/** A name not taken yet: `name.ext`, then `name 2.ext`, ... (new files and exports never replace one). */
export async function unusedPath(gateway: Gateway, path: string) {
  if ((await stampFile(gateway, path)) === null) return path
  const slash = path.lastIndexOf('/')
  const dot = path.lastIndexOf('.')
  const [stem, extension] = dot > slash + 1 ? [path.slice(0, dot), path.slice(dot)] : [path, '']
  for (let number = 2; number < 1000; number += 1) {
    const candidate = `${stem} ${number}${extension}`
    if ((await stampFile(gateway, candidate)) === null) return candidate
  }
  throw new Error(`no free name for ${path}`)
}

/** Writes the workspace file `path`: a save of `document` over `expected`, or a new file. Answers its version. */
export async function writeFile(gateway: Gateway, path: string, bytes: ArrayBuffer, save: { document: string; expected?: string | null; protects?: boolean } | null) {
  const query = new URLSearchParams({ path })
  if (save) {
    query.set('document', save.document)
    if (save.expected) query.set('expected', save.expected)
    if (save.protects) query.set('protects', 'true')
  }
  const answer = await gateway.json<{ version?: string | null }>(`api/v1/kits/files?${query}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes })
  return answer?.version ?? (await stampFile(gateway, path)) ?? ''
}

/**
 * A stored KDM state as the gateway keeps it: the snapshot's length (8 bytes, little-endian), the
 * snapshot, the blobs, then `comments`, the comments part's JSON (UTF-8), whose length travels in
 * `Kition-Comments-Length`.
 */
export function packKdmState(kdmState: { snapshot: ArrayBuffer; blobs: ArrayBuffer }, comments: Uint8Array | null = null) {
  const tail = comments ?? new Uint8Array()
  const out = new Uint8Array(8 + kdmState.snapshot.byteLength + kdmState.blobs.byteLength + tail.byteLength)
  new DataView(out.buffer).setBigUint64(0, BigInt(kdmState.snapshot.byteLength), true)
  out.set(new Uint8Array(kdmState.snapshot), 8)
  out.set(new Uint8Array(kdmState.blobs), 8 + kdmState.snapshot.byteLength)
  out.set(tail, 8 + kdmState.snapshot.byteLength + kdmState.blobs.byteLength)
  return out.buffer
}

/**
 * The stored KDM state in `bytes`, and the comments part at its end (`commentsLength` bytes; one
 * that does not check is left out, with a warning); `null` when the body does not read.
 */
export function unpackKdmState(bytes: ArrayBuffer, fileStamp: string, commentsLength = 0): KdmStateAndComments | null {
  if (bytes.byteLength < 8) return null
  const length = Number(new DataView(bytes).getBigUint64(0, true))
  if (length > bytes.byteLength - 8 || commentsLength > bytes.byteLength - 8 - length) return null
  const end = bytes.byteLength - commentsLength
  const kdmState = { snapshot: bytes.slice(8, 8 + length), blobs: bytes.slice(8 + length, end), fileStamp }
  if (!commentsLength) return kdmState
  let comments: KdmStateAndComments['comments'] = null
  try {
    comments = parseKitionComments(JSON.parse(new TextDecoder().decode(bytes.slice(end))))
  } catch {
    comments = null
  }
  if (!comments) console.warn('[gateway] the stored comments part does not read; it is left out')
  return { ...kdmState, comments }
}

/**
 * The comments part at the end of a KDM state body (`length` bytes), parsed as JSON but not checked;
 * a part that is not JSON, or longer than the body, is a value that does not check.
 */
function partAtEnd(bytes: ArrayBuffer, length: number): unknown {
  if (length > bytes.byteLength) return { unreadable: 'the comments part is longer than the body' }
  try {
    return JSON.parse(new TextDecoder().decode(bytes.slice(bytes.byteLength - length)))
  } catch {
    return { unreadable: 'the comments part is not JSON' }
  }
}

/** A view state as the gateway keeps it: its JSON's length (8 bytes, little-endian), the JSON, the bytes. */
/** `bytes` as base64: how a KDM state's version travels (`Kition-Kdm-State-Version`). */
export function base64(bytes: ArrayBuffer) {
  let text = ''
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte)
  return btoa(text)
}

export function packViewState(value: KitViewState) {
  const json = new TextEncoder().encode(JSON.stringify(value.state))
  const bytes = value.bytes ? new Uint8Array(value.bytes) : new Uint8Array(0)
  const out = new Uint8Array(8 + json.byteLength + bytes.byteLength)
  new DataView(out.buffer).setBigUint64(0, BigInt(json.byteLength), true)
  out.set(json, 8)
  out.set(bytes, 8 + json.byteLength)
  return out.buffer
}

/** A kept view state; `{ state: null }` for a damaged one. */
export function unpackViewState(packed: ArrayBuffer): KitViewState {
  if (packed.byteLength < 8) return { state: null }
  const length = Number(new DataView(packed).getBigUint64(0, true))
  if (length > packed.byteLength - 8) return { state: null }
  let state: unknown
  try {
    state = JSON.parse(new TextDecoder().decode(new Uint8Array(packed, 8, length)))
  } catch {
    return { state: null }
  }
  if (!state || typeof state !== 'object' || Array.isArray(state)) return { state: null }
  const bytes = packed.slice(8 + length)
  return bytes.byteLength ? { state: state as Record<string, unknown>, bytes } : { state: state as Record<string, unknown> }
}

/**
 * What an editor holds of its document: the file's version it read or wrote (`version`), and the
 * document data's version it last read or committed (`data`; `null`: none was stored; absent: not
 * read yet). `unread` says why its last read of the stored data failed: until a read succeeds, no
 * write goes over the data (document-data D5).
 */
export type Held = { version: string | null; data?: string | null; unread?: string }

/** The largest `Kition-Comments-Length` a read takes: the comments part's own limit. */
const COMMENTS_LENGTH_LIMIT = COMMENTS_PART_LIMIT

/**
 * A read's `Kition-Comments-Length`: 0 when absent; `null` when it is not a whole number of bytes
 * within the part's limit (then the answer does not read).
 */
export function commentsLength(header: string | null): number | null {
  if (header === null) return 0
  if (!/^\d{1,8}$/.test(header)) return null
  const length = Number(header)
  return length <= COMMENTS_LENGTH_LIMIT ? length : null
}

/**
 * The host handlers for the kit `kit` editing `document`, read-only or not. `hooks.dataConflict`
 * hears each document-data commit the gateway refused as a conflict (the page tells the person
 * when the kit's editor does not).
 */
export function hostHandlers(gateway: Gateway, kit: string, document: string, readOnly: boolean, held: Held, hooks: { dataConflict?: () => void } = {}): Pick<KitHostHandlers, 'read' | 'stamp' | 'write' | 'kdmStateRead' | 'kdmStateWrite' | 'viewState' | 'fonts'> {
  const own = (wanted: string) => {
    const path = cleanPath(wanted)
    if (path !== document) throw new Error(`${wanted} is not this editor's document`)
    return path
  }
  /**
   * Before a write no read of this editor came before: the version of the stored data when the
   * store confirms there is none this editor could take in (`204`, which a read answers as `null`;
   * `null`: nothing at all is stored). Anything stored, or an answer that does not say, is stored
   * data this editor did not read: the write is refused and nothing is written over it (D5). A
   * version alone never permits a write.
   */
  const absentDataVersion = async (path: string) => {
    const response = await gateway.fetch(`api/v1/kits/kdm-state?${new URLSearchParams({ path, kit })}`)
    if (response.status === 204) return response.headers.get('kition-data-version')
    if (!response.ok) await read(response)
    throw unreadableDocumentData(`the stored document data of ${path} was not read by its editor: nothing is written over it`)
  }
  /** A failed read is remembered, so no later write goes over the data it did not read. */
  const remembered = async <T,>(work: () => Promise<T>) => {
    try {
      const answer = await work()
      delete held.unread
      return answer
    } catch (error) {
      held.data = undefined
      held.unread = error instanceof Error ? error.message : String(error)
      throw error
    }
  }
  return {
    read: async ({ path: wanted, offset, length }) => {
      const path = readable(wanted, document)
      const file = await readFile(gateway, path, offset !== undefined || length !== undefined ? { offset: offset ?? 0, length } : undefined)
      if (!file) throw new Error(`${path} is not in the workspace`)
      // The editor (re)read its document: a save is over this version from now on.
      if (path === document && offset === undefined && length === undefined) held.version = file.stamp
      return { bytes: file.bytes, version: file.stamp ?? '', size: file.size }
    },
    stamp: async ({ path: wanted }) => ({ version: await stampFile(gateway, readable(wanted, document)) }),
    write: async ({ path: wanted, bytes, mode, expected, protects }) => {
      if (mode === 'save') {
        if (readOnly) throw new Error(`${document} is open read-only`)
        const path = own(wanted)
        try {
          // Over no version, with no file there: the person kept the edits of a file that was moved or
          // deleted (`keepMine`). It is made anew, and replaces none that came there meanwhile.
          const anew = expected === null && (await stampFile(gateway, path)) === null
          const version = await writeFile(gateway, path, bytes, anew ? null : { document: path, expected: expected ?? held.version, protects })
          held.version = version
          return { path, version }
        } catch (error) {
          if (error instanceof GatewayError && error.reason === 'file_conflict') throw new KitRpcError(-32000, `${path} changed since it was opened: reload it, or save it under another name`, { reason: 'conflict' })
          throw error
        }
      }
      const checked = cleanPath(wanted)
      if (!checked || checked.split('/').some((part) => part.startsWith('.'))) throw new Error(`${wanted} is outside the workspace`)
      const path = await unusedPath(gateway, checked)
      return { path, version: await writeFile(gateway, path, bytes, null) }
    },
    // The answer is checked as the kit checks it (`checkStoredDocumentData`): a body or a part that
    // does not check is stored data that cannot be read, never "none" (D5); a comments part that
    // checks on its own still goes with the failure (D19). The data version a write goes over is
    // taken only from an answer that checks.
    kdmStateRead: async ({ path: wanted }) => {
      const path = own(wanted)
      return remembered(async () => {
        const response = await gateway.fetch(`api/v1/kits/kdm-state?${new URLSearchParams({ path, kit })}`)
        if (response.status !== 204 && !response.ok) {
          try {
            await read(response)
          } catch (error) {
            if (error instanceof GatewayError && error.reason === DOCUMENT_DATA_UNREADABLE) {
              const part = (error.data as { comments?: unknown } | undefined)?.comments
              throw unreadableDocumentData(error.message, part == null ? null : parseKitionComments(part))
            }
            throw error
          }
        }
        const version = response.headers.get('kition-data-version')
        if (response.status === 204) {
          held.data = version
          return null
        }
        const body = await response.arrayBuffer()
        const state = response.headers.get('kition-kdm-state')
        // The part's length: a whole number of bytes the body holds after its frame's length field.
        const length = commentsLength(response.headers.get('kition-comments-length'))
        if (length === null || length > body.byteLength - 8) throw unreadableDocumentData(`the stored document data of ${path} cannot be read: its comments part's length does not fit the answer`)
        // A positive length is a part: one that is not JSON, or JSON that is no part (`null`), does not check.
        const advertised = length ? partAtEnd(body, length) : undefined
        const part = length ? { comments: advertised ?? { unreadable: 'the comments part is null' } } : {}
        // A KDM state that does not read, answered as its comments part alone: the read fails with the
        // part when it checks (D19), so the editor reconciles it and writes nothing (D5). No data
        // version is held for it: no write follows in this session.
        if (state === 'unreadable') {
          const comments = length ? parseKitionComments(advertised) : null
          throw unreadableDocumentData(`the stored KDM state of ${path} cannot be read${comments ? '; its comments part reads' : ''}`, comments)
        }
        // The comments part alone: the gateway keeps no KDM state of this kit for the file. Its
        // frame holds the part and nothing else (an empty snapshot, no blobs).
        const alone = state === 'none'
        if (alone && (body.byteLength < 8 || new DataView(body).getBigUint64(0, true) !== 0n || body.byteLength - 8 !== length)) {
          const comments = length ? parseKitionComments(advertised) : null
          throw unreadableDocumentData(`the stored comments part of ${path} cannot be read: its frame holds more than the part`, comments)
        }
        if (state !== null && !alone) throw unreadableDocumentData(`the stored document data of ${path} cannot be read: Kition-Kdm-State is ${state}`)
        const unpacked = alone ? null : unpackKdmState(body, response.headers.get('kition-file-stamp') ?? '', length)
        const answer = alone ? part : unpacked ? { snapshot: unpacked.snapshot, blobs: unpacked.blobs, fileStamp: unpacked.fileStamp, ...part } : { fileStamp: '', ...part }
        const checked = checkStoredDocumentData(answer)
        if (!checked.readable) throw unreadableDocumentData(`the stored document data of ${path} cannot be read: ${checked.problem}`, checked.comments)
        // A write goes over this version from now on.
        held.data = version
        return checked.answer
      })
    },
    // Also for a read-only document: a commenter's comments live in the KDM state alone, and the
    // gateway stores them as it stores a save's (UI-R7); it keeps no checkpoints to refuse.
    kdmStateWrite: async ({ path: wanted, snapshot, blobs, fileStamp, version, comments }) => {
      const path = own(wanted)
      // The comments part goes in the same request, so the gateway commits it with the KDM state:
      // `null` deletes the stored part (a length of 0), absent keeps it (no length).
      const part = comments ? new TextEncoder().encode(JSON.stringify(comments)) : comments === null ? new Uint8Array() : null
      // Over the data's version the editor last read or wrote. After a read that failed, nothing
      // (D5); before any read, only where the store confirms there is nothing to read.
      if (held.unread !== undefined) throw unreadableDocumentData(`the stored document data of ${path} was not read (${held.unread}): nothing is written over it`)
      if (held.data === undefined) held.data = await remembered(() => absentDataVersion(path))
      const expected = { 'Kition-Expected-Data-Version': held.data ?? 'none' }
      const response = await gateway.fetch(`api/v1/kits/kdm-state?${new URLSearchParams({ path, kit })}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Kition-File-Stamp': fileStamp,
          'Kition-Kdm-State-Version': base64(version),
          ...expected,
          ...(part ? { 'Kition-Comments-Length': String(part.byteLength) } : {}),
        },
        body: packKdmState({ snapshot, blobs }, part),
      })
      try {
        const written = await read<{ version?: unknown; warnings?: unknown } | null>(response)
        // The next write goes over the version this one committed. The version is opaque (the empty
        // string is one); `null` or none answered means nothing is stored, so the next names `none`.
        held.data = typeof written?.version === 'string' ? written.version : null
        // Committed, and a step after the commit failed (a checkpoint, a cleanup): the write
        // stands. `host/kdmStateWrite` has no member that carries warnings to the kit, so they are
        // logged here.
        const warnings = Array.isArray(written?.warnings) ? written.warnings.filter((warning): warning is string => typeof warning === 'string') : []
        if (warnings.length) console.warn(`[gateway] the document data of ${path} was kept, with warnings:`, warnings)
      } catch (error) {
        // Another editor committed since this one read: the editor's data conflict. Nothing is
        // merged here; the version stays the one read until the editor reads the data again.
        if (error instanceof GatewayError && error.reason === 'conflict') {
          hooks.dataConflict?.()
          throw new KitRpcError(-32000, `the document data of ${path} changed elsewhere since it was read`, { reason: 'conflict' })
        }
        throw error
      }
    },
    // The fonts of the gateway's machine, the same its headless kits are lent (`lend-fonts`, KHP A26).
    fonts: fontsOver((path, init) => gateway.fetch(`api/v1/${path}`, init)),
    // The person's, not the document's: kept for a read-only document too (UI-S4).
    viewState: {
      read: async ({ path: wanted }) => {
        const path = own(wanted)
        const response = await gateway.fetch(`api/v1/kits/view-state?${new URLSearchParams({ path, kit })}`)
        if (response.status === 204 || response.status === 404) return { state: null }
        if (!response.ok) await read(response)
        return unpackViewState(await response.arrayBuffer())
      },
      write: async ({ path: wanted, state, bytes }) => {
        const path = own(wanted)
        const query = new URLSearchParams({ path, kit })
        const response = await gateway.fetch(
          `api/v1/kits/view-state?${query}`,
          state === null ? { method: 'DELETE' } : { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: packViewState({ state, bytes }) },
        )
        try {
          await read(response)
        } catch (error) {
          if (error instanceof GatewayError && error.reason === 'too-large') throw new KitRpcError(-32000, error.message, { reason: 'too-large' })
          throw error
        }
      },
    },
  }
}
