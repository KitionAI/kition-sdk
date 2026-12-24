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

/**
 * The frames of a source that the ones it is to be heard at another rate from are made of, as they
 * are heard: in a loop, past its end is its beginning, and before its beginning, once it has gone
 * round (`again`), its end. What is outside the loop is not heard in it.
 */
export async function readAround(source: SoundSource, rate: number, channels: number, needs: { first: number; frames: number }, loop: { from: number; to: number; again: boolean } | null) {
  const end = needs.first + needs.frames
  if (!loop || (end <= loop.to && (!loop.again || needs.first >= loop.from))) return source.read(needs.first / rate, needs.frames)
  const long = loop.to - loop.from
  const out = new Float32Array(needs.frames * channels)
  let sounds = false
  for (let place = needs.first; place < end; ) {
    const outside = place >= loop.to || (loop.again && place < loop.from)
    const at = outside ? loop.from + ((((place - loop.from) % long) + long) % long) : place
    const count = Math.min(end - place, loop.to - at)
    const part = await source.read(at / rate, count)
    if (part?.length) {
      out.set(part.subarray(0, count * channels), (place - needs.first) * channels)
      sounds = true
    }
    place += count
  }
  return sounds ? out : null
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
