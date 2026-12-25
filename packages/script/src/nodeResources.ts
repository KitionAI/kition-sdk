/**
 * The files a kit brings that not every document needs (its fonts), for an engine that runs in Node
 * (engine contract E9c, kition-sdk's docs/standards/kit-resources.md). The engine names a file by its
 * path; the package's `resources.lock.json` says which bytes that is; and the file is read under the
 * name of its content from the folder beside the package (`kition kit export` writes it) or from the
 * machine's (`kition resources fetch`). Nothing is downloaded here.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The members of an engine's document class (static) that take the files. */
export type ResourceClass = {
  addPackageResource?: (path: string, bytes: Uint8Array) => boolean
  packageResourcesToOpen?: (name: string, bytes: Uint8Array) => string
}

/** The members of an engine's document that name them. */
export type ResourceEngine = {
  execute: (command: string, params: string) => string
  modelBatch: (request: string) => string
  packageResources?: () => string
  commandFonts?: (command: string, params: string) => string
  resourcesCame?: () => void
}

type LockedFile = { path: string; sha256: string }

/** How often the engine is asked again after it was given files: a font it takes may need another. */
const ROUNDS = 8

/** The array an engine answers as JSON; empty when it answers none or cannot read what it was asked about. */
function listed(ask: () => string | undefined): unknown[] {
  try {
    const list: unknown = JSON.parse(ask() ?? '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

const paths = (list: unknown[]) => list.filter((path): path is string => typeof path === 'string')

export class NodeResources {
  private constructor(
    private readonly files: ReadonlyMap<string, LockedFile>,
    private readonly folders: readonly string[],
    private readonly kit: string,
    private readonly kitClass: ResourceClass,
  ) {}

  /**
   * Those of the package in `dir`, whose engine is `kitClass`; null for a kit that brings none. `folder`
   * is where they are instead of `../resources/` seen from the package.
   */
  static of(dir: string, kitId: string, kitClass: ResourceClass, folder = join(dir, '..', 'resources')): NodeResources | null {
    const file = join(dir, 'resources.lock.json')
    if (typeof kitClass.addPackageResource !== 'function' || !existsSync(file)) return null
    const lock = JSON.parse(readFileSync(file, 'utf8')) as { format?: unknown; files?: LockedFile[] }
    if (lock.format !== 1 || !Array.isArray(lock.files)) throw new Error(`${file} has the format ${String(lock.format)}, and this SDK reads 1`)
    const home = process.env.KITION_HOME || join(homedir(), '.kition')
    return new NodeResources(new Map(lock.files.map((locked) => [locked.path, locked])), [folder, join(home, 'resources')], kitId.replace(/^kit\./, ''), kitClass)
  }

  /** Gives the engine what it measures text with while it opens `bytes`; throws when that is not here. */
  beforeOpen(name: string, bytes: Uint8Array) {
    const missing = this.give(paths(listed(() => this.kitClass.packageResourcesToOpen?.(name, bytes))))
    if (missing.length) throw this.refusal(missing, `${name} was not opened`)
  }

  /** Has `engine` get what it needs from now on: before a command measures text, and after each change. */
  attach(engine: ResourceEngine) {
    const execute = engine.execute.bind(engine)
    const modelBatch = engine.modelBatch.bind(engine)
    engine.execute = (command, params) => this.around(engine, command, params, () => execute(command, params))
    engine.modelBatch = (request) => this.around(engine, 'model.batch', request, () => modelBatch(request))
    this.settle(engine)
  }

  private around(engine: ResourceEngine, command: string, params: string, run: () => string): string {
    const measures = listed(() => engine.commandFonts?.(command, params)).length > 0
    const missing = this.settle(engine)
    // What it measures or writes without them would stay wrong: it is made with them, or not at all.
    if (missing.length && (measures || command.startsWith('file.'))) throw this.refusal(missing, 'the document was not changed')
    try {
      return run()
    } finally {
      this.settle(engine)
    }
  }

  /** Gives the engine what its document needs until it needs nothing more; answers what is not here. */
  private settle(engine: ResourceEngine): string[] {
    let missing: string[] = []
    let came = false
    for (let round = 0; round < ROUNDS; round++) {
      const wanted = paths(listed(() => engine.packageResources?.()))
      missing = missing.filter((path) => wanted.includes(path))
      if (missing.length === wanted.length) break
      missing = this.give(wanted)
      came ||= missing.length < wanted.length
    }
    if (came) engine.resourcesCame?.()
    return missing
  }

  /** Gives the engine the files at `wanted` that are here; answers the others. One the kit does not list is empty: there is none. */
  private give(wanted: readonly string[]): string[] {
    return wanted.filter((path) => {
      const file = this.files.get(path)
      const bytes = file ? this.read(file) : new Uint8Array(0)
      if (bytes) this.kitClass.addPackageResource!(path, bytes)
      return !bytes
    })
  }

  private read({ path, sha256 }: LockedFile): Uint8Array | null {
    const name = `${path.slice(0, path.indexOf('/'))}/${sha256}.${path.slice(path.lastIndexOf('.') + 1)}`
    for (const folder of this.folders) {
      const file = join(folder, name)
      if (!existsSync(file)) continue
      const bytes = readFileSync(file)
      if (createHash('sha256').update(bytes).digest('hex') === sha256) return new Uint8Array(bytes)
    }
    return null
  }

  private refusal(missing: readonly string[], state: string): Error {
    return new Error(`${state}: it needs files of the kit that are not on this machine. Get them with: kition resources fetch ${this.kit}. Missing: ${missing.join(', ')}`)
  }
}
