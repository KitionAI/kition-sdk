//! Reads a sound between its samples, with a windowed sine over its argument. Faster than recorded the
//! window is made wider and its cutoff lower by as much, so that nothing of the sound is folded back from
//! above half the sample rate; up to three octaves, where it takes eight times the work.

use std::sync::{Arc, LazyLock};

use crate::sound::kernel;
use crate::{Sound, Zone};

/// How many lobes of the sine over its argument the reading takes to each side, and how many entries
/// of the table there are for each.
const LOBES: usize = 10;
const FINE: usize = 512;
const ENTRIES: usize = LOBES * FINE;

/// The shape of its window (Kaiser's beta): false tones below 18,000 Hz are 80 dB below the true ones, at
/// 48,000 samples a second.
const SHAPE: f64 = 7.857;

/// How many times faster than recorded a sound is read without anything folded back.
const FASTEST: f32 = 8.0;

/// The table is read at places with this many bits after the point.
const BITS: u32 = 16;

/// Each entry with the way to the next one.
pub(crate) type Kernel = [[f32; 2]; ENTRIES];

pub(crate) static KERNEL: LazyLock<Kernel> = LazyLock::new(|| {
    let value = |entry: usize| kernel(entry as f64 / FINE as f64, LOBES as f64, SHAPE) as f32;
    std::array::from_fn(|entry| [value(entry), value(entry + 1) - value(entry)])
});

/// A place in a sound that moves on.
pub(crate) struct Reader {
    sound: Arc<Sound>,
    /// The place read next, with 32 bits after the point, and the way to the one after it.
    place: u64,
    step: u64,
    /// The way through the table from one sample of the sound to the next, at most [`FINE`] entries.
    through: u32,
    /// What makes a wider window as loud as the narrowest.
    share: f32,
}

impl Reader {
    pub(crate) fn new(sound: &Arc<Sound>, start: u64) -> Reader {
        Reader { sound: sound.clone(), place: start << 32, step: 0, through: 0, share: 1.0 }
    }

    /// How many times faster than recorded it goes on.
    pub(crate) fn speed(&mut self, faster: f32) {
        self.share = (1.0 / faster).clamp(1.0 / FASTEST, 1.0);
        self.step = (f64::from(faster) * (1u64 << 32) as f64) as u64;
        self.through = (self.share * (FINE << BITS) as f32) as u32;
    }

    /// The recordings its sound is made of.
    pub(crate) fn zones(&self) -> &[Zone] {
        &self.sound.zones
    }

    /// Goes to a sample of the same sound.
    pub(crate) fn go(&mut self, sample: u64) {
        self.place = sample << 32;
    }

    /// The sample it is at.
    pub(crate) fn at(&self) -> u64 {
        self.place >> 32
    }

    /// Goes so many samples back.
    pub(crate) fn back(&mut self, samples: u64) {
        self.place = self.place.saturating_sub(samples << 32);
    }

    /// Whether nothing is heard any more of a sound that ends at `end`: after its last sample the window
    /// still reaches back to it.
    pub(crate) fn over(&self, end: u64) -> bool {
        self.at() >= end + LOBES as u64 * FASTEST as u64
    }

    /// The sound at its place, which moves on.
    #[inline]
    pub(crate) fn next(&mut self, kernel: &Kernel) -> [f32; 2] {
        let sound = self.read(kernel);
        self.place = self.place.saturating_add(self.step);
        sound
    }

    #[inline]
    fn read(&self, kernel: &Kernel) -> [f32; 2] {
        let whole = (self.place >> 32) as usize;
        let past = (((self.place & u64::from(u32::MAX)) * u64::from(self.through)) >> 32) as u32;
        let (left, right) = (&self.sound.left[..], &self.sound.right[..]);
        let mut sum = [0.0; 2];
        // The samples from the place on, and the ones before it, the nearest first.
        let after = whole.saturating_add(1);
        let on = left.get(after..).unwrap_or_default().iter().zip(right.get(after..).unwrap_or_default());
        weigh(on, self.through - past, self.through, kernel, &mut sum);
        let last = left.len().min(right.len());
        let skipped = after.saturating_sub(last);
        let back = left.get(..after.min(last)).unwrap_or_default().iter().rev().zip(right.get(..after.min(last)).unwrap_or_default().iter().rev());
        let first = (skipped as u64 * u64::from(self.through) + u64::from(past)).min(u64::from(u32::MAX)) as u32;
        weigh(back, first, self.through, kernel, &mut sum);
        sum.map(|side| side * self.share)
    }
}

/// Adds samples weighted by the table, the first one at `at` in it and each other `through` further on.
#[inline]
fn weigh<'a>(samples: impl Iterator<Item = (&'a f32, &'a f32)>, mut at: u32, through: u32, kernel: &Kernel, sum: &mut [f32; 2]) {
    for (left, right) in samples {
        let Some([value, way]) = kernel.get((at >> BITS) as usize) else { break };
        let weight = value + way * ((at & ((1 << BITS) - 1)) as f32 / (1u32 << BITS) as f32);
        sum[0] += left * weight;
        sum[1] += right * weight;
        at += through;
    }
}
