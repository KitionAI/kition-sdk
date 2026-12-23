//! One strip of a running mix: its effects, its fader and its ways out.

use kition_media_audio_dsp::{AudioEffect, create_effect, math};

use crate::lane::{GLIDE, Glide};
use crate::{Block, GRID, GraphError, Insert, Lane, SILENCE_DB, Strip};

/// A delay of a fixed number of samples.
#[derive(Default)]
struct Line {
    sounds: Vec<[f32; 2]>,
    at: usize,
}

impl Line {
    #[inline]
    fn pass(&mut self, sound: [f32; 2]) -> [f32; 2] {
        let Some(slot) = self.sounds.get_mut(self.at) else { return sound };
        let out = std::mem::replace(slot, sound);
        self.at = if self.at + 1 == self.sounds.len() { 0 } else { self.at + 1 };
        out
    }
}

/// A delay that can take over from one of another length.
#[derive(Default)]
pub(crate) struct Delay {
    line: Line,
    before: Line,
    /// How many samples the line before is still wanted: until this one is full, and then as the
    /// sound glides over to it.
    wanted: u32,
}

impl Delay {
    pub(crate) fn new(samples: u64) -> Delay {
        Delay { line: Line { sounds: vec![[0.0; 2]; samples as usize], at: 0 }, ..Delay::default() }
    }

    pub(crate) fn len(&self) -> u32 {
        self.line.sounds.len() as u32
    }

    #[inline]
    fn pass(&mut self, sound: [f32; 2]) -> [f32; 2] {
        let out = self.line.pass(sound);
        if self.wanted == 0 {
            return out;
        }
        let before = self.before.pass(sound);
        self.wanted -= 1;
        let rest = self.wanted.min(GLIDE) as f32 / GLIDE as f32;
        [out[0] + (before[0] - out[0]) * rest, out[1] + (before[1] - out[1]) * rest]
    }

    fn clear(&mut self) {
        self.line.sounds.fill([0.0; 2]);
        self.wanted = 0;
    }

    /// Goes on from `old`; answers how many samples it takes to be done with it.
    fn take_over(&mut self, old: &mut Delay) -> u32 {
        if self.len() == old.len() {
            std::mem::swap(self, old);
            return self.wanted;
        }
        std::mem::swap(&mut self.before, &mut old.line);
        self.wanted = self.len() + GLIDE;
        self.wanted
    }
}

/// An effect in its place.
pub(crate) struct Fitted {
    /// `None` while it is still at work in the mix this one takes over from.
    effect: Option<Box<dyn AudioEffect>>,
    /// The id it was asked for by.
    pub(crate) kind: String,
    params: Vec<(String, Lane)>,
    /// Whether the effect has the values of the parameters that do not move.
    settled: bool,
    mix: Lane,
    mix_glide: Glide,
    /// How late the sound is before this effect.
    pub(crate) late: u64,
    /// How much later it makes it.
    pub(crate) latency: u64,
    /// The sound before the effect, as late as the effect makes it.
    dry: Delay,
    /// Whether it belongs to the strip: false for one that was taken out, until it is no more heard.
    pub(crate) stays: bool,
    /// How much of the strip's sound goes through it.
    share: Glide,
    /// How many samples it is not heard yet, because it answers late.
    silent: u64,
    /// Nothing has passed since it was set back.
    clean: bool,
    /// Its place in the strip this one goes on from.
    pub(crate) from: Option<usize>,
}

impl Fitted {
    pub(crate) fn new(insert: &Insert, rate: f32) -> Result<Fitted, GraphError> {
        let effect = create_effect(&insert.effect, rate, 2).ok_or_else(|| GraphError::UnknownEffect(insert.effect.clone()))?;
        let latency = effect.latency() as u64;
        Ok(Fitted {
            effect: Some(effect),
            kind: insert.effect.clone(),
            params: insert.params.clone(),
            settled: false,
            mix: insert.mix.clone(),
            mix_glide: Glide::default(),
            late: 0,
            latency,
            dry: Delay::new(latency),
            stays: true,
            share: Glide::default(),
            silent: 0,
            clean: false,
            from: None,
        })
    }

    /// An effect that is there already, as `insert` has it now, or on its way out without one.
    pub(crate) fn going_on(insert: Option<&Insert>, from: usize, old: &Fitted) -> Fitted {
        let mut params = insert.map_or_else(Vec::new, |insert| insert.params.clone());
        let specs = old.effect.as_ref().map_or(&[][..], |effect| effect.params());
        // What is not said any more is at its default again.
        for (id, _) in &old.params {
            if let Some(spec) = specs.iter().find(|spec| spec.id == id).filter(|_| params.iter().all(|(set, _)| set != id)) {
                params.push((id.clone(), Lane::fixed(spec.default)));
            }
        }
        Fitted {
            effect: None,
            kind: old.kind.clone(),
            params,
            settled: false,
            mix: insert.map_or_else(Lane::default, |insert| insert.mix.clone()),
            mix_glide: Glide::default(),
            late: 0,
            latency: old.latency,
            dry: Delay::default(),
            stays: insert.is_some(),
            share: Glide::default(),
            silent: 0,
            clean: false,
            from: Some(from),
        }
    }

    /// Sets the parameters to their lanes' values at `sample`.
    pub(crate) fn follow(&mut self, sample: u64) {
        let Some(effect) = &mut self.effect else { return };
        for (id, lane) in self.params.iter().filter(|(_, lane)| !self.settled || !lane.is_fixed()) {
            effect.set_param(id, lane.at(sample));
        }
        self.settled = true;
    }

    /// Forgets what it has heard; its parameters are at once what they are at `sample`.
    pub(crate) fn reset(&mut self, sample: u64) {
        (self.mix_glide, self.share, self.silent) = Default::default();
        // Setting back a long delay takes a while.
        if self.clean && self.params.iter().all(|(_, lane)| lane.is_fixed()) {
            return;
        }
        self.follow(sample);
        if let Some(effect) = &mut self.effect {
            effect.reset();
        }
        self.dry.clear();
        self.clean = true;
    }

    pub(crate) fn echo(&self) -> u64 {
        self.effect.as_ref().filter(|_| self.stays).map_or(0, |effect| effect.echo() as u64)
    }

    /// Glides from where the mix was at sample `before` of the music to where it is at `now`.
    fn turn(&mut self, before: u64, now: u64) {
        self.mix_glide.jump(self.mix.at(before), self.mix.at(now));
    }

    /// Goes on from `old`, with the music at `before` there and at `now` here; answers how many samples
    /// something of the old way is still heard.
    fn take_over(&mut self, old: &mut Fitted, before: u64, now: u64) -> u32 {
        std::mem::swap(&mut self.effect, &mut old.effect);
        std::mem::swap(&mut self.dry, &mut old.dry);
        (self.mix_glide, self.share, self.silent, self.clean) = (old.mix_glide, old.share, old.silent, old.clean);
        if self.stays {
            self.mix_glide.jump(old.mix.at(before), self.mix.at(now));
            return 0;
        }
        std::mem::swap(&mut self.params, &mut old.params);
        std::mem::swap(&mut self.mix, &mut old.mix);
        self.share.jump(1.0, 0.0);
        GLIDE
    }

    /// Comes into a strip that is sounding; answers how many samples that takes.
    fn come_in(&mut self) -> u32 {
        self.share = Glide::default();
        self.share.jump(0.0, 1.0);
        self.silent = self.latency;
        self.latency as u32 + GLIDE
    }

    /// Sends `sound` through the effect. `music` gives the sample of the music of each sample that comes out.
    pub(crate) fn pass(&mut self, sound: &mut Block, count: usize, music: impl Fn(usize) -> u64) {
        let whole = self.share.is_over();
        if whole && !self.stays {
            return;
        }
        let Some(effect) = &mut self.effect else { return };
        self.clean = false;
        let before = *sound;
        let [left, right] = sound;
        effect.process(&mut [&mut left[..count], &mut right[..count]]);
        for i in 0..count {
            let dry = self.dry.pass([before[0][i], before[1][i]]);
            let mix = self.mix_glide.next(if self.mix.is_fixed() { self.mix.value } else { self.mix.at(music(i)) });
            if mix < 1.0 {
                left[i] = dry[0] + (left[i] - dry[0]) * mix;
                right[i] = dry[1] + (right[i] - dry[1]) * mix;
            }
        }
        if whole {
            return;
        }
        for i in 0..count {
            let share = if self.silent > 0 {
                self.silent -= 1;
                0.0
            } else {
                self.share.next(if self.stays { 1.0 } else { 0.0 })
            };
            left[i] = before[0][i] + (left[i] - before[0][i]) * share;
            right[i] = before[1][i] + (right[i] - before[1][i]) * share;
        }
    }
}

/// Where a way out leaves its strip.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Tapped {
    BeforeFader,
    AfterFader,
    /// After the pan: where a strip plays into its output.
    AfterPan,
}

/// A way out of a strip: a send, or its output.
pub(crate) struct Way {
    pub(crate) to: usize,
    pub(crate) tapped: Tapped,
    /// How much of the sound goes this way; `None` is all of it.
    level_db: Option<Lane>,
    /// Whether it is heard: false when only others are soloed.
    pub(crate) open: bool,
    /// Whether it belongs to the strip: false for one that is no more, until it is silent.
    pub(crate) stays: bool,
    glide: Glide,
    pub(crate) delay: Delay,
    /// Its place in the strip this one goes on from.
    pub(crate) from: Option<usize>,
}

impl Way {
    pub(crate) fn new(to: usize, tapped: Tapped, level_db: Option<Lane>, open: bool, wait: u64) -> Way {
        Way { to, tapped, level_db, open, stays: true, glide: Glide::default(), delay: Delay::new(wait), from: None }
    }

    /// The bytes a way takes that holds the sound back for `wait` samples.
    pub(crate) fn memory(wait: u64) -> u64 {
        (size_of::<Way>() as u64).saturating_add(wait.saturating_mul(size_of::<[f32; 2]>() as u64))
    }

    /// The way `old` of a strip, on its way out.
    pub(crate) fn leaving(to: usize, from: usize, old: &Way) -> Way {
        Way { stays: false, from: Some(from), ..Way::new(to, old.tapped, None, false, u64::from(old.delay.len())) }
    }

    fn level(&self, sample: u64) -> f32 {
        match &self.level_db {
            _ if !self.open => 0.0,
            Some(level) => fader(level.at(sample), 0.0),
            None => 1.0,
        }
    }

    /// Whether nothing goes this way and nothing is on it.
    pub(crate) fn is_empty(&self) -> bool {
        !self.open && self.glide.is_over() && self.delay.len() == 0 && self.delay.wanted == 0
    }

    /// Shuts it, with the music at `sample`; answers how many samples it is still heard.
    fn shut(&mut self, sample: u64) -> u32 {
        let level = self.level(sample);
        self.open = false;
        self.glide.jump(level, 0.0);
        self.delay.len() + GLIDE
    }

    /// Goes on from `old`, with the music at `before` there and at `now` here; answers how many samples
    /// something of the old way is still heard.
    fn take_over(&mut self, old: &mut Way, before: u64, now: u64) -> u32 {
        self.glide = old.glide;
        self.glide.jump(old.level(before), self.level(now));
        let late = self.delay.take_over(&mut old.delay);
        if self.glide.is_over() { late } else { late.max(self.delay.len() + GLIDE) }
    }

    /// Adds its share of `sound` to the strip it goes to.
    pub(crate) fn pass(&mut self, sound: &Block, inputs: &mut [Block], count: usize, music: impl Fn(usize) -> u64) {
        let steady = (!self.open || self.level_db.as_ref().is_none_or(Lane::is_fixed)).then(|| self.level(0));
        let Some(input) = inputs.get_mut(self.to) else { return };
        for i in 0..count {
            let level = steady.unwrap_or_else(|| self.level(music(i)));
            let gain = self.glide.next(level);
            let [left, right] = self.delay.pass([sound[0][i] * gain, sound[1][i] * gain]);
            input[0][i] += left;
            input[1][i] += right;
        }
    }
}

pub(crate) struct Channel<S> {
    pub(crate) source: Option<S>,
    pub(crate) inserts: Vec<Fitted>,
    volume_db: Lane,
    pan: Lane,
    muted: Lane,
    fader: Glide,
    balance: [Glide; 2],
    /// How late the sound is after the inserts.
    pub(crate) late: u64,
    pub(crate) ways: Vec<Way>,
    pub(crate) peak: [f32; 2],
    /// The clock at which a strip that is no more falls silent.
    pub(crate) until: Option<u64>,
    /// The strip it goes on from.
    pub(crate) from: Option<usize>,
}

impl<S> Channel<S> {
    pub(crate) fn new(strip: &Strip, source: Option<S>, inserts: Vec<Fitted>) -> Channel<S> {
        Channel {
            source,
            inserts,
            volume_db: strip.volume_db.clone(),
            pan: strip.pan.clone(),
            muted: strip.muted.clone(),
            fader: Glide::default(),
            balance: [Glide::default(); 2],
            late: 0,
            ways: Vec::new(),
            peak: [0.0; 2],
            until: None,
            from: None,
        }
    }

    pub(crate) fn gain(&self, sample: u64) -> f32 {
        fader(self.volume_db.at(sample), self.muted.at(sample))
    }

    /// Glides from where the controls were at sample `before` of the music to where they are at `now`.
    pub(crate) fn turn(&mut self, before: u64, now: u64) {
        self.fader.jump(self.gain(before), self.gain(now));
        let (was, is) = (balance(self.pan.at(before)), balance(self.pan.at(now)));
        self.balance[0].jump(was.0, is.0);
        self.balance[1].jump(was.1, is.1);
        for way in &mut self.ways {
            way.glide.jump(way.level(before), way.level(now));
        }
    }

    pub(crate) fn turn_insert(&mut self, at: usize, before: u64, now: u64) {
        if let Some(insert) = self.inserts.get_mut(at) {
            insert.turn(before, now);
        }
    }

    /// Forgets all but the controls.
    pub(crate) fn clear(&mut self) {
        self.fader = Glide::default();
        self.balance = [Glide::default(); 2];
        for way in &mut self.ways {
            way.glide = Glide::default();
            way.delay.clear();
        }
        self.peak = [0.0; 2];
    }

    /// Puts mute and volume on `sound`.
    pub(crate) fn fade(&mut self, sound: &mut Block, count: usize, music: impl Fn(usize) -> u64) {
        let (volume, muted) = (&self.volume_db, &self.muted);
        let steady = (volume.is_fixed() && muted.is_fixed()).then(|| fader(volume.value, muted.value));
        for i in 0..count {
            let gain = self.fader.next(steady.unwrap_or_else(|| fader(volume.at(music(i)), muted.at(music(i)))));
            for (side, peak) in sound.iter_mut().zip(&mut self.peak) {
                side[i] *= gain;
                *peak = peak.max(side[i].abs());
            }
        }
    }

    /// Puts the pan on `sound`.
    pub(crate) fn turn_aside(&mut self, sound: &mut Block, count: usize, music: impl Fn(usize) -> u64) {
        let pan = &self.pan;
        let steady = pan.is_fixed().then(|| balance(pan.value));
        let [to_left, to_right] = &mut self.balance;
        for i in 0..count {
            let (left, right) = steady.unwrap_or_else(|| balance(pan.at(music(i))));
            sound[0][i] *= to_left.next(left);
            sound[1][i] *= to_right.next(right);
        }
    }

    /// Goes on from the strip `old`; `music` gives the sample of the music that is that many samples late.
    /// Answers how many samples something of the old strip is still heard.
    pub(crate) fn take_over(&mut self, old: &mut Channel<S>, music: impl Fn(u64) -> u64) -> u32 {
        let mut fading = 0;
        for insert in &mut self.inserts {
            let late = insert.late + insert.latency;
            fading = fading.max(match insert.from.and_then(|from| old.inserts.get_mut(from)) {
                Some(old) => insert.take_over(old, music(old.late + old.latency), music(late)),
                None => insert.come_in(),
            });
        }
        let (before, now) = (music(old.late), music(self.late));
        self.fader = old.fader;
        self.fader.jump(old.gain(before), self.gain(now));
        let (was, is) = (balance(old.pan.at(before)), balance(self.pan.at(now)));
        self.balance = old.balance;
        self.balance[0].jump(was.0, is.0);
        self.balance[1].jump(was.1, is.1);
        for way in &mut self.ways {
            match way.from.and_then(|from| old.ways.get_mut(from)) {
                Some(old) => fading = fading.max(way.take_over(old, before, now)),
                None => {
                    let level = way.level(now);
                    way.glide.jump(0.0, level);
                }
            }
        }
        self.peak = old.peak;
        fading
    }

    /// Falls silent, as a strip that is no more; `places` tells where each strip it played into is now.
    pub(crate) fn leave(&mut self, places: &[Option<usize>], music: impl Fn(u64) -> u64) -> u32 {
        let now = music(self.late);
        let mut fading = GLIDE;
        for way in &mut self.ways {
            // One to a strip that is not there is not computed.
            way.to = places.get(way.to).copied().flatten().unwrap_or(usize::MAX);
            fading = fading.max(way.shut(now));
        }
        fading
    }
}

/// The gain of a volume and a mute.
pub(crate) fn fader(db: f32, muted: f32) -> f32 {
    if muted >= 0.5 || db <= SILENCE_DB { 0.0 } else { math::db_to_gain(db) }
}

/// The gains of the sides of a stereo strip: in the middle both are 1, and turning to one side takes
/// the other down along the constant-power curve.
pub(crate) fn balance(pan: f32) -> (f32, f32) {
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

/// A block of silence.
pub(crate) const QUIET: Block = [[0.0; GRID]; 2];
