/**
 * The frame every kit editor draws: the top bar (the kit's tabs, then the document actions and
 * the display mode button), the command area of the display mode (none in Menus, the ribbon in
 * Classic), the active tool's options, the tool rail, side panels, the body, and the status bar.
 * The chosen mode is kept per kit, a host restricts or presets it (`ui.modes`), Classic steps down
 * to Menus when it does not fit, a coarse pointer sizes it for touch, and a read-only document
 * shows only its viewing tabs. A Classic ribbon gives way before the frame steps down: large
 * buttons draw small, then buttons draw their icons alone, then groups collapse to one button each
 * from the end (`ribbonFitAt`).
 */
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { watermarkTile } from '../watermarkTile'
import type { CatalogNode } from '../catalogMenus'
import { DropPanel } from '@kition/tessera/ui'
import { DocumentActions, HistoryGroup, ShellFrame, ToolOptionsBar, useKitEditor, type ShellProps } from '../editor'
import { HostButtons } from '../HostButtons'
import { isMac } from '../host'
import { useExport, type ExportOptions } from '../useExport'
import { usePrint, useSaveCopy, type SaveCopyOptions } from '../fileMenu'
import { CommentsButton, FrameCommentsContext, useComments, type CommentsFrame, type CommentsOptions } from '../useComments'
import { CommentsPanel } from '@kition/tessera/ui'
import { CommandPalette, FrameFindContext, FramePaletteContext, FrameShortcutsContext, ShortcutsDialog, useFind, useProperties, type FindOptionsOfKit, type FrameKey, type PropertiesOptions } from '../shellHabits'
import { ConfirmProvider } from '@kition/tessera/ui'
import { cededKeys, sharedShortcutLabel, SHARED_KEYS, type KitOwnKey } from '../sharedKeys'
import { shortcutMatches } from '../engine/kitShortcuts'
import { FULL_RIBBON_FIT, ICON_STROKE, MenuButton, MenuItem, OverflowStrip, RibbonFitContext, type RibbonFit } from '@kition/tessera/ui'
import { ChevronDownIcon as ChevronDown, KeyboardIcon as Keyboard } from '@kition/tessera/icons/react'
import { useUi } from '../uiContext'
import { MenuNodes, useVisibleMenus } from './MenuNodes'
import { MenuRibbon } from './MenuRibbon'
import { ModeMenuItems } from './ModeButton'
import { FileMenuNodes, FrameFileContext, type FrameFile } from './FileMenu'
import { useTemplates } from '../useTemplates'
import { Autosave, type AutosaveOptions } from './Autosave'
import { tabUiId, type FrameTab } from './menus'
import type { DisplayMode } from './modes'
import { useDisplayMode, useStepDown, useTouchDensity, type DisplayModeState } from './useFrameLayout'

const FrameModeContext = createContext<DisplayMode | null>(null)
const FrameDisplayContext = createContext<DisplayModeState | null>(null)

/** The display mode the frame shows (after stepping down); `null` outside an `EditorFrame`. */
export function useFrameMode(): DisplayMode | null {
  return useContext(FrameModeContext)
}

/**
 * The frame's display mode controls (the chosen mode, the allowed ones, `choose`), for a kit's own
 * command that changes the mode; `null` outside an `EditorFrame`.
 */
export function useFrameDisplay(): DisplayModeState | null {
  return useContext(FrameDisplayContext)
}

/**
 * Kits should memoize `tabs` (and the `hidden` rules inside menu tabs): a new array or function
 * on every render rebuilds the frame's menus and generated ribbons each time.
 */
export type EditorFrameProps = Omit<ShellProps, 'children'> & {
  /**
   * Whether the top bar draws Undo and Redo: by default only in a frame of menus alone (no ribbon to
   * hold them); `false` for a kit that draws them in its own toolbar (`HistoryButtons`).
   */
  barHistory?: boolean
  /**
   * Saves on its own a moment after the last change and when the page goes away (`true`, or the
   * delay and whether the kit waits for the person); off by default.
   */
  autosave?: boolean | AutosaveOptions
  /** The kit's command areas in order (File, Home, Insert, …, or a menu bar's menus); memoize it. */
  tabs: readonly FrameTab[]
  /** The selected tab, for a kit that chooses it itself (context tabs); with `onTab`. */
  tab?: string
  onTab?: (id: string) => void
  /** The tab selected first when the kit does not choose (`home`); else the first. */
  defaultTab?: string
  /** Before the tabs: the document's name in an editor without tabs. */
  title?: ReactNode
  /** The kit's own buttons before the document actions (Render, Comments). */
  actions?: ReactNode
  /** The active tool's options, under the command area. */
  options?: ReactNode
  /** The tool rail, left of the body; not drawn in a read-only document. */
  rail?: ReactNode
  /** A panel left of the body (slide thumbnails). */
  sidebar?: ReactNode
  /** Panels right of the body. */
  panels?: ReactNode
  /**
   * The kit's export dialog (KitCommon CM-F): its scopes, preview and field overrides. The frame
   * shows the export button in the top bar when the manifest has `exports` (`connectHost`'s
   * `exports`), opens the dialog on Mod+Shift+E and on `file.export` run without parameters (the
   * File menu's Export…), and prints on Mod+P when the host prints.
   */
  exportOptions?: ExportOptions
  /** Configure the working extension, supply a kit action, or set false for a separately registered opener. */
  saveCopy?: SaveCopyOptions
  /**
   * The kit's comments (KitCommon CM-C): the selection's anchor and the markers' variant. The frame
   * shows the comments button (with the number of open threads) when the engine lists threads
   * (`comment.list`), the comments panel on the right while it is on (`view.comments` run without
   * parameters toggles it), and starts a thread on the selection on Mod+Alt+M and when
   * `comment.add` runs without parameters (New Comment). `useFrameComments()` gives the kit the
   * same threads for its markers. Once a comment is sent, and after Escape in the new thread's
   * field or a reply field, the keyboard goes back to the document (`keyboardHome`, else the
   * frame), in the panel and in a thread beside its marker (KitCommon H10).
   */
  commentOptions?: CommentsOptions
  /** Find (CM-S7): the selected text Mod+F puts in the field, the field on reopening, the match for a kit that paints it, and a listener for the bar. */
  findOptions?: FindOptionsOfKit
  /**
   * The kit's own frame-level keys, as kits write keys (`Cmd+L`): run before the frame's shared
   * keys; with `inFields`, also while a text field has the keyboard (the frame's own, such as the
   * find field, or one of the kit's).
   */
  frameKeys?: readonly KitFrameKey[]
  /**
   * Keys the kit's own editor code handles (not its engine commands): the frame cedes the shared
   * keys among them (CM-T4). Declared in kit.json `ui.keys`, where `check-common` reads them.
   */
  ownKeys?: readonly KitOwnKey[]
  /**
   * More rows for the list of keyboard shortcuts (CM-S8): the kit's tool letters and gestures, by
   * group, so the one list holds every key.
   */
  shortcuts?: readonly KitShortcutRow[]
  /** Properties (CM-S10): the kit's labels of its facts, by key or by the engine's label. */
  propertiesOptions?: PropertiesOptions
  children: ReactNode
}

/** A key the kit binds at the frame (`frameKeys`). */
export type KitFrameKey = { key: string; run: () => void; inFields?: boolean }
const NO_FRAME_KEYS: readonly KitFrameKey[] = []
const NO_OWN_KEYS: readonly KitOwnKey[] = []

/** A row the kit adds to the list of keyboard shortcuts. */
export type KitShortcutRow = { group: string; label: string; keys: readonly string[] }
const NO_FIND_OPTIONS: FindOptionsOfKit = {}
const NO_SHORTCUTS: readonly KitShortcutRow[] = []

const NO_EXPORT_OPTIONS: ExportOptions = {}
const NO_COMMENT_OPTIONS: CommentsOptions = {}

/** Where the keyboard is while a person writes or reads comments: the panel, a thread beside its marker, a marker. */
const COMMENTS_UI = '.kui-frame-comments, .kui-comment-popover, .kui-comment-marker'

/** The More tabs button's width (`.kui-frame-tabs-more`) and the strip's gap between tabs. */
const MORE_WIDTH = 32
const TAB_GAP = 2

/**
 * Which tabs a bar `width` wide shows whole: the selected one always, then the others in order
 * while they fit, leaving room for the More tabs button when any is left out. `widths` are the
 * tabs' own; `null` when every tab fits.
 */
export function fitTabs(ids: readonly string[], widths: ReadonlyMap<string, number>, width: number, active: string | null): Set<string> | null {
  const size = (id: string) => (widths.get(id) ?? 0) + TAB_GAP
  if (ids.reduce((sum, id) => sum + size(id), 0) <= width) return null
  let room = width - MORE_WIDTH - TAB_GAP
  const shown = new Set<string>()
  if (active !== null && ids.includes(active)) {
    shown.add(active)
    room -= size(active)
  }
  for (const id of ids) {
    if (shown.has(id)) continue
    if (size(id) > room) break
    shown.add(id)
    room -= size(id)
  }
  return shown
}

/**
 * The tabs in Classic. A tab shows whole or not at all: those the bar cannot hold
 * move under a More tabs button at its end (the selected tab always shows, in its place).
 */
function TabStrip({ tabs, active, onTab, menus }: { tabs: readonly FrameTab[]; active: string | null; onTab: (id: string) => void; menus: ReadonlyMap<string, CatalogNode[]> }) {
  const { t } = useKitEditor()
  const bar = useRef<HTMLDivElement>(null)
  // Each tab's width by id and label, measured while it shows; `null` shows every tab.
  const widths = useRef(new Map<string, number>())
  const [shown, setShown] = useState<Set<string> | null>(null)
  // The latest tabs and selection, read by one observer that lives as long as the strip: a new
  // observer on every render observes the strip again while the browser delivers a resize, which
  // WebKit reports as a ResizeObserver loop.
  const fitRef = useRef<() => void>(() => undefined)
  fitRef.current = () => {
    const element = bar.current
    if (!element) return
    const key = (tab: FrameTab) => `${tab.id}\n${tab.label}`
    for (const button of element.querySelectorAll<HTMLElement>('.kui-ribbon-tab')) {
      const tab = tabs.find((item) => item.id === button.dataset.tab)
      if (tab && !button.hidden) widths.current.set(key(tab), button.offsetWidth)
    }
    // A tab not measured yet (new, or relabelled) shows first, to be measured.
    const next = tabs.every((tab) => widths.current.has(key(tab)))
      ? fitTabs(
          tabs.map((tab) => tab.id),
          new Map(tabs.map((tab) => [tab.id, widths.current.get(key(tab)) ?? 0])),
          element.clientWidth,
          active,
        )
      : null
    setShown((current) => (sameTabs(current, next) ? current : next))
  }
  useLayoutEffect(() => fitRef.current(), [tabs, active, shown])
  useLayoutEffect(() => {
    const element = bar.current
    if (!element || typeof ResizeObserver === 'undefined') return undefined
    const sizes = new ResizeObserver(() => fitRef.current())
    sizes.observe(element)
    return () => sizes.disconnect()
  }, [])
  const hidden = shown === null ? [] : tabs.filter((tab) => !shown.has(tab.id))
  return (
    <div ref={bar} className="kui-frame-tabs">
      <div className="kui-ribbon-tabs" role="tablist">
        {tabs.map((tab) =>
          // File opens its menu, as Word's and Google Docs' do; it is not a ribbon.
          isFileMenu(tab) ? (
            <MenuButton
              key={tab.id}
              trigger={({ toggle, open }) => (
                <button type="button" className="kui-ribbon-tab kui-file-tab" aria-haspopup="menu" aria-expanded={open} hidden={shown !== null && !shown.has(tab.id)} onClick={toggle} data-tab={tab.id} data-testid={`ribbon-tab-${tab.id}`} data-kit-ui-id={tabUiId(tab)}>
                  {tab.label}
                </button>
              )}
            >
              <FileMenuNodes tree={tab.menu!} nodes={menus.get(tab.id) ?? []} />
              <HostButtons place={`menu:${tab.id}`} as="menu" />
            </MenuButton>
          ) : (
            <button key={tab.id} type="button" role="tab" className="kui-ribbon-tab" aria-selected={tab.id === active} hidden={shown !== null && !shown.has(tab.id)} onClick={() => onTab(tab.id)} data-tab={tab.id} data-testid={`ribbon-tab-${tab.id}`} data-kit-ui-id={tabUiId(tab)}>
              {tab.label}
            </button>
          ),
        )}
      </div>
      {hidden.length > 0 ? (
        <MenuButton
          align="end"
          trigger={({ toggle, open }) => (
            <button type="button" className="kui-frame-tabs-more" aria-label={t('moreTabs')} title={t('moreTabs')} aria-haspopup="menu" aria-expanded={open} onClick={toggle} data-testid="ribbon-tabs-more">
              <ChevronDown size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </button>
          )}
        >
          {hidden.map((tab) => (
            <MenuItem key={tab.id} label={tab.label} onSelect={() => onTab(tab.id)} testId={`ribbon-tabs-more-${tab.id}`} uiId={tabUiId(tab)} />
          ))}
        </MenuButton>
      ) : null}
    </div>
  )
}

/** The File tab drawn as the File menu: a menu tab named File, without a ribbon of its own. */
function isFileMenu(tab: FrameTab) {
  return tab.id === 'File' && Boolean(tab.menu) && !tab.ribbon
}

function sameTabs(a: Set<string> | null, b: Set<string> | null) {
  if (a === null || b === null) return a === b
  return a.size === b.size && [...a].every((id) => b.has(id))
}

/** A ribbon tab in Menus: its Classic ribbon in a drop-down panel (Office's collapsed ribbon), scrolling as Classic's does when wider than the window. */
function RibbonDrop({ tab }: { tab: FrameTab }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const ui = useUi()
  const { t } = useKitEditor()
  const state = ui.state(tabUiId(tab))
  return (
    <span ref={anchor} style={{ display: 'inline-flex' }}>
      <button type="button" className="kui-menu-bar-item" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((value) => !value)} data-testid={`ribbon-tab-${tab.id}`} data-kit-ui-id={tabUiId(tab)}>
        {tab.label}
      </button>
      <DropPanel open={open} anchor={anchor} onClose={() => setOpen(false)} label={tab.label} className="kui-drop-ribbon" testId={`ribbon-drop-${tab.id}`}>
        <OverflowStrip className="kui-drop-ribbon-strip" panelClassName="kui-ribbon-panel" resetKey={tab.id} labels={{ start: t('ribbonScrollStart'), end: t('ribbonScrollEnd') }} testId={`ribbon-drop-${tab.id}-scroll`}>
          <fieldset className="kui-element" disabled={state.disabled}>
            {tab.ribbon}
          </fieldset>
        </OverflowStrip>
      </DropPanel>
    </span>
  )
}

/**
 * Menus: every tab in the top bar, a menu tab as a drop-down menu, a ribbon tab as a drop-down panel.
 * More menus than the bar holds scroll, with a fade and a button at the cut edge, as the tab strip does.
 */
function MenusStrip({ tabs, menus }: { tabs: readonly FrameTab[]; menus: ReadonlyMap<string, CatalogNode[]> }) {
  const { t, testId } = useKitEditor()
  return (
    <nav className="kui-menu-nav" aria-label={t('menuBar')} data-testid={`${testId}-menu-bar`}>
      <OverflowStrip className="kui-menu-strip" panelClassName="kui-menu-bar" labels={{ start: t('menusScrollStart'), end: t('menusScrollEnd') }} testId={`${testId}-menu-bar-scroll`}>
        {tabs.map((tab) =>
          tab.menu ? (
            <MenuButton
              key={tab.id}
              trigger={({ toggle, open }) => (
                <button type="button" className="kui-menu-bar-item" aria-expanded={open} onClick={toggle} data-testid={`${testId}-menu-${tab.id}`} data-kit-ui-id={`menu:${tab.id}`}>
                  {tab.label}
                </button>
              )}
            >
              {isFileMenu(tab) ? <FileMenuNodes tree={tab.menu} nodes={menus.get(tab.id) ?? []} /> : <MenuNodes tree={tab.menu} nodes={menus.get(tab.id) ?? []} />}
              <HostButtons place={`menu:${tab.id}`} as="menu" />
            </MenuButton>
          ) : (
            <RibbonDrop key={tab.id} tab={tab} />
          ),
        )}
      </OverflowStrip>
    </nav>
  )
}

/**
 * How a Classic ribbon gives way at step `level` (0 draws it whole), group by group from the end
 * as Office's does, over `groups` (their keys in ribbon order): 1 draws large buttons small; the
 * next steps draw one more group's buttons as icons alone each, from the last group; then each
 * step collapses one more group, from the last, to one button. `ribbonFitSteps` is the last step.
 */
export function ribbonFitAt(level: number, groups: readonly string[]): RibbonFit {
  if (level <= 0) return FULL_RIBBON_FIT
  const count = groups.length
  const iconed = Math.min(count, level - 1)
  const collapsed = Math.min(count, Math.max(0, level - 1 - count))
  const last = (n: number) => new Set(groups.slice(count - n))
  return { size: iconed === count && count > 0 ? 'icon' : 'small', icons: last(iconed), collapsed: last(collapsed) }
}

export function ribbonFitSteps(groups: number) {
  return 1 + 2 * groups
}

/** The ribbon's group elements in order, collapsed ones included, not those inside a drop-down panel. */
function groupElements(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLElement>('[data-ribbon-group]')].filter((group) => !group.closest('.kui-drop-panel'))
}

function ribbonGroups(panel: HTMLElement) {
  return groupElements(panel).map((group) => group.dataset.ribbonGroup ?? '')
}

/** The width the ribbon's groups take together (a panel's scrollWidth stops at its own width). */
function groupsWidth(panel: HTMLElement) {
  return groupElements(panel).reduce((sum, group) => sum + group.offsetWidth, 0)
}

/**
 * Has `observer` watch the panel and its groups, observing only elements it does not watch yet and
 * unobserving those gone. Observing an element again (or anew after `disconnect`) makes the
 * browser report it once more; a render while the browser delivers resizes (a store update in
 * another observer's callback renders before the next callback) would then add a report the
 * delivery cannot reach, which WebKit raises as "ResizeObserver loop completed with undelivered
 * notifications".
 */
function watch(observer: ResizeObserver, watched: Set<Element>, panel: HTMLElement) {
  const now = new Set<Element>([panel, ...groupElements(panel)])
  for (const element of watched) if (!now.has(element)) observer.unobserve(element)
  for (const element of now) if (!watched.has(element)) observer.observe(element)
  watched.clear()
  for (const element of now) watched.add(element)
}

/**
 * Classic's ribbon for the selected tab: its ribbon, or one built from its menu. It takes the
 * steps of `ribbonFitAt` while it overflows; once it fits, or every step is taken, `measure` hears
 * its width (the frame steps down only from the last step). A wider panel, or groups that change
 * size by anything but these steps, start it again from the ribbon drawn whole.
 */
function CommandArea({ tab, nodes, panel, measure }: { tab: FrameTab; nodes: readonly CatalogNode[]; panel: RefObject<HTMLDivElement | null>; measure: (panel: HTMLElement | null) => void }) {
  const { t } = useKitEditor()
  const ui = useUi()
  const content = tab.ribbon ?? (tab.menu ? <MenuRibbon tab={tab} nodes={nodes} /> : null)
  const key = tab.id
  // `fresh` counts restarts, so a restart from the whole ribbon draws again even at step 0.
  const [step, setStep] = useState({ key, level: 0, groups: [] as readonly string[], fresh: 0 })
  const level = step.key === key ? step.level : 0
  const groups = step.key === key ? step.groups : []
  const fit = useMemo(() => ribbonFitAt(level, groups), [groups, level])
  // What the ribbon measured when it last settled, the observer that watches it change, and the
  // elements it watches.
  const settled = useRef({ width: 0, content: 0 })
  const watcher = useRef<ResizeObserver | null>(null)
  const watched = useRef(new Set<Element>())
  useLayoutEffect(() => {
    const element = panel.current
    if (element) {
      const found = ribbonGroups(element)
      const over = element.scrollWidth - element.clientWidth > 1
      if (over && level < ribbonFitSteps(found.length)) {
        setStep((current) => ({ key, level: level + 1, groups: found, fresh: current.fresh }))
        return
      }
      settled.current = { width: element.clientWidth, content: groupsWidth(element) }
      if (watcher.current) watch(watcher.current, watched.current, element)
    }
    measure(element)
  })
  // The ribbon starts again from whole when its panel grows, or when its groups change size by
  // anything but its own steps (the kit's styles or fonts arriving, a group's content changing):
  // a step taken for the old sizes may be more than the new ones need.
  useLayoutEffect(() => {
    const element = panel.current
    if (!element || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => {
      const was = settled.current
      if (element.clientWidth > was.width + 1 || Math.abs(groupsWidth(element) - was.content) > 1) setStep((current) => ({ key, level: 0, groups: current.groups, fresh: current.fresh + 1 }))
    })
    watcher.current = observer
    watch(observer, watched.current, element)
    return () => {
      observer.disconnect()
      watched.current.clear()
      watcher.current = null
    }
  }, [key, panel])
  if (!content) return null
  return (
    <OverflowStrip className="kui-ribbon-body" panelClassName="kui-ribbon-panel" role="tabpanel" resetKey={tab.id} labels={{ start: t('ribbonScrollStart'), end: t('ribbonScrollEnd') }} testId="ribbon-scroll" panelRef={panel}>
      <fieldset className="kui-element" disabled={ui.state(tabUiId(tab)).disabled}>
        <RibbonFitContext.Provider value={fit}>
          <HistoryGroup />
          {content}
        </RibbonFitContext.Provider>
      </fieldset>
    </OverflowStrip>
  )
}

function Watermark({ text }: { text: string }) {
  const pattern = useId()
  // Keep long labels legible on narrow pages. Each tile contains the complete label.
  const { lines, width, height, angle, fontSize, lineHeight } = watermarkTile(text)
  return (
    <svg className="kui-watermark" aria-hidden="true" focusable="false" pointerEvents="none">
      <defs>
        <pattern id={pattern} width={width} height={height} patternUnits="userSpaceOnUse">
          <text transform={`translate(${width / 2} ${height / 2}) rotate(${angle})`} textAnchor="middle" fill="currentColor" fontSize={fontSize}>
            {lines.map((line, i) => <tspan key={i} x="0" y={(i - (lines.length - 1) / 2) * lineHeight}>{line}</tspan>)}
          </text>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${pattern})`} />
    </svg>
  )
}

export function EditorFrame({ barHistory, autosave, tabs, tab, onTab, defaultTab, title, actions, options, rail, sidebar, panels, statusBar = true, exportOptions = NO_EXPORT_OPTIONS, saveCopy, commentOptions = NO_COMMENT_OPTIONS, findOptions = NO_FIND_OPTIONS, shortcuts: kitShortcuts = NO_SHORTCUTS, frameKeys: kitFrameKeys = NO_FRAME_KEYS, ownKeys = NO_OWN_KEYS, propertiesOptions, children, ...shell }: EditorFrameProps) {
  const editor = useKitEditor()
  const { host, phrase, testId } = editor
  // KitCommon's entries (CM-F9, CM-F15): `file.export` and `file.print` run without parameters
  // open the export dialog and print through the host; the keys are the frame's.
  const exporter = useExport(exportOptions)
  useSaveCopy(saveCopy)
  const printer = usePrint(shell.hiddenCommands)
  // KitTemplates 1.0: File ▸ New…'s shared gallery (TH4) and File ▸ Save as Template… (TH7).
  const templates = useTemplates()
  const { opens } = editor
  const exportAvailable = exporter.available
  const openExport = exporter.open
  useEffect(() => (exportAvailable ? opens?.('file.export', openExport) : undefined), [exportAvailable, openExport, opens])
  const printAvailable = printer.available
  const print = printer.open
  useEffect(() => (printAvailable ? opens?.('file.print', print) : undefined), [opens, print, printAvailable])
  // Comments (CM-C7, CM-C10): New Comment and `comment.add` without parameters start a thread on
  // the selection; `view.comments` without parameters toggles the panel. A comment sent, or a
  // field left with Escape, gives the keyboard back to the document (H10) once the focus settles
  // (a thread beside its marker gives it to the marker as it closes), unless something outside the
  // comments took it meanwhile.
  const keyboardHome = useRef(shell.keyboardHome)
  keyboardHome.current = shell.keyboardHome
  const root = useRef<HTMLDivElement>(null)
  const commentsFrame = useMemo<CommentsFrame>(
    () => ({
      returnKeyboard: () => {
        window.setTimeout(() => {
          const active = document.activeElement
          const lost = !active || active === document.body || active === document.documentElement || !active.isConnected
          if (!lost && !active.closest(COMMENTS_UI)) return
          ;(keyboardHome.current?.() ?? root.current)?.focus({ preventScroll: true })
        }, 0)
      },
    }),
    [],
  )
  const comments = useComments(commentOptions, commentsFrame)
  const commentsAvailable = comments.available
  // New Comment with nothing selected waits for a press in the document (`placeAt`): the next press
  // there (not in the panel or the bars) is the place, and does nothing else; Escape stops waiting.
  const main = useRef<HTMLDivElement>(null)
  const { placing, place, stopPlacing } = comments
  useEffect(() => {
    const area = main.current
    if (!placing || !area) return undefined
    const press = (event: PointerEvent) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      // The click that follows in the document is the place's too.
      const click = (follow: MouseEvent) => {
        if (!(follow.target instanceof Node && area.contains(follow.target))) return
        follow.preventDefault()
        follow.stopPropagation()
      }
      window.addEventListener('click', click, { capture: true, once: true })
      window.setTimeout(() => window.removeEventListener('click', click, true), 500)
      place({ x: event.clientX, y: event.clientY }, event.target instanceof Element ? event.target : null)
    }
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      stopPlacing()
    }
    area.addEventListener('pointerdown', press, true)
    window.addEventListener('keydown', key, true)
    return () => {
      area.removeEventListener('pointerdown', press, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [place, placing, stopPlacing])
  const { startNew, toggle: toggleComments } = comments
  const startsComments = (commentsAvailable || Boolean(commentOptions?.onNew)) && comments.canComment
  useEffect(() => (commentsAvailable ? opens?.('view.comments', toggleComments) : undefined), [commentsAvailable, opens, toggleComments])
  useEffect(() => (startsComments ? opens?.('comment.add', startNew) : undefined), [opens, startNew, startsComments])
  // Find (CM-S7), Properties (CM-S10), the command palette and the list of shortcuts (CM-S8).
  const finder = useFind(findOptions)
  const properties = useProperties(propertiesOptions, shell.hiddenCommands)
  const [palette, setPalette] = useState(false)
  const [shortcuts, setShortcuts] = useState(false)
  const findAvailable = finder.available
  const showFind = finder.show
  const propertiesAvailable = properties.available
  const openProperties = properties.open
  useEffect(() => (findAvailable ? opens?.('edit.find', () => showFind(false)) : undefined), [findAvailable, opens, showFind])
  useEffect(() => (findAvailable && finder.replaces ? opens?.('edit.replace', () => showFind(true)) : undefined), [findAvailable, finder.replaces, opens, showFind])
  useEffect(() => (propertiesAvailable ? opens?.('file.properties', () => void openProperties()) : undefined), [opens, openProperties, propertiesAvailable])
  const t = editor.t
  // The shared actions' keys (CM-T4): a key a command of the kit binds on this platform stays the
  // kit's, and that action has no key here (its row, its button and the list of shortcuts reach it).
  const mac = isMac()
  const { hiddenCommands, ctrlShortcuts, zoomKeys = 'commands' } = shell
  // The kit's keys: its commands', its `kit:` menu rows', its frame keys' and those its own code handles.
  const kitRowKeys = useMemo(() => tabs.flatMap((item) => item.menu?.rows ?? []).filter((row) => row.command.startsWith('kit:') && row.shortcut).map((row) => ({ key: row.shortcut as string, label: row.label })), [tabs])
  const allOwn = useMemo(() => [...ownKeys, ...kitRowKeys, ...kitFrameKeys.map((item) => item.key)], [kitFrameKeys, kitRowKeys, ownKeys])
  const ceded = useMemo(() => cededKeys(editor.commands, { mac, ctrl: ctrlShortcuts, hidden: hiddenCommands, own: allOwn }), [allOwn, ctrlShortcuts, editor.commands, hiddenCommands, mac])
  /** Which shared actions this kit has, by the shared key's id. */
  const has: Record<string, boolean> = {
    palette: true,
    export: exportAvailable,
    print: printAvailable,
    newComment: startsComments,
    find: findAvailable,
    replace: findAvailable && finder.replaces,
    replaceH: findAvailable && finder.replaces,
    findNext: findAvailable && finder.query !== '',
    findNextF3: findAvailable && finder.query !== '',
    findPrevious: findAvailable && finder.query !== '',
    findPreviousF3: findAvailable && finder.query !== '',
    fit: shell.zoomControl?.fit !== false && Boolean(shell.canvas) && zoomKeys !== 'none',
    zoomIn: Boolean(shell.canvas) && zoomKeys !== 'none',
    zoomOut: Boolean(shell.canvas) && zoomKeys !== 'none',
  }
  // With `zoomKeys: 'frame'` the kit gives the zoom keys to the frame itself.
  const cededHere = (id: string) => ceded.has(id) && !(zoomKeys === 'frame' && (id === 'fit' || id === 'zoomIn' || id === 'zoomOut'))
  const frameKeys = useMemo<FrameKey[]>(
    () =>
      SHARED_KEYS.filter((key) => (has[key.id] || (findAvailable && key.id.startsWith('find'))) && !(key.offMac && mac)).map((key) => {
        const holder = cededHere(key.id) ? ceded.get(key.id) : undefined
        return { label: t(key.label), shortcut: sharedShortcutLabel(key, mac), ...(holder ? { ceded: editor.phrase(holder.title || holder.id) } : {}) }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ceded, editor.phrase, mac, t, zoomKeys, ...Object.values(has)],
  )
  /** The shared keys this kit's commands hold, for the shared editor test (`data-ceded-keys`). */
  const cededList = SHARED_KEYS.filter((key) => has[key.id] && cededHere(key.id) && !(key.offMac && mac)).map((key) => key.shortcut).join(' ')
  const paletteControl = useMemo(() => ({ show: () => setPalette(true) }), [])
  const shortcutsControl = useMemo(() => ({ show: () => setShortcuts(true) }), [])
  // The list of shortcuts is in More once the kit's commands have keys (CM-S8).
  const keyed = editor.commands.some((command) => Boolean(command.shortcut))
  const kitKeys = shell.onKeyDown
  const sharedActions: Record<string, () => void> = {
    palette: paletteControl.show,
    export: openExport,
    print,
    newComment: startNew,
    find: () => showFind(false),
    replace: () => showFind(true),
    replaceH: () => showFind(true),
    findNext: finder.next,
    findNextF3: finder.next,
    findPrevious: finder.previous,
    findPreviousF3: finder.previous,
  }
  /** The kit's frame keys that match `event`, of those that fire in a field when `inField`. */
  const kitKey = (event: KeyboardEvent<HTMLDivElement>, inField: boolean) => kitFrameKeys.find((item) => (!inField || item.inFields) && shortcutMatches(item.key, event, mac))
  /**
   * The keys that reach the frame from a text field: the kit's `inFields` keys; find's (CM-S7)
   * from any field of the editor; and every shared key from the frame's own fields (the find
   * field, the zoom percentage).
   */
  const fieldKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const own = kitKey(event, true)
    if (own) {
      own.run()
      return true
    }
    const inFrameUi = event.target instanceof Element && event.target.closest('.kui-find-host, .kui-status-bar') !== null
    for (const id of inFrameUi ? SHARED_KEYS.map((key) => key.id) : ['find', 'replace', 'replaceH']) {
      const key = SHARED_KEYS.find((item) => item.id === id)!
      if (!has[id] || cededHere(id) || (key.offMac && mac) || !shortcutMatches(key.shortcut, event, mac)) continue
      const act = sharedActions[id]
      if (!act) continue
      act()
      return true
    }
    return false
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const own = kitKey(event, false)
    if (own) {
      own.run()
      return true
    }
    // Escape from the content closes the find bar while it is open (CM-S7).
    if (finder.open && event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      finder.close()
      return true
    }
    for (const key of SHARED_KEYS) {
      const act = sharedActions[key.id]
      if (!act || !has[key.id] || cededHere(key.id) || (key.offMac && mac)) continue
      if (!shortcutMatches(key.shortcut, event, mac)) continue
      act()
      return true
    }
    return kitKeys?.(event) ?? false
  }
  const ui = useUi()
  const commandPanel = useRef<HTMLDivElement>(null)
  const declaredPanels = host.declaration?.panels
  const hidePanels = ui.state('panel:*').hidden || Boolean(declaredPanels?.length && declaredPanels.every(panel => ui.state(panel.id).hidden))
  const readOnly = host.readOnly === true
  const touch = useTouchDensity()

  // A menu only the host's buttons fill gets a tab, as the menu bars drew it, in a kit with menus.
  const add = ui.config.add
  const kitTabs = tabs
  const allTabs = useMemo<readonly FrameTab[]>(() => {
    // File is always the first tab, in Menus and Classic, whatever order the kit lists its tabs in.
    const file = kitTabs.findIndex((item) => item.id === 'File')
    const tabs = file > 0 ? [kitTabs[file], ...kitTabs.slice(0, file), ...kitTabs.slice(file + 1)] : kitTabs
    if (!tabs.some((item) => item.menu)) return tabs
    const extra = add
      .map((item) => item.place)
      .filter((place) => place.startsWith('menu:') && !place.includes('/'))
      .map((place) => place.slice('menu:'.length))
      .filter((label, index, all) => all.indexOf(label) === index && !tabs.some((item) => item.id === label))
    return extra.length ? [...tabs, ...extra.map((label) => ({ id: label, label: phrase(label), menu: { rows: [] } }))] : tabs
  }, [add, phrase, kitTabs])
  const menus = useVisibleMenus(allTabs)
  const shown = allTabs.filter((item) => {
    // A menu tab answers to its menu's id (`menu:File`) and also to `tab:<id>` (section 9): hiding
    // `tab:*` (no toolbar) takes it off the bar without refusing the commands in it.
    if (ui.state(tabUiId(item)).hidden || (item.menu && ui.state(`tab:${item.id}`).hidden) || (readOnly && !item.view)) return false
    if (!item.menu || item.ribbon) return true
    // The File menu also holds New… and Save as Template… (KitTemplates 1.0), with no row of the kit's.
    if (isFileMenu(item) && (templates.gallery || templates.saveAvailable)) return true
    return (menus.get(item.id)?.length ?? 0) > 0 || (item.menu.before?.length ?? 0) > 0 || ui.buttons(`menu:${item.id}`).length > 0
  })

  // Without tabs, Menus and Classic draw the same: there is no mode to choose. Nor with tabs that
  // are all menus (a File menu alone) in a kit that declares no `ui.display`: they open as menus,
  // with no command area and no mode button.
  const onlyMenus = shown.length > 0 && host.display == null && shown.every((item) => item.menu && !item.ribbon)
  const display = useDisplayMode(host, shown.length > 0 && !onlyMenus)

  const [own, setOwn] = useState<string | null>(defaultTab ?? null)
  const wanted = tab ?? own
  // Without a kit's choice, the first tab that is not File (its commands are kept, not used, as Office's backstage).
  const active = shown.find((item) => item.id === wanted) ?? shown.find((item) => item.id === defaultTab) ?? shown.find((item) => item.id.toLowerCase() !== 'file') ?? shown[0] ?? null
  const activeId = active?.id ?? null
  const choose = useCallback(
    (id: string) => {
      setOwn(id)
      onTab?.(id)
    },
    [onTab],
  )
  // Before paint, so a hidden tab's content is never drawn: a kit that chooses the tab hears the move.
  useLayoutEffect(() => {
    if (tab !== undefined && activeId !== null && activeId !== tab) onTab?.(activeId)
  }, [activeId, onTab, tab])

  const fit = useStepDown(root, display.chosen, activeId ?? '', display.allowed)
  // File ▸ Export ▸ lists the manifest's formats, labelled as the export dialog labels them.
  const formatLabels = exportOptions.formatLabels
  const fileContext = useMemo<FrameFile>(
    () => ({
      formats: (host.exports ?? []).map((entry) => {
        const id = entry.extension.toLowerCase()
        return { id, label: formatLabels?.[id] ?? id.toUpperCase() }
      }),
      openExport: (format) => openExport(format ? { format } : {}),
      exportAvailable,
      templates: { gallery: templates.gallery, openGallery: templates.openGallery, saveAvailable: templates.saveAvailable, saveAsTemplate: templates.saveAsTemplate },
    }),
    [exportAvailable, formatLabels, host.exports, openExport, templates.gallery, templates.openGallery, templates.saveAvailable, templates.saveAsTemplate],
  )
  const mode = fit.effective

  const top = (
    <>
      <div className="kui-frame-top" data-menus-only={onlyMenus || undefined} data-testid={`${testId}-top-bar`}>
        {title ? <div className="kui-frame-title">{title}</div> : null}
        {mode === 'menus' ? <MenusStrip tabs={shown} menus={menus} /> : <TabStrip tabs={shown} active={activeId} onTab={choose} menus={menus} />}
        <div className="kui-ribbon-end">
          <DocumentActions
            before={
              <>
                {actions}
                {commentsAvailable ? <CommentsButton comments={comments} /> : null}
              </>
            }
            // Only when there are rows: an element, even one that draws nothing, would draw an empty More.
            mode={display.allowed.length > 1 && !ui.state('action:mode').hidden ? <ModeMenuItems display={display} shown={mode} /> : undefined}
            // A frame of menus alone has no ribbon to hold Undo and Redo: they stay in the bar.
            history={barHistory ?? onlyMenus}
            more={keyed ? <MenuItem icon={Keyboard} label={t('keyboardShortcuts')} onSelect={() => setShortcuts(true)} testId={`${testId}-shortcuts-open`} /> : null}
          />
        </div>
      </div>
      {mode === 'classic' && active ? <CommandArea tab={active} nodes={menus.get(active.id) ?? []} panel={commandPanel} measure={fit.measure} /> : null}
      {/* A read-only document has no tools (the rail is not drawn either), so no tool options. */}
      {options && !readOnly ? <ToolOptionsBar>{options}</ToolOptionsBar> : null}
    </>
  )
  return (
    <FrameModeContext.Provider value={mode}>
      <FrameFileContext.Provider value={fileContext}>
      <FrameDisplayContext.Provider value={display}>
      <FrameCommentsContext.Provider value={comments}>
      <FrameFindContext.Provider value={finder}>
      <FramePaletteContext.Provider value={paletteControl}>
      <FrameShortcutsContext.Provider value={shortcutsControl}>
      <ConfirmProvider>
      <ShellFrame {...shell} zoomKeys={zoomKeys} onKeyDown={onKeyDown} fieldKeys={fieldKeys} statusBar={statusBar} top={top} frame={{ ref: root, mode, chosen: display.chosen, touch, viewOnly: readOnly, ceded: cededList }}>
        <div className="kui-frame-body">
          {rail && !readOnly ? rail : null}
          {!hidePanels && sidebar}
          <div ref={main} className="kui-frame-main" data-placing-comment={placing || undefined}>
            {children}
            {placing ? (
              <div className="kui-comment-place-hint" role="status" data-testid={`${testId}-comment-place-hint`}>
                {t('commentPlaceHint')}
              </div>
            ) : null}
            {host.watermark && <Watermark text={host.watermark.text} />}
            {finder.bar ? <div className="kui-find-host">{finder.bar}</div> : null}
          </div>
          {!hidePanels && panels}
          {commentsAvailable && comments.shown ? (
            <fieldset
              className="kui-frame-comments"
              data-kit-ui-id="panel:comments"
              disabled={ui.state('panel:comments').disabled}
              onKeyDown={(event) => {
                // Escape in a thread's reply field (one the panel leaves to its container): back to the document.
                if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && event.target instanceof HTMLTextAreaElement && event.target.closest('[data-thread]')) commentsFrame.returnKeyboard()
              }}
            >
              <CommentsPanel {...comments.panelProps} />
              {commentOptions.overlay}
            </fieldset>
          ) : null}
        </div>
        {autosave ? <Autosave {...(autosave === true ? {} : autosave)} /> : null}
        {exporter.dialog}
        {properties.dialog}
        {printer.dialog}
        {templates.dialog}
        {palette ? <CommandPalette onClose={() => setPalette(false)} /> : null}
        {shortcuts ? <ShortcutsDialog frame={frameKeys} kit={kitShortcuts} {...(shell.hiddenCommands ? { hidden: shell.hiddenCommands } : {})} onClose={() => setShortcuts(false)} /> : null}
      </ShellFrame>
      </ConfirmProvider>
      </FrameShortcutsContext.Provider>
      </FramePaletteContext.Provider>
      </FrameFindContext.Provider>
      </FrameCommentsContext.Provider>
      </FrameDisplayContext.Provider>
      </FrameFileContext.Provider>
    </FrameModeContext.Provider>
  )
}
