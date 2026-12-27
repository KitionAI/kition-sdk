// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommentMarker, CommentThread, toast } from '@kition/tessera/ui'
import { KIT_UI_CATALOGS, KitEditorProvider, type KitEditor } from './editor'
import { EditorFrame } from './frame/EditorFrame'
import { createStrings } from './strings'
import { EMPTY_UI_CONFIG } from './uiConfig'
import { createUiStore } from './uiStore'
import type { KitCommand } from './engine/kitModule'
import { CommentSelectionButton, commentRights, isOwnComment, orphansOf, threadsOf, useFrameComments, type CommentAnchor, type CommentsOptions } from './useComments'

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
      init: { locale: 'en-US', capabilities: [], document: { path: 'Deck.kslide', comments: { me: 'user:me', name: 'Robin', canComment: true } } },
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

describe('mentions in comments (CM-C11, people.mention, people.notify)', () => {
  // The frame's comments, for the test to call the panel's callbacks as the panel does.
  let comments: ReturnType<typeof useFrameComments> = null
  function Capture() {
    comments = useFrameComments()
    return null
  }
  const MENTIONS = [{ person: 'u:bo', name: 'Bo', start: 0, length: 3 }]
  const declaring = COMMENT_COMMANDS.map((item) =>
    ['comment.add', 'comment.reply', 'comment.edit'].includes(item.id) ? command(item.id, { ...(item.schema ?? {}), mentions: { type: 'array' } }) : item,
  )
  const opened = async (options: Parameters<typeof fakeEditor>[0] = {}, people?: { id: string; name: string }[]) => {
    // One editor at a time: an earlier one's late renders must not take `comments` back.
    for (const root of roots) act(() => root.unmount())
    roots = []
    const fake = fakeEditor(options)
    ;(fake.editor as unknown as { session: { sharedComments: boolean } }).session.sharedComments = true
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]} commentOptions={people ? { people } : {}}>
          <Capture />
        </EditorFrame>
      </KitEditorProvider>,
    )
    await flush()
    return fake
  }
  // The panel's callbacks as Tessera calls them, with the mentions it recorded.
  const panel = () => comments!.panelProps
  const thread = () => comments!.threadProps('t1')!
  const runs = (fake: ReturnType<typeof fakeEditor>, id: string) => (fake.run.mock.calls as unknown as [string, Record<string, unknown>][]).filter(([command]) => command === id).map(([, params]) => params)
  const services = (fake: ReturnType<typeof fakeEditor>, id: string) => (fake.hostService.mock.calls as unknown as [string, Record<string, unknown>][]).filter(([service]) => service === id).map(([, params]) => params)

  it('hands the panel the mentions comment.list gives, leaving out malformed ones', () => {
    const list = [{ id: 't1', anchor: { page: 's1' }, comments: [{ id: 'c1', author: 'u:me', body: '@Bo look', mentions: [...MENTIONS, { person: 'u:x', start: 0, length: 0 }] }, { id: 'c2', author: 'u:bo', body: 'Yes', mentions: 'none' }] }]
    expect(threadsOf(list)).toEqual([
      {
        id: 't1',
        anchor: { page: 's1' },
        resolved: false,
        comments: [
          { id: 'c1', author: 'u:me', body: '@Bo look', created: '', mentions: MENTIONS },
          { id: 'c2', author: 'u:bo', body: 'Yes', created: '' },
        ],
      },
    ])
  })

  it('searches the host\'s people as the person types after @ when it offers people.mention, and keeps the static people otherwise', async () => {
    const fake = await opened({ services: ['people.mention'] }, [{ id: 'u:kai', name: 'Kai' }])
    fake.hostService.mockImplementation((async (service: string, params: { query: string }) =>
      service === 'people.mention' ? { people: [{ id: 'u:ann', name: `Ann ${params.query}`, avatar: 'https://example.com/a.png' }, { id: 7 }] } : { thread: null }) as never)
    const props = panel() as { searchPeople?: (query: string) => Promise<unknown>; people?: unknown; renderMentions?: unknown }
    expect(props.searchPeople).toBeTypeOf('function')
    expect(thread()).toHaveProperty('searchPeople', props.searchPeople)
    expect(fake.hostService).not.toHaveBeenCalled()
    expect(await props.searchPeople!('an')).toEqual([{ id: 'u:ann', name: 'Ann an' }])
    expect(services(fake, 'people.mention')).toEqual([{ query: 'an', limit: 20 }])
    // The host's people are the list: the frame draws no list of its own (UI-V2).
    expect(props.renderMentions).toBeUndefined()
    // A refusal finds nobody.
    fake.hostService.mockRejectedValueOnce({ data: { reason: 'not-allowed' } })
    expect(await props.searchPeople!('bo')).toEqual([])
    expect(fake.editor.report).not.toHaveBeenCalled()

    const plain = await opened({}, [{ id: 'u:kai', name: 'Kai' }])
    const without = panel() as { searchPeople?: unknown; people?: unknown; renderMentions?: unknown }
    expect(without.searchPeople).toBeUndefined()
    expect(without.people).toEqual([{ id: 'u:kai', name: 'Kai' }])
    expect(without.renderMentions).toBeTypeOf('function')
    expect(plain.hostService).not.toHaveBeenCalled()
  })

  it('passes the mentions to a kit whose comment commands declare them, and to no other', async () => {
    const fake = await opened({ commands: declaring })
    await act(async () => panel().onAdd!({ page: 's1' }, '@Bo look', MENTIONS))
    await act(async () => panel().onReply!('t1', '@Bo again', MENTIONS))
    await act(async () => thread().onEdit!('c1', '@Bo, bigger title?', MENTIONS))
    await act(async () => thread().onReply!('No mentions', []))
    // An edit that takes every mention out says so: `[]`.
    await act(async () => thread().onEdit!('c1', 'Bigger title?', []))
    await flush()
    expect(runs(fake, 'comment.add')).toEqual([{ body: '@Bo look', anchor: { page: 's1' }, mentions: MENTIONS, author: 'user:me', name: 'Robin' }])
    expect(runs(fake, 'comment.reply')).toEqual([{ id: 't1', body: '@Bo again', mentions: MENTIONS }, { id: 't1', body: 'No mentions' }])
    expect(runs(fake, 'comment.edit')).toEqual([{ id: 'c1', body: '@Bo, bigger title?', mentions: MENTIONS }, { id: 'c1', body: 'Bigger title?', mentions: [] }])

    const old = await opened()
    await act(async () => panel().onAdd!({ page: 's1' }, '@Bo look', MENTIONS))
    await act(async () => panel().onReply!('t1', '@Bo again', MENTIONS))
    await act(async () => thread().onEdit!('c1', '@Bo, bigger title?', MENTIONS))
    await flush()
    expect((old.run.mock.calls as unknown as [string, Record<string, unknown>][]).some(([, params]) => 'mentions' in params)).toBe(false)
  })

  it('notifies the people a posted comment mentions once, when the host offers people.notify', async () => {
    const fake = await opened({ commands: declaring, services: ['people.notify'] })
    fake.hostService.mockImplementation((async () => ({ notified: ['u:bo'] })) as never)
    const both = [...MENTIONS, { person: 'u:ann', name: 'Ann', start: 8, length: 4 }, { person: 'u:bo', name: 'Bo', start: 13, length: 3 }]
    await act(async () => panel().onAdd!({ ids: ['shape-1'], quote: 'x' }, '@Bo and @Ann @Bo', both))
    await flush()
    expect(services(fake, 'people.notify')).toEqual([{ people: ['u:bo', 'u:ann'], message: '@Bo and @Ann @Bo', anchor: { ids: ['shape-1'], quote: 'x' } }])
    // A reply is anchored where its thread is; a comment that mentions nobody notifies nobody.
    await act(async () => panel().onReply!('t1', '@Bo again', MENTIONS))
    await act(async () => panel().onReply!('t1', 'Nobody', []))
    await flush()
    expect(services(fake, 'people.notify').slice(1)).toEqual([{ people: ['u:bo'], message: '@Bo again', anchor: { ids: ['shape-1'], label: 'Slide 2' } }])
  })

  it('says whether a reply and an edit were written, so that their field gives the text back when not', async () => {
    const list = [{ id: 't1', anchor: { page: 's1' }, resolved: false, comments: [{ id: 'c1', author: 'user:me', body: 'First', created: '2026-12-01T09:15:00Z' }] }]
    const fake = await opened({ commands: declaring, list })
    const answers: unknown[] = []
    const send = (call: () => unknown) => act(async () => void answers.push(await call()))
    for (const reason of ['failed', 'cancelled']) {
      fake.run.mockRejectedValueOnce({ data: { reason } })
      await send(() => panel().onReply!('t1', 'Lost?'))
      fake.run.mockRejectedValueOnce({ data: { reason } })
      await send(() => thread().onEdit!('c1', 'Lost too?'))
    }
    await send(() => panel().onReply!('t1', 'Written'))
    await send(() => panel().onEdit!('t1', 'c1', 'Written too'))
    expect(answers).toEqual([false, false, false, false, true, true])
  })

  it('notifies only after the comment is posted, only the people an edit adds, at most 256 with 2,000 characters, and never fails the comment', async () => {
    const list = [{ id: 't1', anchor: { page: 's1' }, resolved: false, comments: [{ id: 'c1', author: 'user:me', body: '@Bo', created: '2026-12-01T09:15:00Z', mentions: MENTIONS }] }]
    const fake = await opened({ commands: declaring, services: ['people.notify'], list })
    // A refused comment is not posted: nobody is notified.
    fake.run.mockRejectedValueOnce({ data: { reason: 'failed' } })
    await act(async () => panel().onReply!('t1', '@Bo again', MENTIONS))
    await flush()
    expect(services(fake, 'people.notify')).toEqual([])
    // An edit notifies the people it adds, not those the comment already mentioned.
    await act(async () => thread().onEdit!('c1', '@Bo @Ann', [...MENTIONS, { person: 'u:ann', name: 'Ann', start: 4, length: 4 }]))
    await act(async () => thread().onEdit!('c1', '@Bo!', MENTIONS))
    await flush()
    expect(services(fake, 'people.notify')).toEqual([{ people: ['u:ann'], message: '@Bo @Ann', anchor: { page: 's1' } }])
    // Many people and a long text: the first 256 people and 2,000 characters, a pair not split.
    const many = Array.from({ length: 300 }, (_, index) => ({ person: `u:${index}`, name: `P${index}`, start: 0, length: 1 }))
    const body = `${'a'.repeat(1999)}😀 and more`
    await act(async () => panel().onReply!('t1', body, many))
    await flush()
    const [, long] = services(fake, 'people.notify')
    expect((long.people as string[]).length).toBe(256)
    expect(long.message).toBe('a'.repeat(1999))
    // A notice the host refuses leaves the posted comment as it is, and reports nothing.
    fake.hostService.mockRejectedValueOnce({ data: { reason: 'not-allowed' } })
    await act(async () => panel().onReply!('t1', '@Bo once more', MENTIONS))
    await flush()
    expect(runs(fake, 'comment.reply').at(-1)).toEqual({ id: 't1', body: '@Bo once more', mentions: MENTIONS })
    expect(fake.editor.report).toHaveBeenCalledTimes(1)

    // A host without people.notify is not asked.
    const quiet = await opened({ commands: declaring })
    await act(async () => panel().onReply!('t1', '@Bo again', MENTIONS))
    await flush()
    expect(quiet.hostService).not.toHaveBeenCalled()
  })
})

describe('comments by hand: a suggested change, the always shown detail, row hover, the keyboard back, a place that has a thread, the selection button (comments-by-hand-1216)', () => {
  const setText = (field: HTMLTextAreaElement, text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const keyOn = (target: Element, init: KeyboardEventInit) => act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))
  const newComment = () => act(async () => void document.querySelector('.kui-app')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'µ', code: 'KeyM', ctrlKey: true, altKey: true, bubbles: true })))
  const home = () => byTestId('home')
  let comments: ReturnType<typeof useFrameComments> = null
  function Reader() {
    comments = useFrameComments()
    return null
  }
  function withOptions(editor: KitEditor, options: CommentsOptions, extra: ReactNode = null) {
    return (
      <KitEditorProvider editor={editor}>
        <EditorFrame tabs={[]} commentOptions={options} keyboardHome={() => document.querySelector<HTMLElement>('[data-testid="home"]')}>
          <div tabIndex={-1} data-testid="home" />
          <Markers />
          <Reader />
          {extra}
        </EditorFrame>
      </KitEditorProvider>
    )
  }

  it('keeps a comment’s suggested change in the thread, typed, and leaves out a malformed one', () => {
    const [thread] = threadsOf([
      {
        id: 't9',
        anchor: { ids: ['p1'] },
        comments: [
          { id: 'c1', author: 'a', body: 'Say when', created: 'x', suggest: { text: 'by June', quote: 'in the first half' } },
          { id: 'c2', author: 'a', body: 'Cut', created: 'x', suggest: { text: '', quote: 'old', outcome: 'accepted' } },
          { id: 'c3', author: 'a', body: 'x', created: 'x', suggest: { text: 1, quote: 'q' } },
          { id: 'c4', author: 'a', body: 'x', created: 'x', suggest: { text: 'a', quote: 'b', outcome: 'maybe' } },
          { id: 'c5', author: 'a', body: 'x', created: 'x' },
        ],
      },
    ])
    expect(thread.comments.map((comment) => comment.suggest)).toEqual([{ text: 'by June', quote: 'in the first half' }, { text: '', quote: 'old', outcome: 'accepted' }, undefined, { text: 'a', quote: 'b' }, undefined])
    expect('suggest' in thread.comments[2]).toBe(false)
  })

  it('gives the kit’s detail and actions the thread with its suggested change, the detail always shown', async () => {
    const list = [{ ...LIST[0], comments: [{ ...LIST[0].comments[0], suggest: { text: 'by June', quote: 'in the first half' } }] }, LIST[1]]
    const fake = fakeEditor({ list })
    render(
      withOptions(fake.editor, {
        threadDetail: (thread) => {
          const change = thread.comments[0]?.suggest
          return change ? <span data-testid={`detail-${thread.id}`}>{`${change.quote} → ${change.text}`}</span> : null
        },
        threadActions: (thread) => <span data-testid={`action-${thread.id}`}>{thread.comments[0]?.suggest?.text ?? '-'}</span>,
      }),
    )
    await flush()
    click(byTestId('k-comments'))
    // The panel's compact row shows the detail, under the first comment's text.
    const row = document.querySelector('[data-testid="k-comments-panel"] [data-thread="t1"]')!
    expect(row.hasAttribute('data-compact')).toBe(true)
    expect(row.querySelector('[data-testid="detail-t1"]')?.textContent).toBe('in the first half → by June')
    expect(row.querySelector('[data-testid="action-t1"]')?.textContent).toBe('by June')
    expect(byTestId('detail-t2')).toBeNull()
    // Beside the marker too.
    click(byTestId('k-comment-marker-t1'))
    expect(byTestId('k-comment-thread')?.querySelector('[data-testid="detail-t1"]')).not.toBeNull()
  })

  it('keeps the filter the person presses with a thread selected, and deselects the thread it hides', async () => {
    const fake = fakeEditor()
    render(withOptions(fake.editor, {}))
    await flush()
    click(byTestId('k-comments'))
    click(document.querySelector('[data-testid="k-comments-panel"] [data-thread="t1"]'))
    expect(comments!.selected).toBe('t1')
    click(byTestId('k-comments-panel-filter-resolved'))
    expect(byTestId('k-comments-panel-filter-resolved')?.getAttribute('aria-pressed')).toBe('true')
    expect([...document.querySelectorAll('[data-testid="k-comments-panel"] [data-thread]')].map((thread) => (thread as HTMLElement).dataset.thread)).toEqual(['t2'])
    expect(comments!.selected).toBeNull()
    expect(byTestId('k-comment-marker-t1')?.hasAttribute('data-selected')).toBe(false)
  })

  it('says which thread’s row has the pointer, and draws its marker hovered', async () => {
    const fake = fakeEditor()
    render(withOptions(fake.editor, {}))
    await flush()
    click(byTestId('k-comments'))
    const row = document.querySelector('[data-testid="k-comments-panel"] [data-thread="t1"]')!
    act(() => void row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })))
    expect(comments!.hovered).toBe('t1')
    expect(byTestId('k-comment-marker-t1')?.hasAttribute('data-hovered')).toBe(true)
    expect(byTestId('k-comment-marker-t2')?.hasAttribute('data-hovered')).toBe(false)
    act(() => void row.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })))
    expect(comments!.hovered).toBeNull()
    expect(byTestId('k-comment-marker-t1')?.hasAttribute('data-hovered')).toBe(false)
  })

  it('gives the keyboard back to the document once a new comment is sent or left with Escape (H10)', async () => {
    const fake = fakeEditor()
    render(withOptions(fake.editor, {}))
    await flush()
    await newComment()
    let field = byTestId('k-comments-panel-composer-input') as HTMLTextAreaElement
    expect(document.activeElement).toBe(field)
    setText(field, 'Shorter, please')
    keyOn(field, { key: 'Enter', ctrlKey: true, metaKey: true })
    await flush()
    expect(fake.run).toHaveBeenCalledWith('comment.add', { body: 'Shorter, please', author: 'user:me', name: 'Robin' })
    expect(document.activeElement).toBe(home())
    await newComment()
    field = byTestId('k-comments-panel-composer-input') as HTMLTextAreaElement
    expect(document.activeElement).toBe(field)
    keyOn(field, { key: 'Escape' })
    await flush()
    expect(byTestId('k-comments-panel-composer-input')).toBeNull()
    expect(document.activeElement).toBe(home())
  })

  it('gives the keyboard back once a reply is sent or its field left with Escape, in the panel and beside the marker (H10)', async () => {
    const fake = fakeEditor()
    render(withOptions(fake.editor, {}, <input data-testid="other" />))
    await flush()
    click(byTestId('k-comments'))
    click(document.querySelector('[data-testid="k-comments-panel"] [data-thread="t1"]'))
    const reply = () => byTestId('k-comments-panel-thread-reply-input') as HTMLTextAreaElement
    act(() => reply().focus())
    setText(reply(), 'Agreed')
    click(byTestId('k-comments-panel-thread-reply-send'))
    await flush()
    expect(fake.run).toHaveBeenCalledWith('comment.reply', { id: 't1', body: 'Agreed' })
    expect(document.activeElement).toBe(home())
    act(() => reply().focus())
    keyOn(reply(), { key: 'Escape' })
    await flush()
    expect(document.activeElement).toBe(home())
    // Something outside the comments that takes the keyboard meanwhile keeps it.
    act(() => reply().focus())
    keyOn(reply(), { key: 'Escape' })
    act(() => byTestId('other')!.focus())
    await flush()
    expect(document.activeElement).toBe(byTestId('other'))
    // The thread beside its marker: its reply field takes the keyboard, and Escape gives it back.
    click(byTestId('k-comment-marker-t1'))
    const beside = byTestId('k-comment-thread-reply-input') as HTMLTextAreaElement
    act(() => beside.focus())
    keyOn(beside, { key: 'Escape' })
    await flush()
    expect(byTestId('k-comment-thread')).toBeNull()
    expect(document.activeElement).toBe(home())
  })

  it('opens the thread a place already has for a reply, in place of a new thread, when the kit says so', async () => {
    const fake = fakeEditor()
    const selectionAnchor = vi.fn().mockResolvedValueOnce({ ids: ['shape-1'], label: 'Title' }).mockResolvedValueOnce({ ids: ['p-9'], label: 'Body' })
    const threadAt = vi.fn((anchor: CommentAnchor | null) => (anchor?.ids?.[0] === 'shape-1' ? 't1' : null))
    render(withOptions(fake.editor, { selectionAnchor, threadAt }))
    await flush()
    await newComment()
    await flush()
    expect(threadAt).toHaveBeenCalledWith({ ids: ['shape-1'], label: 'Title' })
    expect(byTestId('k-comments-panel-new-thread')).toBeNull()
    expect(comments!.selected).toBe('t1')
    expect(fake.run).toHaveBeenCalledWith('comment.goto', { id: 't1' })
    expect(document.activeElement).toBe(byTestId('k-comments-panel-thread-reply-input'))
    // A place without a thread: the new thread's field, at that place.
    await newComment()
    await flush()
    expect(byTestId('k-comments-panel-new-thread')?.textContent).toContain('Body')
    expect(document.activeElement).toBe(byTestId('k-comments-panel-composer-input'))
  })

  it('draws a comment button below a selection’s end that starts a comment there, and keeps the selection', async () => {
    const fake = fakeEditor()
    render(withOptions(fake.editor, {}, <CommentSelectionButton rect={{ x: 10, y: 20, width: 100, height: 16 }} />))
    await flush()
    const button = byTestId('k-comment-selection')!
    expect(button.getAttribute('aria-label')).toBe('New Comment')
    const place = button.parentElement!
    expect([place.style.left, place.style.top]).toEqual(['110px', '42px'])
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => void button.dispatchEvent(down))
    expect(down.defaultPrevented).toBe(true)
    click(button)
    await flush()
    expect(byTestId('k-comments-panel-new-thread')).not.toBeNull()
    for (const root of roots) act(() => root.unmount())
    roots = []
    // Nothing for a person who may not comment, nor outside the frame.
    const viewer = fakeEditor()
    const host = (viewer.editor as unknown as { host: { readOnly: boolean; init: { document: { comments: { canComment: boolean } } } } }).host
    host.readOnly = true
    host.init.document.comments.canComment = false
    render(withOptions(viewer.editor, {}, <CommentSelectionButton rect={{ x: 0, y: 0, width: 1, height: 1 }} />))
    await flush()
    expect(byTestId('k-comment-selection')).toBeNull()
    render(
      <KitEditorProvider editor={fakeEditor().editor}>
        <CommentSelectionButton rect={{ x: 0, y: 0, width: 1, height: 1 }} />
      </KitEditorProvider>,
    )
    expect(byTestId('k-comment-selection')).toBeNull()
  })
})

describe('comments by hand, the second batch: the place held, select without moving, the kit’s anchors, the field’s callbacks, one marker per place, a suggested change (comments-by-hand-1216 shared-2)', () => {
  const setText = (field: HTMLTextAreaElement, text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const newComment = () => act(async () => void document.querySelector('.kui-app')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'µ', code: 'KeyM', ctrlKey: true, altKey: true, bubbles: true })))
  let comments: ReturnType<typeof useFrameComments> = null
  function Reader() {
    comments = useFrameComments()
    return null
  }
  function withOptions(editor: KitEditor, options: CommentsOptions, extra: ReactNode = null) {
    return (
      <KitEditorProvider editor={editor}>
        <EditorFrame tabs={[]} commentOptions={options}>
          <Markers />
          <Reader />
          {extra}
        </EditorFrame>
      </KitEditorProvider>
    )
  }
  const adds = (fake: ReturnType<typeof fakeEditor>) => fake.run.mock.calls.filter((call) => (call as unknown[])[0] === 'comment.add').map((call) => (call as unknown[])[1])
  const send = (text: string) => {
    setText(byTestId('k-comments-panel-composer-input') as HTMLTextAreaElement, text)
    click(byTestId('k-comments-panel-composer-send'))
  }

  it('holds a comment sent before the kit says where New Comment was pressed, and sends it there', async () => {
    const fake = fakeEditor()
    let answer!: (anchor: CommentAnchor) => void
    const selectionAnchor = vi.fn(() => new Promise<CommentAnchor>((resolve) => (answer = resolve)))
    render(withOptions(fake.editor, { selectionAnchor }))
    await flush()
    await newComment()
    // The field shows at once; Send waits for the place.
    expect(byTestId('k-comments-panel-composer-input')).not.toBeNull()
    send('Too long')
    await flush()
    expect(adds(fake)).toEqual([])
    answer({ ids: ['p-3'], range: { start: 2, end: 9 }, quote: 'a third' })
    await flush()
    expect(adds(fake)).toEqual([{ body: 'Too long', anchor: { ids: ['p-3'], range: { start: 2, end: 9 }, quote: 'a third' }, author: 'user:me', name: 'Robin' }])
    // The place asked once, when New Comment was pressed, not when the comment was sent.
    expect(selectionAnchor).toHaveBeenCalledTimes(1)
  })

  it('says why a place takes no comment instead of opening the field, and tells the kit the field opened and closed', async () => {
    const info = vi.spyOn(toast, 'info').mockImplementation(() => '')
    const fake = fakeEditor()
    const onNewThread = vi.fn()
    const selectionAnchor = vi.fn().mockReturnValueOnce({ refused: 'A guide takes no comment' }).mockResolvedValueOnce({ refused: 'Nothing is here' }).mockResolvedValueOnce({ ids: ['shape-4'], label: 'Logo' })
    render(withOptions(fake.editor, { selectionAnchor, onNewThread }))
    await flush()
    await newComment()
    await flush()
    expect(info).toHaveBeenLastCalledWith('A guide takes no comment')
    expect(byTestId('k-comments-panel-new-thread')).toBeNull()
    expect(onNewThread).not.toHaveBeenCalled()
    // Answered later: the field that showed meanwhile closes.
    await newComment()
    await flush()
    expect(info).toHaveBeenLastCalledWith('Nothing is here')
    expect(byTestId('k-comments-panel-new-thread')).toBeNull()
    expect(onNewThread.mock.calls).toEqual([[{}], [null]])
    await newComment()
    await flush()
    expect(onNewThread.mock.calls.slice(2)).toEqual([[{}], [{ ids: ['shape-4'], label: 'Logo' }]])
    click(byTestId('k-comments-panel-composer-cancel'))
    await flush()
    expect(onNewThread).toHaveBeenLastCalledWith(null)
    info.mockRestore()
  })

  it('selects a thread without moving the document when asked, and on a press of its tinted text', async () => {
    const fake = fakeEditor()
    render(withOptions(fake.editor, { markerVariant: () => 'range' }))
    await flush()
    act(() => comments!.select('t1', { goto: false }))
    expect(comments!.selected).toBe('t1')
    expect(fake.run).not.toHaveBeenCalledWith('comment.goto', expect.anything())
    const props = comments!.markerProps('t2')!
    const tint = document.createElement('span')
    tint.className = 'kui-comment-tint'
    act(() => props.onPress!({ target: tint } as never))
    expect(comments!.selected).toBe('t2')
    expect(fake.run).not.toHaveBeenCalledWith('comment.goto', expect.anything())
    // The flag (or a pin) goes to the place as before.
    act(() => comments!.markerProps('t1')!.onPress!({ target: document.createElement('button') } as never))
    expect(fake.run).toHaveBeenCalledWith('comment.goto', { id: 't1' })
  })

  it('tells the kit a thread chosen in the panel whatever comment.goto answers, and again when it is pressed again', async () => {
    const fake = fakeEditor()
    const onActivate = vi.fn()
    render(withOptions(fake.editor, { onActivate }))
    await flush()
    click(byTestId('k-comments'))
    click(document.querySelector('[data-testid="k-comments-panel"] [data-thread="t1"]'))
    await flush()
    // goto answered `{}` (an engine that moved the view itself): the listed anchor.
    expect(onActivate).toHaveBeenCalledTimes(1)
    expect(onActivate.mock.calls[0][0]).toMatchObject({ id: 't1', anchor: LIST[0].anchor })
    click(document.querySelector('[data-testid="k-comments-panel"] [data-thread="t1"] [data-testid="k-comments-panel-thread-body"]'))
    await flush()
    expect(fake.run.mock.calls.filter((call) => (call as unknown[])[0] === 'comment.goto')).toHaveLength(2)
    expect(onActivate).toHaveBeenCalledTimes(2)
    // A goto that fails still tells the kit.
    fake.run.mockRejectedValueOnce(new Error('gone'))
    click(byTestId('k-comments-panel-next'))
    await flush()
    expect(onActivate).toHaveBeenCalledTimes(3)
  })

  it('draws the kit’s current anchors over the listed ones, null as a place that is gone', async () => {
    const fake = fakeEditor()
    function Kit({ anchors }: { anchors: CommentsOptions['anchors'] }) {
      return withOptions(fake.editor, { anchors })
    }
    const div = document.createElement('div')
    document.body.append(div)
    const root = createRoot(div)
    act(() => root.render(<Kit anchors={{ t1: { ids: ['shape-1'], label: 'Slide 2', quote: 'Bigger title, typed' } }} />))
    await flush()
    click(byTestId('k-comments'))
    expect(document.querySelector('[data-thread="t1"] .kui-comment-quote')?.textContent).toBe('Bigger title, typed')
    expect(comments!.threads.find((thread) => thread.id === 't1')!.anchor.quote).toBe('Bigger title, typed')
    act(() => root.render(<Kit anchors={{ t1: null }} />))
    expect(document.querySelector('[data-thread="t1"]')?.hasAttribute('data-orphaned')).toBe(true)
    expect(document.querySelector('[data-thread="t1"] .kui-comment-anchor-label')?.textContent).toBe('Slide 2')
    act(() => root.unmount())
    div.remove()
  })

  it('offers no New Comment in a read-only session whose kit runs no comment command, and does where it runs comment.add', async () => {
    const fake = fakeEditor()
    const host = (fake.editor as unknown as { host: { readOnly: boolean } }).host
    host.readOnly = true
    render(withOptions(fake.editor, {}))
    await flush()
    expect(comments!.canComment).toBe(false)
    for (const root of roots) act(() => root.unmount())
    roots = []
    const commenter = fakeEditor()
    ;(commenter.editor as unknown as { host: { readOnly: boolean } }).host.readOnly = true
    ;(commenter.editor as unknown as { comments: ReadonlySet<string> }).comments = new Set(['comment.add', 'comment.reply'])
    render(withOptions(commenter.editor, {}))
    await flush()
    expect(comments!.canComment).toBe(true)
  })

  it('tells a commenter once that a host that keeps no KDM state keeps no comments', async () => {
    const info = vi.spyOn(toast, 'info').mockImplementation(() => '')
    const fake = fakeEditor()
    ;(fake.editor as unknown as { host: { readOnly: boolean } }).host.readOnly = true
    ;(fake.editor as unknown as { comments: ReadonlySet<string> }).comments = new Set(['comment.add'])
    render(withOptions(fake.editor, {}))
    await flush()
    await act(async () => comments!.add('One'))
    await act(async () => comments!.add('Two'))
    expect(info.mock.calls.filter(([text]) => text === 'Your comments stay only while this document is open: this app does not keep them')).toHaveLength(1)
    info.mockClear()
    for (const root of roots) act(() => root.unmount())
    roots = []
    // A host that keeps the KDM state keeps them (the frame writes it, useKitDocument).
    const kept = fakeEditor()
    Object.assign((kept.editor as unknown as { host: object }).host, { readOnly: true, kdmState: true })
    ;(kept.editor as unknown as { comments: ReadonlySet<string> }).comments = new Set(['comment.add'])
    render(withOptions(kept.editor, {}))
    await flush()
    await act(async () => comments!.add('Three'))
    expect(info).not.toHaveBeenCalled()
    info.mockRestore()
  })

  it('tells an editor once that comments on a file of a format without comments last only this session on a host that keeps no KDM state (D8)', async () => {
    const info = vi.spyOn(toast, 'info').mockImplementation(() => '')
    const notKept = () => info.mock.calls.filter(([text]) => text === 'Your comments stay only while this document is open: this app does not keep them')
    const manifest = { kitId: 'kit.note', collaboration: { comments: { home: ['.md'] } } }
    const open = (path: string, kdmState: boolean) => {
      const fake = fakeEditor()
      Object.assign((fake.editor as unknown as { session: object }).session, { manifest, path })
      Object.assign((fake.editor as unknown as { host: object }).host, { kdmState })
      render(withOptions(fake.editor, {}))
    }
    const close = () => {
      for (const root of roots) act(() => root.unmount())
      roots = []
    }
    open('Plan.md', false)
    await flush()
    await act(async () => comments!.add('One'))
    await act(async () => comments!.add('Two'))
    expect(notKept()).toHaveLength(1)
    close()
    info.mockClear()
    // A host that keeps document data keeps them; a format that holds its comments keeps them in the file.
    for (const [path, kdmState] of [['Plan.md', true], ['Plan.docx', false]] as const) {
      open(path, kdmState)
      await flush()
      await act(async () => comments!.add('Three'))
      expect(notKept(), path).toHaveLength(0)
      close()
    }
    info.mockRestore()
  })

  it('gives threads that start at one place one marker with their count, which opens them one after another', async () => {
    const list = [
      { id: 'a', anchor: { ids: ['p-1'], field: 'text', range: { start: 4, end: 9 } }, resolved: false, comments: [{ id: 'c1', author: 'user:kai', name: 'Kai', body: 'One', created: '2026-12-01T09:00:00Z' }] },
      { id: 'b', anchor: { ids: ['p-1'], field: 'text', range: { start: 4, end: 12 } }, resolved: false, comments: [{ id: 'c2', author: 'user:kai', name: 'Kai', body: 'Two', created: '2026-12-01T09:01:00Z' }] },
      { id: 'c', anchor: { ids: ['shape-1'] }, resolved: false, comments: [{ id: 'c3', author: 'user:kai', name: 'Kai', body: 'Three', created: '2026-12-01T09:02:00Z' }] },
      { id: 'd', anchor: { ids: ['shape-1'] }, resolved: false, comments: [{ id: 'c4', author: 'user:kai', name: 'Kai', body: 'Four', created: '2026-12-01T09:03:00Z' }] },
      { id: 'e', anchor: { ids: ['shape-1'] }, resolved: true, comments: [{ id: 'c5', author: 'user:kai', name: 'Kai', body: 'Five', created: '2026-12-01T09:04:00Z' }] },
    ]
    const fake = fakeEditor({ list })
    render(withOptions(fake.editor, { markers: 'kit', markerVariant: (anchor) => (anchor.range ? 'range' : 'pin') }))
    await flush()
    // A range: the first has the flag and the count, the other its tint alone.
    expect(comments!.markerProps('a')).toMatchObject({ variant: 'range', count: 2 })
    expect(comments!.markerProps('b')).toMatchObject({ variant: 'range', flag: false })
    // A pin: one marker; a resolved thread is not counted.
    expect(comments!.markerProps('c')).toMatchObject({ variant: 'pin', count: 2 })
    expect(comments!.markerProps('d')).toBeNull()
    expect(comments!.markerProps('e')?.count).toBeUndefined()
    // Its thread beside it: both threads, one after another.
    render(<KitEditorProvider editor={fake.editor}>{comments!.markerProps('c')!.renderThread!(() => undefined)}</KitEditorProvider>)
    const together = byTestId('k-comment-together')!
    expect([...together.querySelectorAll('[data-thread]')].map((thread) => (thread as HTMLElement).dataset.thread)).toEqual(['c', 'd'])
    // Selected or hovered, either thread draws the one pin so.
    act(() => comments!.select('d', { goto: false }))
    expect(comments!.markerProps('c')!.selected).toBe(true)
  })

  it('keeps a marker for each time, node and area of one object (comments-by-hand-1216)', async () => {
    const thread = (id: string, anchor: object) => ({ id, anchor, resolved: false, comments: [{ id: `c-${id}`, author: 'user:kai', name: 'Kai', body: id, created: '2026-12-01T09:00:00Z' }] })
    const list = [
      thread('t1', { ids: ['layer-1'], time: 1000 }),
      thread('t2', { ids: ['layer-1'], time: 500 }),
      thread('t3', { ids: ['layer-1'], time: 500 }),
      thread('n1', { ids: ['doc'], node: 3 }),
      thread('n2', { ids: ['doc'], node: 4 }),
      thread('r1', { ids: ['image-1'], area: { x: 0, y: 0, width: 10, height: 10 } }),
      thread('r2', { ids: ['image-1'], area: { x: 5, y: 0, width: 10, height: 10 } }),
    ]
    const fake = fakeEditor({ list })
    render(withOptions(fake.editor, { markers: 'kit', markerVariant: () => 'pin' }))
    await flush()
    // Another time: a marker of its own; the same time: one marker with the count.
    expect(comments!.markerProps('t1')).not.toBeNull()
    expect(comments!.markerProps('t1')?.count).toBeUndefined()
    expect(comments!.markerProps('t2')).toMatchObject({ variant: 'pin', count: 2 })
    expect(comments!.markerProps('t3')).toBeNull()
    // Another node, another area: a marker each.
    for (const id of ['n1', 'n2', 'r1', 'r2']) {
      expect(comments!.markerProps(id)).not.toBeNull()
      expect(comments!.markerProps(id)?.count).toBeUndefined()
    }
  })

  it('keeps a marker for each thread whose anchor names no place within its page (comments-by-hand-1216)', async () => {
    const thread = (id: string, anchor: object) => ({ id, anchor, resolved: false, comments: [{ id: `c-${id}`, author: 'user:kai', name: 'Kai', body: id, created: '2026-12-01T09:00:00Z' }] })
    const list = [
      // A sheet's threads: the cell is in the id and the label only.
      thread('Sheet1!B2', { page: 'Sheet1', label: 'Sheet1!B2', quote: '12' }),
      thread('Sheet1!C9', { page: 'Sheet1', label: 'Sheet1!C9:D12' }),
      thread('Sheet1!E4', { page: 'Sheet1', label: 'Sheet1!E4', quote: '12' }),
      // One point of one page: still one marker.
      thread('p1', { page: 'page-1', point: { x: 10, y: 20 } }),
      thread('p2', { page: 'page-1', point: { x: 10, y: 20 } }),
      thread('p3', { page: 'page-1', point: { x: 30, y: 20 } }),
    ]
    const fake = fakeEditor({ list })
    render(withOptions(fake.editor, { markers: 'kit', markerVariant: () => 'pin' }))
    await flush()
    for (const id of ['Sheet1!B2', 'Sheet1!C9', 'Sheet1!E4', 'p3']) {
      expect(comments!.markerProps(id)).not.toBeNull()
      expect(comments!.markerProps(id)?.count).toBeUndefined()
    }
    expect(comments!.markerProps('p1')).toMatchObject({ variant: 'pin', count: 2 })
    expect(comments!.markerProps('p2')).toBeNull()
  })

  it('with keepFocus, the thread beside its marker leaves the keyboard in the document', async () => {
    const fake = fakeEditor()
    render(withOptions(fake.editor, { markers: 'kit' }))
    await flush()
    const held = comments!.markerProps('t1', { keepFocus: true })!
    render(<KitEditorProvider editor={fake.editor}>{held.renderThread!(() => undefined)}</KitEditorProvider>)
    expect(document.activeElement).not.toBe(byTestId('k-comment-thread-reply-input'))
    const taking = comments!.markerProps('t1')!
    render(<KitEditorProvider editor={fake.editor}>{taking.renderThread!(() => undefined)}</KitEditorProvider>)
    expect(document.activeElement?.getAttribute('data-testid')).toBe('k-comment-thread-reply-input')
  })

  it('waits for a press in the document when nothing is selected and the kit makes a place of a press; Escape stops waiting', async () => {
    const fake = fakeEditor()
    const under = vi.fn()
    const placeAt = vi.fn().mockReturnValueOnce(null).mockResolvedValueOnce({ page: 's2', point: { x: 30, y: 40 }, label: 'Slide 2' })
    render(withOptions(fake.editor, { selectionAnchor: () => null, placeAt }, <div data-testid="canvas" onPointerDown={under} onClick={under} />))
    await flush()
    await newComment()
    expect(comments!.placing).toBe(true)
    expect(byTestId('k-comment-place-hint')?.textContent).toBe('Click where the comment goes. Esc cancels')
    expect(byTestId('k-comments-panel-new-thread')).toBeNull()
    const press = () => act(async () => void byTestId('canvas')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 120, clientY: 80 })))
    // Nothing there: it waits for another press. The press is the place's, not the document's.
    await press()
    await flush()
    expect(placeAt).toHaveBeenLastCalledWith({ x: 120, y: 80 }, byTestId('canvas'))
    expect(comments!.placing).toBe(true)
    await press()
    await flush()
    expect(under).not.toHaveBeenCalled()
    expect(comments!.placing).toBe(false)
    expect(byTestId('k-comment-place-hint')).toBeNull()
    expect(byTestId('k-comments-panel-new-thread')?.textContent).toContain('Slide 2')
    send('Here')
    await flush()
    expect(adds(fake)).toEqual([{ body: 'Here', anchor: { page: 's2', point: { x: 30, y: 40 }, label: 'Slide 2' }, author: 'user:me', name: 'Robin' }])
    // Escape stops waiting.
    await newComment()
    expect(comments!.placing).toBe(true)
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(comments!.placing).toBe(false)
    // Without placeAt, New Comment with nothing selected opens the field as before.
    for (const root of roots) act(() => root.unmount())
    roots = []
    render(withOptions(fakeEditor().editor, { selectionAnchor: () => null }))
    await flush()
    await newComment()
    expect(comments!.placing).toBe(false)
    expect(byTestId('k-comments-panel-new-thread')).not.toBeNull()
  })

  it('offers a suggested change in the new thread’s field for a kit whose comment.add takes it, and sends it as suggest', async () => {
    const commands = COMMENT_COMMANDS.map((item) => (item.id === 'comment.add' ? command('comment.add', { ...item.schema, suggest: { type: 'json' } }) : item))
    const fake = fakeEditor({ commands })
    render(withOptions(fake.editor, { suggestions: true, selectionAnchor: () => ({ ids: ['p-3'], quote: 'a third' }) }))
    await flush()
    await newComment()
    const field = byTestId('k-comments-panel-composer-suggestion') as HTMLTextAreaElement
    expect(field.value).toBe('a third')
    setText(field, 'a half')
    send('Check the figure')
    await flush()
    expect(adds(fake)).toEqual([{ body: 'Check the figure', anchor: { ids: ['p-3'], quote: 'a third' }, suggest: { text: 'a half' }, author: 'user:me', name: 'Robin' }])
    // comment.reply does not take it: the reply fields have none.
    click(byTestId('k-comments'))
    click(byTestId('k-comments'))
    click(document.querySelector('[data-testid="k-comments-panel"] [data-thread="t1"]'))
    expect(byTestId('k-comments-panel-thread-reply-input')).not.toBeNull()
    expect(byTestId('k-comments-panel-thread-reply-suggestion')).toBeNull()
    for (const root of roots) act(() => root.unmount())
    roots = []
    // A kit whose comment.add does not take it gets no field, even when it asks.
    render(withOptions(fakeEditor().editor, { suggestions: true }))
    await flush()
    await newComment()
    expect(byTestId('k-comments-panel-composer-suggestion')).toBeNull()
  })
})

describe('the panel offers what the one comment permission rule allows (KitCommon CM-C12)', () => {
  const mine = { id: 'comment:1', author: 'user:me', body: 'Mine', created: '2026-12-19T09:00:00Z' }
  const theirs = { id: 'comment:2', author: 'user:bo', body: 'Theirs', created: '2026-12-19T09:00:00Z' }
  it('lets one who may edit delete any comment, and edit only their own', () => {
    const rights = commentRights('user:me', true)
    expect([rights.canEdit(mine), rights.canEdit(theirs)]).toEqual([true, false])
    expect([rights.canDelete(mine), rights.canDelete(theirs)]).toEqual([true, true])
  })
  it('lets a commenter edit and delete only their own, and a session without a person neither', () => {
    const rights = commentRights('user:me', false)
    expect([rights.canEdit(mine), rights.canEdit(theirs)]).toEqual([true, false])
    expect([rights.canDelete(mine), rights.canDelete(theirs)]).toEqual([true, false])
    const nobody = commentRights(null, false)
    expect([nobody.canEdit(mine), nobody.canDelete(mine)]).toEqual([false, false])
  })
  it('takes what their agent wrote for another author\'s, though it carries their name (sdk.agent.comment-author/two-authors)', () => {
    const agents = { id: 'comment:8', author: 'agent:u_42', name: 'Robin', body: "The agent's", created: '2026-12-26T09:00:00Z' }
    const robins = { ...agents, id: 'comment:9', author: 'u_42', body: "Robin's" }
    const [editor, commenter] = [commentRights('u_42', true, 'Robin'), commentRights('u_42', false, 'Robin')]
    expect([editor.canEdit(agents), editor.canDelete(agents), commenter.canEdit(agents), commenter.canDelete(agents)]).toEqual([false, true, false, false])
    expect([editor.canEdit(robins), commenter.canDelete(robins)]).toEqual([true, true])
  })
  it("lets a commenter delete only their own comment of a thread holding someone else's reply, never the thread (doc's commentRights, review 2 #15)", async () => {
    const thread = { id: 'thread:t9', anchor: { ids: ['p-1'] }, resolved: false, comments: [mine, theirs] }
    const rights = commentRights('user:me', false)
    expect(thread.comments.map(rights.canDelete)).toEqual([true, false])
    // The frame as a commenter's read-only session draws it: a delete for their comment alone, which
    // names that comment and never the thread, so Bo's reply stays.
    const fake = fakeEditor({ list: [thread] })
    ;(fake.editor as unknown as { host: { readOnly: boolean } }).host.readOnly = true
    ;(fake.editor as unknown as { comments: ReadonlySet<string> }).comments = new Set(['comment.add', 'comment.reply', 'comment.edit', 'comment.delete'])
    ;(fake.editor as unknown as { session: { sharedComments: boolean } }).session.sharedComments = true
    let frameComments: ReturnType<typeof useFrameComments> = null
    function Thread() {
      frameComments = useFrameComments()
      const props = frameComments?.threadProps('thread:t9')
      return props ? <CommentThread {...props} /> : null
    }
    render(
      <KitEditorProvider editor={fake.editor}>
        <EditorFrame tabs={[]}>
          <Thread />
        </EditorFrame>
      </KitEditorProvider>,
    )
    await flush()
    expect(frameComments!.canComment).toBe(true)
    const deletes = [...document.querySelectorAll('[data-comment] [data-testid$="-delete"]')].map((button) => button.closest('[data-comment]')!.getAttribute('data-comment'))
    expect(deletes).toEqual(['comment:1'])
    click(document.querySelector('[data-comment="comment:1"] [data-testid$="-delete"]'))
    await flush()
    expect(fake.run).toHaveBeenCalledWith('comment.delete', { id: 'comment:1' })
    expect((fake.run.mock.calls as unknown as [string, Record<string, unknown>][]).filter(([id]) => id === 'comment.delete').map(([, params]) => params.id)).toEqual(['comment:1'])
  })
  it("owns a comment whose author is only a name by the person's name, never one with a principal id (data standard, name-only authors)", () => {
    const fromFile = { id: 'comment:3', author: 'Robin', name: 'Robin', body: 'From the file', created: '2026-12-19T09:00:00Z' }
    const noAuthor = { id: 'comment:4', author: '', name: 'Robin', body: 'No author', created: '2026-12-19T09:00:00Z' }
    const noName = { id: 'comment:5', author: 'Robin', body: 'No name', created: '2026-12-19T09:00:00Z' }
    const othersFile = { id: 'comment:6', author: 'Kai', name: 'Kai', body: "Kai's", created: '2026-12-19T09:00:00Z' }
    const principalNamedRobin = { id: 'comment:7', author: 'user:bo', name: 'Robin', body: "Bo's", created: '2026-12-19T09:00:00Z' }
    const rights = commentRights('user:me', false, 'Robin')
    expect([fromFile, noAuthor, noName].map(rights.canEdit)).toEqual([true, true, true])
    expect([fromFile, noAuthor, noName].map(rights.canDelete)).toEqual([true, true, true])
    expect([othersFile, principalNamedRobin, theirs].map(rights.canEdit)).toEqual([false, false, false])
    expect([othersFile, principalNamedRobin].map(rights.canDelete)).toEqual([false, false])
    expect(rights.canEdit(mine)).toBe(true)
    // Without the person's name no name-only comment is theirs.
    expect(commentRights('user:me', false).canEdit(fromFile)).toBe(false)
    expect(isOwnComment({ author: '', name: undefined }, 'user:me', 'Robin')).toBe(false)
  })
})
