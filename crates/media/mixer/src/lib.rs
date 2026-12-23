//! A mixer of strips: what plays them, their effects, sends and submixes, and the master.
//!
//! * **The same however it is asked for.** Volume, pan, mute and send levels are computed for every
//!   sample; effect parameters follow their lanes on a grid of [`GRID`] samples counted from 0. So a
//!   stretch rendered in pieces of any size is the same to the bit.
//! * **In time.** An effect that answers late (a limiter that looks ahead) delays its strip. Every
//!   way into a strip is delayed to match the latest one, and lanes are read at the time of the sound
//!   they act on. The whole mix comes out [`Mixer::latency`] samples late.
//! * **Real time.** [`Mixer::process`] does not allocate, lock or wait.
//! * **Edited while it plays.** The music may turn to another sample while effects ring on
//!   ([`Mixer::turn`]), and a mix can go on from the one before an edit ([`Mixer::following`]): what is
//!   in both keeps sounding, and what an edit makes louder, softer, new or gone glides there.
//!
//! Sound is stereo. It knows no kit's document: a kit describes its mix as a [`Graph`].

mod channel;
mod course;
mod follow;
mod graph;
mod lane;

pub use course::Stretch;
pub use graph::{Graph, GraphError, Insert, MAX_MEMORY, MAX_STRIPS, Send, Strip};
pub use lane::{Curve, GLIDE, Glide, Key, Lane};

use channel::{Channel, Fitted, QUIET, Tapped};
use course::Course;

#[cfg(test)]
use channel::{balance, fader};
#[cfg(test)]
use kition_media_audio_dsp::create_effect;

/// Effect parameters follow their lanes on this grid of samples.
pub const GRID: usize = 64;

/// Volume at or below this is silence.
pub const SILENCE_DB: f32 = -96.0;

type Block = [[f32; GRID]; 2];

/// Hears the strips of a mix one by one: which strip, the number of the first sample, and its sound,
/// left and right, after its volume and pan. The sound a late effect holds back has the number it
/// would have had without it, so strips are told at the same times. The master's is the mix. A strip
/// that does not play into its output, because others are soloed, is not told.
pub type Tap<'a> = &'a mut dyn FnMut(usize, u64, &[f32], &[f32]);

/// What plays into a strip.
pub trait Source: std::marker::Send {
    /// Adds the sound of the samples from `start` on to `left` and `right`, which are as long as one
    /// another. After [`Source::seek`] the calls follow one another without a gap.
    fn render(&mut self, start: u64, left: &mut [f32], right: &mut [f32]);
    /// Starts again at `sample`.
    fn seek(&mut self, sample: u64);
    /// Whether it plays something to its end that may be silent now and heard again.
    fn rings(&self) -> bool {
        false
    }
}

impl<S: Source + ?Sized> Source for Box<S> {
    fn render(&mut self, start: u64, left: &mut [f32], right: &mut [f32]) {
        (**self).render(start, left, right);
    }
    fn seek(&mut self, sample: u64) {
        (**self).seek(sample);
    }
    fn rings(&self) -> bool {
        (**self).rings()
    }
}

/// A running mix.
pub struct Mixer<S = Box<dyn Source>> {
    /// The strips of its graph, then those that were there before an edit, until they are silent.
    channels: Vec<Channel<S>>,
    /// The order the strips are computed in, and the same without those that are no more.
    order: Vec<usize>,
    lasting: Vec<usize>,
    master: usize,
    inputs: Vec<Block>,
    /// Counts the samples computed, from the sample last sought.
    clock: u64,
    course: Course,
    /// How late the sound is wherever a lane is read, in increasing order.
    lates: Vec<u64>,
    /// Strips that are not heard because others are soloed are not computed.
    rests: bool,
    /// The clock at which all that an edit took out is silent.
    settled: u64,
    /// For each strip of the mix this one goes on from, its place here.
    places: Vec<Option<usize>>,
}

impl Mixer {
    /// A mixer for `graph`; `sources` play into its strips, one or none for each, in their order.
    pub fn new(graph: &Graph, sources: Vec<Option<Box<dyn Source>>>, sample_rate: f32) -> Result<Mixer, GraphError> {
        let mut mixer = Mixer::build(graph, sources, sample_rate, None)?;
        mixer.rests = true;
        mixer.seek(0);
        Ok(mixer)
    }
}

impl<S: Source> Mixer<S> {
    /// How many samples late the mix comes out: the first this many samples after a start hold
    /// nothing of it.
    pub fn latency(&self) -> u64 {
        self.channels[self.master].late
    }

    /// The longest silence, in samples, between a sound and what is still to come of it, as the
    /// effects are set now: the delays on the way with the most of them, one after the other.
    pub fn echo(&self) -> u64 {
        let mut held = vec![0u64; self.channels.len()];
        for &at in &self.lasting {
            let channel = &self.channels[at];
            held[at] += channel.inserts.iter().map(Fitted::echo).sum::<u64>();
            for way in channel.ways.iter().filter(|way| way.stays && (way.open || way.tapped == Tapped::AfterPan)) {
                held[way.to] = held[way.to].max(held[at]);
            }
        }
        held[self.master]
    }

    /// Whether a source still plays ([`Source::rings`]) on a strip that is heard where the music is.
    pub fn rings(&self) -> bool {
        let sample = self.position();
        self.channels.iter().enumerate().any(|(at, channel)| {
            let before = || channel.ways.iter().any(|way| way.open && way.tapped == Tapped::BeforeFader);
            let heard = at == self.master || channel.ways.iter().any(|way| way.open);
            heard && channel.source.as_ref().is_some_and(S::rings) && (channel.gain(sample) > 0.0 || before())
        })
    }

    /// The next sample the sources play.
    pub fn position(&self) -> u64 {
        self.course.stretch(self.clock, 0).sample
    }

    /// The number [`Source::render`] has for the next sample: counted on from the sample last sought.
    pub fn clock(&self) -> u64 {
        self.clock
    }

    /// The music that comes out of the mix as the sample with number `clock`, [`Mixer::latency`] behind
    /// what the sources play then.
    pub fn heard(&self, clock: u64) -> Stretch {
        self.course.stretch(clock, self.latency())
    }

    /// Starts again at `sample`, with nothing of what sounded before.
    pub fn seek(&mut self, sample: u64) {
        self.clock = sample;
        self.course.seek(sample);
        self.settled = 0;
        self.order.clone_from(&self.lasting);
        for channel in &mut self.channels {
            if let Some(source) = &mut channel.source {
                source.seek(sample);
            }
            for insert in &mut channel.inserts {
                insert.reset(grid_start(sample).saturating_sub(insert.late));
            }
            channel.clear();
        }
        self.inputs.fill(QUIET);
    }

    /// From the next sample on the music goes on from `sample`, or stands there: lanes are read where
    /// the music is. What sounds rings on, and a gain that is another one there glides to it. The
    /// sources are not told; they are the caller's to turn, with [`Mixer::sources_mut`].
    pub fn turn(&mut self, sample: u64, moving: bool) {
        self.course.turn(self.clock, sample, moving);
    }

    /// The strip that is heard.
    pub fn master(&self) -> usize {
        self.master
    }

    /// The source that plays into a strip.
    pub fn source(&self, strip: usize) -> Option<&S> {
        self.channels.get(strip)?.source.as_ref()
    }

    /// The source that plays into a strip.
    pub fn source_mut(&mut self, strip: usize) -> Option<&mut S> {
        self.channels.get_mut(strip)?.source.as_mut()
    }

    /// The sources of all strips, those among them that an edit took out and that still sound.
    pub fn sources_mut(&mut self) -> impl Iterator<Item = &mut S> {
        self.channels.iter_mut().filter_map(|channel| channel.source.as_mut())
    }

    /// Lets go of the strips an edit took out, once they are silent: until the next edit they would keep
    /// what plays into them. It gives memory back, so it is not for where sound is computed.
    pub fn forget_silent(&mut self) {
        let (clock, strips) = (self.clock, self.strips());
        for channel in self.channels.iter_mut().skip(strips).filter(|channel| channel.until.is_some_and(|until| until <= clock)) {
            channel.source = None;
            channel.inserts = Vec::new();
        }
    }

    /// The highest level of strip `at` after its volume since the last call, left and right.
    /// A strip that does not play into its output, because others are soloed, has none.
    pub fn take_peak(&mut self, at: usize) -> [f32; 2] {
        self.channels.get_mut(at).map_or([0.0; 2], |channel| std::mem::take(&mut channel.peak))
    }

    /// Starts every [`Mixer::take_peak`] afresh.
    pub fn clear_peaks(&mut self) {
        self.channels.iter_mut().for_each(|channel| channel.peak = [0.0; 2]);
    }

    /// The next `left.len()` samples of the mix. `right` is as long as `left`.
    pub fn process(&mut self, left: &mut [f32], right: &mut [f32]) {
        self.process_tapped(left, right, &mut |_, _, _, _| {});
    }

    /// As [`Mixer::process`], and tells the sound of each strip.
    pub fn process_tapped(&mut self, left: &mut [f32], right: &mut [f32], tap: Tap) {
        let frames = left.len().min(right.len());
        let mut done = 0;
        while done < frames {
            let room = GRID - (self.clock % GRID as u64) as usize;
            let count = self.course.until_turn(self.clock, &self.lates).min(room.min(frames - done) as u64) as usize;
            self.step(count, tap);
            let mix = &mut self.inputs[self.master];
            left[done..done + count].copy_from_slice(&mix[0][..count]);
            right[done..done + count].copy_from_slice(&mix[1][..count]);
            *mix = QUIET;
            done += count;
        }
    }

    /// Computes the next `count` samples, within one step of the grid and without a turn, and leaves the
    /// mix in the master's input.
    fn step(&mut self, count: usize, tap: Tap) {
        let start = self.clock;
        let on_grid = start.is_multiple_of(GRID as u64);
        for turn in 0..self.order.len() {
            let at = self.order[turn];
            let mut sound = std::mem::replace(&mut self.inputs[at], QUIET);
            let channel = &mut self.channels[at];
            let heard = at == self.master || channel.ways.iter().any(|way| way.open && way.tapped == Tapped::AfterPan);
            let asleep = self.rests && !heard && channel.ways.iter().all(|way| !way.open);
            if asleep || channel.until.is_some_and(|until| until <= start) {
                continue;
            }
            if let Some(source) = &mut channel.source {
                let [left, right] = &mut sound;
                source.render(start, &mut left[..count], &mut right[..count]);
            }
            for place in 0..channel.inserts.len() {
                let (late, after) = (channel.inserts[place].late, channel.inserts[place].late + channel.inserts[place].latency);
                if on_grid {
                    channel.inserts[place].follow(self.course.stretch(start, late).sample);
                }
                let music = self.course.stretch(start, after);
                if let Some(before) = music.before {
                    channel.turn_insert(place, before, music.sample);
                }
                channel.inserts[place].pass(&mut sound, count, |i| music.at(i));
            }
            let music = self.course.stretch(start, channel.late);
            if let Some(before) = music.before {
                channel.turn(before, music.sample);
            }
            let mut send = |channel: &mut Channel<S>, sound: &Block, tapped: Tapped| {
                for way in channel.ways.iter_mut().filter(|way| way.tapped == tapped) {
                    if !(way.is_empty() || self.rests && !way.open) {
                        way.pass(sound, &mut self.inputs, count, |i| music.at(i));
                    }
                }
            };
            send(channel, &sound, Tapped::BeforeFader);
            let peak = channel.peak;
            channel.fade(&mut sound, count, |i| music.at(i));
            if !heard {
                channel.peak = peak;
            }
            send(channel, &sound, Tapped::AfterFader);
            channel.turn_aside(&mut sound, count, |i| music.at(i));
            // The first `late` samples after a start hold nothing yet.
            let early = channel.late.saturating_sub(start).min(count as u64) as usize;
            if heard && early < count {
                tap(at, music.at(early), &sound[0][early..count], &sound[1][early..count]);
            }
            send(channel, &sound, Tapped::AfterPan);
            if at == self.master {
                self.inputs[at] = sound;
            }
        }
        self.clock += count as u64;
    }
}

fn grid_start(sample: u64) -> u64 {
    sample - sample % GRID as u64
}

#[cfg(test)]
mod tests;
