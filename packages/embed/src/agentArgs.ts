/**
 * An agent's argument against what its tool's `inputSchema` declares for it: the part of JSON Schema
 * the agent port's tools use (`type`, bounds, `items`, `properties`, `required`).
 */
type Schema = Record<string, unknown>

/** What each `type` is called, and what holds it. */
const TYPES: Record<string, [name: string, holds: (value: unknown) => boolean]> = {
  boolean: ['`true` or `false` (a JSON boolean)', (value) => typeof value === 'boolean'],
  integer: ['a whole number', (value) => Number.isSafeInteger(value)],
  string: ['a string', (value) => typeof value === 'string'],
  array: ['a list', Array.isArray],
  object: ['an object', (value) => typeof value === 'object' && value !== null && !Array.isArray(value)],
}

type Bounds = { minimum?: number; maximum?: number; minItems?: number; maxItems?: number }

/** Why `value`, the argument (or a member of one) called `at`, does not fit `schema`; null when it does. */
export function misfit(schema: Schema, value: unknown, at: string): string | null {
  const known = TYPES[schema.type as string]
  if (known) {
    const [name, holds] = known
    const { minimum, maximum, minItems, maxItems } = schema as Bounds
    const bounds = maxItems !== undefined ? ` of ${minItems === undefined ? 'at most' : `${minItems} to`} ${maxItems}` : maximum !== undefined ? ` from ${minimum} to ${maximum}` : ''
    const takes = `\`${at}\` is ${name}${bounds}`
    if (!holds(value)) return `${takes}, not ${JSON.stringify(value)}`
    if (Array.isArray(value) && (value.length < (minItems ?? 0) || value.length > (maxItems ?? Infinity))) return `${takes}, not of ${value.length}`
    if (typeof value === 'number' && (value < (minimum ?? -Infinity) || value > (maximum ?? Infinity))) return `${takes}, not ${value}`
  }
  if (Array.isArray(value)) {
    if (!schema.items) return null
    for (const [index, item] of value.entries()) {
      const wrong = misfit(schema.items as Schema, item, `${at}[${index}]`)
      if (wrong) return wrong
    }
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const members = value as Record<string, unknown>
  const missing = ((schema.required ?? []) as string[]).find((name) => members[name] == null)
  if (missing !== undefined) return `\`${at}\` has no \`${missing}\``
  for (const [name, member] of Object.entries((schema.properties ?? {}) as Record<string, Schema>)) {
    const wrong = members[name] == null ? null : misfit(member, members[name], `${at}.${name}`)
    if (wrong) return wrong
  }
  return null
}
