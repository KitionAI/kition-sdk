/**
 * The files a kit brings, for its page's own use: the fonts its panels are written in and its canvas
 * measures with. They are the engine's files (docs/standards/kit-resources.md), read from the same
 * place, so a browser holds each once.
 */
import { kitResourceAddress, type KitModuleManifest } from './engine/kitModule'
import { sharedResources } from './engine/sharedResources'

/** The address of the file at `path` among those the kit brings; call it once the host is there (`connectHost`). */
export async function resourceAddress(manifest: KitModuleManifest, path: string): Promise<string> {
  const address = await kitResourceAddress(manifest, path, sharedResources())
  if (!address) throw new Error(`the kit's resources.lock.json does not list ${path}`)
  return address
}

/** A face of the page: the path of its file, and how CSS names it. */
export type PageFont = { path: string; fontFamily: string; descriptors?: FontFaceDescriptors }

/** How long to wait before a font that could not be read is asked for again: twice as long each time, to half a minute. */
const RETRY_MS = 1000
const RETRY_MAX_MS = 30_000

/** Waits before the next try: `ms`, or until the connection is back. */
function later(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const go = () => {
      clearTimeout(timer)
      window.removeEventListener('online', go)
      resolve()
    }
    const timer = setTimeout(go, ms)
    window.addEventListener('online', go)
  })
}

async function keepFont(manifest: KitModuleManifest, { path, fontFamily, descriptors }: PageFont) {
  for (let tries = 0; ; tries++) {
    try {
      const face = new FontFace(fontFamily, `url(${JSON.stringify(await resourceAddress(manifest, path))})`, descriptors)
      document.fonts.add(face)
      try {
        // Settles once a text on the page used the face: a font no text needs is never read.
        await face.loaded
        return
      } catch (error) {
        document.fonts.delete(face)
        throw error
      }
    } catch {
      // Until then the text is written in the next family its style names.
      await later(Math.min(RETRY_MS * 2 ** tries, RETRY_MAX_MS))
    }
  }
}

/** Gives the page its fonts, each read when a text first uses it, and again later when it could not be. Call it once the host is there. */
export function pageFonts(manifest: KitModuleManifest, fonts: readonly PageFont[]) {
  for (const font of fonts) void keepFont(manifest, font)
}
