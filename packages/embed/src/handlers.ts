/**
 * The Kit UI protocol's host calls (`host/*`) answered with the integrator's providers. The kit
 * sees one file, its document, under the file's name: it reads, stamps, and saves only that
 * (UI-H2); what it writes under another name (an export, a new file) becomes a new file through
 * `storage.create`; and it keeps its document data (the KDM state and the comments part, capability
 * `kdm-state`) only when the page gives `storage.documentData`.
 */
import { isOpenableUrl, KitRpcError, sanitizeFileName, type KitHostHandlers, type StoredKdmState } from '@kition/kit-host'
import { EmbedConflictError } from './errors'
import { lacksBlobs } from './blobs'
import { checkStoredDocumentData, KITION_COMMENTS_FORMAT, sha256Hex, unreadableDocumentData, type KitionComments } from '@kition/kit-ui-protocol'
import type { DocumentChange, DocumentDataStore, EmbedNotice, StorageProvider } from './types'

/**
 * The document once named: by the page, or by the storage's `info`. A new document made from a
 * template (EM35) has the `id` `''` until its first save gives it one.
 */
export type NamedFile = { id: string; name: string }

export type DocumentFiles = {
  file: NamedFile
  storage: StorageProvider
  /** Where the document's data is kept; `null`: the editor serves no `kdm-state` capability. */
  documentData: DocumentDataStore | null
  readOnly: boolean
  /**
   * Whether this person may only comment, on a file whose comments are in the comments part alone:
   * then the part is all that is committed, and the kept KDM state stays as it is. Absent: no.
   */
  commentsAlone?: () => Promise<boolean>
  /** Whether the person's right to change the document went while it was open: nothing of it is written from then on. */
  withdrawn?: () => boolean
  /** The file's version as the editor last read or wrote it, shared by every mount of the editor. */
  version: DocumentVersion
  onSaved: (version: string) => void
  onChanged: (change: DocumentChange) => void
  onNotify?: (notice: EmbedNotice) => void
  /** A save was refused: the file changed elsewhere since it was read. */
  onConflict?: (error: EmbedConflictError) => void
  /**
   * Whether the person just made a gesture in the kit (OP1, OP6). Default: the page's transient
   * user activation, which a click in the kit's frame gives its parent too; true where the browser
   * does not tell.
   */
  gesture?: () => boolean
  /**
   * The document's first save made it a file (EM35): `storage.create` answered its id, now in
   * `file`. Called after the save has answered the kit.
   */
  onCreated?: (file: NamedFile) => void
  /**
   * After the first save (`onCreated`), what became of the document data the kit hands to the new
   * file: `kept` when its `host/kdmStateWrite` was kept, or when it reported the document saved
   * (`changed` with `dirty: false`) with none refused; false when one was refused, until another
   * is kept. Called for each.
   */
  onHandedOver?: (kept: boolean) => void
}

const userActivation = () => (globalThis.navigator as (Navigator & { userActivation?: { isActive: boolean } }) | undefined)?.userActivation?.isActive ?? true

/** Whether the person did anything in the page or the kit since it opened; true where the browser does not tell. */
const userActed = () => (globalThis.navigator as (Navigator & { userActivation?: { hasBeenActive: boolean } }) | undefined)?.userActivation?.hasBeenActive ?? true

/**
 * The document's version as the editor knows it, shared by every mount of the editor. Saves go to
 * the storage one after another (`saving`), each over the version the one before it wrote, and
 * the bytes the last one wrote are kept (`written`), so the same bytes again are not written again.
 */
export type DocumentVersion = {
  current: string | null
  /** The save in progress; the next one waits for it. */
  saving?: Promise<unknown>
  /** The commit of the document data in progress. */
  committing?: Promise<unknown>
  /** What the last save wrote, and the version the storage answered for it. */
  written?: { version: string; bytes: Uint8Array } | null
  /** The bytes the file is known to hold: what the editor read, or the last save wrote. */
  known?: Uint8Array | null
  /**
   * The document data's version the editor last read or committed (`null`: none was kept), the
   * `expected` of its next commit; absent until the editor read it.
   */
  data?: string | null
  /** What is kept of that data: the file version of its KDM state (`null`: none is kept), and the file its comments part says it is of. */
  kept?: { state: string | null; file: KitionComments['file'] | null }
  /**
   * Why the kit's last read of the document data failed: until a read succeeds, no commit goes
   * over the data it did not read (document-data D5).
   */
  unread?: string
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.byteLength !== b.byteLength) return false
  for (let index = 0; index < a.byteLength; index += 1) if (a[index] !== b[index]) return false
  return true
}

/** A kit's path as the editor compares it: `/`-separated, without empty or `.` segments. */
export function normalizePath(path: string) {
  return path
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part && part !== '.')
    .join('/')
}

function refuse(reason: 'not-allowed' | 'conflict' | 'not-found' | 'no-gesture', message: string): never {
  throw new KitRpcError(-32000, message, { reason })
}

export function toArrayBuffer(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  // An ArrayBuffer of any realm (a page's own, or another window's) is one already.
  if (Object.prototype.toString.call(bytes) === '[object ArrayBuffer]') return bytes as ArrayBuffer
  return (bytes as Uint8Array).slice().buffer as ArrayBuffer
}

/** The file's version without its bytes: `storage.stamp`, else the version `storage.info` tells. */
export async function stampOf(storage: StorageProvider, fileId: string): Promise<string | null> {
  if (storage.stamp) return storage.stamp(fileId)
  if (storage.info) return (await storage.info(fileId))?.version ?? null
  throw new Error('the storage answers neither stamp nor info')
}

function storedKdmState(kdmState: StoredKdmState): StoredKdmState {
  return { snapshot: toArrayBuffer(kdmState.snapshot), blobs: toArrayBuffer(kdmState.blobs), fileStamp: kdmState.fileStamp }
}

/**
 * A stored KDM state as `host/kdmStateRead` answers it: its bytes as ArrayBuffers. Whatever the
 * store gave (any value that is not `null` or absent), the answer is a KDM state: its members are
 * passed on as given when they are not bytes, so one that is not a whole KDM state (`false`, `{}`,
 * a snapshot that is a number) does not check, and never reads as the comments part alone.
 */
function answerKdmState(kdmState: unknown): Record<string, unknown> {
  const record = (kdmState !== null && typeof kdmState === 'object' ? kdmState : {}) as Record<string, unknown>
  const bytes = (value: unknown) => (ArrayBuffer.isView(value) || Object.prototype.toString.call(value) === '[object ArrayBuffer]' ? toArrayBuffer(value as ArrayBuffer) : value)
  return { snapshot: bytes(record.snapshot), blobs: bytes(record.blobs), fileStamp: record.fileStamp }
}

export function createHandlers(files: DocumentFiles): KitHostHandlers {
  const { file, storage, documentData, version } = files
  // The names the kit knows its document by: the file's, and for a document made from a template
  // the name the kit gave it, kept after the first save named the file.
  const documentPaths = new Set([normalizePath(file.name)])
  const isDocument = (path: string) => documentPaths.has(normalizePath(path))
  const unsaved = () => file.id === ''
  // Whether the first save made the file here, and whether the document data handed to it was refused last.
  let made = false
  let refused = false
  const handedOver = (kept: boolean) => {
    refused = !kept
    if (made) files.onHandedOver?.(kept)
  }
  /** Asked right before each write of the document or its data. */
  const mayWrite = () => {
    if (files.withdrawn?.()) refuse('not-allowed', `${file.name} may no longer be changed by this person: nothing more of it is saved`)
  }
  const ownDocument = (path: string) => {
    if (!isDocument(path)) refuse('not-allowed', `${path} is not this editor's document`)
  }

  /** The name of a new file at the kit's `path`: its last part, as a file may be called. */
  const newName = (path: string) => sanitizeFileName(normalizePath(path).split('/').pop() || file.name)

  /** The first save of a new document made from a template (EM35): a new file through `storage.create`. */
  async function create(path: string, data: Uint8Array) {
    if (!storage.create) refuse('not-allowed', 'this page does not take new files')
    const name = newName(path)
    const created = await storage.create(name, data)
    file.id = created.fileId
    file.name = created.name ?? name
    documentPaths.add(normalizePath(path))
    documentPaths.add(normalizePath(file.name))
    version.current = created.version ?? (await stampOf(storage, file.id).catch(() => null))
    version.written = version.current ? { version: version.current, bytes: data } : null
    version.known = data
    files.onSaved(version.current ?? '')
    made = true
    queueMicrotask(() => files.onCreated?.(file))
    return { path: file.name, version: version.current ?? '' }
  }

  async function save(data: Uint8Array, expected: string | null | undefined) {
    const expectedVersion = expected === undefined ? version.current : expected
    const last = version.written
    // The bytes the last save wrote, over the version it wrote: nothing to write, as long as the
    // file is still that version. A file changed elsewhere since is written, and refused.
    if (last && expectedVersion === last.version && version.current === last.version && sameBytes(last.bytes, data)) {
      const stamp = await stampOf(storage, file.id).catch(() => null)
      if (stamp === last.version) {
        files.onSaved(last.version)
        return last.version
      }
    }
    mayWrite()
    let written: { version: string }
    try {
      written = await storage.write(file.id, data, { expectedVersion })
    } catch (error) {
      if (error instanceof EmbedConflictError) {
        files.onConflict?.(error)
        refuse('conflict', error.message)
      }
      throw error
    }
    version.current = written.version
    version.written = { version: written.version, bytes: data }
    version.known = data
    files.onSaved(written.version)
    return written.version
  }

  let lastChange: string | null = null
  const handlers: KitHostHandlers = {
    read: async ({ path, offset, length }) => {
      ownDocument(path)
      if (unsaved()) refuse('not-found', `${file.name} is not saved yet`)
      const read = await storage.read(file.id)
      version.current = read.version
      version.known = read.bytes instanceof Uint8Array ? read.bytes : new Uint8Array(read.bytes)
      const whole = toArrayBuffer(read.bytes)
      const start = offset ?? 0
      const bytes = offset != null || length != null ? whole.slice(start, length != null ? start + length : undefined) : whole
      return { bytes, version: read.version, size: whole.byteLength }
    },
    stamp: async ({ path }) => ({ version: isDocument(path) && !unsaved() ? await stampOf(storage, file.id) : null }),
    write: async ({ path, bytes, mode, expected }) => {
      const data = new Uint8Array(bytes)
      if (mode === 'save' && unsaved()) {
        // The kit saves its new document under the name it gave it (the template's, with the
        // document format's extension): the first save makes the file.
        const first = (version.saving ?? Promise.resolve()).then(() => (unsaved() ? create(path, data) : save(data, expected).then((saved) => ({ path: file.name, version: saved }))))
        version.saving = first.catch(() => undefined)
        return first
      }
      if (mode === 'save') {
        ownDocument(path)
        if (files.readOnly) refuse('not-allowed', `${file.name} is open read-only`)
        // One save at a time: a save made while another is being written (the page's
        // `editor.save()` while the kit saves) waits for it, then goes over the version it wrote
        // rather than the one both started from.
        const saved = (version.saving ?? Promise.resolve()).then(() => save(data, expected))
        version.saving = saved.catch(() => undefined)
        return { path: file.name, version: await saved }
      }
      // `export` and `create` only ever make new files (H5). Of a document open for reading only the
      // person makes one. Whether they did just now is not known: an export may take minutes.
      if (!storage.create) refuse('not-allowed', 'this page does not take new files')
      if (files.readOnly && !userActed()) refuse('no-gesture', `${file.name} is open read-only: a file of it is made when the person asks`)
      const name = newName(path)
      const created = await storage.create(name, data)
      return { path: created.name ?? name, version: created.version ?? '' }
    },
    // `changed` tells of a change of the document (dirty, revision, title, who): a kit's report
    // that repeats the last one (a selection, a scroll) is not passed on.
    changed: (state) => {
      const key = JSON.stringify(state)
      if (key === lastChange) return
      lastChange = key
      files.onChanged(state)
      if (!state.dirty && !refused) handedOver(true)
    },
    notify: ({ level, title, description, color }) => files.onNotify?.({ level, message: title, ...(description ? { description } : {}), ...(color ? { color } : {}) }),
  }
  // Opening (EM25): offered only for the callbacks the page has, and only from a gesture (OP1, OP6).
  const gesture = files.gesture ?? userActivation
  const { resolveLink, open, openUrl } = storage
  if (resolveLink && open) {
    handlers.open = async ({ link, view }) => {
      if (!gesture()) refuse('no-gesture', 'opening a linked file needs a person’s gesture in the kit')
      const target = await resolveLink(file.id, link)
      if (!target) refuse('not-found', `${link.path ?? link.name ?? link.fileId} is not a file this page opens`)
      return open(target.fileId, view)
    }
  }
  if (openUrl) {
    handlers.openUrl = async ({ url }) => {
      if (!isOpenableUrl(url)) refuse('not-allowed', 'only https:, http:, and mailto: addresses open')
      if (!gesture()) refuse('no-gesture', 'opening an address needs a person’s gesture in the kit')
      return openUrl(url)
    }
  }
  const viewStates = storage.viewState
  if (viewStates) {
    handlers.viewState = {
      read: async ({ path }) => {
        ownDocument(path)
        return viewStates.read(file.id)
      },
      write: async ({ path, ...value }) => {
        ownDocument(path)
        await viewStates.write(file.id, value.state !== null && value.bytes ? { state: value.state, bytes: toArrayBuffer(value.bytes) } : { state: value.state })
      },
    }
  }
  if (documentData) {
    /** A failed read is remembered, so no later commit goes over the data it did not read. */
    const remembered = async <T,>(work: () => Promise<T>) => {
      try {
        const answer = await work()
        delete version.unread
        return answer
      } catch (error) {
        version.data = undefined
        version.unread = error instanceof Error ? error.message : String(error)
        throw error
      }
    }
    handlers.kdmStateRead = async ({ path }) => {
      // A new document no file holds yet has no document data (TH8): nothing is asked of the store.
      // The kit may name it already as it will save it (a template's name with its document format).
      if (unsaved()) return null
      ownDocument(path)
      return remembered(async () => {
        // The stored KDM state whatever its stamp (UI-R1): the kit opens with it, and with the
        // comments part committed with it (UI-R8).
        const stored = await documentData.read(file.id, ['kdmState', 'comments'])
        // The answer is checked as the kit checks it (`checkStoredDocumentData`): stored data that
        // does not check, or a KDM state that lacks a blob it refers to (it cannot be read whole), is
        // data that cannot be read: the kit opens the file, commits nothing over it, and says so (D5).
        // A comments part that checks on its own still goes with the failure, for the kit to
        // reconcile (D19). The data version moves only for an answer that checks. Only a state that
        // is `null` or absent is no state: anything else the store gave is checked as one.
        const kdmState: unknown = stored.kdmState ?? null
        const comments = stored.comments === undefined ? null : stored.comments
        const answer = kdmState !== null ? { ...answerKdmState(kdmState), comments } : comments === null ? null : { comments }
        const checked = checkStoredDocumentData(answer)
        if (!checked.readable) throw unreadableDocumentData(`the stored document data of ${file.name} cannot be read: ${checked.problem}`, checked.comments)
        if (kdmState !== null && lacksBlobs(kdmState as object)) {
          const part = checked.answer && 'comments' in checked.answer ? (checked.answer.comments ?? null) : null
          throw unreadableDocumentData(`the stored KDM state of ${file.name} lacks blobs the blob store does not have`, part)
        }
        version.data = stored.version ?? null
        version.kept = { state: kdmState !== null ? (kdmState as StoredKdmState).fileStamp : null, file: checked.answer?.comments?.file ?? null }
        // The comments part alone (no KDM state kept yet): the kit opens the file and brings the part
        // in, so its next commit keeps these comments rather than deleting them.
        return checked.answer
      })
    }
    /**
     * Before a commit no read of this editor came before (a new file's first save): the version of
     * the data when the store confirms none is kept that the editor could have read; anything kept
     * is data it did not read, and the commit is refused. A version alone never permits one.
     */
    const absentVersion = async () => {
      const stored = await documentData.read(file.id, ['kdmState', 'comments'])
      if (stored.kdmState != null || stored.comments != null) throw unreadableDocumentData(`the stored document data of ${file.name} was not read by its editor: nothing is committed over it`)
      return stored.version ?? null
    }
    handlers.kdmStateWrite = async ({ path, comments, ...kdmState }) => {
      // Before the first save there is no file to keep it for (TH8). The save's own write, which
      // comes right after `host/write` made the file, commits the comments written meanwhile (and
      // the KDM state) for the new file id, before the editor opens the saved file again.
      if (unsaved()) refuse('not-allowed', `${file.name} is not saved yet: its comments and history are kept once it is`)
      ownDocument(path)
      const commit = commitData(comments, kdmState)
      version.committing = commit.then(() => handedOver(true), () => handedOver(false))
      await commit
    }
    /** The comments part of a person who may only comment, which is all that is committed for them. */
    const commentsOnly = async (comments: KitionComments | null | undefined): Promise<KitionComments | null> => {
      // Nothing would be kept of what they wrote, and the kit is not to say that it was.
      if (comments === undefined) throw new Error(`the editor gave no comments of ${file.name} to keep`)
      if (comments) return comments
      // The last comment is gone. The KDM state that stays, or the file, may hold it still: a part without threads says that none is left.
      const of = version.kept?.file ?? { sha256: await sha256Hex(new Uint8Array(toArrayBuffer((await storage.read(file.id)).bytes))) }
      return { format: KITION_COMMENTS_FORMAT, role: 'home', file: of, threads: [] }
    }
    const commitData = async (comments: KitionComments | null | undefined, kdmState: StoredKdmState) => {
      // Over the data's version the editor last read (KitEmbed R3). A commit over another editor's
      // (two people commenting at once) is refused (`conflict`) and the page hears it: the editor
      // reads the data again (`host/kdmStateRead`, which moves this version on) and saves once more.
      // Nothing is merged here: the version stays the one read, so no commit goes over data the
      // editor has not seen.
      // After a read that failed, nothing (D5); before any read, only over data confirmed absent, asked
      // again by the next commit when the store did not say.
      if (version.unread !== undefined) throw unreadableDocumentData(`the stored document data of ${file.name} was not read (${version.unread}): nothing is committed over it`)
      const expected = version.data !== undefined ? version.data : await absentVersion()
      const alone = (await files.commentsAlone?.()) === true
      // A part the kit did not make (`comments` absent) is left out of the commit: the kept one stays.
      const parts = alone ? { comments: await commentsOnly(comments) } : { kdmState: storedKdmState(kdmState), ...(comments !== undefined ? { comments } : {}) }
      // A KDM state that is kept stays of the file it was made of: said to be of a newer one, its
      // older text would open over the file's.
      const state = alone ? (version.kept?.state ?? null) : kdmState.fileStamp
      mayWrite()
      try {
        version.data = (await documentData.commit(file.id, parts, { fileVersion: state ?? kdmState.fileStamp, expected })).version
        version.kept = { state, file: parts.comments === undefined ? (version.kept?.file ?? null) : (parts.comments?.file ?? null) }
      } catch (error) {
        if (error instanceof EmbedConflictError) {
          files.onConflict?.(error)
          refuse('conflict', `the document data of ${file.name} changed elsewhere since it was read`)
        }
        throw error
      }
    }
  }
  return handlers
}
