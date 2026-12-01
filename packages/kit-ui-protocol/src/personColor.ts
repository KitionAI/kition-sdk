/** Stable sRGB colors for collaborators, in collision-probing order. */
export const PERSON_COLORS: readonly string[] = Object.freeze([
  '#ce4054', '#278457', '#506ada', '#b75616', '#9660c6', '#008395', '#aa637e', '#7c812b', '#ba476f', '#4276a8',
  '#93703e', '#6671ab', '#338c34', '#ba4e99', '#2c8480', '#ac6812', '#8261b4', '#d1512c', '#657a67', '#5c7c9b',
])

/** The principal's base color, or its assignment given the host's existing document roster. */
export function personColor(principal: string, assigned?: ReadonlyMap<string, string>): string {
  const existing = assigned?.get(principal)
  if (existing) return existing

  // FNV-1a over UTF-8, unsigned 32-bit arithmetic on every byte.
  let hash = 2166136261
  for (const byte of new TextEncoder().encode(principal)) hash = Math.imul(hash ^ byte, 16777619)
  const start = (hash >>> 0) % PERSON_COLORS.length
  if (assigned?.size) {
    const used = new Set(Array.from(assigned.values(), color => color.toLowerCase()))
    for (let step = 0; step < PERSON_COLORS.length; step++) {
      const color = PERSON_COLORS[(start + step) % PERSON_COLORS.length]!
      if (!used.has(color)) return color
    }
  }
  return PERSON_COLORS[start]!
}

const HEX = /^#[0-9a-f]{6}$/i

/** An opaque CSS color as sRGB hex, for drawing and contrast measurements. */
export function opaqueColor(value: string): string | null {
  if (HEX.test(value)) return value.toLowerCase()
  if (/^#[0-9a-f]{3}$/i.test(value)) return '#' + [...value.slice(1)].map(channel => channel + channel).join('').toLowerCase()
  if (!value || typeof document === 'undefined' || typeof CSS === 'undefined' || !CSS.supports('color', value)) return null
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return null
  context.fillStyle = '#010203'
  context.fillStyle = value
  const resolved = String(context.fillStyle)
  // Invalid or unresolved CSS leaves the previous fillStyle intact.
  context.fillStyle = '#040506'
  context.fillStyle = value
  return context.fillStyle === resolved && HEX.test(resolved) ? resolved.toLowerCase() : null
}

/** Display color for an author, lease holder or people-list entry. */
export function colourOf(principal: string, sent?: string): string {
  return opaqueColor(sent?.trim() ?? '') ?? personColor(principal)
}
