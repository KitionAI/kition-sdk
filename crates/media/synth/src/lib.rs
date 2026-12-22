//! What an instrument is: notes in, stereo sound out.
//!
//! An instrument keeps three promises, so that a piece sounds the same however it is rendered:
//!
//! * **The same in pieces of any size.** What changes more slowly than every sample (a filter's
//!   coefficients, an envelope's step) is computed where the sample's number is a multiple of
//!   [`GRID`], never at the start of a call.
//! * **The same on every platform.** Sine, exponential and the like come from
//!   [`kition_media_audio_dsp::math`], not from the platform.
//! * **The same every time.** Anything random in a note is drawn from its [`Note::key`].
//!
//! `render`, `note_on`, `note_off` and `set_param` run on the audio thread: they do not allocate,
//! lock or wait.

pub use kition_media_audio_dsp::{ParamSpec, Unit};

/// Values that move more slowly than the sound are computed on this grid of samples, counted from 0.
pub const GRID: usize = 64;

/// The start of a note.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Note {
    /// Which note this is: [`Instrument::note_off`] names it, and its chance is drawn from it.
    pub key: u64,
    /// Semitones, 60 the middle C and 69 the A at 440 Hz. Drums give each pitch a sound of its own.
    pub pitch: f32,
    /// How hard it is played, above 0 and at most 1.
    pub velocity: f32,
}

/// Plays notes.
pub trait Instrument: Send {
    /// What it is called in a file, a word that does not change.
    fn id(&self) -> &'static str;
    /// Its parameters, in the order a person sees them.
    fn params(&self) -> &'static [ParamSpec];
    /// Sets a parameter, limited to its range. False when it has none of this name.
    fn set_param(&mut self, id: &str, value: f32) -> bool;
    /// Starts a note at the next sample rendered.
    fn note_on(&mut self, note: Note);
    /// Lets go of a note at the next sample rendered; it may sound on. A note that is not sounding is
    /// left alone.
    fn note_off(&mut self, key: u64);
    /// Silence, at once. Parameters keep their values.
    fn reset(&mut self);
    /// Adds the sound of the samples from `start` on to `left` and `right`, which are as long as one
    /// another. Calls follow one another without a gap until [`Instrument::reset`].
    fn render(&mut self, start: u64, left: &mut [f32], right: &mut [f32]);
    /// How many notes are sounding, those let go of among them.
    fn active_voices(&self) -> usize;
}
