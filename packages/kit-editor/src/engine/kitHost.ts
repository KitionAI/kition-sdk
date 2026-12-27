import type { KitCheckpoint, KitCheckpointRequest, KitionComments, KitViewState } from '@kition/kit-ui-protocol'
import type { KitFonts } from './kitEngine'

export type { KitCheckpoint, KitCheckpointRequest, KitionComments, KitViewState }

/**
 * A document's KDM state (snapshot and blobs), the stamp of the file it was saved with, and the
 * comments part stored with it in the same commit (`comments.json`, Kit UI protocol UI-R8). Read:
 * absent or `null` when there is none. Written: `null` deletes the stored part; absent leaves it as
 * it is (the save made no part, so it does not delete one it never read).
 */
export type KitStoredKdmState = { snapshot: ArrayBuffer; blobs: ArrayBuffer; fileStamp: string; comments?: KitionComments | null }

/**
 * The comments part the host keeps for a document that has no KDM state of this kit (none was
 * stored, or another kit's is): `host/kdmStateRead`'s `{ comments }`. The document opens from its
 * file and the engine reconciles the part into it.
 */
export type KitStoredComments = { comments: KitionComments }

/** A KDM state as a save writes it: the stored KDM state and `version`, the KDM state version its snapshot holds, taken with it (UI-R6). */
export type KitWrittenKdmState = KitStoredKdmState & { version: ArrayBuffer }

/** The host's checkpoints of a document (the Kit UI protocol's `checkpoints` capability, section 7m). */
export type KitCheckpoints = {
  list: (path: string, options?: { labelled?: boolean; before?: string; limit?: number }) => Promise<{ checkpoints: KitCheckpoint[]; more: boolean }>
  update: (path: string, id: string, fields: { label?: string; description?: string }) => Promise<KitCheckpoint>
  delete: (path: string, id: string) => Promise<void>
  /** One checkpoint, the snapshot it keeps, and the blobs that snapshot needs. */
  read: (path: string, id: string) => Promise<{ checkpoint: KitCheckpoint; blobs: ArrayBuffer; snapshot: ArrayBuffer }>
}

/** The person's view state of a document, kept by the host outside the document (the `view-state` capability, section 7n). */
export type KitViewStates = {
  read: (path: string) => Promise<KitViewState>
  write: (path: string, value: KitViewState) => Promise<void>
}

/**
 * How a kit editor reaches the file it edits. Kition reads workspace files
 * over its loopback API and writes them through `PUT /v1/kits/files`; another
 * host supplies its own. Version stamps (an `etag`, or time and size) let the
 * editor notice when something else, such as an agent, replaced the file.
 */
export type KitHost = {
  /** The file's bytes and the stamp of that version. */
  read: (path: string) => Promise<{ bytes: ArrayBuffer; stamp: string | null }>
  /** The stamp of the file's current version, or null when it cannot tell. */
  stamp: (path: string) => Promise<string | null>
  /**
   * Replaces the file with `bytes` only if `expected` still matches; answers the new stamp. The
   * bytes are given away: a host may transfer their buffer, so the caller does not read them again.
   * `protects`: they open only with a password and the file they replace may not, so a host that keeps
   * files as they were before Kition wrote over them does not keep that one (document data D21).
   */
  write: (path: string, bytes: Uint8Array, expected?: string | null, protects?: boolean) => Promise<string | null | void>
  /**
   * The document's KDM state as the host stored it at the last save (the Kit UI protocol's `kdm-state`
   * capability), whatever the file's stamp since; its comments part alone when no KDM state of this
   * kit is stored; or null. Absent: the host keeps no KDM states.
   */
  kdmStateRead?: (path: string) => Promise<KitStoredKdmState | KitStoredComments | null>
  /**
   * Stores the document's KDM state with the stamp of the file it belongs to, and its comments part
   * (`kdmState.comments`) in the same commit; with `checkpoint` (and
   * `checkpoints`) records a checkpoint keeping this snapshot, at `kdmState.version` (the version
   * the snapshot holds), in the same step and answers it.
   */
  kdmStateWrite?: (path: string, kdmState: KitWrittenKdmState, checkpoint?: KitCheckpointRequest) => Promise<KitCheckpoint | null | void>
  /** The host's checkpoints of the document. Absent: the host keeps none (the kit keeps versions for the session only). */
  checkpoints?: KitCheckpoints
  /** The person's view state of the document. Absent: the host keeps none (the kit keeps it for the session only). */
  viewState?: KitViewStates
  /**
   * Where the document at `path` may read the other files it names (lent files): an absolute
   * URL of the workspace root that serves ranged reads, and the document's folder in it. Absent:
   * documents read no other files.
   */
  lend?: (path: string) => { root: string; folder: string } | null
  /**
   * The fonts the host lends (the Kit UI protocol's `lend-fonts`, engine contract E9b): asked once
   * a document opened and after each change, for the families it uses. Absent: the host lends
   * none, and documents keep the kit's own fonts.
   */
  fonts?: KitFonts
}

/** A version stamp from HTTP headers: the validator, or the time and size. */
export function stampFromHeaders(headers: Headers) {
  return headers.get('etag') || [headers.get('last-modified'), headers.get('content-length')].filter(Boolean).join('|') || null
}
