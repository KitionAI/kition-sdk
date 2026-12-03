// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Select } from '@kition/tessera/ui'
import { KIT_UI_CATALOGS, KitEditorProvider, type KitEditor } from './editor'
import { EditorFrame } from './frame/EditorFrame'
import { mentionAt, mentionSuggestions } from './mentions'
import { createStrings } from './strings'
import { EMPTY_UI_CONFIG } from './uiConfig'
import { createUiStore } from './uiStore'
import type { KitCommand } from './engine/kitModule'
import type { CommentsOptions } from './useComments'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const command = (id: string, schema: Record<string, unknown> | null = null): KitCommand => ({ id, title: id, description: null, group: '', mutates: true, enabled: true, menu: [], shortcut: null, schema })
const COMMANDS = [command('comment.add', { body: { type: 'string' }, author: { type: 'string' }, name: { type: 'string' } }), command('comment.list', {}), command('view.comments', { value: { type: 'boolean' } })]
const PEOPLE = [
  { id: 'user:ada', name: 'Ada Lovelace' },
  { id: 'user:grace', name: 'Grace Hopper' },
  { id: 'user:alan', name: 'Alan Kay' },
  { id: 'user:hedy', name: 'Hedy Lamarr' },
]

let container: HTMLDivElement
let roots: Root[] = []
afterEach(() => {
  for (const root of roots) act(() => root.unmount())
  roots = []
  container?.remove()
})
function render(node: ReactNode) {
  container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => root.render(node))
}
const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)))
// The people listed under the comment field, by the frame or by the field itself.
const options = () => [...document.querySelectorAll('.kui-suggestion-panel [role="option"]')].map((row) => row.textContent)

function fakeEditor() {
  const run = vi.fn(async () => '{}')
  const editor = {
    session: { doc: { info: { canUndo: false, canRedo: false, dirty: false, revision: 1 } }, change: { revision: 1 }, dirty: false, saving: false, editedBy: null, run },
    host: {
      ui: createUiStore(EMPTY_UI_CONFIG, null, () => undefined),
      kit: { id: 'kit.test', version: '1' },
      display: 'menus',
      readOnly: false,
      exports: [],
      permissions: { download: true, export: true, share: true },
      init: { locale: 'en-US', capabilities: [], document: { path: 'Deck.kslide', comments: { me: 'user:me', name: 'Robin', canComment: true, othersReadOnly: false } } },
      declaration: null,
      peer: { handle() {} },
      kitFiles: { canPick: false, canPrint: false, canReveal: false },
      commentAnchors: false,
      hasService: () => false,
      openAgent: vi.fn(),
    },
    commands: COMMANDS,
    canUndo: false,
    canRedo: false,
    byId: new Map(COMMANDS.map((item) => [item.id, item])),
    enabled: () => true,
    run: vi.fn(async () => null),
    ask: vi.fn(),
    query: vi.fn(async (id: string) => (id === 'comment.list' ? [] : null)),
    save: vi.fn(async () => undefined),
    report: vi.fn(),
    dialog: null,
    setDialog: vi.fn(),
    opens: vi.fn(() => () => undefined),
    t: createStrings(KIT_UI_CATALOGS, 'en-US'),
    phrase: (english: string) => english,
    testId: 'k',
  } as unknown as KitEditor
  return { editor, run }
}

/** Opens a new comment's field in the frame's panel (Mod+Alt+M) and answers it. */
async function newCommentField(commentOptions: CommentsOptions) {
  const fake = fakeEditor()
  render(
    <KitEditorProvider editor={fake.editor}>
      <EditorFrame tabs={[]} commentOptions={commentOptions}>
        <div />
      </EditorFrame>
    </KitEditorProvider>,
  )
  await flush()
  act(() => void document.querySelector('.kui-app')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'µ', code: 'KeyM', ctrlKey: true, altKey: true, bubbles: true })))
  const field = document.querySelector('[data-testid="k-comments-panel"] textarea') as HTMLTextAreaElement
  expect(field).not.toBeNull()
  return { ...fake, field }
}

/** Types `text` in the field as a person does: the text, the caret at its end, and the input event. */
function type(field: HTMLTextAreaElement, text: string) {
  act(() => {
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
    field.setSelectionRange(text.length, text.length)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (field: HTMLElement, key: string) => act(() => void field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))

describe('the mention typed before the caret (CM-C11)', () => {
  it('starts at an @ at the start or after a space, not inside an address, and ends at a space', () => {
    expect(mentionAt('@', 1)).toEqual({ start: 0, query: '' })
    expect(mentionAt('Ask @gr', 7)).toEqual({ start: 4, query: 'gr' })
    expect(mentionAt('mail ada@example.org', 20)).toBeNull()
    expect(mentionAt('@ada\nthanks', 11)).toBeNull()
    expect(mentionAt('@ada thanks', 11)).toBeNull()
    expect(mentionAt('no mention', 10)).toBeNull()
    // The caret decides: what follows it is not part of the mention.
    expect(mentionAt('Ask @grace now', 7)).toEqual({ start: 4, query: 'gr' })
  })

  it('finds the people whose name holds it, whatever the case, in the document order', () => {
    expect(mentionSuggestions(PEOPLE, 'HO').map((person) => person.name)).toEqual(['Grace Hopper'])
    expect(mentionSuggestions(PEOPLE, 'ar').map((person) => person.name)).toEqual(['Hedy Lamarr'])
    expect(mentionSuggestions(PEOPLE, 'h').map((person) => person.name)).toEqual(['Grace Hopper', 'Hedy Lamarr'])
    expect(mentionSuggestions(PEOPLE, '').map((person) => person.id)).toEqual(PEOPLE.map((person) => person.id))
    expect(mentionSuggestions(PEOPLE, 'zz')).toEqual([])
  })
})

describe('mention suggestions in the frame comments (CM-C11)', () => {
  it('filters the people as the person types @ and a name, and puts the chosen one in place of what was typed', async () => {
    const { field, run } = await newCommentField({ people: PEOPLE })
    type(field, 'Please check, @')
    expect(options()).toEqual(['Ada Lovelace', 'Grace Hopper', 'Alan Kay', 'Hedy Lamarr'])
    type(field, 'Please check, @h')
    expect(options()).toEqual(['Grace Hopper', 'Hedy Lamarr'])
    // Down chooses the second; Enter puts it in and does not break the line.
    press(field, 'ArrowDown')
    press(field, 'Enter')
    await flush()
    expect(field.value).toBe('Please check, @Hedy Lamarr ')
    expect(field.selectionStart).toBe(field.value.length)
    expect(options()).toEqual([])
    // The field holds the chosen name: Mod+Enter sends it.
    act(() => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, metaKey: true, bubbles: true })))
    await flush()
    expect(run).toHaveBeenCalledWith('comment.add', { body: 'Please check, @Hedy Lamarr', author: 'user:me', name: 'Robin' })
  })

  it('closes the list on Escape and keeps the comment and its text, and lists nobody for a name nobody has', async () => {
    const { field } = await newCommentField({ people: PEOPLE })
    type(field, '@al')
    expect(options()).toEqual(['Alan Kay'])
    press(field, 'Escape')
    expect(options()).toEqual([])
    expect(document.querySelector('[data-testid="k-comments-panel"] textarea')).toBe(field)
    expect(field.value).toBe('@al')
    type(field, '@al and @gr')
    expect(options()).toEqual(['Grace Hopper'])
    type(field, '@al and @grx')
    expect(options()).toEqual([])
  })

  it('starts a mention from the @ button, and leaves the kit its own control', async () => {
    const first = await newCommentField({ people: PEOPLE })
    type(first.field, 'Thanks')
    act(() => byTestId('k-mention')?.click())
    await flush()
    expect(first.field.value).toBe('Thanks @')
    for (const root of roots) act(() => root.unmount())
    roots = []
    // A kit's own mention control replaces the frame's.
    const { field } = await newCommentField({
      people: PEOPLE,
      renderMentions: (insert) => <Select aria-label="Mention" data-testid="own-mention" value="" onChange={(event) => insert(`@${event.target.value} `)}><option value="">@</option></Select>,
    })
    expect(byTestId('own-mention')).not.toBeNull()
    expect(byTestId('k-mention')).toBeNull()
    type(field, '@a')
    expect(document.querySelector('[data-testid="k-mention-option"]')).toBeNull()
  })

  it('offers no mentions without the document people', async () => {
    const { field } = await newCommentField({})
    expect(byTestId('k-mention')).toBeNull()
    type(field, '@a')
    expect(options()).toEqual([])
  })
})
