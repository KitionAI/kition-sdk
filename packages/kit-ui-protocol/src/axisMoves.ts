/** Coordinates before this operation in its submitted batch. */
export type AxisMove = { scope: string; axis: 'rows' | 'columns'; at: number; count: number; kind: 'insert' | 'delete' }
export type CellRect = { scope: string; rows: [number, number]; cols: [number, number] }
export type LiveExport = { changes: ArrayBuffer; blobs: ArrayBuffer; axisMoves?: AxisMove[] }

const u32 = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xffffffff

export function isAxisMove(value: unknown): value is AxisMove {
  if (!value || typeof value !== 'object') return false
  const m = value as Partial<AxisMove>
  return typeof m.scope === 'string' && !!m.scope && (m.axis === 'rows' || m.axis === 'columns') &&
    (m.kind === 'insert' || m.kind === 'delete') && u32(m.at) && u32(m.count) && m.count > 0 && u32(m.at + m.count)
}

export function checkAxisMoves(value: unknown): asserts value is AxisMove[] {
  if (!Array.isArray(value)) throw new RangeError('expected a list of live axis moves')
  for (const move of value) {
    if (!isAxisMove(move)) throw new RangeError('invalid live axis move')
  }
}

function interval(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && u32(value[0]) && u32(value[1]) && value[0] <= value[1]
}

export function isCellRect(value: unknown): value is CellRect {
  if (!value || typeof value !== 'object') return false
  const rect = value as Partial<CellRect>
  return typeof rect.scope === 'string' && rect.scope.length > 0 && interval(rect.rows) && interval(rect.cols)
}

/** Moves the occupied endpoints. A null result releases the range. */
export function moveRectangle(rect: CellRect, move: AxisMove): CellRect | null {
  if (!isAxisMove(move)) throw new RangeError('invalid live axis move')
  if (!isCellRect(rect)) throw new RangeError('invalid cell rectangle')
  if (rect.rows[0] === rect.rows[1] || rect.cols[0] === rect.cols[1]) return null
  if (rect.scope !== move.scope) return rect
  const field = move.axis === 'rows' ? 'rows' : 'cols'
  const [start, end] = rect[field]
  const cell = (i: number) => {
    if (i < move.at) return i
    if (move.kind === 'insert') return i + move.count
    return Math.max(i - move.count, move.at - 1)
  }
  const first = Math.max(0, cell(start))
  const limit = cell(end - 1) + 1
  if (!u32(limit)) throw new RangeError('moved rectangle exceeds u32 coordinates')
  return first < limit ? { ...rect, [field]: [first, limit] } : null
}
