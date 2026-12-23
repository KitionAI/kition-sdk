//! Playing music in the browser: the functions an `AudioWorkletProcessor` calls in a WebAssembly
//! module, one player for each instance of it.
//!
//! A kit builds a small `cdylib` that says `pub use kition_media_music_worklet::*;`, and gives its
//! bytes to the worklet. The module imports nothing. In the worklet:
//!
//! ```js
//! const x = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports
//! // A call may make the memory grow, and then its old buffer is of no more use: call first, and look at
//! // the memory after it.
//! const room = x.music_input(plan.length)
//! // A plan, as `Plan::to_bytes` gives it. 0: it is played; below 0: it is refused, the old one goes on.
//! new Uint8Array(x.memory.buffer, room, plan.length).set(plan)
//! if (x.music_load(plan.length) === 0) x.music_play(1)
//! // A recording that plans name by its key, in parts of at most 65,536 samples, one a message.
//! if (x.music_sound_begin(keyLow, keyHigh, frames) === 0) {
//!   for (const { at, left, right } of parts) {
//!     const part = x.music_sound_input(left.length)
//!     new Float32Array(x.memory.buffer, part, left.length).set(left)
//!     new Float32Array(x.memory.buffer, part + 4 * left.length, right.length).set(right)
//!     x.music_sound_write(at, left.length)
//!   }
//!   x.music_sound_end()
//! }
//! // A big plan takes some blocks to be heard: live notes meant for its strips wait until this is 0.
//! x.music_is_replacing()
//! // In process():
//! const at = x.music_process(left.length)
//! left.set(new Float32Array(x.memory.buffer, at, left.length))
//! right.set(new Float32Array(x.memory.buffer, at + 4 * left.length, right.length))
//! ```
//!
//! What it does is [`kition_media_music::Live`]; the instruments are those of `kition_media_music::synth`.

mod exports;
mod worklet;

pub use exports::*;
