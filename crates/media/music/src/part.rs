//! A part as what plays into a strip: its instrument, told of each note at that note's own sample.

use std::cmp::Reverse;
use std::collections::BinaryHeap;

use kition_media_mixer::{Glide, Lane, Source};
use kition_media_synth::{GRID, Instrument, Note};

use crate::notes::Notes;
use crate::{MakeInstrument, Part, PartNote, Score, ScoreError};

/// Room for this many notes held at once; an instrument has fewer voices.
const HELD: usize = 4_096;

/// How many keys a person can hold at once.
const KEYS: usize = 128;

/// The upper half of what tells a live note from others; the lower one is its key.
const LIVE: u64 = 0x6C69_7665 << 32;

/// A key that is held down.
struct Key {
    key: u32,
    /// What its note is to the instrument.
    note: u64,
}

/// A note of the player before that was held.
#[derive(Clone, Copy)]
struct Was {
    key: u64,
    pitch: f32,
    /// Its place among the notes now, if it goes on.
    now: Option<usize>,
}

#[derive(Default)]
pub(crate) struct Player {
    /// `None` for a strip without a part.
    instrument: Option<Box<dyn Instrument>>,
    /// The id the instrument was asked for by.
    kind: String,
    params: Vec<(String, Lane)>,
    gain: Option<Lane>,
    level: Glide,
    notes: Notes,
    /// The first note that has not started.
    next: usize,
    /// The notes that have started and not ended, the first to end first.
    held: BinaryHeap<Reverse<(u64, usize)>>,
    /// The sample of the music played next.
    sample: u64,
    /// Whether the music goes on, or stands at that sample.
    pub(crate) moving: bool,
    keys: Vec<Key>,
    /// The instrument an edit took out, as it goes silent.
    gone: Option<Box<dyn Instrument>>,
    going: Glide,
    was: Vec<Was>,
}

/// A player for each strip a part plays into, still without its notes.
pub(crate) fn players(score: &Score, make: MakeInstrument) -> Result<Vec<Option<Player>>, ScoreError> {
    let mut players: Vec<Option<Player>> = score.mix.strips.iter().map(|_| None).collect();
    for (at, part) in score.parts.iter().enumerate() {
        let slot = players.get_mut(part.strip).ok_or(ScoreError::NoStrip { part: at, strip: part.strip })?;
        let player = Player {
            instrument: Some(instrument(at, part, score.sample_rate as f32, make)?),
            kind: part.instrument.clone(),
            params: part.params.clone(),
            gain: part.gain.clone(),
            moving: true,
            ..Player::default()
        };
        if slot.replace(player).is_some() {
            return Err(ScoreError::SharedStrip(part.strip));
        }
    }
    Ok(players)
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

impl Player {
    /// Gives it its notes.
    pub(crate) fn set_notes(&mut self, notes: Notes) {
        self.held.reserve(notes.len().min(HELD));
        self.notes = notes;
    }

    /// Makes room for `count` notes to come, for keys, and for going on from `old`.
    pub(crate) fn make_room(&mut self, count: usize, old: Option<&Player>) {
        self.held.reserve(count.min(HELD));
        self.keys.reserve(KEYS);
        let Some(old) = old else { return };
        // Its notes may not be there yet, but the room for those it can hold is.
        self.was.reserve(old.held.capacity());
        // What is not said any more is at its default again.
        let specs = self.instrument.as_ref().map_or(&[][..], |instrument| instrument.params());
        for (id, _) in old.params.iter().filter(|_| old.kind == self.kind) {
            if let Some(spec) = specs.iter().find(|spec| spec.id == id).filter(|_| self.params.iter().all(|(set, _)| set != id)) {
                self.params.push((id.clone(), Lane::fixed(spec.default)));
            }
        }
    }

    fn follow(&mut self, sample: u64) {
        let Some(instrument) = &mut self.instrument else { return };
        for (id, lane) in &self.params {
            instrument.set_param(id, lane.at(sample));
        }
    }

    fn gain(&self, sample: u64) -> f32 {
        self.gain.as_ref().map_or(1.0, |gain| gain.at(sample))
    }

    /// Adds the sound from `at` on, at most a step of the grid.
    fn sound(&mut self, at: u64, left: &mut [f32], right: &mut [f32]) {
        let going = !self.going.is_over();
        if self.gain.is_none() && self.level.is_over() && !going {
            if let Some(instrument) = &mut self.instrument {
                instrument.render(at, left, right);
            }
            return;
        }
        let mut own = [[0.0; GRID]; 2];
        let [own_left, own_right] = &mut own;
        let count = left.len().min(GRID);
        if let Some(gone) = self.gone.as_mut().filter(|_| going) {
            gone.render(at, &mut own_left[..count], &mut own_right[..count]);
            for (left, right) in own_left.iter_mut().zip(own_right.iter_mut()).take(count) {
                let gain = self.going.next(0.0);
                *left *= gain;
                *right *= gain;
            }
        }
        if let Some(instrument) = &mut self.instrument {
            instrument.render(at, &mut own_left[..count], &mut own_right[..count]);
        }
        for (i, (left, right)) in left.iter_mut().zip(right).enumerate() {
            let music = if self.moving { self.sample + i as u64 } else { self.sample };
            let gain = match &self.gain {
                Some(gain) if gain.is_fixed() => gain.value,
                Some(gain) => gain.at(music),
                None => 1.0,
            };
            let gain = self.level.next(gain);
            *left += own_left[i] * gain;
            *right += own_right[i] * gain;
        }
    }

    fn note_on(&mut self, note: Note) {
        if let Some(instrument) = &mut self.instrument {
            instrument.note_on(note);
        }
    }

    fn note_off(&mut self, key: u64) {
        if let Some(instrument) = &mut self.instrument {
            instrument.note_off(key);
        }
    }

    /// Starts the note at a place.
    fn start(&mut self, at: usize) {
        let Some(PartNote { key, pitch, velocity, end, .. }) = self.notes.get(at).copied() else { return };
        // A live note that happens to be called the same makes room.
        if let Some(live) = self.keys.iter().position(|live| live.note == key) {
            self.keys.remove(live);
            self.note_off(key);
        }
        self.held.push(Reverse((end, at)));
        self.note_on(Note { key, pitch, velocity });
    }

    /// Lets go of every note of the score.
    fn let_go(&mut self) {
        while let Some(Reverse((_, at))) = self.held.pop() {
            if let Some(key) = self.notes.get(at).map(|note| note.key) {
                self.note_off(key);
            }
        }
    }

    /// Starts the notes held across the sample it is at, so a long chord is heard from its middle.
    fn begin(&mut self) {
        self.next = self.notes.from(self.sample);
        let mut at = 0;
        while let Some(note) = self.notes.held(at, self.sample) {
            self.start(note);
            at = note + 1;
        }
    }

    /// From the next sample on the music goes on from `sample`, or stands there. Its notes are let go of
    /// and live ones are not; where it goes on, the notes held there start.
    pub(crate) fn turn(&mut self, sample: u64, moving: bool) {
        self.let_go();
        self.level.jump(self.gain(self.sample), self.gain(sample));
        (self.sample, self.moving) = (sample, moving);
        if moving {
            self.begin();
        }
    }

    /// Plays a live note, until its key is let go of.
    pub(crate) fn key_down(&mut self, key: u32, pitch: f32, velocity: f32) {
        self.key_up(key);
        if self.keys.len() >= KEYS {
            let first = self.keys.remove(0);
            self.note_off(first.note);
        }
        let mut note = LIVE | u64::from(key);
        let sounding = |note: u64| self.held.iter().any(|Reverse((_, at))| self.notes.get(*at).is_some_and(|held| held.key == note));
        while sounding(note) {
            note = note.wrapping_add(1 << 32);
        }
        self.keys.push(Key { key, note });
        self.note_on(Note { key: note, pitch, velocity });
    }

    pub(crate) fn key_up(&mut self, key: u32) {
        if let Some(at) = self.keys.iter().position(|live| live.key == key) {
            let live = self.keys.remove(at);
            self.note_off(live.note);
        }
    }

    /// Goes on from `old`, the player of the same strip before an edit: with its instrument if it is of
    /// the same kind, and the notes that are still held. Whether something of `old` is still to fade.
    pub(crate) fn take_over(&mut self, old: &mut Player) -> bool {
        (self.sample, self.moving) = (old.sample, old.moving);
        self.next = self.notes.from(self.sample);
        self.level = old.level;
        self.level.jump(old.gain(self.sample), self.gain(self.sample));
        if self.kind != old.kind || self.instrument.is_none() {
            self.follow(self.sample);
            if self.moving {
                self.begin();
            }
            self.gone = old.instrument.take();
            self.going = Glide::default();
            self.going.jump(1.0, 0.0);
            return self.gone.is_some();
        }
        std::mem::swap(&mut self.instrument, &mut old.instrument);
        std::mem::swap(&mut self.keys, &mut old.keys);
        self.was.clear();
        let notes = old.held.iter().filter_map(|Reverse((_, at))| old.notes.get(*at));
        self.was.extend(notes.map(|note| Was { key: note.key, pitch: note.pitch, now: None }));
        self.was.sort_unstable_by_key(|was| was.key);
        let mut at = 0;
        while let Some(place) = self.notes.held(at, self.sample).filter(|_| self.moving) {
            at = place + 1;
            let Some(note) = self.notes.get(place) else { break };
            let was = self.was.binary_search_by_key(&note.key, |was| was.key).ok().and_then(|found| self.was.get_mut(found));
            if let Some(was) = was.filter(|was| was.now.is_none() && was.pitch == note.pitch) {
                was.now = Some(place);
                self.held.push(Reverse((note.end, place)));
            }
        }
        for at in 0..self.was.len() {
            if let Some(Was { key, now: None, .. }) = self.was.get(at).copied() {
                self.note_off(key);
            }
        }
        at = 0;
        while let Some(place) = self.notes.held(at, self.sample).filter(|_| self.moving) {
            at = place + 1;
            let Some(key) = self.notes.get(place).map(|note| note.key) else { break };
            let was = self.was.binary_search_by_key(&key, |was| was.key).ok().and_then(|found| self.was.get(found));
            if was.is_none_or(|was| was.now != Some(place)) {
                self.start(place);
            }
        }
        false
    }
}

impl Source for Player {
    fn render(&mut self, start: u64, left: &mut [f32], right: &mut [f32]) {
        let frames = left.len().min(right.len());
        let end = start + frames as u64;
        let mut at = start;
        while at < end {
            if at.is_multiple_of(GRID as u64) {
                self.follow(self.sample);
            }
            let mut until = end.min((at / GRID as u64 + 1) * GRID as u64);
            if self.moving {
                // At one sample, notes are let go of before others start.
                while let Some(Reverse((_, note))) = self.held.peek().copied().filter(|Reverse((end, _))| *end <= self.sample) {
                    self.held.pop();
                    if let Some(key) = self.notes.get(note).map(|note| note.key) {
                        self.note_off(key);
                    }
                }
                while self.notes.get(self.next).is_some_and(|note| note.start <= self.sample) {
                    self.start(self.next);
                    self.next += 1;
                }
                let start = self.notes.get(self.next).map_or(u64::MAX, |note| note.start);
                let event = self.held.peek().map_or(start, |Reverse((end, _))| start.min(*end));
                until = until.min(at.saturating_add(event - self.sample));
            }
            let piece = (at - start) as usize..(until - start) as usize;
            if let (Some(left), Some(right)) = (left.get_mut(piece.clone()), right.get_mut(piece)) {
                self.sound(at, left, right);
            }
            if self.moving {
                self.sample += until - at;
            }
            at = until;
        }
    }

    fn seek(&mut self, sample: u64) {
        if let Some(instrument) = &mut self.instrument {
            instrument.reset();
        }
        self.sample = sample - sample % GRID as u64;
        self.follow(self.sample);
        self.sample = sample;
        self.held.clear();
        self.keys.clear();
        (self.level, self.going) = Default::default();
        if self.moving {
            self.begin();
        }
    }
}
