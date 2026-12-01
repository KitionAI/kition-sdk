/**
 * The default keys of KitCommon's shared actions (CM-T1, CM-S2, CM-S7, CM-S8) and which of them a
 * kit's own commands hold (CM-T4): a shared action never takes a key a command of the kit binds on
 * the platform it runs on. That action then has no key in the kit; its menu row, its button and the
 * list of shortcuts still reach it. Decided from the kit's command list, per platform (Mod is Cmd
 * on a Mac and Ctrl elsewhere), never from a table kept by hand.
 */
import type { KitCommand } from './engine/kitModule'
import { commandForShortcut, type CtrlShortcuts } from './engine/kitShortcuts'

/**
 * A shared action's default key, written as kits write keys (`Cmd` is the main modifier: Ctrl off
 * a Mac). `commands` are the ids that are this action, whose own binding of the key is no clash;
 * `offMac` keys exist only off a Mac (Ctrl+H, which a Mac keeps for Hide).
 */
export type SharedKey = { id: string; label: string; shortcut: string; commands: readonly string[]; offMac?: boolean }

/** The shared actions' default keys, in the order the list of shortcuts shows them. */
export const SHARED_KEYS: readonly SharedKey[] = [
  { id: 'palette', label: 'commandPalette', shortcut: 'Cmd+Shift+P', commands: [] },
  { id: 'export', label: 'commonExport', shortcut: 'Cmd+Shift+E', commands: ['file.export'] },
  { id: 'print', label: 'commonPrint', shortcut: 'Cmd+P', commands: ['file.print'] },
  { id: 'newComment', label: 'commonNewComment', shortcut: 'Cmd+Alt+M', commands: ['comment.add'] },
  { id: 'find', label: 'commonFind', shortcut: 'Cmd+F', commands: ['edit.find'] },
  { id: 'replace', label: 'commonReplace', shortcut: 'Cmd+Alt+F', commands: ['edit.replace', 'edit.find'] },
  { id: 'replaceH', label: 'commonReplace', shortcut: 'Cmd+H', commands: ['edit.replace', 'edit.find'], offMac: true },
  { id: 'findNext', label: 'findNext', shortcut: 'Cmd+G', commands: ['edit.find'] },
  { id: 'findNextF3', label: 'findNext', shortcut: 'F3', commands: ['edit.find'] },
  { id: 'findPrevious', label: 'findPrevious', shortcut: 'Cmd+Shift+G', commands: ['edit.find'] },
  { id: 'findPreviousF3', label: 'findPrevious', shortcut: 'Shift+F3', commands: ['edit.find'] },
  { id: 'fit', label: 'fit', shortcut: 'Cmd+0', commands: ['view.zoomToFit'] },
  { id: 'zoomIn', label: 'zoomIn', shortcut: 'Cmd+=', commands: ['view.zoomIn'] },
  { id: 'zoomOut', label: 'zoomOut', shortcut: 'Cmd+-', commands: ['view.zoomOut'] },
]

const CODES: Record<string, string> = { '=': 'Equal', '-': 'Minus', ',': 'Comma', '.': 'Period', '/': 'Slash' }

/** The key event `shortcut` is on a platform: what a person presses for it. */
export function keyEventOf(shortcut: string, mac: boolean) {
  const parts = shortcut.split('+')
  const key = parts.pop() ?? ''
  const mods = new Set(parts)
  const code = /^[A-Za-z]$/.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : (CODES[key] ?? key)
  return { key: key.length === 1 ? key.toLowerCase() : key, code, metaKey: mac && mods.has('Cmd'), ctrlKey: (!mac && mods.has('Cmd')) || mods.has('Ctrl'), shiftKey: mods.has('Shift'), altKey: mods.has('Alt') }
}

/** A shared key as people read it on a platform (`Ctrl+H` off a Mac). */
export function sharedShortcutLabel(key: SharedKey, mac: boolean) {
  return key.offMac ? key.shortcut.replace(/^Cmd\+/, 'Ctrl+') : key.shortcut
}

/**
 * The shared keys a kit command holds on this platform (CM-T4), by the shared key's id, each with
 * the command that keeps it. `hidden` commands (a browser cannot run them) hold no key.
 */
export function cededKeys(commands: readonly KitCommand[], options: { mac: boolean; ctrl?: CtrlShortcuts; hidden?: (id: string) => boolean }): Map<string, KitCommand> {
  const ceded = new Map<string, KitCommand>()
  for (const key of SHARED_KEYS) {
    if (key.offMac && options.mac) continue
    const others = commands.filter((command) => !key.commands.includes(command.id) && !options.hidden?.(command.id))
    const holder = commandForShortcut(others, keyEventOf(key.shortcut, options.mac), options.mac, options.ctrl ?? 'control')
    if (holder) ceded.set(key.id, holder)
  }
  return ceded
}
