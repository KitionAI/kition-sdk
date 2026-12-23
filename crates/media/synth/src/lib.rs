//! Instruments: notes in, stereo sound out.
//!
//! [`instruments`] lists them with their parameters, presets and pitches; [`create_instrument`] makes
//! one. An instrument keeps three promises, so that a piece sounds the same however it is rendered:
//!
//! * **The same in pieces of any size.** What changes more slowly than every sample (a filter's
//!   coefficients, an envelope's step) is computed where the sample's number is a multiple of
//!   [`GRID`], never at the start of a call.
//! * **The same on every platform.** Sine, exponential and the like come from
//!   [`kition_media_audio_dsp::math`], not from the platform.
//! * **The same every time.** Anything random in a note is drawn from its [`Note::key`].
//!
//! A sampler plays a [`Sound`], which [`Instrument::set_sound`] gives it. The instruments that are
//! [`recorded`](InstrumentInfo::recorded) (a piano, an electric bass, drums, strings, a flute, a fiddle, a zither and a guitar)
//! play theirs, a recording for every few pitches and for soft and hard notes.
//!
//! `render`, `note_on`, `note_off`, `set_sound` and `set_param` run on the audio thread: they do not allocate,
//! lock or wait.

#[cfg(feature = "bass")]
mod bass;
#[cfg(feature = "drums")]
mod drums;
#[cfg(feature = "electric-piano")]
mod electric_piano;
mod envelope;
mod filter;
mod poly;
#[cfg(any(feature = "recorded", feature = "sampler"))]
mod reader;
#[cfg(feature = "recorded")]
mod recorded;
#[cfg(feature = "sampler")]
mod sampler;
mod sound;
#[cfg(feature = "subtractive")]
mod subtractive;
mod wave;

use std::sync::Arc;

pub use kition_media_audio_dsp::{ParamSpec, Unit};
pub use sound::{Sound, Zone};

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
    /// Gives it the sound it plays, at its own sample rate, or takes it away; only a sampler and the
    /// instruments that are [`recorded`](InstrumentInfo::recorded) have a use for one. Notes on the one before fade within ten milliseconds, and the next note is on this one. A sound
    /// is let go of when no note is on it any more, on the audio thread: to have its memory given back
    /// elsewhere, keep an `Arc` of it until then.
    fn set_sound(&mut self, _sound: Option<Arc<Sound>>) {}
    /// Starts a note at the next sample rendered.
    fn note_on(&mut self, note: Note);
    /// Lets go of a note at the next sample rendered; it may sound on. A note that is not sounding is
    /// left alone.
    fn note_off(&mut self, key: u64);
    /// Ends the notes that play to the end of their sound however they are let go of: each fades as long as
    /// its release takes, and not longer than 50 milliseconds. Others are left alone, and an instrument
    /// without such notes has no use for it. It is for a person who stops the music; [`Instrument::note_off`]
    /// is still what ends a note of the music.
    fn end_one_shots(&mut self) {}
    /// Silence, at once. Parameters keep their values, and a sampler its sound.
    fn reset(&mut self);
    /// Adds the sound of the samples from `start` on to `left` and `right`, which are as long as one
    /// another. Calls follow one another without a gap until [`Instrument::reset`].
    fn render(&mut self, start: u64, left: &mut [f32], right: &mut [f32]);
    /// How many notes are sounding, those let go of among them.
    fn active_voices(&self) -> usize;
}

/// A set of parameters that makes a sound worth starting from. What it leaves out has its default.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Preset {
    /// A word that does not change.
    pub id: &'static str,
    pub name: &'static str,
    pub params: &'static [(&'static str, f32)],
}

/// One of the sounds of an instrument that has a different one on every pitch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Drum {
    pub pitch: u8,
    /// A word that does not change.
    pub id: &'static str,
    pub name: &'static str,
}

/// The pitches an instrument is made for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pitches {
    /// From the first to the last. It plays others too, and sounds worse on them.
    Range(u8, u8),
    /// These, and it is silent on others.
    Drums(&'static [Drum]),
}

impl Pitches {
    pub fn contains(&self, pitch: u8) -> bool {
        match self {
            Pitches::Range(lowest, highest) => (*lowest..=*highest).contains(&pitch),
            Pitches::Drums(drums) => drums.iter().any(|drum| drum.pitch == pitch),
        }
    }
}

/// An instrument as it is chosen.
#[derive(Clone, Copy, Debug)]
pub struct InstrumentInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub params: &'static [ParamSpec],
    /// The first one is the defaults.
    pub presets: &'static [Preset],
    pub pitches: Pitches,
    /// The most notes that sound at once. One more ends the one let go of first, or else the softest.
    pub voices: usize,
    /// Whether it plays recordings of its own. They are a [`Sound`] with [`zones`](Sound::zones) that whoever
    /// uses the instrument has and gives to [`Instrument::set_sound`]; it is silent until then.
    pub recorded: bool,
    /// Makes one for a sample rate.
    pub create: fn(f32) -> Box<dyn Instrument>,
}

static INSTRUMENTS: &[&InstrumentInfo] = &[
    #[cfg(feature = "drums")]
    &drums::INFO,
    #[cfg(feature = "bass")]
    &bass::INFO,
    #[cfg(feature = "subtractive")]
    &subtractive::INFO,
    #[cfg(feature = "electric-piano")]
    &electric_piano::INFO,
    #[cfg(feature = "recorded")]
    &recorded::PIANO,
    #[cfg(feature = "recorded")]
    &recorded::BASS,
    #[cfg(feature = "recorded")]
    &recorded::DRUMS,
    #[cfg(feature = "recorded")]
    &recorded::STRINGS,
    #[cfg(feature = "recorded")]
    &recorded::FLUTE,
    #[cfg(feature = "recorded")]
    &recorded::FIDDLE,
    #[cfg(feature = "recorded")]
    &recorded::ZITHER,
    #[cfg(feature = "recorded")]
    &recorded::GUITAR,
    #[cfg(feature = "sampler")]
    &sampler::INFO,
];

/// Every instrument.
pub fn instruments() -> impl Iterator<Item = &'static InstrumentInfo> {
    INSTRUMENTS.iter().copied()
}

/// The instrument with this id.
pub fn instrument_info(id: &str) -> Option<&'static InstrumentInfo> {
    instruments().find(|info| info.id == id)
}

/// Makes the instrument with this id for a sample rate.
pub fn create_instrument(id: &str, sample_rate: f32) -> Option<Box<dyn Instrument>> {
    instrument_info(id).map(|info| (info.create)(sample_rate))
}
