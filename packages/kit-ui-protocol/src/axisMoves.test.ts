import { expect, it } from 'vitest'
import { checkAxisMoves, moveRectangle, type AxisMove, type CellRect } from './index'

it('moves the first and last occupied cell on the requested sheet and axis', () => {
  const rect: CellRect = { scope: 'sheet-a', rows: [2, 6], cols: [1, 3] }
  const move = (at: number, count: number, kind: AxisMove['kind'], extra: Partial<AxisMove> = {}) =>
    moveRectangle(rect, { scope: rect.scope, axis: 'rows', at, count, kind, ...extra })
  expect(move(6, 3, 'insert')).toEqual(rect)
  expect(move(2, 3, 'insert')?.rows).toEqual([5, 9])
  expect(move(4, 3, 'insert')?.rows).toEqual([2, 9])
  expect(move(0, 2, 'delete')?.rows).toEqual([0, 4])
  expect(move(3, 2, 'delete')?.rows).toEqual([2, 4])
  expect(move(1, 3, 'delete')?.rows).toEqual([0, 3])
  expect(move(4, 8, 'delete')?.rows).toEqual([2, 4])
  expect(move(0, 6, 'delete')).toBeNull()
  expect(move(1, 6, 'delete')?.rows).toEqual([0, 1])
  expect(move(1, 3, 'insert', { axis: 'columns' })).toEqual({ ...rect, cols: [4, 6] })
  expect(move(0, 6, 'delete', { scope: 'sheet-b' })).toEqual(rect)
  expect(() => move(0, 0, 'insert')).toThrow()
  expect(() => move(0, 0xffffffff, 'insert')).toThrow()
  expect(rect.rows).toEqual([2, 6])
})

it('releases an empty axis and rejects malformed coordinates and sparse move lists', () => {
  const rect: CellRect = { scope: 'a', rows: [2, 5], cols: [1, 2] }
  const move: AxisMove = { scope: 'a', axis: 'columns', kind: 'delete', at: 1, count: 1 }
  expect(moveRectangle(rect, move)).toEqual({ ...rect, cols: [0, 1] })
  expect(moveRectangle({ ...rect, rows: [2, 2] }, move)).toBeNull()
  expect(() => moveRectangle({ ...rect, cols: [2, 1] }, move)).toThrow()
  expect(() => moveRectangle(rect, { ...move, at: 0.5 })).toThrow()
  expect(() => checkAxisMoves(Array(1))).toThrow()
})
