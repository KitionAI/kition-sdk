/**
 * The files a kit brings that not every document needs, the worker side (engine contract E9c): its
 * fonts, the recordings of its instruments. The engine lists the files of its package's `resources/`
 * folder it needs and has not got (`packageResources()`, `backgroundResources()`), by their paths
 * there, and the worker reads them and hands them over (`addPackageResource`). A document that needs
 * no Chinese so never loads a Chinese font, and is laid out as with every font loaded.
 */

/** Gives the engine one file of its package's `resources/` folder, empty when it cannot be read; answers whether it has something new. */
export type AddPackageResource = (path: string, bytes: Uint8Array) => boolean

/** Reads a file by its URL; null when it cannot be read. */
export type ReadResource = (url: string) => Promise<Uint8Array | null>

/** How often one file is read while reading it fails; the engine is then told to do without it. */
const TRIES = 3

const EMPTY = new Uint8Array(0)

async function fetchResource(url: string): Promise<Uint8Array | null> {
  try {
    const response = await fetch(url)
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null
  } catch {
    return null
  }
}

/** Whether `path` names a file below the folder: names between single slashes, none of them hidden or `..`. */
const isPath = (path: string) => !/[\\:]/.test(path) && path.split('/').every((name) => name !== '' && !name.startsWith('.'))

/** The files a document says it needs (`packageResources()` as JSON), checked: paths in the folder, nothing else. */
export function parseResources(json: unknown): string[] {
  let list: unknown
  try {
    list = typeof json === 'string' ? JSON.parse(json) : null
  } catch {
    return []
  }
  return Array.isArray(list) ? list.filter((path): path is string => typeof path === 'string' && isPath(path)) : []
}

export class PackageResources {
  /** How often reading each file failed. */
  private readonly failures = new Map<string, number>()

  /** `folder`: the URL of the package's `resources/` folder. */
  constructor(
    private readonly folder: URL,
    private readonly read: ReadResource = fetchResource,
  ) {}

  /**
   * Reads the files at `paths` at once and gives them to the engine in the order it listed them. One
   * that cannot be read is left for the next request, `TRIES` times in all. Answers how many the
   * engine took, and whether it was told anything new (it may then need another file).
   */
  async give(paths: readonly string[], add: AddPackageResource): Promise<{ added: number; settled: boolean }> {
    const read = await Promise.all(paths.map((path) => this.bytesOf(path)))
    let added = 0
    let settled = false
    paths.forEach((path, at) => {
      let bytes = read[at]
      if (!bytes) {
        const failed = (this.failures.get(path) ?? 0) + 1
        this.failures.set(path, failed)
        if (failed < TRIES) return
        bytes = EMPTY
      }
      settled = true
      try {
        if (add(path, bytes)) added++
      } catch {
        // A file the engine cannot take: it goes on with what it has.
      }
    })
    return { added, settled }
  }

  /**
   * Reads the file at `path` and gives it to the engine, unless it cannot be read: the engine is not
   * told so, and the file may be asked for again. Answers whether it was read, and whether the engine
   * then had something new.
   */
  async bring(path: string, add: AddPackageResource): Promise<{ read: boolean; added: boolean }> {
    const bytes = await this.bytesOf(path)
    if (!bytes) return { read: false, added: false }
    try {
      return { read: true, added: add(path, bytes) }
    } catch {
      return { read: true, added: false }
    }
  }

  private bytesOf(path: string): Promise<Uint8Array | null> {
    const url = new URL(path.split('/').map(encodeURIComponent).join('/'), this.folder).href
    return this.read(url).catch(() => null)
  }
}
