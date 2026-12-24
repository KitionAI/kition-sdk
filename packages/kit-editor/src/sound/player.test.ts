import { afterEach, describe, expect, it, vi } from 'vitest'
import { SoundPlayer, wholeSound, type HeardChunk, type SoundContext, type SoundSource } from './index'

const RATE = 48_000

type Node = { when: number; frames: number; stops: (number | undefined)[]; data: Float32Array[]; onended: (() => void) | null }

/** A fake AudioContext: its state and clock are set by the test; scheduled sources are recorded. */
function fakeContext() {
  const listeners: (() => void)[] = []
  const nodes: Node[] = []
  const context = {
    state: 'running',
    currentTime: 0,
    outputLatency: undefined as number | undefined,
    sampleRate: RATE,
    destination: {},
    nodes,
    suspended: 0,
    resumed: 0,
    createGain: () => ({ gain: { value: 1, setTargetAtTime() {} }, connect() {} }),
    createBuffer: (channels: number, frames: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(frames))
      return { length: frames, data, getChannelData: (index: number) => data[index] }
    },
    createBufferSource: () => {
      const node = {
        buffer: null as unknown as { length: number; data: Float32Array[] },
        when: Number.NaN,
        frames: 0,
        stops: [] as (number | undefined)[],
        data: [] as Float32Array[],
        connect() {},
        disconnect() {},
        start(when: number) {
          node.when = when
          node.frames = node.buffer.length
          node.data = node.buffer.data
          nodes.push(node)
        },
        stop(when?: number) {
          node.stops.push(when)
        },
        onended: null,
      }
      return node
    },
    addEventListener: (_: string, listener: () => void) => listeners.push(listener),
    resume: async () => {
      context.resumed += 1
    },
    suspend: async () => {
      context.suspended += 1
    },
    close: async () => undefined,
    /** Changes the state and tells the player, as a real context's `statechange` does. */
    setState(state: string) {
      context.state = state
      for (const listener of listeners) listener()
    },
  }
  return context
}

/** A sound whose chunk at `at` holds `at + 1`, and that records what was asked. */
function fakeSource(more: Partial<SoundSource> = {}) {
  const asked: { at: number; frames: number }[] = []
  const source: SoundSource & { name: string } = {
    name: 'mix',
    rate: RATE,
    read: async (at, frames) => {
      asked.push({ at, frames })
      return new Float32Array(frames * 2).fill(at + 1)
    },
    ...more,
  }
  return { source, asked }
}

function setup() {
  let wall = 1000
  const context = fakeContext()
  const failures: string[] = []
  const player = new SoundPlayer({ context: () => context as unknown as SoundContext, now: () => wall, onFailure: (why) => failures.push(why) })
  const chunks: HeardChunk[] = []
  const silences: number[] = []
  player.onChunk = (chunk) => chunks.push(chunk)
  player.onSilence = (when) => silences.push(when)
  const settle = async () => {
    for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve))
  }
  /** Moves wall time, and the audio clock with it unless it is held. */
  const advance = (ms: number, { audio = true } = {}) => {
    wall += ms
    if (audio && context.state === 'running') context.currentTime += ms / 1000
  }
  return { context, player, failures, chunks, silences, settle, advance }
}

describe('SoundPlayer', () => {
  it('lets wall time lead while the clock of the context stands still from the start', async () => {
    const { context, player, advance, settle, chunks } = setup()
    context.currentTime = 0.0053
    player.start(fakeSource().source, 0)
    await settle()
    advance(580, { audio: false })
    expect(player.elapsed()).toBeCloseTo(0.5, 9)
    advance(1000, { audio: false })
    expect(player.elapsed()).toBeCloseTo(1.5, 9)
    expect(chunks).toHaveLength(0)
    expect(player.timeOf(0)).toBeNull()
    player.stop()
    expect(player.elapsed()).toBeNull()
  })

  it('hands a clock that stalls over to wall time without a jump, stops the sound and says why', async () => {
    const { context, player, advance, settle, failures } = setup()
    player.start(fakeSource().source, 0)
    await settle()
    advance(500)
    const leading = player.elapsed()!
    expect(leading).toBeGreaterThan(0.4)
    advance(600, { audio: false })
    expect(player.elapsed()).toBe(leading)
    advance(500, { audio: false })
    expect(player.elapsed()).toBeCloseTo(leading, 9)
    expect(failures).toEqual(['stalled'])
    expect(context.nodes.some(({ stops }) => stops.length > 0)).toBe(true)
    advance(250, { audio: false })
    expect(player.elapsed()).toBeCloseTo(leading + 0.25, 9)
    player.stop()
  })

  it('goes on from where the sound got to when the context is suspended, and does not jump back when it resumes', async () => {
    const { context, player, advance, settle, failures } = setup()
    player.start(fakeSource().source, 0)
    await settle()
    advance(1000)
    const before = player.elapsed()!
    context.setState('suspended')
    expect(failures).toEqual(['failed'])
    advance(400)
    const during = player.elapsed()!
    expect(during).toBeCloseTo(before + 0.4, 9)
    context.setState('running')
    advance(100)
    expect(player.elapsed()!).toBeGreaterThanOrEqual(during + 0.1 - 1e-9)
    player.stop()
  })

  it('schedules what was read before the audio clock led, from where the play is', async () => {
    const { context, player, advance, settle, chunks } = setup()
    const { source, asked } = fakeSource()
    context.currentTime = 2
    player.start(source, 0)
    await settle()
    expect(asked[0]).toEqual({ at: 0, frames: RATE / 2 })
    expect(chunks).toHaveLength(0)
    advance(180)
    player.elapsed()
    // The first chunk is heard from 0.1 s in (the start delay is 0.08 s), its late part dropped.
    expect(chunks[0]!.samples[0]).toBe(1)
    expect(chunks[0]!.samples.length / 2).toBe(RATE / 2 - Math.round(0.1 * RATE))
    expect(chunks[0]!.when).toBeCloseTo(context.currentTime, 9)
    expect(chunks[0]!.at).toBeCloseTo(0.1, 9)
    expect(chunks[0]).toMatchObject({ rate: RATE, source })
    expect(context.nodes[0]!.when).toBeCloseTo(context.currentTime, 9)
    expect(player.timeOf(0.1)).toBeCloseTo(context.currentTime, 9)
    player.stop()
  })

  it('reads no further than the end, and takes less than it asked for', async () => {
    const { player, advance, settle, context } = setup()
    const { source, asked } = fakeSource({ end: 0.75 })
    player.start(source, 0)
    await settle()
    expect(asked).toEqual([{ at: 0, frames: RATE / 2 }, { at: 0.5, frames: RATE / 4 }])
    player.stop()
    const samples = Float32Array.from({ length: 9 }, (_, index) => index)
    player.start(wholeSound(samples, 3, RATE), 0)
    await settle()
    advance(60)
    player.elapsed()
    expect(context.nodes.map(({ data }) => data.map((channel) => [...channel]))).toEqual([[[0, 3, 6], [1, 4, 7], [2, 5, 8]]])
    player.stop()
  })

  it('reads a source that changed again from where the play is, and is not silent in between', async () => {
    const { context, player, advance, settle, chunks, silences } = setup()
    let level = 1
    let hold: Promise<void> | null = null
    const { source, asked } = fakeSource({
      read: async (at, frames) => {
        const now = level
        asked.push({ at, frames })
        if (hold) await hold
        return new Float32Array(frames * 2).fill(now)
      },
    })
    player.start(source, 0)
    await settle()
    advance(580)
    player.elapsed()
    await settle()
    const before = [...context.nodes]
    expect(before.length).toBeGreaterThan(0)
    expect(chunks.every(({ samples }) => samples[0] === 1)).toBe(true)
    let go!: () => void
    hold = new Promise((resolve) => (go = resolve))
    level = 2
    const count = silences.length
    player.changed()
    await settle()
    expect(asked.at(-1)!.at).toBeCloseTo(player.elapsed()!, 9)
    // The old sound goes on until the new one is there.
    expect(before.every(({ stops }) => stops.length === 0)).toBe(true)
    advance(30)
    hold = null
    go()
    await settle()
    const next = chunks.find(({ samples }) => samples[0] === 2)!
    expect(next.when).toBeCloseTo(context.currentTime, 9)
    expect(next.at).toBeCloseTo(player.elapsed()!, 3)
    expect(before.every(({ stops }) => stops.length === 1 && stops[0] === next.when)).toBe(true)
    expect(silences.slice(count)).toEqual([next.when])
    player.stop()
  })

  it('ends the old sound at once when the source has none any more', async () => {
    const { context, player, advance, settle, silences } = setup()
    let sounds = true
    player.start(fakeSource({ read: (_, frames) => (sounds ? new Float32Array(frames * 2) : null) }).source, 0)
    await settle()
    advance(200)
    player.elapsed()
    const before = [...context.nodes]
    expect(before.length).toBeGreaterThan(0)
    sounds = false
    player.changed()
    await settle()
    expect(before.every(({ stops }) => stops.length === 1)).toBe(true)
    expect(silences.at(-1)).toBe(context.currentTime)
    player.stop()
  })

  it('plays on in silence when a stretch, or the rate, cannot be had', async () => {
    const { player, advance, settle, chunks } = setup()
    player.start(fakeSource({ read: () => Promise.reject(new Error('no document')) }).source, 0)
    await settle()
    advance(500)
    expect(player.elapsed()!).toBeGreaterThan(0.4)
    player.start(fakeSource({ rate: Promise.reject(new Error('no document')) }).source, 0)
    await settle()
    advance(500)
    expect(player.elapsed()!).toBeGreaterThan(0.4)
    expect(chunks).toHaveLength(0)
    player.stop()
  })

  it('goes round a loop without a gap, and says where in it the play is', async () => {
    const { context, player, advance, settle, chunks } = setup()
    const { source, asked } = fakeSource({ loop: { from: 1, to: 1.6 }, end: 5 })
    player.start(source, 1.5)
    await settle()
    // To the end of the loop, and then from its start in pieces of half a second at most.
    expect(asked.slice(0, 4).map(({ at, frames }) => [at, frames / RATE])).toEqual([[1.5, 0.1], [1, 0.5], [1.5, 0.1], [1, 0.5]])
    advance(100)
    player.elapsed()
    expect(player.position()).toBeCloseTo(1.52, 9)
    expect(chunks.length).toBeGreaterThan(2)
    for (const [index, chunk] of chunks.slice(1).entries()) {
      const before = chunks[index]!
      expect(chunk.when).toBeCloseTo(before.when + before.samples.length / 2 / RATE, 9)
    }
    advance(100)
    expect(player.position()).toBeCloseTo(1.02, 9)
    expect(player.elapsed()).toBeCloseTo(0.12, 9)
    expect(player.timeOf(1.1)).toBeCloseTo(context.currentTime + 0.08, 9)
    advance(600)
    expect(player.position()).toBeCloseTo(1.02, 9)
    player.stop()
    expect(player.position()).toBeNull()
  })

  it('takes a loop that changes from where the play is, and plays on to the end from behind it', async () => {
    const { player, advance, settle } = setup()
    const { source, asked } = fakeSource({ loop: { from: 0, to: 1 }, end: 3 })
    player.start(source, 0.5)
    await settle()
    advance(880)
    expect(player.position()).toBeCloseTo(0.3, 9)
    source.loop = { from: 0.2, to: 0.6 }
    player.changed()
    await settle()
    expect(player.position()).toBeCloseTo(0.3, 9)
    advance(400)
    expect(player.position()).toBeCloseTo(0.3, 9)
    source.loop = { from: 0, to: 0.1 }
    player.changed()
    await settle()
    expect(asked.at(-1)!.at).toBeGreaterThan(0.6)
    advance(400)
    expect(player.position()).toBeCloseTo(0.7, 9)
    player.stop()
  })

  it('starts a play that follows another on the audio clock at once', async () => {
    const { context, player, advance, settle, chunks } = setup()
    player.start(fakeSource().source, 0)
    await settle()
    advance(500)
    player.elapsed()
    const count = chunks.length
    player.start(fakeSource().source, 2)
    await settle()
    expect(chunks[count]!.at).toBe(2)
    expect(chunks[count]!.when).toBeCloseTo(context.currentTime + 0.08, 9)
    advance(180)
    expect(player.position()).toBeCloseTo(2.1, 9)
    player.stop()
  })

  it('wakes a context that was just told to suspend and does not say so yet', async () => {
    const { context, player } = setup()
    player.start(fakeSource().source, 0)
    player.stop()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(context).toMatchObject({ state: 'running', suspended: 1, resumed: 0 })
    player.start(fakeSource().source, 0)
    expect(context.resumed).toBe(1)
    player.stop()
  })

  it('brings a sound of another rate to the rate of the output, as one sound', async () => {
    const { player, advance, settle, chunks } = setup()
    const rate = 44_100
    const wave = (at: number) => Math.sin(2 * Math.PI * 440 * at)
    player.start(wholeSound(Float32Array.from({ length: 2 * rate }, (_, index) => wave(index / rate)), 1, rate), 0.25)
    await settle()
    advance(60)
    player.elapsed()
    expect(chunks.length).toBeGreaterThan(1)
    for (const { at, rate: heard, samples } of chunks) {
      expect(heard).toBe(RATE)
      expect(samples.length).toBe(RATE / 2)
      expect(Math.max(...samples.map((sample, index) => Math.abs(sample - wave(at + index / RATE))))).toBeLessThan(2e-3)
    }
    player.stop()
  })

  it("tells the time that is heard: the context's clock less its output latency, where it has one", () => {
    const { context, player } = setup()
    context.currentTime = 3
    expect(player.heardTime).toBe(3)
    context.outputLatency = 0.25
    expect(player.heardTime).toBe(2.75)
    context.outputLatency = Number.NaN
    expect(player.heardTime).toBe(3)
  })

  it('suspends the context after a stop, unless a play starts at once or something else needs it', async () => {
    const { context, player } = setup()
    const wait = () => new Promise((resolve) => setTimeout(resolve, 5))
    const { source } = fakeSource()
    player.start(source, 0)
    player.stop()
    player.start(source, 1)
    await wait()
    expect(context.suspended).toBe(0)
    player.awake = true
    player.stop()
    await wait()
    expect(context.suspended).toBe(0)
    player.awake = false
    player.start(source, 1)
    player.stop()
    await wait()
    expect(context.suspended).toBe(1)
  })

  it('suspends a context that starts only after the stop', async () => {
    const { context, player } = setup()
    const wait = () => new Promise((resolve) => setTimeout(resolve, 5))
    context.state = 'suspended'
    player.start(fakeSource().source, 0)
    player.stop()
    await wait()
    expect(context.suspended).toBe(0)
    context.setState('running')
    await wait()
    expect(context.suspended).toBe(1)
  })

  it('suspends the context when nothing else needs it any more and nothing plays', async () => {
    const { context, player } = setup()
    const wait = () => new Promise((resolve) => setTimeout(resolve, 5))
    const { source } = fakeSource()
    player.awake = true
    player.start(source, 0)
    player.awake = false
    await wait()
    expect(context.suspended).toBe(0)
    player.awake = true
    player.stop()
    await wait()
    expect(context.suspended).toBe(0)
    player.awake = false
    await wait()
    expect(context.suspended).toBe(1)
  })

  it('says what is heard: the output takes its time, and never takes a play back', async () => {
    const { context, player, advance, settle, chunks } = setup()
    context.outputLatency = 0.2
    player.start(fakeSource({ loop: { from: 0, to: 1 } }).source, 0.5)
    await settle()
    advance(60)
    player.elapsed()
    const due = context.currentTime + 0.08
    expect(chunks[0]!.when).toBeCloseTo(due, 9)
    advance(200)
    expect(player.elapsed()).toBe(0)
    advance(380)
    // Half a second went to the output, and the 0.2 s it takes are still to come.
    expect(player.elapsed()).toBeCloseTo(0.3, 9)
    expect(player.position()).toBeCloseTo(0.8, 9)
    expect(player.timeOf(0.8)).toBeCloseTo(due + 0.3, 9)
    // A new loop is on its way: what is heard is still on the old one.
    player.changed()
    expect(player.position()).toBeCloseTo(0.8, 9)
    context.outputLatency = 0.5
    expect(player.elapsed()).toBeCloseTo(0.3, 9)
    advance(400)
    expect(player.elapsed()).toBeCloseTo(0.4, 9)
    player.stop()
  })

  it('goes on without a jump when the audio clock takes over, whatever the output takes', async () => {
    const { context, player, advance, settle, chunks } = setup()
    context.state = 'suspended'
    context.outputLatency = 0.2
    player.start(fakeSource().source, 0)
    await settle()
    advance(1080)
    expect(player.elapsed()).toBeCloseTo(1, 9)
    context.state = 'running'
    advance(100)
    const taken = player.elapsed()!
    expect(taken).toBeCloseTo(1.1, 9)
    await settle()
    // What goes to the output now is heard 0.2 s later.
    expect(chunks[0]!.at).toBeCloseTo(1.3, 3)
    advance(100)
    expect(player.elapsed()).toBeCloseTo(1.2, 3)
    player.stop()
  })

  it('schedules nothing more once what hears of a stretch has stopped it', async () => {
    const { context, player, advance, settle } = setup()
    player.start(fakeSource().source, 0)
    await settle()
    player.onChunk = () => player.stop()
    advance(60)
    player.elapsed()
    await settle()
    expect(context.nodes).toHaveLength(1)
    expect(context.nodes[0]!.stops).toHaveLength(1)
  })

  it('schedules nothing more when the clock is found standing still while a stretch is read', async () => {
    const { context, player, advance, settle, failures } = setup()
    let hold: Promise<void> | null = null
    const { source } = fakeSource({
      read: async (_, frames) => {
        if (hold) await hold
        return new Float32Array(frames * 2)
      },
    })
    player.start(source, 0)
    await settle()
    advance(100)
    player.elapsed()
    let go!: () => void
    hold = new Promise((resolve) => (go = resolve))
    player.changed()
    await settle()
    const count = context.nodes.length
    advance(1500, { audio: false })
    go()
    await settle()
    expect(failures).toEqual(['stalled'])
    expect(context.nodes).toHaveLength(count)
    player.stop()
  })

  it('ends what was scheduled where a source that became shorter ends', async () => {
    const { context, player, advance, settle } = setup()
    const { source } = fakeSource({ end: 3 })
    player.start(source, 0)
    await settle()
    advance(60)
    player.elapsed()
    advance(150)
    const before = [...context.nodes]
    source.end = 0.05
    player.changed()
    await settle()
    expect(context.nodes).toHaveLength(before.length)
    expect(before.every(({ stops }) => stops.length === 1 && stops[0]! <= context.currentTime + 1e-9)).toBe(true)
    player.stop()
  })

  it('follows a loop that changes while wall time leads after a failure', async () => {
    const { context, player, advance, settle } = setup()
    const { source } = fakeSource({ loop: { from: 0, to: 1 }, end: 5 })
    player.start(source, 0)
    await settle()
    advance(1000)
    player.elapsed()
    context.setState('suspended')
    advance(660)
    expect(player.position()).toBeCloseTo(player.elapsed()! - 1, 9)
    const at = player.position()!
    source.loop = null
    player.changed()
    advance(1000)
    expect(player.position()).toBeCloseTo(at + 1, 9)
    player.stop()
  })

  it('plays without sound, and says so, where the page can make no context', async () => {
    let wall = 0
    const failures: string[] = []
    const player = new SoundPlayer({
      context: () => {
        throw new Error('no output')
      },
      now: () => wall,
      onFailure: (why) => failures.push(why),
    })
    const { source, asked } = fakeSource({ loop: { from: 1, to: 2 } })
    player.start(source, 1.5)
    wall += 1080
    expect(player.position()).toBeCloseTo(1.5, 9)
    expect(failures).toEqual(['failed'])
    await Promise.resolve()
    expect(asked).toHaveLength(0)
    player.setMuted(true)
    player.stop()
    expect(player.position()).toBeNull()
    player.close()
  })

  it('hears nothing of what is outside a loop, also at another rate', async () => {
    const rate = 8000
    const samples = Float32Array.from({ length: 3 * rate }, (_, index) => (index >= rate && index < 1.5 * rate ? 0 : 1))
    const { player, advance, settle, chunks } = setup()
    player.start({ ...wholeSound(samples, 1, rate), loop: { from: 1, to: 1.5 } }, 1.2)
    await settle()
    advance(60)
    player.elapsed()
    expect(chunks.length).toBeGreaterThan(2)
    expect(Math.max(...chunks.flatMap((chunk) => [...chunk.samples].map(Math.abs)))).toBe(0)
    // A loop of whole waves goes on over its end as if it were one sound.
    const wave = (at: number) => Math.sin(2 * Math.PI * 400 * at)
    player.start({ ...wholeSound(samples.map((_, index) => (index >= rate && index < 1.5 * rate ? wave(index / rate) : 1)), 1, rate), loop: { from: 1, to: 1.5 } }, 1.2)
    const count = chunks.length
    await settle()
    for (const { at, samples: heard } of chunks.slice(count)) expect(Math.max(...heard.map((sample, index) => Math.abs(sample - wave(at + index / RATE))))).toBeLessThan(2e-3)
    player.stop()
  })

  describe('with time of its own', () => {
    afterEach(() => vi.useRealTimers())

    it('plays a short sound though nobody asks where it is', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { context, player, chunks } = setup()
      player.start(wholeSound(new Float32Array(RATE / 10).fill(1), 1, RATE), 0)
      for (let count = 0; count < 20; count += 1) {
        context.currentTime += 0.01
        await vi.advanceTimersByTimeAsync(10)
      }
      expect(chunks.map(({ samples }) => samples.length)).toEqual([RATE / 10])
      player.stop()
      expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
    })

    it('keeps no more than what may still be heard while the output does not run', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { context, player, advance } = setup()
      context.state = 'suspended'
      player.start(fakeSource().source, 0)
      for (let count = 0; count < 100; count += 1) {
        advance(250)
        await vi.advanceTimersByTimeAsync(250)
      }
      expect((player as unknown as { stream: { waiting: unknown[] } }).stream.waiting.length).toBeLessThanOrEqual(5)
      player.stop()
    })
  })
})
