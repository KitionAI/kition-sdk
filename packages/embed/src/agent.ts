/**
 * The open editor as an MCP server for the integrator's agent (`KitEmbed 1.3`, `editor.agentPort`):
 * the same kit tools `kition-kits-mcp` offers on files (`<prefix>_inspect`, `_commands`, `_run`,
 * `_query`, `_batch`, `_check`, `_draft_ready`, `_draft_reopen`; Kit Harness Protocol (KHP) spec/agent.md), with the
 * same arguments, results, and error codes, but on the document the person has open in this page.
 * The agent edits a draft by default (Kit UI protocol section 7d): the person reviews it and merges
 * or discards it in the page (`editor.draft`); the agent can never merge (A14, UI-D1).
 *
 * The port is transport-neutral: `handle` answers one JSON-RPC 2.0 message. The page relays the
 * messages between its server and the port (`relayAgentPort` pumps them; `@kition/script/node`'s
 * `createAgentRelay` is the server's end), so the agent never reaches into the page by itself.
 */
import { KitRpcError, type KitConnection } from '@kition/kit-host'
import type { AiStep, DraftInfo, KitDiagnostic } from '@kition/kit-ui-protocol'
import { misfit } from './agentArgs'
import { carriedStep, StepRefusal, stepSchema } from './agentStep'

/** One JSON-RPC 2.0 message (MCP). */
export type JsonRpcMessage = {
  jsonrpc: '2.0'
  id?: string | number | null
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

/** A tool as `tools/list` lists it. */
export type AgentTool = {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: { readOnlyHint: boolean; destructiveHint: false; openWorldHint: false }
}

/** How `editor.agentPort` serves the agent. */
export type AgentPortOptions = {
  /**
   * Edit the agent's draft unless a call says `draft: false` (`true`, the default); `false` edits the
   * live document unless a call says `draft: true`; `'only'` edits the draft whatever a call says, so
   * nothing of the agent's reaches the document before the person merges it.
   */
  draft?: boolean | 'only'
  /**
   * Who the agent acts for: recorded on its edits and on a merged draft (`origin.principal`). The
   * embed defaults it to the person's id (`identity.user`, KHP A11/A14); `agent` without one.
   */
  principal?: string
  /** A label for the agent's edits (`origin.label`); `Agent` by default. */
  label?: string
}

/** The open editor's MCP server; `close` stops answering. */
export type AgentPort = {
  /** Answers one MCP message (`initialize`, `ping`, `tools/list`, `tools/call`); `null` for a notification. */
  handle: (message: JsonRpcMessage) => Promise<JsonRpcMessage | null>
  /** The tools the editor offers now (they follow the kit's capabilities). */
  tools: () => Promise<AgentTool[]>
  close: () => void
}

/** Where the port reaches the open editor. */
export type AgentPortHost = {
  kitId: string
  /** The document's name as the agent passes it (`path`). */
  path: () => string
  opened: () => Promise<KitConnection>
  /** Whether the person may edit (the agent edits no more than the person). */
  editable: () => boolean
  /** The SDK's version, for `serverInfo`. */
  version: string
  /** The kit's KDM schema for object-model requests, when the kit's engine does not describe its own. */
  schema?: () => Promise<object | undefined>
}

/** The error codes of kit tool results (KHP A18, as `kition-kits-mcp` answers them). */
export type AgentErrorCode =
  | 'invalid-op'
  | 'not-found'
  | 'invalid-value'
  | 'read-only'
  | 'command-failed'
  | 'invalid-params'
  | 'not-open'
  | 'draft-required'
  | 'unknown-command'
  | 'not-allowed'
  | 'unsupported'
  | 'unavailable'
  | 'conflict'
  | 'failed'

const CODES: ReadonlySet<string> = new Set<AgentErrorCode>(['invalid-op', 'not-found', 'invalid-value', 'read-only', 'command-failed', 'invalid-params', 'not-open', 'draft-required', 'unknown-command', 'not-allowed', 'unsupported', 'unavailable', 'conflict', 'failed'])

/** An agent speaks seconds where a kit stores ticks: the editor converts (Kit UI protocol section 2, `times`). */
const TIMES = { times: 'seconds' } as const

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const PREVIEW_SIZE = 1024
const MAX_COMMANDS = 40
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const MAX_STEPS = 50
const OPS = ['create', 'set', 'delete', 'text.insert', 'text.delete', 'text.set', 'text.mark', 'text.unmark', 'list.insert', 'list.move', 'list.remove', 'map.set', 'map.delete', 'tree.insert', 'tree.move', 'command']

/**
 * Arguments taken beside the ones a tool lists. `draft` and `save` are not listed in a viewer, whose
 * calls answer `read-only` whatever they say, and `draft` is not where every edit goes to the draft
 * (`editsDraft` refuses another). `origin` and `originLabel` are a host's, never an
 * agent's: a run passing them is the agent's own, and they change nothing.
 */
const UNLISTED: Record<string, string[]> = {
  run: ['draft', 'save', 'origin', 'originLabel'],
  batch: ['draft', 'save'],
}

/** A tool failure: `{ code, message, index? }`, with what was done before it. */
class ToolError extends Error {
  constructor(
    readonly code: AgentErrorCode,
    message: string,
    readonly index: number | null = null,
    readonly output: Record<string, unknown> | null = null,
  ) {
    super(message)
  }
}

type Output = { summary: string; output: Record<string, unknown>; previews?: Array<{ caption: string; png: string }> }
type Args = Record<string, unknown>

/** A kit's refusal as a tool error: the code its error data names (`code`, or `reason`). */
function fromKit(error: unknown, context: string, fallback: AgentErrorCode = 'failed'): ToolError {
  if (error instanceof ToolError) return error
  const message = error instanceof Error ? error.message : String(error)
  const data = error instanceof KitRpcError && error.data && typeof error.data === 'object' ? (error.data as Record<string, unknown>) : {}
  const named = [data.code, data.reason].find((value): value is string => typeof value === 'string' && CODES.has(value))
  const code = (named as AgentErrorCode | undefined) ?? (error instanceof KitRpcError && error.code === -32601 ? 'unsupported' : /no draft/i.test(message) ? 'draft-required' : fallback)
  return new ToolError(code, `${context}${message}`, typeof data.index === 'number' ? data.index : null)
}

/**
 * A failed run of `steps` steps as the agent's tool answers it everywhere (KitAgent, Kit UI protocol
 * section 7): the failing step is the error's `index`, and beside the error stands what the editor said
 * of the steps before it: `completed` (they stay), `rolledBack`, `editedMeanwhile`, and `saved: false`,
 * or `saved: null` with `savedUnknown` when the file may hold them. An editor that said nothing of
 * them is said to have said nothing: the answer never claims a rollback it was not told of.
 */
function failedRun(error: unknown, context: string, steps: number): ToolError {
  const failure = fromKit(error, context, 'command-failed')
  const data = error instanceof KitRpcError && error.data && typeof error.data === 'object' ? (error.data as Record<string, unknown>) : {}
  const step = failure.index ?? (typeof data.step === 'number' ? data.step : null)
  const { completed, rolledBack } = data
  if (Array.isArray(completed) || Array.isArray(rolledBack)) {
    return new ToolError(failure.code, failure.message, step, {
      completed: Array.isArray(completed) ? completed : [],
      ...(Array.isArray(rolledBack) ? { rolledBack } : {}),
      ...(data.editedMeanwhile === true ? { editedMeanwhile: true } : {}),
      ...(data.savedUnknown === true ? { saved: null, savedUnknown: true } : { saved: false }),
    })
  }
  if (step === 0 || (step === null && steps < 2)) return new ToolError(failure.code, failure.message, step)
  const before = step === null ? 'before it' : `before it (${step})`
  const told = data.reason === 'held'
    ? ` A step refused for another session's lease runs nothing, and the steps ${before} stay in the document (not rolled back): undo them (\`edit.undo\`) or keep them.`
    : ` The editor did not say whether the steps ${before} were rolled back: they may stay in the document; inspect it before going on.`
  return new ToolError(failure.code, `${failure.message}${told}`, step)
}

function diagnosticsSummary(what: string, diagnostics: KitDiagnostic[]) {
  if (!diagnostics.length) return `Checked ${what}: the kit found nothing wrong.`
  const count = (severity: string) => diagnostics.filter((item) => item.severity === severity).length
  const plural = (n: number, one: string, many: string) => (n === 0 ? `no ${many}` : n === 1 ? `1 ${one}` : `${n} ${many}`)
  return `Checked ${what}: ${plural(count('error'), 'error', 'errors')}, ${plural(count('warning'), 'warning', 'warnings')}, ${plural(count('info'), 'note', 'notes')}.`
}

/** The ids a loaded field names: a list's items, a ref, a tree's objects. */
function idsOf(value: unknown): string[] | null {
  if (typeof value === 'string') return [value]
  if (!Array.isArray(value)) return null
  const ids = value.map((item) => (typeof item === 'string' ? item : item && typeof item === 'object' && typeof (item as { object?: unknown }).object === 'string' ? (item as { object: string }).object : null))
  return ids.every((id): id is string => id !== null) ? ids : null
}

/** The MCP server of an open editor (see the module comment). */
export function createAgentPort(host: AgentPortHost, options: AgentPortOptions = {}): AgentPort {
  const prefix = host.kitId.replace(/^kit\./, '')
  const origin = { kind: 'agent' as const, principal: options.principal ?? 'agent', label: options.label ?? 'Agent' }
  const draftByDefault = options.draft !== false
  const draftOnly = options.draft === 'only'
  let closed = false

  const name = (suffix: string) => `${prefix}_${suffix}`
  const pathProperty = () => ({ type: 'string', enum: [host.path()], description: `The document open in the page: \`${host.path()}\`.` })
  /** `draft` of the tools that edit: not one of theirs where every edit goes to the draft. */
  const editsDraftProperty = () => (draftOnly ? {} : { draft: draftProperty })
  const draftProperty = { type: 'boolean', description: 'Work on your draft of the file instead of the live document: the person reviews it and merges or discards it. Defaults to the run\'s mode.' }

  async function tools(): Promise<AgentTool[]> {
    const connection = await host.opened()
    const editable = host.editable()
    const has = (capability: string) => connection.capabilities.includes(capability)
    const tool = (suffix: string, title: string, description: string, properties: Args, required: string[], writes: boolean): AgentTool => ({
      name: name(suffix),
      title,
      description,
      inputSchema: { type: 'object', properties: { path: pathProperty(), ...properties }, required: ['path', ...required], additionalProperties: false },
      annotations: { readOnlyHint: !writes, destructiveHint: false, openWorldHint: false },
    })
    const list = [
      tool('inspect', 'Inspect', `Open the document in the page's ${prefix} editor and report what it holds; attaches a rendered preview. Use it before and after editing.`, {
        preview: { type: 'boolean', description: 'Attach a rendered preview image. Defaults to true.' },
        draft: draftProperty,
        part: { type: 'integer', description: 'Also answer this part (a slide, a page), counted from 1.' },
        context: { type: 'object', description: 'What to read it in: `{ on?, part?, time? }`, the objects, the part and the time a command would act on.' },
      }, [], false),
      tool('commands', 'Find commands', `Search the ${prefix} editor's commands by keywords; pass an id to ${name('run')}.`, { query: { type: 'string', description: 'Keywords to match in the command id, title, or description.' } }, ['query'], false),
      tool(
        'run',
        'Run commands',
        editable ? `Edit the document by running commands in order; each step is one undoable command. ${draftOnly ? 'The' : 'With \`draft\`, the'} steps edit your draft (never saved); call ${name('draft_ready')} when it is done.`
          : `Read the open document with commands from ${name('commands')}. Each step returns its result. Writes answer \`read-only\`.`,
        {
          steps: { type: 'array', minItems: 1, maxItems: MAX_STEPS, items: stepSchema(name('commands'), name('inspect')) },
          ...(editable ? { save: { type: 'boolean', description: 'Save the file after the steps. Defaults to true; a draft is never saved.' }, ...editsDraftProperty() } : {}),
        },
        ['steps'],
        editable,
      ),
    ]
    if (has('draft')) {
      list.push(
        tool('draft_ready', 'Ask for review', 'Ask the person to review your draft: they see a comparison and merge it or discard it. Do not merge or discard it yourself.', {}, [], false),
        tool('draft_reopen', 'Reopen draft', `Take your draft back from review to keep editing it (after ${name('draft_ready')}).`, {}, [], false),
      )
    }
    if (has('model')) {
      list.push(
        tool(
          'query',
          'Query objects',
          `Read the document's objects from its object model: by id (\`objects\`, \`root\` for the document), or by following fields from the root (\`follow\`). Use the ids with ${name('batch')}.`,
          {
            objects: { type: 'array', items: { type: 'string' }, description: 'Object ids to read; `root` is the document\'s root object. Defaults to the root.' },
            follow: { type: 'string', description: 'A field path from the first object (the root by default), joined with dots.' },
            fields: { type: 'array', items: { type: 'string' }, description: 'Only these fields of each object. Defaults to all.' },
            limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `At most this many objects. Defaults to ${DEFAULT_LIMIT}.` },
            describe: { type: 'boolean', description: 'Also answer the kit\'s object types (model.describe).' },
            draft: draftProperty,
          },
          [],
          false,
        ),
        tool(
          'batch',
          editable ? 'Edit objects' : 'Read objects',
          editable ? `Edit the document through its object model: one model/batch of \`ops\` as one undoable step, then \`load\` reads objects back. Failures answer \`error.code\` and the op's \`index\`.`
            : `Run one reading command from ${name('commands')} as { op: 'command', id, params? }, or pass empty ops. Use load to read objects. Writes answer \`read-only\`.`,
          {
            ops: { type: 'array', maxItems: 200, items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: OPS },
                attributes: { type: 'object', description: 'text.insert: exact marks for the inserted text. Use {} for plain text. Omit to inherit formatting at the insertion point.' },
              },
              required: ['op'],
            } },
            load: { type: 'array', items: { type: 'object', properties: { target: { type: 'string' }, fields: { type: 'array', items: { type: 'string' } } }, required: ['target'] } },
            ...(editable ? { save: { type: 'boolean', description: 'Save the file after the batch. Defaults to true; a draft is never saved.' }, ...editsDraftProperty() } : {}),
          },
          ['ops'],
          editable,
        ),
      )
    }
    if (has('check')) {
      list.push(tool('check', 'Check', `List what the kit finds wrong with the document, each with a stable \`code\`, a \`severity\`, its \`target\`, a message, and sometimes a \`fix\` command for ${name('run')}. Changes nothing.`, { draft: draftProperty }, [], false))
    }
    return list
  }

  /**
   * Refuses an argument the tool does not take, before anything runs: left out without a word, a
   * misspelt `draft` edited the document itself. Names it and the ones the tool lists, as
   * `kition-kits-mcp` does.
   */
  function refuseUnknown(tool: AgentTool, suffix: string, args: Args) {
    const listed = Object.keys(tool.inputSchema.properties as Args)
    const unknown = Object.keys(args).find((key) => !listed.includes(key) && !UNLISTED[suffix]?.includes(key))
    if (unknown === undefined) return
    const required = tool.inputSchema.required as string[]
    throw new ToolError(
      'invalid-params',
      `\`${tool.name}\` has no parameter \`${unknown}\` (it takes ${listed.map((key) => `\`${key}\``).join(', ')}); write it as ${tool.name} {${listed.map((key) => (required.includes(key) ? key : `${key}?`)).join(', ')}}. Nothing was run.`,
    )
  }

  /**
   * Refuses a value the tool's `inputSchema` does not take, before anything runs: read as left out,
   * `"draft": "true"` edited the document itself and `"save": "false"` saved it. The path
   * (`checkPath`), a run's steps (`carriedStep`) and a batch's operations (the kit) are checked
   * where they are used, a step or an operation by its number; `null` is a value left out.
   */
  function refuseMisfits(tool: AgentTool, args: Args) {
    const listed = tool.inputSchema.properties as Record<string, Args>
    for (const [name, value] of Object.entries(args)) {
      // An argument the tool takes without listing it (`UNLISTED`) changes nothing.
      if (name === 'path' || value == null || !Object.hasOwn(listed, name)) continue
      const { items, ...list } = listed[name]!
      const wrong = misfit(name === 'steps' || name === 'ops' ? list : listed[name]!, value, name)
      if (wrong) throw new ToolError('invalid-params', `${wrong}. Nothing was run.`)
    }
  }

  /** The document's path, checked: the port serves only the page's open document. */
  function checkPath(args: Args) {
    const path = String(args.path ?? '').trim()
    if (!path) throw new ToolError('invalid-params', 'a `path` is required')
    if (path !== host.path()) throw new ToolError('not-open', `\`${path}\` is not open in this page; the open document is \`${host.path()}\``)
    return path
  }

  /** Whether this call works on the draft: its own `draft` (`refuseMisfits` checked it) wins over the port's default. */
  function wantsDraft(args: Args) {
    return typeof args.draft === 'boolean' ? args.draft : draftByDefault
  }

  /** Whether an edit goes to the draft; one the page keeps off the document is refused, whoever asks. */
  function editsDraft(args: Args) {
    if (draftOnly && args.draft === false) throw new ToolError('draft-required', 'this page takes your edits as a draft, which the person reviews: leave `draft` out. Nothing was run.')
    return draftOnly || wantsDraft(args)
  }

  async function draftEditor(connection: KitConnection) {
    // A person who may not edit gets `read-only` whatever the kit keeps: the agent edits no more than they do.
    if (!host.editable()) throw new ToolError('read-only', 'the document is open read-only here, so it has no draft')
    if (!connection.capabilities.includes('draft')) throw new ToolError('unsupported', draftOnly ? `the ${prefix} editor keeps no drafts, and this page takes your edits as a draft only` : `the ${prefix} editor keeps no drafts; edit live with \`draft: false\` if the page allows it`)
    return connection
  }

  async function draftState(connection: KitConnection): Promise<DraftInfo> {
    return connection.capabilities.includes('draft') ? connection.draft.state() : { state: 'none', revision: null, version: null }
  }

  /** A draft as every tool answers it (KHP A12): its state and the version of its content. */
  const said = ({ state, version }: DraftInfo) => ({ state, version })

  /** `draft` of a call that worked on the draft: its state after the call. Nothing for a call on the document. */
  async function draftSaid(connection: KitConnection, draft: boolean) {
    return draft ? { draft: said(await draftState(connection)) } : {}
  }

  // A commenter's own Undo and Redo can be enabled even when the kit labels them non-mutating.
  function readingCommand(command: Args) {
    return typeof command.id === 'string' && command.mutates === false && command.enabled !== false
      && !['edit.undo', 'edit.redo', 'edit.undoMany', 'edit.undoStep', 'edit.redoStep'].includes(command.id)
  }

  /** Check the whole run against the current catalogue before the first step reaches the worker. */
  async function requireReads(connection: KitConnection, ids: unknown[]) {
    const query = ids.length === 1 && typeof ids[0] === 'string' ? ids[0] : ''
    const catalogue = await connection.ai.commands(query).catch(() => [])
    const reads = new Set(catalogue.filter(readingCommand).map((command) => command.id))
    const index = ids.findIndex((id) => !reads.has(id))
    if (index >= 0) throw new ToolError('read-only', `Step ${index} has no available reading command in the kit's catalogue.`, index)
  }

  /** The agent's steps in the editor's form, each checked before any runs (`carriedStep`). */
  async function carried(connection: KitConnection, given: readonly unknown[]): Promise<AiStep[]> {
    // What a command acts on is read for a run that names objects (`on`) only.
    const names = given.some((step) => (step as Args | null)?.on != null)
    const catalogue = names ? await connection.ai.commands('').catch((error) => Promise.reject(fromKit(error, ''))) : []
    const listed = new Map(catalogue.map((command) => [command.id, command]))
    return given.map((step, index) => {
      try {
        return carriedStep(step, connection.capabilities, (id) => listed.get(id))
      } catch (error) {
        throw error instanceof StepRefusal ? new ToolError(error.code, `step ${index}: ${error.message}. Nothing was run.`, index) : error
      }
    })
  }

  async function preview(connection: KitConnection, draft: boolean, path: string) {
    try {
      const { png } = await connection.ai.preview(PREVIEW_SIZE, draft ? { draft: true } : undefined)
      return png ? [{ caption: draft ? `Preview of your draft of \`${path}\`.` : `Preview of \`${path}\`.`, png }] : []
    } catch {
      return []
    }
  }

  async function modelTarget(connection: KitConnection, draft: boolean) {
    if (!connection.capabilities.includes('model')) throw new ToolError('unsupported', `the ${prefix} editor has no object model; use ${name('run')}`)
    if (draft && !connection.capabilities.includes('draft-model')) throw new ToolError('unsupported', `the ${prefix} editor cannot run object-model batches on a draft; edit the draft with ${name('run')}`)
    return connection
  }

  async function load(connection: KitConnection, draft: boolean, entries: Args[]) {
    try {
      const schema = await host.schema?.()
      const answer = await connection.model.batch({ ...TIMES, origin, ops: [], load: entries, ...(draft ? { draft: true } : {}), ...(schema ? { schema } : {}) })
      return answer.loaded
    } catch (error) {
      throw fromKit(error, '')
    }
  }

  /** The shell guards ai/run against KDM state changes. Its model/batch accepts only loads in a viewer. */
  async function readBatchCommand(connection: KitConnection, op: Args, loads: Args[]) {
    const at = op.at as AiStep['context'] | undefined
    const context: NonNullable<AiStep['context']> = {}
    if (op.on !== undefined) context.on = op.on as typeof context.on
    if (at?.part !== undefined) context.part = at.part
    if (at?.time !== undefined) context.time = at.time
    const step: AiStep = {
      command: String(op.id),
      ...(op.params === undefined ? {} : { params: op.params as Args }),
      ...(Object.keys(context).length ? { context } : {}),
    }
    const answer = await connection.ai.run([step], false, TIMES).catch((error) => {
      const failure = fromKit(error, '', 'command-failed')
      throw new ToolError(failure.code, failure.message, 0)
    })
    const result = answer.completed[0].result
    let refs: Record<string, string> = {}
    if (typeof op.ref === 'string') {
      const id = typeof result === 'string' ? result : (result as Args | null)?.id
      if (typeof id !== 'string') throw new ToolError('invalid-op', 'A bound command must return its object id.', 0)
      const [bound] = await load(connection, false, [{ target: id, fields: [] }])
      refs = { [op.ref]: bound.id }
    }
    const entries = loads.map((entry) => typeof entry.target === 'string' && Object.hasOwn(refs, entry.target)
      ? { ...entry, target: refs[entry.target] } : entry)
    return { refs, results: [result], loaded: entries.length ? await load(connection, false, entries) : [] }
  }

  const calls: Record<string, (args: Args) => Promise<Output>> = {
    async inspect(args) {
      const path = checkPath(args)
      const connection = await host.opened()
      const explicit = args.draft === true
      let draft = wantsDraft(args) && connection.capabilities.includes('draft')
      if (draft && (await draftState(connection)).state === 'none') {
        if (explicit) throw new ToolError('draft-required', `\`${path}\` has no draft yet: edit it with \`draft: true\` first.`)
        draft = false
      }
      // The document says its draft too, for the host: the answer says it once.
      const { draft: _said, ...document } = await connection.ai.inspect({ ...TIMES, ...(draft ? { draft: true } : {}),
        ...(args.context ? { context: args.context as AiStep['context'] } : {}),
        ...(args.part == null ? {} : { part: args.part as number }),
      }).catch((error) => Promise.reject(fromKit(error, '')))
      const previews = args.preview === false ? [] : await preview(connection, draft, path)
      const summary = typeof document.summary === 'string' ? document.summary : ''
      return { summary: draft ? `Opened your draft of \`${path}\`: ${summary}` : `Opened \`${path}\` in the page's editor: ${summary}`, output: { document, live: true, ...(await draftSaid(connection, draft)) }, previews }
    },
    async commands(args) {
      checkPath(args)
      const query = String(args.query ?? '')
      const catalogue = await (await host.opened()).ai.commands(query, TIMES).catch((error) => Promise.reject(fromKit(error, '')))
      const found = host.editable() ? catalogue : catalogue.filter(readingCommand)
      const listed = found.slice(0, MAX_COMMANDS)
      const summary = found.length > listed.length ? `${found.length} commands match \`${query}\`; showing ${listed.length}. Use more specific keywords.` : `${found.length} commands match \`${query}\``
      return { summary, output: { commands: listed, total: found.length } }
    },
    async run(args) {
      const path = checkPath(args)
      if (args.steps == null) throw new ToolError('invalid-params', '`steps` must be a non-empty array')
      const given = args.steps as unknown[]
      const connection = await host.opened()
      const steps = await carried(connection, given)
      const editable = host.editable()
      if (!editable) await requireReads(connection, steps.map((step) => step.command))
      if (editable && editsDraft(args)) {
        await draftEditor(connection)
        const answer = await connection.ai.run(steps, false, { ...TIMES, draft: true }).catch((error) => Promise.reject(failedRun(error, 'on the draft: ', steps.length)))
        return {
          summary: `Ran ${answer.completed.length} commands on your draft of \`${path}\`; the document is unchanged until the person merges the draft. Call ${name('draft_ready')} when it is done.`,
          output: { ...answer, live: true, ...(await draftSaid(connection, true)) },
          previews: await preview(connection, true, path),
        }
      }
      const save = editable && args.save !== false
      const answer = await connection.ai.run(steps, save, TIMES).catch((error) => Promise.reject(failedRun(error, 'in the page\'s editor: ', steps.length)))
      return { summary: `Ran ${answer.completed.length} commands on \`${path}\` in the page's editor (${answer.saved ? 'saved' : 'not saved'}).`, output: { ...answer, live: true }, previews: await preview(connection, false, path) }
    },
    async draft_ready(args) {
      const path = checkPath(args)
      const connection = await draftEditor(await host.opened())
      const info = await connection.draft.ready().catch((error) => Promise.reject(fromKit(error, '')))
      return { summary: `Your draft of \`${path}\` is ready for review; the person will merge or discard it.`, output: { path, ...said(info) } }
    },
    async draft_reopen(args) {
      const path = checkPath(args)
      const connection = await draftEditor(await host.opened())
      const info = await connection.draft.reopen().catch((error) => Promise.reject(fromKit(error, '')))
      return { summary: `Your draft of \`${path}\` is back with you to keep editing.`, output: { path, ...said(info) } }
    },
    async query(args) {
      const path = checkPath(args)
      const connection = await host.opened()
      // An explicit `draft: true` needs a draft; by default a kit that queries drafts reads the open one.
      const explicit = args.draft === true
      const open = (await draftState(connection)).state !== 'none'
      if (explicit && !open) throw new ToolError('draft-required', `\`${path}\` has no draft yet: edit it with \`draft: true\` first.`)
      const draft = explicit || (wantsDraft(args) && open && connection.capabilities.includes('draft-model'))
      await modelTarget(connection, draft)
      const objects = (args.objects ?? []) as string[]
      let ids = objects.length ? objects : ['root']
      const limit = (args.limit ?? DEFAULT_LIMIT) as number
      const fields = (args.fields ?? null) as string[] | null
      const follow = String(args.follow ?? '').trim()
      if (follow) {
        let current = [ids[0]!]
        for (const segment of follow.split('.').map((part) => part.trim()).filter(Boolean)) {
          if (/^\d+$/.test(segment)) {
            const picked = current[Number(segment)]
            if (picked === undefined) throw new ToolError('not-found', `\`${follow}\`: there is no item ${segment} (there are ${current.length})`)
            current = [picked]
            continue
          }
          if (current.length !== 1) throw new ToolError('invalid-params', `\`${follow}\`: \`${segment}\` follows ${current.length} objects; pick one by position first`)
          const loaded = await load(connection, draft, [{ target: current[0], fields: [segment] }])
          const next = idsOf(loaded[0]?.fields?.[segment])
          if (!next) throw new ToolError('invalid-params', `\`${follow}\`: \`${segment}\` is not a list, a tree, or a ref, so it names no objects`)
          current = next
        }
        ids = current
      }
      const loaded = await load(connection, draft, ids.slice(0, limit).map((id) => ({ target: id, fields })))
      const output: Args = { objects: loaded, total: ids.length, live: true, ...(await draftSaid(connection, draft)) }
      if (ids.length > limit) output.truncated = true
      if (args.describe === true) output.describe = await connection.model.describe(await host.schema?.()).catch((error) => Promise.reject(fromKit(error, '')))
      const shown = loaded.length
      return { summary: ids.length > shown ? `Read ${shown} of ${ids.length} objects of \`${path}\`; raise \`limit\` or narrow \`follow\` for the rest.` : `Read ${shown} objects of \`${path}\`.`, output }
    },
    async batch(args) {
      const path = checkPath(args)
      const ops = (args.ops ?? []) as Args[]
      const loads = (args.load ?? []) as Args[]
      if (!ops.length && !loads.length) throw new ToolError('invalid-params', `\`ops\` is empty: give at least one operation (to only read, use ${name('query')})`)
      const connection = await host.opened()
      const editable = host.editable()
      if (!editable && ops.length) {
        const write = ops.findIndex((op) => op?.op !== 'command')
        if (write >= 0) throw new ToolError('read-only', 'The document is open read-only. Only reading commands and loads are allowed.', write)
        await requireReads(connection, ops.map((op) => op.id))
      }
      // A batch's runs of operations and its commands are separate changes of the document
      // (KitObjectModel OM4), and in the page's editor only undo could take a command back: a
      // command among other operations is refused before anything runs, as kition-kits-mcp
      // refuses it for an open editor, so a failed call never leaves part of it (KHP A16, A18).
      if (ops.length > 1 && ops.some((op) => op?.op === 'command')) {
        throw new ToolError(
          'unsupported',
          `this batch runs a command among other operations, and \`${path}\` is open in its editor, where only undo could take the command back; a batch is one change, so nothing was run. Run the command with ${name('run')} (its steps are all or nothing) and the other operations in their own ${name('batch')}.`,
        )
      }
      if (!editable && ops.length) {
        const output = await readBatchCommand(connection, ops[0], loads)
        return { summary: `Read ${path} with ${ops[0].id}.`, output: { ...output, live: true, saved: false } }
      }
      const draft = editable && editsDraft(args)
      if (draft) await draftEditor(connection)
      await modelTarget(connection, draft)
      let answer
      try {
        const schema = await host.schema?.()
        answer = await connection.model.batch({ ...TIMES, origin, ops, load: loads, ...(draft ? { draft: true } : {}), ...(schema ? { schema } : {}) })
      } catch (error) {
        const failure = fromKit(error, '')
        throw failure.index !== null ? new ToolError(failure.code, `op ${failure.index}: ${failure.message}`, failure.index) : failure
      }
      const result: Args = { refs: answer.refs, results: answer.results, loaded: answer.loaded }
      const save = !draft && ops.length > 0 && args.save !== false
      const saved = save ? (await connection.save().catch((error) => Promise.reject(fromKit(error, 'the batch was applied but saving failed: ')))).saved : false
      return {
        summary: draft ? `Ran ${ops.length} operations on your draft of \`${path}\`; call ${name('draft_ready')} when it is done.` : `Ran ${ops.length} operations on \`${path}\` in the page's editor (${saved ? 'saved' : 'not saved'}).`,
        output: { ...result, live: true, ...(draft ? await draftSaid(connection, true) : { saved }) },
      }
    },
    async check(args) {
      const path = checkPath(args)
      const connection = await host.opened()
      if (!connection.capabilities.includes('check')) throw new ToolError('unsupported', `this version of the ${prefix} editor cannot check documents yet; inspect the preview instead`)
      const explicit = args.draft === true
      let draft = wantsDraft(args) && connection.capabilities.includes('draft') && (await draftState(connection)).state !== 'none'
      if (explicit && !draft) throw new ToolError('draft-required', `\`${path}\` has no draft yet: edit it with \`draft: true\` first.`)
      if (args.draft === false) draft = false
      const diagnostics = await connection.check({ ...TIMES, ...(draft ? { draft: true } : {}) }).catch((error) => Promise.reject(fromKit(error, '')))
      return { summary: diagnosticsSummary(draft ? `your draft of \`${path}\`` : `\`${path}\``, diagnostics), output: { diagnostics, ...(await draftSaid(connection, draft)) } }
    },
  }

  function toolResult(outcome: { ok: Output } | { error: ToolError }) {
    if ('ok' in outcome) {
      const { summary, output, previews = [] } = outcome.ok
      const content: Args[] = [{ type: 'text', text: `${summary}\n${JSON.stringify(output)}` }]
      for (const shown of previews) content.push({ type: 'text', text: shown.caption }, { type: 'image', mimeType: 'image/png', data: shown.png })
      return { content, structuredContent: output, isError: false }
    }
    const { error } = outcome
    const json = { code: error.code, message: error.message, ...(error.index !== null ? { index: error.index } : {}) }
    return { content: [{ type: 'text', text: `${error.message}\nerror: ${JSON.stringify(json)}${error.output ? `\n${JSON.stringify(error.output)}` : ''}` }], structuredContent: { ...(error.output ?? {}), error: json }, isError: true }
  }

  async function handle(message: JsonRpcMessage): Promise<JsonRpcMessage | null> {
    if (!message || typeof message.method !== 'string' || message.id === undefined) return null
    const id = message.id
    const reply = (result: unknown): JsonRpcMessage => ({ jsonrpc: '2.0', id, result })
    const fail = (code: number, text: string): JsonRpcMessage => ({ jsonrpc: '2.0', id, error: { code, message: text } })
    if (closed) return fail(-32000, 'the editor was closed')
    const params = (message.params && typeof message.params === 'object' ? message.params : {}) as Args
    switch (message.method) {
      case 'initialize': {
        const asked = String(params.protocolVersion ?? '')
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'kition-embed', title: 'Kition editor in the page', version: host.version },
          instructions: host.editable()
            ? `The person has \`${host.path()}\` open in a ${prefix} editor in their page. Call ${name('inspect')} first, find commands with ${name('commands')}, then edit with ${name('run')}${draftByDefault ? ' (your edits go to a draft: call ' + name('draft_ready') + ' when it is done; the person merges it)' : ''}. After editing, call ${name('check')} and fix the errors it reports. Failed calls answer \`error.code\`.`
            : `The person has \`${host.path()}\` open read-only. Inspect it with ${name('inspect')}, find reading commands with ${name('commands')}, and run them with ${name('run')}. Reads use the open document. Writes and undeclared commands answer \`read-only\`.`,
        })
      }
      case 'ping':
        return reply({})
      case 'tools/list':
        try {
          return reply({ tools: await tools() })
        } catch (error) {
          return fail(-32000, error instanceof Error ? error.message : String(error))
        }
      case 'tools/call': {
        const tool = String(params.name ?? '')
        const suffix = tool.startsWith(`${prefix}_`) ? tool.slice(prefix.length + 1) : ''
        const call = Object.hasOwn(calls, suffix) ? calls[suffix] : undefined
        const offered = call && (await tools()).find((offered) => offered.name === tool)
        if (!call || !offered) return fail(-32602, `unknown tool \`${tool}\``)
        const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Args
        try {
          refuseUnknown(offered, suffix, args)
          refuseMisfits(offered, args)
          return reply(toolResult({ ok: await call(args) }))
        } catch (error) {
          return reply(toolResult({ error: fromKit(error, '') }))
        }
      }
      default:
        return fail(-32601, `unknown method \`${message.method}\``)
    }
  }

  return {
    handle,
    tools,
    close: () => {
      closed = true
    },
  }
}

/** One end of a relay between the page and its server: the agent's messages in, the port's replies out. */
export type AgentRelayTransport = {
  /** The next message for the port, or `null` when none came in time (asked again). Rejects to stop. */
  next: () => Promise<JsonRpcMessage | null>
  /** Sends the port's reply to a message back. */
  reply: (message: JsonRpcMessage) => Promise<void>
}

/**
 * Pumps messages from `transport` into `port` and its replies back, until `signal` aborts or the
 * transport fails; answers when it stops. A page's relay over HTTP long polling, a WebSocket, or a
 * `MessagePort` all fit `AgentRelayTransport`.
 */
export async function relayAgentPort(port: AgentPort, transport: AgentRelayTransport, signal?: AbortSignal): Promise<void> {
  while (!signal?.aborted) {
    let message: JsonRpcMessage | null
    try {
      message = await transport.next()
    } catch {
      return
    }
    if (signal?.aborted) return
    if (!message) continue
    const reply = await port.handle(message)
    if (reply) await transport.reply(reply).catch(() => undefined)
  }
}
