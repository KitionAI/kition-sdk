import { Pcm24 } from './wav.ts'

/** Why there is no microphone: it may not be used, there is none, another program has it, or the page cannot record. */
export type MicrophoneProblem = 'refused' | 'missing' | 'busy' | 'unsupported'

export class MicrophoneError extends Error {
  readonly reason: MicrophoneProblem

  constructor(reason: MicrophoneProblem, cause?: unknown) {
    super(cause instanceof Error ? cause.message : `the microphone is ${reason}`, { cause })
    this.name = 'MicrophoneError'
    this.reason = reason
  }
}

const REASONS: Readonly<Record<string, MicrophoneProblem>> = {
  NotAllowedError: 'refused',
  SecurityError: 'refused',
  NotFoundError: 'missing',
  OverconstrainedError: 'missing',
  NotReadableError: 'busy',
  AbortError: 'busy',
}

/** Why there is no microphone, in a sentence for the person; `t` has the shell's strings (`createKitStrings`). */
export function microphoneFailure(error: unknown, t: (key: string) => string): string {
  const reason = error instanceof MicrophoneError ? error.reason : 'unsupported'
  return t(`microphone${reason[0]!.toUpperCase()}${reason.slice(1)}`)
}

export type MicrophoneDevice = { id: string; name: string }

export type MicrophoneOptions = {
  /**
   * Where the page has the worklet: what `@kition/kit-editor/sound/microphone.js` with `?url&no-inline`
   * imports. It is a file, as the pages kits run in allow no script that is not (their Content-Security-Policy).
   */
  worklet: string
  /** One of `Microphone.devices()`; the system's own choice when not given. */
  device?: string
  /** Hears that it is gone: unplugged, no longer allowed, or the context stopped. What was recorded is still there to `stop()`. */
  onLost?: () => void
}

/** What was recorded, in one channel. */
export type MicrophoneTake = {
  rate: number
  frames: number
  /**
   * When its first sample was sung, on the context's clock: what was heard then was scheduled for this
   * time. The way out to the loudspeaker and in from the microphone is taken off.
   */
  at: number
  /** The WAV file (24 bits) of the frames from `from` up to `to`; all of them when not given. */
  wav: (from?: number, to?: number) => Uint8Array
}

type Block = { at: number; samples: Float32Array }
type Taking = { sound: Pcm24; first: number | null; over: { until: number; done: () => void } | null }

const NODE = 'kition-microphone'
/** How much longer than the sound's way the last of it is waited for (milliseconds): the context may have stopped. */
const PATIENCE = 300
/** The contexts that have the worklet, or are getting it. */
const loaded = new WeakMap<BaseAudioContext, Promise<void>>()

function load(context: AudioContext, worklet: string): Promise<void> {
  let loading = loaded.get(context)
  if (!loading) {
    loading = context.audioWorklet.addModule(worklet)
    loaded.set(context, loading)
    loading.catch(() => loaded.delete(context))
  }
  return loading
}

const positive = (seconds: number | undefined) => (seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds : 0)

/**
 * The microphone on the context a song or a film plays on, so that what is sung to it has the same
 * clock: a take says when it was sung, and lies under what was heard then. The microphone gives
 * the sound as it is, without what a call does to a voice (echo, noise and level are left alone).
 *
 * `open` asks the person for it, once for each time it is needed; the browser shows that it is on until
 * `close`. Open it inside a gesture. The context has to run on: a `SoundPlayer` is kept `awake`.
 */
export class Microphone {
  private readonly context: AudioContext
  private readonly stream: MediaStream
  private readonly heard: MediaStreamAudioSourceNode
  private readonly node: AudioWorkletNode
  private readonly onLost: () => void
  private taking: Taking | null = null
  private peak = 0
  private closed = false

  /** The microphones there are. Their names are known once one was allowed; before, `[]`. */
  static async devices(): Promise<MicrophoneDevice[]> {
    const all = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? []
    return all.filter(({ kind, deviceId, label }) => kind === 'audioinput' && deviceId && label).map(({ deviceId, label }) => ({ id: deviceId, name: label }))
  }

  static async open(context: AudioContext, options: MicrophoneOptions): Promise<Microphone> {
    if (context.state !== 'running') void context.resume().catch(() => undefined)
    // Neither is there on a page that is not secure.
    if (!navigator.mediaDevices?.getUserMedia || !context.audioWorklet) throw new MicrophoneError('unsupported')
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
          ...(options.device ? { deviceId: { exact: options.device } } : {}),
        },
      })
    } catch (error) {
      throw new MicrophoneError(REASONS[(error as DOMException | null)?.name ?? ''] ?? 'unsupported', error)
    }
    try {
      await load(context, options.worklet)
      return new Microphone(context, stream, options.onLost ?? (() => undefined))
    } catch (error) {
      for (const track of stream.getTracks()) track.stop()
      throw new MicrophoneError('unsupported', error)
    }
  }

  private constructor(context: AudioContext, stream: MediaStream, onLost: () => void) {
    this.context = context
    this.stream = stream
    this.onLost = onLost
    this.heard = context.createMediaStreamSource(stream)
    this.node = new AudioWorkletNode(context, NODE, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' })
    this.node.port.onmessage = ({ data }: MessageEvent<Block>) => this.take(data)
    this.heard.connect(this.node)
    // It gives no sound; a node that leads nowhere is not run by every browser.
    this.node.connect(context.destination)
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', this.lose)
    context.addEventListener('statechange', this.follow)
  }

  /** The name of the one that is open. */
  get name(): string {
    return this.stream.getAudioTracks()[0]?.label ?? ''
  }

  /** The highest level since the last look, 0 to 1. */
  level(): number {
    const { peak } = this
    this.peak = 0
    return peak
  }

  /** How long something is sung after what it is sung to was scheduled, and until it is here: seconds. */
  private get way(): number {
    const { context } = this
    const settings = this.stream.getAudioTracks()[0]?.getSettings() as (MediaTrackSettings & { latency?: number }) | undefined
    return (positive(context.outputLatency) || positive(context.baseLatency)) + positive(settings?.latency)
  }

  /** Keeps what it hears from now on. */
  record(): void {
    this.taking = { sound: new Pcm24(), first: null, over: null }
  }

  /** How long it has recorded, in seconds. */
  get recorded(): number {
    return (this.taking?.sound.frames ?? 0) / this.context.sampleRate
  }

  /** Ends the recording, with what is sung at this moment still in it. `null` when it does not record. */
  async stop(): Promise<MicrophoneTake | null> {
    const { taking, way } = this
    if (!taking) return null
    if (!this.closed) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await new Promise<void>((done) => {
        taking.over = { until: this.context.currentTime + way, done }
        timer = setTimeout(done, way * 1000 + PATIENCE)
      })
      clearTimeout(timer)
    }
    if (this.taking === taking) this.taking = null
    const { sound, first } = taking
    const rate = this.context.sampleRate
    return { rate, frames: sound.frames, at: (first ?? this.context.currentTime) - way, wav: (from, to) => sound.wav(rate, from, to) }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.context.removeEventListener('statechange', this.follow)
    for (const track of this.stream.getTracks()) {
      track.removeEventListener('ended', this.lose)
      track.stop()
    }
    this.node.port.onmessage = null
    this.node.port.postMessage('close')
    this.heard.disconnect()
    this.node.disconnect()
    this.taking?.over?.done()
  }

  private take({ at, samples }: Block): void {
    for (const sample of samples) this.peak = Math.max(this.peak, Math.abs(sample))
    const { taking } = this
    if (!taking) return
    taking.first ??= at
    taking.sound.push(samples)
    if (!taking.over || at + samples.length / this.context.sampleRate < taking.over.until) return
    this.taking = null
    taking.over.done()
  }

  private readonly lose = () => {
    if (!this.closed) this.onLost()
  }

  private readonly follow = () => {
    if (this.taking && this.context.state !== 'running') this.lose()
  }
}
