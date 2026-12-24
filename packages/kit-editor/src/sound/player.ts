import { Resampler } from './resample.ts'
import { readAround, type SoundSource } from './source.ts'

const CHUNK_SECONDS = 0.5
const LOOKAHEAD_SECONDS = 1.2
const START_DELAY_SECONDS = 0.08
/** How far the context's clock must move after a play starts before it leads: a context without a working device can move one render quantum and stop. */
const MOVING_SECONDS = 0.05
/** An audio clock that stands still this long hands over to wall time. */
const STALL_SECONDS = 1
/** How often the context's clock is looked at until it leads (milliseconds), and for how long (seconds): a short sound is over before the next stretch is read. */
const FOLLOW_MS = 20
const FOLLOW_SECONDS = 2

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
  /** The rate of the context. */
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

/** A stretch that was read, at the rate of the context: `played` into the play, `at` in the source (both in frames). */
type Chunk = { played: number; at: number; channels: number; samples: Float32Array }

/** Where in the source a play was when it was `since` in, and the stretch it goes round from there on, in frames. */
type Course = { base: number; since: number; loop: { from: number; to: number } | null }

/** One play's sound: chunks scheduled one after another on the shared context. Places are counted in the frames of its rate. */
type Stream<Source> = {
  source: Source
  course: Course
  /** The course before the source last changed: what is heard is still on it for as long as the output takes. */
  before: Course | null
  /** Wall time (ms) at which the play begins to be heard while the wall clock leads. */
  wallOrigin: number
  /** The context time at which it does; set once the context's clock moves. */
  audioOrigin: number | null
  /** The context's clock when the play started: the audio clock leads only once it has moved from here. */
  startedAt: number
  /** The audio clock's last reading, and the wall time it last moved. */
  seen: { at: number; wall: number }
  /** How much of the play was heard at the last look: it never goes back, also when the output's latency grows. */
  heard: number
  /** Set when the audio clock failed or stalled: wall time leads from then on, without sound. */
  stalled: boolean
  /** How far into the play the next stretch is. */
  next: number
  /** What brings the source to the rate of the context, when it has another. */
  resampler: Resampler | null
  /** Counts the times the source changed: what was asked for before is not heard. */
  edition: number
  stopped: boolean
  pumping: boolean
  timer: ReturnType<typeof setTimeout> | null
  /** Looks at the context's clock until it leads. */
  following: ReturnType<typeof setTimeout> | null
  waiting: Chunk[]
  nodes: Set<AudioBufferSourceNode>
  /** Scheduled before the source changed: heard until the first new stretch is. */
  old: Set<AudioBufferSourceNode>
}

/** Where in the source a play is when it is `played` in, in frames. */
function placeOf({ base, since, loop }: Course, played: number) {
  const at = base + played - since
  return loop && at >= loop.to ? loop.from + ((at - loop.from) % (loop.to - loop.from)) : at
}

/** The context of a page that can make none: nothing is heard, and wall time leads every play. */
function noContext(): SoundContext {
  const none = async () => undefined
  const gain = { gain: { value: 0, setTargetAtTime: () => undefined }, connect: () => undefined }
  return { state: 'closed', currentTime: 0, outputLatency: 0, sampleRate: 48_000, destination: {}, createGain: () => gain, addEventListener: () => undefined, resume: none, suspend: none, close: none } as unknown as SoundContext
}

/**
 * Plays a sound that is read piece by piece, as an engine mixes it: half a second at a time, scheduled
 * a little ahead on one WebAudio context. The context's clock is the clock of the play: `elapsed` is
 * what has come out of the speakers, so a picture follows the sound; `onChunk` hears every chunk as it
 * is scheduled, so a meter reads the samples that are heard.
 *
 * Make it inside a play gesture, and call `resume()` in every later one: WebKit (Safari and WebKit
 * web views) starts a context suspended and runs it only after `resume()` in a gesture. The clock
 * starts at once, on wall time, and moves to the audio clock when the context runs and its clock
 * moves, going on from where wall time had got to; chunks read meanwhile wait for it. An audio
 * clock that stops running, or stands still for a second, hands back to wall time from where the
 * sound got to, stops the sound, and says why. Where no context can be made at all, every play goes
 * on wall time without sound, and says so (`failed`).
 *
 * A source with a `loop` goes round it without a gap; `position` says where in the source the play is.
 */
export class SoundPlayer<Source extends SoundSource = SoundSource> {
  /** The context it plays on, for what is to share its clock: a `Microphone`. */
  readonly context: AudioContext
  /** Hears each chunk as it is scheduled. */
  onChunk: ((chunk: HeardChunk<Source>) => void) | null = null
  /** Hears that nothing scheduled so far is heard from this context time on: a stop, a new play, or a source that changed. */
  onSilence: ((when: number) => void) | null = null
  private readonly gain: GainNode
  private readonly now: () => number
  private readonly onFailure: (why: SoundFailure, source: Source) => void
  private stream: Stream<Source> | null = null
  private suspending: ReturnType<typeof setTimeout> | null = null
  private needed = false
  /** Set while the context is known to run and its clock to move: a play that follows another is on it at once. */
  private leads = false
  /** Set from when the context is told to suspend, which it says of itself only a moment later. */
  private asleep = false
  /** The page can make no context. */
  private readonly mute: boolean

  constructor(options: SoundPlayerOptions<Source> = {}) {
    this.now = options.now ?? (() => performance.now())
    this.onFailure = options.onFailure ?? (() => undefined)
    let context: SoundContext | null = null
    try {
      context = (options.context ?? (() => new AudioContext()))()
    } catch {
      // Told at each play.
    }
    this.mute = !context
    this.context = (context ?? noContext()) as AudioContext
    this.gain = this.context.createGain()
    this.gain.gain.value = options.muted ? 0 : 1
    this.gain.connect(this.context.destination)
    this.context.addEventListener('statechange', () => {
      if (this.context.state !== 'running') this.leads = false
      // It started only now, and what it was started for is over.
      else if (!this.stream && !this.needed) this.rest()
      this.check()
    })
    this.resume()
  }

  /** Inside a gesture: the only place WebKit lets a context start. */
  resume() {
    if (this.suspending != null) clearTimeout(this.suspending)
    this.suspending = null
    if (this.context.state === 'running' && !this.asleep) return
    this.asleep = false
    void this.context.resume().catch(() => undefined)
  }

  /** Set while something else needs the context, as a microphone does: it is not suspended between two plays then. */
  get awake() {
    return this.needed
  }

  set awake(needed: boolean) {
    this.needed = needed
    if (!needed && !this.stream) this.rest()
  }

  /** The context is suspended, unless a play starts at once. */
  private rest() {
    if (this.suspending != null) clearTimeout(this.suspending)
    this.suspending = setTimeout(() => {
      this.suspending = null
      if (this.stream || this.needed || this.context.state !== 'running') return
      this.leads = false
      this.asleep = true
      void this.context.suspend().catch(() => undefined)
    }, 0)
  }

  /** Seconds as whole frames of the context. */
  private frames = (seconds: number) => Math.round(seconds * this.context.sampleRate)

  /** The same time on a frame of the context: chunks that follow one another then join. */
  private onFrame = (time: number) => this.frames(time) / this.context.sampleRate

  /** The stretch a play that is at `base` goes round; none when it is behind it. */
  private loopOf({ loop, end = Infinity }: Source, base: number) {
    if (!loop) return null
    const [from, to] = [this.frames(loop.from), this.frames(Math.min(loop.to, end))]
    return to > from && base < to ? { from, to } : null
  }

  /** The context's clock, which `when` of a chunk is on. */
  get currentTime() {
    return this.context.currentTime
  }

  /** How long a sound takes from the context to the speakers, in seconds, where the browser says it. */
  private get latency() {
    const { outputLatency } = this.context
    return Number.isFinite(outputLatency) && outputLatency > 0 ? outputLatency : 0
  }

  /**
   * The context time of the sound reaching the speakers now: the clock less the output's latency, so
   * a meter does not lead what is heard.
   */
  get heardTime() {
    return this.context.currentTime - this.latency
  }

  /** Plays `source` from `from` (seconds) on, in place of what plays. */
  start(source: Source, from: number) {
    this.stop()
    this.resume()
    const now = this.now()
    const time = this.context.currentTime
    const base = this.frames(from)
    const stream: Stream<Source> = {
      source,
      course: { base, since: 0, loop: this.loopOf(source, base) },
      before: null,
      wallOrigin: now + START_DELAY_SECONDS * 1000,
      audioOrigin: this.leads ? this.onFrame(time + START_DELAY_SECONDS) : null,
      startedAt: time,
      seen: { at: time, wall: now },
      heard: 0,
      stalled: this.mute,
      next: 0,
      resampler: null,
      edition: 0,
      stopped: false,
      pumping: false,
      timer: null,
      following: null,
      waiting: [],
      nodes: new Set(),
      old: new Set(),
    }
    this.stream = stream
    if (this.mute) return this.onFailure('failed', source)
    this.follow(stream)
    void this.pump(stream)
  }

  /** Looks at the context's clock until it leads. */
  private follow(stream: Stream<Source>) {
    stream.following = null
    if (stream.stopped) return
    this.check()
    if (stream.audioOrigin == null && !stream.stopped && !stream.stalled && this.wallPlayed(stream) < FOLLOW_SECONDS) stream.following = setTimeout(() => this.follow(stream), FOLLOW_MS)
  }

  /**
   * The source sounds different from now on (an edit while it plays), or has another end or loop: it is
   * read again from where the play is. What was scheduled before is heard until the new sound is there.
   */
  changed() {
    const { stream } = this
    if (!stream) return
    this.check()
    stream.next = this.frames(this.played(stream))
    const base = placeOf(stream.course, stream.next)
    stream.before = stream.course
    stream.course = { base, since: stream.next, loop: this.loopOf(stream.source, base) }
    // Without sound there is nothing to read again; where the play is follows the new loop all the same.
    if (stream.stalled || stream.stopped) return
    stream.edition += 1
    stream.waiting = []
    for (const node of stream.nodes) stream.old.add(node)
    stream.nodes.clear()
    if (stream.timer != null) clearTimeout(stream.timer)
    stream.timer = null
    void this.pump(stream)
  }

  /** Seconds played on wall time since the play was due. */
  private wallPlayed(stream: Stream<Source>) {
    return Math.max(0, (this.now() - stream.wallOrigin) / 1000)
  }

  /** Seconds of the play that the context has taken: what is scheduled now goes there. It is heard a little later. */
  private played(stream: Stream<Source>) {
    return stream.audioOrigin != null && !stream.stalled ? Math.max(0, stream.seen.at - stream.audioOrigin) : this.wallPlayed(stream)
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
      stream.audioOrigin = this.onFrame(played > 0 ? time - this.latency - played : time + START_DELAY_SECONDS)
      stream.heard = played
      stream.seen = { at: time, wall: now }
      this.leads = true
      // What was read while wall time led is heard now, from where the picture is.
      const { waiting } = stream
      stream.waiting = []
      for (const chunk of waiting) this.schedule(stream, chunk)
      return
    }
    if (this.context.state !== 'running') return this.giveUp(stream, 'failed')
    if (time !== stream.seen.at) stream.seen = { at: time, wall: now }
    else if (now - stream.seen.wall >= STALL_SECONDS * 1000) return this.giveUp(stream, 'stalled')
    stream.heard = Math.max(stream.heard, stream.seen.at - this.latency - stream.audioOrigin)
  }

  /** The sound stops; wall time goes on from where it got to. */
  private giveUp(stream: Stream<Source>, why: SoundFailure) {
    this.leads = false
    stream.stalled = true
    stream.wallOrigin = this.now() - stream.heard * 1000
    this.silence(stream)
    this.onFailure(why, stream.source)
  }

  /** How many seconds of the play were heard; `null` when nothing plays. */
  elapsed(): number | null {
    const { stream } = this
    if (!stream) return null
    this.check()
    return stream.audioOrigin != null && !stream.stalled ? stream.heard : this.wallPlayed(stream)
  }

  /** Where in the source what is heard now is, in seconds, inside its loop; `null` when nothing plays. A source that has ended is played on in silence. */
  position(): number | null {
    const { stream } = this
    const elapsed = this.elapsed()
    if (!stream || elapsed == null) return null
    const { sampleRate } = this.context
    const played = elapsed * sampleRate
    return placeOf(played < stream.course.since && stream.before ? stream.before : stream.course, played) / sampleRate
  }

  /** The context time at which `at` (seconds in the source) is due, in this round of a loop; `null` while the audio clock does not lead. */
  timeOf(at: number): number | null {
    const { stream } = this
    const position = this.position()
    if (!stream || position == null || stream.audioOrigin == null || stream.stalled) return null
    return stream.audioOrigin + (this.elapsed() ?? 0) + (at - position)
  }

  setMuted(muted: boolean) {
    this.gain.gain.setTargetAtTime(muted ? 0 : 1, this.context.currentTime, 0.02)
  }

  /** Schedules a chunk on the audio clock; the part already past is dropped, so the sound never drifts. */
  private schedule(stream: Stream<Source>, { played, at, channels, samples }: Chunk) {
    // What hears of a chunk or of a failure may have stopped the play.
    if (stream.audioOrigin == null || stream.stopped || stream.stalled) return
    const rate = this.context.sampleRate
    const frames = Math.floor(samples.length / channels)
    const due = stream.audioOrigin + played / rate
    // Whole frames, so what follows joins; what the clock is off by is no frame.
    const skip = Math.ceil(Math.max(0, this.context.currentTime - due) * rate - 1e-3)
    if (skip >= frames) return
    const when = due + skip / rate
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
    if (stream.stopped) return
    node.start(when)
    stream.nodes.add(node)
    node.onended = () => stream.nodes.delete(node)
    this.onChunk?.({ source: stream.source, at: (at + skip) / rate, when, rate, samples: heard })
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
    try {
      const rate = await Promise.resolve(source.rate).catch(() => 0)
      while (rate > 0 && !stream.stopped && !stream.stalled && stream.next < this.frames(this.played(stream) + LOOKAHEAD_SECONDS)) {
        const { edition, next: played, course } = stream
        const at = placeOf(course, played)
        const frames = Math.min(this.frames(CHUNK_SECONDS), (course.loop?.to ?? this.frames(source.end ?? Infinity)) - at)
        if (frames <= 0) {
          // It ends here since it changed: what was scheduled past the end is not heard.
          if (stream.audioOrigin != null) this.replace(stream, stream.audioOrigin + played / this.context.sampleRate)
          break
        }
        stream.next += frames
        const samples = await this.read(stream, rate, channels, { played, at, frames })
        this.check()
        if (stream.stopped || stream.stalled || edition !== stream.edition) continue
        if (!samples?.length) this.replace(stream, this.context.currentTime)
        // Until the audio clock leads, the chunk waits rather than being lost; the ones whose time is over do not.
        else if (stream.audioOrigin == null) {
          const over = this.frames(this.wallPlayed(stream))
          stream.waiting = [...stream.waiting.filter((chunk) => chunk.played + chunk.samples.length / chunk.channels > over), { played, at, channels, samples }]
        } else this.schedule(stream, { played, at, channels, samples })
        this.check()
      }
    } finally {
      stream.pumping = false
    }
    if (!stream.stopped && !stream.stalled) stream.timer = setTimeout(() => void this.pump(stream), (CHUNK_SECONDS * 1000) / 2)
  }

  /** `frames` of the source from `at` on, at the rate of the context. */
  private async read(stream: Stream<Source>, rate: number, channels: number, { played, at, frames }: { played: number; at: number; frames: number }) {
    const { source, course } = stream
    const { sampleRate } = this.context
    try {
      if (rate === sampleRate) return await source.read(at / rate, frames)
      stream.resampler ??= new Resampler(rate, sampleRate)
      const needs = stream.resampler.needs(at, frames)
      const { loop } = course
      const inSource = (place: number) => Math.round((place * rate) / sampleRate)
      const round = loop && { from: inSource(loop.from), to: inSource(loop.to), again: course.base + played - course.since >= loop.to }
      const samples = await readAround(source, rate, channels, needs, round && round.to > round.from ? round : null)
      return samples?.length ? stream.resampler.make(samples, channels, needs.first, at, frames) : null
    } catch {
      return null
    }
  }

  private silence(stream: Stream<Source>) {
    if (stream.timer != null) clearTimeout(stream.timer)
    if (stream.following != null) clearTimeout(stream.following)
    stream.timer = null
    stream.following = null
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
    this.rest()
  }

  close() {
    this.stop()
    if (this.suspending != null) clearTimeout(this.suspending)
    void this.context.close().catch(() => undefined)
  }
}
