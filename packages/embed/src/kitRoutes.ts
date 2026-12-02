/**
 * Which kit opens a file (`KitEmbed 1.9`, EM32): the first of the page's kit packages that lists
 * the file name's extension, as the embed server picks its kit (`KitRoute`).
 */
import { EmbedError } from './errors'
import type { EmbedKit, EmbedKitRoute } from './types'

/**
 * The file name's extension as the embed and the embed server compare it: lowercase, with its
 * dot (`Plan.MD` → `.md`); `''` for a name without one (`README`, `.bashrc`).
 */
export function fileExtension(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot).toLowerCase() : ''
}

/**
 * The first of `kits` that lists the extension of `fileName`, or `null` when none does: a page
 * asks before it mounts, and offers a download instead. Extensions are written with their dot
 * (`.docx`), as the embed server's `kits` are; one without it is refused.
 */
export function kitForFile(fileName: string, kits: readonly EmbedKitRoute[]): EmbedKitRoute | null {
  for (const kit of kits) {
    for (const extension of kit.extensions) {
      if (!/^\.[^./\\]+$/.test(extension)) throw new TypeError(`${kit.id} lists the extension ${JSON.stringify(extension)}: write extensions with their dot, as ".docx"`)
    }
  }
  const extension = fileExtension(fileName)
  if (!extension) return null
  return kits.find((kit) => kit.extensions.some((listed) => listed.toLowerCase() === extension)) ?? null
}

/** The kit `kitForFile` picks, as `mount` takes it; `EmbedError` `unsupported-file` when none opens the file. */
export function routeKit(fileName: string, kits: readonly EmbedKitRoute[]): EmbedKit {
  const kit = kitForFile(fileName, kits)
  if (!kit) {
    const extension = fileExtension(fileName)
    throw new EmbedError('unsupported-file', `no listed kit opens ${fileName}${extension ? ` (${extension})` : ''}`)
  }
  return { id: kit.id, url: kit.url, ...(kit.entry ? { entry: kit.entry } : {}), ...(kit.schema ? { schema: kit.schema } : {}) }
}
