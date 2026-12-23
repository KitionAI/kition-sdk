import { describe, expect, it } from 'vitest'
import { Resampler } from './resample'

/** A tone of 1 kHz on the left, and of 300 Hz on the right. */
const tone = (rate: number, first: number, frames: number) =>
  Float32Array.from({ length: frames * 2 }, (_, index) => Math.sin((2 * Math.PI * (index % 2 ? 300 : 1000) * (first + Math.floor(index / 2))) / rate))

describe('Resampler', () => {
  for (const [rate, to] of [[44_100, 48_000], [48_000, 44_100], [8_000, 48_000], [96_000, 48_000]] as const) {
    it(`brings ${rate} to ${to}, in pieces as in one`, () => {
      const resampler = new Resampler(rate, to)
      const piece = (at: number, frames: number) => {
        const { first, frames: count } = resampler.needs(at, frames)
        return resampler.make(tone(rate, first, count), 2, first, at, frames)
      }
      const whole = piece(1_000, 3_000)
      const wanted = tone(to, 1_000, 3_000)
      expect(Math.max(...whole.map((sample, index) => Math.abs(sample - wanted[index]!)))).toBeLessThan(2e-3)
      expect([...piece(1_000, 1_234), ...piece(2_234, 1_766)]).toEqual([...whole])
    })
  }

  it('takes what is before the start, and after the end, as silence', () => {
    const resampler = new Resampler(24_000, 48_000)
    const { first, frames } = resampler.needs(0, 64)
    expect(first).toBe(0)
    const out = resampler.make(new Float32Array(20).fill(0.5), 1, first, 0, 64)
    expect(frames).toBeGreaterThan(20)
    expect(out[20]).toBeCloseTo(0.5, 2)
    expect(Math.abs(out[63]!)).toBeLessThan(0.05)
  })
})
