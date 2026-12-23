//! Many notes at once: which voice plays which note, and which one makes room for another.

use std::sync::Arc;

use crate::{GRID, Instrument, InstrumentInfo, Note, ParamSpec};

/// Room beside an instrument's voices for the ones that fall silent quickly to make place.
const ENDING: usize = 8;
/// How many samples a voice takes to fall silent for another.
const CUT: u32 = 128;
/// How many it takes when another note damps it, as a closed hat does an open one, or its sound is no more.
const DAMPED: u32 = 480;
/// The most parameters an instrument has.
const PARAMS: usize = 16;

/// Stereo sound of one step of the grid.
pub(crate) type Step = [[f32; GRID]; 2];

/// The sound an instrument was given to play.
pub(crate) type Given<'a> = Option<&'a Arc<crate::Sound>>;

/// The values of an instrument's parameters.
pub(crate) struct Values {
    specs: &'static [ParamSpec],
    values: [f32; PARAMS],
}

impl Values {
    pub(crate) fn get(&self, id: &str) -> f32 {
        let at = self.specs.iter().position(|spec| spec.id == id);
        debug_assert!(at.is_some(), "no parameter {id}");
        at.map_or(0.0, |at| self.values[at])
    }

    /// The value of a parameter that not every instrument of a family has.
    pub(crate) fn find(&self, id: &str) -> Option<f32> {
        self.specs.iter().position(|spec| spec.id == id).map(|at| self.values[at])
    }
}

/// What one kind of instrument sounds like; [`Poly`] makes an instrument of it.
pub(crate) trait Sound: 'static {
    const INFO: &'static InstrumentInfo;
    /// Whether it plays the sound it is given.
    const PLAYS_SOUND: bool = false;
    /// Whether it plays one note at a time, as a breath or a bow does: a new one ends the one before.
    const SOLO: bool = false;
    /// The parameters as the voices use them.
    type Settings: Copy + Send;
    /// One sounding note.
    type Voice: Send;
    /// What works on all voices together.
    type Bus: Copy + Default + Send;

    fn settings(values: &Values, rate: f32) -> Self::Settings;
    /// A note at its first sample; `None` when it has no sound. `sound` is the one the instrument was given.
    fn start(note: &Note, settings: &Self::Settings, rate: f32, sound: Given) -> Option<Self::Voice>;
    fn release(voice: &mut Self::Voice);
    /// For a voice that plays to its end however it is let go of: how many samples it takes to fall silent
    /// when the music is stopped.
    fn one_shot(_voice: &Self::Voice, _settings: &Self::Settings) -> Option<u32> {
        None
    }
    /// On the grid, before the samples from there on.
    fn step(voice: &mut Self::Voice, settings: &Self::Settings, rate: f32);
    /// The next `count` samples of silence made sound, the first one `offset` after a point of the grid.
    fn render(voice: &mut Self::Voice, settings: &Self::Settings, rate: f32, offset: usize, count: usize, out: &mut Step);
    /// How loud a voice is now, next to others of the instrument.
    fn level(voice: &Self::Voice) -> f32;
    /// Whether nothing is heard of it any more.
    fn over(voice: &Self::Voice, settings: &Self::Settings) -> bool;
    /// Whether the first note damps the second one.
    fn damps(_new: &Note, _sounding: &Note) -> bool {
        false
    }
    /// A new voice of a solo instrument, not heard yet, and the one before it, which was let go of so many samples
    /// ago or is held still. Answers how many samples the one before takes to fall silent.
    fn follow(_new: &mut Self::Voice, _before: &Self::Voice, _since: Option<u32>, _settings: &Self::Settings, _rate: f32) -> u32 {
        CUT
    }
    /// Works on the sum of the voices, sample for sample as `render`.
    fn mix(_bus: &mut Self::Bus, _settings: &Self::Settings, _offset: usize, _count: usize, _sum: &mut Step) {}
}

struct Slot<V> {
    note: Note,
    /// When it was let go of, counted in notes.
    released: Option<u64>,
    /// How many samples ago that was.
    since: u32,
    /// Once it falls silent for another: how many samples of how many are left.
    ending: Option<(u32, u32)>,
    voice: V,
}

pub(crate) struct Poly<S: Sound> {
    rate: f32,
    values: Values,
    settings: S::Settings,
    /// A parameter was set after `settings` were made.
    changed: bool,
    slots: Vec<Option<Slot<S::Voice>>>,
    releases: u64,
    bus: S::Bus,
    sound: Option<Arc<crate::Sound>>,
}

impl<S: Sound> Poly<S> {
    pub(crate) fn boxed(rate: f32) -> Box<dyn Instrument>
    where
        Self: Send,
    {
        let specs = S::INFO.params;
        let mut values = Values { specs, values: [0.0; PARAMS] };
        values.values.iter_mut().zip(specs).for_each(|(value, spec)| *value = spec.default);
        let settings = S::settings(&values, rate);
        let slots = (0..S::INFO.voices + ENDING).map(|_| None).collect();
        Box::new(Poly::<S> { rate, values, settings, changed: false, slots, releases: 0, bus: S::Bus::default(), sound: None })
    }

    fn settle(&mut self) {
        if std::mem::take(&mut self.changed) {
            self.settings = S::settings(&self.values, self.rate);
        }
    }

    /// Ends the voice let go of first, or else the softest one.
    fn make_room(&mut self) {
        let playing = || self.slots.iter().enumerate().filter_map(|(at, slot)| Some((at, slot.as_ref().filter(|slot| slot.ending.is_none())?)));
        let released = playing().filter_map(|(at, slot)| Some((slot.released?, at))).min().map(|(_, at)| at);
        let softest = || playing().min_by(|(_, a), (_, b)| S::level(&a.voice).total_cmp(&S::level(&b.voice))).map(|(at, _)| at);
        if let Some(slot) = released.or_else(softest).and_then(|at| self.slots[at].as_mut()) {
            slot.ending = Some((CUT, CUT));
        }
    }

    /// Voices that are over go, the others take their next step.
    fn step(&mut self) {
        self.settle();
        for place in &mut self.slots {
            let Some(slot) = place else { continue };
            if slot.ending.is_some_and(|(left, _)| left == 0) || S::over(&slot.voice, &self.settings) {
                *place = None;
            } else {
                S::step(&mut slot.voice, &self.settings, self.rate);
            }
        }
    }
}

impl<S: Sound> Instrument for Poly<S>
where
    Self: Send,
{
    fn id(&self) -> &'static str {
        S::INFO.id
    }

    fn params(&self) -> &'static [ParamSpec] {
        S::INFO.params
    }

    fn set_param(&mut self, id: &str, value: f32) -> bool {
        let Some(at) = self.values.specs.iter().position(|spec| spec.id == id) else { return false };
        let value = self.values.specs[at].sanitize(value);
        self.changed |= self.values.values[at] != value;
        self.values.values[at] = value;
        true
    }

    fn set_sound(&mut self, sound: Option<Arc<crate::Sound>>) {
        let same = match (&self.sound, &sound) {
            (Some(now), Some(new)) => Arc::ptr_eq(now, new),
            (now, new) => now.is_none() && new.is_none(),
        };
        if same || !S::PLAYS_SOUND {
            return;
        }
        for slot in self.slots.iter_mut().flatten().filter(|slot| slot.ending.is_none()) {
            slot.ending = Some((DAMPED, DAMPED));
        }
        self.sound = sound;
    }

    fn note_on(&mut self, note: Note) {
        self.settle();
        let note = Note { pitch: note.pitch.clamp(0.0, 127.0), velocity: note.velocity.clamp(0.0, 1.0), ..note };
        let Some(mut voice) = S::start(&note, &self.settings, self.rate, self.sound.as_ref()) else { return };
        for slot in self.slots.iter_mut().flatten().filter(|slot| slot.ending.is_none()) {
            if S::SOLO {
                let since = slot.released.map(|_| slot.since);
                let fades = S::follow(&mut voice, &slot.voice, since, &self.settings, self.rate).max(1);
                slot.ending = Some((fades, fades));
            } else if S::damps(&note, &slot.note) {
                slot.ending = Some((DAMPED, DAMPED));
            }
        }
        if self.active_voices() >= S::INFO.voices {
            self.make_room();
        }
        let free = self.slots.iter().position(Option::is_none);
        let nearest_end =
            || (0..self.slots.len()).min_by_key(|at| self.slots[*at].as_ref().and_then(|slot| slot.ending).map_or(u32::MAX, |(left, _)| left));
        if let Some(at) = free.or_else(nearest_end) {
            self.slots[at] = Some(Slot { note, released: None, since: 0, ending: None, voice });
        }
    }

    fn note_off(&mut self, key: u64) {
        for slot in self.slots.iter_mut().flatten().filter(|slot| slot.note.key == key && slot.released.is_none()) {
            self.releases += 1;
            slot.released = Some(self.releases);
            S::release(&mut slot.voice);
        }
    }

    fn end_one_shots(&mut self) {
        self.settle();
        for slot in self.slots.iter_mut().flatten().filter(|slot| slot.ending.is_none()) {
            slot.ending = S::one_shot(&slot.voice, &self.settings).map(|samples| (samples, samples));
        }
    }

    fn reset(&mut self) {
        self.slots.iter_mut().for_each(|slot| *slot = None);
        self.releases = 0;
        self.bus = S::Bus::default();
        self.settle();
    }

    fn render(&mut self, start: u64, left: &mut [f32], right: &mut [f32]) {
        let frames = left.len().min(right.len());
        let mut done = 0;
        while done < frames {
            let offset = ((start + done as u64) % GRID as u64) as usize;
            if offset == 0 {
                self.step();
            }
            let count = (GRID - offset).min(frames - done);
            let mut sum = [[0.0; GRID]; 2];
            for slot in self.slots.iter_mut().flatten() {
                let mut own = [[0.0; GRID]; 2];
                S::render(&mut slot.voice, &self.settings, self.rate, offset, count, &mut own);
                if slot.released.is_some() {
                    slot.since = slot.since.saturating_add(count as u32);
                }
                if let Some((samples, of)) = &mut slot.ending {
                    for i in 0..count {
                        let gain = *samples as f32 / *of as f32;
                        own.iter_mut().for_each(|side| side[i] *= gain);
                        *samples = samples.saturating_sub(1);
                    }
                }
                for (sum, own) in sum.iter_mut().zip(&own) {
                    sum[..count].iter_mut().zip(own).for_each(|(sum, own)| *sum += own);
                }
            }
            S::mix(&mut self.bus, &self.settings, offset, count, &mut sum);
            for (out, sum) in [&mut left[done..done + count], &mut right[done..done + count]].into_iter().zip(&sum) {
                out.iter_mut().zip(sum).for_each(|(out, sum)| *out += sum);
            }
            done += count;
        }
    }

    fn active_voices(&self) -> usize {
        self.slots.iter().flatten().filter(|slot| slot.ending.is_none()).count()
    }
}
