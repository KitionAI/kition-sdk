/**
 * The shell habits every kit editor shares (KitCommon 1.0, CM-S): the clipboard rows that start a
 * context menu (CM-S4), find and replace in one bar (CM-S7), the file's properties (CM-S10), the
 * command palette and the list of keyboard shortcuts (CM-S8). Each is a Tessera component
 * connected to the kit's common commands; the editor frame places them and binds their keys.
 */
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Dialog, FindBar, MenuSeparator, PropertiesDialog, SuggestionList, TextInput, type FindOptions, type PropertiesFact, type PropertiesField } from '@kition/tessera/ui'
import { CommandItem, useKitEditor } from './editor'
import type { KitCommand } from './engine/kitModule'
import { useUi } from './uiContext'

/** The clipboard rows of a context menu (CM-S4), in their order, with their commands. */
const CLIPBOARD_ROWS = [
  { id: 'edit.cut', label: 'commonCut', shortcut: 'Cmd+X', when: 'cut' },
  { id: 'edit.copy', label: 'commonCopy', shortcut: 'Cmd+C', when: 'copy' },
  { id: 'edit.paste', label: 'commonPaste', shortcut: 'Cmd+V', when: 'paste' },
  { id: 'edit.delete', label: 'commonDelete', shortcut: 'Delete', when: 'delete' },
] as const

/** Which clipboard rows the clicked thing has; all by default. */
export type ClipboardRows = { cut?: boolean; copy?: boolean; paste?: boolean; delete?: boolean }

function ClipboardRowsOf({ rows }: { rows: ClipboardRows }) {
  const { byId, t } = useKitEditor()
  const shown = CLIPBOARD_ROWS.filter((row) => rows[row.when] !== false && byId.has(row.id))
  if (!shown.length) return null
  return (
    <>
      {shown.map((row) => (
        <CommandItem key={row.id} command={row.id} label={t(row.label)} shortcut={row.shortcut} />
      ))}
      <MenuSeparator />
    </>
  )
}

/**
 * The rows a context menu starts with (CM-S4): Cut, Copy, Paste and Delete, in this order, then a
 * separator, before the kit's own rows; each runs its common command (`edit.cut`, ...) and is there
 * when the engine has it. `rows` leaves out what the clicked thing cannot do; a thing that can
 * be neither cut nor copied (`{ cut: false, copy: false }`) gets no clipboard rows at all.
 */
export function clipboardItems(rows: ClipboardRows = {}): ReactNode {
  if (rows.cut === false && rows.copy === false) return null
  return <ClipboardRowsOf rows={rows} />
}

/** What `edit.find` and `edit.replace` answer: how many matches, and the one shown now (from 1). */
type FindAnswer = { count?: number; current?: number; replaced?: number }

const parseAnswer = (text: string | null): FindAnswer => {
  try {
    const answer = text ? (JSON.parse(text) as FindAnswer) : {}
    return answer && typeof answer === 'object' ? answer : {}
  } catch {
    return {}
  }
}

export type FindController = {
  /** The engine finds text (`edit.find`). */
  available: boolean
  /** Replace too (`edit.replace`). */
  replaces: boolean
  open: boolean
  /** Opens the bar (Mod+F), with the Replace row (Mod+Alt+F, Ctrl+H off a Mac) when `replace`. */
  show: (replace?: boolean) => void
  close: () => void
  /** The bar while it is open: the frame draws it at the top right of the content. */
  bar: ReactNode
}

/**
 * Find and replace (CM-S7): Tessera's `FindBar` over `edit.find` and `edit.replace` with `text`,
 * `replacement`, `matchCase`, `wholeWord` and `all`. Typing finds from the caret, Enter goes to the
 * next match and Shift+Enter to the previous (`backward: true`, for a command whose schema takes
 * it); Replace replaces the match shown and goes on, Replace All passes `all: true`. Each command
 * answers `{ count, current }` (the matches, and the one shown, from 1).
 */
export function useFind(): FindController {
  const editor = useKitEditor()
  const ui = useUi()
  const { byId, session, t } = editor
  const available = byId.has('edit.find') && !ui.state('command:edit.find').hidden
  const replaces = byId.has('edit.replace') && !ui.state('command:edit.replace').hidden && editor.host.readOnly !== true
  const [open, setOpen] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [options, setOptions] = useState<FindOptions>({ matchCase: false, wholeWord: false })
  const [found, setFound] = useState<{ count: number | null; current: number | null }>({ count: null, current: null })
  const backward = 'backward' in ((byId.get('edit.find')?.schema ?? {}) as Record<string, unknown>)

  const find = useCallback(
    async (id: 'edit.find' | 'edit.replace', text: string, extra: Record<string, unknown> = {}, now: FindOptions = options) => {
      if (!text) {
        setFound({ count: null, current: null })
        return
      }
      try {
        const answer = parseAnswer(await session.run(id, { text, matchCase: now.matchCase, wholeWord: now.wholeWord, ...extra }))
        setFound({ count: typeof answer.count === 'number' ? answer.count : null, current: typeof answer.current === 'number' ? answer.current : null })
      } catch (error) {
        editor.report(t('commandFailed'), error)
      }
    },
    [editor, options, session, t],
  )

  const show = useCallback(
    (replace = false) => {
      if (!available) return
      setOpen(true)
      setReplaceOpen(replace && replaces)
    },
    [available, replaces],
  )
  const close = useCallback(() => setOpen(false), [])

  const bar = open ? (
    <FindBar
      query={query}
      onQueryChange={(next) => {
        setQuery(next)
        void find('edit.find', next)
      }}
      count={found.count}
      current={found.current}
      onNext={() => void find('edit.find', query)}
      onPrevious={() => void find('edit.find', query, backward ? { backward: true } : {})}
      options={options}
      onOptionsChange={(next) => {
        setOptions(next)
        void find('edit.find', query, {}, next)
      }}
      {...(replaces
        ? {
            replacement,
            onReplacementChange: setReplacement,
            onReplace: () => void find('edit.replace', query, { replacement }),
            onReplaceAll: () => void find('edit.replace', query, { replacement, all: true }),
            replaceOpen,
            onReplaceOpenChange: setReplaceOpen,
          }
        : {})}
      onClose={close}
      testId={`${editor.testId}-find-bar`}
    />
  ) : null
  return { available, replaces, open, show, close, bar }
}

/** What `file.properties` answers without parameters (CM-S10): the facts, and the metadata a person may change. */
type PropertiesAnswer = { facts?: unknown; metadata?: unknown }

/** Fields shown on several lines. */
const MULTILINE = new Set(['description', 'comments', 'notes', 'abstract', 'subject'])
const humanize = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (first) => first.toUpperCase())

/** The facts and metadata of a `file.properties` answer: `facts` a list of `{ label, value }` or an object, `metadata` an object of strings. */
export function propertiesOf(answer: unknown, phrase: (english: string) => string = (english) => english): { facts: PropertiesFact[]; fields: PropertiesField[]; value: Record<string, string> } {
  const record = (answer && typeof answer === 'object' ? answer : {}) as PropertiesAnswer
  const shown = (value: unknown) => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : JSON.stringify(value))
  const facts: PropertiesFact[] = Array.isArray(record.facts)
    ? record.facts.flatMap((fact) => (fact && typeof fact === 'object' && typeof (fact as { label?: unknown }).label === 'string' ? [{ label: phrase((fact as { label: string }).label), value: shown((fact as { value?: unknown }).value) }] : []))
    : record.facts && typeof record.facts === 'object'
      ? Object.entries(record.facts).map(([label, value]) => ({ label: phrase(humanize(label)), value: shown(value) }))
      : []
  const metadata = record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata) ? (record.metadata as Record<string, unknown>) : {}
  const fields: PropertiesField[] = Object.keys(metadata).map((name) => ({ name, label: phrase(humanize(name)), ...(MULTILINE.has(name) ? { kind: 'multiline' as const } : {}) }))
  const value = Object.fromEntries(Object.entries(metadata).map(([name, item]) => [name, typeof item === 'string' ? item : item == null ? '' : String(item)]))
  return { facts, fields, value }
}

export type PropertiesController = {
  /** The engine answers `file.properties`. */
  available: boolean
  /** Reads the properties and opens the dialog (File ▸ Properties…, `file.properties` without parameters). */
  open: () => Promise<void>
  close: () => void
  /** The dialog while it is open. */
  dialog: ReactNode
}

/**
 * The file's properties (CM-S10): Tessera's `PropertiesDialog` over `file.properties`. Without
 * parameters the command answers `{ facts, metadata }`; Save runs it with `set`, the changed
 * metadata. A read-only document shows the facts and the metadata, and changes nothing.
 */
export function useProperties(): PropertiesController {
  const editor = useKitEditor()
  const ui = useUi()
  const { byId, session, t, phrase } = editor
  const available = byId.has('file.properties') && !ui.state('command:file.properties').hidden
  const [read, setRead] = useState<ReturnType<typeof propertiesOf> | null>(null)
  const [value, setValue] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | undefined>(undefined)
  const readOnly = editor.host.readOnly === true

  const open = useCallback(async () => {
    if (!available) return
    try {
      const text = await session.run('file.properties', {})
      const next = propertiesOf(text ? JSON.parse(text) : {}, phrase)
      setRead(next)
      setValue(next.value)
      setError(undefined)
    } catch (failure) {
      editor.report(t('propertiesFailed'), failure)
    }
  }, [available, editor, phrase, session, t])
  const close = useCallback(() => setRead(null), [])

  const save = async () => {
    if (!read) return
    const changed = Object.fromEntries(Object.entries(value).filter(([name, item]) => read.value[name] !== item))
    if (!Object.keys(changed).length) {
      close()
      return
    }
    try {
      await session.run('file.properties', { set: changed })
      close()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }

  const dialog = read ? (
    <PropertiesDialog
      facts={read.facts}
      fields={readOnly ? read.fields.map((field) => ({ ...field, readOnly: true })) : read.fields}
      value={value}
      onChange={setValue}
      {...(readOnly ? {} : { onSave: () => void save() })}
      onClose={close}
      saveDisabled={Object.entries(value).every(([name, item]) => read.value[name] === item)}
      {...(error ? { error } : {})}
      uiId="command:file.properties"
      testId={`${editor.testId}-properties`}
    />
  ) : null
  return { available, open, close, dialog }
}

/** The words a palette row is found by: its label, its English title and its id. */
export function paletteMatches<T extends { id: string; title: string; label: string }>(commands: readonly T[], typed: string): T[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
  return commands.filter((command) => words.every((word) => `${command.label} ${command.title} ${command.id}`.toLowerCase().includes(word)))
}

/** How many commands the palette shows at once (typing narrows it). */
const PALETTE_ROWS = 60

/**
 * The command palette of the editor frame (CM-S8, Mod+Shift+P by default): every command of the kit's menus, found
 * by what is typed; Up and Down choose, Enter runs it (a command that needs values opens its
 * dialog), Escape closes. A command that cannot run now is listed, muted, and passed over.
 */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const editor = useKitEditor()
  const ui = useUi()
  const { t, phrase, enabled, commands, testId } = editor
  const [typed, setTyped] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const named = useMemo(() => commands.filter((command) => command.menu?.length && command.title && !ui.state(`command:${command.id}`).hidden).map((command) => ({ id: command.id, title: command.title, label: phrase(command.title), shortcut: command.shortcut })), [commands, phrase, ui])
  const found = paletteMatches(named, typed).slice(0, PALETTE_ROWS)
  const run = (id: string) => {
    if (!enabled(id)) return
    onClose()
    void editor.run(id)
  }
  return (
    <Dialog title={t('commandPalette')} onClose={onClose} testId={`${testId}-palette`} actions={<Button onClick={onClose}>{t('cancel')}</Button>}>
      <TextInput ref={field} size="xs" autoFocus value={typed} placeholder={t('commandPaletteHint')} aria-label={t('commandPalette')} onChange={(event) => setTyped(event.target.value)} data-testid={`${testId}-palette-field`} />
      <SuggestionList
        id={`${testId}-palette-list`}
        label={t('commandPalette')}
        keysFrom={field}
        resetKey={typed}
        maxHeight={320}
        rows={found.map((command) => {
          const off = !enabled(command.id)
          return { key: command.id, label: command.label, ...(command.shortcut ? { shortcut: command.shortcut } : {}), disabled: off, ...(off ? { trailing: <span className="kui-muted">{t('commandUnavailable')}</span> } : {}), testId: `${testId}-palette-item`, data: { command: command.id } }
        })}
        onActivate={run}
        empty={<p className="kui-muted" data-testid={`${testId}-palette-empty`}>{t('commandPaletteNone')}</p>}
        testId={`${testId}-palette-rows`}
      />
    </Dialog>
  )
}

/** A key the frame binds itself (CM-F9, CM-C7, CM-S2, CM-S7, CM-S8), for the list of shortcuts. */
export type FrameKey = { label: string; shortcut: string; /** The kit's command that holds the key (CM-T4): the action has no key here. */ ceded?: string }

/** The kit's commands with keys, by menu, then the frame's own keys (CM-S8): the list of shortcuts. */
export function shortcutGroups(commands: readonly KitCommand[], phrase: (english: string) => string, frame: readonly FrameKey[], frameTitle: string) {
  const groups = new Map<string, Array<{ label: string; shortcuts: string[]; ceded?: string }>>()
  for (const command of commands) {
    const keys = [command.shortcut, ...(command.moreShortcuts ?? [])].filter((key): key is string => typeof key === 'string' && key.length > 0)
    if (!keys.length || !command.title) continue
    const menu = phrase(command.menu?.[0] ?? command.group ?? '')
    const rows = groups.get(menu) ?? []
    rows.push({ label: phrase(command.title), shortcuts: keys })
    groups.set(menu, rows)
  }
  const out = [...groups].map(([title, rows]) => ({ title, rows }))
  if (frame.length) out.push({ title: frameTitle, rows: frame.map((key) => ({ label: key.label, shortcuts: key.ceded ? [] : [key.shortcut], ...(key.ceded ? { ceded: key.ceded } : {}) })) })
  return out
}

/** The keyboard shortcuts of the kit (CM-S8), from its commands and the frame's own keys; opened from the frame's More menu. */
export function ShortcutsDialog({ frame, onClose }: { frame: readonly FrameKey[]; onClose: () => void }) {
  const { commands, phrase, t, testId } = useKitEditor()
  const groups = useMemo(() => shortcutGroups(commands, phrase, frame, t('keyboardShortcutsFrame')), [commands, frame, phrase, t])
  return (
    <Dialog title={t('keyboardShortcutsTitle')} onClose={onClose} testId={`${testId}-shortcuts`} actions={<Button variant="primary" onClick={onClose}>{t('close')}</Button>}>
      <div className="kui-shortcuts">
        {groups.map((group) => (
          <section key={group.title} className="kui-shortcuts-group">
            <h3 className="kui-shortcuts-title">{group.title}</h3>
            <dl>
              {group.rows.map((row) => (
                <div key={row.label} className="kui-shortcuts-row" data-testid={`${testId}-shortcut`}>
                  <dt>{row.label}</dt>
                  <dd>{row.ceded ? <span className="kui-muted">{t('keyCeded', { command: row.ceded })}</span> : row.shortcuts.map((key) => <kbd key={key}>{key}</kbd>)}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  )
}
