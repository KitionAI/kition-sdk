/**
 * Where this page's host keeps the files the kits bring, once for every kit
 * (docs/standards/kit-resources.md): the URL of a folder of files by their kind and content, which the
 * host gives in `ui/initialize` (`resources`). Without one, a kit reads those of its own package.
 */
let folder: string | null = null

/** Takes what the host gave: a URL ending in `/`, of http(s) or the page's own scheme; anything else is no folder. */
export function shareResources(url: unknown) {
  folder = null
  if (typeof url !== 'string' || !url.endsWith('/')) return
  try {
    const { protocol } = new URL(url, globalThis.location?.href)
    if (protocol === 'http:' || protocol === 'https:' || protocol === globalThis.location?.protocol) folder = url
  } catch {
    // No URL: the kit reads its own package's.
  }
}

/** The folder the host gave, or null. */
export const sharedResources = () => folder
