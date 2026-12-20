/**
 * A kit's attachments in the host's asset store (Kit UI protocol section 7k, `asset.put` and
 * `asset.get`): the document refers to an attachment as `kition-asset:<sha256>` and never holds
 * its bytes. On the person's machine the host keeps them in the workspace (`.kition/objects/`), on
 * Kition One in its object store; a copy sent to someone else is packed with them. Reading needs
 * only `asset.get` (a read-only host may offer it alone, UI-V4); keeping new bytes needs both
 * services, so the reference can be read back. Without the services it needs, a call answers
 * `null` and stores or reads nothing; a kit that gets `null` from `putAsset` refuses the insert and
 * says why, and never writes the bytes into the document instead (kit-assets K4).
 */
import { assetRefOf, type AssetRef } from '@kition/kdm'
import { assetHashOf, assetRef } from '@kition/kit-ui-protocol'
import type { HostConnection } from './host'

export { ASSET_REF_PREFIX, assetHashOf, assetRef } from '@kition/kit-ui-protocol'

type Assets = Pick<HostConnection, 'hasService' | 'service'>

/** Whether the host keeps attachments for the kit: it takes new ones and gives them back. */
export function hostKeepsAssets(host: Assets) {
  return Boolean(host.hasService?.('asset.put') && host.hasService?.('asset.get'))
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

const loaded = new WeakMap<object, Map<string, Promise<{ bytes: ArrayBuffer; mime: string } | null>>>()

/** The bytes of the asset `ref` names (`kition-asset:<hash>`), once per page; `null` when unknown or the host offers no `asset.get`. */
export function getAsset(host: Assets, ref: string): Promise<{ bytes: ArrayBuffer; mime: string } | null> {
  const hash = assetHashOf(ref)
  if (!hash || !host.hasService?.('asset.get')) return Promise.resolve(null)
  let cache = loaded.get(host)
  if (!cache) loaded.set(host, (cache = new Map()))
  let pending = cache.get(hash)
  if (!pending) {
    pending = host.service('asset.get', { hash }).then(({ asset }) => asset, () => null)
    cache.set(hash, pending)
    // A miss may be found later (a copy unpacked meanwhile): it is asked again next time.
    void pending.then((asset) => {
      if (!asset) cache.delete(hash)
    })
  }
  return pending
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
