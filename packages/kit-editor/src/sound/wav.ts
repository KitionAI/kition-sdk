/** One channel of sound in 24-bit samples, as a WAV file holds them: kept as it comes, for a recording of any length. */
const BYTES = 3
const HEADER = 44
const FULL = 2 ** 23

export class Pcm24 {
  private readonly parts: Uint8Array[] = []
  frames = 0

  push(samples: Float32Array) {
    const part = new Uint8Array(samples.length * BYTES)
    for (let index = 0; index < samples.length; index += 1) {
      const value = Math.max(-FULL, Math.min(FULL - 1, Math.round(samples[index]! * FULL)))
      part[index * BYTES] = value
      part[index * BYTES + 1] = value >> 8
      part[index * BYTES + 2] = value >> 16
    }
    this.parts.push(part)
    this.frames += samples.length
  }

  /** The WAV file of the frames from `from` up to `to`. */
  wav(rate: number, from = 0, to = this.frames): Uint8Array {
    const first = Math.min(this.frames, Math.max(0, Math.round(from)))
    const last = Math.min(this.frames, Math.max(first, Math.round(to)))
    const length = (last - first) * BYTES
    // A chunk of an odd length is followed by one byte that is not counted.
    const file = new Uint8Array(HEADER + length + (length % 2))
    const view = new DataView(file.buffer)
    const word = (at: number, text: string) => file.set([...text].map((letter) => letter.charCodeAt(0)), at)
    word(0, 'RIFF')
    view.setUint32(4, file.length - 8, true)
    word(8, 'WAVEfmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, rate, true)
    view.setUint32(28, rate * BYTES, true)
    view.setUint16(32, BYTES, true)
    view.setUint16(34, BYTES * 8, true)
    word(36, 'data')
    view.setUint32(40, length, true)
    let start = 0
    for (const part of this.parts) {
      const cut = part.subarray(Math.max(0, first * BYTES - start), Math.max(0, last * BYTES - start))
      if (cut.length) file.set(cut, HEADER + Math.max(0, start - first * BYTES))
      start += part.length
    }
    return file
  }
}
