/**
 * The shell habits every kit editor shares (KitCommon 1.0, CM-S): the clipboard rows that start a
 * context menu (CM-S4), find and replace in one bar (CM-S7), the file's properties (CM-S10), the
 * command palette and the list of keyboard shortcuts (CM-S8). Each is a Tessera component
 * connected to the kit's common commands; the editor frame places them and binds their keys.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Choice, Dialog, FindBar, MenuItem, MenuSeparator, PropertiesDialog, SuggestionList, TextInput, readKitStore, writeKitStore, type FindBarHandle, type FindOptions, type PropertiesFact, type PropertiesField } from '@kition/tessera/ui'
import { isMac } from './host'
import { CommandItem, useKitEditor } from './editor'
import type { KitCommand } from './engine/kitModule'
import { typedLetter } from './engine/kitShortcuts'
import { refusedReadOnly } from './engine/readOnly'
import { useUi } from './uiContext'

/** The clipboard rows of a context menu (CM-S4), in their order, with their commands. */
const CLIPBOARD_ROWS = [
  { id: 'edit.cut', label: 'commonCut', shortcut: 'Cmd+X', when: 'cut' },
  { id: 'edit.copy', label: 'commonCopy', shortcut: 'Cmd+C', when: 'copy' },
  { id: 'edit.paste', label: 'commonPaste', shortcut: 'Cmd+V', when: 'paste' },
  { id: 'edit.delete', label: 'commonDelete', shortcut: 'Delete', when: 'delete' },
] as const

/**
 * One clipboard row (CM-S4): `false` leaves it out; `true` or absent runs the engine's command
 * (`edit.cut`, ...) when the engine has it; an object runs the editor's own clipboard (a canvas
 * that copies by itself, a page's selected text, a paste through a prompt).
 */
export type ClipboardRow = boolean | { onSelect: () => void; disabled?: boolean; shortcut?: string }

/** Which clipboard rows the clicked thing has, and how each runs. */
export type ClipboardRows = { cut?: ClipboardRow; copy?: ClipboardRow; paste?: ClipboardRow; delete?: ClipboardRow }

function ClipboardRowsOf({ rows }: { rows: ClipboardRows }) {
  const { byId, t, testId } = useKitEditor()
  const ui = useUi()
  type Shown = { row: (typeof CLIPBOARD_ROWS)[number]; own: Exclude<ClipboardRow, boolean> | null }
  const shown = CLIPBOARD_ROWS.flatMap((row): Shown[] => {
    const given = rows[row.when]
    if (given === false || ui.state(`command:${row.id}`).hidden) return []
    if (given && typeof given === 'object') return [{ row, own: given }]
    return byId.has(row.id) ? [{ row, own: null }] : []
  })
  if (!shown.length) return null
  return (
    <>
      {shown.map(({ row, own }) =>
        own ? (
          <MenuItem key={row.id} label={t(row.label)} shortcut={own.shortcut ?? row.shortcut} disabled={own.disabled} onSelect={own.onSelect} testId={`${testId}-clipboard-${row.when}`} uiId={`command:${row.id}`} />
        ) : (
          <CommandItem key={row.id} command={row.id} label={t(row.label)} shortcut={row.shortcut} />
        ),
      )}
      <MenuSeparator />
    </>
  )
}

/**
 * The rows a context menu starts with (CM-S4): Cut, Copy, Paste and Delete, in this order, then a
 * separator, before the kit's own rows. Each runs its common command (`edit.cut`, ...) when the
 * engine has it, or the kit's own clipboard when `rows` gives `{ onSelect }`; `false` leaves a row
 * out, and a thing that can be neither cut nor copied (`{ cut: false, copy: false }`) gets none.
 */
export function clipboardItems(rows: ClipboardRows = {}): ReactNode {
  if (rows.cut === false && rows.copy === false) return null
  return <ClipboardRowsOf rows={rows} />
}

/** What `edit.find` and `edit.replace` answer: how many matches, and the one shown now (from 1); a kit may add more. */
export type FindAnswer = { count?: number; current?: number; replaced?: number; [key: string]: unknown }

const parseAnswer = (text: string | null): FindAnswer => {
  try {
    const answer = text ? (JSON.parse(text) as FindAnswer) : {}
    return answer && typeof answer === 'object' ? answer : {}
  } catch {
    return {}
  }
}

export type FindOptionsOfKit = {
  /** Kit-specific controls in the find bar, evaluated while the bar is open. */
  options?: ReactNode | (() => ReactNode)
  /** Extra engine parameters, read at the time of each find or replace. */
  params?: () => Record<string, unknown>
  /** Find every match for this query using the current options. */
  onFindAll?: (query: string, params: Record<string, unknown>) => void
  /** The selected text, which Mod+F puts in the find field; none, `reopen` decides. */
  selectionText?: () => string | undefined | null
  /**
   * The field when the bar opens with no selected text to put in it (CM-S7, the kit's choice):
   * `keep` (the default) the last query, selected; `empty` an empty field (the last query is
   * still the first of ArrowUp's history).
   */
  reopen?: 'keep' | 'empty'
  /**
   * Hears every answer of `edit.find` and `edit.replace` (`match`, with `count` and `current`), and
   * `null` when the query becomes empty or the bar closes. A kit can draw its own highlight
   * while the find field has the keyboard.
   */
  onMatch?: (match: FindAnswer | null, at: { count: number | null; current: number | null }) => void
  /** The bar opened or closed. */
  onOpenChange?: (open: boolean) => void
  /**
   * What Replace does with the match it changed (CM-S7): `next` (the default) goes on to the next
   * match; `stay` keeps the changed text selected so the person can review it, and Enter goes on.
   * With `stay` the frame runs `edit.replace` with `stay: true`, which the engine's schema must
   * take (it is not sent otherwise); in names (`names`) the renamed object stays selected.
   */
  replace?: 'next' | 'stay'
  /**
   * Named objects the find bar also searches (frames, layers, pages, clips by their names): with
   * `edit.find` the bar offers Text and Names; without it the bar finds names only. The frame
   * matches the names with Match Case and Whole Word, counts them, and `reveal`s the current one;
   * `rename` gives Replace and Replace All in names.
   */
  names?: FindNames
}

/** An object the find bar can find by its name (`findOptions.names`). */
export type FindNamedObject = { id: string; name: string }

/** The kit's named objects for the find bar (`findOptions.names`). */
export type FindNames = {
  /** The objects, in the document's order; read at every find. */
  list: () => readonly FindNamedObject[] | Promise<readonly FindNamedObject[]>
  /** Shows and selects the current match. */
  reveal: (object: FindNamedObject) => void
  /** Renames an object (Replace in names); absent: names are found, not replaced. */
  rename?: (object: FindNamedObject, name: string) => void | Promise<unknown>
  /** The Names choice's label ("Frame names"); the shared "Names" by default. */
  label?: string
}

/** The pattern of a query with Match Case and Whole Word (CM-S7), for names the frame finds itself. */
function namePattern(text: string, options: FindOptions): RegExp {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const body = options.wholeWord ? `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])` : escaped
  return new RegExp(body, options.matchCase ? 'gu' : 'giu')
}

/** The names a query finds, and an object renamed by Replace (every occurrence in its name). */
export function findInNames(objects: readonly FindNamedObject[], text: string, options: FindOptions): FindNamedObject[] {
  if (!text) return []
  const pattern = namePattern(text, options)
  return objects.filter((object) => {
    pattern.lastIndex = 0
    return pattern.test(object.name)
  })
}

export function renameMatch(name: string, text: string, replacement: string, options: FindOptions): string {
  return name.replace(namePattern(text, options), () => replacement)
}

export type FindController = FindState & {
  /** The bar while it is open: the frame draws it at the top right of the content. */
  bar: ReactNode
}

/** Find's state and actions, as `useFrameFind()` gives them to the kit. */
export type FindState = {
  /** The bar finds something: text (`edit.find`) or the kit's named objects (`findOptions.names`). */
  available: boolean
  /** Replace too (`edit.replace`, or renaming in names): the Replace row is there only then. */
  replaces: boolean
  /** What the bar finds now: the engine's text, or the kit's named objects. */
  within: 'text' | 'names'
  setWithin: (within: 'text' | 'names') => void
  open: boolean
  /**
   * Opens the bar (Mod+F) with its text selected, with the Replace row (Mod+Alt+F, Ctrl+H off a
   * Mac) when `replace`; `seed` (else the kit's `selectionText`) becomes the query. Open already, it
   * puts the keyboard back in the field.
   */
  show: (replace?: boolean, seed?: string) => void
  /** Closes the bar; the query is kept for the next time. */
  close: () => void
  /** The next match (Enter, Mod+G, F3); the previous (Shift+Enter, Shift+Mod+G, Shift+F3). Nothing without a query. */
  next: () => void
  previous: () => void
  query: string
  setQuery: (query: string) => void
  /** How many matches, and the one shown now (from 1); null before an answer. */
  count: number | null
  current: number | null
  /**
   * `edit.find`'s last answer, whole (the kit's own keys too); in names `{ count, current, object,
   * name }` (the current object's id and name); null before one.
   */
  match: FindAnswer | null
}

export const FramePaletteContext = createContext<{ show: () => void } | null>(null)

/** Opens the frame's command palette from a kit menu or key. Null outside the frame. */
export function useFramePalette() {
  return useContext(FramePaletteContext)
}

export const FrameFindContext = createContext<FindController | null>(null)

/** The editor frame's list of keyboard shortcuts (CM-S8), for a kit's own menu row or Help: `show()` opens it. */
export const FrameShortcutsContext = createContext<{ show: () => void } | null>(null)

/** The frame's list of keyboard shortcuts: `show()` opens it; `null` outside an `EditorFrame`. */
export function useFrameShortcuts(): { show: () => void } | null {
  return useContext(FrameShortcutsContext)
}

/**
 * The editor frame's find (its `useFind`), for any part of the kit inside the frame: the match
 * (`match`, `count`, `current`), and `show`, `close`, `next`, `previous`, `setQuery` (`''`
 * clears it); `null` outside an `EditorFrame`.
 */
export function useFrameFind(): FindState | null {
  return useContext(FrameFindContext)
}

/** How long typing pauses before the query is found, ms. */
const FIND_PAUSE_MS = 250
/** How many past queries the find field offers (ArrowUp, ArrowDown). */
const FIND_HISTORY = 20

/**
 * Find and replace (CM-S7): Tessera's `FindBar` over `edit.find` and `edit.replace` with `text`,
 * `replacement`, `matchCase`, `wholeWord` and `all`. Typing finds from the caret once it pauses
 * (not while an input method composes); Enter, Mod+G and F3 go to the next match and Shift with
 * them to the previous (`backward: true`, for a command whose schema takes it); Replace replaces
 * the match shown and goes on (or stays on it, `replace: 'stay'`), Replace All passes `all: true`.
 * Each command answers `{ count, current }`. The queries are kept per kit, offered with ArrowUp
 * and ArrowDown. A kit's named objects (`names`) are found by the frame itself.
 */
export function useFind(kit: FindOptionsOfKit = {}): FindController {
  const editor = useKitEditor()
  const ui = useUi()
  const { byId, session, t } = editor
  const findHidden = ui.state('command:edit.find').hidden
  const textAvailable = byId.has('edit.find') && !findHidden
  const names = kit.names
  const available = textAvailable || (Boolean(names) && !findHidden)
  const readOnly = editor.host.readOnly === true
  const replaceHidden = ui.state('command:edit.replace').hidden
  const textReplaces = byId.has('edit.replace') && !replaceHidden && !readOnly
  const [withinState, setWithinState] = useState<'text' | 'names'>('text')
  // Without edit.find the bar finds names only.
  const within: 'text' | 'names' = names && (withinState === 'names' || !textAvailable) ? 'names' : 'text'
  const withinRef = useRef(within)
  withinRef.current = within
  const replaces = within === 'names' ? Boolean(names?.rename) && !replaceHidden && !readOnly : textReplaces
  const kitId = editor.host.kit?.id ?? 'kit'
  const latest = useRef(kit)
  latest.current = kit
  const [open, setOpenState] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [query, setQueryState] = useState('')
  const [replacement, setReplacement] = useState('')
  const [options, setOptions] = useState<FindOptions>({ matchCase: false, wholeWord: false })
  const optionsRef = useRef(options)
  optionsRef.current = options
  const [match, setMatch] = useState<FindAnswer | null>(null)
  const [history, setHistory] = useState<readonly string[]>(() => readKitStore(kitId, 'find-history', (raw) => (Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : undefined)) ?? [])
  const handle = useRef<FindBarHandle | null>(null)
  const composing = useRef(false)
  const pause = useRef<ReturnType<typeof setTimeout> | null>(null)
  const schemaOf = (id: string) => (byId.get(id)?.schema ?? {}) as Record<string, unknown>
  const backward = 'backward' in schemaOf('edit.find')
  // Replace and stay (`replace: 'stay'`) reaches an engine whose edit.replace takes `stay`.
  const stays = kit.replace === 'stay'
  const staysInEngine = stays && 'stay' in schemaOf('edit.replace')
  const latestQuery = useRef(query)
  latestQuery.current = query

  const openRef = useRef(false)
  const setOpen = useCallback((next: boolean) => {
    openRef.current = next
    setOpenState(next)
    latest.current.onOpenChange?.(next)
  }, [])

  const remember = useCallback(
    (text: string) => {
      if (!text) return
      setHistory((past) => {
        const next = [text, ...past.filter((item) => item !== text)].slice(0, FIND_HISTORY)
        writeKitStore(kitId, 'find-history', next)
        return next
      })
    },
    [kitId],
  )

  // A command already with the engine may answer after the highlight was cleared.
  const matchGeneration = useRef(0)
  const cancelPending = useCallback(() => {
    if (pause.current !== null) clearTimeout(pause.current)
    pause.current = null
  }, [])
  /** The named object found last: the next find in names goes on from it. */
  const lastName = useRef<string | null>(null)
  const clearMatch = useCallback(() => {
    matchGeneration.current += 1
    cancelPending()
    setMatch(null)
    latest.current.onMatch?.(null, { count: null, current: null })
  }, [cancelPending])

  const answered = useCallback((answer: FindAnswer) => {
    setMatch(answer)
    latest.current.onMatch?.(answer, { count: typeof answer.count === 'number' ? answer.count : null, current: typeof answer.current === 'number' ? answer.current : null })
  }, [])

  const find = useCallback(
    async (id: 'edit.find' | 'edit.replace', text: string, extra: Record<string, unknown> = {}, now: FindOptions = optionsRef.current) => {
      cancelPending()
      if (!text) return
      const generation = matchGeneration.current
      try {
        const answer = parseAnswer(await session.run(id, { ...latest.current.params?.(), text, matchCase: now.matchCase, wholeWord: now.wholeWord, ...extra }))
        if (generation !== matchGeneration.current) return
        answered(answer)
      } catch (error) {
        editor.report(t('commandFailed'), error)
      }
    },
    [answered, cancelPending, editor, session, t],
  )

  /**
   * Finds `text` in the kit's names: `step` 0 from the object found last (typing), 1 the next
   * after it, -1 the one before, in the document's order and round; `stay` keeps the object found
   * last selected even when it no longer matches (after Replace and stay).
   */
  const findNames = useCallback(
    async (text: string, step: 0 | 1 | -1, now: FindOptions = optionsRef.current, extra: Record<string, unknown> = {}, stay = false) => {
      cancelPending()
      const given = latest.current.names
      if (!text || !given) return
      const generation = matchGeneration.current
      try {
        const objects = await given.list()
        if (generation !== matchGeneration.current) return
        const found = findInNames(objects, text, now)
        const at = objects.findIndex((object) => object.id === lastName.current)
        const order = (object: FindNamedObject) => objects.indexOf(object)
        let pick: FindNamedObject | undefined
        if (stay) pick = undefined
        else if (step === 0) pick = found.find((object) => order(object) >= at) ?? found[0]
        else if (step === 1) pick = found.find((object) => order(object) > at) ?? found[0]
        else pick = [...found].reverse().find((object) => at >= 0 && order(object) < at) ?? found[found.length - 1]
        if (pick) lastName.current = pick.id
        const kept = stay ? objects[at] : pick
        answered({ count: found.length, current: pick ? found.indexOf(pick) + 1 : 0, ...extra, ...(kept ? { object: kept.id, name: kept.name } : {}) })
        if (pick) given.reveal(pick)
      } catch (error) {
        editor.report(t('commandFailed'), error)
      }
    },
    [answered, cancelPending, editor, t],
  )

  /** Renames the current named match (`all`: every match) by the query's replacement. */
  const replaceNames = useCallback(
    async (text: string, replacement: string, all: boolean) => {
      const given = latest.current.names
      if (!text || !given?.rename) return
      const now = optionsRef.current
      try {
        const found = findInNames(await given.list(), text, now)
        const current = found.find((object) => object.id === lastName.current)
        const targets = all ? found : current ? [current] : []
        // Nothing current to replace: Replace finds the first match first.
        if (!targets.length) return void (await findNames(text, 0, now))
        for (const object of targets) await given.rename(object, renameMatch(object.name, text, replacement, now))
        if (all) await findNames(text, 0, now, { replaced: targets.length })
        else await findNames(text, 1, now, { replaced: 1 }, latest.current.replace === 'stay')
      } catch (error) {
        editor.report(t('commandFailed'), error)
      }
    },
    [editor, findNames, t],
  )

  /** One action of the bar, in what it finds now: the engine's text or the kit's names. */
  const search = useCallback(
    (action: 'find' | 'next' | 'previous', text: string, now: FindOptions = optionsRef.current) => {
      if (withinRef.current === 'names') return findNames(text, action === 'find' ? 0 : action === 'next' ? 1 : -1, now)
      return find('edit.find', text, action === 'previous' && backward ? { backward: true } : {}, now)
    },
    [backward, find, findNames],
  )

  /** Finds `text` once typing pauses, and not while an input method composes it. */
  const findSoon = useCallback(
    (text: string) => {
      if (pause.current) clearTimeout(pause.current)
      pause.current = setTimeout(() => {
        pause.current = null
        if (!composing.current) void search('find', text)
      }, FIND_PAUSE_MS)
    },
    [search],
  )
  useEffect(() => () => void (pause.current && clearTimeout(pause.current)), [])

  const setQuery = useCallback(
    (next: string) => {
      if (!next && latestQuery.current) clearMatch()
      latestQuery.current = next
      setQueryState(next)
      if (next) findSoon(next)
    },
    [clearMatch, findSoon],
  )

  // Opened with Replace: the keyboard goes to its field with the bar itself, not a moment later, when
  // the person may be typing in the find field already (the rest of the word went to Replace).
  const [replaceAsked, setReplaceAsked] = useState(0)
  useEffect(() => {
    if (replaceAsked) handle.current?.focusReplace()
  }, [replaceAsked])

  const show = useCallback(
    (replace = false, seed?: string) => {
      if (!available) return
      const given = editor.host.permissions?.copy === false ? undefined : seed ?? latest.current.selectionText?.()
      if (given) {
        latestQuery.current = given
        setQueryState(given)
        void search('find', given)
      } else if (latest.current.reopen === 'empty' && !openRef.current) {
        // Opening (not open already) with nothing to seed: an empty field; the last query is in the history.
        if (latestQuery.current) remember(latestQuery.current)
        setQuery('')
      }
      setReplaceOpen(replace && replaces)
      setOpen(true)
      // Open already: the keyboard goes back to the field, its text selected.
      handle.current?.focus(true)
      if (replace && replaces) setReplaceAsked((asked) => asked + 1)
    },
    [available, editor.host.permissions, search, remember, replaces, setOpen, setQuery],
  )
  const close = useCallback(() => {
    setOpen(false)
    clearMatch()
  }, [clearMatch, setOpen])
  const next = useCallback(() => {
    const text = latestQuery.current
    if (!text) return
    remember(text)
    void search('next', text)
  }, [search, remember])
  const previous = useCallback(() => {
    const text = latestQuery.current
    if (!text) return
    remember(text)
    void search('previous', text)
  }, [search, remember])
  /** Text or names: the matches of one are not the other's, so the bar finds again in the new one. */
  const setWithin = useCallback(
    (next: 'text' | 'names') => {
      setWithinState(next)
      withinRef.current = next
      clearMatch()
      const text = latestQuery.current
      if (text) void search('find', text)
    },
    [clearMatch, search],
  )

  /** The find field's input method composes: no find until it commits. */
  const fieldRef = useCallback(
    (input: HTMLInputElement | null) => {
      if (!input) return
      input.addEventListener('compositionstart', () => (composing.current = true))
      input.addEventListener('compositionend', () => {
        composing.current = false
        findSoon(input.value)
      })
    },
    [findSoon],
  )

  const replaceOne = () => {
    if (within === 'names') return void replaceNames(query, replacement, false)
    void find('edit.replace', query, { replacement, ...(staysInEngine ? { stay: true } : {}) })
  }
  const replaceAll = () => {
    if (within === 'names') return void replaceNames(query, replacement, true)
    void find('edit.replace', query, { replacement, all: true })
  }

  const commonBar = open ? (
    <FindBar
      query={query}
      onQueryChange={setQuery}
      count={typeof match?.count === 'number' ? match.count : null}
      current={typeof match?.current === 'number' ? match.current : null}
      onNext={next}
      onPrevious={previous}
      options={options}
      onOptionsChange={(changed) => {
        setOptions(changed)
        optionsRef.current = changed
        void search('find', query, changed)
      }}
      history={history}
      inputRef={fieldRef}
      handleRef={handle}
      onKeyDown={(event) => {
        const mod = isMac() ? event.metaKey : event.ctrlKey
        // Mod+G and F3 go on from the field as from the document.
        if ((mod && typedLetter(event) === 'g') || event.key === 'F3') {
          event.preventDefault()
          if (event.shiftKey) previous()
          else next()
        }
      }}
      {...(replaces
        ? {
            replacement,
            onReplacementChange: setReplacement,
            onReplace: replaceOne,
            onReplaceAll: replaceAll,
            replaceOpen,
            onReplaceOpenChange: setReplaceOpen,
          }
        : {})}
      onClose={close}
      testId={`${editor.testId}-find-bar`}
    />
  ) : null
  // Text or names, when the engine finds text and the kit gives names.
  const withinChoice = names && textAvailable ? (
    <Choice
      label={t('commonFindIn')}
      value={within}
      choices={[['text', t('commonFindText')], ['names', names.label ?? t('commonFindNames')]]}
      onChange={setWithin}
      testId={`${editor.testId}-find-within`}
    />
  ) : null
  // The kit's options and Find All are the engine's, for text.
  const textRow = within === 'text' && (kit.options != null || kit.onFindAll)
  const bar = open && (withinChoice || textRow) ? (
    <div className="kui-find-extended">
      {commonBar}
      <div className="kui-find-row">
        {withinChoice}
        {textRow ? (typeof kit.options === 'function' ? kit.options() : kit.options) : null}
        {textRow && kit.onFindAll && <Button disabled={!query} onClick={() => {
          cancelPending()
          kit.onFindAll?.(query, { ...kit.params?.(), ...options })
        }}>{t('commonFindAll')}</Button>}
      </div>
    </div>
  ) : commonBar
  const count = typeof match?.count === 'number' ? match.count : null
  const current = typeof match?.current === 'number' ? match.current : null
  return { available, replaces, within, setWithin, open, show, close, next, previous, query, setQuery, count, current, match, bar }
}

/** The shared labels of the facts a file has (CM-S10): a fact's `key`, or its engine's English label, names one. */
export const FACT_LABELS: Readonly<Record<string, string>> = {
  name: 'factName',
  title: 'factTitle',
  pages: 'factPages',
  words: 'factWords',
  characters: 'factCharacters',
  lines: 'factLines',
  paragraphs: 'factParagraphs',
  bytes: 'factSize',
  size: 'factSize',
  created: 'factCreated',
  modified: 'factModified',
  objects: 'factObjects',
  elements: 'factObjects',
  layers: 'factLayers',
  slides: 'factSlides',
  sheets: 'factSheets',
  author: 'factAuthor',
  units: 'factUnits',
}

export type PropertiesOptions = {
  /** The kit's label of a fact, by its `key` (or the engine's label without one); undefined: the shared label, else the engine's. */
  factLabels?: (key: string) => string | undefined
}

/** What `file.properties` answers without parameters (CM-S10): the facts, and the metadata a person may change. */
type PropertiesAnswer = { facts?: unknown; metadata?: unknown }

/** Fields shown on several lines. */
const MULTILINE = new Set(['description', 'comments', 'notes', 'abstract', 'subject'])
const humanize = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (first) => first.toUpperCase())

/** The facts and metadata of a `file.properties` answer: `facts` a list of `{ label, value }` or an object, `metadata` an object of strings. */
export function propertiesOf(answer: unknown, phrase: (english: string) => string = (english) => english, label: (key: string, english: string) => string = (_, english) => phrase(english)): { facts: PropertiesFact[]; fields: PropertiesField[]; value: Record<string, string> } {
  const record = (answer && typeof answer === 'object' ? answer : {}) as PropertiesAnswer
  const shown = (value: unknown) => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : JSON.stringify(value))
  const facts: PropertiesFact[] = Array.isArray(record.facts)
    ? record.facts.flatMap((fact) => {
        const item = fact as { key?: unknown; label?: unknown; value?: unknown } | null
        if (!item || typeof item !== 'object' || (typeof item.label !== 'string' && typeof item.key !== 'string')) return []
        const english = typeof item.label === 'string' ? item.label : humanize(String(item.key))
        return [{ label: label(typeof item.key === 'string' ? item.key : english, english), value: shown(item.value) }]
      })
    : record.facts && typeof record.facts === 'object'
      ? Object.entries(record.facts).map(([key, value]) => ({ label: label(key, humanize(key)), value: shown(value) }))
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
 * metadata. A read-only document shows the facts and the metadata that has a value, all as plain
 * text (no field, no Save), and changes nothing.
 */
export function useProperties(options: PropertiesOptions = {}, hidden?: (command: string) => boolean): PropertiesController {
  const editor = useKitEditor()
  const ui = useUi()
  const { byId, session, t, phrase } = editor
  const available = byId.has('file.properties') && !ui.state('command:file.properties').hidden && !hidden?.('file.properties')
  const [read, setRead] = useState<ReturnType<typeof propertiesOf> | null>(null)
  const latest = useRef(options)
  latest.current = options
  const [value, setValue] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | undefined>(undefined)
  const readOnly = editor.host.readOnly === true

  const open = useCallback(async () => {
    if (!available) return
    try {
      const text = await session.run('file.properties', {})
      const next = propertiesOf(text ? JSON.parse(text) : {}, phrase, (key, english) => {
        // The kit's own label, then the shared one for a known fact, then the engine's in the kit's phrases.
        const own = latest.current.factLabels?.(key)
        if (own) return own
        const shared = FACT_LABELS[key.toLowerCase()] ?? FACT_LABELS[english.toLowerCase()]
        return shared ? t(shared) : phrase(english)
      })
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

  // A read-only document shows its metadata as plain text among the facts, with no field to type in.
  const dialog = read ? (
    <PropertiesDialog
      facts={readOnly ? [...read.facts, ...read.fields.filter((field) => read.value[field.name]).map((field) => ({ label: field.label, value: read.value[field.name] }))] : read.facts}
      fields={readOnly ? [] : read.fields}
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

/** The shared actions' labels by command id (CM-T1): the palette and the shortcut list show them for those commands. */
export const SHARED_LABELS: Readonly<Record<string, string>> = {
  'file.newFromTemplate': 'commonNewFromTemplate',
  'file.import': 'commonImport',
  'file.place': 'commonPlace',
  'file.saveCopy': 'commonSaveCopy',
  'file.export': 'commonExport',
  'file.print': 'commonPrint',
  'file.properties': 'commonProperties',
  'comment.add': 'commonNewComment',
  'view.comments': 'commonComments',
  'edit.find': 'commonFind',
  'edit.replace': 'commonReplace',
  'edit.cut': 'commonCut',
  'edit.copy': 'commonCopy',
  'edit.paste': 'commonPaste',
  'edit.delete': 'commonDelete',
}

/** A command's label: the shared string for a shared action, else the kit's title in its phrases. */
function sharedLabel(command: Pick<KitCommand, 'id' | 'title'>, phrase: (english: string) => string, t?: (key: string) => string) {
  const key = SHARED_LABELS[command.id]
  return key && t ? t(key) : phrase(command.title)
}

/** How many commands the palette shows at once (typing narrows it). */
const PALETTE_ROWS = 60

const NO_COMMENTS: ReadonlySet<string> = new Set()

/**
 * The command palette of the editor frame (CM-S8, Mod+Shift+P by default): every command of the kit's menus, found
 * by what is typed; Up and Down choose, Enter runs it (a command that needs values opens its
 * dialog), Escape closes. A command that cannot run now is listed, muted, and passed over. A
 * read-only document's palette lists only what may run there (UI-K7): no edit, and no Undo or
 * Redo but a commenter's.
 */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const editor = useKitEditor()
  const ui = useUi()
  const { t, phrase, enabled, commands, testId } = editor
  const [typed, setTyped] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const readOnly = editor.host.readOnly === true
  const comments = editor.comments ?? NO_COMMENTS
  const named = useMemo(
    () =>
      commands
        .filter((command) => command.menu?.length && command.title && !ui.state(`command:${command.id}`).hidden && !(readOnly && refusedReadOnly(command, comments)))
        .map((command) => ({ id: command.id, title: command.title, label: sharedLabel(command, phrase, t), shortcut: command.shortcut })),
    [commands, comments, phrase, readOnly, t, ui],
  )
  const found = paletteMatches(named, typed).slice(0, PALETTE_ROWS)
  const run = (id: string) => {
    if (!enabled(id)) return
    onClose()
    void editor.run(id)
  }
  return (
    <Dialog title={t('commandPalette')} onClose={onClose} testId={`${testId}-palette`} actions={<Button onClick={onClose}>{t('cancel')}</Button>}>
      <TextInput data-shell-field="" ref={field} size="xs" autoFocus value={typed} placeholder={t('commandPaletteHint')} aria-label={t('commandPalette')} onChange={(event) => setTyped(event.target.value)} data-testid={`${testId}-palette-field`} />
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
export function shortcutGroups(commands: readonly KitCommand[], phrase: (english: string) => string, frame: readonly FrameKey[], frameTitle: string, kit: readonly { group: string; label: string; keys: readonly string[] }[] = [], t?: (key: string) => string, shown: (command: KitCommand) => boolean = () => true) {
  const groups = new Map<string, Array<{ label: string; shortcuts: string[]; ceded?: string }>>()
  for (const command of commands) {
    const keys = [command.shortcut, ...(command.moreShortcuts ?? [])].filter((key): key is string => typeof key === 'string' && key.length > 0)
    if (!keys.length || !command.title || !shown(command)) continue
    const menu = phrase(command.menu?.[0] ?? command.group ?? '')
    const rows = groups.get(menu) ?? []
    rows.push({ label: sharedLabel(command, phrase, t), shortcuts: keys })
    groups.set(menu, rows)
  }
  for (const row of kit) {
    const rows = groups.get(row.group) ?? []
    rows.push({ label: row.label, shortcuts: [...row.keys] })
    groups.set(row.group, rows)
  }
  const out = [...groups].map(([title, rows]) => ({ title, rows }))
  if (frame.length) out.push({ title: frameTitle, rows: frame.map((key) => ({ label: key.label, shortcuts: key.ceded ? [] : [key.shortcut], ...(key.ceded ? { ceded: key.ceded } : {}) })) })
  return out
}

type ShortcutGroup = ReturnType<typeof shortcutGroups>[number]

/**
 * The rows of the list of shortcuts that `typed` finds (CM-S8): every word typed is in the row's
 * label, its group's title, one of its keys (`cmd+b` finds Cmd+B) or the command that holds a
 * ceded key. Groups left without a row are dropped; nothing typed keeps every group.
 */
export function shortcutsFound<G extends ShortcutGroup>(groups: readonly G[], typed: string): G[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return [...groups]
  return groups.flatMap((group) => {
    const rows = group.rows.filter((row) => {
      const text = `${group.title} ${row.label} ${row.shortcuts.join(' ')} ${row.ceded ?? ''}`.toLowerCase()
      return words.every((word) => text.includes(word))
    })
    return rows.length ? [{ ...group, rows }] : []
  })
}

/** The keyboard shortcuts of the kit (CM-S8), from its commands and the frame's own keys; opened from the frame's More menu. */
export function ShortcutsDialog({ frame, kit = [], hidden, onClose }: { frame: readonly FrameKey[]; kit?: readonly { group: string; label: string; keys: readonly string[] }[]; hidden?: (command: string) => boolean; onClose: () => void }) {
  const { commands, phrase, t, testId } = useKitEditor()
  const ui = useUi()
  const [typed, setTyped] = useState('')
  // The live bindings: no command the kit hides (`hiddenCommands`) or the host hides or denies.
  const shown = useCallback((command: KitCommand) => !hidden?.(command.id) && !ui.state(`command:${command.id}`, command.menu).hidden && !ui.state(`command:${command.id}`, command.menu).denied, [hidden, ui])
  const all = useMemo(() => shortcutGroups(commands, phrase, frame, t('keyboardShortcutsFrame'), kit, t, shown), [commands, frame, kit, phrase, shown, t])
  const groups = useMemo(() => shortcutsFound(all, typed), [all, typed])
  return (
    <Dialog title={t('keyboardShortcutsTitle')} onClose={onClose} testId={`${testId}-shortcuts`} actions={<Button variant="primary" onClick={onClose}>{t('close')}</Button>}>
      <TextInput data-shell-field="" size="xs" autoFocus value={typed} placeholder={t('commonShortcutsSearch')} aria-label={t('commonShortcutsSearch')} onChange={(event) => setTyped(event.target.value)} data-testid={`${testId}-shortcuts-search`} />
      {groups.length ? null : <p className="kui-muted" data-testid={`${testId}-shortcuts-empty`}>{t('commonShortcutsNone')}</p>}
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
