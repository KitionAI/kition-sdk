import { KitRpcError, personColor, type KitConnection, type KitLease, type KitPeerPresenceInput } from '@kition/kit-host'
import { checkAxisMoves, isArrayBuffer, isCellRect, leaseAllowed, moveRectangle, type AxisMove, type CellRect, type KitDocumentInit, type LeaseOptions, type LiveExport } from '@kition/kit-ui-protocol'

const SELF = 'dev-person'

/** Give each tab a session id when simulating several tabs owned by one principal. */
export type DevPeerLease = KitLease & { sessionId?: string }

/** The development grid fixture spells its range lease as JSON. Other scopes stay opaque. */
function gridRange(scope: string): CellRect | null {
  if (!scope.startsWith('{')) return null
  let value
  try { value = JSON.parse(scope) } catch { return null }
  if (value?.type !== 'range') return null
  const rect = { scope: value.sheet, rows: value.rows, cols: value.cols }
  return isCellRect(rect) ? rect : null
}

function intersects(a: string, b: string) {
  if (a === b || a === '*' || b === '*') return true
  const left = gridRange(a), right = gridRange(b)
  return !!left && !!right && left.scope === right.scope &&
    left.rows[0] < right.rows[1] && right.rows[0] < left.rows[1] && left.cols[0] < right.cols[1] && right.cols[0] < left.cols[1]
}

function moveLease(lease: DevPeerLease, moves: AxisMove[]): DevPeerLease[] {
  const original = gridRange(lease.scope)
  if (!original) return [lease]
  let rect = original
  for (const m of moves) {
    const next = moveRectangle(rect, m)
    if (!next) return []
    rect = next
  }
  if (rect.rows[0] === original.rows[0] && rect.rows[1] === original.rows[1] &&
      rect.cols[0] === original.cols[0] && rect.cols[1] === original.cols[1]) return [lease]
  const scope = JSON.stringify({ ...JSON.parse(lease.scope), rows: rect.rows, cols: rect.cols })
  return [{ ...lease, scope }]
}

function sameMoves(a: AxisMove[], b: AxisMove[]) {
  return a.length === b.length && a.every((m, i) => {
    const other = b[i]!
    return m.scope === other.scope && m.axis === other.axis && m.at === other.at && m.count === other.count && m.kind === other.kind
  })
}

const sameBytes = (a: ArrayBuffer, b: ArrayBuffer) => {
  const right = new Uint8Array(b)
  return a.byteLength === b.byteLength && new Uint8Array(a).every((byte, i) => byte === right[i])
}

/** The other sessions a development page plays. Resolve each person's color once on the host. */
export class DevCollaboration {
  private colors = new Map([[SELF, personColor(SELF)]])
  peers: KitPeerPresenceInput[] = []
  leases: DevPeerLease[] = []

  replace(peers: KitPeerPresenceInput[], leases: DevPeerLease[]) {
    const people = [...peers.map(p => [p.principal, p.color] as const), ...leases.map(l => [l.holder.principalId, l.holder.color] as const)]
    const present = new Set([SELF, ...people.map(([id]) => id)])
    for (const id of this.colors.keys()) if (!present.has(id)) this.colors.delete(id)
    for (const [id, color] of people) if (color) this.colors.set(id, color)
    for (const [id] of people) this.colors.set(id, personColor(id, this.colors))
    this.peers = peers.map(p => ({ ...p, color: this.colors.get(p.principal)! }))
    this.leases = leases.map(l => ({ ...l, holder: { ...l.holder, color: this.colors.get(l.holder.principalId)! } }))
  }

  /** Leases taken through this editor end when its connection does. */
  session(access: Pick<KitDocumentInit, 'readOnly' | 'comments'>, changed: (list: KitLease[]) => void) {
    let mine = new Map<string, KitLease>()
    const log: { author: string | null; batch: LiveExport }[] = []
    let delivered = 0
    let delivery = Promise.resolve()
    const list = () => [...this.leases, ...mine.values()]
    return {
      list,
      /** Commit the bytes and lock table together, then deliver in log order. */
      submitLive: async (live: NonNullable<KitConnection['live']>, after: number, author: string | null, batch: LiveExport) => {
        if (author === null && !leaseAllowed(access, 'comment')) throw new Error('the editor is read-only')
        if (!Number.isSafeInteger(after) || after < 0 || !isArrayBuffer(batch.changes) || !batch.changes.byteLength || !isArrayBuffer(batch.blobs)) {
          throw new Error('invalid live submission')
        }
        if (batch.axisMoves !== undefined) checkAxisMoves(batch.axisMoves)
        const submitted = structuredClone(batch)
        const seq = after + 1
        const sent = delivery.then(async () => {
          const moves = submitted.axisMoves ?? []
          const previous = log[after]
          if (after === log.length) {
            const peers = this.leases.flatMap(l => author === (l.sessionId ?? l.holder.principalId) ? [l] : moveLease(l, moves))
            const held = author === null ? [...mine.values()] : [...mine.values()].flatMap(l => moveLease(l, moves))
            log.push({ author, batch: submitted })
            this.leases = peers
            mine = new Map(held.map(l => [l.scope, l]))
          } else if (!previous || previous.author !== author || !sameBytes(previous.batch.changes, submitted.changes) ||
              !sameBytes(previous.batch.blobs, submitted.blobs) || !sameMoves(previous.batch.axisMoves ?? [], moves)) {
            throw new Error('stale live submission')
          }

          // A failed delivery leaves the commit intact. An exact retry delivers the missing entries.
          let moved = false
          while (delivered < seq) {
            const entry = log[delivered]!
            const { changes, blobs, axisMoves } = entry.batch
            if (entry.author === null) await live.accept(delivered + 1, changes)
            else await live.receive(delivered + 1, changes, blobs, axisMoves)
            moved ||= !!axisMoves?.length
            delivered++
          }
          if (moved && delivered === log.length) changed(list())
        })
        delivery = sent.catch(() => {})
        await sent
        return seq
      },
      acquire: ({ scope, permission }: { scope: string } & LeaseOptions) => {
        if (!leaseAllowed(access, permission)) throw new KitRpcError(-32000, 'The document is read-only', { reason: 'read-only' })
        const held = this.leases.find(l => !l.holder.self && intersects(scope, l.scope))
        if (held) throw new KitRpcError(-32000, 'The scope is held', { reason: 'held', lease: held })
        const lease = { scope, holder: { principalId: SELF, name: 'Developer', self: true, color: personColor(SELF, this.colors) } }
        mine.set(scope, lease)
        changed(list())
        return { lease }
      },
      release: ({ scope }: { scope: string }) => {
        if (mine.delete(scope)) changed(list())
      },
    }
  }
}
