// @vitest-environment jsdom
/**
 * `KitEmbed 1.10` (EM34): `commentChanged`, one event for each change to the document's comment
 * threads (a new thread, a reply, an edit, a resolve, a reopen, a delete), found by comparing
 * the threads the `comments` pipeline reads before and after; and the mentions of a comment in
 * `comments` and `commentChanged`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { newObjectId } from '@kition/kdm'
import { mountEmbed } from '../src/mount'
import { memoryDocumentData } from '../src/documentData'
import type { EmbedCommentChange, EmbedCommentThread, EmbedOptions } from '../src/types'
import { commentChanges } from '../src/comments'
import { fakeKit } from './fakeKit'
import { memoryStorage } from './memoryStorage'

const KIT = { id: 'kit.note', url: 'https://kits.example.com/note-ui/' }
const BO = { person: 'u2', name: 'Bo', start: 0, length: 3 }

function setUp(overrides: Partial<EmbedOptions> = {}) {
  const element = document.createElement('div')
  document.body.append(element)
  const kit = fakeKit()
  const options: EmbedOptions = {
    kit: KIT,
    file: { id: 'f1', name: 'Notes.note' },
    storage: { ...memoryStorage({ f1: 'hello' }).storage, documentData: memoryDocumentData() },
    identity: { user: () => ({ id: 'u1', name: 'Ann' }) },
    ...overrides,
  }
  return { kit, editor: mountEmbed(element, options, { mountKit: vi.fn(kit.mountKit) }) }
}

afterEach(() => {
  document.body.innerHTML = ''
})

const comment = (id: string, author: string, body: string, extra: Record<string, unknown> = {}) => ({ id, author, body, created: '2026-12-15T09:00:00Z', ...extra })
const thread = (id: string, comments: ReturnType<typeof comment>[], resolved = false): EmbedCommentThread => ({ id, anchor: { ids: ['n'] }, resolved, comments })

describe('KitEmbed 1.10: commentChanged (EM34)', () => {
  it('names each change between two lists of threads, in the order of the new list, deletions last', () => {
    const before = [
      thread('t1', [comment('c1', 'u1', 'First'), comment('c2', 'u2', 'Old reply')]),
      thread('t2', [comment('c3', 'u1', 'Done?')], true),
      thread('t3', [comment('c4', 'u2', 'Gone soon')]),
    ]
    const after = [
      thread('t1', [comment('c1', 'u1', '@Bo first', { mentions: [BO] }), comment('c5', 'u2', 'New reply')], true),
      thread('t2', [comment('c3', 'u1', 'Done?')], false),
      thread('t4', [comment('c6', 'u2', '@Bo look', { mentions: [BO] }), comment('c7', 'u1', 'And a reply')]),
    ]
    const changes: EmbedCommentChange[] = [
      { kind: 'edited', threadId: 't1', commentId: 'c1', by: 'u1', mentions: [BO] },
      { kind: 'deleted', threadId: 't1', commentId: 'c2' },
      { kind: 'replied', threadId: 't1', commentId: 'c5', by: 'u2' },
      { kind: 'resolved', threadId: 't1' },
      { kind: 'reopened', threadId: 't2' },
      { kind: 'created', threadId: 't4', commentId: 'c6', by: 'u2', mentions: [BO] },
      { kind: 'replied', threadId: 't4', commentId: 'c7', by: 'u1' },
      { kind: 'deleted', threadId: 't3' },
    ]
    expect(commentChanges(before, after)).toEqual(changes)
    expect(commentChanges(after, after)).toEqual([])
    // A change only to the mentions of a comment is an edit; a change of who the page says wrote it is none.
    const renamed = [thread('t2', [comment('c3', 'u1', 'Done?', { user: { id: 'u1', name: 'Ann Lee' } })], true)]
    expect(commentChanges([before[1]], renamed)).toEqual([])
    expect(commentChanges([before[1]], [thread('t2', [comment('c3', 'u1', 'Done?', { mentions: [BO] })], true)])).toEqual([{ kind: 'edited', threadId: 't2', commentId: 'c3', by: 'u1', mentions: [BO] }])
  })

  it('emits a change for each later list, none for the first a listener gets, and comments carry their mentions', async () => {
    const { editor: pending, kit } = setUp()
    const editor = await pending
    await editor.ready()
    const changes: EmbedCommentChange[] = []
    const lists: EmbedCommentThread[][] = []
    editor.on('commentChanged', (change) => changes.push(change))
    editor.on('comments', (threads) => lists.push(threads))
    await vi.waitFor(() => expect(lists).toHaveLength(1))
    kit.last().comment('First')
    await vi.waitFor(() => expect(changes).toHaveLength(1))
    const [{ id: threadId, comments: [{ id: first }] }] = lists[1]
    expect(threadId.startsWith('thread:') && first.startsWith('comment:')).toBe(true)
    expect(changes[0]).toEqual({ kind: 'created', threadId, commentId: first, by: 'u1' })

    const reply = newObjectId()
    kit.last().changeThreads((threads) => threads[0].comments.push({ id: reply, author: 'u2', body: '@Bo here', created: new Date(0).toISOString(), mentions: [BO] }))
    await vi.waitFor(() => expect(changes).toHaveLength(2))
    // Ids in the command form (document-data plan 04 section 2): the KDM object id after `comment:`.
    expect(changes[1]).toEqual({ kind: 'replied', threadId, commentId: `comment:${reply}`, by: 'u2', mentions: [BO] })
    expect(lists.at(-1)![0].comments[1]).toMatchObject({ id: `comment:${reply}`, body: '@Bo here', mentions: [BO] })

    kit.last().changeThreads((threads) => {
      threads[0].resolved = true
    })
    await vi.waitFor(() => expect(changes).toHaveLength(3))
    kit.last().changeThreads((threads) => threads.splice(0, 1))
    await vi.waitFor(() => expect(changes).toHaveLength(4))
    expect(changes.slice(2)).toEqual([{ kind: 'resolved', threadId }, { kind: 'deleted', threadId }])
  })

  it('reads the threads for a commentChanged listener alone, and starts it from the threads as they are when it is added', async () => {
    const { editor: pending, kit } = setUp()
    const editor = await pending
    await editor.ready()
    kit.last().comment('Before anyone listened')
    await new Promise((resolve) => setTimeout(resolve, 250))
    const changes: EmbedCommentChange[] = []
    const stop = editor.on('commentChanged', (change) => changes.push(change))
    // The first list is where it starts: the thread made before is no change.
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(changes).toEqual([])
    kit.last().comment('Second')
    await vi.waitFor(() => expect(changes).toHaveLength(1))
    expect(changes[0]).toMatchObject({ kind: 'created', by: 'u1' })
    // Changes made while nobody listened are not told to a listener added later.
    stop()
    kit.last().comment('Third, unheard')
    await new Promise((resolve) => setTimeout(resolve, 250))
    const later: EmbedCommentChange[] = []
    editor.on('commentChanged', (change) => later.push(change))
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(later).toEqual([])
    kit.last().changeThreads((threads) => {
      threads[0].resolved = true
    })
    await vi.waitFor(() => expect(later).toHaveLength(1))
    expect(later[0]).toMatchObject({ kind: 'resolved' })
    expect(changes).toHaveLength(1)
  })
})
