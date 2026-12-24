import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KIT_UI_CATALOGS, createKitStrings } from '../editor'
import { Microphone, MicrophoneError, microphoneFailure } from './index'

const RATE = 48_000
const BLOCK = 1024
const WORKLET = 'https://kit.example/microphone.js'

class FakeNode {
  static all: FakeNode[] = []
  port = { onmessage: null as ((event: { data: unknown }) => void) | null, posted: [] as unknown[], postMessage: (message: unknown) => this.port.posted.push(message) }
  connected: unknown[] = []
  constructor(
    readonly context: unknown,
    readonly name: string,
    readonly options: AudioWorkletNodeOptions,
  ) {
    FakeNode.all.push(this)
  }
  connect(to: unknown) {
    this.connected.push(to)
  }
  disconnect() {
    this.connected = []
  }
}

function fakeTrack(latency?: number) {
  const target = new EventTarget() as EventTarget & Record<string, unknown>
  return Object.assign(target, { label: 'Desk', stopped: 0, getSettings: () => ({ latency }), stop: () => void ((target.stopped as number) += 1) }) as unknown as EventTarget & { label: string; stopped: number }
}

function setup({ latency, refuse, added = async () => undefined }: { latency?: number; refuse?: string; added?: () => Promise<void> } = {}) {
  FakeNode.all = []
  const track = fakeTrack(latency)
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const asked: MediaStreamConstraints[] = []
  const getUserMedia = async (constraints: MediaStreamConstraints) => {
    asked.push(constraints)
    if (refuse) throw Object.assign(new Error(`it is ${refuse}`), { name: refuse })
    return stream
  }
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'a', label: 'Desk' }, { kind: 'audioinput', deviceId: 'b', label: '' }, { kind: 'videoinput', deviceId: 'c', label: 'Camera' }] } })
  vi.stubGlobal('AudioWorkletNode', FakeNode)
  const modules: string[] = []
  const context = Object.assign(new EventTarget(), {
    state: 'running',
    currentTime: 0,
    sampleRate: RATE,
    outputLatency: 0.02,
    baseLatency: 0.005,
    destination: {},
    resume: async () => undefined,
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    audioWorklet: {
      addModule: async (url: string) => {
        modules.push(url)
        return added()
      },
    },
  })
  /** The worklet hears `value` for `blocks` blocks, and time goes on. */
  const hear = (value: number, blocks = 1) => {
    for (let count = 0; count < blocks; count += 1) {
      const at = context.currentTime
      context.currentTime += BLOCK / RATE
      FakeNode.all.at(-1)!.port.onmessage?.({ data: { at, samples: new Float32Array(BLOCK).fill(value) } })
    }
  }
  return { context: context as unknown as AudioContext & { currentTime: number; state: string }, track, asked, modules, hear }
}

afterEach(() => vi.unstubAllGlobals())

describe('Microphone', () => {
  it('asks for the sound as it is, and says when it was sung', async () => {
    const { context, track, asked, hear } = setup({ latency: 0.01 })
    context.currentTime = 5
    const microphone = await Microphone.open(context, { worklet: WORKLET, device: 'a' })
    expect(asked).toEqual([{ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1, deviceId: { exact: 'a' } } }])
    expect(microphone.name).toBe('Desk')
    hear(0.5)
    expect(microphone.level()).toBe(0.5)
    expect(microphone.level()).toBe(0)
    // Heard before it records: not in the take.
    const from = context.currentTime
    microphone.record()
    hear(0.25, 3)
    expect(microphone.recorded).toBeCloseTo((3 * BLOCK) / RATE, 9)
    const pending = microphone.stop()
    // What is sung at the stop is on its way for 30 ms: two blocks more.
    hear(0.125, 5)
    const take = (await pending)!
    expect(take.rate).toBe(RATE)
    expect(take.frames).toBe(5 * BLOCK)
    expect(take.at).toBeCloseTo(from - 0.03, 9)
    expect(take.wav()).toHaveLength(44 + 5 * BLOCK * 3)
    expect(take.wav(BLOCK, BLOCK + 10)).toHaveLength(44 + 30)
    expect(await microphone.stop()).toBeNull()
    microphone.close()
    expect(track.stopped).toBe(1)
    expect(FakeNode.all[0]!.port.posted).toEqual(['close'])
    expect(FakeNode.all[0]!.connected).toEqual([])
  })

  it('loads the worklet once for a context, and again after a failure', async () => {
    let fails = true
    const { context, track, modules } = setup({
      added: async () => {
        if (fails) throw new Error('no such file')
      },
    })
    await expect(Microphone.open(context, { worklet: WORKLET })).rejects.toMatchObject({ reason: 'unsupported', message: 'no such file' })
    expect(track.stopped).toBe(1)
    fails = false
    await Microphone.open(context, { worklet: WORKLET })
    await Microphone.open(context, { worklet: WORKLET })
    expect(modules).toEqual([WORKLET, WORKLET])
  })

  it.each([
    ['NotAllowedError', 'refused'],
    ['NotFoundError', 'missing'],
    ['OverconstrainedError', 'missing'],
    ['NotReadableError', 'busy'],
    ['TypeError', 'unsupported'],
  ])('says why there is none: %s is %s', async (refuse, reason) => {
    const { context } = setup({ refuse })
    const error = await Microphone.open(context, { worklet: WORKLET }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(MicrophoneError)
    expect(error).toMatchObject({ reason })
    const key = `microphone${reason[0]!.toUpperCase()}${reason.slice(1)}`
    expect(microphoneFailure(error, createKitStrings({}, 'zh-CN'))).toBe(KIT_UI_CATALOGS['zh-CN']![key])
    expect(microphoneFailure(error, createKitStrings({}, 'en-US'))).toBe(KIT_UI_CATALOGS['en-US']![key])
  })

  it('is unsupported where the page has no microphone or no worklets', async () => {
    const { context } = setup()
    await expect(Microphone.open({ ...context, state: 'running', audioWorklet: undefined } as unknown as AudioContext, { worklet: WORKLET })).rejects.toMatchObject({ reason: 'unsupported' })
    vi.stubGlobal('navigator', {})
    await expect(Microphone.open(context, { worklet: WORKLET })).rejects.toMatchObject({ reason: 'unsupported' })
    expect(await Microphone.devices()).toEqual([])
  })

  it('names the microphones that may be used', async () => {
    setup()
    expect(await Microphone.devices()).toEqual([{ id: 'a', name: 'Desk' }])
  })

  it('begins a take where it was asked to, though blocks from before are still on their way', async () => {
    const { context } = setup()
    const microphone = await Microphone.open(context, { worklet: WORKLET })
    context.currentTime = 2
    microphone.record()
    const post = (at: number, value: number) => FakeNode.all.at(-1)!.port.onmessage?.({ data: { at, samples: new Float32Array(BLOCK).fill(value) } })
    post(2 - (2 * BLOCK) / RATE, 0.9)
    post(2 - 100 / RATE, 0.5)
    post(2 + (BLOCK - 100) / RATE, 0.5)
    const take = (await microphone.stop())!
    expect(take.frames).toBe(2 * BLOCK - 100)
    expect(take.at).toBeCloseTo(2 - 0.02, 9)
    expect(new DataView(take.wav(0, 1).buffer).getInt16(45, true) / 0x8000).toBeCloseTo(0.5, 3)
  })

  it('says when a take was sung by the latency there was then, though the output changes', async () => {
    const { context, hear } = setup()
    const microphone = await Microphone.open(context, { worklet: WORKLET })
    context.currentTime = 10
    microphone.record()
    hear(0.5, 2)
    ;(context as unknown as { outputLatency: number }).outputLatency = 0.2
    const pending = microphone.stop()
    hear(0.5, 12)
    expect((await pending)!.at).toBeCloseTo(10 - 0.02, 9)
  })

  it('keeps one take at a time, and gives it to each who stops it', async () => {
    const { context, hear } = setup()
    const microphone = await Microphone.open(context, { worklet: WORKLET })
    microphone.record()
    hear(0.5, 2)
    expect(() => microphone.record()).toThrow('records already')
    const both = [microphone.stop(), microphone.stop()]
    hear(0.5, 3)
    const [one, other] = await Promise.all(both)
    expect(one!.frames).toBeGreaterThanOrEqual(2 * BLOCK)
    expect(other).toBe(one)
    microphone.record()
    microphone.close()
    await microphone.stop()
    expect(() => microphone.record()).toThrow('closed')
  })

  it('lets go of the microphone when it is called off, whatever it waits for', async () => {
    const { context, track } = setup({ added: () => new Promise(() => undefined) })
    const loading = new AbortController()
    const opening = Microphone.open(context, { worklet: WORKLET, signal: loading.signal })
    await new Promise((resolve) => setImmediate(resolve))
    loading.abort(new Error('called off'))
    await expect(opening).rejects.toThrow('called off')
    expect(track.stopped).toBe(1)

    // While the person is asked: what they allow later is let go of too.
    let allow = () => {}
    const late = fakeTrack()
    const stream = { getTracks: () => [late], getAudioTracks: () => [late] }
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => new Promise((resolve) => (allow = () => resolve(stream))) } })
    const asking = new AbortController()
    const asked = Microphone.open(context, { worklet: WORKLET, signal: asking.signal })
    asking.abort(new Error('called off'))
    await expect(asked).rejects.toThrow('called off')
    expect(late.stopped).toBe(0)
    allow()
    await new Promise((resolve) => setImmediate(resolve))
    expect(late.stopped).toBe(1)
  })

  it('does not open a microphone that went away meanwhile', async () => {
    const { context, track } = setup({ added: async () => void Object.assign(track, { readyState: 'ended' }) })
    await expect(Microphone.open(context, { worklet: WORKLET })).rejects.toMatchObject({ reason: 'missing' })
    expect(track.stopped).toBe(1)
  })

  it('tells when it is lost, and keeps what was recorded', async () => {
    const { context, track, hear } = setup()
    let lost = 0
    const microphone = await Microphone.open(context, { worklet: WORKLET, onLost: () => (lost += 1) })
    context.state = 'suspended'
    context.dispatchEvent(new Event('statechange'))
    expect(lost).toBe(0)
    context.state = 'running'
    microphone.record()
    hear(0.5, 2)
    track.dispatchEvent(new Event('ended'))
    expect(lost).toBe(1)
    const take = (await microphone.stop())!
    expect(take.frames).toBe(2 * BLOCK)
    microphone.close()
    track.dispatchEvent(new Event('ended'))
    expect(lost).toBe(1)
  })
})

describe('the worklet of the microphone', () => {
  function processor() {
    const code = readFileSync(fileURLToPath(new URL('./microphone.worklet.js', import.meta.url)), 'utf8')
    const posted: { at: number; samples: Float32Array }[] = []
    let made: new () => { port: { onmessage: (event: object) => void }; process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean }
    const world = vm.createContext({
      Float32Array,
      currentTime: 0,
      sampleRate: RATE,
      AudioWorkletProcessor: class {
        port = { postMessage: (message: { at: number; samples: Float32Array }) => posted.push(message), onmessage: null }
      },
      registerProcessor: (name: string, one: typeof made) => {
        expect(name).toBe('kition-microphone')
        made = one
      },
    })
    vm.runInContext(code, world)
    return { one: new made!(), posted, world: world as { currentTime: number } }
  }

  it('sends blocks with the time they begin at, whatever the size of what it is given', () => {
    const { one, posted, world } = processor()
    const sizes = [128, 128, 1000, 3000, 128]
    let next = 0
    for (const size of sizes) {
      world.currentTime = next / RATE
      const out = new Float32Array(size).fill(0)
      expect(one.process([[Float32Array.from({ length: size }, (_, index) => next + index)]], [[out]])).toBe(true)
      expect(out.every((sample) => sample === 0)).toBe(true)
      next += size
    }
    expect(posted).toHaveLength(Math.floor(next / BLOCK))
    for (const [index, { at, samples }] of posted.entries()) {
      expect(at).toBeCloseTo((index * BLOCK) / RATE, 9)
      expect(samples[0]).toBe(index * BLOCK)
      expect(samples.at(-1)).toBe(index * BLOCK + BLOCK - 1)
    }
  })

  it('counts the time in which the microphone gives nothing as silence, and ends when it is closed', () => {
    const { one, posted } = processor()
    for (let count = 0; count < 8; count += 1) one.process([[]], [[new Float32Array(128)]])
    expect(posted).toHaveLength(1)
    expect(posted[0]!.samples.every((sample) => sample === 0)).toBe(true)
    one.port.onmessage({ data: 'close' })
    expect(one.process([[]], [[new Float32Array(128)]])).toBe(false)
  })
})
