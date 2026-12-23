//! The whole score as sound, until it has died away.

use std::collections::VecDeque;

use kition_media_mixer::{GRID, Tap};

use crate::{MakeInstrument, Renderer, Score, ScoreError, Sounds};

/// Below this the end of a piece is silence: −90 dB, less than a 16-bit sample tells.
const SILENCE: f32 = 3.162_277_7e-5;

/// The sound of a score from its start to its end, and then until it has been silent for half a
/// second or 30 seconds have passed. That silence is not part of it. Where a delay is still to answer, or
/// an instrument plays a sound to its end that is silent for a while, the half second begins after it.
///
/// It is the same however many samples are asked for at a time, and does not depend on what was
/// played before.
pub struct Export {
    renderer: Renderer,
    length: u64,
    /// The longest silence inside the sound that dies away, beside what a delay leaves.
    window: u64,
    /// The sample it stops at even if something still sounds.
    limit: u64,
    /// Up to here an instrument has sounded, heard or not.
    rang: u64,
    /// Sound computed and not yet given.
    ahead: VecDeque<[f32; 2]>,
    /// How much of `ahead` is part of the sound for certain; the rest is silent so far.
    certain: usize,
    computed: u64,
    over: bool,
    cut: bool,
}

impl Export {
    /// The sound of a score without recordings.
    pub fn new(score: &Score, make: MakeInstrument) -> Result<Export, ScoreError> {
        Export::with_sounds(score, make, &Sounds::new())
    }

    /// The sound of a score, its recordings out of `sounds`. One that is not among them is silent.
    pub fn with_sounds(score: &Score, make: MakeInstrument, sounds: &Sounds) -> Result<Export, ScoreError> {
        let rate = u64::from(score.sample_rate);
        Ok(Export {
            renderer: Renderer::with_sounds(score, make, sounds)?,
            length: score.length,
            window: rate / 2,
            limit: score.length + rate * 30,
            rang: 0,
            ahead: VecDeque::new(),
            certain: 0,
            computed: 0,
            over: false,
            cut: false,
        })
    }

    /// Writes the next samples and answers how many: fewer than `left.len()` at the end, 0 after it.
    pub fn next(&mut self, left: &mut [f32], right: &mut [f32]) -> usize {
        self.next_tapped(left, right, &mut |_, _, _, _| {})
    }

    /// As [`Export::next`], and tells the sound of each strip, from the first sample on. It is told
    /// ahead of the samples given, and in the silence that ends the piece.
    pub fn next_tapped(&mut self, left: &mut [f32], right: &mut [f32], tap: Tap) -> usize {
        let mut given = 0;
        for (left, right) in left.iter_mut().zip(right) {
            while self.certain == 0 && !self.over {
                self.compute(tap);
            }
            if self.certain == 0 {
                break;
            }
            let Some([l, r]) = self.ahead.pop_front() else { break };
            (*left, *right) = (l, r);
            self.certain -= 1;
            given += 1;
        }
        given
    }

    /// Whether something still sounded 30 seconds after the end, where the sound stops, or an instrument
    /// was still playing a sound that is silent there. Known once [`Export::next`] has given the last
    /// sample.
    pub fn is_cut(&self) -> bool {
        self.cut
    }

    /// Computes one step of the grid and decides what it says about the sound held back.
    fn compute(&mut self, tap: Tap) {
        if self.computed == 0 {
            // Again from the start, for the tap: strips are ahead of a mix that comes out late.
            self.renderer.seek_tapped(0, tap);
        }
        let mut sound = [[0.0; GRID]; 2];
        let [left, right] = &mut sound;
        self.renderer.process_tapped(left, right, tap);
        let first = self.computed;
        self.computed += GRID as u64;
        self.ahead.extend(left.iter().zip(right.iter()).map(|(l, r)| [*l, *r]));
        let heard = left.iter().zip(right).rposition(|(l, r)| l.abs() > SILENCE || r.abs() > SILENCE);
        // The piece lasts to its length, and after it to the last sample that is heard.
        let last = heard.map_or(0, |at| first + at as u64 + 1).max(self.length.min(self.computed)).min(self.limit);
        let given = self.computed - self.ahead.len() as u64;
        self.certain = self.certain.max(last.saturating_sub(given) as usize);
        self.rang = self.renderer.rings().unwrap_or(self.rang);
        let silent = self.computed.saturating_sub((given + self.certain as u64).max(self.length).max(self.rang));
        let quiet = self.computed >= self.length && silent >= self.window + self.renderer.echo();
        self.over = self.computed >= self.limit || quiet;
        self.cut = self.over && !quiet;
    }
}
