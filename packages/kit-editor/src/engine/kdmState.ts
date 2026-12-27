/**
 * A document's KDM state kept by the host next to its file (the Kit UI protocol's `kdm-state`
 * capability), for files that cannot hold a KDM state themselves, such as PSD. The file stays the
 * document: the engine opens it with the stored KDM state and records a file that differs as one
 * `import` change (UI-R1); every failure here degrades to opening the file plainly, never to
 * losing or blocking it.
 *
 * A failure is never silent, though: for a file whose format has no place for comments (`.md`,
 * `.html`, `.dxf`) and for a commenter (UI-R7), the stored KDM state is the only copy of the comment
 * threads. A stored KDM state the host could not read (`kdmStateToOpen`'s `unreadable`) is therefore
 * not overwritten for the rest of that document session (the file still saves), so a retry or a
 * newer kit can still read it; and a KDM state the host could not store (`writeWithKdmState`'s
 * `unkept`) is reported. The editor tells the person of both (`useKitDocument`'s `dataProblem`).
 * A write the host refuses because the stored data changed elsewhere since it was read
 * (`isDataConflict`: another editor committed first) is never merged or forced: the editor reads
 * the data again and saves once more (`useKitDocument`'s `conflict`).
 */
import { checkStoredDocumentData, historyErrorReason, unreadableDocumentData, unreadableDocumentDataComments } from '@kition/kit-ui-protocol'
import type { KitCheckpoint, KitCheckpointRequest, KitHost, KitStoredComments, KitViewState } from './kitHost'
import type { KitModuleKdmState, KitSavedKdmState } from './kitModule'

/**
 * The stored KDM state to open `path` with: the host's, whatever the file's stamp (UI-R1). None
 * when nothing is stored: the file opens plainly, and the next save stores the KDM state the engine
 * makes. None too when the host failed to read what it stores, but then `unreadable` is called
 * (with the error, also logged): the file still opens plainly (UI-R1), and the caller must not
 * write a KDM state over the stored one in that session, since it may be the only copy of the
 * document's comments. A snapshot the engine cannot read counts as none (the worker opens the
 * file plainly then). `fileUnchanged` when `stamp`, the stamp of the file as read now, is the one
 * the KDM state was stored under: the file is as it was then, so the stored KDM state's comments are
 * the document's (a commenter's live there alone, UI-R7) and the engine keeps them. `comments` is the
 * comments part stored with it (UI-R8), which the engine reconciles into the document once it opened.
 * When the host keeps a comments part and no KDM state of this kit (another kit's state, or none,
 * #7), the part alone (`{ comments }`): the file opens plainly and the engine reconciles the part,
 * so the next save keeps those comments instead of deleting them. A read that failed but still gave
 * the comments part, checked (`unreadableDocumentData`), answers the part alone too, for the engine
 * to reconcile, while `unreadable` holds the stored data.
 */
export async function kdmStateToOpen(host: KitHost, path: string, stamp?: string | null, unreadable?: (error: unknown) => void): Promise<KitModuleKdmState | KitStoredComments | null> {
  if (!host.kdmStateRead) return null
  try {
    // Checked here too, whatever the host: stored data that does not check is not "none" (D5).
    const checked = checkStoredDocumentData(await host.kdmStateRead(path))
    if (!checked.readable) throw unreadableDocumentData(checked.problem, checked.comments)
    const stored = checked.answer
    if (!stored) return null
    if (!('snapshot' in stored)) return { comments: stored.comments }
    return { snapshot: stored.snapshot, blobs: stored.blobs, fileUnchanged: typeof stamp === 'string' && stored.fileStamp === stamp, comments: stored.comments ?? null }
  } catch (error) {
    console.warn('[kit] could not read the stored document KDM state; it is not overwritten in this session', error)
    unreadable?.(error)
    // A comments part that checks on its own is still reconciled into the document (D19).
    const comments = unreadableDocumentDataComments(error)
    return comments ? { comments } : null
  }
}

/** What a save stores beside the file: a checkpoint at the KDM state's version, the person's view state. */
export type SaveExtras = {
  /** Records a checkpoint with the KDM state write (capability `checkpoints`); without it, none is recorded. */
  checkpoint?: KitCheckpointRequest
  /** Hears the checkpoint recorded, or `null` when none was (no capability, no KDM state, refused). */
  recorded?: (checkpoint: KitCheckpoint | null) => void
  /** The file's bytes open only with a password and the file they replace may not: the host is told, and keeps no copy of that file (document data D21). */
  protects?: boolean
  /** The person's view state, written after the file (capability `view-state`); a failure is only logged. */
  viewState?: KitViewState | null
  /** Hears that the host failed to store the KDM state (the error is also logged); the file is saved all the same. */
  unkept?: (error: unknown) => void
  /** Hears that the host refused the KDM state because its stored data changed elsewhere (`isDataConflict`); `unkept` without it. */
  dataConflict?: (error: unknown) => void
  /** Hears that the host committed the KDM state. */
  kept?: () => void
}

/** Whether `error` is the host's refusal of a KDM state write over stored data that changed since it was read (reason `conflict`). */
export function isDataConflict(error: unknown) {
  return historyErrorReason(error) === 'conflict'
}

/**
 * Writes the file, then `kdmState` (taken with the file's bytes, with the version its snapshot
 * holds, and the comments part taken with it, stored in the same commit) under the stamp the write answered, or the file's stamp after it, with
 * `extras.checkpoint` recorded in the same KDM state write at that version (UI-R6): edits made while
 * the writes are pending are not in it. A
 * KDM state the host cannot store is left out: the file is saved, the failure goes to
 * `extras.unkept`, and the KDM state stored before (if any) is what opens next time.
 * Then the view state: a failed write never fails the save, and one the host does not answer holds
 * it for `VIEW_STATE_MS` at most. Answers the file's new stamp.
 */
export async function writeWithKdmState(host: KitHost, path: string, bytes: Uint8Array, kdmState: KitSavedKdmState | null, expected?: string | null, extras: SaveExtras = {}): Promise<string | null> {
  const written = await (extras.protects ? host.write(path, bytes, expected, true) : host.write(path, bytes, expected))
  const stamp = written || (await host.stamp(path).catch(() => null))
  let recorded: KitCheckpoint | null = null
  if (kdmState && stamp && host.kdmStateWrite) {
    try {
      const answer = await host.kdmStateWrite(path, { ...kdmState, fileStamp: stamp }, extras.checkpoint && host.checkpoints ? extras.checkpoint : undefined)
      recorded = (extras.checkpoint && answer) || null
      extras.kept?.()
    } catch (error) {
      console.warn('[kit] could not store the document KDM state', error)
      if (extras.dataConflict && isDataConflict(error)) extras.dataConflict(error)
      else extras.unkept?.(error)
    }
  }
  extras.recorded?.(recorded)
  if (extras.viewState !== undefined) await answeredIn(VIEW_STATE_MS, writeViewState(host, path, extras.viewState))
  return stamp
}

/** How long a save waits for the host to keep the view state. The file is written by then, and the next save waits for this one. */
export const VIEW_STATE_MS = 5000

/** Waits for `work`, `ms` at most: what it does afterwards nobody waits for. */
async function answeredIn(ms: number, work: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      console.warn(`[kit] the host has not kept the view state in ${ms} ms; the file is saved`)
      resolve()
    }, ms)
  })
  await Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/** The person's view state of `path` kept by the host; `null` without the capability, when none is kept, or on any failure. */
export async function readViewState(host: KitHost, path: string): Promise<KitViewState | null> {
  if (!host.viewState) return null
  try {
    const value = await host.viewState.read(path)
    return value.state === null ? null : value
  } catch (error) {
    console.warn('[kit] could not read the view state', error)
    return null
  }
}

/**
 * Keeps the person's view state of `path` with the host (`null` deletes it); does nothing without
 * the capability. Never throws: answers whether the host kept it.
 */
export async function writeViewState(host: KitHost, path: string, value: KitViewState | null): Promise<boolean> {
  if (!host.viewState) return false
  try {
    await host.viewState.write(path, value ?? { state: null })
    return true
  } catch (error) {
    console.warn('[kit] could not keep the view state', error)
    return false
  }
}

/** The host's checkpoints of `path`, newest first; `null` without the capability. Refusals reject (`historyErrorReason`). */
export async function listCheckpoints(host: KitHost, path: string, options?: { labelled?: boolean; before?: string; limit?: number }) {
  return host.checkpoints ? host.checkpoints.list(path, options) : null
}

/** Renames or redescribes one of the kit's own checkpoints; `null` without the capability. */
export async function updateCheckpoint(host: KitHost, path: string, id: string, fields: { label?: string; description?: string }) {
  return host.checkpoints ? host.checkpoints.update(path, id, fields) : null
}

/** Deletes one of the kit's own checkpoints; answers whether the host has checkpoints at all. */
export async function deleteCheckpoint(host: KitHost, path: string, id: string) {
  if (!host.checkpoints) return false
  await host.checkpoints.delete(path, id)
  return true
}

/** One checkpoint, the snapshot it keeps and that snapshot's blobs; `null` without the capability. */
export async function readCheckpoint(host: KitHost, path: string, id: string) {
  return host.checkpoints ? host.checkpoints.read(path, id) : null
}
