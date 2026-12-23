//! The score as sound from any sample on.

use kition_media_mixer::{GRID, Mixer, Source, Tap};
use kition_media_synth::Instrument;

use crate::notes::Notes;
use crate::part::players;
use crate::{Score, ScoreError, Sounds};

/// Makes the instrument with an id for a sample rate; `None` when there is none.
pub type MakeInstrument<'a> = &'a dyn Fn(&str, f32) -> Option<Box<dyn Instrument>>;

/// Plays a score.
pub struct Renderer {
    mixer: Mixer,
}

impl Renderer {
    /// A renderer at the start of `score`, which has no recordings.
    pub fn new(score: &Score, make: MakeInstrument) -> Result<Renderer, ScoreError> {
        Renderer::with_sounds(score, make, &Sounds::new())
    }

    /// A renderer at the start of `score`, its recordings out of `sounds`. One that is not among them is
    /// silent.
    pub fn with_sounds(score: &Score, make: MakeInstrument, sounds: &Sounds) -> Result<Renderer, ScoreError> {
        let mut players = players(score, make, sounds)?;
        for part in &score.parts {
            if let Some(Some(player)) = players.get_mut(part.strip) {
                player.set_notes(Notes::of(part.notes.clone()));
            }
        }
        let sources = players.into_iter().map(|player| player.map(|player| Box::new(player) as Box<dyn Source>)).collect();
        let mut renderer = Renderer { mixer: Mixer::new(&score.mix, sources, score.sample_rate as f32)? };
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

    /// The sample its parts are at, ahead of the one given next where the mix comes out late, while a note
    /// sounds on there that was let go of.
    pub(crate) fn rings(&self) -> Option<u64> {
        self.mixer.rings().then(|| self.mixer.position())
    }

    /// The highest level of a strip after its volume since the last call, left and right.
    pub fn take_peak(&mut self, strip: usize) -> [f32; 2] {
        self.mixer.take_peak(strip)
    }
}
