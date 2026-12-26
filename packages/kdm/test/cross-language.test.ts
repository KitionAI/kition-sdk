/**
 * Rust writes, TypeScript reads (plan 2026-11-24, sections 4 and 9.2): the content fixtures and
 * the change-list fixture under `crates/kition-kdm/tests/fixtures/content/`, which
 * `crates/kition-kdm/tests/cross_language.rs` and `tests/content.rs` check are what the Rust KDM
 * writes, read here to the same canonical state.
 */
import { describe, expect, it } from 'vitest'
import { canonicalText, KdmState, Version } from '../src/index'
import { bytes, contentFixture, contentSchema, contentText, reasonOf } from './fixtures'

/** A state fixture in canonical text, as the Rust `state_json().to_string()` writes it. */
const stateText = (name: string) => canonicalText(JSON.parse(contentText(name)))

const START = 'changes-start.content.json'
const start = () => KdmState.load(contentSchema(), contentFixture(START))

/** The change-list fixture as JSON, to vary for the refusals. */
const changeList = () => JSON.parse(contentText('changes.json'))
const encode = (value: unknown) => bytes(JSON.stringify(value))

describe('content the Rust KDM writes', () => {
  for (const name of ['empty', 'board', 'numbers', 'keys', 'snapshot']) {
    it(`reads ${name} to its canonical state`, () => {
      const kdmState = KdmState.load(contentSchema(), contentFixture(`${name}.content.json`))
      expect(kdmState.stateText()).toBe(stateText(`${name}.state.json`))
    })
  }

  it('reads a snapshot with its version, and content with none', () => {
    const snapshot = KdmState.load(contentSchema(), contentFixture('snapshot.content.json'))
    expect(snapshot.version().lineage).toBe('0193a5c4-0000-7000-8000-0000000000ff')
    expect(snapshot.version().seq).toBe(42)
    expect(KdmState.load(contentSchema(), contentFixture('empty.content.json')).version().equals(Version.empty())).toBe(true)
  })

  it('reads text positions as UTF-16 where it answers them', () => {
    const kdmState = KdmState.load(contentSchema(), contentFixture('keys.content.json'))
    expect(kdmState.textDelta('Z9', 'body')).toEqual([{ insert: '😀 ' }, { insert: 'bold 𝄞', attributes: { bold: true } }])
    expect(kdmState.textLength('Z9', 'body')).toBe('😀 bold 𝄞'.length)
    expect(kdmState.mapEntries('a0', 'vars').map(([key]) => key)).toEqual(['B', '_', 'a', 'é', 'ｚ', '😀'])
  })
})

describe('changes the Rust KDM exports', () => {
  it('start from the snapshot the Rust test starts from', () => {
    expect(start().stateText()).toBe(stateText('changes-start.state.json'))
  })

  it('apply every kind of operation to the state Rust reaches', () => {
    const kdmState = start()
    expect(kdmState.importChanges(contentFixture('changes.json'))).toEqual([
      '0193a5c4-0000-7000-8000-0000000000a1',
      '0193a5c4-0000-7000-8000-0000000000b1',
      '0193a5c4-0000-7000-8000-0000000000b2',
      '0193a5c4-0000-7000-8000-0000000000c1',
    ])
    expect(kdmState.stateText()).toBe(stateText('changes.state.json'))
    expect(kdmState.version().seq).toBe(10)
    // The deleted node is gone from the tree, and the reads agree with the state.
    const board = '0193a5c4-0000-7000-8000-0000000000a1'
    expect(kdmState.tree(board, 'outline').map((entry) => [entry.object, entry.parent?.id ?? null])).toEqual([['0193a5c4-0000-7000-8000-0000000000b1', null]])
    expect(kdmState.exists('0193a5c4-0000-7000-8000-0000000000c1')).toBe(false)
    expect(kdmState.text('0193a5c4-0000-7000-8000-0000000000b1', 'body')).toBe('😀there!')
    expect(kdmState.text(board, 'notes')).toBe('abc')
  })

  it('skip the changes a KDM state has, so importing twice is harmless', () => {
    const kdmState = start()
    kdmState.importChanges(contentFixture('changes.json'))
    expect(kdmState.importChanges(contentFixture('changes.json'))).toEqual([])
    expect(kdmState.stateText()).toBe(stateText('changes.state.json'))
  })

  it('apply in parts, each following the last', () => {
    const kdmState = start()
    const list = changeList()
    const first = { ...list, changes: list.changes.slice(0, 1) }
    const rest = { ...list, after: { seq: 8, actor: '0000000000000007' }, changes: list.changes.slice(1) }
    kdmState.importChanges(encode(first))
    expect(kdmState.version().seq).toBe(8)
    kdmState.importChanges(encode(rest))
    expect(kdmState.stateText()).toBe(stateText('changes.state.json'))
  })

  it('are refused, changing nothing, when they follow a version the KDM state has not reached', () => {
    const kdmState = start()
    const list = changeList()
    const ahead = { ...list, after: { seq: 8, actor: null }, changes: list.changes.slice(1) }
    expect(reasonOf(() => kdmState.importChanges(encode(ahead)))).toBe('stale')
    const gap = { ...list, changes: list.changes.slice(1) }
    expect(reasonOf(() => kdmState.importChanges(encode(gap)))).toBe('stale')
    expect(kdmState.stateText()).toBe(stateText('changes-start.state.json'))
    expect(kdmState.version().seq).toBe(7)
  })

  it('are refused whole, changing nothing, when a precondition fails part way', () => {
    const kdmState = start()
    const list = changeList()
    // The last change removes an item that is not the one at its index.
    list.changes[2].ops[1].item = '0193a5c4-0000-7000-8000-0000000000b2'
    expect(() => kdmState.importChanges(encode(list))).toThrow(/^stale: item 1 of .* is `0193a5c4-0000-7000-8000-0000000000c1`, not the one named$/)
    expect(kdmState.stateText()).toBe(stateText('changes-start.state.json'))
    expect(kdmState.version().seq).toBe(7)
    // The same KDM state then takes the changes as they are.
    kdmState.importChanges(contentFixture('changes.json'))
    expect(kdmState.stateText()).toBe(stateText('changes.state.json'))
  })

  it('are refused whole with a node moved in a tree that is emptied after: the nodes are in the order they were', () => {
    const DOC = '0193a5c4-0000-7000-8000-000000000001'
    const LINE = '0193a5c4-0000-7000-8000-0000000000ff'
    const board = '0193a5c4-0000-7000-8000-0000000000a1'
    const [a, b, child] = ['b1', 'b2', 'b3'].map((end) => `0193a5c4-0000-7000-8000-0000000000${end}`)
    const lines = [`"${board}":{"$type":"Board","outline":[[0,"${a}"],[1,"${child}"],[0,"${b}"]]}`, ...[a, b, child].map((page) => `"${page}":{"$type":"Page","name":"p"}`)]
    const kdmState = KdmState.load(contentSchema(), bytes(`{"kdm":1,"kit":"kit.content","docId":"${DOC}","version":{"lineage":"${LINE}","seq":4},"schemaVersion":2,"objects":{\n${lines.join(',\n')}\n}}\n`))
    const [state, version] = [kdmState.stateText(), kdmState.version()]
    const outline = { id: board, field: 'outline' }
    const moves = [
      { op: 'treeMove', ...outline, node: b, parent: null, index: 0 },
      { op: 'treeMove', ...outline, node: child, parent: b, index: 0 },
    ]
    const empties = [child, a, b].map((node) => ({ op: 'treeDelete', ...outline, node }))
    const list = (ops: unknown[]) => encode({ kdm: 1, docId: DOC, lineage: LINE, after: { seq: 4, actor: null }, changes: [{ ...changeList().changes[0], seq: 5, ops }] })
    expect(reasonOf(() => kdmState.importChanges(list([...moves, ...empties, { op: 'raiseSchema', version: 99 }])))).toBe('newer-schema')
    expect(kdmState.stateText()).toBe(state)
    expect(kdmState.version().equals(version)).toBe(true)
    // The same moves then apply to it.
    kdmState.importChanges(list(moves))
    expect(kdmState.tree(board, 'outline').map((entry) => [entry.object, entry.parent?.id ?? null])).toEqual([[b, null], [child, b], [a, null]])
  })

  it('are refused whole on every precondition the Rust store checks, with its words', () => {
    // [change, operation, what is changed in it, the refusal]
    const cases: Array<[number, number, Record<string, unknown>, RegExp]> = [
      [0, 1, { index: 9 }, /^stale: index 9 is beyond \S+\.pages's 2 items$/],
      [0, 5, { id: '0193a5c4-0000-7000-8000-0000000000ee' }, /^stale: object `0193a5c4-0000-7000-8000-0000000000ee` does not exist$/],
      [0, 4, { parent: '0193a5c4-0000-7000-8000-0000000000ee' }, /^stale: no parent node in \S+\.outline$/],
      [1, 0, { index: 9 }, /^stale: index 9 is beyond \S+\.body's 8 characters$/],
      [1, 2, { count: 10 }, /^stale: 1\+10 is beyond \S+\.body's 10 characters$/],
      [1, 3, { end: 9 }, /^stale: 0\.\.9 is not within \S+\.body's 7 characters$/],
      [2, 0, { to: 3 }, /^stale: index 3 is beyond \S+\.pages's 3 items$/],
      [2, 2, { parent: '0193a5c4-0000-7000-8000-0000000000c1' }, /^moving that node would create a cycle$/],
      [2, 2, { op: 'treeDelete', node: '0193a5c4-0000-7000-8000-0000000000b1' }, /^stale: `0193a5c4-0000-7000-8000-0000000000b1` has children in \S+\.outline$/],
    ]
    for (const [change, op, patch, message] of cases) {
      const kdmState = start()
      const list = changeList()
      Object.assign(list.changes[change].ops[op], patch)
      expect(() => kdmState.importChanges(encode(list)), message.source).toThrow(message)
      expect(kdmState.stateText()).toBe(stateText('changes-start.state.json'))
    }
  })

  it('are refused when they belong to another document or another line', () => {
    const kdmState = start()
    expect(reasonOf(() => kdmState.importChanges(encode({ ...changeList(), docId: '0193a5c4-0000-7000-8000-000000000009' })))).toBe('wrong-document')
    expect(reasonOf(() => kdmState.importChanges(encode({ ...changeList(), lineage: '0193a5c4-0000-7000-8000-0000000000aa' })))).toBe('stale')
    expect(reasonOf(() => kdmState.importChanges(encode({ ...changeList(), changes: [{ ...changeList().changes[0], actor: 'ffffffffffffffff' }] })))).toBe('encoding')
    expect(reasonOf(() => kdmState.importChanges(encode({ ...changeList(), changes: [{ ...changeList().changes[0], ops: [{ op: 'paint' }] }] })))).toBe('encoding')
    expect(kdmState.stateText()).toBe(stateText('changes-start.state.json'))
  })

  it('are refused after a change of the same number that went another way', () => {
    const kdmState = start()
    kdmState.importChanges(contentFixture('changes.json'))
    const other = changeList()
    other.changes[2].actor = '0000000000000008'
    expect(reasonOf(() => kdmState.importChanges(encode(other)))).toBe('stale')
  })

  it('are refused on content, which continues no line, until a snapshot comes', () => {
    const kdmState = KdmState.load(contentSchema(), bytes(contentText(START).replace(/"version":\{[^}]*\},/, '')))
    expect(kdmState.version().isEmpty()).toBe(true)
    expect(reasonOf(() => kdmState.importChanges(contentFixture('changes.json')))).toBe('stale')
    expect(kdmState.importChanges(contentFixture(START))).toEqual([])
    expect(kdmState.version().seq).toBe(7)
    kdmState.importChanges(contentFixture('changes.json'))
    expect(kdmState.stateText()).toBe(stateText('changes.state.json'))
  })
})
