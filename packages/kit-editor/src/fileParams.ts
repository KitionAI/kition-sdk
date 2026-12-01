/**
 * Commands whose parameters name files (KHP A28: a parameter typed `file`, `kition_kit::files`) run
 * in the editor through the host (KitFiles 1.2): the editor asks the host's picker for each file
 * the person did not give, lends a file the command reads to the engine under its handle (E15),
 * and writes the files the command made (E16, `{ outputs }`) to the handles it was given, into the
 * folder it was given, or beside the document. The engine never sees a path.
 */
import type { KitFileStat } from '@kition/kit-ui-protocol'
import type { KitFilesClient } from './files'
import type { KitCommand } from './engine/kitModule'

/** One parameter of a command that names a file or a folder, as its schema types it. */
export type KitFileParam = {
  name: string
  /** What the command does with it (A28): reads it, replaces it, or writes a new file. */
  access: 'read' | 'write' | 'create'
  /** Extensions without the dot; empty for any. */
  accept: string[]
  folder: boolean
  /** An array of files (several to read). */
  many: boolean
  required: boolean
  description?: string
}

type Node = { type?: string; access?: unknown; accept?: unknown; kind?: unknown; required?: boolean; items?: Node; description?: string }

const fileNode = (node: Node | undefined) => node?.type === 'file'

/** Whether a schema node is a typed file, or an array of them. */
export function isFileNode(node: unknown) {
  const value = node as Node | undefined
  return fileNode(value) || (value?.type === 'array' && fileNode(value.items))
}

/** The parameters of `command` typed `file` (or arrays of them), in the schema's order. */
export function fileParams(command: KitCommand): KitFileParam[] {
  const out: KitFileParam[] = []
  for (const [name, raw] of Object.entries((command.schema ?? {}) as Record<string, Node>)) {
    const many = raw?.type === 'array' && fileNode(raw.items)
    const node: Node | undefined = many ? raw.items : raw
    if (!node || !fileNode(node)) continue
    const access = node.access === 'write' || node.access === 'create' ? node.access : 'read'
    const accept = Array.isArray(node.accept) ? node.accept.filter((item): item is string => typeof item === 'string').map((item) => item.replace(/^\./, '').toLowerCase()) : []
    out.push({ name, access, accept, folder: node.kind === 'folder', many, required: raw.required === true, ...(raw.description ? { description: raw.description } : {}) })
  }
  return out
}

/** A file or files the person chose for a parameter: the handles to send, and their names to show. */
export type KitChosenFile = { value: string | string[]; label: string; stats: KitFileStat[] }

/**
 * Asks the host's picker for `param` (send it from a gesture): files to read, a folder, or where to
 * save. Null when the person cancelled.
 */
export async function pickFileParam(files: KitFilesClient, param: KitFileParam, purpose: string, suggestedName?: string): Promise<KitChosenFile | null> {
  const mode = param.folder ? 'folder' : param.access === 'read' ? 'open' : 'save'
  const name = suggestedName ?? (param.accept[0] ? `Untitled.${param.accept[0]}` : undefined)
  const stats = await files.pick({ purpose, mode, accept: param.accept, ...(mode === 'open' && param.many ? { multiple: true } : {}), ...(mode === 'save' && name ? { suggestedName: name } : {}) })
  if (!stats.length) return null
  return { value: param.many ? stats.map((stat) => stat.handle) : stats[0]!.handle, label: stats.map((stat) => stat.name).join(', '), stats }
}

/** What the runner needs of the engine: lending a granted file's bytes, and taking an output's. */
export type KitFileEngine = {
  lendHandle(handle: string, bytes: ArrayBuffer | null): Promise<void>
  takeOutput(id: string, max?: number): Promise<Uint8Array>
}

const handlesOf = (value: unknown): string[] => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])

/** The outputs a command's answer lists (E16), or none. */
export function outputsOf(result: string | null): Array<{ id: string; suggestedName: string; mime?: string }> {
  if (!result) return []
  try {
    const outputs = (JSON.parse(result) as { outputs?: unknown }).outputs
    if (!Array.isArray(outputs)) return []
    return outputs.filter((item): item is { id: string; suggestedName: string; mime?: string } => !!item && typeof item.id === 'string' && typeof item.suggestedName === 'string')
  } catch {
    return []
  }
}

/**
 * Runs a command whose `params` name granted files: lends the files it reads to the engine first
 * (E15) and takes them back after, then writes the files it made (E16) to the `create` and `write`
 * handles it was given, in order, the rest into the folder it was given or beside the document.
 * Answers the command's answer; `written` hears the files written.
 */
export async function runWithFiles(
  engine: KitFileEngine,
  files: KitFilesClient,
  params: KitFileParam[],
  values: Record<string, unknown>,
  run: () => Promise<string | null>,
  written?: (stats: KitFileStat[]) => void,
): Promise<string | null> {
  const lent: string[] = []
  try {
    for (const param of params) {
      if (param.access !== 'read' || param.folder) continue
      for (const handle of handlesOf(values[param.name])) {
        const { bytes } = await files.readAll(handle).catch((error: unknown) => {
          throw new Error(
            `the file parameter \`${param.name}\` names "${handle}", which this host does not grant as a file handle (${error instanceof Error ? error.message : String(error)}): ` +
              'choose files through host.kitFiles.pick (or let the editor ask: run the command without the parameter), not a workspace path from host.pick',
          )
        })
        await engine.lendHandle(handle, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
        lent.push(handle)
      }
    }
    const result = await run()
    const outputs = outputsOf(result)
    if (outputs.length) {
      const targets: Record<string, string> = {}
      const named = params.filter((param) => !param.folder && param.access !== 'read').flatMap((param) => handlesOf(values[param.name]))
      outputs.forEach((output, index) => {
        if (named[index]) targets[output.id] = named[index]!
      })
      const folder = params.filter((param) => param.folder).flatMap((param) => handlesOf(values[param.name]))[0]
      const stats = await files.writeOutputs(outputs, (id) => engine.takeOutput(id), { targets, ...(folder ? { folder } : {}) })
      written?.(stats)
    }
    return result
  } finally {
    for (const handle of lent) await engine.lendHandle(handle, null).catch(() => undefined)
  }
}
