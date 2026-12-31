/**
 * The person's side of headless drafts (Kit Harness Protocol (KHP) A12 to A15): an agent working through
 * `kition-kits-mcp` keeps its drafts in each file's document data (`.kition/data/<fileId>/drafts/`); a page's server lists
 * them, shows their comparison, and merges or discards one when the person says so, by running
 * `kition-kits-mcp drafts`. Never offer these to an agent: merging is the person's alone (A14).
 */
import { execFile } from 'node:child_process'
import { resolve } from 'node:path'

/** A draft as `drafts list` answers it. */
export type WorkspaceDraft = {
  /** The file's workspace path. */
  path: string
  kit: string
  /** `kdmState`: a fork of the file's KDM state; `file`: a copy of the file. Either can have an object comparison. */
  mode: 'kdmState' | 'file'
  /** In `file` mode: the kit's error that kept the draft from forking the file's KDM state. */
  kdmStateError?: string
  state: 'open' | 'ready'
  /** The version of the draft's content, as the agent's tools answer it (KHP A12): a SHA-256 over its content but for the `,"version":{…}` of a KDM header, and the comments beside it (`null`: it does not read). */
  version: string | null
  /** The file's SHA-256 when the draft forked. */
  baseSha256: string
  /** Unix milliseconds. */
  created: number
  updated: number
  /** The file changed since the draft forked: merging is refused unless `overwrite`. */
  stale: boolean
}

/** The same object id form receipts use: integer tool ids stay numbers. */
export type DraftObjectId = string | number

export type DraftPosition = { parent: DraftObjectId; field: string; index: number }

/** A JSON field value; long values use the receipt's `{ excerpt, length }` object. */
export type DraftValue = null | boolean | number | string | DraftValue[] | { [key: string]: DraftValue }

export type DraftObjectChange = {
  id: DraftObjectId
  type: string
  fields: string[]
  values?: Record<string, DraftValue>
  at?: DraftPosition
  edits?: Array<{ field: string; before: DraftValue; after: DraftValue; named?: string }>
}

/** The generic receipt change set a person reviews (A13), with bounded text values. */
export type DraftDiff = {
  created: DraftObjectChange[]
  changed: DraftObjectChange[]
  moved: Array<{ id: DraftObjectId; type: string; from: DraftPosition | null; to: DraftPosition | null }>
  deleted: DraftObjectChange[]
  texts: Array<{ id: DraftObjectId; field: string; before: string | { excerpt: string; length: number }; after: string | { excerpt: string; length: number } }>
  /** Ambiguous identities on reread, in the generic diff's string form. */
  renumbered?: string[]
  /** Omitted entries by list; nested counts aggregate across retained entries. Absent if complete. */
  truncated?: {
    created: number
    changed: number
    moved: number
    deleted: number
    texts?: number
    renumbered?: number
    fields?: number
    edits?: number
    members?: number
    values?: number
  }
}

/**
 * The versions a draft was compared with or a merge left: the file's SHA-256 (`null`: no file) and
 * the document data's version (`none`: nothing stored; `null`: it did not read).
 */
export type DraftVersions = { file: string | null; data: string | null }

/** What `drafts merge` answers. */
export type DraftMerge = {
  path: string
  merged: true
  sha256: string | null
  versions: DraftVersions
  /** What did not go as asked although the file was written, such as comments not stored. */
  warnings?: string[]
  /** The draft is still there (`warnings` says why). */
  draftKept?: true
}

/** What `drafts discard` answers; `discarded: false` with `warnings` when the draft could not be removed. */
export type DraftDiscard = { path: string; discarded: boolean; warnings?: string[] }

/** What `drafts compare` answers. */
export type DraftComparison = {
  path: string
  kit: string
  mode: 'kdmState' | 'file'
  state: 'open' | 'ready'
  /** The version of the content compared, as in {@link WorkspaceDraft}. */
  version: string | null
  stale: boolean
  /** What this comparison looked at: a merge with `overwrite` names them (`reviewed`). */
  versions: DraftVersions
  /** Bounded object comparison in either mode; `null` when unavailable (`diffUnavailable` says why). */
  diff: DraftDiff | null
  diffUnavailable?: string
  /** One line on each side, from the kit. */
  summary: { base?: string; draft?: string }
  /** With `previews`: both sides rendered by the kit, base64 PNG. */
  previews?: { base?: string; draft?: string }
}

/** A refused command: `not-found`, `stale`, `no-version` (the `version` given is `null`), or a kit tool error code. */
export class DraftCommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'DraftCommandError'
  }
}

export type WorkspaceDraftsOptions = {
  /** The `kition-kits-mcp` executable. */
  server: string
  /** Arguments before `drafts`, for a server started through another program. */
  serverArgs?: string[]
  /** The workspace folder the agent's server works in. */
  workspace: string
  /** Kit executables by kit (`{ note: 'bin/kition-note' }`), each path passed as `--kit`. */
  kits?: Record<string, string>
  /** A folder of `kition-<kit>` executables (`--kits-dir`). */
  kitsDir?: string
  env?: NodeJS.ProcessEnv
}

type DiscardOptions = { version?: string | null }

type MergeOptions = DiscardOptions & { overwrite?: boolean; reviewed?: DraftVersions }

export type WorkspaceDrafts = {
  list: () => Promise<WorkspaceDraft[]>
  compare: (path: string, options?: { previews?: boolean }) => Promise<DraftComparison>
  /** Writes the draft as the file; refused (`stale`) when the draft, as the merge checks it, has another version than `version`, the one `list` or `compare` answered (`null`: `no-version`). Refused (`stale`) when the file changed since the draft forked, unless `overwrite`; comments changed since are written over only with `reviewed`, the `versions` of the comparison the person saw, and it is refused again when either moved since. */
  merge: { (path: string): Promise<DraftMerge>; (path: string, options?: MergeOptions): Promise<DraftMerge> }
  /** Drops the draft; `version` as for a merge. By its path alone it also takes the paths of a list: `paths.map(drafts.discard)`. */
  discard: { (path: string): Promise<DraftDiscard>; (path: string, options?: DiscardOptions): Promise<DraftDiscard> }
}

/** The options naming what was reviewed; `null` is a version of its own (data that did not read). */
const reviewedArgs = (reviewed?: DraftVersions) => (reviewed ? [...(reviewed.file === null ? [] : ['--file-version', reviewed.file]), '--data-version', reviewed.data ?? 'null'] : [])

/** The option naming the version that was seen. `null`, of a draft that did not read, names none: refused, and nothing is run. */
const versionArgs = (path: string, version?: string | null) => {
  if (version === null) throw new DraftCommandError('no-version', `the version given for the draft of ${path} is null, as of one that did not read: list the drafts again`)
  return version === undefined ? [] : ['--draft-version', version]
}

/** `path` from the root. Outside Windows `..` stays in it: after a link it is the folder above the link's target. */
const fullPath = (path: string) => (process.platform === 'win32' ? resolve(path) : path.startsWith('/') ? path : `${process.cwd()}/${path}`)

/** The drafts of `options.workspace`, through `kition-kits-mcp drafts`. */
export function workspaceDrafts(options: WorkspaceDraftsOptions): WorkspaceDrafts {
  const shared = ['--workspace', options.workspace]
  for (const binary of Object.values(options.kits ?? {})) shared.push('--kit', fullPath(binary))
  if (options.kitsDir) shared.push('--kits-dir', fullPath(options.kitsDir))
  const run = (args: string[]) =>
    new Promise<unknown>((resolve, reject) => {
      execFile(options.server, [...(options.serverArgs ?? []), 'drafts', ...args, ...shared], { env: options.env ?? process.env, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
        let answer: { error?: { code?: string; message?: string } } | undefined
        try {
          answer = JSON.parse(stdout) as typeof answer
        } catch {
          reject(error ?? new Error(`kition-kits-mcp drafts printed no JSON: ${stdout.slice(0, 200)}`))
          return
        }
        if (answer?.error) reject(new DraftCommandError(answer.error.code ?? 'failed', answer.error.message ?? 'refused'))
        else if (error) reject(error)
        else resolve(answer)
      })
    })
  return {
    list: async () => ((await run(['list'])) as { drafts: WorkspaceDraft[] }).drafts,
    compare: async (path, compareOptions) => (await run(['compare', path, ...(compareOptions?.previews ? ['--previews'] : [])])) as DraftComparison,
    merge: async (path: string, mergeOptions?: MergeOptions) => (await run(['merge', path, ...versionArgs(path, mergeOptions?.version), ...(mergeOptions?.overwrite ? ['--overwrite'] : []), ...reviewedArgs(mergeOptions?.reviewed)])) as DraftMerge,
    discard: async (path: string, discardOptions?: DiscardOptions) => (await run(['discard', path, ...versionArgs(path, discardOptions?.version)])) as DraftDiscard,
  }
}
