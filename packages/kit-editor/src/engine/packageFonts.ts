/**
 * The kit's own font files, the worker side (engine contract E9c): the engine lists the files of its
 * package's `fonts/` folder it needs and has not got (`packageFonts()`), and the worker reads them
 * from there and hands them over (`addPackageFont`). A document that needs no Chinese so never
 * loads a Chinese font, and is laid out as with every font loaded.
 */

/** Gives the engine one file of its package's `fonts/` folder, empty when it cannot be read; answers how many faces it added. */
export type AddPackageFont = (file: string, bytes: Uint8Array) => number

/** Reads a file by its URL; null when it cannot be read. */
export type ReadFont = (url: string) => Promise<Uint8Array | null>

/** How often one file is read while reading it fails; the engine is then told to do without it. */
const TRIES = 3

const EMPTY = new Uint8Array(0)

async function fetchFont(url: string): Promise<Uint8Array | null> {
  try {
    const response = await fetch(url)
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null
  } catch {
    return null
  }
}

/** The files a document says it needs (`packageFonts()` as JSON), checked: names in the folder, nothing else. */
export function parsePackageFonts(json: unknown): string[] {
  let list: unknown
  try {
    list = typeof json === 'string' ? JSON.parse(json) : null
  } catch {
    return []
  }
  return Array.isArray(list) ? list.filter((file): file is string => typeof file === 'string' && /^[^./\\][^/\\]*$/.test(file)) : []
}

export class PackageFonts {
  /** How often reading each file failed. */
  private readonly failures = new Map<string, number>()

  /** `folder`: the URL of the package's `fonts/` folder. */
  constructor(
    private readonly folder: string,
    private readonly read: ReadFont = fetchFont,
  ) {}

  /**
   * Reads `files` at once and gives them to the engine in the order it listed them. One that cannot
   * be read is left for the next request, `TRIES` times in all. Answers how many faces came in, and
   * whether the engine was told anything new (it may then need another file).
   */
  async give(files: readonly string[], add: AddPackageFont): Promise<{ added: number; settled: boolean }> {
    const folder = new URL(this.folder.endsWith('/') ? this.folder : `${this.folder}/`, globalThis.location?.href)
    const read = await Promise.all(files.map((file) => this.read(new URL(encodeURIComponent(file), folder).href).catch(() => null)))
    let added = 0
    let settled = false
    files.forEach((file, at) => {
      let bytes = read[at]
      if (!bytes) {
        const failed = (this.failures.get(file) ?? 0) + 1
        this.failures.set(file, failed)
        if (failed < TRIES) return
        bytes = EMPTY
      }
      settled = true
      try {
        added += add(file, bytes)
      } catch {
        // A file the engine cannot take: its text stays in the faces it has.
      }
    })
    return { added, settled }
  }
}
