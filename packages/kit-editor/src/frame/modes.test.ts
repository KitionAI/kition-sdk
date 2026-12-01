// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { CLASSIC_MIN_WIDTH, DISPLAY_MODES, NO_MODE_RULES, allowedModes, chosenMode, isDisplayMode, modeStorageKey, readStoredMode, stepDown, validDisplay, writeStoredMode } from './modes'

beforeEach(() => localStorage.clear())

describe('display modes', () => {
  it('knows the two modes, and nothing else', () => {
    expect(DISPLAY_MODES).toEqual(['menus', 'classic'])
    expect(['menus', 'classic', 'line', 'focus', 'ribbon', 3].map(isDisplayMode)).toEqual([true, true, false, false, false, false])
    expect(['classic', 'line', 'focus', undefined].map(validDisplay)).toEqual(['classic', null, null, null])
  })

  it('allows every mode unless the host lists some, in the modes order', () => {
    expect(allowedModes(NO_MODE_RULES)).toEqual(DISPLAY_MODES)
    expect(allowedModes({ allowed: [], default: null })).toEqual(DISPLAY_MODES)
    expect(allowedModes({ allowed: ['classic', 'menus'], default: null })).toEqual(['menus', 'classic'])
  })

  it('opens in the stored choice, else the host preset, else Menus when read-only, else the kit default, else Classic', () => {
    const base = { stored: null, rules: NO_MODE_RULES, kit: null, readOnly: false }
    expect(chosenMode(base)).toBe('classic')
    expect(chosenMode({ ...base, readOnly: true })).toBe('menus')
    expect(chosenMode({ ...base, kit: 'menus' })).toBe('menus')
    expect(chosenMode({ ...base, kit: 'classic', readOnly: true })).toBe('menus')
    expect(chosenMode({ ...base, kit: 'menus', rules: { allowed: null, default: 'classic' } })).toBe('classic')
    expect(chosenMode({ ...base, stored: 'menus', rules: { allowed: null, default: 'classic' } })).toBe('menus')
    // A stored or preset mode the host does not allow is skipped.
    expect(chosenMode({ ...base, stored: 'menus', kit: 'menus', rules: { allowed: ['classic'], default: 'menus' } })).toBe('classic')
    expect(chosenMode({ ...base, readOnly: true, rules: { allowed: ['classic'], default: null } })).toBe('classic')
  })

  it('stores Menus or Classic per kit, and reads nothing else', () => {
    expect(modeStorageKey('kit.doc')).toBe('kui.mode.kit.doc')
    writeStoredMode('kit.doc', 'classic')
    expect(localStorage.getItem('kui.mode.kit.doc')).toBe('classic')
    expect(readStoredMode('kit.doc')).toBe('classic')
    expect(readStoredMode('kit.sheet')).toBeNull()
    for (const old of ['line', 'focus']) {
      localStorage.setItem('kui.mode.kit.sheet', old)
      expect(readStoredMode('kit.sheet')).toBeNull()
    }
  })

  it('steps Classic down to Menus while it does not fit, unless the host does not allow Menus', () => {
    const all = DISPLAY_MODES
    expect(stepDown('classic', 1440, {}, all)).toBe('classic')
    expect(stepDown('classic', CLASSIC_MIN_WIDTH - 1, {}, all)).toBe('menus')
    expect(stepDown('classic', 1000, { classic: 1300 }, all)).toBe('menus')
    expect(stepDown('classic', 1300, { classic: 1200 }, all)).toBe('classic')
    expect(stepDown('menus', 1440, {}, all)).toBe('menus')
    // Menus is not allowed: Classic shows, and scrolls.
    expect(stepDown('classic', 500, {}, ['classic'])).toBe('classic')
  })
})
