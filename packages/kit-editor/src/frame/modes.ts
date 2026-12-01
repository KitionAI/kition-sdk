/**
 * The editor's display modes (Kit UI protocol section 9, display modes): the two modes, what the
 * host allows and presets (`ui.modes`), the person's stored choice, and which mode fits the
 * editor's width. Pure functions over plain values; no React.
 */
import type { KitDisplayMode } from '@kition/kit-ui-protocol'

export type DisplayMode = KitDisplayMode

export const DISPLAY_MODES: readonly DisplayMode[] = ['menus', 'classic']

/** The narrowest editor that shows Classic's ribbon; narrower, it steps down to Menus. */
export const CLASSIC_MIN_WIDTH = 720

export function isDisplayMode(value: unknown): value is DisplayMode {
  return typeof value === 'string' && (DISPLAY_MODES as readonly string[]).includes(value)
}

/** A `kit.json` `ui.display` or a stored mode (JSON or storage, so checked at runtime); null when absent or not a mode. */
export function validDisplay(value: unknown): DisplayMode | null {
  return isDisplayMode(value) ? value : null
}

export function modeStorageKey(kit: string) {
  return `kui.mode.${kit}`
}

/** The person's stored mode for `kit`; null when none, unreadable, or no storage (a sandboxed frame). */
export function readStoredMode(kit: string): DisplayMode | null {
  try {
    return validDisplay(localStorage.getItem(modeStorageKey(kit)))
  } catch {
    return null
  }
}

/** Keeps the person's mode for `kit`; without storage the choice lasts for this page only. */
export function writeStoredMode(kit: string, mode: DisplayMode) {
  try {
    localStorage.setItem(modeStorageKey(kit), mode)
  } catch {
    // No storage (disabled, full, or a sandboxed frame): the editor still shows the mode.
  }
}

/** The host's `ui.modes`, parsed: null `allowed` allows every mode, null `default` presets none. */
export type ModeRules = { allowed: readonly DisplayMode[] | null; default: DisplayMode | null }

export const NO_MODE_RULES: ModeRules = Object.freeze({ allowed: null, default: null })

/** The modes the person may choose, in `DISPLAY_MODES` order: every mode unless the host lists some. */
export function allowedModes(rules: ModeRules): readonly DisplayMode[] {
  const listed = rules.allowed
  return listed?.length ? DISPLAY_MODES.filter((mode) => listed.includes(mode)) : DISPLAY_MODES
}

/**
 * The mode the editor shows before fitting (UI-C7): the person's stored choice, else the host's
 * preset, else Menus for a read-only document, else the kit's default, else Classic, each only
 * when the host allows it; failing all, the first allowed mode.
 */
export function chosenMode({ stored, rules, kit, readOnly }: { stored: DisplayMode | null; rules: ModeRules; kit: DisplayMode | null; readOnly: boolean }): DisplayMode {
  const allowed = allowedModes(rules)
  const candidates: Array<DisplayMode | null> = [stored, rules.default, readOnly ? 'menus' : null, kit, 'classic']
  for (const mode of candidates) if (mode && allowed.includes(mode)) return mode
  return allowed[0] ?? 'menus'
}

/** The editor width Classic's ribbon needed when last shown, for the selected tab. */
export type ModeNeeds = { classic?: number }

/**
 * The mode that fits `width` (UI-C8): Classic steps down to Menus when `width` is under
 * `CLASSIC_MIN_WIDTH` or under what its ribbon, drawn as small as it gives way, last measured;
 * Menus always fits. When the host does not allow Menus, Classic shows (and scrolls).
 */
export function stepDown(chosen: DisplayMode, width: number, needs: ModeNeeds, allowed: readonly DisplayMode[]): DisplayMode {
  if (chosen === 'menus' || !allowed.includes('menus')) return chosen
  return width >= Math.max(CLASSIC_MIN_WIDTH, needs.classic ?? 0) ? 'classic' : 'menus'
}
