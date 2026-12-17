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
 * Kition's own tools convert before they reach the editor; an agent that reaches the editor
 * directly (an embedding page's agent, a test through the development host) says it speaks seconds
 * with `times: "seconds"` on `ai/run`, `ai/inspect` and `document/check`, and this module converts.
 */

/** Ticks in a second (`kition_kdm::tick::TICKS_PER_SECOND`). */
export const TICKS_PER_SECOND = 254_016_000_000n
/** The largest magnitude of a time in ticks: 2^53. */
const MAX_TICKS = 2n ** 53n

/** The shared types that hold times, in the description language (schemas/shared-types.json). */
export const TIMED_SHARED_TYPES: Readonly<Record<string, Record<string, unknown>>> = {
  'kdm.Tick': { kind: 'integer', unit: 'tick' },
  'kdm.TimeRange': { members: { start: { type: 'kdm.Tick' }, duration: { type: 'kdm.Tick', minimum: 0 } } },
  'kdm.Keys': { items: { members: { time: { type: 'kdm.Tick' }, value: { kind: 'any' }, easing: { type: 'kdm.Easing', optional: true } } } },
  // A comment anchor's `time` (a frame of a timeline); its other members hold no time.
  'kdm.CommentAnchor': { members: { time: { type: 'kdm.Tick', optional: true } } },
}

type Json = unknown
type Node = Record<string, unknown>

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The tick the agent's `seconds` names (the nearest, a half rounded away from zero), read exactly from its decimal text. */
export function ticksFromSeconds(value: Json, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`\`${name}\` is a time: a time is a JSON number of seconds (\`1.5\`), not ${JSON.stringify(value)}`)
  const text = String(value)
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text)
  if (!match) throw new Error(`\`${name}\` is a time: \`${text}\` is not a number of seconds`)
  const [, sign, whole, fraction = '', exponent = '0'] = match
  const digits = BigInt(`${whole}${fraction}`)
  const power = Number(exponent) - fraction.length
  // digits × 10^power seconds, × TICKS_PER_SECOND, to the nearest tick.
  let magnitude: bigint
  if (power >= 0) magnitude = digits * TICKS_PER_SECOND * 10n ** BigInt(power)
  else {
    const denominator = 10n ** BigInt(-power)
    // ⌈⌊2 × ticks⌋ / 2⌉: the nearest tick, half a tick rounded away from zero.
    const twice = (2n * digits * TICKS_PER_SECOND) / denominator
    magnitude = (twice + 1n) / 2n
  }
  if (magnitude > MAX_TICKS) throw new Error(`\`${name}\` is a time: at most ${MAX_TICKS} ticks either way (about 9.85 hours), not ${text} seconds`)
  return Number(sign === '-' ? -magnitude : magnitude)
}

/** `units` × 10^-places as a decimal without trailing zeros. */
function decimal(units: bigint, places: number): string {
  const negative = units < 0n
  const digits = (negative ? -units : units).toString().padStart(places + 1, '0')
  const whole = places ? digits.slice(0, -places) : digits
  const fraction = places ? digits.slice(-places).replace(/0+$/, '') : ''
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`
}

/** The seconds an agent reads for `ticks`: the shortest decimal (at most 12 places) that reads back as the same tick. */
export function secondsFromTicks(value: Json): Json {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) && Math.abs(value) !== Number(MAX_TICKS)) return value
  const ticks = BigInt(value)
  for (let places = 0; places <= 12; places += 1) {
    const scaled = ticks * 10n ** BigInt(places)
    let units = scaled / TICKS_PER_SECOND
    const remainder = scaled % TICKS_PER_SECOND
    if (2n * (remainder < 0n ? -remainder : remainder) >= TICKS_PER_SECOND) units += scaled < 0n ? -1n : 1n
    const text = decimal(units, places)
    try {
      if (BigInt(ticksFromSeconds(Number(text), 'time')) === ticks) return Number(text)
    } catch {
      // Out of range: try more places.
    }
  }
  return Number(decimal((ticks * 10n ** 12n) / TICKS_PER_SECOND, 12))
}

/** Whether a JSON Schema node is one time: `unit: tick`, `x-khp-type: kdm.Tick`, or a `$ref` to it. */
function isTime(node: Node): boolean {
  return node.unit === 'tick' || node['x-khp-type'] === 'kdm.Tick' || (typeof node.$ref === 'string' && node.$ref.endsWith('kdm.Tick'))
}

/** A definition in the description language that is one time. */
const isTimeDef = (def: Node) => def.type === 'kdm.Tick' || def.unit === 'tick'

/** The shared type a node names (`x-khp-type` in a JSON Schema, `type` in a description) when it holds times. */
const sharedOf = (name: unknown): Node | null => (typeof name === 'string' && name in TIMED_SHARED_TYPES ? (TIMED_SHARED_TYPES[name] as Node) : null)

/** Whether a JSON Schema node holds a time anywhere. */
export function holdsTime(node: unknown, depth = 0): boolean {
  if (depth > 32) return false
  if (Array.isArray(node)) return node.some((item) => holdsTime(item, depth + 1))
  if (!isObject(node)) return false
  if (isTime(node) || sharedOf(node['x-khp-type']) || (node.type === 'kdm.Tick')) return true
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

type Convert = (value: Json, name: string) => Json

/** `value` with every time a description `def` marks converted by `convert`. */
function walkDef(def: Node, value: Json, name: string, convert: Convert): Json {
  if (value === null || value === undefined) return value
  if (isTimeDef(def)) return convert(value, name)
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
  if (isTime(node)) return convert(value, name)
  const shared = sharedOf(node['x-khp-type'])
  if (shared) return walkDef(shared, value, name, convert)
  const branches = (Array.isArray(node.oneOf) ? node.oneOf : Array.isArray(node.anyOf) ? node.anyOf : null) as Node[] | null
  if (branches) {
    const fits = (branch: Node) =>
      typeof value === 'number' ? isTime(branch) : Array.isArray(value) ? branch.items !== undefined : isObject(value) ? branch.properties !== undefined || branch['x-khp-type'] !== undefined : false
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
  return walk(schema, params, 'params', (value, name) => (reference(value) ? value : ticksFromSeconds(value, name))) as Record<string, unknown>
}

/** Ticks in `value` (a command's answer, the document's details) as seconds, by its schema. */
export function secondsOut(schema: unknown, value: Json): Json {
  return walk(schema, value, 'value', (ticks) => secondsFromTicks(ticks))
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
