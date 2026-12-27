/**
 * The parameters a kit keeps for a person (`kit.json` `agent.editorOnly` keys
 * `<command>#<parameter>`, each with what an agent uses instead), refused on an agent's `ai/run`
 * steps, live and on the draft, before any step runs, in the words of Kition's agent tools
 * (kition-kits `refuse_editor_only`). Kition closes some in every kit (`AGENT_CLOSED_PARAMS`, as
 * `kition_kit::schema::AGENT_CLOSED`): a comment's author, name and time, which the kit writes for its
 * caller, and the author and name the other comment commands act as (an agent's is its caller). A
 * kit opens the time for its agents with `false`, never the author or the name.
 */

/**
 * The parameters Kition closes to agents in every kit, with what an agent uses instead (kition-kits
 * `closed_by_default`). `edit.undo#scope` and `edit.redo#scope` are closed too, but Kition's tools
 * put the agent's own scope in every undo step they forward, so the editor leaves them to the tools.
 */
export const AGENT_CLOSED_PARAMS: Readonly<Record<string, string>> = {
  'comment.add#author': 'comment.add without it: a comment is written as you',
  'comment.add#created': 'comment.add without it: a comment is dated when it is written',
  'comment.add#name': 'comment.add without it: a comment carries your own name',
  'comment.reply#author': 'comment.reply without it: a comment is written as you',
  'comment.reply#created': 'comment.reply without it: a comment is dated when it is written',
  'comment.reply#name': 'comment.reply without it: a comment carries your own name',
  'comment.edit#author': 'comment.edit without it: a comment is changed as you, and only by its author',
  'comment.resolve#author': 'comment.resolve without it: a state is set as you',
  'comment.resolve#name': 'comment.resolve without it: a state carries your own name',
  'comment.move#author': 'comment.move without it: a thread is moved as you',
  'comment.delete#author': 'comment.delete without it: a comment is deleted as you',
  'comment.mark#author': 'comment.mark without it: a state is set as you',
  'comment.mark#name': 'comment.mark without it: a state carries your own name',
  'comment.setReviewState#author': 'comment.setReviewState without it: a state is set as you',
  'comment.setReviewState#name': 'comment.setReviewState without it: a state carries your own name',
}

/** Who a comment is by: closed to agents whatever a kit's manifest says (`kition_kit::schema::stays_closed`). */
const staysClosed = (key: string): boolean => Object.hasOwn(AGENT_CLOSED_PARAMS, key) && /#(author|name)$/.test(key)

/** `kit.json`'s `agent.editorOnly`: each key a command, a family (`<namespace>.*`) or `<command>#<parameter>`, with what an agent uses instead, or `false` to open one Kition closes (never a comment's author or name). */
export type KitEditorOnly = Readonly<Record<string, unknown>>

/** The parameters of `command` an agent may not give, each with what it uses instead. */
export function editorOnlyParams(editorOnly: KitEditorOnly | undefined, command: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  const declared = editorOnly ?? {}
  for (const [key, instead] of Object.entries(declared)) {
    const at = key.indexOf('#')
    if (at < 0 || key.slice(0, at) !== command) continue
    const param = key.slice(at + 1)
    if (param === '*' || typeof instead !== 'string' || instead.trim() === '') continue
    out.push([param, instead])
  }
  for (const [key, instead] of Object.entries(AGENT_CLOSED_PARAMS)) {
    const at = key.indexOf('#')
    const param = key.slice(at + 1)
    if (key.slice(0, at) !== command || out.some(([worded]) => worded === param)) continue
    if (Object.hasOwn(declared, key) && !staysClosed(key)) continue
    out.push([param, instead])
  }
  return out
}

/**
 * How a refusal goes on from the manifest's text (`kition_kit::schema::editor_only_instead`): `: use
 * <text>`, or, for a text that begins with `nothing` (there is no such call), `. For an agent there is
 * <text>`.
 */
function insteadOf(text: string): string {
  return /^nothing(?![\p{L}\p{N}._-])/u.test(text) ? `. For an agent there is ${text}` : `: use ${text}`
}

/** The first agent step that gives a parameter the kit keeps for a person, with the refusal's text; null when none does. */
export function refusedParam(editorOnly: KitEditorOnly | undefined, steps: ReadonlyArray<{ command: string; params?: Record<string, unknown> }>): { step: number; command: string; param: string; message: string } | null {
  for (const [index, step] of steps.entries()) {
    const params = step.params
    if (params === null || typeof params !== 'object') continue
    for (const [param, instead] of editorOnlyParams(editorOnly, step.command)) {
      // Kition's tools put the agent's own scope in every undo step they forward, also in a kit
      // that names the parameter itself.
      if (param === 'scope' && params.scope === 'agent' && (step.command === 'edit.undo' || step.command === 'edit.redo')) continue
      if (Object.hasOwn(params, param)) {
        return { step: index, command: step.command, param, message: `step ${index}: \`${param}\` of \`${step.command}\` is the editor's, not an agent's parameter${insteadOf(instead)}. Nothing was run.` }
      }
    }
  }
  return null
}
