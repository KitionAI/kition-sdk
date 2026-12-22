//! The score as sound from any sample on.

use kition_media_mixer::{GRID, Mixer, Source, Tap};
use kition_media_synth::Instrument;

use crate::part::Player;
use crate::{Part, Score, ScoreError};

/// Makes the instrument with an id for a sample rate; `None` when there is none.
pub type MakeInstrument<'a> = &'a dyn Fn(&str, f32) -> Option<Box<dyn Instrument>>;

/// Plays a score.
pub struct Renderer {
    mixer: Mixer,
}

impl Renderer {
    /// A renderer at the start of `score`.
    pub fn new(score: &Score, make: MakeInstrument) -> Result<Renderer, ScoreError> {
        let rate = score.sample_rate as f32;
        let mut sources: Vec<Option<Box<dyn Source>>> = score.mix.strips.iter().map(|_| None).collect();
        for (at, part) in score.parts.iter().enumerate() {
            let slot = sources.get_mut(part.strip).ok_or(ScoreError::NoStrip { part: at, strip: part.strip })?;
            let player = Box::new(Player::new(part, instrument(at, part, rate, make)?));
            if slot.replace(player).is_some() {
                return Err(ScoreError::SharedStrip(part.strip));
            }
        }
        let mut renderer = Renderer { mixer: Mixer::new(&score.mix, sources, rate)? };
        renderer.seek(0);
        Ok(renderer)
    }

    /// The sample [`Renderer::process`] gives next.
    pub fn position(&self) -> u64 {
        self.mixer.position() - self.mixer.latency()
    }

    /// Goes to `sample`, with nothing of what sounded before. Notes held across it start there. What
    /// an effect answers late is computed here, so the next sample given is the one asked for.
    pub fn seek(&mut self, sample: u64) {
        self.seek_tapped(sample, &mut |_, _, _, _| {});
    }

    /// As [`Renderer::seek`], and tells the sound of each strip that is computed here already.
    pub(crate) fn seek_tapped(&mut self, sample: u64, tap: Tap) {
        self.mixer.seek(sample);
        let mut late = self.mixer.latency() as usize;
        let mut unheard = [[0.0; GRID]; 2];
        while late > 0 {
            let count = late.min(GRID);
            let [left, right] = &mut unheard;
            self.mixer.process_tapped(&mut left[..count], &mut right[..count], tap);
            late -= count;
        }
        self.mixer.clear_peaks();
    }

    /// The next `left.len()` samples. `right` is as long as `left`.
    pub fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        self.mixer.process(left, right);
    }

    /// As [`Renderer::process`], and tells the sound of each strip.
    pub fn process_tapped(&mut self, left: &mut [f32], right: &mut [f32], tap: Tap) {
        self.mixer.process_tapped(left, right, tap);
    }

    /// The longest silence in the sound as it dies away that is not its end.
    pub(crate) fn echo(&self) -> u64 {
        self.mixer.echo()
    }

    /// The highest level of a strip after its volume since the last call, left and right.
    pub fn take_peak(&mut self, strip: usize) -> [f32; 2] {
        self.mixer.take_peak(strip)
    }
}

/// The part's instrument with its parameters at their first values, its notes checked.
fn instrument(at: usize, part: &Part, rate: f32, make: MakeInstrument) -> Result<Box<dyn Instrument>, ScoreError> {
    let mut instrument = make(&part.instrument, rate).ok_or_else(|| ScoreError::UnknownInstrument(part.instrument.clone()))?;
    for (param, lane) in &part.params {
        if !instrument.set_param(param, lane.at(0)) {
            return Err(ScoreError::UnknownParam { instrument: part.instrument.clone(), param: param.clone() });
        }
    }
    let good = |velocity: f32| velocity > 0.0 && velocity <= 1.0;
    match part.notes.iter().find(|note| note.end <= note.start || !(0.0..=127.0).contains(&note.pitch) || !good(note.velocity)) {
        Some(note) => Err(ScoreError::BadNote { part: at, key: note.key }),
        None => Ok(instrument),
    }
}
