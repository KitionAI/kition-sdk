/**
 * A colour as every kit reads and writes it, the shared type `kdm.Color`: one base, named by the
 * member that holds it (`{ rgb: "#2E6FD8" }`, `{ theme: "accent1" }`, `{ gray: 0.5 }`), then
 * `alpha` (0 to 1) when below 1, then `mods` when there are any. Commands take it and reads give
 * it in this form only; a bare `"#RRGGBB"` string is not a colour.
 */
export type Color = ColorBase & { alpha?: number; mods?: Array<[string, number?]> }

/** The bases a colour has: exactly one of these members. */
export type ColorBase =
  | { rgb: string }
  | { rgbFloat: [number, number, number] }
  | { theme: string }
  | { preset: string }
  | { auto: true }
  | { cmyk: [number, number, number, number] }
  | { gray: number }
  | { lab: [number, number, number] }
  | { spot: string; fallback: Color }
  | { index: number }
  | { byLayer: true }
  | { byBlock: true }

/** The colour `#RRGGBB` (a colour grid's pick) as a colour. */
export function rgbColor(hex: string): Color {
  return { rgb: hex.toUpperCase() }
}

/**
 * The colour as CSS for a swatch: `#RRGGBB` for an sRGB, grey or floating-point colour;
 * `undefined` for one whose look depends on the document (a theme slot, a spot colour's
 * ink, an index), which the kit draws itself.
 */
export function colorCss(color: Color | null | undefined): string | undefined {
  if (!color) return undefined
  const hex = (r: number, g: number, b: number) =>
    `#${[r, g, b].map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`
  if ('rgb' in color) return color.rgb
  if ('rgbFloat' in color) return hex(...color.rgbFloat)
  if ('gray' in color) return hex(color.gray, color.gray, color.gray)
  return undefined
}
