//! Playing music in the browser: the functions an `AudioWorkletProcessor` calls in a WebAssembly
//! module, one player for each instance of it.
//!
//! A kit builds a small `cdylib` that says `pub use kition_media_music_worklet::*;`, and gives its
//! bytes to the worklet. The module imports nothing. In the worklet:
//!
//! ```js
//! const x = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports
//! // A plan, as `Plan::to_bytes` gives it. 0: it is played; below 0: it is refused, the old one goes on.
//! new Uint8Array(x.memory.buffer, x.music_input(plan.length), plan.length).set(plan)
//! if (x.music_load(plan.length) === 0) x.music_play(1)
//! // In process(): look at the memory anew each time, as it moves when it grows.
//! const at = x.music_process(left.length)
//! left.set(new Float32Array(x.memory.buffer, at, left.length))
//! right.set(new Float32Array(x.memory.buffer, at + 4 * left.length, right.length))
//! ```
//!
//! What it does is [`kition_media_music::Live`]; the instruments are those of `kition_media_music::synth`.

mod exports;
mod worklet;

pub use exports::*;
