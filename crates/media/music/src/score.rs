//! What is played.

use kition_media_mixer::{Graph, GraphError, Lane};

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

/// An instrument, its notes, and the strip it plays into.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Part {
    /// The place of its strip in [`Score::mix`]. A strip has at most one part.
    pub strip: usize,
    /// The id of its instrument.
    pub instrument: String,
    /// The parameters that differ from their defaults, by id.
    pub params: Vec<(String, Lane)>,
    /// How much of its sound plays into the strip: 1 is all of it, and so is `None`. A clip's level and
    /// fades go here, before the strip's effects.
    pub gain: Option<Lane>,
    /// In any order.
    pub notes: Vec<PartNote>,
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
        }
    }
}

impl std::error::Error for ScoreError {}

impl From<GraphError> for ScoreError {
    fn from(why: GraphError) -> Self {
        ScoreError::Mix(why)
    }
}
