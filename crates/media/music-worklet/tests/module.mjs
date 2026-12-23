// Looks at the module a kit gets and plays it as a worklet does:
//   cargo build --release --target wasm32-unknown-unknown -p kition-media-music-worklet --example music_worklet
//   node crates/media/music-worklet/tests/module.mjs target/wasm32-unknown-unknown/release/examples/music_worklet.wasm
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const module = new WebAssembly.Module(readFileSync(process.argv[2]))
assert.deepEqual(WebAssembly.Module.imports(module), [], 'it needs nothing')
const names = ['input', 'load', 'play', 'seek', 'loop', 'note_on', 'note_off', 'click', 'process', 'position', 'strips', 'peaks']
const functions = WebAssembly.Module.exports(module).filter(({ kind }) => kind === 'function').map(({ name }) => name)
assert.deepEqual(functions.filter((name) => name.startsWith('music_')).sort(), names.map((name) => `music_${name}`).sort())

/** A plan as `kition_media_music::Plan::to_bytes` writes it: two strips, an instrument on the second. */
function plan(notes, instrument = 'subtractive') {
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
  u32(1); u32(48_000); u64(480_000); u32(0)
  u32(2)
  for (let strip = 0; strip < 2; strip++) { lane(0); lane(0); lane(0); u8(0); u8(0); u32(0); u32(0) }
  u32(1); u32(1); text(instrument); u32(0); u8(0)
  u32(notes.length)
  for (const { key, start, end, pitch, velocity } of notes) { u64(key); u64(start); u64(end); f32(pitch); f32(velocity) }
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
console.log('the module plays')
