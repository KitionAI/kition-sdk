//! Where in the music each computed sample is from.

use std::collections::VecDeque;

/// How many turns are remembered: a loop may be shorter than what a late effect holds back.
const TURNS: usize = 1024;

/// From `clock` on the music goes on from `sample`, or stands there.
#[derive(Clone, Copy, Debug)]
struct Leg {
    clock: u64,
    sample: u64,
    moving: bool,
}

impl Leg {
    fn at(&self, clock: u64) -> u64 {
        match clock.checked_sub(self.clock) {
            _ if !self.moving => self.sample,
            Some(on) => self.sample + on,
            None => self.sample.saturating_sub(self.clock - clock),
        }
    }
}

/// A stretch of the music without a turn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stretch {
    /// The sample of the music it starts with.
    pub sample: u64,
    /// Whether the music goes on in it, or stands at that sample.
    pub moving: bool,
    /// How many samples there are until the next turn.
    pub length: u64,
    /// Where the music would have been without the turn this stretch starts with.
    pub(crate) before: Option<u64>,
}

impl Stretch {
    /// The sample of the music `i` samples into it.
    #[inline]
    pub fn at(&self, i: usize) -> u64 {
        if self.moving { self.sample + i as u64 } else { self.sample }
    }
}

/// The way through the music: on from a sample, back at the end of a loop, or standing still.
#[derive(Debug)]
pub(crate) struct Course {
    legs: VecDeque<Leg>,
}

impl Course {
    pub(crate) fn new() -> Course {
        let mut course = Course { legs: VecDeque::with_capacity(TURNS) };
        course.seek(0);
        course
    }

    /// Goes on from `sample`, whose number is also the clock's, with no memory of what was before.
    pub(crate) fn seek(&mut self, sample: u64) {
        self.legs.clear();
        self.legs.push_back(Leg { clock: sample, sample, moving: true });
    }

    pub(crate) fn turn(&mut self, clock: u64, sample: u64, moving: bool) {
        let leg = Leg { clock, sample, moving };
        if let Some(last) = self.legs.back_mut().filter(|last| last.clock == clock) {
            *last = leg;
            return;
        }
        if self.legs.len() == TURNS {
            self.legs.pop_front();
        }
        self.legs.push_back(leg);
    }

    /// The music that is `late` samples behind the clock.
    pub(crate) fn stretch(&self, clock: u64, late: u64) -> Stretch {
        let first = self.legs.front().copied().unwrap_or(Leg { clock: 0, sample: 0, moving: true });
        // Before the first sample there is the first sample.
        let Some(heard) = clock.checked_sub(late) else {
            return Stretch { sample: first.at(0), moving: false, length: late - clock, before: None };
        };
        let after = self.legs.partition_point(|leg| leg.clock <= heard);
        let leg = after.checked_sub(1).and_then(|at| self.legs.get(at)).copied().unwrap_or(first);
        let before = after.checked_sub(2).and_then(|at| self.legs.get(at)).filter(|_| leg.clock == heard);
        Stretch {
            sample: leg.at(heard),
            moving: leg.moving,
            length: self.legs.get(after).map_or(u64::MAX, |next| next.clock - heard),
            before: before.map(|before| before.at(heard)),
        }
    }

    /// How many samples from `clock` on have no turn for sound that is as late as any of `lates`, which
    /// are in increasing order.
    pub(crate) fn until_turn(&self, clock: u64, lates: &[u64]) -> u64 {
        let latest = lates.last().copied().unwrap_or(0);
        if self.legs.back().is_none_or(|last| last.clock + latest <= clock) {
            return u64::MAX;
        }
        lates.iter().map(|late| self.stretch(clock, *late).length).min().unwrap_or(u64::MAX)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn late_sound_turns_later() {
        let mut course = Course::new();
        assert_eq!(course.stretch(10, 30), Stretch { sample: 0, moving: false, length: 20, before: None });
        course.seek(1_000);
        assert_eq!(course.stretch(1_000, 30).sample, 970, "before the sample sought is the music before it");
        course.turn(1_100, 500, true);
        course.turn(1_200, 550, false);
        assert_eq!(course.stretch(1_050, 0), Stretch { sample: 1_050, moving: true, length: 50, before: None });
        assert_eq!(course.stretch(1_100, 0), Stretch { sample: 500, moving: true, length: 100, before: Some(1_100) });
        assert_eq!(course.stretch(1_120, 30), Stretch { sample: 1_090, moving: true, length: 10, before: None });
        assert_eq!(course.stretch(1_230, 30), Stretch { sample: 550, moving: false, length: u64::MAX, before: Some(600) });
        assert_eq!(course.stretch(9_999, 0).at(40), 550);
        assert_eq!(course.until_turn(1_090, &[0, 30]), 10);
        assert_eq!(course.until_turn(1_110, &[0, 30]), 20);
        assert_eq!(course.until_turn(1_230, &[0, 30]), u64::MAX);
    }

    #[test]
    fn only_so_many_turns_are_kept() {
        let mut course = Course::new();
        (1..5_000).for_each(|clock| course.turn(clock, 0, true));
        assert_eq!(course.legs.len(), TURNS);
        assert_eq!(course.stretch(4_999, 0).sample, 0);
        assert_eq!(course.stretch(4_999, 4_000).sample, 0);
    }
}
