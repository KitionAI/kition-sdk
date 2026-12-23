//! The recordings of a part: each sample of a take is a sample of its sound.

use std::collections::HashMap;
use std::sync::Arc;

use kition_media_mixer::GLIDE;
use kition_media_synth::Sound;

use crate::Take;

/// Decoded sounds by key, at the sample rate of the score that plays them.
pub type Sounds = HashMap<u64, Arc<Sound>>;

/// How many takes that begin or end in their middle are faded at once.
const FADES: usize = 32;

/// How many samples a take fades over where the music turns to another place: short, so that a loop
/// which starts with a drum keeps the drum.
const TURN: u32 = 128;

/// A take and the place of its sound among the ones of its part.
#[derive(Clone, Copy)]
struct Laid {
    take: Take,
    sound: usize,
}

/// The takes of a part in the order they start.
#[derive(Default)]
struct Lay {
    takes: Vec<Laid>,
    /// The latest end of each take and all before it.
    ends: Vec<u64>,
    /// In the order of their keys; `None` for one that is not there.
    sounds: Vec<(u64, Option<Arc<Sound>>)>,
}

/// A take that began in its middle.
#[derive(Clone, Copy)]
struct Rising {
    take: usize,
    left: u32,
    of: u32,
}

/// What is still heard of a take that ended in its middle.
struct Falling {
    sound: Arc<Sound>,
    /// The sample of the sound that is next, and how many there are until the take's own end.
    next: i64,
    until: u64,
    gain: f32,
    left: u32,
    of: u32,
}

/// A take as it sounds at a sample of the music.
#[derive(Clone, Copy)]
struct Heard<'a> {
    at: usize,
    take: Take,
    sound: &'a Arc<Sound>,
    /// The sample of the sound.
    next: i64,
    /// How many samples there are until the take's end, that one among them.
    until: u64,
}

/// Plays the takes of a part.
#[derive(Default)]
pub(crate) struct Takes {
    lay: Lay,
    rising: Vec<Rising>,
    /// The ones before a turn, while it finds out which go on.
    before: Vec<Rising>,
    falling: Vec<Falling>,
    /// Whether something was given since it was last sought.
    given: bool,
}

impl Lay {
    /// The takes that sound somewhere from `from` up to `until`, the last to start first.
    fn among(&self, from: u64, until: u64) -> impl Iterator<Item = (usize, &Laid)> {
        let started = self.takes.partition_point(|laid| laid.take.start < until);
        let before = self.takes.iter().zip(&self.ends).enumerate().take(started).rev();
        let sounding = before.take_while(move |(_, (_, end))| **end > from);
        sounding.map(|(at, (laid, _))| (at, laid)).filter(move |(_, laid)| laid.take.end > from)
    }

    fn sound(&self, laid: &Laid) -> Option<&Arc<Sound>> {
        self.sounds.get(laid.sound)?.1.as_ref()
    }

    /// The takes that sound at `sample`, those that start there among them; at most as many as fade.
    fn heard(&self, sample: Option<u64>) -> impl Iterator<Item = Heard<'_>> {
        let here = sample.into_iter().flat_map(|sample| self.among(sample, sample.saturating_add(1)).map(move |(at, laid)| (at, laid, sample)));
        let heard = here.filter_map(|(at, laid, sample)| {
            let next = laid.take.from.checked_add_unsigned(sample - laid.take.start)?;
            Some(Heard { at, take: laid.take, sound: self.sound(laid)?, next, until: laid.take.end - sample })
        });
        heard.take(FADES)
    }

    /// The takes that sounded just before `sample`, as they would go on there; one that ends there has none
    /// of its samples left.
    fn sounded(&self, sample: Option<u64>) -> impl Iterator<Item = Heard<'_>> {
        let before = self.heard(sample.and_then(|sample| sample.checked_sub(1)));
        before.map(|heard| Heard { next: heard.next.saturating_add(1), until: heard.until - 1, ..heard })
    }
}

impl Heard<'_> {
    /// Whether the same samples of the same sound are heard.
    fn is_as(&self, other: &Heard) -> bool {
        self.next == other.next && Arc::ptr_eq(self.sound, other.sound)
    }
}

/// How much of a take is heard, of those on their way up.
fn risen(rising: &[Rising], take: usize) -> f32 {
    rising.iter().find(|rising| rising.take == take).map_or(1.0, |rising| (rising.of - rising.left) as f32 / rising.of as f32)
}

/// What sounded of `old` just before its sample `from` and does not go on in `new` at its sample `to`
/// falls, and what comes in there rises, both over `over` samples or as long as there are of the one that
/// falls. `None` is where the music stands.
///
/// At an edge the user has set there is no fade: a take that ends at `from` has nothing left to fall, and
/// one that starts at `to` begins as it is. Each of what comes is paired with one of what goes, the takes at
/// their edges first, so that one rises just as the other falls and the level stays.
fn cross(
    (old, had, from): (&Lay, &[Rising], Option<u64>),
    (new, to): (&Lay, Option<u64>),
    over: u32,
    rising: &mut Vec<Rising>,
    falling: &mut Vec<Falling>,
) {
    // Of takes that are all alike, as many go on as there are on both sides.
    let goes_on = |nth: usize, was: &Heard| {
        let alike = old.sounded(from).take(nth).filter(|other| other.is_as(was)).count();
        new.heard(to).filter(|now| now.is_as(was)).nth(alike)
    };
    let goes =
        |ends: bool| old.sounded(from).enumerate().filter(move |(_, was)| (was.until == 0) == ends).filter(|(nth, was)| goes_on(*nth, was).is_none());
    let comes = |starts: bool| {
        let now = new.heard(to).enumerate().filter(move |(_, now)| (Some(now.take.start) == to) == starts);
        now.filter(|(nth, now)| {
            let alike = new.heard(to).take(*nth).filter(|other| other.is_as(now)).count();
            old.sounded(from).filter(|was| was.is_as(now)).nth(alike).is_none()
        })
    };
    let fades = |was: &Heard| u32::try_from(was.until).unwrap_or(over).min(over);
    for (nth, was) in old.sounded(from).enumerate() {
        if let Some((now, rise)) = goes_on(nth, &was).zip(had.iter().find(|rising| rising.take == was.at)) {
            push(rising, Rising { take: now.at, ..*rise });
        }
    }
    let mut partners = goes(true).chain(goes(false));
    let (starting, sounding) = (comes(true).map(|now| (now, 0)), comes(false).map(|now| (now, over)));
    for ((_, now), alone) in starting.chain(sounding) {
        let over = partners.next().map_or(alone, |(_, was)| fades(&was));
        if over > 0 {
            push(rising, Rising { take: now.at, left: over, of: over });
        }
    }
    for (_, was) in goes(false) {
        fall(falling, &was, risen(had, was.at), fades(&was));
    }
}

/// Adds one if there is room, which is there from the start.
fn push<T>(to: &mut Vec<T>, one: T) {
    if to.len() < to.capacity() {
        to.push(one);
    }
}

/// Lets a take fade that has a level of `gain`; one that is softer than all makes room for it.
fn fall(falling: &mut Vec<Falling>, was: &Heard, gain: f32, over: u32) {
    if gain <= 0.0 {
        return;
    }
    if falling.len() >= FADES.min(falling.capacity()) {
        let Some(softest) = (0..falling.len()).min_by(|a, b| level(falling.get(*a)).total_cmp(&level(falling.get(*b)))) else { return };
        falling.remove(softest);
    }
    push(falling, Falling { sound: was.sound.clone(), next: was.next, until: was.until, gain, left: over, of: over });
}

fn level(falling: Option<&Falling>) -> f32 {
    falling.map_or(0.0, |falling| falling.gain * falling.left as f32 / falling.of as f32)
}

/// Adds the samples of `sound` from `next` on, each times what `gain` gives for its place.
fn add(sound: &Sound, next: i64, gain: impl Fn(usize) -> f32, left: &mut [f32], right: &mut [f32]) {
    // Before its first sample there is silence.
    let silent = usize::try_from(next.min(0).unsigned_abs()).unwrap_or(usize::MAX);
    let first = usize::try_from(next.max(0)).unwrap_or(usize::MAX);
    for (out, sound) in [(left, &sound.left), (right, &sound.right)] {
        let sound = sound.get(first..).unwrap_or_default();
        for (i, (out, sample)) in out.iter_mut().skip(silent).zip(sound).enumerate() {
            *out += sample * gain(silent + i);
        }
    }
}

impl Takes {
    /// The takes of a part, with their sounds out of `sounds`.
    pub(crate) fn of(mut takes: Vec<Take>, sounds: &Sounds) -> Takes {
        // Sound does not depend on the order they are given in.
        takes.sort_unstable_by_key(|take| (take.start, take.key, take.end, take.sound, take.from));
        let mut keys: Vec<u64> = takes.iter().map(|take| take.sound).collect();
        keys.sort_unstable();
        keys.dedup();
        let laid = takes.iter().map(|take| Laid { take: *take, sound: keys.partition_point(|key| *key < take.sound) });
        let ends = takes.iter().scan(0, |latest, take| {
            *latest = take.end.max(*latest);
            Some(*latest)
        });
        let lay = Lay { takes: laid.collect(), ends: ends.collect(), sounds: keys.iter().map(|key| (*key, sounds.get(key).cloned())).collect() };
        Takes { lay, ..Takes::default() }
    }

    /// Makes room for all that [`Takes::turn`], [`Takes::take_over`] and [`Takes::set_sound`] need.
    pub(crate) fn make_room(&mut self) {
        self.rising.reserve(FADES);
        self.before.reserve(FADES);
        self.falling.reserve(FADES);
    }

    /// Whether it is silent whatever the music does.
    pub(crate) fn is_empty(&self) -> bool {
        self.lay.takes.is_empty() && self.falling.is_empty()
    }

    /// Whether something fades in or out.
    fn is_fading(&self) -> bool {
        !(self.rising.is_empty() && self.falling.is_empty())
    }

    /// Adds the sound of the music from `sample` on; while the music stands, only what is still falling.
    pub(crate) fn sound(&mut self, sample: u64, moving: bool, left: &mut [f32], right: &mut [f32]) {
        let count = left.len().min(right.len());
        self.given |= count > 0;
        let end = sample.saturating_add(count as u64);
        for (at, laid) in self.lay.among(sample, end).filter(|_| moving) {
            let Some(sound) = self.lay.sound(laid) else { continue };
            let take = &laid.take;
            let from = take.start.max(sample);
            let Some(next) = take.from.checked_add_unsigned(from - take.start) else { continue };
            let part = (from - sample) as usize..(take.end.min(end) - sample) as usize;
            let (Some(left), Some(right)) = (left.get_mut(part.clone()), right.get_mut(part)) else { continue };
            match self.rising.iter().find(|rising| rising.take == at) {
                None => add(sound, next, |_| 1.0, left, right),
                Some(rising) => {
                    let gone = rising.of - rising.left;
                    add(sound, next, |i| (gone as usize + i).min(rising.of as usize) as f32 / rising.of as f32, left, right);
                }
            }
        }
        for falling in &mut self.falling {
            let heard = (falling.left as usize).min(usize::try_from(falling.until).unwrap_or(usize::MAX)).min(count);
            if let (Some(left), Some(right)) = (left.get_mut(..heard), right.get_mut(..heard)) {
                let (gain, of) = (falling.gain, falling.of as f32);
                add(&falling.sound, falling.next, |i| gain * ((falling.left as usize - i) as f32 / of), left, right);
            }
            falling.next = falling.next.saturating_add(heard as i64);
            falling.until -= heard as u64;
            falling.left -= heard as u32;
        }
        self.falling.retain(|falling| falling.left > 0 && falling.until > 0);
        if moving {
            self.rising.iter_mut().for_each(|rising| rising.left = rising.left.saturating_sub(count as u32));
            self.rising.retain(|rising| rising.left > 0);
        }
    }

    /// Forgets what fades: the next sample is the one of its take, wherever in it that is.
    pub(crate) fn seek(&mut self) {
        self.rising.clear();
        self.falling.clear();
        self.given = false;
    }

    /// The music turns from sample `from` to `to`; `None` is where it stands.
    pub(crate) fn turn(&mut self, from: Option<u64>, to: Option<u64>) {
        std::mem::swap(&mut self.rising, &mut self.before);
        self.rising.clear();
        // In a loop shorter than a fade, what still falls falls from where it is as the next one rises.
        for falling in &mut self.falling {
            falling.gain = level(Some(falling));
            falling.of = u32::try_from(falling.until).unwrap_or(TURN).min(TURN);
            falling.left = falling.of;
        }
        let from = from.filter(|_| self.given);
        cross((&self.lay, &self.before, from), (&self.lay, to), TURN, &mut self.rising, &mut self.falling);
    }

    /// Goes on from `old`, the takes of the same strip before an edit, at sample `at` of the music. Whether
    /// something fades. A take goes on if it is at the same sample of the same sound, whatever its key: one
    /// that is cut in two is heard as before.
    pub(crate) fn take_over(&mut self, old: &mut Takes, at: Option<u64>) -> bool {
        std::mem::swap(&mut self.falling, &mut old.falling);
        self.rising.clear();
        self.given = old.given;
        let from = at.filter(|_| self.given);
        cross((&old.lay, &old.rising, from), (&self.lay, at), GLIDE, &mut self.rising, &mut self.falling);
        self.is_fading()
    }

    /// The sound with this key is another one now, or none, with the music at `at`.
    pub(crate) fn set_sound(&mut self, key: u64, sound: Option<&Arc<Sound>>, at: Option<u64>) {
        let Ok(place) = self.lay.sounds.binary_search_by_key(&key, |(key, _)| *key) else { return };
        // Before anything is given there is nothing to fade.
        let at = at.filter(|_| self.given);
        for heard in self.lay.heard(at).filter(|heard| heard.take.sound == key && Some(heard.take.start) < at) {
            fall(&mut self.falling, &heard, risen(&self.rising, heard.at), GLIDE);
        }
        self.rising.retain(|rising| self.lay.takes.get(rising.take).is_some_and(|laid| laid.sound != place));
        if let Some((_, slot)) = self.lay.sounds.get_mut(place) {
            *slot = sound.cloned();
        }
        for heard in self.lay.heard(at).filter(|heard| heard.take.sound == key && Some(heard.take.start) < at) {
            push(&mut self.rising, Rising { take: heard.at, left: GLIDE, of: GLIDE });
        }
    }
}
