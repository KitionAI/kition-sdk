// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TypeIcon as Type } from '@kition/tessera/icons/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CommandButton, CommandTab, KitEditorProvider, ToolButton, type KitEditor, type KitTools } from '../editor'
import { RibbonButton, RibbonFitContext, RibbonGroup } from '@kition/tessera/ui'
import { DrawingFormatGroup, DrawingInsertGroup } from '../drawing'
import { InkGroup } from '../ink'
import { EMPTY_UI_CONFIG, uiState, type UiConfig } from '../uiConfig'
import { createUiStore } from '../uiStore'
import type { KitCommand } from '../engine/kitModule'
import { EditorFrame, ribbonFitAt, ribbonFitSteps, useFrameDisplay, useFrameMode, type EditorFrameProps } from './EditorFrame'
import { catalogTabs, type FrameTab } from './menus'
import type { DisplayMode } from './modes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const command = (id: string, menu: string[]): KitCommand => ({ id, title: id, description: null, group: '', mutates: true, enabled: true, menu, shortcut: null })
const COMMANDS = [command('edit.undo', ['Edit']), command('edit.redo', ['Edit']), command('edit.paste', ['Edit']), command('x', ['Home'])]

/** Resize observers by what they watch: the test resizes the frame's root only. */
let observers: Array<{ target: Element; callback: ResizeObserverCallback }> = []
class FakeResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    observers.push({ target, callback: this.callback })
  }
  unobserve() {}
  disconnect() {}
}
function resizeFrame(width: number) {
  act(() => {
    for (const { target, callback } of observers) if (target.classList.contains('kui-app')) callback([{ contentRect: { width } } as unknown as ResizeObserverEntry], {} as ResizeObserver)
  })
}

let container: HTMLDivElement
let roots: Root[] = []
beforeEach(() => localStorage.clear())
afterEach(() => {
  for (const root of roots) act(() => root.unmount())
  roots = []
  observers = []
  container?.remove()
  vi.unstubAllGlobals()
})

function render(node: ReactNode) {
  container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(node))
}

function fakeEditor({ config = {}, display = 'classic', readOnly = false }: { config?: Partial<UiConfig>; display?: DisplayMode | null; readOnly?: boolean } = {}) {
  const ui = createUiStore({ ...EMPTY_UI_CONFIG, ...config }, null, () => undefined)
  return {
    session: { doc: { info: { canUndo: true, canRedo: false, dirty: false, revision: 1 } }, dirty: false, saving: false, editedBy: null },
    host: { ui, kit: { id: 'kit.test', version: '1' }, display, readOnly, init: { locale: 'en-US', capabilities: [], shortcuts: [], document: { path: 'a' } }, declaration: null, peer: { handle() {} }, openAgent: vi.fn() },
    commands: COMMANDS,
    canUndo: true,
    canRedo: false,
    byId: new Map(COMMANDS.map((item) => [item.id, item])),
    enabled: () => true,
    run: vi.fn(async () => null),
    ask: vi.fn(),
    query: vi.fn(),
    save: vi.fn(async () => undefined),
    dialog: null,
    setDialog: vi.fn(),
    t: (key: string) => key,
    phrase: (english: string) => english,
    testId: 'k',
  } as unknown as KitEditor
}

const HOME: FrameTab = {
  id: 'home',
  label: 'Home',
  ribbon: (
    <>
      <RibbonGroup label="Clipboard">
        <RibbonButton label="Paste" primary />
        <RibbonButton label="Cut" />
      </RibbonGroup>
      <RibbonGroup label="Font" icon={Type}>
        <CommandButton command="x" />
      </RibbonGroup>
    </>
  ),
}
const VIEW: FrameTab = {
  id: 'view',
  label: 'View',
  view: true,
  ribbon: (
    <RibbonGroup label="Zoom">
      <RibbonButton label="Fit" primary />
    </RibbonGroup>
  ),
}
const EDIT_MENU = catalogTabs([{ path: ['Edit'], label: 'Undo', command: 'edit.undo' }])

function frame(editor: KitEditor, tabs: readonly FrameTab[] = [HOME, VIEW], props: Partial<EditorFrameProps> = {}) {
  return (
    <KitEditorProvider editor={editor}>
      <EditorFrame tabs={tabs} {...props}>
        <div data-testid="body" />
      </EditorFrame>
    </KitEditorProvider>
  )
}

/** The width the tests give Classic's Undo and Redo group (`HistoryGroup`), which never collapses. */
const HISTORY = 60
const app = () => document.querySelector('.kui-app') as HTMLElement
const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const click = (element: Element | null) => act(() => void element?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const labels = (selector: string) => [...document.querySelectorAll(`${selector} button[aria-label]`)].map((button) => button.getAttribute('aria-label'))

describe('EditorFrame modes', () => {
  it("opens in the kit's default mode and keeps the person's choice per kit", () => {
    render(frame(fakeEditor({ display: 'menus' })))
    expect(app().dataset.mode).toBe('menus')
    click(byTestId('k-more'))
    click(byTestId('k-mode-classic'))
    expect(app().dataset.mode).toBe('classic')
    // Undo and Redo first (HistoryGroup), then the tab's ribbon.
    expect(labels('.kui-ribbon-panel')).toEqual(['undo', 'redo', 'Paste', 'Cut', 'x'])
    expect(localStorage.getItem('kui.mode.kit.test')).toBe('classic')
    act(() => roots.pop()?.unmount())
    render(frame(fakeEditor({ display: 'menus' })))
    expect(app().dataset.mode).toBe('classic')
  })

  it('opens in Classic when neither the person, the host nor the kit names a mode, and offers two', () => {
    render(frame(fakeEditor({ display: null })))
    expect(app().dataset.mode).toBe('classic')
    click(byTestId('k-more'))
    expect([...document.querySelectorAll('.kui-popover [data-testid^="k-mode-"]')].map((item) => item.getAttribute('data-testid'))).toEqual(['k-mode-menus', 'k-mode-classic'])
  })

  it('offers only the modes the host allows, and opens in its preset', () => {
    // A stored value that names no mode (Single line, which is gone) is not a choice.
    localStorage.setItem('kui.mode.kit.test', 'line')
    render(frame(fakeEditor({ config: { modes: { allowed: ['menus', 'classic'], default: 'classic' } } })))
    expect(app().dataset.mode).toBe('classic')
    click(byTestId('k-more'))
    expect(['menus', 'line', 'classic', 'focus'].map((mode) => byTestId(`k-mode-${mode}`) !== null)).toEqual([true, false, true, false])
  })

  it('lists the modes in More under a heading, the chosen one checked, apart from Customize', () => {
    const editor = fakeEditor({ display: 'menus' })
    const customize = createUiStore(EMPTY_UI_CONFIG, async () => undefined, () => undefined)
    Object.assign(editor.host, { ui: customize, declaration: {} })
    render(frame(editor))
    click(byTestId('k-more'))
    const menu = document.querySelector('.kui-popover')!
    const children = [...menu.children].map((child) => (child.classList.contains('kui-menu-separator') ? '---' : child.getAttribute('data-testid')))
    expect(children).toEqual(['k-mode', 'k-mode-menus', 'k-mode-classic', '---', 'k-customize'])
    expect(byTestId('k-mode')?.textContent).toBe('modeMenu')
    expect(['menus', 'classic'].map((mode) => byTestId(`k-mode-${mode}`)?.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    click(byTestId('k-mode-classic'))
    expect(app().dataset.mode).toBe('classic')
    click(byTestId('k-more'))
    expect(['menus', 'classic'].map((mode) => byTestId(`k-mode-${mode}`)?.getAttribute('aria-checked'))).toEqual(['false', 'true'])
  })

  it('draws no mode rows in More when the host allows one mode or hides them', () => {
    render(frame(fakeEditor({ config: { modes: { allowed: ['classic'], default: null } } })))
    click(byTestId('k-more'))
    expect(byTestId('k-mode')).toBeNull()
    expect(document.querySelector('[data-testid^="k-mode-"]')).toBeNull()
    act(() => roots.pop()?.unmount())
    render(frame(fakeEditor({ config: { hide: ['action:mode'] } })))
    click(byTestId('k-more'))
    expect(byTestId('k-mode')).toBeNull()
    expect(document.querySelector('[data-testid^="k-mode-"]')).toBeNull()
  })

  it("steps down to fit the window and back, marking the step on More's mode rows", () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    render(frame(fakeEditor({ display: 'classic' })))
    resizeFrame(600)
    expect(app().dataset.mode).toBe('menus')
    expect(app().dataset.chosenMode).toBe('classic')
    click(byTestId('k-more'))
    expect(byTestId('k-mode')?.dataset.stepped).toBe('true')
    expect(byTestId('k-mode-classic')?.getAttribute('aria-checked')).toBe('true')
    click(byTestId('k-more'))
    resizeFrame(1024)
    expect(app().dataset.mode).toBe('classic')
    click(byTestId('k-more'))
    expect(byTestId('k-mode')).not.toBeNull()
    expect(byTestId('k-mode')?.dataset.stepped).toBeUndefined()
  })
})

describe('EditorFrame tabs', () => {
  it('opens a ribbon tab as a drop-down panel and a menu tab as a menu in Menus', () => {
    const editor = fakeEditor({ display: 'menus' })
    render(frame(editor, [HOME, ...EDIT_MENU]))
    expect(document.querySelector('.kui-ribbon-body')).toBeNull()
    click(byTestId('ribbon-tab-home'))
    expect(labels('[data-testid="ribbon-drop-home"]')).toEqual(['Paste', 'Cut', 'x'])
    click(byTestId('k-cmd-x'))
    expect(editor.run).toHaveBeenCalledWith('x', undefined)
    expect(byTestId('ribbon-drop-home')).toBeNull()
    click(byTestId('k-menu-Edit'))
    expect(document.querySelector('.kui-popover [data-kit-ui-id="command:edit.undo"]')).not.toBeNull()
  })

  it('draws File first in Menus and Classic, whatever order the kit lists it in', () => {
    const FILE: FrameTab = { id: 'File', label: 'File', menu: { rows: [{ path: ['File'], label: 'Properties…', command: 'file.properties' }] } }
    for (const display of ['menus', 'classic'] as const) {
      render(frame(fakeEditor({ display }), [HOME, FILE, ...EDIT_MENU]))
      const order = [...container!.querySelectorAll<HTMLElement>('button[data-testid^="ribbon-tab-"], button[data-testid^="k-menu-"]')].map((el) => el.textContent?.trim())
      expect(order[0], display).toBe('File')
      expect(order.length, display).toBe(3)
    }
  })

  it('gives a menu tab without a ribbon one built from its rows', () => {
    // Undo is a row here too; the ribbon leaves it to its first group (HistoryGroup).
    const editor = fakeEditor({ display: 'classic' })
    render(frame(editor, catalogTabs([...EDIT_MENU[0].menu!.rows, { path: ['Edit'], label: 'Paste', command: 'edit.paste' }])))
    const button = document.querySelector('.kui-ribbon-panel [data-testid="k-cmd-edit.paste"]') as HTMLElement
    expect(button.closest('[data-kit-ui-id="menu:Edit"]')).not.toBeNull()
    click(button)
    expect(editor.run).toHaveBeenCalledWith('edit.paste')
  })

  it("draws Undo and Redo as Classic's first ribbon group on every tab, following the history, and none in Menus", () => {
    const editor = fakeEditor({ display: 'classic' })
    render(frame(editor))
    const first = () => document.querySelector('.kui-ribbon-panel fieldset > *')
    expect(first()?.getAttribute('data-ribbon-group')).toBe('history')
    expect([...first()!.querySelectorAll('[data-testid]')].map((button) => button.getAttribute('data-testid'))).toEqual(['k-undo', 'k-redo'])
    expect((byTestId('k-undo') as HTMLButtonElement).disabled).toBe(false)
    expect((byTestId('k-redo') as HTMLButtonElement).disabled).toBe(true)
    click(byTestId('k-undo'))
    expect(editor.run).toHaveBeenCalledWith('edit.undo', {})
    click(byTestId('ribbon-tab-view'))
    expect(first()?.getAttribute('data-ribbon-group')).toBe('history')
    // The top bar has neither.
    expect(document.querySelector('.kui-ribbon-end [data-testid="k-undo"], .kui-ribbon-end [data-testid="k-redo"]')).toBeNull()
    act(() => roots.pop()?.unmount())
    render(frame(fakeEditor({ display: 'menus' })))
    expect(byTestId('k-undo')).toBeNull()
    expect(byTestId('k-redo')).toBeNull()
  })

  it('keeps Undo and Redo in the top bar of a frame of menus alone, which has no ribbon to hold them', () => {
    const editor = fakeEditor({ display: null })
    render(frame(editor, [{ id: 'File', label: 'File', menu: { rows: [{ path: ['File'], label: 'Properties…', command: 'file.properties' }] } }]))
    const bar = document.querySelector('.kui-ribbon-end') as HTMLElement
    expect(bar.querySelector('[data-testid="k-undo"]')).not.toBeNull()
    expect((bar.querySelector('[data-testid="k-redo"]') as HTMLButtonElement).disabled).toBe(true)
    click(bar.querySelector('[data-testid="k-undo"]'))
    expect(editor.run).toHaveBeenCalledWith('edit.undo', {})
    expect(document.querySelector('.kui-ribbon-panel')).toBeNull()
  })

  it("leaves Undo and Redo out of a generated ribbon while its first group draws them, and keeps them in the menu", () => {
    const rows = ['undo', 'redo', 'paste'].map((id) => ({ path: ['Edit'], label: id, command: `edit.${id}` }))
    render(frame(fakeEditor({ display: 'classic' }), catalogTabs(rows)))
    expect(document.querySelector('.kui-ribbon-panel [data-testid="k-cmd-edit.undo"], .kui-ribbon-panel [data-testid="k-cmd-edit.redo"]')).toBeNull()
    expect(document.querySelector('.kui-ribbon-panel [data-testid="k-cmd-edit.paste"]')).not.toBeNull()
    expect(byTestId('k-undo')).not.toBeNull()
    expect(byTestId('k-undo')?.closest('.kui-ribbon-panel [data-ribbon-group="history"]')).not.toBeNull()
    act(() => roots.pop()?.unmount())
    render(frame(fakeEditor({ display: 'menus' }), catalogTabs(rows)))
    click(byTestId('k-menu-Edit'))
    expect(document.querySelector('.kui-popover [data-kit-ui-id="command:edit.undo"]')).not.toBeNull()
  })

  it("draws a kit's before action without an icon of its own with a command icon in the ribbon, and none in the menu", () => {
    // File is a menu in both modes, so the ribbon's case is another menu tab's (Insert).
    const onSelect = vi.fn()
    const tabs = catalogTabs([{ path: ['Insert'], label: 'Paste', command: 'edit.paste' }], { before: { Insert: [{ label: 'Download', onSelect, testId: 'k-download' }] } })
    render(frame(fakeEditor({ display: 'classic' }), tabs))
    expect(byTestId('k-download')?.querySelector('svg')).not.toBeNull()
    click(byTestId('k-download'))
    expect(onSelect).toHaveBeenCalled()
    act(() => roots.pop()?.unmount())
    render(frame(fakeEditor({ display: 'menus' }), tabs))
    click(byTestId('k-menu-Insert'))
    expect(byTestId('k-download')).not.toBeNull()
    expect(document.querySelector('.kui-popover [data-testid="k-download"] svg')).toBeNull()
    act(() => roots.pop()?.unmount())
    // File's before action, in Classic's File menu: no icon either.
    const file = catalogTabs([{ path: ['File'], label: 'Export', command: 'file.export' }], { before: { File: [{ label: 'Download', onSelect, testId: 'k-download' }] } })
    render(frame(fakeEditor({ display: 'classic' }), file))
    click(byTestId('ribbon-tab-File'))
    expect(byTestId('k-download')).not.toBeNull()
    expect(document.querySelector('.kui-popover [data-testid="k-download"] svg')).toBeNull()
  })

  it('takes menu tabs off the bar too when the host hides tab:* (no toolbar), and keeps their commands', () => {
    const tabs = catalogTabs([
      { path: ['File'], label: 'Export', command: 'file.export' },
      { path: ['View'], label: 'Fit', command: 'x' },
    ])
    for (const display of ['menus', 'classic'] as const) {
      render(frame(fakeEditor({ display, config: { hide: ['tab:*'] } }), tabs))
      expect(document.querySelector('[data-kit-ui-id="menu:File"], [data-kit-ui-id="menu:View"]')).toBeNull()
      act(() => roots.pop()?.unmount())
    }
    // Hidden as a tab, not refused as a menu: the commands still run (a key, the agent).
    expect(uiState({ ...EMPTY_UI_CONFIG, hide: ['tab:*'] }, 'command:x', ['View']).denied).toBe(false)
    render(frame(fakeEditor({ display: 'menus', config: { hide: ['tab:View'] } }), tabs))
    expect(document.querySelector('[data-kit-ui-id="menu:View"]')).toBeNull()
    expect(document.querySelector('[data-kit-ui-id="menu:File"]')).not.toBeNull()
  })

  it('shows a viewer with no toolbar no menu tab, its viewing tabs (View, Help) and kit rows included (sdk-v3)', () => {
    const tabs = catalogTabs(
      [
        { path: ['File'], label: 'Export', command: 'file.export' },
        { path: ['View'], label: 'Fit', command: 'x' },
        { path: ['Help'], label: 'About', command: 'kit:about' },
      ],
      { view: ['View', 'Help'] },
    )
    const menuTabs = () => [...document.querySelectorAll('[data-kit-ui-id^="menu:"]')].map((element) => element.getAttribute('data-kit-ui-id'))
    for (const display of ['menus', 'classic'] as const) {
      render(frame(fakeEditor({ display, readOnly: true, config: { hide: ['tab:*'] } }), tabs))
      expect(menuTabs(), display).toEqual([])
      act(() => roots.pop()?.unmount())
    }
    // Without the hide, a viewer has the viewing tabs only.
    render(frame(fakeEditor({ display: 'menus', readOnly: true }), tabs))
    expect(menuTabs()).toEqual(['menu:View', 'menu:Help'])
  })

  it('draws no tool options in a read-only document, as it draws no tool rail', () => {
    render(frame(fakeEditor(), [HOME, VIEW], { options: <span data-testid="tool-options" />, rail: <span data-testid="tool-rail" /> }))
    expect(byTestId('tool-options')).not.toBeNull()
    act(() => roots.pop()?.unmount())
    render(frame(fakeEditor({ readOnly: true }), [HOME, VIEW], { options: <span data-testid="tool-options" />, rail: <span data-testid="tool-rail" /> }))
    expect(byTestId('tool-options')).toBeNull()
    expect(byTestId('tool-rail')).toBeNull()
  })

  it('moves off a hidden active tab, and draws no command area when every tab is hidden', () => {
    const onTab = vi.fn()
    render(frame(fakeEditor({ config: { hide: ['tab:view'] } }), [HOME, VIEW], { tab: 'view', onTab }))
    expect(onTab).toHaveBeenCalledWith('home')
    expect(byTestId('ribbon-tab-view')).toBeNull()
    act(() => roots.pop()?.unmount())
    render(frame(fakeEditor({ config: { hide: ['tab:*'] } })))
    expect(document.querySelector('.kui-ribbon-body')).toBeNull()
  })

  it('shows a fade and a scroll button on a Menus bar wider than the window, so cut menus stay reachable', () => {
    const scrollWidth = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('kui-menu-bar') ? 800 : 0
    })
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('kui-menu-bar') ? 500 : 0
    })
    try {
      render(frame(fakeEditor({ display: 'menus' }), [HOME, VIEW]))
      const bar = byTestId('k-menu-bar')
      expect(bar?.getAttribute('aria-label')).toBe('menuBar')
      expect(bar?.querySelector('[data-overflow]')?.getAttribute('data-overflow')).toBe('end')
      const end = byTestId('k-menu-bar-scroll-end') as HTMLButtonElement
      expect(end.getAttribute('aria-label')).toBe('menusScrollEnd')
      const panel = bar?.querySelector('.kui-menu-bar') as HTMLElement
      act(() => end.click())
      expect(panel.scrollLeft).toBeGreaterThan(0)
    } finally {
      scrollWidth.mockRestore()
      clientWidth.mockRestore()
    }
  })

  it('watches the tab strip with one observer across renders, so a render during a resize does not observe it again (WebKit ResizeObserver loop)', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    render(frame(fakeEditor({ display: 'classic' })))
    const watching = () => observers.filter(({ target }) => target.classList.contains('kui-frame-tabs')).length
    const before = watching()
    expect(before).toBeGreaterThan(0)
    resizeFrame(1000)
    resizeFrame(1100)
    click(byTestId('ribbon-tab-view'))
    expect(watching()).toBe(before)
  })

  it('watches the ribbon panel and its groups once across renders, so a render during a resize does not observe them again (WebKit ResizeObserver loop)', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    render(frame(fakeEditor({ display: 'classic' })))
    const watching = () => observers.filter(({ target }) => target.matches('.kui-ribbon-panel, [data-ribbon-group]')).length
    const before = watching()
    expect(before).toBeGreaterThan(1)
    resizeFrame(1000)
    resizeFrame(1100)
    expect(watching()).toBe(before)
  })

  it('hides tabs the bar cannot hold whole and lists them under More tabs, so no tab label is cut (U8)', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const INSERT: FrameTab = { id: 'insert', label: 'Insert', ribbon: <RibbonGroup label="Shapes"><RibbonButton label="Line" primary /></RibbonGroup> }
    const FORMAT: FrameTab = { id: 'format', label: 'Format', ribbon: <RibbonGroup label="Text"><RibbonButton label="Bold" primary /></RibbonGroup> }
    // The bar holds 200 px; each tab is 60 px wide; the More button takes 32 px and a 2 px gap.
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('kui-frame-tabs') ? 200 : 0
    })
    const offsetWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('kui-ribbon-tab') ? 60 : 0
    })
    try {
      const onTab = vi.fn()
      render(frame(fakeEditor({ display: 'classic' }), [HOME, INSERT, FORMAT, VIEW], { tab: 'home', onTab }))
      const shown = (id: string) => !(byTestId(`ribbon-tab-${id}`) as HTMLElement).hidden
      expect(['home', 'insert', 'format', 'view'].map(shown)).toEqual([true, true, false, false])
      expect(byTestId('tabs-scroll-end')).toBeNull()
      const more = byTestId('ribbon-tabs-more') as HTMLButtonElement
      expect(more.getAttribute('aria-label')).toBe('moreTabs')
      click(more)
      expect([...document.querySelectorAll('.kui-popover [role="menuitem"]')].map((item) => item.textContent)).toEqual(['Format', 'View'])
      click(byTestId('ribbon-tabs-more-view'))
      expect(onTab).toHaveBeenCalledWith('view')
      // The selected tab always shows, in its place among the tabs, even when it was cut.
      act(() => roots.pop()?.unmount())
      render(frame(fakeEditor({ display: 'classic' }), [HOME, INSERT, FORMAT, VIEW], { tab: 'view', onTab }))
      expect(['home', 'insert', 'format', 'view'].map(shown)).toEqual([true, false, false, true])
      // A bar that holds every tab draws no More button.
      clientWidth.mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('kui-frame-tabs') ? 400 : 0
      })
      act(() => {
        for (const { target, callback } of observers) if (target.classList.contains('kui-frame-tabs')) callback([], {} as ResizeObserver)
      })
      expect(['home', 'insert', 'format', 'view'].map(shown)).toEqual([true, true, true, true])
      expect(byTestId('ribbon-tabs-more')).toBeNull()
    } finally {
      clientWidth.mockRestore()
      offsetWidth.mockRestore()
    }
  })

  it('shows only viewing tabs in a read-only document, opens it in Menus, and draws no rail', () => {
    render(frame(fakeEditor({ display: 'classic', readOnly: true }), [HOME, VIEW], { rail: <div data-testid="rail" /> }))
    expect(app().dataset.mode).toBe('menus')
    expect(app().dataset.viewOnly).toBe('true')
    expect(byTestId('ribbon-tab-home')).toBeNull()
    expect(byTestId('ribbon-tab-view')).not.toBeNull()
    expect(byTestId('rail')).toBeNull()
  })
})

describe('EditorFrame touch and the shown mode', () => {
  it('tells the kit the shown mode through useFrameMode, and null outside a frame', () => {
    const seen: Array<string | null> = []
    function Probe() {
      seen.push(useFrameMode())
      return null
    }
    render(
      <KitEditorProvider editor={fakeEditor({ display: 'classic' })}>
        <EditorFrame tabs={[HOME]}>
          <div data-testid="body" />
          <Probe />
        </EditorFrame>
      </KitEditorProvider>,
    )
    expect(seen.at(-1)).toBe('classic')
    click(byTestId('k-more'))
    click(byTestId('k-mode-menus'))
    expect(app().dataset.mode).toBe('menus')
    expect(seen.at(-1)).toBe('menus')
    act(() => roots.pop()?.unmount())
    seen.length = 0
    render(<Probe />)
    expect(seen.at(-1)).toBeNull()
  })

  it('sizes for touch on a coarse pointer', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener: () => undefined, removeEventListener: () => undefined }))
    render(frame(fakeEditor()))
    expect(app().dataset.density).toBe('touch')
  })
})

describe('EditorFrame ribbon content', () => {
  const classicFrame = (tabs: readonly FrameTab[], editor: KitEditor = fakeEditor({ display: 'classic' }), tools: KitTools | null = null) => (
    <KitEditorProvider editor={editor} tools={tools}>
      <EditorFrame tabs={tabs}>
        <div />
      </EditorFrame>
    </KitEditorProvider>
  )

  it("runs a command button through the kit's own entry point, and names a tool button's test id", () => {
    const editor = fakeEditor({ display: 'classic' })
    const onRun = vi.fn()
    const tools = { active: 'pen', select: vi.fn(), tools: [] } as unknown as KitTools
    const tab: FrameTab = {
      id: 'home',
      label: 'Home',
      ribbon: (
        <RibbonGroup label="Edit">
          <CommandButton command="x" onRun={onRun} />
          <ToolButton tool="pen" label="Pen" testId="k-home-pen" />
        </RibbonGroup>
      ),
    }
    render(classicFrame([tab], editor, tools))
    click(byTestId('k-cmd-x'))
    expect(onRun).toHaveBeenCalledWith('x')
    expect(editor.run).not.toHaveBeenCalled()
    expect(byTestId('k-home-pen')?.getAttribute('aria-pressed')).toBe('true')
    expect(byTestId('k-home-pen')?.getAttribute('data-kit-ui-id')).toBe('tool:pen')
    click(byTestId('k-home-pen'))
    expect(tools.select).toHaveBeenCalledWith('pen')
  })

  it("runs a menu tab's kit rows from its generated ribbon", () => {
    const onSelect = vi.fn()
    const onKitCommand = vi.fn()
    const tabs = catalogTabs(
      [
        { path: ['Edit'], label: 'Undo', command: 'edit.undo' },
        { path: ['Edit'], label: 'Paste', command: 'edit.paste' },
        { path: ['Edit', 'More'], label: 'Clear', command: 'kit:clear' },
        { path: ['Edit', 'More'], label: 'Keep', command: 'kit:keep' },
      ],
      { before: { Edit: [{ label: 'Download', onSelect, testId: 'k-download' }] }, onKitCommand },
    )
    render(classicFrame(tabs))
    click(document.querySelector('.kui-ribbon-panel [data-kit-ui-id="control:clear"]'))
    expect(onKitCommand).toHaveBeenCalledWith('kit:clear')
  })

  it("splits a menu tab's own rows into ribbon groups at its separators, in the menu's order, unlabeled; a submenu keeps its name", () => {
    const row = (id: string, path = ['Object']) => ({ path, label: id, command: id === '---' ? '---' : `object.${id}` })
    const onSelect = vi.fn()
    const tabs = catalogTabs(
      [row('group'), row('ungroup'), row('---'), row('lock'), row('hide'), row('---'), row('a', ['Object', 'Align']), row('b', ['Object', 'Align']), row('---'), row('flip'), row('---'), row('---'), row('rotate')],
      { before: { Object: [{ label: 'Download', onSelect, testId: 'k-download' }] } },
    )
    render(classicFrame(tabs))
    const groups = [...document.querySelectorAll<HTMLElement>('.kui-ribbon-panel [data-ribbon-group]')].filter((group) => group.dataset.ribbonGroup !== 'history')
    const shown = groups.map((group) => [
      group.dataset.kitUiId,
      group.querySelector('.kui-ribbon-group-label')?.textContent,
      [...group.querySelectorAll('[data-testid]')].map((button) => button.getAttribute('data-testid')),
    ])
    expect(shown).toEqual([
      ['menu:Object/#1', '', ['k-download', 'k-cmd-object.group', 'k-cmd-object.ungroup']],
      ['menu:Object/#2', '', ['k-cmd-object.lock', 'k-cmd-object.hide']],
      ['menu:Object/Align', 'Align', ['k-cmd-object.a', 'k-cmd-object.b']],
      ['menu:Object/#3', '', ['k-cmd-object.flip']],
      ['menu:Object', '', ['k-cmd-object.rotate']],
    ])
  })

  it('draws a menu without separators as one unlabeled group, and Undo and Redo leave no empty group behind', () => {
    render(classicFrame(catalogTabs([
      { path: ['Edit'], label: 'Undo', command: 'edit.undo' },
      { path: ['Edit'], label: 'Redo', command: 'edit.redo' },
      { path: ['Edit'], label: '---', command: '---' },
      { path: ['Edit'], label: 'Paste', command: 'edit.paste' },
      { path: ['Edit'], label: 'Cut', command: 'edit.cut' },
    ])))
    const groups = [...document.querySelectorAll<HTMLElement>('.kui-ribbon-panel [data-ribbon-group]')].filter((group) => group.dataset.ribbonGroup !== 'history')
    expect(groups.map((group) => [group.dataset.kitUiId, group.querySelector('.kui-ribbon-group-label')?.textContent])).toEqual([['menu:Edit', '']])
    expect([...groups[0].querySelectorAll('[data-testid]')].map((button) => button.getAttribute('data-testid'))).toEqual(['k-cmd-edit.paste', 'k-cmd-edit.cut'])
  })

  it('gives every shared group and every group built from commands an icon, which it shows when collapsed', () => {
    const editor = fakeEditor({ display: 'classic' })
    Object.assign(editor, { query: vi.fn(async () => null) })
    Object.assign(editor.session as object, { change: { revision: 1 } })
    const collapseAll = { size: 'icon' as const, icons: new Set<string>(), collapsed: { has: () => true } as unknown as ReadonlySet<string> }
    render(
      <KitEditorProvider editor={editor}>
        <RibbonFitContext.Provider value={collapseAll}>
          <DrawingInsertGroup testId="k-drawing" />
          <InkGroup testId="k-ink" />
          <DrawingFormatGroup ids={['1']} testId="k-format" />
          <CommandTab menu="Edit" />
        </RibbonFitContext.Provider>
      </KitEditorProvider>,
    )
    const groups = [...document.querySelectorAll<HTMLElement>('.kui-ribbon-group-collapsed')]
    expect(groups.length).toBeGreaterThanOrEqual(5)
    // Each collapsed group's button: the group's icon, then the chevron.
    for (const group of groups) expect([group.dataset.ribbonGroup, group.querySelectorAll('button svg').length]).toEqual([group.dataset.ribbonGroup, 2])
  })
})

describe('EditorFrame display mode fit', () => {
  it('gives a Classic ribbon way group by group: small, icons alone from the last group, then groups collapsed from the last', () => {
    const at = (level: number) => {
      const fit = ribbonFitAt(level, ['a', 'b'])
      return [fit.size, [...fit.icons].join(''), [...fit.collapsed].join('')].join('|')
    }
    expect(ribbonFitAt(0, ['a', 'b']).size).toBe('full')
    expect([1, 2, 3, 4, 5, 9].map(at)).toEqual(['small||', 'small|b|', 'icon|ab|', 'icon|ab|b', 'icon|ab|ab', 'icon|ab|ab'])
    expect(ribbonFitSteps(2)).toBe(5)
  })

  /**
   * A ribbon panel and frame `room` wide: each group drawn whole needs 500 px, a collapsed one 380;
   * Undo and Redo, the first group (`HistoryGroup`), always 60.
   */
  function ribbonRoom(room: number) {
    const needed = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLElement>('[data-ribbon-group]')].reduce((sum, group) => sum + (group.dataset.ribbonGroup === 'history' ? HISTORY : group.classList.contains('kui-ribbon-group-collapsed') ? 380 : 500), 0)
    const spies = [
      vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('kui-ribbon-panel') ? Math.max(room, needed(this)) : 0
      }),
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('kui-ribbon-panel') ? room : 0
      }),
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return { width: this.classList.contains('kui-app') ? room : 0 } as DOMRect
      }),
    ]
    return () => spies.forEach((spy) => spy.mockRestore())
  }

  it('keeps Classic where its ribbon fits once groups collapse, and steps down only when even collapsed it does not', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    let restore = ribbonRoom(900 + HISTORY)
    try {
      render(frame(fakeEditor({ display: 'classic' }), [HOME, VIEW], { defaultTab: 'home' }))
      resizeFrame(900 + HISTORY)
      expect(app().dataset.mode).toBe('classic')
      expect(byTestId('kui-ribbon-collapsed-Font')).not.toBeNull()
      expect(document.querySelector('[data-ribbon-group="Clipboard"]')?.classList.contains('kui-ribbon-group-collapsed')).toBe(false)
      click(byTestId('kui-ribbon-collapsed-Font'))
      expect(byTestId('kui-ribbon-collapsed-panel-Font')?.querySelector('[data-testid="k-cmd-x"]')).not.toBeNull()
      act(() => roots.pop()?.unmount())
      restore()
      restore = ribbonRoom(740 + HISTORY)
      render(frame(fakeEditor({ display: 'classic' }), [HOME, VIEW], { defaultTab: 'home' }))
      resizeFrame(740 + HISTORY)
      expect(app().dataset.chosenMode).toBe('classic')
      expect(app().dataset.mode).toBe('menus')
    } finally {
      restore()
    }
  })

  it("gives a menu tab's generated groups their first row's icon, which a collapsed group shows", () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    // Two groups: 1000 px whole, 760 collapsed, and Undo and Redo; the ribbon has 800 besides those.
    const restore = ribbonRoom(800 + HISTORY)
    try {
      render(frame(fakeEditor({ display: 'classic' }), catalogTabs([
        { path: ['Edit'], label: 'Paste', command: 'edit.paste' },
        ...['a', 'b', 'c', 'd', 'e'].map((id) => ({ path: ['Edit'], label: id, command: `edit.${id}` })),
        { path: ['Edit', 'More'], label: 'Special', command: 'edit.special' },
      ])))
      resizeFrame(800 + HISTORY)
      expect(app().dataset.mode).toBe('classic')
      // The group's own icon, then the chevron.
      expect(byTestId('kui-ribbon-collapsed-menu:Edit/More')?.querySelectorAll('svg').length).toBe(2)
    } finally {
      restore()
    }
  })

  it('starts the ribbon again from whole when its groups change size by anything but its own steps (the styles arriving)', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    // Unstyled, a group drawn whole is 600 px and a collapsed one 380; styled, 300 and 200. Undo and Redo take 60.
    let whole = 600
    const collapsed = () => (whole === 600 ? 380 : 200)
    const width = (group: HTMLElement) => (group.dataset.ribbonGroup === 'history' ? HISTORY : group.classList.contains('kui-ribbon-group-collapsed') ? collapsed() : whole)
    const needed = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLElement>('[data-ribbon-group]')].reduce((sum, group) => sum + width(group), 0)
    const spies = [
      vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('kui-ribbon-panel') ? Math.max(900, needed(this)) : 0
      }),
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('kui-ribbon-panel') ? 900 : 0
      }),
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return { width: this.classList.contains('kui-app') ? 900 : 0 } as DOMRect
      }),
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        if (!this.hasAttribute('data-ribbon-group')) return 0
        return width(this)
      }),
    ]
    try {
      render(frame(fakeEditor({ display: 'classic' }), [HOME, VIEW], { defaultTab: 'home' }))
      resizeFrame(900)
      expect(document.querySelectorAll('.kui-ribbon-group-collapsed').length).toBe(2)
      whole = 300
      act(() => {
        for (const { target, callback } of observers) if (target.matches('.kui-ribbon-panel, [data-ribbon-group]')) callback([], {} as ResizeObserver)
      })
      expect(app().dataset.mode).toBe('classic')
      expect(document.querySelectorAll('.kui-ribbon-group-collapsed').length).toBe(0)
      expect(document.querySelectorAll('.kui-ribbon-panel [data-size="icon"]').length).toBe(0)
    } finally {
      spies.forEach((spy) => spy.mockRestore())
    }
  })

  it('opens on the first tab that is not File when the kit names no default tab', () => {
    const tabs = catalogTabs([
      { path: ['File'], label: 'Export', command: 'file.export' },
      { path: ['Edit'], label: 'Paste', command: 'edit.paste' },
    ])
    render(frame(fakeEditor({ display: 'classic' }), tabs))
    expect(byTestId('ribbon-tab-Edit')?.getAttribute('aria-selected')).toBe('true')
    // File is not a tab to select in Classic: it opens the File menu.
    expect(byTestId('ribbon-tab-File')?.getAttribute('aria-selected')).toBeNull()
    expect(byTestId('ribbon-tab-File')?.getAttribute('aria-haspopup')).toBe('menu')
    expect(document.querySelector('.kui-ribbon-panel [data-kit-ui-id="menu:File"]')).toBeNull()
  })

  it('shows Menus and no mode control in a frame without tabs, where both modes draw the same', () => {
    render(frame(fakeEditor({ display: 'classic' }), []))
    expect(app().dataset.mode).toBe('menus')
    click(byTestId('k-more'))
    expect(byTestId('k-mode')).toBeNull()
    expect(document.querySelector('.kui-mode-button, [data-kit-ui-id="action:mode"]')).toBeNull()
  })

  it("lets a kit's own command choose the mode through useFrameDisplay", () => {
    function ShowHideRibbon() {
      const display = useFrameDisplay()
      return <button type="button" data-testid="show-hide" onClick={() => display?.choose(display.chosen === 'classic' ? 'menus' : 'classic')} />
    }
    render(
      <KitEditorProvider editor={fakeEditor({ display: 'classic' })}>
        <EditorFrame tabs={[HOME]}>
          <ShowHideRibbon />
        </EditorFrame>
      </KitEditorProvider>,
    )
    click(byTestId('show-hide'))
    expect(app().dataset.mode).toBe('menus')
    click(byTestId('show-hide'))
    expect(app().dataset.mode).toBe('classic')
  })
})

describe('the host display settings (EM33)', () => {
  it.each([false, true])('draws the watermark over the document (readOnly %s)', (readOnly) => {
    const editor = fakeEditor({ readOnly })
    editor.host.watermark = { text: '<Reader> · Confidential' }
    render(frame(editor))
    const tile = container.querySelector('.kui-frame-main pattern text')
    expect(tile?.textContent).toBe('<Reader> · Confidential')
    expect(tile?.getAttribute('transform')).toContain('rotate')
    expect(tile?.closest('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(tile?.closest('svg')?.getAttribute('pointer-events')).toBe('none')
    expect(container.querySelector('.kui-watermark rect')?.getAttribute('fill')).toBe(`url(#${tile?.parentElement?.id})`)
  })

  it('collapses the slots when the last declared panel is hidden by name', () => {
    const editor = fakeEditor({ config: { hide: ['panel:layers'], personal: ['panel:objects'] } })
    editor.host.declaration = { panels: [{ id: 'panel:layers', label: 'Layers' }, { id: 'panel:objects', label: 'Objects' }] }
    render(frame(editor, [VIEW], { panels: <aside /> }))
    expect(container.querySelector('aside')).toBeNull()
    act(() => editor.host.ui.replace({ ...EMPTY_UI_CONFIG, hide: ['panel:layers'] }))
    expect(container.querySelector('aside')).not.toBeNull()
  })

  it('removes both panel slots when the host hides every panel, and restores them on configure', () => {
    const editor = fakeEditor({ config: { hide: ['panel:*'] } })
    const slot = <aside data-testid="panel-column" />
    render(frame(editor, [VIEW], { sidebar: slot, panels: slot }))
    expect(container.querySelectorAll('aside')).toHaveLength(0)
    act(() => editor.host.ui.replace(EMPTY_UI_CONFIG))
    expect(container.querySelectorAll('aside')).toHaveLength(2)
  })
})


describe('EditorFrame autosave', () => {
  const dirtyEditor = (options: { readOnly?: boolean } = {}) => {
    const editor = fakeEditor({ display: null, ...options })
    ;(editor.session as { dirty: boolean }).dirty = true
    ;(editor.session as unknown as { change: { revision: number } }).change = { revision: 1 }
    ;(editor.session as unknown as { save: () => Promise<void> }).save = vi.fn(async () => undefined)
    return editor
  }
  const FILE_ONLY = [{ id: 'File', label: 'File', menu: { rows: [{ path: ['File'], label: 'Properties…', command: 'file.properties' }] } }]

  it('saves a moment after the last change, and when the page goes away', () => {
    vi.useFakeTimers()
    try {
      const editor = dirtyEditor()
      render(frame(editor, FILE_ONLY, { autosave: true }))
      const quiet = (editor.session as unknown as { save: ReturnType<typeof vi.fn> }).save
      expect(quiet).not.toHaveBeenCalled()
      act(() => void vi.advanceTimersByTime(1000))
      expect(quiet).toHaveBeenCalledTimes(1)
      act(() => void window.dispatchEvent(new Event('pagehide')))
      expect(quiet).toHaveBeenCalledTimes(2)
      // Quietly: not through the Save button's save, which tells the person "Saved" each time.
      expect(editor.save).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  // regressions/issue-undo-while-saving-is-unsaved
  it('saves as the page goes away during a write only when the document is no longer what is written', () => {
    const editor = dirtyEditor()
    const session = editor.session as unknown as { save: ReturnType<typeof vi.fn>; saving: boolean; overtaken: () => boolean }
    let moved = false
    Object.assign(session, { saving: true, overtaken: () => moved })
    render(frame(editor, FILE_ONLY, { autosave: true }))
    act(() => void window.dispatchEvent(new Event('pagehide')))
    expect(session.save).not.toHaveBeenCalled()
    moved = true
    act(() => void window.dispatchEvent(new Event('pagehide')))
    expect(session.save).toHaveBeenCalledTimes(1)
  })

  it('waits for the person while the file is gone, and says so with no new version to load', () => {
    vi.useFakeTimers()
    try {
      const editor = dirtyEditor()
      const quiet = (editor.session as unknown as { save: ReturnType<typeof vi.fn> }).save
      Object.assign(editor.session, { conflict: true, fileGone: true, keepMine: vi.fn(async () => undefined) })
      render(frame(editor, FILE_ONLY, { autosave: true }))
      act(() => void vi.advanceTimersByTime(10_000))
      expect(quiet).not.toHaveBeenCalled()
      expect(byTestId('k-file-changed')?.textContent).toContain('fileGone')
      expect(byTestId('k-keep-mine')).not.toBeNull()
      expect(byTestId('k-reload')).toBeNull()
      // Their choice made: it saves again.
      act(() => roots.at(-1)!.render(frame({ ...editor, session: { ...editor.session, conflict: false, fileGone: false } } as KitEditor, FILE_ONLY, { autosave: true })))
      act(() => void vi.advanceTimersByTime(1000))
      expect(quiet).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not save a read-only document, without autosave, or with the switch off', () => {
    vi.useFakeTimers()
    try {
      const readOnly = dirtyEditor({ readOnly: true })
      render(frame(readOnly, FILE_ONLY, { autosave: true }))
      const plain = dirtyEditor()
      render(frame(plain, FILE_ONLY))
      localStorage.setItem('kit.test.autosave', 'off')
      const off = dirtyEditor()
      render(frame(off, FILE_ONLY, { autosave: { delayMs: 10 } }))
      act(() => void vi.advanceTimersByTime(2000))
      for (const each of [readOnly, plain, off]) {
        expect((each.session as unknown as { save: ReturnType<typeof vi.fn> }).save).not.toHaveBeenCalled()
        expect(each.save).not.toHaveBeenCalled()
      }
    } finally {
      localStorage.removeItem('kit.test.autosave')
      vi.useRealTimers()
    }
  })
})
