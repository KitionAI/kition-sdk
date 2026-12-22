//! A part as what plays into a strip: its instrument, told of each note at that note's own sample.

use kition_media_mixer::{Lane, Source};
use kition_media_synth::{GRID, Instrument, Note};

use crate::{Part, PartNote};

#[derive(Clone, Copy)]
enum Turn {
    Off,
    On,
}

struct Event {
    at: u64,
    turn: Turn,
    /// The place of its note.
    note: usize,
}

pub(crate) struct Player {
    instrument: Box<dyn Instrument>,
    params: Vec<(String, Lane)>,
    gain: Option<Lane>,
    notes: Vec<PartNote>,
    /// In the order they happen: at one sample, notes are let go of before others start.
    events: Vec<Event>,
    /// The first event that has not happened.
    next: usize,
}

impl Player {
    pub(crate) fn new(part: &Part, instrument: Box<dyn Instrument>) -> Player {
        let mut notes = part.notes.clone();
        // The order they are given in does not matter, also between notes that start together.
        notes.sort_by_key(|note| (note.start, note.key));
        let mut events: Vec<Event> = notes
            .iter()
            .enumerate()
            .flat_map(|(at, note)| [Event { at: note.start, turn: Turn::On, note: at }, Event { at: note.end, turn: Turn::Off, note: at }])
            .collect();
        events.sort_by_key(|event| (event.at, event.turn as u8, event.note));
        Player { instrument, params: part.params.clone(), gain: part.gain.clone(), notes, events, next: 0 }
    }

    fn follow(&mut self, sample: u64) {
        for (id, lane) in &self.params {
            self.instrument.set_param(id, lane.at(sample));
        }
    }

    /// Adds the instrument's sound from `at` on, at most a step of the grid.
    fn sound(&mut self, at: u64, left: &mut [f32], right: &mut [f32]) {
        let Some(gain) = &self.gain else { return self.instrument.render(at, left, right) };
        let mut own = [[0.0; GRID]; 2];
        let [own_left, own_right] = &mut own;
        let count = left.len().min(GRID);
        self.instrument.render(at, &mut own_left[..count], &mut own_right[..count]);
        for (i, (left, right)) in left.iter_mut().zip(right).enumerate() {
            let gain = if gain.is_fixed() { gain.value } else { gain.at(at + i as u64) };
            *left += own_left[i] * gain;
            *right += own_right[i] * gain;
        }
    }

    fn start(&mut self, note: usize) {
        if let Some(PartNote { key, pitch, velocity, .. }) = self.notes.get(note).copied() {
            self.instrument.note_on(Note { key, pitch, velocity });
        }
    }
}

impl Source for Player {
    fn render(&mut self, start: u64, left: &mut [f32], right: &mut [f32]) {
        let frames = left.len().min(right.len());
        let end = start + frames as u64;
        let mut at = start;
        while at < end {
            if at.is_multiple_of(GRID as u64) {
                self.follow(at);
            }
            while let Some(&Event { turn, note, .. }) = self.events.get(self.next).filter(|event| event.at <= at) {
                self.next += 1;
                match turn {
                    Turn::On => self.start(note),
                    Turn::Off => {
                        if let Some(note) = self.notes.get(note) {
                            self.instrument.note_off(note.key);
                        }
                    }
                }
            }
            let grid = (at / GRID as u64 + 1) * GRID as u64;
            let event = self.events.get(self.next).map_or(u64::MAX, |event| event.at);
            let until = end.min(grid).min(event);
            let piece = (at - start) as usize..(until - start) as usize;
            if let (Some(left), Some(right)) = (left.get_mut(piece.clone()), right.get_mut(piece)) {
                self.sound(at, left, right);
            }
            at = until;
        }
    }

    /// Notes held across `sample` start there, so a long chord is heard from its middle.
    fn seek(&mut self, sample: u64) {
        self.instrument.reset();
        self.follow(sample - sample % GRID as u64);
        self.next = self.events.partition_point(|event| event.at < sample);
        for note in 0..self.notes.partition_point(|note| note.start < sample) {
            if self.notes.get(note).is_some_and(|note| note.end > sample) {
                self.start(note);
            }
        }
    }
}
