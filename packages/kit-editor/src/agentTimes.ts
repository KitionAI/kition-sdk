/**
 * Times at the agent boundary of the open editor, as Kition's agent tools convert them for a
 * headless kit (kition-kits `tools::time`): an agent writes and reads every time and duration as one
 * JSON number of seconds; the kit stores and takes ticks (`kdm.Tick`, 254,016,000,000 a second).
 * A kit changes nothing but its declarations:
 *
 * - a command parameter, or a member of one, that the command's parameter schema marks
 *   `"unit": "tick"` or `"x-khp-type": "kdm.Tick"` (or a shared type holding times, `kdm.TimeRange`,
 *   `kdm.Keys`, a `kdm.CommentAnchor`'s `time`) is read from the agent's seconds as the nearest tick; any other form is refused;
 * - what a command answers, by its output schema, and the document's details (`ai/inspect`), by
 *   `kit.json` `agent.details`, are written back as the shortest decimal of seconds that reads back
 *   as the same tick; so is a diagnostic's `target.time` and its fix's parameters;
 * - the object model's operations and the objects it reads (`model/batch`) by the model's own
 *   description, and the command list (`ai/commands`) shows each such number as one of seconds.
 *
 * A position in music (`"unit": "beat"`, `kdm.Beat`, and `kdm.MusicMap`, which holds them) passes the
 * same way at the same places: the agent's number is quarter notes, the kit's is beat units, 10,080 a
 * quarter note.
 *
 * Kition's own tools convert before they reach the editor; an agent that reaches the editor
 * directly (an embedding page's agent, a test through the development host) says it speaks seconds
 * with `times: "seconds"` on `ai/run`, `ai/inspect`, `ai/commands`, `document/check` and `model/batch`,
 * and this module converts.
 */

/** Ticks in a second (`kition_kdm::tick::TICKS_PER_SECOND`). */
export const TICKS_PER_SECOND = 254_016_000_000n
/** The largest magnitude of a time in ticks: 2^53. */
const MAX_TICKS = 2n ** 53n
/** Beat units in a quarter note (`kition_kdm::beat::BEATS_PER_QUARTER`). */
export const BEATS_PER_QUARTER = 10_080n
/** The largest magnitude of a position in music: 65,536 quarter notes. */
const MAX_BEATS = BEATS_PER_QUARTER * 65_536n

/** The shared types that hold times, in the description language (schemas/shared-types.json). */
export const TIMED_SHARED_TYPES: Readonly<Record<string, Record<string, unknown>>> = {
  'kdm.Tick': { kind: 'integer', unit: 'tick' },
  'kdm.TimeRange': { members: { start: { type: 'kdm.Tick' }, duration: { type: 'kdm.Tick', minimum: 0 } } },
  'kdm.Keys': { items: { members: { time: { type: 'kdm.Tick' }, value: { kind: 'any' }, easing: { type: 'kdm.Easing', optional: true } } } },
  // A comment anchor's `time` (a frame of a timeline); its other members hold no time.
  'kdm.CommentAnchor': { members: { time: { type: 'kdm.Tick', optional: true } } },
}

/** The shared types that hold positions in music, likewise. */
export const MUSIC_SHARED_TYPES: Readonly<Record<string, Record<string, unknown>>> = {
  'kdm.Beat': { kind: 'integer', unit: 'beat' },
  'kdm.MusicMap': {
    members: {
      tempos: { items: { members: { start: { type: 'kdm.Beat' } } } },
      meters: { items: { members: { start: { type: 'kdm.Beat' } } } },
      sections: { items: { members: { start: { type: 'kdm.Beat' }, duration: { type: 'kdm.Beat' } } }, optional: true },
    },
  },
}

type Json = unknown
type Node = Record<string, unknown>
/** What a time counts: seconds, stored in ticks, or quarter notes, stored in beat units. */
type Clock = 'seconds' | 'quarters'

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The whole number of units nearest to `value`, at `perOne` units to 1, a half rounded away from zero, read exactly from its decimal text. */
function nearestUnits(value: number, perOne: bigint): bigint | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value))
  if (!match) return null
  const [, sign, whole, fraction = '', exponent = '0'] = match
  const digits = BigInt(`${whole}${fraction}`)
  const power = Number(exponent) - fraction.length
  // digits × 10^power × perOne, to the nearest unit.
  let magnitude: bigint
  if (power >= 0) magnitude = digits * perOne * 10n ** BigInt(power)
  else {
    const denominator = 10n ** BigInt(-power)
    // ⌈⌊2 × units⌋ / 2⌉: the nearest unit, half a unit rounded away from zero.
    const twice = (2n * digits * perOne) / denominator
    magnitude = (twice + 1n) / 2n
  }
  return sign === '-' ? -magnitude : magnitude
}

const magnitudeOf = (units: bigint) => (units < 0n ? -units : units)

/** The tick the agent's `seconds` names (the nearest, a half rounded away from zero), read exactly from its decimal text. */
export function ticksFromSeconds(value: Json, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`\`${name}\` is a time: a time is a JSON number of seconds (\`1.5\`), not ${JSON.stringify(value)}`)
  const ticks = nearestUnits(value, TICKS_PER_SECOND)
  if (ticks === null) throw new Error(`\`${name}\` is a time: \`${value}\` is not a number of seconds`)
  if (magnitudeOf(ticks) > MAX_TICKS) throw new Error(`\`${name}\` is a time: at most ${MAX_TICKS} ticks either way (about 9.85 hours), not ${value} seconds`)
  return Number(ticks)
}

/** The beat units the agent's quarter notes name, as {@link ticksFromSeconds} reads seconds. */
export function beatsFromQuarters(value: Json, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`\`${name}\` is a position in music: a position in music is a JSON number of quarter notes (\`1.5\`), not ${JSON.stringify(value)}`)
  const units = nearestUnits(value, BEATS_PER_QUARTER)
  if (units === null || magnitudeOf(units) > MAX_BEATS) throw new Error(`\`${name}\` is a position in music: ${value} is not a position within ±65536 quarter notes`)
  return Number(units)
}

/** `units` × 10^-places as a decimal without trailing zeros. */
function decimal(units: bigint, places: number): string {
  const negative = units < 0n
  const digits = (negative ? -units : units).toString().padStart(places + 1, '0')
  const whole = places ? digits.slice(0, -places) : digits
  const fraction = places ? digits.slice(-places).replace(/0+$/, '') : ''
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`
}

/** The shortest decimal of at most `places` places that {@link nearestUnits} reads back as `units`. */
function shortest(units: bigint, perOne: bigint, max: bigint, places: number): number {
  for (let place = 0; place <= places; place += 1) {
    const scaled = units * 10n ** BigInt(place)
    let steps = scaled / perOne
    if (2n * magnitudeOf(scaled % perOne) >= perOne) steps += scaled < 0n ? -1n : 1n
    const number = Number(decimal(steps, place))
    if (magnitudeOf(units) <= max && nearestUnits(number, perOne) === units) return number
  }
  return Number(decimal((units * 10n ** BigInt(places)) / perOne, places))
}

/** The seconds an agent reads for `ticks`: the shortest decimal (at most 12 places) that reads back as the same tick. */
export function secondsFromTicks(value: Json): Json {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) && Math.abs(value) !== Number(MAX_TICKS)) return value
  return shortest(BigInt(value), TICKS_PER_SECOND, MAX_TICKS, 12)
}

/** The quarter notes an agent reads for beat units: the shortest decimal (at most 5 places) that reads back as the same beat. */
export function quartersFromBeats(value: Json): Json {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return value
  return shortest(BigInt(value), BEATS_PER_QUARTER, MAX_BEATS, 5)
}

const clockOfUnit = (unit: unknown): Clock | null => (unit === 'tick' ? 'seconds' : unit === 'beat' ? 'quarters' : null)
const clockOfType = (name: unknown): Clock | null => (name === 'kdm.Tick' ? 'seconds' : name === 'kdm.Beat' ? 'quarters' : null)

/**
 * A JSON Schema list whose `unit` is that of the numbers in it (`{ type: 'array', unit: 'tick', items: { type: 'integer' } }`),
 * written with the unit on its items, where a time is one number; null for a node that is no such list.
 */
function listOfTimes(node: Node): Node | null {
  if (node.type !== 'array' || !clockOfUnit(node.unit)) return null
  const { unit, ...list } = node
  const items = isObject(node.items) ? node.items : {}
  const numbers = items.type === undefined || ['array', 'integer', 'number'].includes(String(items.type))
  return { ...list, items: numbers ? { unit, ...items } : items }
}

/** What a JSON Schema node that is one time counts: by its `unit`, its `x-khp-type`, or a `$ref` to the type; null when it is none. The `unit` of a list is its numbers' ({@link listOfTimes}). */
function clockOf(node: Node): Clock | null {
  if (node.type === 'array') return null
  const referred = typeof node.$ref === 'string' ? clockOfType(/kdm\.(?:Tick|Beat)$/.exec(node.$ref)?.[0]) : null
  return clockOfUnit(node.unit) ?? clockOfType(node['x-khp-type']) ?? referred
}

/** The same for a definition in the description language. */
const clockOfDef = (def: Node): Clock | null => clockOfType(def.type) ?? clockOfUnit(def.unit)

/** The shared type a node names (`x-khp-type` in a JSON Schema, `type` in a description) when it holds times. */
const sharedOf = (name: unknown): Node | null => (typeof name === 'string' ? ((TIMED_SHARED_TYPES[name] ?? MUSIC_SHARED_TYPES[name] ?? null) as Node | null) : null)

/** Whether a JSON Schema node holds a time anywhere. */
export function holdsTime(node: unknown, depth = 0): boolean {
  if (depth > 32) return false
  if (Array.isArray(node)) return node.some((item) => holdsTime(item, depth + 1))
  if (!isObject(node)) return false
  if (clockOf(node) || sharedOf(node['x-khp-type']) || clockOfType(node.type)) return true
  const list = listOfTimes(node)
  if (list) return holdsTime(list, depth + 1)
  return Object.entries(node).some(([key, inner]) => key !== 'description' && holdsTime(inner, depth + 1))
}

/** How a description describes its member `key`: `members`, `entries`, then the longest prefix. */
function describedMember(def: Node, key: string): Node | null {
  const members = isObject(def.members) ? def.members : null
  if (members && isObject(members[key])) return members[key] as Node
  const entries = isObject(def.entries) ? def.entries : null
  if (entries && (isObject(entries[key]) || isObject(entries['*']))) return (entries[key] ?? entries['*']) as Node
  const prefixes = isObject(def.prefixes) ? Object.entries(def.prefixes).filter(([prefix]) => key.startsWith(prefix)) : []
  prefixes.sort(([a], [b]) => b.length - a.length)
  return prefixes.length && isObject(prefixes[0][1]) ? (prefixes[0][1] as Node) : null
}

/** The one of a description's `variants` that `value` takes: by the word in the member `tag` names, else by the member that is called like it, else `*`. */
function variantOf(def: Node, value: Record<string, unknown>): Node | null {
  if (!isObject(def.variants)) return null
  const variants = def.variants
  const name = typeof def.tag === 'string' ? value[def.tag] : Object.keys(variants).find((key) => key !== '*' && key in value)
  const taken = (typeof name === 'string' && name !== '*' && Object.hasOwn(variants, name) ? variants[name] : null) ?? variants['*']
  return isObject(taken) ? (sharedOf(taken.type) ?? taken) : null
}

/** The one schema of a JSON Schema object's open members. */
function openSchema(node: Node): Node | null {
  if (isObject(node.additionalProperties)) return node.additionalProperties as Node
  const patterns = isObject(node.patternProperties) ? Object.values(node.patternProperties) : []
  return patterns.length === 1 && isObject(patterns[0]) ? (patterns[0] as Node) : null
}

type Convert = (value: Json, name: string, clock: Clock) => Json

/** `value` with every time a description `def` marks converted by `convert`. */
function walkDef(def: Node, value: Json, name: string, convert: Convert): Json {
  if (value === null || value === undefined) return value
  const clock = clockOfDef(def)
  if (clock) return convert(value, name, clock)
  const shared = sharedOf(def.type)
  if (shared) return walkDef(shared, value, name, convert)
  if (Array.isArray(value)) return isObject(def.items) ? value.map((item, index) => walkDef(def.items as Node, item, `${name}[${index}]`, convert)) : value
  if (isObject(value)) {
    const variant = variantOf(def, value)
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => {
      const member = describedMember(def, key) ?? (variant && describedMember(variant, key))
      return [key, member ? walkDef(member, inner, `${name}.${key}`, convert) : inner]
    }))
  }
  return value
}

/** `value` with every time a JSON Schema `node` marks converted by `convert`. */
function walk(node: unknown, value: Json, name: string, convert: Convert): Json {
  if (!isObject(node) || value === null || value === undefined) return value
  const clock = clockOf(node)
  if (clock) return convert(value, name, clock)
  const shared = sharedOf(node['x-khp-type'])
  if (shared) return walkDef(shared, value, name, convert)
  const list = listOfTimes(node)
  if (list) return walk(list, value, name, convert)
  const branches = (Array.isArray(node.oneOf) ? node.oneOf : Array.isArray(node.anyOf) ? node.anyOf : null) as Node[] | null
  if (branches) {
    const fits = (branch: Node) =>
      typeof value === 'number' ? clockOf(branch) !== null : Array.isArray(value) ? branch.items !== undefined : isObject(value) ? branch.properties !== undefined || branch['x-khp-type'] !== undefined : false
    const branch = branches.find((item) => isObject(item) && fits(item))
    if (branch) return walk(branch, value, name, convert)
  }
  if (Array.isArray(value)) return isObject(node.items) ? value.map((item, index) => walk(node.items, item, `${name}[${index}]`, convert)) : value
  if (isObject(value)) {
    const properties = isObject(node.properties) ? node.properties : {}
    const open = openSchema(node)
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, walk(properties[key] ?? open, inner, `${name}.${key}`, convert)]))
  }
  return value
}

/** A step's name for an earlier step's object (`$name`) is no time to read: it stays as written. */
const reference = (value: Json) => typeof value === 'string' && value.startsWith('$')

/** The agent's seconds in `params` as ticks, by the command's parameter schema; a wrong form throws, naming it. */
export function paramsInTicks(schema: unknown, params: Record<string, unknown>): Record<string, unknown> {
  const stored: Convert = (value, name, clock) => (reference(value) ? value : clock === 'seconds' ? ticksFromSeconds(value, name) : beatsFromQuarters(value, name))
  return walk(schema, params, 'params', stored) as Record<string, unknown>
}

/** Ticks in `value` (a command's answer, the document's details) as seconds, by its schema. */
export function secondsOut(schema: unknown, value: Json): Json {
  return walk(schema, value, 'value', (stored, _, clock) => (clock === 'seconds' ? secondsFromTicks(stored) : quartersFromBeats(stored)))
}

/** The diagnostics as an agent reads them: each `target.time` in seconds, and a fix's parameters by its command's schema. */
export function diagnosticsOut<T>(diagnostics: T[], paramsSchema: (command: string) => unknown): T[] {
  return diagnostics.map((diagnostic) => {
    if (!isObject(diagnostic)) return diagnostic
    let out: Record<string, unknown> = diagnostic
    if (isObject(out.target) && out.target.time !== undefined) out = { ...out, target: { ...out.target, time: secondsFromTicks(out.target.time) } }
    if (isObject(out.fix) && typeof out.fix.command === 'string' && isObject(out.fix.params)) {
      const schema = paramsSchema(out.fix.command)
      if (schema) out = { ...out, fix: { ...out.fix, params: secondsOut(schema, out.fix.params) } }
    }
    return out as T
  })
}

/** A command's JSON Schema as an agent that speaks seconds is shown it: each time a number of seconds, each position in music one of quarter notes, without the stored range. */
export function asSeconds(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(asSeconds)
  if (!isObject(schema)) return schema
  const node = listOfTimes(schema) ?? schema
  const clock = clockOf(node)
  if (clock) {
    const { minimum: _minimum, maximum: _maximum, $ref: _ref, 'x-khp-type': _type, ...rest } = node
    const [unit, form] = clock === 'seconds'
      ? ['s', "In seconds, on the composition's or sequence's time (a JSON number, `1.5`)."]
      : ['quarter', 'In quarter notes (a JSON number, `1.5`; write a third with four decimals, `0.3333`).']
    return { ...rest, type: 'number', unit, description: typeof node.description === 'string' ? `${node.description} ${form}` : form }
  }
  return Object.fromEntries(Object.entries(node).map(([key, inner]) => [key, key === 'description' ? inner : asSeconds(inner)]))
}

/**
 * The fields of an object model's types that hold times: by type, then by field, each field's description.
 * `alike` names the ones that hold the same time in every type that has a field of that name;
 * `links` the fields that hold other objects, by type and field: a path goes on through them.
 */
export type TimedFields = Map<string, Map<string, Node>> & { alike: ReadonlySet<string>; links: ReadonlyMap<string, ReadonlyMap<string, { one: boolean; of: string }>> }

/** Whether a field's description holds a time anywhere. */
function defHoldsTime(def: unknown, depth = 0): boolean {
  if (depth > 32) return false
  if (Array.isArray(def)) return def.some((item) => defHoldsTime(item, depth + 1))
  if (!isObject(def)) return false
  return clockOfDef(def) !== null || sharedOf(def.type) !== null || Object.entries(def).some(([key, inner]) => key !== 'description' && defHoldsTime(inner, depth + 1))
}

/** `def` with each `type` that names one of the schema's own `definitions` written out in place, a few deep: a definition may name itself. */
function writtenOut(def: unknown, definitions: Node, depth: number): unknown {
  if (Array.isArray(def)) return def.map((item) => writtenOut(item, definitions, depth))
  if (!isObject(def)) return def
  const named = typeof def.type === 'string' && isObject(definitions[def.type]) ? (definitions[def.type] as Node) : null
  const inside = named && depth < 4 ? Object.fromEntries(Object.entries(named).filter(([key]) => key !== 'description').map(([key, inner]) => [key, writtenOut(inner, definitions, depth + 1)])) : {}
  const own = Object.entries(def).filter(([key]) => !(key === 'type' && named) && !(key in inside))
  return { ...inside, ...Object.fromEntries(own.map(([key, inner]) => [key, key === 'description' ? inner : writtenOut(inner, definitions, depth)])) }
}

/** The fields that hold times in what `model/describe` answers. */
export function timedFields(described: Record<string, unknown>): TimedFields {
  const definitions = isObject(described.definitions) ? described.definitions : {}
  const out = new Map<string, Map<string, Node>>()
  /** By a field's name, the times the types hold in one of that name; null for a type that holds none there. */
  const times = new Map<string, Set<string | null>>()
  const links = new Map<string, Map<string, { one: boolean; of: string }>>()
  for (const [type, def] of Object.entries(isObject(described.types) ? described.types : {})) {
    const timed = new Map<string, Node>()
    for (const [name, field] of isObject(def) && isObject(def.fields) ? Object.entries(def.fields) : []) {
      const whole = writtenOut(field, definitions, 0) as Node
      const holds = defHoldsTime(whole)
      if (isObject(field) && typeof field.of === 'string' && ['ref', 'list', 'map'].includes(String(field.kind))) {
        links.set(type, (links.get(type) ?? new Map()).set(name, { one: field.kind === 'ref', of: field.of }))
      }
      if (holds) timed.set(name, whole)
      times.set(name, (times.get(name) ?? new Set()).add(holds ? JSON.stringify({ ...whole, description: undefined }) : null))
    }
    if (timed.size) out.set(type, timed)
  }
  return Object.assign(out, { links, alike: new Set([...times].filter(([, found]) => found.size === 1 && !found.has(null)).map(([name]) => name)) })
}

/** The description of the member or entry `key` of a value `def` describes, where every variant that has it agrees. */
function memberAt(def: Node, key: string): Node | null {
  const whole = sharedOf(def.type) ?? def
  if (isObject(whole.items) && (key === '*' || /^\d+$/.test(key))) return whole.items as Node
  const own = describedMember(whole, key)
  if (own || !isObject(whole.variants)) return own
  const found: Node[] = []
  for (const variant of Object.values(whole.variants)) {
    const member = isObject(variant) ? describedMember(sharedOf(variant.type) ?? variant, key) : null
    if (member) found.push(member)
  }
  return found.length > 0 && found.every((other) => JSON.stringify(other) === JSON.stringify(found[0])) ? found[0] : null
}

/**
 * What a `set` or a `map.set` writes to: its field, and the way on from there (`range.duration`, `clips/0/start`, an entry's key).
 * A dot parts a path; a slash does where that leads to nothing, since a key of a map may have one in it.
 */
function placeOf(op: Record<string, unknown>, fields: TimedFields): string[] | null {
  if (typeof op.field !== 'string') return null
  if (op.op === 'set') {
    const dotted = op.field.split('.')
    return op.field.includes('/') && !defsAt(fields, dotted).length ? op.field.split(/[./]/) : dotted
  }
  return op.op === 'map.set' && typeof op.key === 'string' ? [op.field, op.key] : null
}

/** The description of the time, or of the value with times in it, at `place` from an object of the type `type`. */
function defAt(fields: TimedFields, type: string, place: string[]): Node | null {
  let of: string | null = type
  let def: Node | null = null
  for (let at = 0; at < place.length; at += 1) {
    if (def) {
      def = memberAt(def, place[at])
    } else if (of !== null) {
      const link: { one: boolean; of: string } | undefined = fields.links.get(of)?.get(place[at])
      def = fields.get(of)?.get(place[at]) ?? null
      of = link?.of ?? null
      // Past the item's index or the entry's key.
      if (!def && link && !link.one) at += 1
    }
    if (!def && of === null) return null
  }
  return def
}

/** The description at `place` from each type that has one there. */
function defsAt(fields: TimedFields, place: string[]): Node[] {
  const types = new Set([...fields.keys(), ...fields.links.keys()])
  return [...types].map((type) => defAt(fields, type, place)).filter((def): def is Node => def !== null)
}

/** Whether a `set` or a `map.set` writes a time in some type of the model, and not the same one in every type that has the field: the type of the object says what it is. */
const askedOfType = (op: Record<string, unknown>, fields: TimedFields): boolean => {
  const place = placeOf(op, fields)
  return place !== null && !fields.alike.has(place[0]) && defsAt(fields, place).length > 0
}

/**
 * The type of the object each `set` and `map.set` of `ops` writes to, where the field alone does not say whether it holds a time:
 * that of the object an earlier operation of the batch makes, else what `typeOf` answers for the target
 * (undefined: it is not known).
 */
export function typesSet(ops: Array<Record<string, unknown>>, fields: TimedFields, typeOf: (target: string) => Promise<string | undefined>): Promise<Array<string | undefined>> {
  return Promise.all(ops.map(async (op, index) => {
    const { target } = op
    if (!askedOfType(op, fields) || typeof target !== 'string') return undefined
    const made = ops.slice(0, index).reverse().find((before) => before.op === 'create' && (before.ref === target || before.id === target))
    return made ? String(made.type) : typeOf(target)
  }))
}

/**
 * A batch's operation with the agent's seconds as ticks: a command's parameters by its schema, a
 * `create`'s fields by its type, the value of a `set` or a `map.set` by the type `type` of the object it writes to
 * ({@link typesSet}). A wrong form throws, naming it, and so does a write to an object whose type has to be
 * known and is not.
 */
export function opInTicks(op: Record<string, unknown>, fields: TimedFields, paramsSchema: (command: string) => unknown, type?: string): Record<string, unknown> {
  const stored = (def: Node, value: Json, name: string) => walkDef(def, value, name, (time, at, clock) => (reference(time) ? time : clock === 'seconds' ? ticksFromSeconds(time, at) : beatsFromQuarters(time, at)))
  if (op.op === 'command') {
    const schema = typeof op.id === 'string' ? paramsSchema(op.id) : null
    return schema && isObject(op.params) ? { ...op, params: paramsInTicks(schema, op.params) } : op
  }
  if (op.op === 'create' && isObject(op.fields)) {
    const timed = fields.get(String(op.type))
    return timed ? { ...op, fields: Object.fromEntries(Object.entries(op.fields).map(([name, value]) => [name, timed.has(name) ? stored(timed.get(name)!, value, name) : value])) } : op
  }
  const place = placeOf(op, fields)
  if (place) {
    const field = place.join('.')
    if (askedOfType(op, fields) && type === undefined) throw new Error(`\`${field}\` is a time in objects of some types and not of others, and the type of \`${String(op.target)}\` is not known here: give the object by an id the document has`)
    const timed = type === undefined ? defsAt(fields, place)[0] : defAt(fields, type, place)
    return timed ? { ...op, value: stored(timed, op.value, field) } : op
  }
  return op
}

/** The objects a batch loaded, their times in seconds. */
export function objectsOut<T extends { type: string; fields: Record<string, unknown> }>(objects: T[], fields: TimedFields): T[] {
  return objects.map((object) => {
    const timed = fields.get(object.type)
    if (!timed || !isObject(object.fields)) return object
    const seconds: Convert = (value, _, clock) => (clock === 'seconds' ? secondsFromTicks(value) : quartersFromBeats(value))
    return { ...object, fields: Object.fromEntries(Object.entries(object.fields).map(([name, value]) => [name, timed.has(name) ? walkDef(timed.get(name)!, value, name, seconds) : value])) }
  })
}
