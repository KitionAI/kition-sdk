import { KitRpcError, personColor, type KitLease, type KitPeerPresenceInput } from '@kition/kit-host'
import { leaseAllowed, type KitDocumentInit, type LeaseOptions } from '@kition/kit-ui-protocol'

const SELF = 'dev-person'

/** The other sessions a development page plays. Resolve each person's color once on the host. */
export class DevCollaboration {
  private colors = new Map([[SELF, personColor(SELF)]])
  peers: KitPeerPresenceInput[] = []
  leases: KitLease[] = []

  replace(peers: KitPeerPresenceInput[], leases: KitLease[]) {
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
    const mine = new Map<string, KitLease>()
    const list = () => [...this.leases, ...mine.values()]
    return {
      list,
      acquire: ({ scope, permission }: { scope: string } & LeaseOptions) => {
        if (!leaseAllowed(access, permission)) throw new KitRpcError(-32000, 'The document is read-only', { reason: 'read-only' })
        const held = this.leases.find(l => !l.holder.self && (scope === l.scope || scope === '*' || l.scope === '*'))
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
