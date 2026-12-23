//! What is played.

use kition_media_mixer::{Graph, GraphError, Lane};

/// The most notes of a part that are held at one sample. An instrument has far fewer voices, and room for
/// them is made before the music plays.
pub const MAX_HELD: usize = 4_096;

/// A note of a part.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PartNote {
    /// Tells the note from the others of its part; its chance is drawn from it. Take it from what the
    /// note is in the document, so that a note sounds the same after another one is added.
    pub key: u64,
    /// The sample it starts at.
    pub start: u64,
    /// The sample it is let go of at, after `start`.
    pub end: u64,
    /// Semitones, 60 the middle C.
    pub pitch: f32,
    /// Above 0 and at most 1.
    pub velocity: f32,
}

/// A stretch of a recording in a part: from `start` up to `end` the music has a sample of the sound for
/// each of its own.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Take {
    /// Tells the take from the others of its part.
    pub key: u64,
    /// The key of its sound among [`Sounds`](crate::Sounds). One that is not there is silence.
    pub sound: u64,
    /// The sample it starts at.
    pub start: u64,
    /// The sample it is over at, after `start`.
    pub end: u64,
    /// The sample of the sound at `start`. Before the sound's first sample and after its last one there is
    /// silence.
    pub from: i64,
}

/// An instrument with its notes, the stretches of recordings beside it, and the strip they play into.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Part {
    /// The place of its strip in [`Score::mix`]. A strip has at most one part.
    pub strip: usize,
    /// The id of its instrument; empty for a part that has none and plays its takes only.
    pub instrument: String,
    /// The parameters that differ from their defaults, by id.
    pub params: Vec<(String, Lane)>,
    /// How much of its sound, the notes' and the takes', plays into the strip: 1 is all of it, and so is `None`. A clip's level and
    /// fades go here, before the strip's effects.
    pub gain: Option<Lane>,
    /// In any order, at most [`MAX_HELD`] of them held at once.
    pub notes: Vec<PartNote>,
    /// In any order. Where two are at the same time both are heard.
    pub takes: Vec<Take>,
    /// The key of the sound its instrument plays, for a sampler.
    pub sound: Option<u64>,
}

/// A piece of music, ready to be played.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Score {
    /// Samples a second.
    pub sample_rate: u32,
    /// The sample the piece ends at. What still sounds there dies away after it.
    pub length: u64,
    pub parts: Vec<Part>,
    pub mix: Graph,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ScoreError {
    /// The mix cannot be computed.
    Mix(GraphError),
    /// A part names a strip there is not.
    NoStrip { part: usize, strip: usize },
    /// Two parts play into this strip.
    SharedStrip(usize),
    /// There is no instrument with this id.
    UnknownInstrument(String),
    /// The instrument has no parameter with this id.
    UnknownParam { instrument: String, param: String },
    /// A note ends where it starts or before, or its pitch or velocity is no number in range.
    BadNote { part: usize, key: u64 },
    /// A take ends where it starts or before.
    BadTake { part: usize, key: u64 },
    /// More than [`MAX_HELD`] notes of this part are held at once.
    TooManyNotes { part: usize },
}

impl std::fmt::Display for ScoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ScoreError::Mix(why) => why.fmt(f),
            ScoreError::NoStrip { part, strip } => write!(f, "part {part} plays into strip {strip}, which there is not"),
            ScoreError::SharedStrip(strip) => write!(f, "two parts play into strip {strip}"),
            ScoreError::UnknownInstrument(id) => write!(f, "there is no instrument `{id}`"),
            ScoreError::UnknownParam { instrument, param } => write!(f, "the instrument `{instrument}` has no parameter `{param}`"),
            ScoreError::BadNote { part, key } => {
                write!(f, "note {key} of part {part} ends before it sounds, or its pitch or velocity is out of range")
            }
            ScoreError::BadTake { part, key } => write!(f, "take {key} of part {part} ends before it sounds"),
            ScoreError::TooManyNotes { part } => write!(f, "part {part} holds more than {MAX_HELD} notes at once"),
        }
    }
}

impl std::error::Error for ScoreError {}

impl From<GraphError> for ScoreError {
    fn from(why: GraphError) -> Self {
        ScoreError::Mix(why)
    }
}
