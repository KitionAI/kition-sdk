/**
 * A kit's attachments in the host's asset store (Kit UI protocol section 7k, `asset.put` and
 * `asset.get`): the document refers to an attachment as `kition-asset:<sha256>` and never holds
 * its bytes. On the person's machine the host keeps them in the workspace (`.kition/objects/`), on
 * Kition One in its object store; a copy sent to someone else is packed with them. Reading needs
 * only `asset.get` (a read-only host may offer it alone, UI-V4); keeping new bytes needs both
 * services, so the reference can be read back. Without the services it needs, a call answers
 * `null` and stores or reads nothing; a kit that gets `null` from `putAsset` refuses the insert and
 * says why, and never writes the bytes into the document instead (kit-assets K4). Nothing is kept
 * for an encrypted document, whose attachment anybody could read there (document data D21).
 */
import { assetRefOf, type AssetRef } from '@kition/kdm'
import { assetHashOf, assetRef } from '@kition/kit-ui-protocol'
import type { HostConnection } from './host'

export { ASSET_REF_PREFIX, assetHashOf, assetRef } from '@kition/kit-ui-protocol'

type Assets = Pick<HostConnection, 'hasService' | 'service'>

/** The hosts whose open document is encrypted. */
const encrypted = new WeakSet<object>()

/** Says whether the document open in `host` is encrypted (`useKitSession`). */
export function markEncrypted(host: object, is: boolean) {
  if (is) encrypted.add(host)
  else encrypted.delete(host)
}

/** Whether the host keeps attachments for the kit: it takes new ones and gives them back. */
export function hostKeepsAssets(host: Assets) {
  return Boolean(!encrypted.has(host) && host.hasService?.('asset.put') && host.hasService?.('asset.get'))
}

/**
 * Keeps `bytes` in the host's store; answers its reference, or `null` when the host does not keep
 * attachments (`hostKeepsAssets`): a reference the same host cannot give back (`asset.put` without
 * `asset.get`) is not kept (kit-assets K4).
 */
export async function putAsset(host: Assets, bytes: ArrayBuffer | Uint8Array, mime: string, name?: string): Promise<string | null> {
  if (!hostKeepsAssets(host)) return null
  const buffer = bytes instanceof Uint8Array ? bytes.slice().buffer : bytes.slice(0)
  const { hash } = await host.service('asset.put', { bytes: buffer as ArrayBuffer, mime, ...(name ? { name } : {}) })
  return assetRef(hash)
}

/**
 * Keeps `bytes` in the host's store; answers the asset reference a `blob` field or a stored value
 * holds (`KitModel` M30: `{ asset, mime, name?, size }`), or `null` when the host keeps none.
 */
export async function putAssetRef(host: Assets, bytes: ArrayBuffer | Uint8Array, mime: string, name?: string): Promise<AssetRef | null> {
  const ref = await putAsset(host, bytes, mime, name)
  const hash = ref === null ? null : assetHashOf(ref)
  return hash === null ? null : assetRefOf(hash, mime, name, bytes.byteLength)
}

type Asset = { bytes: ArrayBuffer; mime: string }

/** The bytes of the files read last that a page keeps for one host, all together. */
const KEPT_BYTES = 32 * 1024 * 1024

/** A host's reads under way, and the files read last, the oldest first. */
type Reads = { running: Map<string, Promise<Asset | null>>; kept: Map<string, { asset: Asset; size: number }> }
const reads = new WeakMap<object, Reads>()

/** Keeps `asset` as the last one read, and lets go of the oldest beyond `KEPT_BYTES`; one larger than that is not kept. */
function keepRead(kept: Reads['kept'], hash: string, asset: Asset) {
  const size = asset.bytes.byteLength
  kept.delete(hash)
  if (size > KEPT_BYTES) return
  kept.set(hash, { asset, size })
  let total = 0
  for (const one of kept.values()) total += one.size
  for (const [oldest, one] of kept) {
    if (total <= KEPT_BYTES) break
    kept.delete(oldest)
    total -= one.size
  }
}

/**
 * The bytes of the asset `ref` names (`kition-asset:<hash>`); `null` when unknown or the host
 * offers no `asset.get`. Calls for one asset share the read that is under way. A small file (a
 * picture the canvas and the engine both ask for) is answered from memory while it is among those
 * read last, 32 MiB in all; a large one is the caller's alone and read again when asked for again.
 */
export function getAsset(host: Assets, ref: string): Promise<Asset | null> {
  const hash = assetHashOf(ref)
  if (!hash || !host.hasService?.('asset.get')) return Promise.resolve(null)
  let of = reads.get(host)
  if (!of) reads.set(host, (of = { running: new Map(), kept: new Map() }))
  const { running, kept } = of
  const found = kept.get(hash)
  // One whose bytes a caller has given away since (transferred to a worker) is read again.
  if (found && found.asset.bytes.byteLength === found.size) {
    keepRead(kept, hash, found.asset)
    return Promise.resolve(found.asset)
  }
  let read = running.get(hash)
  if (!read) {
    // A miss is not kept: it may be found later (a copy unpacked meanwhile).
    read = host.service('asset.get', { hash }).then(({ asset }) => asset, () => null).then((asset) => {
      running.delete(hash)
      if (asset) keepRead(kept, hash, asset)
      return asset
    })
    running.set(hash, read)
  }
  return read
}

const urls = new Map<string, Promise<string | null>>()

/** An address an `<img>` or `<video>` loads the asset from (a `blob:` URL kept for the page). */
export function assetUrl(host: Assets, ref: string): Promise<string | null> {
  const hash = assetHashOf(ref)
  if (!hash) return Promise.resolve(null)
  let url = urls.get(hash)
  if (!url) {
    url = getAsset(host, ref).then((asset) => (asset ? URL.createObjectURL(new Blob([asset.bytes], { type: asset.mime })) : null))
    urls.set(hash, url)
    void url.then((found) => {
      if (!found) urls.delete(hash)
    })
  }
  return url
}
