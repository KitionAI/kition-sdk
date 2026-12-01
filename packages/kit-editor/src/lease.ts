/**
 * Leases for coordinated objects, as a kit's editor uses them (Kit UI protocol section 7b,
 * capability `lease`): before an edit that does not merge meaningfully (painting a layer's
 * pixels, rewriting a whole file), the kit asks the host for a lease on the object's scope; the
 * host takes it from the sync server and keeps it until the kit releases it or closes. The kit
 * hears every lease of the document, so it can show what someone else is editing and refuse to
 * edit it, before anyone has to wait for a refusal.
 *
 * With a host that does not serve `lease`, permitted edits proceed without a lease.
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { colourOf, KitRpcError, LEASE_HELD_REASON, leaseAllowed, parseLease, type KitLease, type KitNotifications, type LeaseOptions, type LeasePermission } from '@kition/kit-ui-protocol'
import type { HostConnection } from './host'
import { useKitEditor } from './editor'

export type { KitLease, LeaseOptions, LeasePermission }

/**
 * What `acquire` answers: granted (`lease` null when nobody is there to coordinate with, which
 * includes a host that is offline: edits made then are allowed, and land as conflict objects if
 * someone else held the lease meanwhile), or refused, with who holds it when another session does.
 */
export type LeaseOutcome = { granted: true; lease: KitLease | null } | { granted: false; reason: 'held' | 'read-only'; holder: KitLease['holder'] | null }

/** A document's leases, seen from its kit. */
export type KitLeases = {
  /** The host serves leases (the document may be co-edited). */
  readonly available: boolean
  /** The document's leases as last heard. */
  list: () => KitLease[]
  subscribe: (listener: () => void) => () => void
  /** The lease another session holds on a scope colliding with `scope`, if any. */
  heldByOther: (scope: string) => KitLease | null
  /** Defaults to an edit lease. A number sets the renewal TTL in milliseconds. */
  acquire: (scope: string | null, options?: number | LeaseOptions) => Promise<LeaseOutcome>
  release: (scope: string) => Promise<void>
}

/** Whether two scopes collide: equal, or either is `*` (the whole document). */
export function scopesCollide(a: string, b: string) {
  return a === b || a === '*' || b === '*'
}

/** The lease in `leases` another session holds on a scope colliding with `scope`, if any. */
export function leaseHeldByOther(leases: readonly KitLease[], scope: string): KitLease | null {
  return leases.find((lease) => !lease.holder.self && scopesCollide(lease.scope, scope)) ?? null
}

const EMPTY: KitLease[] = []
const stores = new WeakMap<HostConnection, KitLeases>()

function validLeases(value: unknown): KitLease[] {
  if (!Array.isArray(value)) return EMPTY
  return value.map(parseLease).filter((lease): lease is KitLease => lease !== null)
}

function mayAcquire(host: HostConnection, permission?: LeasePermission) {
  const document = host.init.document
  return leaseAllowed({ readOnly: host.readOnly || document.readOnly, comments: document.comments }, permission)
}

function make(host: HostConnection): KitLeases {
  const available = host.init.capabilities.includes('lease')
  let leases: KitLease[] = EMPTY
  const listeners = new Set<() => void>()
  const set = (next: KitLease[]) => {
    leases = next.length ? next : EMPTY
    for (const listener of [...listeners]) listener()
  }
  if (available) {
    // A change heard before the first list arrives is newer than that list.
    let heard = false
    host.peer.on('lease/changed', (params) => {
      heard = true
      set(validLeases(params?.leases))
    })
    host.peer.request('host/leases', {}).then(
      (result) => {
        if (!heard) set(validLeases(result?.leases))
      },
      () => undefined,
    )
  }
  return {
    available,
    list: () => leases,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    heldByOther: (scope) => leaseHeldByOther(leases, scope),
    acquire: async (scope, options) => {
      const request = typeof options === 'number' ? { ttl: options } : options
      if (!mayAcquire(host, request?.permission)) return { granted: false, reason: 'read-only', holder: null }
      if (scope === null || !available) return { granted: true, lease: null }
      try {
        const params: { scope: string } & LeaseOptions = { scope }
        if (request?.ttl !== undefined) params.ttl = request.ttl
        if (request?.permission === 'comment') params.permission = 'comment'
        const { lease } = await host.peer.request('host/leaseAcquire', params)
        return { granted: true, lease: parseLease(lease) }
      } catch (error) {
        const data = error instanceof KitRpcError ? (error.data as { reason?: unknown; lease?: KitLease } | undefined) : undefined
        if (data?.reason === LEASE_HELD_REASON) return { granted: false, reason: 'held', holder: parseLease(data.lease)?.holder ?? null }
        if (data?.reason === 'read-only') return { granted: false, reason: 'read-only', holder: null }
        // Anything else (a host that lost its connection) leaves nobody to coordinate with.
        return { granted: true, lease: null }
      }
    },
    release: async (scope) => {
      if (!available) return
      await host.peer.request('host/leaseRelease', { scope }).catch(() => undefined)
    },
  }
}

/** The document's leases for the kit connected through `host` (one store per connection). */
export function kitLeases(host: HostConnection): KitLeases {
  let store = stores.get(host)
  if (!store) stores.set(host, (store = make(host)))
  return store
}

/** The document's leases, following changes (inside `KitEditorProvider`). */
export function useLeases(): KitLeases & { leases: KitLease[] } {
  const store = kitLeases(useKitEditor().host)
  const leases = useSyncExternalStore(store.subscribe, store.list, store.list)
  return useMemo(() => ({ ...store, leases }), [store, leases])
}

/**
 * One scope's lease (inside `KitEditorProvider`): `heldBy` is who else holds it (or a colliding
 * scope), `mine` whether this session does; `acquire` and `release` act on it. `scope` null
 * (nothing to coordinate) is never held.
 */
export function useLease(scope: string | null, permission: LeasePermission = 'edit') {
  const { leases, acquire, release } = useLeases()
  const heldBy = scope ? (leaseHeldByOther(leases, scope)?.holder ?? null) : null
  const mine = scope ? leases.some((lease) => lease.holder.self && lease.scope === scope) : false
  const take = useCallback((ttl?: number) => acquire(scope || null, { permission, ttl }), [acquire, scope, permission])
  const drop = useCallback(() => (scope ? release(scope) : Promise.resolve()), [release, scope])
  return { heldBy, mine, acquire: take, release: drop }
}

/** Include the holder's display color when the host supplies one or supports notice swatches. */
export function notifyLeaseRefusal(host: HostConnection, holder: KitLease['holder'] | null, level: 'info' | 'warning', title: string) {
  const notice: KitNotifications['host/notify'] = { level, title }
  if (holder && (holder.color || host.init.capabilities.includes('notice-color'))) {
    notice.color = colourOf(holder.principalId, holder.color)
  }
  host.notify(notice)
}

/** Runs one object edit while the session holds its lease. A refusal tells the person who has it.
 * A null scope is plain text input and uses no lease. */
export async function withObjectLease(host: HostConnection, scope: string | null, edit: () => void | Promise<void>, options?: LeaseOptions): Promise<LeaseOutcome> {
  if (!mayAcquire(host, options?.permission)) return { granted: false, reason: 'read-only', holder: null }
  if (scope === null) {
    await edit()
    return { granted: true, lease: null }
  }
  const leases = kitLeases(host)
  const known = leases.heldByOther(scope)
  const outcome: LeaseOutcome = known ? { granted: false, reason: 'held', holder: known.holder } : await leases.acquire(scope, options)
  if (!outcome.granted) {
    if (outcome.reason === 'held') {
      const { holder } = outcome
      notifyLeaseRefusal(host, holder, 'info', holder ? `${holder.name} is editing this object` : 'This object is being edited')
    }
    return outcome
  }
  try {
    await edit()
    return outcome
  } finally {
    if (outcome.lease) await leases.release(scope)
  }
}
