/**
 * A document data store whose KDM state blobs live in the page's blob store (`StorageProvider.blob`,
 * `KitEmbed 1.1`) rather than inside each stored `kdmState`. A KDM state's `blobs` is a blob section
 * (`hash`, length, bytes, repeated; `@kition/sync`'s `blobSection.ts`): on `commit`, each blob goes
 * to the blob store once, and the stored KDM state keeps a section of the same hashes with no
 * bytes; on `read`, the bytes are filled in again from the blob store. A KDM state stored with its
 * blobs inside reads as it was. The comments part passes through as it is.
 *
 * A blob the blob store lacks, or answers with other bytes, is left out of the KDM state read, and
 * that KDM state is marked incomplete (`lacksBlobs`): it is stored data that cannot be read whole,
 * so the editor is not handed it as the document's (`host/kdmStateRead` fails), commits nothing over
 * it, and tells the person, as the workspace store does for a missing blob.
 */
import { decodeBlobSection, encodeBlobSection, type BlobEntry } from '@kition/sync'
import { toArrayBuffer } from './handlers'
import type { BlobStore, DocumentDataStore } from './types'

/** The SHA-256 of no bytes: the one blob a section may hold with no bytes of its own. */
const EMPTY_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const HASH = /^[0-9a-f]{64}$/

function hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Whether `data` hashes to `hash`; `true` where the page has no Web Crypto to check with. */
async function matches(hash: string, data: Uint8Array) {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return true
  return hex(await subtle.digest('SHA-256', data.slice().buffer as ArrayBuffer)) === hash
}

/** The KDM states read with a blob left out (the blob store lacks it or answers other bytes). */
const incomplete = new WeakSet<object>()

/** Whether `kdmState`, as read through `blobBackedDocumentData`, lacks a blob it refers to. */
export function lacksBlobs(kdmState: object) {
  return incomplete.has(kdmState)
}

export function blobBackedDocumentData(documentData: DocumentDataStore, blobs: BlobStore): DocumentDataStore {
  // The hashes written to the blob store by this editor, so each goes there once.
  const written = new Set<string>()
  return {
    read: async (fileId, parts) => {
      const read = await documentData.read(fileId, parts)
      const stored = read.kdmState
      if (!stored) return read
      const entries = decodeBlobSection(new Uint8Array(toArrayBuffer(stored.blobs)))
      if (!entries.some((entry) => !entry.data.length && entry.hash !== EMPTY_HASH)) return read
      const filled: BlobEntry[] = []
      let lacking = false
      for (const entry of entries) {
        if (entry.data.length || entry.hash === EMPTY_HASH) {
          filled.push(entry)
          continue
        }
        const found = await blobs.read(entry.hash)
        const data = found ? new Uint8Array(toArrayBuffer(found)) : null
        if (!data || !(await matches(entry.hash, data))) {
          console.warn(`[kition-embed] the blob store ${data ? 'answered other bytes for' : 'lacks'} blob ${entry.hash}`)
          lacking = true
          continue
        }
        written.add(entry.hash)
        filled.push({ hash: entry.hash, data })
      }
      const kdmState = { ...stored, blobs: toArrayBuffer(encodeBlobSection(filled)) }
      if (lacking) incomplete.add(kdmState)
      return { ...read, kdmState }
    },
    commit: async (fileId, parts, options) => {
      const kdmState = parts.kdmState
      if (!kdmState) return documentData.commit(fileId, parts, options)
      const entries = decodeBlobSection(new Uint8Array(toArrayBuffer(kdmState.blobs)))
      for (const entry of entries) {
        if (!entry.data.length || written.has(entry.hash) || !HASH.test(entry.hash)) continue
        await blobs.write(entry.hash, entry.data)
        written.add(entry.hash)
      }
      const references = entries.map((entry) => (HASH.test(entry.hash) ? { hash: entry.hash, data: new Uint8Array() } : entry))
      return documentData.commit(fileId, { ...parts, kdmState: { ...kdmState, blobs: toArrayBuffer(encodeBlobSection(references)) } }, options)
    },
  }
}
