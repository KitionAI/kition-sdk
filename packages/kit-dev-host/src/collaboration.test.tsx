// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { KIT_UI_PROTOCOL, KitPeer, isHello, type KitSidePeer } from '@kition/kit-ui-protocol'
import { CollaborationMarks } from '../../kit-editor/src/CollaborationOverlay'
import { usePresence } from '../../kit-editor/src/presence'
import { kitLeases, withObjectLease } from '../../kit-editor/src/lease'
import type { HostConnection } from '../../kit-editor/src/host'
import { startDevHost } from './index'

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
