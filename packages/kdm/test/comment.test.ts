import { describe, expect, it } from 'vitest'
import { COMMENT_MENTIONS_DEF, COMMENT_THREAD_TYPE_DEF, COMMENT_THREAD_TYPE_DESCRIBED_DEF, COMMENT_TYPE_DEF, commentMentions, commentThreads, isCommentType, parseSchema, KdmState, undescribed } from '../src/index'
import { bytes } from './fixtures'

const schema = () =>
  parseSchema({
    kdm: 1,
    kit: 'kit.test',
    schemaVersion: 1,
    root: 'Doc',
    types: { Doc: { fields: { body: { kind: 'text' } } }, CommentThread: COMMENT_THREAD_TYPE_DEF, Comment: COMMENT_TYPE_DEF },
  })

const DOC = '0193a5c4-0000-7000-8000-000000000006'
const THREAD = '0193a5c4-0000-7000-8000-0000000000e1'
const OLDER = '0193a5c4-0000-7000-8000-0000000000e0'
const [FIRST, SECOND, GONE] = ['0193a5c4-0000-7000-8000-0000000000f1', '0193a5c4-0000-7000-8000-0000000000f2', '0193a5c4-0000-7000-8000-0000000000f3']

const content = (objects: string[]) => bytes(`{"kdm":1,"kit":"kit.test","docId":"${DOC}","schemaVersion":1,"objects":{\n${objects.join(',\n')}\n}}\n`)

describe('comments', () => {
  it('shares the Rust raw batch contract for comments and threads', async () => {
    const { readFileSync } = await import('node:fs')
    const rust = readFileSync(new URL('../../../crates/kition-kdm/src/comment.rs', import.meta.url), 'utf8')
    for (const [name, definition] of [['COMMENT_THREAD_TYPE_JSON', COMMENT_THREAD_TYPE_DEF], ['COMMENT_TYPE_JSON', COMMENT_TYPE_DEF]] as const) {
      const source = rust.match(new RegExp(`${name}: &str =\\s*r#"([^]*?)"#;`))
      expect(source, name).not.toBeNull()
      expect(JSON.parse(source![1])).toEqual(definition)
      expect(definition).toMatchObject({ batchOps: { '*': { direct: true } } })
    }
  })

  it('shares the Rust described thread type, which differs only in its anchor\'s type (M31)', async () => {
    const { readFileSync } = await import('node:fs')
    const rust = readFileSync(new URL('../../../crates/kition-kdm/src/comment.rs', import.meta.url), 'utf8')
    const source = rust.match(/COMMENT_THREAD_TYPE_DESCRIBED_JSON: &str =\s*r#"([^]*?)"#;/)
    expect(source).not.toBeNull()
    expect(JSON.parse(source![1])).toEqual(COMMENT_THREAD_TYPE_DESCRIBED_DEF)
    expect({ ...COMMENT_THREAD_TYPE_DESCRIBED_DEF, fields: { ...COMMENT_THREAD_TYPE_DESCRIBED_DEF.fields, anchor: { kind: 'json' } } }).toEqual(COMMENT_THREAD_TYPE_DEF)
    const described = parseSchema({ kdm: 1, kit: 'kit.test', schemaVersion: 1, root: 'Doc', types: { Doc: { fields: { body: { kind: 'text' } } }, CommentThread: COMMENT_THREAD_TYPE_DESCRIBED_DEF, Comment: COMMENT_TYPE_DEF } })
    expect(undescribed(described)).toEqual([])
    expect(undescribed(schema())).toEqual(['CommentThread.anchor'])
  })

  it('reads threads oldest first, with their live comments in order', () => {
    const anchor = { ids: ['root'], field: 'body', range: { start: 2, end: 5 }, quote: 'llo', page: 'p1', label: 'Page 1' }
    const doc = KdmState.load(
      schema(),
      content([
        `"${OLDER}":{"$type":"CommentThread","anchor":{"page":"p2","point":{"x":10,"y":20}},"comments":["${GONE}"]}`,
        `"${THREAD}":{"$type":"CommentThread","anchor":${JSON.stringify(anchor)},"comments":["${FIRST}","${SECOND}"],"resolved":true}`,
        `"${FIRST}":{"$type":"Comment","author":"alice","body":"Is this right?","created":"2026-10-19T10:00:00Z","name":"ALICE"}`,
        `"${SECOND}":{"$type":"Comment","author":"bob","body":"Yes.","created":"2026-10-19T10:01:00Z"}`,
        `"${GONE}":{"$type":"Comment","author":"carol","body":"Early","created":"2026-10-18T09:00:00Z"}`,
      ]),
    )
    expect(commentThreads(doc)).toEqual([
      { id: OLDER, anchor: { page: 'p2', point: { x: 10, y: 20 } }, resolved: false, comments: [{ id: GONE, author: 'carol', body: 'Early', created: '2026-10-18T09:00:00Z' }] },
      {
        id: THREAD,
        anchor,
        resolved: true,
        comments: [
          { id: FIRST, author: 'alice', name: 'ALICE', body: 'Is this right?', created: '2026-10-19T10:00:00Z' },
          { id: SECOND, author: 'bob', body: 'Yes.', created: '2026-10-19T10:01:00Z' },
        ],
      },
    ])
  })

  it('leaves out a thread that holds no comment: it is gone with its last one', () => {
    const doc = KdmState.load(
      schema(),
      content([
        `"${OLDER}":{"$type":"CommentThread","anchor":{"ids":["root"]}}`,
        `"${THREAD}":{"$type":"CommentThread","anchor":{"ids":["root"]},"comments":["${FIRST}"]}`,
        `"${FIRST}":{"$type":"Comment","author":"alice","body":"Is this right?"}`,
      ]),
    )
    expect(commentThreads(doc)).toEqual([
      { id: THREAD, anchor: { ids: ['root'] }, resolved: false, comments: [{ id: FIRST, author: 'alice', body: 'Is this right?' }] },
    ])
  })

  it('reads a comment whose time is not known without `created`, its thread first', () => {
    const doc = KdmState.load(
      schema(),
      content([
        `"${OLDER}":{"$type":"CommentThread","anchor":{"page":"p2"},"comments":["${GONE}"]}`,
        `"${THREAD}":{"$type":"CommentThread","anchor":{"page":"p1"},"comments":["${FIRST}"]}`,
        `"${FIRST}":{"$type":"Comment","author":"alice","body":"From the file"}`,
        `"${GONE}":{"$type":"Comment","author":"carol","body":"Dated","created":"2026-10-18T09:00:00Z"}`,
      ]),
    )
    expect(commentThreads(doc)).toEqual([
      { id: THREAD, anchor: { page: 'p1' }, resolved: false, comments: [{ id: FIRST, author: 'alice', body: 'From the file' }] },
      { id: OLDER, anchor: { page: 'p2' }, resolved: false, comments: [{ id: GONE, author: 'carol', body: 'Dated', created: '2026-10-18T09:00:00Z' }] },
    ])
  })

  it('reads an anchor that names neither objects nor a page as none (CM-C3)', () => {
    const doc = KdmState.load(
      schema(),
      content([`"${OLDER}":{"$type":"CommentThread","anchor":{"object":"root"},"comments":["${FIRST}"]}`, `"${FIRST}":{"$type":"Comment","author":"alice","body":"Here"}`]),
    )
    expect(commentThreads(doc)).toEqual([{ id: OLDER, anchor: null, resolved: false, comments: [{ id: FIRST, author: 'alice', body: 'Here' }] }])
  })

  it('has none without the comment types, and names its types', () => {
    const plain = KdmState.load(parseSchema({ kdm: 1, kit: 'kit.test', schemaVersion: 1, root: 'Doc', types: { Doc: { fields: {} } } }), content([`"${OLDER}":{"$type":"Doc"}`]))
    expect(commentThreads(plain)).toEqual([])
    expect(isCommentType('Comment') && isCommentType('CommentThread') && !isCommentType('Doc')).toBe(true)
  })
  it('shares the Rust mentions field, and reads a comment\'s mentions in order where the schema declares them (M23, CM-C11)', async () => {
    const { readFileSync } = await import('node:fs')
    const rust = readFileSync(new URL('../../../crates/kition-kdm/src/comment.rs', import.meta.url), 'utf8')
    const source = rust.match(/COMMENT_MENTIONS_FIELD_JSON: &str =\s*r#"([^]*?)"#;/)
    expect(source).not.toBeNull()
    expect(JSON.parse(source![1])).toEqual(COMMENT_MENTIONS_DEF)
    const mentioning = parseSchema({
      kdm: 1,
      kit: 'kit.test',
      schemaVersion: 1,
      root: 'Doc',
      types: { Doc: { fields: { body: { kind: 'text' } } }, CommentThread: COMMENT_THREAD_TYPE_DESCRIBED_DEF, Comment: { ...COMMENT_TYPE_DEF, fields: { ...COMMENT_TYPE_DEF.fields, mentions: COMMENT_MENTIONS_DEF } } },
    })
    expect(undescribed(mentioning)).toEqual([])
    const mentions = [{ length: 4, name: 'Ann', person: 'u:ann', start: 8 }, { length: 3, name: 'Bo', person: 'u:bo', start: 0 }]
    const doc = KdmState.load(
      mentioning,
      content([
        `"${THREAD}":{"$type":"CommentThread","anchor":{"page":"p1"},"comments":["${FIRST}","${SECOND}"]}`,
        `"${FIRST}":{"$type":"Comment","author":"alice","body":"@Bo and @Ann","mentions":${JSON.stringify(mentions)}}`,
        `"${SECOND}":{"$type":"Comment","author":"bob","body":"Thanks"}`,
      ]),
    )
    expect(commentThreads(doc)[0].comments).toEqual([
      { id: FIRST, author: 'alice', body: '@Bo and @Ann', mentions: [{ person: 'u:bo', name: 'Bo', start: 0, length: 3 }, { person: 'u:ann', name: 'Ann', start: 8, length: 4 }] },
      { id: SECOND, author: 'bob', body: 'Thanks' },
    ])
    expect(commentMentions([{ person: 'u:a', name: 'A', start: 0, length: 0 }, { person: 'u:b', name: 'B', start: -1, length: 2 }, 'x', { person: 'u:c', name: 'C', start: 1, length: 2, extra: true }])).toEqual([{ person: 'u:c', name: 'C', start: 1, length: 2 }])
    expect(commentMentions(null)).toEqual([])
  })
})
