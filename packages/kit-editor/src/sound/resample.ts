/** Half the length of the filter, in samples of the lower of the two rates. */
const HALF = 16

/**
 * Brings a sound to the rate of the output. A browser would do so for each piece of it on its own, and
 * two pieces after one another then do not join: a tick each time. Here a piece is made with what is
 * around it, so pieces that follow one another are one sound.
 */
export class Resampler {
  /** How many frames before and after a place its sample is made of. */
  private readonly half: number
  private readonly cut: number
  /** The filter for each place between two frames of the sound, made when it is first needed. */
  private readonly filters = new Map<number, Float32Array>()

  constructor(
    private readonly rate: number,
    private readonly to: number,
  ) {
    this.cut = Math.min(1, to / rate)
    this.half = Math.ceil(HALF / this.cut)
  }

  /** The frames of the sound that `frames` of the output from `at` on are made of. */
  needs(at: number, frames: number): { first: number; frames: number } {
    const first = Math.max(0, Math.floor((at * this.rate) / this.to) - this.half + 1)
    const last = Math.floor(((at + frames - 1) * this.rate) / this.to) + this.half
    return { first, frames: last - first + 1 }
  }

  /** `frames` of the output from `at` on; `samples` begin with the frame `first` of the sound. */
  make(samples: Float32Array, channels: number, first: number, at: number, frames: number): Float32Array {
    const { half, rate, to } = this
    const out = new Float32Array(frames * channels)
    for (let index = 0; index < frames; index += 1) {
      const place = (at + index) * rate
      const filter = this.filter(place % to)
      const start = (Math.floor(place / to) - half + 1 - first) * channels
      for (let channel = 0; channel < channels; channel += 1) {
        let sum = 0
        for (let tap = 0; tap < filter.length; tap += 1) sum += filter[tap]! * (samples[start + tap * channels + channel] ?? 0)
        out[index * channels + channel] = sum
      }
    }
    return out
  }

  private filter(phase: number): Float32Array {
    const known = this.filters.get(phase)
    if (known) return known
    const { half, cut } = this
    const taps = Array.from({ length: 2 * half }, (_, tap) => {
      const x = tap - half + 1 - phase / this.to
      const angle = Math.PI * x * cut
      const window = 0.42 + 0.5 * Math.cos((Math.PI * x) / half) + 0.08 * Math.cos((2 * Math.PI * x) / half)
      return (angle === 0 ? 1 : Math.sin(angle) / angle) * window
    })
    const sum = taps.reduce((total, tap) => total + tap, 0)
    const filter = Float32Array.from(taps, (tap) => tap / sum)
    this.filters.set(phase, filter)
    return filter
  }
}
