/**
 * A run's step as an agent writes it (`KitAgent 1.4` section 1.1: `{ command, params?, on?, at?, as? }`)
 * handed to the open editor in the Kit UI protocol's form (`AiStep`), as Kition's own agent tools
 * hand theirs: `on` goes into the command's target parameter (`x-khp-role: "targets"`), or becomes
 * the selection of the agent's own editor state for a command that reads it, and `at.part` the part
 * it runs in. What the open editor cannot carry is refused before anything runs: a command left
 * without the objects it was given acts on whatever the person has selected.
 */
import type { AiStep } from '@kition/kit-ui-protocol'

type Members = Record<string, unknown>
/** A step refused before the run: the tools' error code, and why (KHP A18). */
export class StepRefusal extends Error {
  constructor(
    readonly code: 'invalid-params' | 'unsupported',
    message: string,
  ) {
    super(message)
  }
}

const FORM = '`{ command, params?, on?, at?, as? }`'
const MEMBERS = ['command', 'params', 'on', 'at', 'as']
const isMembers = (value: unknown): value is Members => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The step's members in a tool's `inputSchema`; `commands` and `inspect` are the tools' names. */
export function stepSchema(commands: string, inspect: string) {
  return {
    type: 'object',
    properties: {
      command: { type: 'string', description: `A command id from ${commands}.` },
      params: { type: 'object', description: 'Command parameters.' },
      on: { type: 'array', minItems: 1, items: { type: ['string', 'integer', 'object'] }, description: `The objects the step acts on, by the ids ${inspect} lists (in a kit whose commands act on a range inside an object, that range). They go into the command's id parameter (do not give it too), or are selected for a command that acts on the selection; the person's own selection does not move.` },
      at: { type: 'object', properties: { part: { type: 'object', description: `The part (a slide, a page), as ${inspect} lists it.` } }, additionalProperties: false, description: 'Where the step acts, for this step only. A time is the command\'s own parameter, in seconds.' },
      as: { type: 'string', description: 'A name for the object the step creates: a later step gives it as `"$name"` where it takes an id.' },
    },
    required: ['command'],
    additionalProperties: false,
  }
}

/** What a command's parameter schema says it acts on: its target parameter, and whether it reads the selection. */
function actsOn(schema: unknown) {
  const { properties, 'x-khp-reads': reads } = (isMembers(schema) ? schema : {}) as { properties?: Record<string, Members>; 'x-khp-reads'?: unknown }
  const [name, target] = Object.entries(properties ?? {}).find(([, property]) => property?.['x-khp-role'] === 'targets') ?? []
  // One id, a list, or either (`oneOf`), as the schema says.
  const list = target?.type === 'array' ? target : Array.isArray(target?.oneOf) ? (target.oneOf as Members[]).find((branch) => branch?.type === 'array') : undefined
  const id = (list ? list.items : target) as Members | undefined
  return { target: name, list: list !== undefined, idType: id?.type, selection: Array.isArray(reads) && reads.includes('selection') }
}

/** `id` in the type the command takes (`"12"` for a command whose ids are numbers). */
function idAs(type: unknown, id: unknown) {
  if (type === 'integer' && typeof id === 'string' && /^\d+$/.test(id)) return Number(id)
  return type === 'string' && typeof id === 'number' ? String(id) : id
}

/**
 * `given` for the editor. `command` answers what the kit lists for a command, `undefined` for one it
 * does not (the kit refuses that one when it runs); `capabilities` are the open editor's.
 */
export function carriedStep(given: unknown, capabilities: readonly string[], command: (id: string) => Members | undefined): AiStep {
  if (!isMembers(given)) throw new StepRefusal('invalid-params', `a step is an object, ${FORM}`)
  const other = Object.keys(given).find((member) => !MEMBERS.includes(member))
  if (other !== undefined) throw new StepRefusal('invalid-params', `a step has no \`${other}\`: it is ${FORM}`)
  // `null` is a member left out.
  const { command: id, on, at, as } = given
  const params = given.params ?? undefined
  if (typeof id !== 'string' || !id) throw new StepRefusal('invalid-params', 'it has no `command`')
  if (params !== undefined && !isMembers(params)) throw new StepRefusal('invalid-params', `\`params\` is an object, not ${JSON.stringify(params)}`)
  const step: AiStep = { command: id, ...(params ? { params } : {}) }
  const context: NonNullable<AiStep['context']> = {}
  if (at != null) {
    if (!isMembers(at)) throw new StepRefusal('invalid-params', `\`at\` is \`{ part? }\`, not ${JSON.stringify(at)}`)
    const beside = Object.keys(at).find((member) => member !== 'part')
    if (beside === 'time') throw new StepRefusal('invalid-params', `\`at.time\` is not taken: a time is the command's own parameter, in seconds, and \`${id}\` takes any time it acts at in its own \`params\``)
    if (beside !== undefined) throw new StepRefusal('invalid-params', `\`at\` has no \`${beside}\`: it is \`{ part? }\``)
    if (at.part != null) {
      if (!isMembers(at.part) || !Object.keys(at.part).length) throw new StepRefusal('invalid-params', `\`at.part\` names a part as the inspect tool lists it, not ${JSON.stringify(at.part)}`)
      context.part = at.part
    }
  }
  if (on != null) {
    if (!Array.isArray(on) || !on.length || !on.every((item) => typeof item === 'string' || Number.isSafeInteger(item) || isMembers(item))) {
      throw new StepRefusal('invalid-params', `\`on\` is a non-empty list of the ids the inspect tool lists, not ${JSON.stringify(on)}`)
    }
    const listed = command(id)
    const acts = actsOn(listed?.schema)
    if (acts.target !== undefined) {
      if (params && Object.hasOwn(params, acts.target)) throw new StepRefusal('invalid-params', `\`on\` and \`${acts.target}\` both name what \`${id}\` acts on: give the ids once, in \`on\` or in \`params.${acts.target}\``)
      if (on.some(isMembers)) throw new StepRefusal('invalid-params', `\`${id}\` acts on whole objects: give their ids in \`on\``)
      if (!acts.list && on.length > 1) throw new StepRefusal('invalid-params', `\`${id}\` acts on one object (its \`${acts.target}\`), and \`on\` names ${on.length}: give one id, or one step per object`)
      const ids = on.map((item) => idAs(acts.idType, item))
      step.params = { ...params, [acts.target]: acts.list ? ids : ids[0] }
    } else if (acts.selection || !listed) {
      context.on = on as Array<string | number>
    } else {
      throw new StepRefusal('invalid-params', `\`${id}\` acts on no object: it has no parameter for ids and does not read the selection. Leave \`on\` out`)
    }
  }
  if (Object.keys(context).length) {
    if (!capabilities.includes('context')) {
      throw new StepRefusal('unsupported', `this editor cannot set ${context.on ? 'the selection' : 'the current part'} for a call, so ${context.on ? '`on`' : '`at.part`'} cannot be honoured; use a command that takes the objects' ids in its own parameters`)
    }
    step.context = context
  }
  if (as != null) {
    if (typeof as !== 'string') throw new StepRefusal('invalid-params', `\`as\` is a name, not ${JSON.stringify(as)}`)
    if (!capabilities.includes('step-names')) throw new StepRefusal('unsupported', 'this editor cannot name what a step creates (`as`); run the step that creates the object first and give the id it answers in the next call')
    step.as = as
  }
  return step
}
