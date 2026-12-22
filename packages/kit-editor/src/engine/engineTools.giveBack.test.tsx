// @vitest-environment jsdom
/**
 * A key the tool's last answer does not take, pressed while the tool's events are on their way,
 * goes where it would have gone (UI U10c): waited for only behind an event that can change what
 * the tool takes (a press, a release, a click, a tool choice), and then given back to the frame
 * once, in order; at once behind a hover or a state query (a resize, a zoom). An arrow the tool
 * does not take reaches the kit's own key handler. A text field that took the focus meanwhile gets
 * no key pressed elsewhere: it goes back to where it was pressed.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { useEngineTools, type EngineToolResponse } from './engineTools'
import { EditorFrame } from '../frame/EditorFrame'
import { KitEditorProvider, type KitEditor } from '../editor'
import { EMPTY_UI_CONFIG } from '../uiConfig'
import { createUiStore } from '../uiStore'
import { TextSink } from '../TextSink'
import type { KitPointer, KitToolContext } from './kitTools'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const idle: EngineToolResponse = { requests: [], overlays: [], cursor: 'default', busy: false, wantsText: false }
const text: EngineToolResponse = { ...idle, cursor: 'text', wantsText: true }
const at: KitPointer = { x: 10, y: 20, clientX: 10, clientY: 20, canvasX: 10, canvasY: 20, pressure: 1, shift: false, alt: false, meta: false }
const context = { viewport: { view: { zoom: 1 } } } as unknown as KitToolContext
const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
})

function fakeEditor() {
  const ui = createUiStore({ ...EMPTY_UI_CONFIG }, null, () => undefined)
  return {
    session: { doc: { info: { canUndo: false, canRedo: false, dirty: false, revision: 1 } }, dirty: false, saving: false, editedBy: null },
    host: { ui, kit: { id: 'kit.test', version: '1' }, display: 'classic', readOnly: false, init: { locale: 'en-US', capabilities: [], document: { path: 'a' } }, declaration: null, peer: { handle() {} }, openAgent: vi.fn() },
    commands: [],
    canUndo: false,
    canRedo: false,
    byId: new Map(),
    enabled: () => true,
    enabledByEngine: () => true,
    runWhenEnabled: vi.fn(async () => null),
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

/** The frame around engine tools whose next answer waits for `release` once `hold` is called. */
async function mount(answer: EngineToolResponse = idle, sink = false) {
  let held: (() => void) | null = null
  let hold = false
  const sent: string[] = []
  const tool = (async (name: string, args: unknown[] = []) => {
    if (name === 'tools') return [{ id: 'select', label: 'Select', group: 0, shortcut: null, icon: 'x' }]
    sent.push(name === 'pointer' ? `pointer ${JSON.parse(String(args[0])).action}` : `${name} ${String(args[0] ?? '')}`.trim())
    if (hold) {
      hold = false
      return new Promise<EngineToolResponse>((resolve) => {
        held = () => resolve(answer)
      })
    }
    return answer
  }) as Parameters<typeof useEngineTools>[0]
  const own: string[] = []
  const editor = fakeEditor()
  let tools!: ReturnType<typeof useEngineTools>
  function App() {
    tools = useEngineTools(tool, true, { revision: 0, damage: null }, { initial: 'select' })
    return (
      <KitEditorProvider editor={editor} tools={tools}>
        <EditorFrame
          tabs={[]}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown') return false
            own.push(event.key)
            return true
          }}
        >
          <div className="kui-canvas" />
          {sink ? <TextSink active={tools.wantsText} onText={tools.typeText} onKey={(event) => tools.keyDown(event)} onCompose={tools.compose} /> : null}
        </EditorFrame>
      </KitEditorProvider>
    )
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  cleanups.push(() => {
    act(() => root.unmount())
    container.remove()
  })
  await act(async () => root.render(<App />))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
  const app = document.querySelector('.kui-app') as HTMLElement
  app.focus()
  sent.length = 0
  const key = (init: KeyboardEventInit) => act(() => void (document.activeElement ?? app).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))
  return {
    app,
    sent,
    own,
    key,
    get tools() {
      return tools
    },
    /** The next event's answer waits. */
    hold: () => {
      hold = true
    },
    release: async () => {
      await act(async () => held?.())
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
    },
  }
}

it('gives an arrow to the kit at once, once, while a hover is on its way', async () => {
  const kit = await mount()
  kit.hold()
  act(() => kit.tools.canvasTool.hover?.(at, context))
  kit.key({ key: 'ArrowDown' })
  expect(kit.own).toEqual(['ArrowDown'])
  await kit.release()
  expect(kit.own).toEqual(['ArrowDown'])
  expect(kit.sent).toEqual(['pointer move'])
})

it('gives an arrow to the kit at once, once, while a state query (a resize, a zoom) is on its way', async () => {
  const kit = await mount()
  kit.hold()
  act(() => kit.tools.refresh())
  kit.key({ key: 'ArrowDown' })
  expect(kit.own).toEqual(['ArrowDown'])
  await kit.release()
  expect(kit.own).toEqual(['ArrowDown'])
})

it('gives back an arrow pressed right after a press once its answer does not take it: the kit has the arrow once', async () => {
  const kit = await mount()
  kit.hold()
  act(() => void kit.tools.canvasTool.begin(at, context))
  kit.key({ key: 'ArrowDown' })
  // Decided on the press's answer: until it comes, the arrow has not acted.
  expect(kit.own).toEqual([])
  await kit.release()
  expect(kit.own).toEqual(['ArrowDown'])
  // Given back to the frame, not to the tool.
  expect(kit.sent).toEqual(['pointer down'])
})

it('gives a held key back to the frame when the focus fell to the page before the answer came', async () => {
  const kit = await mount()
  kit.hold()
  act(() => void kit.tools.canvasTool.begin(at, context))
  kit.key({ key: 'ArrowDown' })
  // The button that had the focus went away, say.
  kit.app.blur()
  expect(document.activeElement).toBe(document.body)
  await kit.release()
  expect(kit.own).toEqual(['ArrowDown'])
})

it('gives Escape to a tool taking text while its events are on their way', async () => {
  const kit = await mount(text)
  // The tool's first answer says it takes text.
  act(() => kit.tools.refresh())
  await kit.release()
  kit.hold()
  act(() => kit.tools.canvasTool.hover?.(at, context))
  kit.key({ key: 'Escape' })
  await kit.release()
  expect(kit.sent.filter((item) => item.startsWith('toolKey'))).toEqual(['toolKey Escape'])
})

/** A text field of the kit's beside the canvas, with the focus, that clears itself on Escape as a command line does. */
function kitField(app: HTMLElement, make: () => HTMLElement = () => document.createElement('input')) {
  const field = make()
  const got: string[] = []
  field.addEventListener('keydown', (event) => {
    got.push(event.key)
    if (event.key === 'Escape' && field instanceof HTMLInputElement) field.value = ''
  })
  app.append(field)
  field.focus()
  return { field, got }
}

it('gives a key back where it was pressed when a text field took the focus before the answer came', async () => {
  const kit = await mount()
  const canvas = kit.app.querySelector('.kui-canvas') as HTMLElement
  const seen: string[] = []
  canvas.addEventListener('keydown', (event) => void seen.push(event.key))
  kit.hold()
  act(() => void kit.tools.canvasTool.begin(at, context))
  for (const key of ['Escape', 'ArrowDown', 'Delete']) act(() => void canvas.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  expect(seen).toEqual(['Escape', 'ArrowDown', 'Delete'])
  const { field, got } = kitField(kit.app)
  ;(field as HTMLInputElement).value = 'line'
  await kit.release()
  // Each reached the canvas a second time, given back, and its frame once.
  expect(seen).toEqual(['Escape', 'ArrowDown', 'Delete', 'Escape', 'ArrowDown', 'Delete'])
  expect(kit.own).toEqual(['ArrowDown'])
  // The field has the focus and what was typed in it.
  expect(got).toEqual([])
  expect((field as HTMLInputElement).value).toBe('line')
  expect(document.activeElement).toBe(field)
})

it.each([
  ['a text area', () => document.createElement('textarea')],
  ['a select', () => document.createElement('select')],
  [
    'editable content',
    () => {
      const editable = document.createElement('div')
      editable.tabIndex = 0
      // jsdom has no isContentEditable.
      Object.defineProperty(editable, 'isContentEditable', { value: true })
      return editable
    },
  ],
])('gives no key to %s that took the focus, and gives it to the frame when the pressed place went away', async (_name, make) => {
  const kit = await mount()
  const place = document.createElement('div')
  place.className = 'kui-canvas'
  kit.app.append(place)
  kit.hold()
  act(() => void kit.tools.canvasTool.begin(at, context))
  act(() => void place.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  place.remove()
  const { got } = kitField(kit.app, make)
  await kit.release()
  expect(got).toEqual([])
  expect(kit.own).toEqual(['ArrowDown'])
})

it('gives a Backspace pressed before the field had the focus to the tool that takes text', async () => {
  const kit = await mount(text)
  kit.hold()
  act(() => void kit.tools.canvasTool.begin(at, context))
  kit.key({ key: 'Backspace' })
  const { got } = kitField(kit.app)
  await kit.release()
  expect(got).toEqual([])
  expect(kit.sent.filter((item) => item.startsWith('toolKey'))).toEqual(['toolKey Backspace'])
})

it('leaves Tab, undo keys and the keys of a composition where they are pressed: they are never held', async () => {
  const kit = await mount()
  kit.hold()
  act(() => void kit.tools.canvasTool.begin(at, context))
  const seen: string[] = []
  kit.app.addEventListener('keydown', (event) => void seen.push(event.key))
  kit.key({ key: 'Tab' })
  kit.key({ key: 'z', code: 'KeyZ', metaKey: true })
  kit.key({ key: 'z', code: 'KeyZ', ctrlKey: true })
  kit.key({ key: 'Enter', isComposing: true })
  kitField(kit.app)
  await kit.release()
  expect(seen).toEqual(['Tab', 'z', 'z', 'Enter'])
})

it('gives a key to the text sink that is composing by now: it was pressed before the composition', async () => {
  const kit = await mount(text, true)
  act(() => kit.tools.refresh())
  await kit.release()
  const sink = document.querySelector('.kui-text-sink') as HTMLTextAreaElement
  sink.focus()
  kit.hold()
  act(() => kit.tools.typeText('a'))
  kit.key({ key: 'Backspace' })
  act(() => void sink.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
  await kit.release()
  expect(kit.sent.filter((item) => item.startsWith('toolKey'))).toEqual(['toolKey Backspace'])
})
