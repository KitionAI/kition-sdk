import type { SoundSource } from './source.ts'

const CHUNK_SECONDS = 0.5
const LOOKAHEAD_SECONDS = 1.2
const START_DELAY_SECONDS = 0.08
/** How far the context's clock must move after a play starts before it leads: a context without a working device can move one render quantum and stop. */
const MOVING_SECONDS = 0.05
/** An audio clock that stands still this long hands over to wall time. */
const STALL_SECONDS = 1

/** Why the sound of a play stopped while its time goes on: the output is gone, or takes no more samples. */
export type SoundFailure = 'failed' | 'stalled'

/** The parts of an `AudioContext` the player uses (a fake one in tests). */
export type SoundContext = Pick<AudioContext, 'state' | 'currentTime' | 'outputLatency' | 'sampleRate' | 'destination' | 'createGain' | 'createBuffer' | 'createBufferSource' | 'addEventListener' | 'resume' | 'suspend' | 'close'>

/** A stretch as it was scheduled: the part of it that is heard. */
export type HeardChunk<Source extends SoundSource = SoundSource> = {
  source: Source
  /** Where in the source it begins, in seconds. */
  at: number
  /** The time on the context's clock at which it begins to be heard. */
  when: number
  rate: number
  /** The channels of each frame side by side. */
  samples: Float32Array
}

export type SoundPlayerOptions<Source extends SoundSource = SoundSource> = {
  muted?: boolean
  /** Makes the context (a real `AudioContext` by default). */
  context?: () => SoundContext
  /** Wall time in milliseconds (`performance.now` by default). */
  now?: () => number
  /** Hears why the sound stopped while the play goes on without it. */
  onFailure?: (why: SoundFailure, source: Source) => void
}

/** A stretch that was read; `heard` is where in the source it begins. */
type Chunk = { at: number; channels: number; rate: number; samples: Float32Array }

/** One play's sound: chunks scheduled from `from` on the shared context. */
type Stream<Source> = {
  source: Source
  from: number
  /** Wall time (ms) at which `from` is heard while the wall clock leads. */
  wallOrigin: number
  /** The context time at which `from` is heard; set once the context's clock moves. */
  audioOrigin: number | null
  /** The context's clock when the play started: the audio clock leads only once it has moved from here. */
  startedAt: number
  /** The audio clock's last reading, and the wall time it last moved. */
  seen: { at: number; wall: number }
  /** Set when the audio clock failed or stalled: wall time leads from then on, without sound. */
  stalled: boolean
  /** Where the next stretch is read. */
  next: number
  /** Counts the times the source changed: what was asked for before is not heard. */
  edition: number
  stopped: boolean
  pumping: boolean
  timer: ReturnType<typeof setTimeout> | null
  waiting: Chunk[]
  nodes: Set<AudioBufferSourceNode>
  /** Scheduled before the source changed: heard until the first new stretch is. */
  old: Set<AudioBufferSourceNode>
}

/**
 * Plays a sound that is read piece by piece, as an engine mixes it: half a second at a time, scheduled
 * a little ahead on one WebAudio context. The context's clock is the clock of the play (`elapsed`), so
 * a picture follows the sound; `onChunk` hears every chunk as it is scheduled, so a meter reads the
 * samples that are heard.
 *
 * Make it inside a play gesture, and call `resume()` in every later one: WebKit (Safari and WebKit
 * web views) starts a context suspended and runs it only after `resume()` in a gesture. The clock
 * starts at once, on wall time, and moves to the audio clock when the context runs and its clock
 * moves, going on from where wall time had got to; chunks read meanwhile wait for it. An audio
 * clock that stops running, or stands still for a second, hands back to wall time from where the
 * sound got to, stops the sound, and says why.
 */
export class SoundPlayer<Source extends SoundSource = SoundSource> {
  /** The context it plays on, for what is to share its clock: a `Microphone`. */
  readonly context: AudioContext
  /** Set while something else needs the context, as a microphone does: it is not suspended between two plays then. */
  awake = false
  /** Hears each chunk as it is scheduled. */
  onChunk: ((chunk: HeardChunk<Source>) => void) | null = null
  /** Hears that nothing scheduled so far is heard from this context time on: a stop, a new play, or a source that changed. */
  onSilence: ((when: number) => void) | null = null
  private readonly gain: GainNode
  private readonly now: () => number
  private readonly onFailure: (why: SoundFailure, source: Source) => void
  private stream: Stream<Source> | null = null
  private suspending: ReturnType<typeof setTimeout> | null = null

  constructor(options: SoundPlayerOptions<Source> = {}) {
    this.now = options.now ?? (() => performance.now())
    this.onFailure = options.onFailure ?? (() => undefined)
    this.context = (options.context ?? (() => new AudioContext()))() as AudioContext
    this.gain = this.context.createGain()
    this.gain.gain.value = options.muted ? 0 : 1
    this.gain.connect(this.context.destination)
    this.context.addEventListener('statechange', () => this.check())
    this.resume()
  }

  /** Inside a gesture: the only place WebKit lets a context start. */
  resume() {
    if (this.suspending != null) clearTimeout(this.suspending)
    this.suspending = null
    if (this.context.state !== 'running') void this.context.resume().catch(() => undefined)
  }

  /** The context's clock, which `when` of a chunk is on. */
  get currentTime() {
    return this.context.currentTime
  }

  /**
   * The context time of the sound reaching the speakers now: the clock less the output's latency
   * (`outputLatency`, where the browser has it), so a meter does not lead what is heard.
   */
  get heardTime() {
    const latency = this.context.outputLatency
    return this.context.currentTime - (Number.isFinite(latency) && latency > 0 ? latency : 0)
  }

  /** Plays `source` from `from` (seconds) on, in place of what plays. */
  start(source: Source, from: number) {
    this.stop()
    this.resume()
    const now = this.now()
    this.stream = {
      source,
      from,
      wallOrigin: now + START_DELAY_SECONDS * 1000,
      audioOrigin: null,
      startedAt: this.context.currentTime,
      seen: { at: -1, wall: now },
      stalled: false,
      next: from,
      edition: 0,
      stopped: false,
      pumping: false,
      timer: null,
      waiting: [],
      nodes: new Set(),
      old: new Set(),
    }
    this.check()
    void this.pump(this.stream)
  }

  /**
   * The source sounds different from now on (an edit while it plays): it is read again from where the
   * play is. What was scheduled before is heard until the new sound is there.
   */
  changed() {
    const { stream } = this
    if (!stream || stream.stalled) return
    stream.edition += 1
    stream.next = stream.from + (this.elapsed() ?? 0)
    stream.waiting = []
    for (const node of stream.nodes) stream.old.add(node)
    stream.nodes.clear()
    if (stream.timer != null) clearTimeout(stream.timer)
    stream.timer = null
    void this.pump(stream)
  }

  /** Seconds played on wall time since `from` was due. */
  private wallPlayed(stream: Stream<Source>) {
    return Math.max(0, (this.now() - stream.wallOrigin) / 1000)
  }

  /**
   * Follows the context: ties the audio clock to the time already played once the context runs
   * and its clock moves (a context without a working output device can say it runs while its
   * clock stands still, and the picture must not wait for it), and gives the clock back to wall
   * time when an anchored context stops running or stands still.
   */
  private check() {
    const { stream } = this
    if (!stream || stream.stopped || stream.stalled) return
    const now = this.now()
    const time = this.context.currentTime
    if (stream.audioOrigin == null) {
      if (this.context.state !== 'running' || time - stream.startedAt < MOVING_SECONDS) return
      const played = this.wallPlayed(stream)
      stream.audioOrigin = time - played + (played > 0 ? 0 : START_DELAY_SECONDS)
      stream.seen = { at: time, wall: now }
      // What was read while wall time led is heard now, from where the picture is.
      const { waiting } = stream
      stream.waiting = []
      for (const chunk of waiting) this.schedule(stream, chunk)
      return
    }
    const played = Math.max(0, stream.seen.at - stream.audioOrigin)
    if (this.context.state !== 'running') return this.giveUp(stream, played, 'failed')
    if (time !== stream.seen.at) stream.seen = { at: time, wall: now }
    else if (now - stream.seen.wall >= STALL_SECONDS * 1000) this.giveUp(stream, played, 'stalled')
  }

  /** The sound stops; wall time goes on from `played`, where the sound got to. */
  private giveUp(stream: Stream<Source>, played: number, why: SoundFailure) {
    stream.stalled = true
    stream.wallOrigin = this.now() - played * 1000
    this.silence(stream)
    this.onFailure(why, stream.source)
  }

  /** How many seconds of the play are over; `null` when nothing plays. */
  elapsed(): number | null {
    const { stream } = this
    if (!stream) return null
    this.check()
    if (stream.audioOrigin != null && !stream.stalled) return Math.max(0, stream.seen.at - stream.audioOrigin)
    return this.wallPlayed(stream)
  }

  /** The context time at which `at` (seconds in the source) is due; `null` while the audio clock does not lead. */
  timeOf(at: number): number | null {
    const { stream } = this
    if (!stream || stream.audioOrigin == null || stream.stalled) return null
    return stream.audioOrigin + (at - stream.from)
  }

  setMuted(muted: boolean) {
    this.gain.gain.setTargetAtTime(muted ? 0 : 1, this.context.currentTime, 0.02)
  }

  /** Schedules a chunk on the audio clock; the part already past is dropped, so the sound never drifts. */
  private schedule(stream: Stream<Source>, { at, channels, rate, samples }: Chunk) {
    if (stream.audioOrigin == null) return
    const frames = Math.floor(samples.length / channels)
    const due = stream.audioOrigin + (at - stream.from)
    const late = Math.max(0, this.context.currentTime - due)
    const skip = Math.round(late * rate)
    if (skip >= frames) return
    const when = due + late
    const heard = samples.subarray(skip * channels)
    const buffer = this.context.createBuffer(channels, frames - skip, rate)
    for (let channel = 0; channel < channels; channel += 1) {
      const data = buffer.getChannelData(channel)
      for (let index = 0; index < data.length; index += 1) data[index] = heard[index * channels + channel] ?? 0
    }
    const node = this.context.createBufferSource()
    node.buffer = buffer
    node.connect(this.gain)
    this.replace(stream, when)
    node.start(when)
    stream.nodes.add(node)
    node.onended = () => stream.nodes.delete(node)
    this.onChunk?.({ source: stream.source, at: at + skip / rate, when, rate, samples: heard })
  }

  /** What was scheduled before the source changed ends here. */
  private replace(stream: Stream<Source>, when: number) {
    if (!stream.old.size) return
    for (const node of stream.old) {
      node.onended = () => node.disconnect()
      try {
        node.stop(when)
      } catch {
        // It has ended.
      }
    }
    stream.old.clear()
    this.onSilence?.(when)
  }

  /** Keeps about a second of sound read ahead of the clock. */
  private async pump(stream: Stream<Source>) {
    if (stream.pumping || stream.stopped || stream.stalled) return
    stream.pumping = true
    const { source } = stream
    const channels = source.channels ?? 2
    const end = source.end ?? Infinity
    try {
      const rate = await Promise.resolve(source.rate).catch(() => 0)
      while (rate > 0 && !stream.stopped && !stream.stalled && stream.next < end && stream.next < stream.from + (this.elapsed() ?? 0) + LOOKAHEAD_SECONDS) {
        const { edition, next: at } = stream
        const frames = Math.round(Math.min(CHUNK_SECONDS, end - at) * rate)
        stream.next += CHUNK_SECONDS
        if (frames <= 0) break
        const samples = await this.read(source, at, frames)
        if (stream.stopped || stream.stalled || edition !== stream.edition) continue
        this.check()
        if (!samples?.length) this.replace(stream, this.context.currentTime)
        // Until the audio clock leads, the chunk waits rather than being lost.
        else if (stream.audioOrigin == null) stream.waiting.push({ at, channels, rate, samples })
        else this.schedule(stream, { at, channels, rate, samples })
      }
    } finally {
      stream.pumping = false
    }
    if (!stream.stopped && !stream.stalled) stream.timer = setTimeout(() => void this.pump(stream), (CHUNK_SECONDS * 1000) / 2)
  }

  private async read(source: Source, at: number, frames: number) {
    try {
      return await source.read(at, frames)
    } catch {
      return null
    }
  }

  private silence(stream: Stream<Source>) {
    if (stream.timer != null) clearTimeout(stream.timer)
    stream.timer = null
    stream.waiting = []
    for (const node of [...stream.nodes, ...stream.old]) {
      try {
        node.stop()
      } catch {
        // Not started yet.
      }
      node.disconnect()
    }
    stream.nodes.clear()
    stream.old.clear()
    this.onSilence?.(this.context.currentTime)
  }

  /** Stops the current play's sound at once; the context is suspended until the next play, unless one starts at once. */
  stop() {
    const { stream } = this
    if (!stream) return
    this.stream = null
    stream.stopped = true
    this.silence(stream)
    if (this.suspending != null) clearTimeout(this.suspending)
    this.suspending = setTimeout(() => {
      this.suspending = null
      if (!this.stream && !this.awake && this.context.state === 'running') void this.context.suspend().catch(() => undefined)
    }, 0)
  }

  close() {
    this.stop()
    if (this.suspending != null) clearTimeout(this.suspending)
    void this.context.close().catch(() => undefined)
  }
}
