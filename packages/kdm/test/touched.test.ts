/**
 * ChangeAudit reads which objects a change list touches, with their types, from the KDM formats
 * alone. The change lists here are in the form the Rust KDM exports (`changes.json` of
 * `crates/kition-kdm/tests/fixtures/content/` is one it checks).
 */
import { describe, expect, it } from 'vitest'
import { ChangeAudit, touchesOnlyComments } from '../src/index'
import { bytes, reasonOf } from './fixtures'

const DOC = '0193a5c4-0000-7000-8000-000000000005'
const LINE = '0193a5c4-0000-7000-8000-0000000000fd'
const ROOT = '0193a5c4-0000-7000-8000-0000000000d1'
const THREAD = '0193a5c4-0000-7000-8000-0000000000e1'
const FIRST = '0193a5c4-0000-7000-8000-0000000000e2'
const SECOND = '0193a5c4-0000-7000-8000-0000000000e3'

const snapshot = (seq = 1) =>
  bytes(`{"kdm":1,"kit":"kit.test","docId":"${DOC}","version":{"lineage":"${LINE}","seq":${seq}},"schemaVersion":1,"objects":{
"${ROOT}":{"$type":"Doc","body":"Hello"}
}}
`)

const person = ['person', 'alice', null, 1]
const comment = (id: string, body: string) => [
  { op: 'create', id, object: { $type: 'Comment', author: 'alice', created: '2026-10-19T10:00:00Z' } },
  { op: 'textInsert', id, field: 'body', index: 0, text: body, marks: {} },
]

/** A change list of these changes (each a list of operations), the first following `after`. */
function changes(after: number, ...ops: unknown[][]) {
  return bytes(
    JSON.stringify({
      kdm: 1,
      docId: DOC,
      lineage: LINE,
      after: { seq: after, actor: null },
      changes: ops.map((list, index) => ({ seq: after + index + 1, actor: '0000000000000002', origin: person, ops: list })),
    }),
  )
}

const addThread = [
  { op: 'create', id: THREAD, object: { $type: 'CommentThread', anchor: { object: ROOT, field: 'body' }, resolved: false } },
  ...comment(FIRST, 'Why?'),
  { op: 'listInsert', id: THREAD, field: 'comments', index: 0, item: FIRST },
]

describe('ChangeAudit', () => {
  it('sees a thread, a reply, a resolve, and a delete as comments only', () => {
    const audit = ChangeAudit.load(snapshot())
    const added = audit.touched(changes(1, addThread))
    expect(touchesOnlyComments(added)).toBe(true)
    expect([...added.objects.values()].sort()).toEqual(['Comment', 'CommentThread'])
    expect(audit.version().seq).toBe(2)
    expect(touchesOnlyComments(audit.touched(changes(2, [...comment(SECOND, 'Because.'), { op: 'listInsert', id: THREAD, field: 'comments', index: 1, item: SECOND }])))).toBe(true)
    expect(touchesOnlyComments(audit.touched(changes(3, [{ op: 'set', id: THREAD, field: 'resolved', value: true, was: false }])))).toBe(true)
    // A deleted object's type is read from the operation's `was`.
    const deleted = audit.touched(
      changes(4, [
        { op: 'listRemove', id: THREAD, field: 'comments', index: 0, item: FIRST },
        { op: 'delete', id: FIRST, was: { $type: 'Comment', author: 'alice', body: 'Why?', created: '2026-10-19T10:00:00Z' } },
      ]),
    )
    expect(deleted.objects.get(FIRST)).toBe('Comment')
    expect(touchesOnlyComments(deleted)).toBe(true)
  })

  it('sees an edit of the content beside a comment', () => {
    const audit = ChangeAudit.load(snapshot())
    const touched = audit.touched(changes(1, [...addThread, { op: 'textInsert', id: ROOT, field: 'body', index: 5, text: '!', marks: {} }]))
    expect(touchesOnlyComments(touched)).toBe(false)
    expect(touched.objects.get(ROOT)).toBe('Doc')
  })

  it('sees a change outside the objects, and an object it does not know', () => {
    const audit = ChangeAudit.load(snapshot())
    const raised = audit.touched(changes(1, [{ op: 'raiseSchema', version: 2, was: 1 }]))
    expect(raised.outside).toBe(true)
    expect(touchesOnlyComments(raised)).toBe(false)
    const unknown = audit.touched(changes(2, [{ op: 'set', id: '0193a5c4-0000-7000-8000-0000000000ee', field: 'x', value: 1, was: null }]))
    expect(unknown.objects.get('0193a5c4-0000-7000-8000-0000000000ee')).toBeNull()
    expect(touchesOnlyComments(unknown)).toBe(false)
  })

  it('follows changes it does not judge, and skips the changes it has', () => {
    const audit = ChangeAudit.load(snapshot())
    audit.follow(changes(1, [{ op: 'textInsert', id: ROOT, field: 'body', index: 0, text: '> ', marks: {} }]))
    expect(audit.version().seq).toBe(2)
    const again = audit.touched(changes(1, [{ op: 'textInsert', id: ROOT, field: 'body', index: 0, text: '> ', marks: {} }], addThread))
    expect(touchesOnlyComments(again)).toBe(true)
    expect(again.objects.has(ROOT)).toBe(false)
  })

  it('takes a snapshot as a change of the whole document', () => {
    const audit = ChangeAudit.load(snapshot())
    const touched = audit.touched(snapshot(7))
    expect(touched.outside).toBe(true)
    expect(audit.version().seq).toBe(7)
  })

  it('reads the fields a change set, and accepts exactly the objects and fields a kit lists for its comment commands (comments-by-hand-1216 shared-2)', () => {
    const page = '0193a5c4-0000-7000-8000-0000000000d2'
    const note = '0193a5c4-0000-7000-8000-0000000000d3'
    const pdf = bytes(`{"kdm":1,"kit":"kit.test","docId":"${DOC}","version":{"lineage":"${LINE}","seq":1},"schemaVersion":1,"objects":{
"${ROOT}":{"$type":"Pdf","overlay":{}},
"${page}":{"$type":"Page","label":"1"}
}}
`)
    // A comment that is a page's annotation: the thread, the annotation in the page's list, its bytes in the root's overlay.
    const annotate = [
      ...addThread,
      { op: 'create', id: note, object: { $type: 'Annotation', kind: 'note' }, trees: [] },
      { op: 'listInsert', id: page, field: 'annotations', index: 0, item: note },
      { op: 'mapSet', id: ROOT, field: 'overlay', key: '12', value: { gen: 0 } },
    ]
    const ALSO = { Pdf: ['overlay'], Page: ['annotations'], Annotation: ['body'] }
    const audit = ChangeAudit.load(pdf)
    const touched = audit.touched(changes(1, annotate))
    expect([...touched.made].sort()).toEqual([THREAD, FIRST, note].sort())
    expect(touched.fields.get(page)).toEqual(new Set(['annotations']))
    expect(touched.fields.get(ROOT)).toEqual(new Set(['overlay']))
    expect(touchesOnlyComments(touched)).toBe(false)
    expect(touchesOnlyComments(touched, ALSO)).toBe(true)
    // A field the kit does not list, on a listed type: more than comments.
    expect(touchesOnlyComments(audit.touched(changes(2, [{ op: 'set', id: page, field: 'label', value: '2', was: '1' }])), ALSO)).toBe(false)
    // A listed field of an annotation that stays, and the annotation deleted with its place in the page.
    expect(touchesOnlyComments(audit.touched(changes(3, [{ op: 'textInsert', id: note, field: 'body', index: 0, text: 'Hi', marks: {} }])), ALSO)).toBe(true)
    expect(touchesOnlyComments(audit.touched(changes(4, [{ op: 'set', id: note, field: 'kind', value: 'ink', was: 'note' }])), ALSO)).toBe(false)
    const removed = audit.touched(changes(5, [{ op: 'delete', id: note, was: { $type: 'Annotation', kind: 'note' }, trees: [{ id: page, field: 'annotations', parent: null, index: 0 }] }]))
    expect(removed.fields.get(page)).toEqual(new Set(['annotations']))
    expect(touchesOnlyComments(removed, ALSO)).toBe(true)
    // A type the kit does not list stays refused, made or changed.
    expect(touchesOnlyComments(audit.touched(changes(6, [{ op: 'create', id: '0193a5c4-0000-7000-8000-0000000000d4', object: { $type: 'Link' }, trees: [] }])), ALSO)).toBe(false)
  })

  it('refuses changes that do not follow it, or of another document', () => {
    const audit = ChangeAudit.load(snapshot())
    expect(reasonOf(() => audit.touched(changes(2, addThread)))).toBe('stale')
    expect(reasonOf(() => audit.touched(bytes(JSON.stringify({ ...JSON.parse(new TextDecoder().decode(changes(1, addThread))), docId: '0193a5c4-0000-7000-8000-000000000009' }))))).toBe('wrong-document')
    expect(audit.version().seq).toBe(1)
  })
})
