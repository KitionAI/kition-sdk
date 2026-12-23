//! The player of this instance, by functions with C's calling convention.
#![allow(unsafe_code)] // `no_mangle` is an unsafe attribute; there is no other unsafe code.

use std::cell::RefCell;

use crate::worklet::Worklet;

thread_local!(static WORKLET: RefCell<Worklet> = RefCell::new(Worklet::new()));

fn with<T>(of: impl FnOnce(&mut Worklet) -> T) -> T {
    WORKLET.with_borrow_mut(of)
}

/// Room for a plan of so many bytes, until the next call; null when there is none.
#[unsafe(no_mangle)]
pub extern "C" fn music_input(bytes: usize) -> *mut u8 {
    with(|worklet| worklet.input(bytes).map_or(std::ptr::null_mut(), |room| room.as_mut_ptr()))
}

/// Takes the plan of so many bytes written to [`music_input`]. 0: accepted, and heard at once or, with
/// very many notes, some blocks later. Below 0: refused, and the one before plays on; −1 when the bytes
/// are no plan, −2 when it cannot be played.
#[unsafe(no_mangle)]
pub extern "C" fn music_load(bytes: usize) -> i32 {
    with(|worklet| worklet.load(bytes))
}

/// Starts the music where it stands, or stops it there with 0.
#[unsafe(no_mangle)]
pub extern "C" fn music_play(on: u32) {
    with(|worklet| worklet.live.play(on != 0));
}

/// Goes to a sample.
#[unsafe(no_mangle)]
pub extern "C" fn music_seek(sample: f64) {
    with(|worklet| worklet.live.seek(sample as u64));
}

/// Plays from `from` up to `to` again and again; no loop when `to` is not after `from`.
#[unsafe(no_mangle)]
pub extern "C" fn music_loop(from: f64, to: f64) {
    with(|worklet| worklet.live.set_loop((to > from).then_some((from as u64, to as u64))));
}

/// Plays a live note on a strip's instrument.
#[unsafe(no_mangle)]
pub extern "C" fn music_note_on(strip: u32, key: u32, pitch: f32, velocity: f32) {
    with(|worklet| worklet.live.note_on(strip as usize, key, pitch, velocity));
}

/// Lets go of a live note.
#[unsafe(no_mangle)]
pub extern "C" fn music_note_off(strip: u32, key: u32) {
    with(|worklet| worklet.live.note_off(strip as usize, key));
}

/// How loud the metronome is; 0 is off.
#[unsafe(no_mangle)]
pub extern "C" fn music_click(gain: f32) {
    with(|worklet| worklet.live.set_metronome(gain));
}

/// The next so many samples, at most 8,192: all of the left, then all of the right. They are there until
/// the next call of any function.
#[unsafe(no_mangle)]
pub extern "C" fn music_process(frames: usize) -> *const f32 {
    with(|worklet| worklet.process(frames).as_ptr())
}

/// The sample of the music that is heard next.
#[unsafe(no_mangle)]
pub extern "C" fn music_position() -> f64 {
    with(|worklet| worklet.live.position() as f64)
}

/// How many strips the newest plan has.
#[unsafe(no_mangle)]
pub extern "C" fn music_strips() -> usize {
    with(|worklet| worklet.live.strips())
}

/// The highest level of each strip since the last call, left and right by turns.
#[unsafe(no_mangle)]
pub extern "C" fn music_peaks() -> *const f32 {
    with(|worklet| worklet.live.take_peaks().as_flattened().as_ptr())
}
