// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { KIT_UI_PROTOCOL, KitPeer, isHello, type KitSidePeer } from '@kition/kit-ui-protocol'
import { CollaborationMarks } from '../../kit-editor/src/CollaborationOverlay'
import { historyAuthors, useHistoryAuthors } from '../../kit-editor/src/historyAuthors'
import { usePresence } from '../../kit-editor/src/presence'
import { kitLeases, withObjectLease } from '../../kit-editor/src/lease'
import type { HostConnection } from '../../kit-editor/src/host'
import { roleInit, startDevHost } from './index'
import { DevCollaboration } from './devCollaboration'

it.each(['editor', 'commenter', 'viewer'])('serves the %s role only the leases its edits need', role => {
  const leases = new DevCollaboration().session(roleInit(role), () => {})
  const object = () => leases.acquire({ scope: 'shape:42' })
  const comment = () => leases.acquire({ scope: 'thread:42', permission: 'comment' })
  if (role === 'editor') expect(object().lease.scope).toBe('shape:42')
  else expect(object).toThrow('read-only')
  if (role === 'viewer') expect(comment).toThrow('read-only')
  else expect(comment().lease.scope).toBe('thread:42')
})

it('shows two colliding principals and a held object through the development host and a mock kit', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  document.body.innerHTML = '<header><span id="status"></span></header><iframe id="kit"></iframe><div id="canvas"></div>'
  const canvas = document.querySelector<HTMLElement>('#canvas')!
  const root = createRoot(canvas)
  let kit!: HostConnection
  const frame = {
    postMessage(data: unknown, origin: string, ports?: MessagePort[]) {
      if (isHello(data)) {
        const ready = new MessageEvent('message', { origin, data: { kitionKitUi: 1, ready: KIT_UI_PROTOCOL, id: 'drawing' } })
        Object.defineProperty(ready, 'source', { value: frame })
        queueMicrotask(() => window.dispatchEvent(ready))
      } else if (ports?.[0]) {
        const peer: KitSidePeer = new KitPeer(ports[0], 'k')
        peer.handle('ui/initialize', init => {
          kit = { init, peer, readOnly: false, notify: notice => peer.notify('host/notify', notice) } as HostConnection
          return { kit: { id: 'kit.test', version: '1' }, capabilities: ['presence', 'lease'] }
        })
      }
    },
  }
  Object.defineProperty(document.querySelector('#kit'), 'contentWindow', { value: frame })
  startDevHost({ presence: true, leases: true })
  function Drawing() {
    const { peers } = usePresence(kit)
    const store = kitLeases(kit)
    const leases = useSyncExternalStore(store.subscribe, store.list)
    return <CollaborationMarks peers={peers} leases={leases} locate={id => ({ x: id === 'a' ? 10 : 40, y: 10, width: 15, height: 12 })} />
  }
  try {
    await window.devHost.open('drawing.test', new ArrayBuffer(1))
    act(() => root.render(<Drawing />))
    const alice = { principal: '张三', name: 'Alice', selection: ['a'] }
    const bob = { principal: 'id27', name: 'Bob', selection: ['b'] }
    const held = { scope: 'b', holder: { principalId: bob.principal, name: bob.name, self: false } }
    async function deliver(peers: typeof alice[]) {
      const store = kitLeases(kit)
      const arrived = new Promise<void>(resolve => {
        const off = store.subscribe(() => { if (store.list().length) { off(); resolve() } })
      })
      await act(async () => { window.devHost.setPeers(peers, [held]); await arrived })
    }
    await deliver([alice, bob])
    const colors = () => [...canvas.querySelectorAll<HTMLElement>('[data-mark="selection"]')].map(n => n.style.borderColor)
    expect(colors()).toEqual(['rgb(92, 124, 155)', 'rgb(206, 64, 84)'])
    expect(canvas.querySelector('[data-mark="lease"]')).toHaveProperty('style.borderColor', colors()[1])
    await deliver([bob, alice])
    expect(colors()).toEqual(['rgb(206, 64, 84)', 'rgb(92, 124, 155)'])
    const edit = vi.fn()
    const refusal = await withObjectLease(kit, 'b', edit)
    expect(refusal).toMatchObject({ granted: false, holder: { name: 'Bob', color: '#ce4054' } })
    expect(edit).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(document.querySelector('#status span')).toHaveProperty('style.color', 'rgb(206, 64, 84)'))
    expect(document.querySelector('#status')?.textContent).toContain('Bob is editing')
  } finally {
    act(() => root.unmount())
    window.devHost.connection()?.close()
    kit?.peer.close()
    document.body.replaceChildren()
  }
})

it('shows, replaces and clears version outlines through the read-only dev host connection', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const previousUrl = window.location.href
  window.history.replaceState(null, '', '?role=viewer')
  document.body.innerHTML = '<header><span id="status"></span></header><iframe id="kit"></iframe><div id="canvas"></div>'
  const canvas = document.querySelector<HTMLElement>('#canvas')!
  const root = createRoot(canvas)
  let side!: KitSidePeer
  let store!: ReturnType<typeof historyAuthors>
  const frame = {
    postMessage(data: unknown, origin: string, ports?: MessagePort[]) {
      if (isHello(data)) {
        const ready = new MessageEvent('message', { origin, data: { kitionKitUi: 1, ready: KIT_UI_PROTOCOL, id: 'drawing' } })
        Object.defineProperty(ready, 'source', { value: frame })
        queueMicrotask(() => window.dispatchEvent(ready))
      } else if (ports?.[0]) {
        side = new KitPeer(ports[0], 'k')
        side.handle('ui/initialize', init => {
          expect(init.document.readOnly).toBe(true)
          expect(init.capabilities).toContain('history-authors')
          store = historyAuthors(side)
          return { kit: { id: 'kit.test', version: '1' }, capabilities: ['history-authors'] }
        })
      }
    },
  }
  Object.defineProperty(document.querySelector('#kit'), 'contentWindow', { value: frame })
  startDevHost()
  function Canvas() {
    const authors = useHistoryAuthors(store)
    return <CollaborationMarks peers={[]} leases={[]} authors={authors} locate={id => id === 'gone' ? null : { x: 2, y: 4, width: 20, height: 12 }} />
  }
  const marks = () => [...canvas.querySelectorAll<HTMLElement>('[data-mark="history"]')].map(node => node.style.outline)
  try {
    await window.devHost.open('version.test', new ArrayBuffer(1))
    const preview = window.devHost.connection()!.historyAuthors!
    const groups = [{ author: { principal: 'id27', name: 'Lee' }, objects: ['a', 'gone'] }, { author: { principal: 'b', name: 'Bob', color: '#ce4054' }, objects: ['b'] }]
    await preview.show(groups)
    act(() => root.render(<Canvas />))
    expect(marks()).toEqual(['2px solid #5c7c9b', '2px solid #ce4054'])
    await act(async () => { await preview.show([groups[1]!]) })
    expect(marks()).toEqual(['2px solid #ce4054'])
    await act(async () => { await preview.clear() })
    expect(canvas.childElementCount).toBe(0)
  } finally {
    act(() => root.unmount())
    window.devHost.connection()?.close()
    side?.close()
    window.history.replaceState(null, '', previousUrl)
    document.body.replaceChildren()
  }
})
