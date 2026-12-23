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
/// are no plan, −2 when it cannot be played (an instrument there is not, more notes at once or more
/// memory for effects than a plan may take).
#[unsafe(no_mangle)]
pub extern "C" fn music_load(bytes: usize) -> i32 {
    with(|worklet| worklet.load(bytes))
}

/// Gets ready for a sound of so many samples a side, at the sample rate of the plans that play it. Its key
/// is given in two halves. The one with the same key before is heard until [`music_sound_end`]; it takes
/// room until it is forgotten or replaced. 0, or −1 when there is no room: 90 minutes at 48,000 samples a
/// second are the most in all. Nothing is copied or cleared here, however long it is.
#[unsafe(no_mangle)]
pub extern "C" fn music_sound_begin(key_low: u32, key_high: u32, frames: usize) -> i32 {
    with(|worklet| if worklet.begin(key(key_low, key_high), frames) { 0 } else { -1 })
}

/// For a sound that is made of many recordings, as those of a piano are: room to say what they are, eight
/// numbers each, between [`music_sound_begin`] and [`music_sound_end`]. Its pitch in semitones; the highest
/// velocity it is for; its first sample and the one after its last; the two samples between which a held
/// note goes round, or 0 and 0; its gain; and the pitch of the drum it is, or −1. Null when no sound is
/// coming, or for more than 4,096.
#[unsafe(no_mangle)]
pub extern "C" fn music_sound_zones(count: usize) -> *mut f64 {
    with(|worklet| worklet.zones(count).map_or(std::ptr::null_mut(), |room| room.as_mut_ptr()))
}

/// Room for so many samples of a sound, all of the left and then all of the right, until the next call;
/// null for more than 65,536.
#[unsafe(no_mangle)]
pub extern "C" fn music_sound_input(frames: usize) -> *mut f32 {
    with(|worklet| worklet.part(frames).map_or(std::ptr::null_mut(), |room| room.as_mut_ptr()))
}

/// Takes the samples written to [`music_sound_input`] as those of the sound from `at` on. The parts come in
/// order. 0, or −1 when this one is not the next, or goes beyond the end; nothing is taken then.
#[unsafe(no_mangle)]
pub extern "C" fn music_sound_write(at: usize, frames: usize) -> i32 {
    with(|worklet| if worklet.write(at, frames) { 0 } else { -1 })
}

/// From now on the sound is heard. 0, or −1 when parts of it are missing or one of its recordings does not
/// lie in it: it is dropped then.
#[unsafe(no_mangle)]
pub extern "C" fn music_sound_end() -> i32 {
    with(|worklet| if worklet.end() { 0 } else { -1 })
}

/// Forgets a sound: what plays it falls silent. Its memory is given back when the next one begins or ends.
#[unsafe(no_mangle)]
pub extern "C" fn music_sound_forget(key_low: u32, key_high: u32) {
    with(|worklet| worklet.forget(key(key_low, key_high)));
}

fn key(low: u32, high: u32) -> u64 {
    (u64::from(high) << 32) | u64::from(low)
}

/// Starts the music where it stands, or stops it there with 0. A 0 also ends the one shots of samplers,
/// when the music stands already too.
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

/// Whether the newest plan is still on its way to be heard (1) or it is heard already (0). Until then a
/// live note finds the strips of the plan before.
#[unsafe(no_mangle)]
pub extern "C" fn music_is_replacing() -> u32 {
    with(|worklet| u32::from(worklet.live.is_replacing()))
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
