// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommentMarker, CommentThread } from '@kition/tessera/ui'
import { KIT_UI_CATALOGS, KitEditorProvider, type KitEditor } from './editor'
import { EditorFrame } from './frame/EditorFrame'
import { createStrings } from './strings'
import { EMPTY_UI_CONFIG } from './uiConfig'
import { createUiStore } from './uiStore'
import type { KitCommand } from './engine/kitModule'
import { orphansOf, threadsOf, useFrameComments, type CommentAnchor } from './useComments'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const command = (id: string, schema: Record<string, unknown> | null = null): KitCommand => ({ id, title: id, description: null, group: '', mutates: true, enabled: true, menu: [], shortcut: null, schema })
const COMMENT_COMMANDS = [
  command('comment.add', { body: { type: 'string' }, anchor: { type: 'json' }, author: { type: 'string' }, name: { type: 'string' } }),
  command('comment.reply', { id: { type: 'string' }, body: { type: 'string' } }),
  command('comment.edit', { id: { type: 'string' }, comment: { type: 'string' }, body: { type: 'string' } }),
  command('comment.resolve', { id: { type: 'string' }, resolved: { type: 'boolean' } }),
  command('comment.delete', { id: { type: 'string' }, comment: { type: 'string' } }),
  command('comment.list', {}),
  command('comment.goto', { id: { type: 'string' } }),
  command('view.comments', { value: { type: 'boolean' } }),
]

const LIST = [
  { id: 't1', anchor: { ids: ['shape-1'], label: 'Slide 2' }, resolved: false, comments: [{ id: 'c1', author: 'user:kai', name: 'Kai', body: 'Bigger title?', created: '2026-12-01T09:15:00Z' }] },
  { id: 't2', anchor: { ids: ['p-4'], quote: 'grew by a third' }, resolved: true, comments: [{ id: 'c2', author: 'user:me', name: 'Robin', body: 'Q3?', created: '2026-12-01T10:05:00Z' }] },
  { id: 't3', anchor: null, resolved: false, comments: [{ id: 'c3', author: 'user:kai', name: 'Kai', body: 'Gone', created: '2026-12-01T11:00:00Z' }] },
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
const click = (element: Element | null) => act(() => void element?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)))

function fakeEditor({ commands = COMMENT_COMMANDS, list = LIST as unknown, commentAnchors = false, services = [] as string[] } = {}) {
  const run = vi.fn(async () => '{}')
  const query = vi.fn(async (id: string) => (id === 'comment.list' ? list : null))
  const hostService = vi.fn(async () => ({ thread: 'h9' }))
  const activateComment = vi.fn()
  let showComments: ((threads: unknown[]) => void) | null = null
  const ui = createUiStore(EMPTY_UI_CONFIG, null, () => undefined)
  const editor = {
    session: { doc: { info: { canUndo: false, canRedo: false, dirty: false, revision: 1 } }, change: { revision: 1 }, dirty: false, saving: false, editedBy: null, run },
    host: {
      ui,
      kit: { id: 'kit.test', version: '1' },
      display: 'menus',
      readOnly: false,
      exports: [],
      permissions: { download: true, export: true, share: true },
      init: { locale: 'en-US', capabilities: [], document: { path: 'Deck.kslide', comments: { me: 'user:me', name: 'Robin', canComment: true, othersReadOnly: false } } },
      declaration: null,
      peer: { handle() {} },
      kitFiles: { canPick: false, canPrint: false, canReveal: false },
      commentAnchors,
      hasService: (id: string) => services.includes(id),
      service: hostService,
      onComments: (listener: (threads: unknown[]) => void) => {
        showComments = listener
        return () => undefined
      },
      activateComment,
      openAgent: vi.fn(),
    },
    commands,
    canUndo: false,
    canRedo: false,
    byId: new Map(commands.map((item) => [item.id, item])),
    enabled: () => true,
    run: vi.fn(async () => null),
    ask: vi.fn(),
    query,
    save: vi.fn(async () => undefined),
    report: vi.fn(),
    dialog: null,
    setDialog: vi.fn(),
    opens: vi.fn(() => () => undefined),
    t: createStrings(KIT_UI_CATALOGS, 'en-US'),
    phrase: (english: string) => english,
    testId: 'k',
  } as unknown as KitEditor
  return { editor, run, query, hostService, activateComment, show: (threads: unknown[]) => act(() => showComments?.(threads)) }
}

/** The kit's markers and the thread beside the selected one, from the frame's comments. */
function Markers() {
  const comments = useFrameComments()
  if (!comments) return null
  return (
    <>
      {[...comments.threads.map((thread) => thread.id), ...comments.hostThreads.map((thread) => thread.id)].map((id) => {
        const props = comments.markerProps(id)
        return props ? <CommentMarker key={id} {...props} /> : null
      })}
      {comments.selected && comments.threadProps(comments.selected) ? <CommentThread {...comments.threadProps(comments.selected)!} /> : null}
    </>
  )
}

function frame(editor: KitEditor) {
  return (
    <KitEditorProvider editor={editor}>
      <EditorFrame tabs={[]}>
        <Markers />
      </EditorFrame>
    </KitEditorProvider>
  )
}

describe('threadsOf', () => {
  it('reads comment.list as threads, either a list or { threads }', () => {
    expect(threadsOf({ threads: LIST }).map((thread) => [thread.id, thread.resolved, thread.comments.length])).toEqual([
      ['t1', false, 1],
      ['t2', true, 1],
      ['t3', false, 1],
    ])
    expect([...orphansOf([{ id: 't1', orphaned: true }, { id: 't2' }])]).toEqual(['t1'])
    expect(threadsOf([{ id: 4, anchor: { page: 's1' }, comments: [{ id: 5, body: 'x' }] }, { nothing: true }])).toEqual([{ id: '4', anchor: { page: 's1' }, resolved: false, comments: [{ id: '5', author: '', body: 'x', created: '' }] }])
  })
})

describe('comments in the editor frame (CM-C)', () => {
  it('shows no comments button to a person who may not comment on a document without threads, and shows it once there are some', async () => {
    const viewer = (list: unknown) => {
      const fake = fakeEditor({ list })
      const host = (fake.editor as unknown as { host: { readOnly: boolean; init: { document: { comments: { canComment: boolean } } } } }).host
      host.readOnly = true
      host.init.document.comments.canComment = false
      return fake
    }
    render(frame(viewer([]).editor))
    await flush()
    expect(byTestId('k-comments')).toBeNull()
    for (const root of roots) act(() => root.unmount())
    roots = []
    render(frame(viewer(LIST).editor))
    await flush()
    expect(byTestId('k-comments')?.textContent).toBe('2')
    for (const root of roots) act(() => root.unmount())
    roots = []
    // Who may comment sees the button on a document without threads, to start one.
    render(frame(fakeEditor({ list: [] }).editor))
    await flush()
    expect(byTestId('k-comments')).not.toBeNull()
  })

  it('shows the comments button with the open threads, toggles the panel, and registers its commands', async () => {
    const fake = fakeEditor()
    render(frame(fake.editor))
    await flush()
    const button = byTestId('k-comments')
    expect(button?.getAttribute('aria-label')).toBe('Comments')
    expect(button?.textContent).toBe('2')
    expect(byTestId('k-comments-panel')).toBeNull()
    click(button)
    expect(byTestId('k-comments-panel')).not.toBeNull()
    expect(byTestId('k-comments-panel')?.textContent).toContain('Bigger title?')
    expect(fake.editor.opens).toHaveBeenCalledWith('view.comments', expect.any(Function))
    expect(fake.editor.opens).toHaveBeenCalledWith('comment.add', expect.any(Function))
  })

  it('has no button for an engine without comment.list', async () => {
    render(frame(fakeEditor({ commands: [command('comment.add')] }).editor))
    await flush()
    expect(byTestId('k-comments')).toBeNull()
  })

  it('starts a thread on the selection on Mod+Alt+M, with the host identity', async () => {
    const fake = fakeEditor()
    render(frame(fake.editor))
    await flush()
    act(() => void document.querySelector('.kui-app')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'µ', code: 'KeyM', ctrlKey: true, altKey: true, bubbles: true })))
    expect(byTestId('k-comments-panel')).not.toBeNull()
    const field = document.querySelector('[data-testid="k-comments-panel"] textarea') as HTMLTextAreaElement
    expect(field).not.toBeNull()
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      set.call(field, 'Shorter, please')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // Enter breaks the line in a comment; Mod+Enter sends it (CM-C9).
    act(() => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, metaKey: true, bubbles: true })))
    await flush()
    expect(fake.run).toHaveBeenCalledWith('comment.add', { body: 'Shorter, please', author: 'user:me', name: 'Robin' })
  })

  it('opens a thread from its marker, goes to its anchor, and runs reply and resolve', async () => {
    const fake = fakeEditor()
    render(frame(fake.editor))
    await flush()
    click(byTestId('k-comment-marker-t1'))
    expect(fake.run).toHaveBeenCalledWith('comment.goto', { id: 't1' })
    expect(byTestId('k-comments-panel')).not.toBeNull()
    const thread = byTestId('k-comment-thread')
    expect(thread?.textContent).toContain('Bigger title?')
    const resolve = [...thread!.querySelectorAll('button')].find((item) => item.textContent === 'Resolve' || item.getAttribute('aria-label') === 'Resolve')
    click(resolve!)
    await flush()
    expect(fake.run).toHaveBeenCalledWith('comment.resolve', { id: 't1', resolved: true })
  })

  it('marks the host-kept threads and tells the host which was pressed', async () => {
    const fake = fakeEditor({ commentAnchors: true, services: ['comment.create'] })
    render(frame(fake.editor))
    await flush()
    fake.show([{ id: 'h1', anchor: { ids: ['p1'] }, resolved: false, count: 3 }])
    const marker = byTestId('k-comment-marker-h1')
    expect(marker?.textContent).toContain('3')
    click(marker)
    expect(fake.activateComment).toHaveBeenCalledWith('h1')
  })
})

describe('comment options of the kit', () => {
  it('preserves marker selection and panel behavior for the anchor protocol alone', async () => {
    const fake = fakeEditor({ commentAnchors: true, list: [] })
    let current!: NonNullable<ReturnType<typeof useFrameComments>>
    function Reader() {
      current = useFrameComments()!
      return null
    }
    render(<KitEditorProvider editor={fake.editor}><EditorFrame tabs={[]}><Reader /></EditorFrame></KitEditorProvider>)
    await flush()
    fake.show([{ id: 'host-only', anchor: { page: '1' }, resolved: false, count: 2 }])
    act(() => current.markerProps('host-only')!.onPress!({} as never))
    expect(current.shown).toBe(true)
    expect(current.selected).toBe('host-only')
    expect(current.markerProps('host-only')?.selected).toBe(true)
    expect(fake.activateComment).toHaveBeenCalledWith('host-only')
  })

  it('creates once from the captured selection without a file composer or a kit callback', async () => {
    const fake = fakeEditor({ commentAnchors: true, services: ['comment.create'], list: [] })
    Object.assign(fake.editor.host, { hostComments: true, readOnly: true })
    const selectionAnchor = vi.fn(async () => ({ page: '3' }))
    let current!: NonNullable<ReturnType<typeof useFrameComments>>
    function Reader() {
      current = useFrameComments()!
      return null
    }
    render(<KitEditorProvider editor={fake.editor}><EditorFrame tabs={[]} commentOptions={{ selectionAnchor }}><Reader /></EditorFrame></KitEditorProvider>)
    await flush()
    await act(async () => { await Promise.all([current.startNew(), current.startNew()]) })
    expect(selectionAnchor).toHaveBeenCalledTimes(1)
    expect(fake.hostService.mock.calls).toEqual([['comment.create', { anchor: { page: '3' } }]])
    expect(current.shown).toBe(false)
    expect(current.available).toBe(false)
    expect(fake.run).not.toHaveBeenCalled()
  })

  it.each([true, false])('keeps native threads read-only and separates equal host ids (canCreate=%s)', async (canCreate) => {
    const fake = fakeEditor({ commentAnchors: true, services: canCreate ? ['comment.create'] : [] })
    Object.assign(fake.editor.host, { hostComments: true, readOnly: canCreate })
    let current!: NonNullable<ReturnType<typeof useFrameComments>>
    function Capture() {
      current = useFrameComments()!
      return null
    }
    render(<KitEditorProvider editor={fake.editor}><EditorFrame tabs={[]}><Capture /></EditorFrame></KitEditorProvider>)
    await flush()
    fake.show([{ id: 't1', anchor: { page: '1' }, resolved: false, count: 1 }])
    expect(current.canComment).toBe(canCreate)
    expect(current.threadProps('t1')?.canComment).toBe(false)
    expect(current.panelProps.canComment).toBe(false)
    await act(async () => {
      await current.reply('t1', 'reply')
      await current.remove('t1')
      await current.resolve('t1', true)
      await current.add('text', { page: '1' })
    })
    expect(fake.run).not.toHaveBeenCalled()
    expect(fake.hostService).toHaveBeenCalledTimes(canCreate ? 1 : 0)
    act(() => current.hostMarkerProps!('t1')?.onPress?.({} as never))
    expect(fake.activateComment).toHaveBeenCalledWith('t1')
    act(() => current.markerProps('t1')?.onPress?.({} as never))
    expect(fake.run).toHaveBeenCalledWith('comment.goto', { id: 't1' })
    expect(fake.activateComment).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('opens a host composer on the current selection with panel=%s', async (panel) => {
    const fake = fakeEditor({ commentAnchors: true, services: ['comment.create'] })
    const selectionAnchor = vi.fn().mockResolvedValueOnce({ ids: ['p1'] }).mockResolvedValueOnce({ page: 's2' }).mockResolvedValueOnce(null)
    const onNew = (anchor: CommentAnchor) => fake.editor.host.service('comment.create', { anchor })
    render(<KitEditorProvider editor={fake.editor}>
      <EditorFrame tabs={[]} commentOptions={{ panel, selectionAnchor, onNew }}><Markers /></EditorFrame>
    </KitEditorProvider>)
    const open = vi.mocked(fake.editor.opens).mock.calls.find(([id]) => id === 'comment.add')?.[1]
    expect(open).toBeTypeOf('function')
    await act(async () => open!())
    const key = () => act(async () => {
      document.querySelector('.kui-app')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true, bubbles: true }))
    })
    await key()
    await key()
    expect(selectionAnchor).toHaveBeenCalledTimes(3)
    expect(fake.hostService.mock.calls).toEqual([['comment.create', { anchor: { ids: ['p1'] } }], ['comment.create', { anchor: { page: 's2' } }]])
    expect(byTestId('k-comments-panel')).toBeNull()
    expect(fake.run).not.toHaveBeenCalled()
  })

  it('dismisses a cancelled new composer and reports a real failure once', async () => {
    const fake = fakeEditor({ list: [] })
    const error = new Error('Could not open the composer')
    const onNew = vi.fn().mockRejectedValueOnce({ data: { reason: 'cancelled' } }).mockRejectedValueOnce(error)
    render(<KitEditorProvider editor={fake.editor}>
      <EditorFrame tabs={[]} commentOptions={{ selectionAnchor: () => ({ page: 's1' }), onNew }}><Markers /></EditorFrame>
    </KitEditorProvider>)
    click(byTestId('k-comments'))
    const newRow = [...byTestId('k-comments-panel')!.querySelectorAll('button')].find((item) => item.textContent === 'New Comment')
    expect(newRow).toBeDefined()
    click(newRow!)
    await flush()
    expect(onNew).toHaveBeenCalledTimes(1)
    expect(fake.editor.report).not.toHaveBeenCalled()
    click(newRow!)
    await flush()
    expect(vi.mocked(fake.editor.report).mock.calls).toEqual([['The command failed', error]])
    expect(byTestId('k-comments-panel')?.querySelector('textarea')).toBeNull()
    expect(fake.run).not.toHaveBeenCalled()
  })

  it('passes the kit policy through, and disables New Comment with a reason when comment.add needs a place nobody gives', async () => {
    const needsPlace = COMMENT_COMMANDS.map((item) => (item.id === 'comment.add' ? command('comment.add', { body: { type: 'string' }, anchor: { type: 'json', required: true } }) : item))
    const fake = fakeEditor({ commands: needsPlace })
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]} commentOptions={{ canDelete: () => false, threadActions: () => <span data-testid="kit-thread-action" /> }}>
          <Markers />
        </EditorFrame>
      </KitEditorProvider>,
    )
    await flush()
    click(byTestId('k-comments'))
    expect(document.querySelector('[data-testid="kit-thread-action"]')).not.toBeNull()
    act(() => void document.querySelector('.kui-app')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true, bubbles: true })))
    expect(document.querySelector('[data-testid="k-comments-panel"] textarea')).toBeNull()
    expect(document.body.textContent).toContain('Select where the comment goes first')
    expect(fake.run).not.toHaveBeenCalledWith('comment.add', expect.anything())
  })
})

describe('comments, round 7', () => {
  it('does not read the threads during a drag, and reads them once after a pause', async () => {
    const fake = fakeEditor()
    const session = fake.editor.session as unknown as { change: { revision: number; gesture?: boolean } }
    function Frame({ revision, gesture }: { revision: number; gesture: boolean }) {
      session.change = { revision, gesture }
      return (
        <KitEditorProvider editor={fake.editor}>
          <EditorFrame tabs={[]}>
            <Markers />
          </EditorFrame>
        </KitEditorProvider>
      )
    }
    const div = document.createElement('div')
    document.body.append(div)
    const root = createRoot(div)
    act(() => root.render(<Frame revision={1} gesture={false} />))
    await flush()
    const reads = () => fake.query.mock.calls.filter((call) => call[0] === 'comment.list').length
    const first = reads()
    for (let step = 2; step < 6; step += 1) act(() => root.render(<Frame revision={step} gesture={true} />))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 200)))
    expect(reads()).toBe(first)
    act(() => root.render(<Frame revision={6} gesture={false} />))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 200)))
    expect(reads()).toBe(first + 1)
    act(() => root.unmount())
    div.remove()
  })

  it("lets the kit's marker show the thread itself, without opening the panel", async () => {
    const fake = fakeEditor()
    let comments: ReturnType<typeof useFrameComments> = null
    function Reader() {
      comments = useFrameComments()
      return null
    }
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]} commentOptions={{ markers: 'kit', filters: ['open', 'mine'] }}>
          <Reader />
        </EditorFrame>
      </KitEditorProvider>,
    )
    await flush()
    const props = comments!.markerProps('t1', { rects: [{ x: 1, y: 2, width: 3, height: 4 }] })!
    expect(typeof props.renderThread).toBe('function')
    expect(props.rects).toEqual([{ x: 1, y: 2, width: 3, height: 4 }])
    act(() => props.onPress!({} as never))
    expect(byTestId('k-comments-panel')).toBeNull()
    expect(fake.run).toHaveBeenCalledWith('comment.goto', { id: 't1' })
    expect(comments!.panelProps.filters).toEqual(['open', 'mine'])
  })
})

describe('comment ownership and invalidation', () => {
  it('reads on a new thread or anchor key, and never without a list command', async () => {
    const fake = fakeEditor()
    const none = fakeEditor({ commands: [] })
    const view = (key: number) => <><KitEditorProvider editor={fake.editor}>
      <EditorFrame tabs={[]} commentOptions={{ revisionKey: key }}><Markers /></EditorFrame>
    </KitEditorProvider>{frame(none.editor)}</>
    render(view(0))
    await flush()
    for (const revision of [2, 3, 4]) {
      Object.assign(fake.editor.session.change, { revision })
      act(() => roots[0].render(view(0)))
    }
    await act(async () => new Promise((resolve) => setTimeout(resolve, 160)))
    expect(fake.query).toHaveBeenCalledTimes(1)
    act(() => roots[0].render(view(1)))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 160)))
    expect(fake.query).toHaveBeenCalledTimes(2)
    expect(none.query).not.toHaveBeenCalled()
  })

  it('leaves a host-owned panel and New Comment shortcut to the kit', async () => {
    const fake = fakeEditor({ commentAnchors: true })
    const kitKey = vi.fn(() => true)
    render(<KitEditorProvider editor={fake.editor}>
      <EditorFrame tabs={[]} commentOptions={{ panel: false }} onKeyDown={kitKey}><Markers /></EditorFrame>
    </KitEditorProvider>)
    await flush()
    act(() => void document.querySelector('.kui-app')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', ctrlKey: true, altKey: true, bubbles: true })))
    expect(kitKey).toHaveBeenCalledTimes(1)
    expect(fake.editor.opens).not.toHaveBeenCalledWith('comment.add', expect.any(Function))
    expect(byTestId('k-comments')).toBeNull()
    expect(byTestId('k-comments-panel')).toBeNull()
  })

  it('places the overlay inside the named panel and removes it on close', async () => {
    const fake = fakeEditor()
    render(<KitEditorProvider editor={fake.editor}>
      <EditorFrame tabs={[]} commentOptions={{ overlay: <span data-testid="presence" /> }}><Markers /></EditorFrame>
    </KitEditorProvider>)
    await flush()
    click(byTestId('k-comments'))
    const panel = document.querySelector('[data-kit-ui-id="panel:comments"]')
    expect(panel?.contains(byTestId('k-comments-panel'))).toBe(true)
    expect(panel?.contains(byTestId('presence'))).toBe(true)
    click(byTestId('k-comments'))
    expect(byTestId('presence')).toBeNull()
  })

  it('treats a cancelled host creation or command as a dismissed prompt', async () => {
    const commands = COMMENT_COMMANDS.map((item) => item.id === 'comment.reply'
      ? command(item.id, { ...item.schema, author: { type: 'string' }, name: { type: 'string' } })
      : item)
    const fake = fakeEditor({ commands, commentAnchors: true, services: ['comment.create'] })
    let comments: ReturnType<typeof useFrameComments> = null
    function Reader() {
      comments = useFrameComments()
      return null
    }
    render(<KitEditorProvider editor={fake.editor}><EditorFrame tabs={[]}><Reader /></EditorFrame></KitEditorProvider>)
    const cancel = { data: { reason: 'cancelled' } }
    fake.hostService.mockRejectedValueOnce(cancel)
    fake.run.mockRejectedValueOnce(cancel)
    await act(async () => {
      await comments!.add('A', { ids: ['p1'] })
      await comments!.reply('t1', 'B')
    })
    expect(fake.hostService).toHaveBeenCalledTimes(1)
    expect(fake.run).toHaveBeenCalledWith('comment.reply', { id: 't1', body: 'B', author: 'user:me', name: 'Robin' })
    expect(fake.editor.report).not.toHaveBeenCalled()
    const error = { data: { reason: 'failed' } }
    fake.run.mockRejectedValueOnce(error)
    await act(async () => comments!.reply('t1', 'B'))
    expect(fake.editor.report).toHaveBeenCalledWith('The command failed', error)
  })
})

describe('the form of comment.edit and comment.delete', () => {
  // The frame's comments, for the test to run the panel's edit and delete as the panel does.
  let comments: ReturnType<typeof useFrameComments> = null
  function Capture() {
    comments = useFrameComments()
    return null
  }
  const opened = async (shared: boolean | undefined) => {
    const fake = fakeEditor()
    if (shared !== undefined) (fake.editor as unknown as { session: { sharedComments: boolean } }).session.sharedComments = shared
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]}>
          <Capture />
        </EditorFrame>
      </KitEditorProvider>,
    )
    await flush()
    return fake
  }
  const act_ = async (action: (props: NonNullable<ReturnType<NonNullable<typeof comments>['threadProps']>>) => void) => {
    const props = comments?.threadProps('t1')
    expect(props).toBeTruthy()
    await act(async () => action(props!))
    await flush()
  }

  it('names the comment alone, from the thread and the panel, in a kit with the shared commands (`sharedComments`)', async () => {
    const fake = await opened(true)
    await act_((props) => props.onEdit?.('c1', 'Larger title?'))
    expect(fake.run).toHaveBeenCalledWith('comment.edit', { id: 'c1', body: 'Larger title?' })
    await act_((props) => props.onDelete?.('c1'))
    expect(fake.run).toHaveBeenCalledWith('comment.delete', { id: 'c1' })
    await act(async () => comments?.panelProps.onDelete?.('t1', 'c1'))
    await flush()
    expect(fake.run).toHaveBeenLastCalledWith('comment.delete', { id: 'c1' })
    expect((fake.run.mock.calls as unknown as [string, Record<string, unknown>][]).some(([, params]) => 'comment' in params)).toBe(false)
  })

  it.each([false, undefined])('keeps the thread id and the comment for a kit that has not declared them (sharedComments: %s)', async (shared) => {
    const fake = await opened(shared)
    await act_((props) => props.onEdit?.('c1', 'Larger title?'))
    expect(fake.run).toHaveBeenCalledWith('comment.edit', { id: 't1', comment: 'c1', body: 'Larger title?' })
    await act_((props) => props.onDelete?.('c1'))
    expect(fake.run).toHaveBeenCalledWith('comment.delete', { id: 't1', comment: 'c1' })
  })
})

describe('comment panel navigation', () => {
  it('visits local anchors with Next and Previous when there is no engine navigation', async () => {
    const fake = fakeEditor({ commands: COMMENT_COMMANDS.filter(({ id }) => id !== 'comment.goto'), commentAnchors: true })
    const onActivate = vi.fn()
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]} commentOptions={{ onActivate }}><Markers /></EditorFrame>
      </KitEditorProvider>,
    )
    await flush()
    click(byTestId('k-comments'))
    click(byTestId('k-comments-panel-next'))
    click(byTestId('k-comments-panel-next'))
    click(byTestId('k-comments-panel-previous'))
    expect(onActivate.mock.calls.map(([thread]) => thread.id)).toEqual(['t1', 't2', 't1'])
    expect(onActivate.mock.calls[1][0].anchor).toEqual(LIST[1].anchor)
    click(byTestId('k-comments-panel-previous'))
    // A thread with no surviving anchor stays selectable.
    expect(document.querySelector('[data-thread="t3"][data-selected]')).not.toBeNull()
    expect(onActivate).toHaveBeenCalledTimes(3)
    fake.show([{ id: 'h1', anchor: { ids: ['p1'] }, resolved: false, count: 1 }])
    click(byTestId('k-comment-marker-h1'))
    expect(fake.activateComment).toHaveBeenCalledWith('h1')
    expect(onActivate).toHaveBeenCalledTimes(3)
    expect(fake.run).not.toHaveBeenCalled()
  })

  it('uses the live anchor the engine returns and ignores superseded visits', async () => {
    const fake = fakeEditor()
    const onActivate = vi.fn()
    let answer!: (value: string) => void
    fake.run.mockImplementationOnce(() => new Promise<string>((resolve) => { answer = resolve }))
    fake.run.mockResolvedValueOnce(JSON.stringify({ id: 't2', anchor: { page: 'live' } }))
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]} commentOptions={{ onActivate }}><Markers /></EditorFrame>
      </KitEditorProvider>,
    )
    await flush()
    click(byTestId('k-comments'))
    click(byTestId('k-comments-panel-next'))
    click(byTestId('k-comments-panel-next'))
    await flush()
    expect(onActivate).toHaveBeenCalledWith(expect.objectContaining({ id: 't2', anchor: { page: 'live' } }))
    answer(JSON.stringify({ id: 't1', anchor: { page: 'old' } }))
    await flush()
    expect(onActivate).toHaveBeenCalledTimes(1)
  })

  it('lets the engine navigate without invoking the local activation a second time', async () => {
    const fake = fakeEditor()
    const onActivate = vi.fn()
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]} commentOptions={{ onActivate }}><Markers /></EditorFrame>
      </KitEditorProvider>,
    )
    await flush()
    click(byTestId('k-comments'))
    click(byTestId('k-comments-panel-next'))
    expect(fake.run).toHaveBeenCalledWith('comment.goto', { id: 't1' })
    expect(onActivate).not.toHaveBeenCalled()
  })
})
