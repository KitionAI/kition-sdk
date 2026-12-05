/**
 * Asset references (`KitModel` M30): a document names bytes the host keeps (a picture, a clip,
 * a font, a kept package part) by the SHA-256 of the bytes, never holding them. Every kit stores
 * such a reference as one object, and a `blob` field holds one:
 * `{"asset":"kition-asset:<sha256>","mime":"image/png","name":"photo.png","size":48213}`.
 * The same rules as the kition-kdm crate's `asset` module.
 */

const PREFIX = 'kition-asset:'
const HASH = /^[0-9a-f]{64}$/

/** A stored reference to an asset: its address, its MIME type, and the file name and size when known. A kit may add members that describe the bytes. */
export interface AssetRef {
  /** `kition-asset:` and 64 lower-case hexadecimal characters. */
  asset: string
  mime: string
  name?: string
  size?: number
  [member: string]: unknown
}

/** Whether `value` is an asset reference as a `blob` field or a stored value holds one. */
export function isAssetRef(value: unknown): value is AssetRef {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const ref = value as Record<string, unknown>
  return (
    typeof ref.asset === 'string' &&
    ref.asset.startsWith(PREFIX) &&
    HASH.test(ref.asset.slice(PREFIX.length)) &&
    typeof ref.mime === 'string' &&
    ref.mime.length > 0 &&
    (ref.name === undefined || typeof ref.name === 'string') &&
    (ref.size === undefined || (typeof ref.size === 'number' && Number.isSafeInteger(ref.size) && ref.size >= 0))
  )
}

/** The reference to the asset `hash` (64 lower-case hexadecimal characters) of type `mime`, with its name and size when given. */
export function assetRefOf(hash: string, mime: string, name?: string, size?: number): AssetRef {
  return { asset: `${PREFIX}${hash}`, mime, ...(name === undefined ? {} : { name }), ...(size === undefined ? {} : { size }) }
}
