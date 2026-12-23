import { describe, expect, it } from 'vitest'
import { Pcm24 } from './wav'

const text = (file: Uint8Array, at: number) => String.fromCharCode(...file.subarray(at, at + 4))

function samplesOf(file: Uint8Array) {
  const view = new DataView(file.buffer)
  const count = view.getUint32(40, true) / 3
  return Array.from({ length: count }, (_, index) => {
    const at = 44 + index * 3
    return ((file[at]! | (file[at + 1]! << 8) | (file[at + 2]! << 16)) << 8) >> 8
  })
}

describe('Pcm24', () => {
  it('writes one channel of 24 bits that a WAV reader finds', () => {
    const sound = new Pcm24()
    sound.push(new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2]))
    const file = sound.wav(48_000)
    const view = new DataView(file.buffer)
    expect([text(file, 0), text(file, 8), text(file, 12), text(file, 36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data'])
    expect(view.getUint32(4, true)).toBe(file.length - 8)
    expect([view.getUint16(20, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint32(28, true), view.getUint16(32, true), view.getUint16(34, true)]).toEqual([1, 1, 48_000, 144_000, 3, 24])
    // What is louder than full is held at full, not turned round.
    expect(samplesOf(file)).toEqual([0, 4_194_304, -4_194_304, 8_388_607, -8_388_608, 8_388_607, -8_388_608])
    // Seven samples are 21 bytes: a byte that is not counted follows.
    expect(view.getUint32(40, true)).toBe(21)
    expect(file.length).toBe(44 + 22)
  })

  it('cuts across the parts it was given in, and at the ends of the sound', () => {
    const sound = new Pcm24()
    for (let part = 0; part < 4; part += 1) sound.push(Float32Array.from({ length: 5 }, (_, index) => (part * 5 + index) / 100))
    expect(sound.frames).toBe(20)
    const whole = samplesOf(sound.wav(8000))
    expect(whole).toHaveLength(20)
    expect(samplesOf(sound.wav(8000, 3, 14))).toEqual(whole.slice(3, 14))
    expect(samplesOf(sound.wav(8000, 5, 10))).toEqual(whole.slice(5, 10))
    expect(samplesOf(sound.wav(8000, 18, 99))).toEqual(whole.slice(18))
    expect(samplesOf(sound.wav(8000, -4, 2))).toEqual(whole.slice(0, 2))
    expect(samplesOf(sound.wav(8000, 30))).toEqual([])
    expect(new Pcm24().wav(8000)).toHaveLength(44)
  })
})
