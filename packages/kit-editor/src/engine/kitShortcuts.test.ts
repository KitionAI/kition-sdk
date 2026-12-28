// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { RESERVED_SHORTCUTS, bindableShortcut, commandForShortcut, shortcutMatches } from './kitShortcuts'
import type { KitCommand } from './kitModule'

describe('reserved shortcuts', () => {
  it("names Kition's own keys, which no kit command takes", () => {
    for (const shortcut of ['Cmd+N', 'Cmd+W', 'Cmd+O', 'Cmd+P', 'Cmd+Q', 'Cmd+,', 'Cmd+S', 'Cmd+Shift+S', 'Cmd+T', 'Cmd+.']) {
      expect(RESERVED_SHORTCUTS.has(shortcut)).toBe(true)
      expect(bindableShortcut(shortcut)).toBe(false)
    }
    expect(bindableShortcut('Cmd+K')).toBe(true)
    expect(bindableShortcut('K')).toBe(false)
  })

  it('matches a key event the way a kit writes the shortcut', () => {
    const event = { key: 'w', code: 'KeyW', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }
    expect(shortcutMatches('Cmd+W', event, true)).toBe(true)
    expect(shortcutMatches('Cmd+W', event, false)).toBe(false)
  })
})

describe('letters on other keyboard layouts (regressions/issue-shortcut-letters-by-layout)', () => {
  const command = (id: string, shortcut: string) => ({ id, title: id, description: null, group: '', mutates: true, enabled: true, menu: [], shortcut }) as unknown as KitCommand
  const commands = [command('edit.redo', 'Cmd+Shift+Z'), command('edit.undo', 'Cmd+Z'), command('edit.selectAll', 'Cmd+A'), command('text.quote', 'Cmd+;'), command('text.math', 'Cmd+M'), command('text.y', 'Cmd+Y')]
  const press = (key: string, code: string, held: { shiftKey?: boolean; altKey?: boolean } = {}) => {
    const mac = commandForShortcut(commands, { key, code, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, ...held }, true)?.id
    const other = commandForShortcut(commands, { key, code, metaKey: false, ctrlKey: true, shiftKey: false, altKey: false, ...held }, false)?.id
    expect(other).toBe(mac)
    return mac
  }

  it('are the letters typed, not the places of a US keyboard', () => {
    // French: Z and W, A and Q change places, and M is where a US keyboard has a semicolon.
    expect(press('z', 'KeyW')).toBe('edit.undo')
    expect(press('Z', 'KeyW', { shiftKey: true })).toBe('edit.redo')
    expect(press('a', 'KeyQ')).toBe('edit.selectAll')
    expect(press('m', 'Semicolon')).toBe('text.math')
    expect(press('w', 'KeyZ')).toBeUndefined()
    expect(press('q', 'KeyA')).toBeUndefined()
    // German: Z and Y change places.
    expect(press('z', 'KeyY')).toBe('edit.undo')
    expect(press('y', 'KeyZ')).toBe('text.y')
    // US, with and without Caps Lock.
    expect(press('z', 'KeyZ')).toBe('edit.undo')
    expect(press('Z', 'KeyZ')).toBe('edit.undo')
    expect(press(';', 'Semicolon')).toBe('text.quote')
  })

  it('are the places of a US keyboard where the layout types no Latin letter', () => {
    expect(press('\u044f', 'KeyZ')).toBe('edit.undo')
    expect(press('\u0444', 'KeyA')).toBe('edit.selectAll')
    expect(press('Process', 'KeyZ')).toBe('edit.undo')
    // Option on a Mac types a sign.
    expect(shortcutMatches('Cmd+Alt+M', { key: '\u00b5', code: 'KeyM', metaKey: true, ctrlKey: false, shiftKey: false, altKey: true }, true)).toBe(true)
  })

  it("leave Kition's own keys to the letters typed too", () => {
    const undo = { key: 'z', code: 'KeyW', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }
    expect([...RESERVED_SHORTCUTS].filter((shortcut) => shortcutMatches(shortcut, undo, true))).toEqual([])
    expect(shortcutMatches('Cmd+W', { ...undo, key: 'w', code: 'KeyZ' }, true)).toBe(true)
  })
})

describe('Ctrl+ shortcuts off a Mac (Stage S of sheet usable by hand)', () => {
  const ctrlEnter = { key: 'Enter', code: 'Enter', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false }
  const command = (id: string, shortcut: string) => ({ id, title: id, description: null, group: '', mutates: true, enabled: true, menu: [], shortcut }) as unknown as KitCommand

  it('are the Control key by default, which no key off a Mac matches; with primary, Ctrl', () => {
    expect(shortcutMatches('Ctrl+Enter', ctrlEnter, false)).toBe(false)
    expect(shortcutMatches('Ctrl+Enter', ctrlEnter, false, false, 'primary')).toBe(true)
    expect(shortcutMatches('Ctrl+Shift+Enter', ctrlEnter, false, false, 'primary')).toBe(false)
    // On a Mac Ctrl stays the Control key either way.
    expect(shortcutMatches('Ctrl+Enter', ctrlEnter, true, false, 'primary')).toBe(true)
    expect(shortcutMatches('Ctrl+Enter', { ...ctrlEnter, metaKey: true }, true, false, 'primary')).toBe(false)
    // A shortcut with both stays unpressable off a Mac.
    expect(shortcutMatches('Ctrl+Cmd+V', { ...ctrlEnter, key: 'v', code: 'KeyV' }, false, false, 'primary')).toBe(false)
  })

  it('lose to a Cmd+ shortcut of the same key', () => {
    const commands = [command('range.fill', 'Ctrl+Enter'), command('edit.fill', 'Cmd+Enter')]
    expect(commandForShortcut(commands, ctrlEnter, false, 'primary')?.id).toBe('edit.fill')
    expect(commandForShortcut([commands[0]], ctrlEnter, false, 'primary')?.id).toBe('range.fill')
    expect(commandForShortcut([commands[0]], ctrlEnter, false)).toBeUndefined()
  })
})
