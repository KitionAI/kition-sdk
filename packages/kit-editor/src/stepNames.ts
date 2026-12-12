/**
 * A step's name in an agent's `ai/run` (capability `step-names`), as the headless run names it
 * (kition-kits `tools/context.rs`): a step may carry `as: "<name>"`, and a later step of the same
 * run writes `"$<name>"` wherever it gives an object id, as any value of its `params` or its
 * `context` (a JSON string that is exactly `$<name>`, at any depth, or an object key). The editor
 * puts in the id the named step answered: its result's `id`, else the single id of its result's
 * `ids`, else the one top-level object it created (what changed since the step began, on an engine
 * that says so). A named step that answers several ids or none and creates several objects or none
 * leaves the name unbound: a later step that uses it is refused (`invalid-params`) and the run is
 * rolled back. A name is letters, digits, `_` and `-`, starting with a letter or `_`, at most 64,
 * and is given once; a `$<name>` that no earlier step defines is refused before anything runs.
 * Strings that look like references are only read as such in a run where some step has `as`.
 */

/** The capability an editor lists when its `ai/run` honours `as` and `$name`. */
export const STEP_NAMES_CAPABILITY = 'step-names'

/** Whether `text` is a step name: ASCII letters, digits, `_` and `-`, starting with a letter or `_`. */
const isName = (text: string): boolean => /^[A-Za-z_][A-Za-z0-9_-]*$/.test(text) && text.length <= 64

/** The step name a value refers to: a string that is exactly `$<name>`. */
function reference(value: unknown): string | null {
  if (typeof value !== 'string' || !value.startsWith('$')) return null
  const name = value.slice(1)
  return isName(name) ? name : null
}

type NamedStep = { command: string; params?: Record<string, unknown>; context?: unknown; as?: unknown }

/** Whether some step of the run names itself (`as`): only then are `"$name"` strings references. */
export const namesSteps = (steps: readonly NamedStep[]): boolean => steps.some((step) => step !== null && typeof step === 'object' && Object.hasOwn(step, 'as'))

/** Every `$name` reference in `value`, at any depth (an object key too). */
function referencesIn(value: unknown, out: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) referencesIn(item, out)
  } else if (value !== null && typeof value === 'object') {
    for (const [key, field] of Object.entries(value)) {
      const name = reference(key)
      if (name !== null) out.push(name)
      referencesIn(field, out)
    }
  } else {
    const name = reference(value)
    if (name !== null) out.push(name)
  }
}

/** The step names a run defines so far, for an error: `` `a` (step 0), `b` (step 2) ``. */
function definedSoFar(defined: ReadonlyArray<[string, number]>): string {
  if (defined.length === 0) return 'no step before it has a name (`as`)'
  return `the names defined before it are ${defined.map(([name, index]) => `\`${name}\` (step ${index})`).join(', ')}`
}

/** A run's names refused before anything runs, at step `step`. */
export class StepNameError extends Error {
  constructor(
    readonly step: number,
    message: string,
  ) {
    super(message)
    this.name = 'StepNameError'
  }
}

/**
 * Each step's name (`as`), checked before anything runs, in the headless run's words: a name no
 * other step has, and every `$name` a step uses is the name of a step before it. Throws a
 * `StepNameError` at the step otherwise. In a run where no step has `as`, every name is null.
 */
export function stepNames(steps: readonly NamedStep[]): Array<string | null> {
  if (!namesSteps(steps)) return steps.map(() => null)
  const defined: Array<[string, number]> = []
  const names: Array<string | null> = []
  for (const [index, step] of steps.entries()) {
    const used: string[] = []
    for (const key of ['params', 'context'] as const) if (step[key] !== undefined) referencesIn(step[key], used)
    for (const name of used) {
      if (defined.some(([known]) => known === name)) continue
      const later = steps.findIndex((other, at) => at >= index && other.as === name)
      const why =
        later === index
          ? `\`$${name}\` is this step's own name: a step can use only the names of the steps before it`
          : later > index
            ? `\`$${name}\` is the name of step ${later}, which runs later: a step can use only the names of the steps before it`
            : `no step before it is named \`${name}\``
      throw new StepNameError(
        index,
        `step ${index}: ${why}; ${definedSoFar(defined)}. Give the step that creates the object \`as: "${name}"\` and put it first, or use an id the inspect tool lists`,
      )
    }
    const as = step.as
    if (as === undefined || as === null) {
      names.push(null)
    } else if (typeof as === 'string' && isName(as)) {
      const first = defined.find(([known]) => known === as)
      if (first) throw new StepNameError(index, `step ${index}: \`as\` is \`${as}\`, the name step ${first[1]} already has: give each step its own name; ${definedSoFar(defined)}`)
      defined.push([as, index])
      names.push(as)
    } else {
      throw new StepNameError(
        index,
        `step ${index}: \`as\` is ${JSON.stringify(as)}: a name of letters, digits, \`_\` and \`-\` that starts with a letter or \`_\` (for example "card"), which later steps write as \`"$card"\` where they give an object id`,
      )
    }
  }
  return names
}

/** An id a step answers: a string or a whole number. */
const isId = (value: unknown): value is string | number => typeof value === 'string' || (typeof value === 'number' && Number.isInteger(value))

/** Whether a step's result names its object itself (`id`, or one of `ids`): then nothing else is read to bind its name. */
export function answersId(result: unknown): boolean {
  if (result === null || typeof result !== 'object') return false
  const { id, ids } = result as { id?: unknown; ids?: unknown }
  return (id !== undefined && id !== null) || (Array.isArray(ids) && ids.length === 1)
}

/**
 * The top-level objects a change set created (`created` whose parent is not itself created): what
 * a named step whose result names no id created.
 */
export function topCreated(changes: unknown): unknown[] | null {
  const created = (changes as { created?: unknown } | null)?.created
  if (!Array.isArray(created)) return null
  const ids = new Set(created.map((item) => (item as { id?: unknown })?.id).filter((id) => typeof id === 'string'))
  return created
    .filter((item) => {
      const parent = (item as { at?: { parent?: unknown } })?.at?.parent
      return typeof parent !== 'string' || !ids.has(parent)
    })
    .map((item) => (item as { id?: unknown })?.id)
    .filter((id) => id !== undefined)
}

/** What each name of a run stands for once its step ran: the id, or why it stands for none. */
export class BoundNames {
  private readonly names = new Map<string, { id: unknown } | { why: string }>()

  /**
   * Binds the name of step `index` (`name`, null for none) from its `result` (its `id`, else the
   * one id of its `ids`), else the one object of `created` (the top-level objects it created, read
   * only when the result names none); else records why it stands for none.
   */
  bind(index: number, command: string, name: string | null, result: unknown, created: readonly unknown[] | null): void {
    if (name === null) return
    const fields = result !== null && typeof result === 'object' ? (result as { id?: unknown; ids?: unknown }) : {}
    const answered = isId(fields.id) ? fields.id : Array.isArray(fields.ids) && fields.ids.length === 1 && isId(fields.ids[0]) ? fields.ids[0] : undefined
    if (answered !== undefined) {
      this.names.set(name, { id: answered })
    } else if (created && created.length === 1) {
      this.names.set(name, { id: created[0] })
    } else if (created && created.length > 1) {
      const listed = created.slice(0, 8).map((id) => `\`${typeof id === 'string' ? id : JSON.stringify(id)}\``)
      this.names.set(name, {
        why: `step ${index} (\`${command}\`), named \`${name}\`, created ${created.length} objects (${listed.join(', ')}) and its result names no single \`id\`: a name stands for one object. Name a step that creates one object, or run this step alone and use the ids its answer lists`,
      })
    } else {
      this.names.set(name, {
        why: `step ${index} (\`${command}\`), named \`${name}\`, created no object and its result has no \`id\`: \`as\` names the object a step creates. Name the step that creates it, or use an id the inspect tool lists`,
      })
    }
  }

  /** The id `name` stands for, once its step ran; undefined when it stands for none. */
  id(name: string): unknown {
    const bound = this.names.get(name)
    return bound && 'id' in bound ? bound.id : undefined
  }

  /**
   * `step` with every `$name` in its `params` and `context` replaced by the id the name stands for.
   * Throws a `StepNameError` at `index` for a name whose step created no single object.
   */
  resolve<S extends NamedStep>(index: number, step: S): S {
    if (this.names.size === 0) return step
    let failed: string | null = null
    const replace = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(replace)
      if (value !== null && typeof value === 'object') {
        const out: Record<string, unknown> = {}
        for (const [key, field] of Object.entries(value)) {
          const name = reference(key)
          const bound = name === null ? undefined : this.names.get(name)
          let own = key
          if (bound && 'id' in bound && (typeof bound.id === 'string' || typeof bound.id === 'number')) own = String(bound.id)
          else if (bound && 'why' in bound) failed ??= bound.why
          out[own] = replace(field)
        }
        return out
      }
      const name = reference(value)
      const bound = name === null ? undefined : this.names.get(name)
      if (bound === undefined) return value
      if ('id' in bound) return bound.id
      failed ??= bound.why
      return value
    }
    const resolved = { ...step, ...(step.params !== undefined ? { params: replace(step.params) as Record<string, unknown> } : {}), ...(step.context !== undefined ? { context: replace(step.context) } : {}) }
    if (failed !== null) throw new StepNameError(index, `step ${index} (\`${step.command}\`) uses a name that stands for no object: ${failed}`)
    return resolved
  }
}
