// Looks at the module a kit gets and plays it as a worklet does:
//   cargo build --release --target wasm32-unknown-unknown -p kition-media-music-worklet --example music_worklet
//   node crates/media/music-worklet/tests/module.mjs target/wasm32-unknown-unknown/release/examples/music_worklet.wasm
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const module = new WebAssembly.Module(readFileSync(process.argv[2]))
assert.deepEqual(WebAssembly.Module.imports(module), [], 'it needs nothing')
const names = ['input', 'load', 'play', 'seek', 'loop', 'note_on', 'note_off', 'click', 'process', 'position', 'is_replacing', 'strips', 'peaks',
  'sound_begin', 'sound_zones', 'sound_input', 'sound_write', 'sound_end', 'sound_forget']
const functions = WebAssembly.Module.exports(module).filter(({ kind }) => kind === 'function').map(({ name }) => name)
assert.deepEqual(functions.filter((name) => name.startsWith('music_')).sort(), names.map((name) => `music_${name}`).sort())

/** A plan as `kition_media_music::Plan::to_bytes` writes it: two strips, an instrument on the second, or
 *  takes of sounds and none. */
function plan(notes, instrument = 'subtractive', takes = [], sound = null) {
  const out = []
  const number = (bytes, set, value) => {
    const view = new DataView(new ArrayBuffer(bytes))
    view[set](0, value, true)
    out.push(...new Uint8Array(view.buffer))
  }
  const u8 = (value) => out.push(value)
  const u32 = (value) => number(4, 'setUint32', value)
  const u64 = (value) => number(8, 'setBigUint64', BigInt(value))
  const f32 = (value) => number(4, 'setFloat32', value)
  const text = (value) => { const bytes = new TextEncoder().encode(value); u32(bytes.length); out.push(...bytes) }
  const lane = (value) => { f32(value); u32(0) }
  out.push(...new TextEncoder().encode('KMPL'))
  u32(2); u32(48_000); u64(480_000); u32(0)
  u32(2)
  for (let strip = 0; strip < 2; strip++) { lane(0); lane(0); lane(0); u8(0); u8(0); u32(0); u32(0) }
  u32(1); u32(1); text(instrument); u32(0); u8(0)
  u32(notes.length)
  for (const { key, start, end, pitch, velocity } of notes) { u64(key); u64(start); u64(end); f32(pitch); f32(velocity) }
  u32(takes.length)
  for (const { key, sound, start, end, from } of takes) { u64(key); u64(sound); u64(start); u64(end); number(8, 'setBigInt64', BigInt(from)) }
  if (sound === null) u8(0)
  else { u8(1); u64(sound) }
  u32(2); u64(100); u64(200)
  u32(1); u64(24_000); u8(1)
  return Uint8Array.from(out)
}

const x = new WebAssembly.Instance(module, {}).exports
const load = (bytes) => {
  const at = x.music_input(bytes.length)
  assert.notEqual(at, 0)
  new Uint8Array(x.memory.buffer, at, bytes.length).set(bytes)
  return x.music_load(bytes.length)
}
/** Numbers in the module's memory, which is looked at after the call that may have made it grow. */
const floats = (at, count) => new Float32Array(x.memory.buffer, at, count)
/** The loudest sample of so many blocks. */
const loudest = (blocks) => {
  let most = 0
  for (let block = 0; block < blocks; block++) for (const sample of floats(x.music_process(128), 256)) most = Math.max(most, Math.abs(sample))
  return most
}

assert.equal(loudest(10), 0, 'no plan, no sound')
const song = plan([{ key: 1, start: 0, end: 12_000, pitch: 60, velocity: 0.8 }])
assert.equal(load(song), 0)
assert.equal(x.music_strips(), 2)
x.music_play(1)
assert.ok(loudest(90) > 0.02)
assert.equal(x.music_position(), 90 * 128)
const peaks = [...floats(x.music_peaks(), 4)]
assert.ok(peaks.every((peak) => peak > 0.02), `${peaks}`)
x.music_seek(200_000)
assert.equal(loudest(2) > 0, true, 'what sounded fades')
assert.equal(loudest(10), 0)
assert.ok(load(song.subarray(0, 50)) < 0 && load(plan([], 'organ')) < 0)
assert.equal(x.music_position(), 200_000 + 12 * 128, 'a plan that is refused changes nothing')
x.music_play(0)
x.music_note_on(1, 60, 60, 1)
assert.ok(loudest(20) > 0.02)
x.music_note_off(1, 60)
loudest(1_000)
assert.equal(x.music_position(), 200_000 + 12 * 128)
x.music_loop(23_900, 24_100)
x.music_click(0.5)
x.music_seek(23_900)
x.music_play(1)
assert.ok(loudest(4) > 0.2, 'the click')
assert.ok(x.music_position() < 24_100)
x.music_loop(0, 0)
loudest(4)
assert.ok(x.music_position() > 24_100)

// What a big plan costs where it is played: the longest block while it comes, beside one without it.
const many = (count) => plan(Array.from({ length: count }, (_, n) => {
  const start = ((n * 2_654_435_769) % 2 ** 32) % 40_000_000
  return { key: n, start, end: start + 5_000, pitch: 40 + (n % 40), velocity: 0.7 }
}))
for (const count of [5_000, 200_000]) {
  const bytes = many(count)
  let best = null
  for (let turn = 0; turn < 5; turn++) {
    const at = x.music_input(bytes.length)
    new Uint8Array(x.memory.buffer, at, bytes.length).set(bytes)
    const times = []
    const timed = (run) => { const from = performance.now(); run(); times.push(performance.now() - from) }
    timed(() => assert.equal(x.music_load(bytes.length), 0))
    for (let block = 0; block < 300; block++) timed(() => x.music_process(128))
    best = best ? best.map((time, i) => Math.min(time, times[i])) : times
  }
  const [taken, ...blocks] = best
  const longest = Math.max(...blocks)
  console.log(`${count} notes in no order: load ${taken.toFixed(2)} ms, longest block ${longest.toFixed(2)} ms, blocks over 0.1 ms ${blocks.filter((time) => time > 0.1).length}`)
  assert.ok(longest < 5, `${longest} ms`)
}

// A key pressed while a big plan is on its way is not heard; one pressed when the module says that it is there is.
{
  x.music_play(0)
  loudest(1_000)
  assert.equal(load(plan([])), 0)
  loudest(2)
  assert.equal(x.music_is_replacing(), 0)
  assert.equal(load(many(200_000)), 0)
  assert.equal(x.music_is_replacing(), 1)
  let blocks = 0
  for (; x.music_is_replacing() && blocks < 1_000; blocks++) x.music_process(128)
  assert.ok(blocks > 1 && blocks < 1_000, `${blocks} blocks`)
  assert.equal(loudest(10), 0)
  x.music_note_on(1, 60, 60, 1)
  assert.ok(loudest(20) > 0.02)
  x.music_note_off(1, 60)
}

// A recording of five minutes, in parts as the editor sends them. Its key does not fit in 32 bits.
const recording = 0x5_0000_0009n
const halves = (key) => [Number(key & 0xffff_ffffn), Number(key >> 32n)]
const [frames, part] = [5 * 60 * 48_000, 65_536]
/** What the recording has at a sample: never 0, and another value on the right. */
const wave = (at) => ((at % 1_009) + 1) / 2_048
x.music_play(0)
x.music_seek(0)
// The notes above die away.
loudest(1_000)
assert.equal(loudest(10), 0)
const before = x.memory.buffer.byteLength
assert.equal(x.music_sound_begin(...halves(recording), frames), 0)
const room = x.memory.buffer.byteLength
assert.ok(room - before >= 8 * frames - 2 ** 24, 'there is room for all of it')
for (let at = 0; at < frames; at += part) {
  const count = Math.min(part, frames - at)
  // The memory may have grown in the call: it is looked at after it.
  const to = x.music_sound_input(count)
  floats(to, count).set(Float32Array.from({ length: count }, (_, i) => wave(at + i)))
  floats(to + 4 * count, count).set(Float32Array.from({ length: count }, (_, i) => -wave(at + i)))
  assert.equal(x.music_sound_write(at, count), 0)
}
assert.equal(load(plan([], '', [{ key: 1, sound: recording, start: 1_000, end: 480_000, from: frames - 9_000 }])), 0)
assert.equal(x.music_sound_end(), 0)
assert.ok(x.memory.buffer.byteLength - room < 2 ** 21, 'no call makes another one of it')
x.music_play(1)
const heard = [[], []]
for (let block = 0; block < 100; block++) {
  const at = x.music_process(128)
  heard[0].push(...floats(at, 128))
  heard[1].push(...floats(at + 512, 128))
}
heard[0].forEach((sample, at) => {
  const expected = at >= 1_000 && at < 10_000 ? wave(frames - 9_000 + at - 1_000) : 0
  assert.ok(sample === expected && heard[1][at] === (expected ? -expected : 0), `sample ${at} is ${sample} for ${expected}`)
})
assert.equal(x.music_sound_begin(...halves(8n), 90 * 60 * 48_000 - frames + 1), -1, 'more than 90 minutes in all')
assert.equal(x.music_sound_begin(...halves(8n), 2 ** 32 - 1), -1)
assert.equal(x.music_sound_input(part + 1), 0)
x.music_sound_forget(...halves(recording))
// Its memory is there for the next one.
loudest(10)
assert.equal(x.music_sound_begin(...halves(8n), frames), 0)
assert.ok(x.memory.buffer.byteLength - room < 2 ** 21, 'its memory is used again')
x.music_sound_forget(...halves(8n))

// What a recording costs where it is played, beside a block with nothing in it.
const sounding = 200_000
assert.equal(x.music_sound_begin(...halves(8n), sounding), 0)
for (let at = 0; at < sounding; at += part) {
  const count = Math.min(part, sounding - at)
  floats(x.music_sound_input(count), 2 * count).fill(0.1)
  x.music_sound_write(at, count)
}
assert.equal(x.music_sound_end(), 0)
/** The time of a block of a plan in microseconds: the middle one of many. */
const cost = (bytes) => {
  assert.equal(load(bytes), 0)
  x.music_seek(0)
  loudest(20)
  const times = Array.from({ length: 160 }, () => { const from = performance.now(); x.music_process(128); return performance.now() - from })
  return times.sort((a, b) => a - b)[80] * 1_000
}
const nothing = cost(plan([], ''))
const together = (count, one) => Array.from({ length: count }, (_, key) => ({ key, start: 0, end: 480_000, ...one }))
const takes = (cost(plan([], '', together(32, { sound: 8, from: 0 }))) - nothing) / 32
const voices = (pitch) => (cost(plan(together(32, { pitch, velocity: 0.5 }), 'sampler', [], 8)) - nothing) / 32
console.log(`a block of 128 samples: nothing ${nothing.toFixed(1)} us, a take ${takes.toFixed(2)} us, a sampler voice at the sound's pitch `
  + `${voices(60).toFixed(2)} us, a semitone up ${voices(61).toFixed(2)} us, an octave up ${voices(72).toFixed(2)} us, three up ${voices(96).toFixed(2)} us`)
console.log('the module plays')
