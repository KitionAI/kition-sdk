/** A sound that is read piece by piece while it plays. */
export type SoundSource = {
  /** Its samples a second. One that has to be asked for is asked for once. */
  rate: number | Promise<number>
  /** 2 when not given. */
  channels?: number
  /** Where it ends, in seconds: nothing is read from there on. */
  end?: number
  /**
   * `frames` of it from `at` (seconds) on, the channels of each frame side by side; fewer where it ends.
   * `null`, or a refusal, is a stretch without sound.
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
