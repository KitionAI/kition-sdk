//! The notes of a part in the order they start.

use crate::PartNote;

/// The latest end is known for this many notes together, so that long stretches without a held note
/// are passed over at once.
const GROUP: usize = 64;

/// Notes in rows this long are put in order one by one, and longer rows by merging two.
const ROW: usize = 16;

#[derive(Default)]
pub(crate) struct Notes {
    notes: Vec<PartNote>,
    /// The latest end in each group.
    ends: Vec<u64>,
}

impl Notes {
    pub(crate) fn of(notes: Vec<PartNote>) -> Notes {
        let mut sorting = Sorting::new(notes);
        let mut work = usize::MAX;
        sorting.step(&mut work);
        sorting.take()
    }

    pub(crate) fn len(&self) -> usize {
        self.notes.len()
    }

    pub(crate) fn get(&self, at: usize) -> Option<&PartNote> {
        self.notes.get(at)
    }

    /// The place of the first note that starts at `sample` or after it.
    pub(crate) fn from(&self, sample: u64) -> usize {
        self.notes.partition_point(|note| note.start < sample)
    }

    /// The first note from place `at` on that starts before `sample` and ends after it.
    pub(crate) fn held(&self, mut at: usize, sample: u64) -> Option<usize> {
        let until = self.from(sample);
        while at < until {
            if at.is_multiple_of(GROUP) && self.ends.get(at / GROUP).is_some_and(|end| *end <= sample) {
                at += GROUP;
            } else if self.notes.get(at).is_some_and(|note| note.end > sample) {
                return Some(at);
            } else {
                at += 1;
            }
        }
        None
    }
}

/// The order notes are started in does not depend on the one they are given in, also between notes
/// that start together.
fn order(note: &PartNote) -> (u64, u64) {
    (note.start, note.key)
}

/// Notes on their way to be [`Notes`], a little at a time.
pub(crate) struct Sorting {
    notes: Vec<PartNote>,
    /// Where rows are merged to.
    merged: Vec<PartNote>,
    ends: Vec<u64>,
    /// How long the rows are that are in order.
    row: usize,
    /// The next note of each of the two rows that are being merged, and where the second starts.
    next: [usize; 2],
    second: usize,
    taken: bool,
}

impl Sorting {
    /// It has all the room it needs from here on.
    pub(crate) fn new(notes: Vec<PartNote>) -> Sorting {
        let sorted = notes.is_sorted_by_key(order);
        let count = notes.len();
        let (room, row) = if sorted { (0, count) } else { (count, 0) };
        Sorting {
            notes,
            merged: Vec::with_capacity(room),
            ends: Vec::with_capacity(count.div_ceil(GROUP)),
            row,
            next: [0; 2],
            second: 0,
            taken: false,
        }
    }

    /// Goes on for as long as there is `work` left, about one for each note touched; whether it is done.
    pub(crate) fn step(&mut self, work: &mut usize) -> bool {
        let count = self.notes.len();
        while self.row == 0 && *work > 0 {
            let end = (self.next[0] + ROW).min(count);
            if let Some(row) = self.notes.get_mut(self.next[0]..end) {
                in_order(row);
            }
            *work = work.saturating_sub(ROW);
            self.next[0] = end;
            if end == count {
                self.row = ROW;
                self.start(0);
            }
        }
        while self.row < count && *work > 0 {
            self.merge(work);
        }
        while self.row >= count && self.ends.len() < count.div_ceil(GROUP) && *work > 0 {
            let start = self.ends.len() * GROUP;
            self.ends.push(self.notes.iter().skip(start).take(GROUP).map(|note| note.end).max().unwrap_or(0));
            *work = work.saturating_sub(GROUP / 4);
        }
        self.row >= count && self.ends.len() == count.div_ceil(GROUP)
    }

    /// The notes, once they are in order.
    pub(crate) fn take(&mut self) -> Notes {
        self.taken = true;
        Notes { notes: std::mem::take(&mut self.notes), ends: std::mem::take(&mut self.ends) }
    }

    pub(crate) fn is_taken(&self) -> bool {
        self.taken
    }

    pub(crate) fn len(&self) -> usize {
        self.notes.len()
    }

    /// Gets ready to merge the two rows from `start` on.
    fn start(&mut self, start: usize) {
        self.second = (start + self.row).min(self.notes.len());
        self.next = [start, self.second];
    }

    fn merge(&mut self, work: &mut usize) {
        let count = self.notes.len();
        let end = (self.second + self.row).min(count);
        while self.merged.len() < end && *work > 0 {
            *work -= 1;
            let [a, b] = self.next;
            let first = self.notes.get(a).filter(|_| a < self.second);
            let second = self.notes.get(b).filter(|_| b < end);
            let (from, note) = match (first, second) {
                (Some(first), Some(second)) if order(second) < order(first) => (1, second),
                (Some(first), _) => (0, first),
                (None, Some(second)) => (1, second),
                (None, None) => return,
            };
            self.merged.push(*note);
            self.next[from] += 1;
        }
        if self.merged.len() < end {
            return;
        }
        if end == count {
            std::mem::swap(&mut self.notes, &mut self.merged);
            self.merged.clear();
            self.row *= 2;
            self.start(0);
        } else {
            self.start(end);
        }
    }
}

/// Puts a short row in order; what is equal stays as it is.
fn in_order(row: &mut [PartNote]) {
    for at in 1..row.len() {
        let (before, rest) = row.split_at(at);
        let to = rest.first().map_or(at, |note| before.partition_point(|other| order(other) <= order(note)));
        if let Some(moved) = row.get_mut(to..=at) {
            moved.rotate_right(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notes(count: u64) -> Vec<PartNote> {
        (0..count)
            .map(|n| {
                let start = n.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 48;
                PartNote { key: n % 1_000, start, end: start + 1 + n % 700, pitch: n as f32, velocity: 1.0 }
            })
            .collect()
    }

    /// In any steps, the same as the order the standard library puts them in.
    #[test]
    fn notes_are_put_in_order_a_little_at_a_time() {
        for count in [0, 1, 2, 15, 16, 17, 33, 64, 65, 1_000, 20_000] {
            let mut sorted = notes(count);
            sorted.sort_by_key(order);
            for budget in [1, 7, 1_000, usize::MAX] {
                let mut sorting = Sorting::new(notes(count));
                let mut steps = 0;
                while !sorting.step(&mut budget.clone()) {
                    steps += 1;
                    assert!(steps < 2_000_000);
                }
                let got = sorting.take();
                assert_eq!(got.notes, sorted, "{count} notes, {budget} at a time");
                assert_eq!(got.ends.len(), sorted.len().div_ceil(GROUP));
            }
            assert_eq!(Notes::of(sorted.clone()).notes, sorted);
        }
    }

    #[test]
    fn held_notes_are_found_among_many() {
        let mut long = notes(20_000);
        long.push(PartNote { key: 5, start: 3, end: 60_000, pitch: 1.0, velocity: 1.0 });
        let notes = Notes::of(long);
        for sample in [0, 3, 4, 5_000, 59_999, 60_000, 70_000] {
            let mut found = Vec::new();
            let mut at = 0;
            while let Some(note) = notes.held(at, sample) {
                found.push(note);
                at = note + 1;
            }
            let all: Vec<usize> = (0..notes.len()).filter(|at| notes.notes[*at].start < sample && notes.notes[*at].end > sample).collect();
            assert_eq!(found, all, "{sample}");
        }
    }
}
