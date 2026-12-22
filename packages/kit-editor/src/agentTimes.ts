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
 *   as the same tick; so is a diagnostic's `target.time` and its fix's parameters.
 *
 * A position in music (`"unit": "beat"`, `kdm.Beat`, and `kdm.MusicMap`, which holds them) passes the
 * same way at the same places: the agent's number is quarter notes, the kit's is beat units, 10,080 a
 * quarter note.
 *
 * Kition's own tools convert before they reach the editor; an agent that reaches the editor
 * directly (an embedding page's agent, a test through the development host) says it speaks seconds
 * with `times: "seconds"` on `ai/run`, `ai/inspect` and `document/check`, and this module converts.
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
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => {
      const member = describedMember(def, key)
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
