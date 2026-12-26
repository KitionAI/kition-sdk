/**
 * A connection that drops while the client is still catching up: no change is skipped, none is
 * handed on before the ones it follows, and a push made offline is sent once a connection holds.
 */
import { describe, expect, it, vi } from 'vitest'
import { FRAME_WAIT_MS, LIVE_HOLD_MS, SyncClient } from '../src/client'
import { FakeServer, fakeTransport } from './helpers'

const DOC = 'doc1'
const settled = () => new Promise((resolve) => setTimeout(resolve, 10))

/** Ash (`a`) stays connected and makes changes numbered from 1; Bo (`b`) loses connections, and reconnects when told. */
async function room() {
  const server = new FakeServer()
  server.joinPageSize = 2
  const retries: Array<() => void> = []
  const holds: Array<() => void> = []
  const timers = new Map<number, Array<() => void>>([[LIVE_HOLD_MS, holds], [FRAME_WAIT_MS, []]])
  const connect = async (token: string) => {
    server.identify(token, { id: token, name: token, color: '#000' })
    const { factory, sockets } = fakeTransport(server)
    const client = new SyncClient({ createTransport: factory, setTimeout: (run, ms) => (timers.get(ms) ?? retries).push(run), clearTimeout: () => undefined })
    await client.connect('ws://test', token)
    return { client, sockets }
  }
  const { client: a } = await connect('a')
  const { client: b, sockets } = await connect('b')
  await a.createRoom(DOC, new Uint8Array(), 'Note', 'kit.note')
  await a.join(DOC, null)
  const heard: number[] = []
  const deafen = b.onChanges(DOC, ({ changes }) => heard.push(changes[0]))
  let made = 0
  return {
    server,
    a,
    b,
    heard,
    /** Bo's listener is gone. */
    deafen,
    change: async (count: number) => {
      for (let n = 0; n < count; n += 1) await a.push(DOC, new Uint8Array([(made += 1)]))
    },
    drop: async () => {
      sockets.at(-1)!.close()
      await vi.waitFor(() => expect(b.state).toBe('offline'))
    },
    reconnect: () => retries.shift()!(),
    /** The time a live change waits for the pages before it is over. */
    waited: () => holds.splice(0).forEach((run) => run()),
    /** Holds Bo's `room/join` with this `since` until `release`. */
    holdJoin: (since: number) => {
      let release: () => void = () => undefined
      const until = new Promise<void>((resolve) => (release = resolve))
      server.hold = (method, params) => (method === 'room/join' && params.since === since ? until : undefined)
      const reached = vi.waitFor(() => expect(server.calls.at(-1)).toMatchObject({ method: 'room/join', params: { since } }))
      return { reached, release: () => { server.hold = undefined; release() } }
    },
    joins: () => server.calls.filter((call) => call.method === 'room/join').map((call) => call.params.since),
  }
}

describe('SyncClient catching up', () => {
  it('asks again for the changes of a catch-up that broke off, though a later change had arrived live', async () => {
    const { b, heard, change, drop, reconnect, holdJoin, joins } = await room()
    await b.join(DOC, null)
    await change(1)
    await vi.waitFor(() => expect(heard).toEqual([1]))
    await drop()
    await change(5)
    const page = holdJoin(3)
    reconnect()
    await page.reached
    await change(1)
    await settled()
    await drop()
    page.release()
    reconnect()
    await vi.waitFor(() => expect(heard).toHaveLength(7))
    await settled()
    expect(heard).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(joins().slice(-3)).toEqual([1, 3, 5])
  })

  it('hands on a live change that arrives during the catch-up after it, once', async () => {
    const { b, heard, change, drop, reconnect, holdJoin } = await room()
    await b.join(DOC, null)
    await drop()
    await change(3)
    const page = holdJoin(2)
    reconnect()
    await page.reached
    await change(2)
    await settled()
    expect(heard).toEqual([])
    page.release()
    await vi.waitFor(() => expect(heard).toHaveLength(5))
    await change(1)
    await vi.waitFor(() => expect(heard).toEqual([1, 2, 3, 4, 5, 6]))
  })

  it("answers a first join with the changes that arrived during it, and nobody hears them before", async () => {
    const { b, heard, change, holdJoin } = await room()
    await change(3)
    const page = holdJoin(2)
    const joined = b.join(DOC, null)
    await page.reached
    // The last page is asked for and held: it answers what the room has when it is let go.
    await change(1)
    await settled()
    page.release()
    const result = await joined
    expect(result.changes.map((bytes) => bytes[0])).toEqual([1, 2, 3, 4])
    expect(result.seq).toBe(4)
    expect(heard).toEqual([])
  })

  it('asks again from before a change that never arrived', async () => {
    const { server, b, heard, change, drop, reconnect, joins } = await room()
    await b.join(DOC, null)
    server.loses = (method, params, to) => method === 'changes/pull' && to === 'b' && params.seq === 2
    await change(3)
    await vi.waitFor(() => expect(heard).toEqual([1, 3]))
    // Bo's own push is in the room behind the lost one: its answer does not cover the gap either.
    await b.push(DOC, new Uint8Array([4]))
    await drop()
    reconnect()
    await vi.waitFor(() => expect(joins().at(-1)).toBe(3))
    await vi.waitFor(() => expect(heard).toContain(2))
    expect(joins().slice(-2)).toEqual([1, 3])
  })

  it('sends a push made offline though the connection drops again before the room is joined', async () => {
    const { server, a, b, drop, reconnect, holdJoin } = await room()
    await b.join(DOC, null)
    const fromBo: number[] = []
    a.onChanges(DOC, ({ changes }) => fromBo.push(changes[0]))
    await drop()
    const pushed = vi.fn()
    void b.push(DOC, new Uint8Array([9])).then(pushed)
    const page = holdJoin(0)
    reconnect()
    await page.reached
    await drop()
    page.release()
    await settled()
    reconnect()
    await vi.waitFor(() => expect(b.state).toBe('online'))
    await vi.waitFor(() => expect(pushed).toHaveBeenCalledWith({ seq: 1 }))
    expect(fromBo).toEqual([9])
    expect(server.calls.filter((call) => call.method === 'changes/push')).toHaveLength(1)
  })

  it('hands on a live change without a `seq` after the pages, never drops it', async () => {
    const { server, b, heard, change, drop, reconnect, holdJoin } = await room()
    await b.join(DOC, null)
    await drop()
    await change(3)
    const page = holdJoin(2)
    reconnect()
    await page.reached
    server.seqless.add('changes/pull')
    await change(1)
    await settled()
    expect(heard).toEqual([])
    page.release()
    // Whether the pages held it cannot be told: it comes once more, which an import takes for nothing.
    await vi.waitFor(() => expect(heard).toEqual([1, 2, 3, 4, 4]))
  })

  it('asks from where it was after a page that says no `seq`', async () => {
    const { server, b, heard, change, drop, reconnect, joins } = await room()
    await b.join(DOC, null)
    await change(1)
    await vi.waitFor(() => expect(heard).toEqual([1]))
    await drop()
    await change(2)
    server.seqless.add('room/join')
    reconnect()
    await vi.waitFor(() => expect(heard).toEqual([1, 2, 3]))
    await drop()
    server.seqless.clear()
    reconnect()
    await vi.waitFor(() => expect(joins().slice(-2)).toEqual([1, 1]))
  })

  it('holds no live change for ever behind a page the server does not answer', async () => {
    const { b, heard, change, drop, reconnect, holdJoin, waited, joins } = await room()
    await b.join(DOC, null)
    await change(1)
    await vi.waitFor(() => expect(heard).toEqual([1]))
    await drop()
    await change(2)
    const page = holdJoin(1)
    reconnect()
    await page.reached
    await change(1)
    await settled()
    expect(heard).toEqual([1])
    waited()
    expect(heard).toEqual([1, 4])
    await change(1)
    await vi.waitFor(() => expect(heard).toEqual([1, 4, 5]))
    // The pages still come, and until then the client says it lacks what they bring.
    await drop()
    page.release()
    reconnect()
    await vi.waitFor(() => expect(heard).toEqual([1, 4, 5, 2, 3, 4, 5]))
    expect(joins().slice(-3)).toEqual([1, 1, 3])
  })

  it('keeps nothing of the live changes it hands on while the server does not answer, however many come', async () => {
    const { b, heard, change, drop, reconnect, holdJoin, waited, joins } = await room()
    await b.join(DOC, null)
    await change(1)
    await vi.waitFor(() => expect(heard).toEqual([1]))
    await drop()
    await change(2)
    const page = holdJoin(1)
    reconnect()
    await page.reached
    await change(3)
    await settled()
    waited()
    await change(60)
    await vi.waitFor(() => expect(heard).toHaveLength(64))
    expect(b['catchUps'].size).toBe(0)
    // Where they begin and end is all it needs to know what it has.
    expect([...(b['aheadSeqs'].get(DOC) ?? [])].flat()).toEqual([4, 66])
    // The pages come after all, and it resumes after the last change it has.
    page.release()
    await vi.waitFor(() => expect(joins().at(-1)).toBeGreaterThan(60))
    await settled()
    expect(b['aheadSeqs'].size).toBe(0)
    await drop()
    reconnect()
    await vi.waitFor(() => expect(joins().at(-1)).toBe(66))
  })

  it('counts no change as received that nobody listened for', async () => {
    for (const ends of ['drops', 'is refused'] as const) {
      const { server, b, heard, deafen, change, drop, reconnect, holdJoin, waited, joins } = await room()
      await b.join(DOC, null)
      await change(1)
      await vi.waitFor(() => expect(heard).toEqual([1]))
      // Joined again, to listen once that is answered.
      deafen()
      const page = holdJoin(1)
      const joined = b.join(DOC).catch((error: unknown) => error)
      await page.reached
      await change(1)
      await settled()
      waited()
      const stored = server.rooms.get(DOC)!
      if (ends === 'drops') {
        await drop()
        b.leave(DOC)
      } else server.rooms.delete(DOC)
      page.release()
      expect(await joined, ends).toBeInstanceOf(Error)
      server.rooms.set(DOC, stored)
      if (ends === 'drops') reconnect()
      await vi.waitFor(() => expect(b.state).toBe('online'))
      const again = await b.join(DOC)
      expect(joins().at(-1), ends).toBe(1)
      expect(again.changes.map((bytes) => bytes[0]), ends).toEqual([2])
    }
  })

  it('hands on what a join held once somebody listens, though nobody did when its time was over', async () => {
    const { b, heard, deafen, change, holdJoin, waited } = await room()
    await b.join(DOC, null)
    deafen()
    const page = holdJoin(0)
    const joined = b.join(DOC)
    await page.reached
    await change(1)
    await settled()
    waited()
    b.onChanges(DOC, ({ changes }) => heard.push(changes[0]))
    expect(heard).toEqual([])
    waited()
    expect(heard).toEqual([1])
    page.release()
    await joined
  })

  it('hands on what a join held that is over, also when another one began after it', async () => {
    const { b, heard, change, drop, reconnect, holdJoin, waited } = await room()
    await b.join(DOC, null)
    await change(1)
    await vi.waitFor(() => expect(heard).toEqual([1]))
    await drop()
    await change(2)
    const page = holdJoin(1)
    reconnect()
    await page.reached
    await change(1)
    await settled()
    void b.join(DOC, 1).catch(() => undefined)
    await change(1)
    await settled()
    expect(heard).toEqual([1])
    waited()
    expect(heard).toEqual([1, 4, 5])
    page.release()
  })
})
