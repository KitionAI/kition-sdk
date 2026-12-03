// @vitest-environment jsdom
import { KitPeer, KitRpcError, LEASE_HELD_REASON, type HostPeer, type KitLease, type KitSidePeer } from '@kition/kit-ui-protocol'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import * as editor from './editor'
import type { HostConnection } from './host'
import { kitLeases, leaseHeldByOther, scopesCollide, useLease, withObjectLease } from './lease'

const alice: KitLease = { scope: 'layer-1', holder: { principalId: 'p1', name: 'Alice', self: false } }
const mine: KitLease = { scope: 'layer-2', holder: { principalId: 'p2', name: 'Bob', self: true } }

/** A kit's host connection over a real channel, and the host's end of it. */
function connection(capabilities: string[], readOnly = false, canComment = false) {
  const channel = new MessageChannel()
  const peer: KitSidePeer = new KitPeer(channel.port1, 'k')
  const host: HostPeer = new KitPeer(channel.port2, 'h')
  const kit = { peer, init: { capabilities, document: { readOnly, comments: { canComment } } }, readOnly } as unknown as HostConnection
  return { kit, host }
}

describe('leaseHeldByOther', () => {
  it('finds another session\'s lease on the scope or the whole document', () => {
    expect(leaseHeldByOther([alice, mine], 'layer-1')).toBe(alice)
    expect(leaseHeldByOther([alice, mine], 'layer-2')).toBeNull()
    expect(leaseHeldByOther([{ ...alice, scope: '*' }], 'layer-9')?.holder.name).toBe('Alice')
    expect(scopesCollide('*', 'x')).toBe(true)
  })
})

describe('kitLeases', () => {
  it('grants every acquire without a lease when the host serves none', async () => {
    const { kit } = connection([])
    const leases = kitLeases(kit)
    expect(leases.available).toBe(false)
    expect(await leases.acquire('layer-1')).toEqual({ granted: true, lease: null })
    expect(leases.list()).toEqual([])
  })

  it('reconfirms a lease this session holds without asking, and asks again for one that expired (L2)', async () => {
    const { kit, host } = connection(['lease'])
    const asked: string[] = []
    const held = { scope: 'layer-9', holder: mine.holder }
    host.handle('host/leases', () => ({ leases: [held] }))
    host.handle('host/leaseAcquire', ({ scope }) => {
      asked.push(scope)
      return { lease: { scope, holder: mine.holder } }
    })
    const leases = kitLeases(kit)
    await vi.waitFor(() => expect(leases.list()).toEqual([held]))
    expect(await leases.reconfirm('layer-9')).toEqual({ granted: true, lease: held })
    expect(asked).toEqual([])
    expect(await leases.reconfirm('layer-8')).toEqual({ granted: true, lease: { scope: 'layer-8', holder: mine.holder } })
    expect(asked).toEqual(['layer-8'])
  })

  it('refuses on a read-only document', async () => {
    const { kit } = connection(['lease'], true)
    expect(await kitLeases(kit).acquire('layer-1')).toEqual({ granted: false, reason: 'read-only', holder: null })
  })

  it('reads the leases, follows changes, and takes, refuses, and releases leases through the host', async () => {
    const { kit, host } = connection(['lease'])
    const released: string[] = []
    host.handle('host/leases', () => ({ leases: [alice] }))
    host.handle('host/leaseAcquire', ({ scope }) => {
      if (scope === 'layer-1') throw new KitRpcError(-32000, 'held', { reason: LEASE_HELD_REASON, lease: alice })
      if (scope === 'offline') throw new KitRpcError(-32000, 'the sync server cannot be reached')
      return { lease: { scope, holder: mine.holder } }
    })
    host.handle('host/leaseRelease', ({ scope }) => {
      released.push(scope)
      return {}
    })
    const leases = kitLeases(kit)
    expect(kitLeases(kit)).toBe(leases)
    const heard = vi.fn()
    leases.subscribe(heard)
    await vi.waitFor(() => expect(leases.list()).toEqual([alice]))
    expect(leases.heldByOther('layer-1')).toEqual(alice)

    expect(await leases.acquire('layer-1')).toEqual({ granted: false, reason: 'held', holder: alice.holder })
    expect(await leases.acquire('layer-2', 5_000)).toEqual({ granted: true, lease: { scope: 'layer-2', holder: mine.holder } })
    // A host that coordinates leases but cannot be reached refuses (L1, owner 2026-12-03): an
    // edit made now could overwrite another person's change, since the server does not check.
    expect(await leases.acquire('offline')).toEqual({ granted: false, reason: 'unavailable', holder: null })
    // Before committing a long edit: a lease this session holds is confirmed without asking, one
    // another session holds refuses, and one no one holds is asked for again (L2).
    expect(await leases.reconfirm('layer-1')).toEqual({ granted: false, reason: 'held', holder: alice.holder })
    await leases.release('layer-2')
    expect(released).toEqual(['layer-2'])

    host.notify('lease/changed', { leases: [mine] })
    await vi.waitFor(() => expect(leases.list()).toEqual([mine]))
    expect(leases.heldByOther('layer-1')).toBeNull()
    expect(heard).toHaveBeenCalledTimes(2)
    host.notify('lease/changed', { leases: [] })
    await vi.waitFor(() => expect(leases.list()).toEqual([]))
  })
})

it('guards the object edit, shows the holder, releases on failure, and lets typing through without a lease', async () => {
  const { kit, host } = connection(['lease'])
  kit.notify = vi.fn()
  const calls: string[] = []
  host.handle('host/leases', () => ({ leases: [] }))
  host.handle('host/leaseAcquire', ({ scope }) => {
    calls.push('take ' + scope)
    if (scope === alice.scope) throw new KitRpcError(-32000, 'held', { reason: LEASE_HELD_REASON, lease: alice })
    return { lease: mine }
  })
  host.handle('host/leaseRelease', ({ scope }) => { calls.push('release ' + scope); return {} })
  const edit = () => { calls.push('edit') }
  expect(await withObjectLease(kit, alice.scope, edit)).toEqual({ granted: false, reason: 'held', holder: alice.holder })
  expect(kit.notify).toHaveBeenCalledWith({ level: 'info', title: 'Alice is editing this object' })
  await expect(withObjectLease(kit, mine.scope, () => { throw new Error('edit failed') })).rejects.toThrow('edit failed')
  await withObjectLease(kit, mine.scope, edit)
  await withObjectLease(kit, null, () => { calls.push('type') })
  expect(calls).toEqual(['take layer-1', 'take layer-2', 'release layer-2', 'take layer-2', 'edit', 'release layer-2', 'type'])
  kit.peer.close()
  host.close()
})

describe.each([
  { role: 'editor', readOnly: false, canComment: false, object: true, comment: true },
  { role: 'commenter', readOnly: true, canComment: true, object: false, comment: true },
  { role: 'viewer', readOnly: true, canComment: false, object: false, comment: false },
])('$role leases', ({ readOnly, canComment, object, comment }) => {
  it.each(['edit', 'comment'] as const)('guards the callback and host request for %s permission', async permission => {
    const { kit, host } = connection(['lease'], readOnly, canComment)
    const granted = permission === 'comment' ? comment : object
    const scope = permission === 'comment' ? 'thread:42' : 'shape:42'
    const calls: string[] = []
    host.handle('host/leases', () => ({ leases: [] }))
    host.handle('host/leaseAcquire', params => {
      calls.push('take ' + params.scope)
      return { lease: { scope: params.scope, holder: mine.holder } }
    })
    host.handle('host/leaseRelease', () => { calls.push('release'); return {} })
    const edit = () => { calls.push('edit') }
    const options = permission === 'comment' ? { permission } : undefined
    try {
      const outcome = await withObjectLease(kit, scope, edit, options)
      expect(outcome).toEqual(granted ? { granted, lease: { scope, holder: mine.holder } } : { granted, reason: 'read-only', holder: null })
      expect(calls).toEqual(granted ? ['take ' + scope, 'edit', 'release'] : [])
      calls.length = 0
      expect((await withObjectLease(kit, null, edit, options)).granted).toBe(granted)
      expect(calls).toEqual(granted ? ['edit'] : [])
      expect((await kitLeases(kit).acquire(scope, options)).granted).toBe(granted)
    } finally {
      kit.peer.close()
      host.close()
    }
  })
})

it('uses the permission bound to a React lease when the scope or permission changes', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const { kit, host } = connection(['lease'], true, true)
  const context = vi.spyOn(editor, 'useKitEditor').mockReturnValue({ host: kit } as editor.KitEditor)
  const root = createRoot(document.createElement('div'))
  let lease!: ReturnType<typeof useLease>
  function Probe({ scope, permission }: { scope: string | null; permission: 'comment' | 'edit' }) {
    lease = useLease(scope, permission)
    return null
  }
  const requests: unknown[] = []
  host.handle('host/leases', () => ({ leases: [] }))
  host.handle('host/leaseAcquire', params => { requests.push(params); return { lease: null } })
  try {
    await act(async () => root.render(createElement(Probe, { scope: 'thread:42', permission: 'comment' })))
    expect(await lease.acquire(5000)).toEqual({ granted: true, lease: null })
    await act(async () => root.render(createElement(Probe, { scope: 'thread:42', permission: 'edit' })))
    expect((await lease.acquire()).granted).toBe(false)
    await act(async () => root.render(createElement(Probe, { scope: null, permission: 'edit' })))
    expect((await lease.acquire()).granted).toBe(false)
    expect(requests).toEqual([{ scope: 'thread:42', ttl: 5000, permission: 'comment' }])
  } finally {
    act(() => root.unmount())
    context.mockRestore()
    kit.peer.close()
    host.close()
  }
})
