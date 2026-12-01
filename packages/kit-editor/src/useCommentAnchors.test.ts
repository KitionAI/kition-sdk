import { describe, expect, it } from 'vitest'
import type { CommentAnchor, CommentThread } from '@kition/kdm'
import { commentMarkers } from './useCommentAnchors'

const threads: CommentThread[] = [
  {
    id: 't1',
    anchor: { ids: ['shape-1'] },
    resolved: false,
    comments: [
      { id: 'c1', author: 'u:alice', name: 'Alice', body: 'Make it bigger?', created: '2026-10-19T10:00:00Z' },
      { id: 'c2', author: 'u:bob', name: 'Bob', body: 'Agreed.', created: '2026-10-19T10:05:00Z' },
    ],
  },
  { id: 't2', anchor: { ids: ['gone'] }, resolved: true, comments: [{ id: 'c3', author: 'u:bob', name: 'Bob', body: 'Done', created: '2026-10-19T11:00:00Z' }] },
]

describe('commentMarkers', () => {
  it('places open threads whose anchor is shown, and marks the active one', () => {
    const locate = (anchor: CommentAnchor) => (anchor.ids?.[0] === 'gone' ? null : { x: 1, y: 2, width: 3, height: 4 })
    expect(commentMarkers({ threads, locate, activeThread: 't1' })).toEqual([
      { thread: 't1', anchor: { ids: ['shape-1'] }, rect: { x: 1, y: 2, width: 3, height: 4 }, resolved: false, count: 2, active: true },
    ])
    // Resolved threads only when asked; one whose anchor is gone never.
    expect(commentMarkers({ threads, locate, showResolved: true })).toHaveLength(1)
    expect(commentMarkers({ threads, locate: () => ({ x: 0, y: 0, width: 0, height: 0 }), showResolved: true }).map((marker) => marker.thread)).toEqual(['t1', 't2'])
  })
})
