//! Music as sound: notes played by instruments, and recordings, through a mix.
//!
//! * [`Score`] — what is played, with every time a sample. It has no tempo, bars, swing or loops: a
//!   kit works those out from its document, so a timeline can hand over a score as well as a song.
//! * [`Sounds`] — the decoded recordings a score's takes and samplers play.
//! * [`Renderer`] — the score as sound from any sample on, for playing.
//! * [`Live`] — the score of an editor that is played while it is edited, with live keys, a loop and a
//!   metronome; [`Plan`] is what it is given, also as bytes.
//! * [`Export`] — the score from its start until it has died away, for a file.
//! * [`midi`] — the notes, tempos and time signatures of Standard MIDI files.
//!
//! The same score gives the same samples however they are asked for, and on every platform as far as
//! its instruments and effects keep to `kition_media_audio_dsp::math`.

mod click;
mod export;
mod live;
pub mod midi;
mod notes;
mod part;
mod plan;
mod renderer;
mod score;
mod takes;

pub use export::Export;
pub use kition_media_mixer as mixer;
pub use kition_media_synth as synth;
pub use live::Live;
pub use plan::{Click, Plan, PlanError};
pub use renderer::{MakeInstrument, Renderer};
pub use score::{MAX_HELD, Part, PartNote, Score, ScoreError, Take};
pub use takes::Sounds;
