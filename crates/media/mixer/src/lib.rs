//! A mixer of strips: what plays them, their effects, sends and submixes, and the master.
//!
//! * **The same however it is asked for.** Volume, pan, mute and send levels are computed for every
//!   sample; effect parameters follow their lanes on a grid of [`GRID`] samples counted from 0. So a
//!   stretch rendered in pieces of any size is the same to the bit.
//! * **In time.** An effect that answers late (a limiter that looks ahead) delays its strip. Every
//!   way into a strip is delayed to match the latest one, and lanes are read at the time of the sound
//!   they act on. The whole mix comes out [`Mixer::latency`] samples late.
//! * **Real time.** [`Mixer::process`] does not allocate, lock or wait.
//!
//! Sound is stereo. It knows no kit's document: a kit describes its mix as a [`Graph`].

mod graph;
mod lane;

pub use graph::{Graph, GraphError, Insert, MAX_STRIPS, Send, Strip};
pub use lane::{Curve, Key, Lane};

use kition_media_audio_dsp::{AudioEffect, create_effect, math};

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
}

/// A delay of a fixed number of samples.
struct Delay {
    line: Vec<[f32; 2]>,
    at: usize,
}

impl Delay {
    fn new(samples: usize) -> Delay {
        Delay { line: vec![[0.0; 2]; samples], at: 0 }
    }
    #[inline]
    fn pass(&mut self, sound: [f32; 2]) -> [f32; 2] {
        let Some(slot) = self.line.get_mut(self.at) else { return sound };
        let out = std::mem::replace(slot, sound);
        self.at = if self.at + 1 == self.line.len() { 0 } else { self.at + 1 };
        out
    }
    fn clear(&mut self) {
        self.line.fill([0.0; 2]);
    }
}

struct Fitted {
    effect: Box<dyn AudioEffect>,
    params: Vec<(String, Lane)>,
    mix: Lane,
    /// How late the sound is before this effect.
    late: u64,
    /// The sound before the effect, as late as the effect makes it.
    dry: Delay,
}

struct Way {
    to: usize,
    level_db: Lane,
    pre_fader: bool,
    delay: Delay,
}

struct Channel {
    source: Option<Box<dyn Source>>,
    inserts: Vec<Fitted>,
    volume_db: Lane,
    pan: Lane,
    muted: Lane,
    /// How late the sound is after the inserts.
    late: u64,
    sends: Vec<Way>,
    output: Option<(usize, Delay)>,
    /// Whether it plays into its output: false when only others are soloed.
    heard: bool,
    peak: [f32; 2],
}

/// A running mix.
pub struct Mixer {
    channels: Vec<Channel>,
    order: Vec<usize>,
    master: usize,
    inputs: Vec<Block>,
    position: u64,
}

impl Mixer {
    /// A mixer for `graph`; `sources` play into its strips, one or none for each, in their order.
    pub fn new(graph: &Graph, sources: Vec<Option<Box<dyn Source>>>, sample_rate: f32) -> Result<Mixer, GraphError> {
        let order = graph.order()?;
        let open = graph.open();
        let mut sources = sources.into_iter();
        let mut channels = Vec::with_capacity(graph.strips.len());
        for (strip, ways) in graph.strips.iter().zip(&open) {
            let mut inserts = Vec::new();
            for insert in strip.inserts.iter().filter(|insert| insert.enabled) {
                let effect = create_effect(&insert.effect, sample_rate, 2).ok_or_else(|| GraphError::UnknownEffect(insert.effect.clone()))?;
                let dry = Delay::new(effect.latency());
                inserts.push(Fitted { effect, params: insert.params.clone(), mix: insert.mix.clone(), late: 0, dry });
            }
            channels.push(Channel {
                source: sources.next().flatten(),
                inserts,
                volume_db: strip.volume_db.clone(),
                pan: strip.pan.clone(),
                muted: strip.muted.clone(),
                late: 0,
                sends: Vec::new(),
                output: None,
                heard: ways.output,
                peak: [0.0; 2],
            });
        }
        // How late the sound arrives at each strip: as late as the latest way in.
        let mut arrives = vec![0u64; channels.len()];
        for &at in &order {
            let mut late = arrives[at];
            for insert in &mut channels[at].inserts {
                insert.late = late;
                late += insert.effect.latency() as u64;
            }
            channels[at].late = late;
            for to in graph.feeds(at) {
                arrives[to] = arrives[to].max(late);
            }
        }
        for (at, strip) in graph.strips.iter().enumerate() {
            let late = channels[at].late;
            let wait = |to: usize| Delay::new((arrives[to] - late) as usize);
            channels[at].sends = strip
                .sends
                .iter()
                .zip(&open[at].sends)
                .filter(|(_, open)| **open)
                .map(|(send, _)| Way { to: send.to, level_db: send.level_db.clone(), pre_fader: send.pre_fader, delay: wait(send.to) })
                .collect();
            if at != graph.master {
                let to = strip.output.unwrap_or(graph.master);
                channels[at].output = Some((to, wait(to)));
            }
        }
        let mut mixer = Mixer { inputs: vec![[[0.0; GRID]; 2]; channels.len()], channels, order, master: graph.master, position: 0 };
        mixer.seek(0);
        Ok(mixer)
    }

    /// How many samples late the mix comes out: the first this many samples after a start hold
    /// nothing of it.
    pub fn latency(&self) -> u64 {
        self.channels[self.master].late
    }

    /// The longest silence, in samples, between a sound and what is still to come of it, as the
    /// effects are set now: the delays on the way with the most of them, one after the other.
    pub fn echo(&self) -> u64 {
        let mut held = vec![0u64; self.channels.len()];
        for &at in &self.order {
            let channel = &self.channels[at];
            held[at] += channel.inserts.iter().map(|insert| insert.effect.echo() as u64).sum::<u64>();
            let ways = channel.sends.iter().map(|send| send.to).chain(channel.output.iter().map(|(to, _)| *to));
            for to in ways {
                held[to] = held[to].max(held[at]);
            }
        }
        held[self.master]
    }

    /// The next sample the sources play.
    pub fn position(&self) -> u64 {
        self.position
    }

    /// Starts again at `sample`, with nothing of what sounded before.
    pub fn seek(&mut self, sample: u64) {
        self.position = sample;
        for channel in &mut self.channels {
            if let Some(source) = &mut channel.source {
                source.seek(sample);
            }
            for insert in &mut channel.inserts {
                let at = grid_start(sample).saturating_sub(insert.late);
                follow(insert, at);
                insert.effect.reset();
                insert.dry.clear();
            }
            channel.sends.iter_mut().for_each(|send| send.delay.clear());
            if let Some((_, delay)) = &mut channel.output {
                delay.clear();
            }
            channel.peak = [0.0; 2];
        }
        self.inputs.iter_mut().for_each(|input| *input = [[0.0; GRID]; 2]);
    }

    /// The highest level of strip `at` after its volume since the last call, left and right.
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
            let room = GRID - (self.position % GRID as u64) as usize;
            let count = room.min(frames - done);
            self.step(count, tap);
            let mix = &mut self.inputs[self.master];
            left[done..done + count].copy_from_slice(&mix[0][..count]);
            right[done..done + count].copy_from_slice(&mix[1][..count]);
            *mix = [[0.0; GRID]; 2];
            done += count;
        }
    }

    /// Computes the next `count` samples, within one step of the grid, and leaves the mix in the
    /// master's input.
    fn step(&mut self, count: usize, tap: Tap) {
        let start = self.position;
        let on_grid = start.is_multiple_of(GRID as u64);
        for turn in 0..self.order.len() {
            let at = self.order[turn];
            let mut sound = std::mem::replace(&mut self.inputs[at], [[0.0; GRID]; 2]);
            let channel = &mut self.channels[at];
            if !channel.heard && channel.sends.is_empty() {
                continue;
            }
            if let Some(source) = &mut channel.source {
                let [left, right] = &mut sound;
                source.render(start, &mut left[..count], &mut right[..count]);
            }
            for insert in &mut channel.inserts {
                if on_grid {
                    follow(insert, start.saturating_sub(insert.late));
                }
                through(insert, &mut sound, start, count);
            }
            let content = |i: usize| (start + i as u64).saturating_sub(channel.late);
            for send in channel.sends.iter_mut().filter(|send| send.pre_fader) {
                pass(send, &sound, &mut self.inputs, count, content);
            }
            let (volume, muted) = (&channel.volume_db, &channel.muted);
            let steady = (volume.is_fixed() && muted.is_fixed()).then(|| fader(volume.value, muted.value));
            for i in 0..count {
                let gain = steady.unwrap_or_else(|| fader(volume.at(content(i)), muted.at(content(i))));
                for (side, peak) in sound.iter_mut().zip(&mut channel.peak) {
                    side[i] *= gain;
                    *peak = peak.max(side[i].abs());
                }
            }
            for send in channel.sends.iter_mut().filter(|send| !send.pre_fader) {
                pass(send, &sound, &mut self.inputs, count, content);
            }
            let pan = &channel.pan;
            let steady = pan.is_fixed().then(|| balance(pan.value));
            for i in 0..count {
                let (left, right) = steady.unwrap_or_else(|| balance(pan.at(content(i))));
                sound[0][i] *= left;
                sound[1][i] *= right;
            }
            // The first `late` samples after a start hold nothing yet.
            let early = channel.late.saturating_sub(start).min(count as u64) as usize;
            if channel.heard && early < count {
                tap(at, content(early), &sound[0][early..count], &sound[1][early..count]);
            }
            match &mut channel.output {
                None => self.inputs[at] = sound,
                Some(_) if !channel.heard => {}
                Some((to, delay)) => {
                    let input = &mut self.inputs[*to];
                    for i in 0..count {
                        let [left, right] = delay.pass([sound[0][i], sound[1][i]]);
                        input[0][i] += left;
                        input[1][i] += right;
                    }
                }
            }
        }
        self.position += count as u64;
    }
}

fn grid_start(sample: u64) -> u64 {
    sample - sample % GRID as u64
}

/// Sets the effect's parameters to their lanes' values at `sample`.
fn follow(insert: &mut Fitted, sample: u64) {
    for (id, lane) in &insert.params {
        insert.effect.set_param(id, lane.at(sample));
    }
}

/// Sends `sound` through an effect.
fn through(insert: &mut Fitted, sound: &mut Block, start: u64, count: usize) {
    let before = *sound;
    let [left, right] = sound;
    insert.effect.process(&mut [&mut left[..count], &mut right[..count]]);
    let late = insert.late + insert.effect.latency() as u64;
    for i in 0..count {
        let dry = insert.dry.pass([before[0][i], before[1][i]]);
        let mix = if insert.mix.is_fixed() { insert.mix.value } else { insert.mix.at((start + i as u64).saturating_sub(late)) };
        if mix < 1.0 {
            left[i] = dry[0] + (left[i] - dry[0]) * mix;
            right[i] = dry[1] + (right[i] - dry[1]) * mix;
        }
    }
}

/// Adds a send's share of `sound` to the strip it goes to.
fn pass(send: &mut Way, sound: &Block, inputs: &mut [Block], count: usize, content: impl Fn(usize) -> u64) {
    let input = &mut inputs[send.to];
    let steady = send.level_db.is_fixed().then(|| fader(send.level_db.value, 0.0));
    for i in 0..count {
        let gain = steady.unwrap_or_else(|| fader(send.level_db.at(content(i)), 0.0));
        let [left, right] = send.delay.pass([sound[0][i] * gain, sound[1][i] * gain]);
        input[0][i] += left;
        input[1][i] += right;
    }
}

/// The gain of a volume and a mute.
fn fader(db: f32, muted: f32) -> f32 {
    if muted >= 0.5 || db <= SILENCE_DB { 0.0 } else { math::db_to_gain(db) }
}

/// The gains of the sides of a stereo strip: in the middle both are 1, and turning to one side takes
/// the other down along the constant-power curve.
fn balance(pan: f32) -> (f32, f32) {
    let down = |turned: f32| {
        // The cosine of a quarter turn is not quite 0 in a float: hard over is silent.
        if turned >= 1.0 { 0.0 } else { math::cos((turned + 1.0) * std::f32::consts::FRAC_PI_4) * std::f32::consts::SQRT_2 }
    };
    if pan > 0.0 {
        (down(pan), 1.0)
    } else if pan < 0.0 {
        (1.0, down(-pan))
    } else {
        (1.0, 1.0)
    }
}

#[cfg(test)]
mod tests;
