/** A sound that is read piece by piece while it plays. */
export type SoundSource = {
  /** Its samples a second. One that has to be asked for is asked for once. */
  rate: number | Promise<number>
  /** 2 when not given. */
  channels?: number
  /** Where it ends, in seconds: nothing is heard from there on. */
  end?: number
  /** The stretch that repeats, in seconds: a play that is before its end goes round it. Looked at when a play starts, and when it is told of a change. */
  loop?: { from: number; to: number } | null
  /**
   * `frames` of it from `at` (seconds) on, the channels of each frame side by side; fewer where it ends.
   * `null`, or a refusal, is a stretch without sound. Stretches are read one after another, but of a sound
   * whose rate is not the output's a little before and after each is read too.
   */
  read: (at: number, frames: number) => Promise<Float32Array | null> | Float32Array | null
}

/** A sound that is all there: `samples` with the channels of each frame side by side. */
export function wholeSound(samples: Float32Array, channels: number, rate: number): SoundSource {
  return {
    rate,
    channels,
    end: samples.length / channels / rate,
    read: (at, frames) => {
      const from = Math.round(at * rate) * channels
      return samples.subarray(from, from + frames * channels)
    },
  }
}
