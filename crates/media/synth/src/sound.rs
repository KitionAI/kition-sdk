//! Decoded sound: recordings, and what a sampler plays.

use kition_media_audio_dsp::channels::{K, Layout, Mixdown, convert_owned};
use kition_media_audio_dsp::math::double;

/// The sample rates a sound may come in and be wanted at.
const RATES: std::ops::RangeInclusive<u32> = 1_000..=768_000;

/// Nothing is louder than this, 60 dB above full scale: a damaged file may hold any number.
const LOUDEST: f32 = 1_000.0;

/// How many periods of the highest tone the conversion looks to each side of a sample.
const LOBES: usize = 36;

/// The shape of its window (Kaiser's beta) for false tones 105 dB below the true ones.
const SHAPE: f64 = 10.6;

/// This many products are summed side by side.
const LANES: usize = 8;

/// The most numbers a table of the conversion holds, when it has a row for each place there is
/// between two samples.
const TABLE: usize = 1 << 20;

/// How many rows a table has for a period of the highest tone, when there are too many such places.
const FINE: f64 = 2_048.0;

/// Frames taken at a time.
const BLOCK: usize = 4_096;

/// Decoded sound in stereo, at the rate it is played at.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Sound {
    pub left: Vec<f32>,
    /// As long as `left`.
    pub right: Vec<f32>,
    /// The recordings it is made of, for an instrument that plays recordings of its own
    /// ([`InstrumentInfo::recorded`](crate::InstrumentInfo::recorded)). None: it is a single one.
    pub zones: Vec<Zone>,
}

/// One recording among those of an instrument, one after another in a [`Sound`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Zone {
    /// The pitch it was recorded at, in semitones; 60.02 is 2 cents above the middle C.
    pub root: f32,
    /// It is for notes up to this velocity: of those with one root the lowest that is not below the note's.
    /// Several with one root and one velocity are takes of the same note, and chance picks one.
    pub velocity: f32,
    /// Its first sample, and the one after its last.
    pub start: u32,
    pub end: u32,
    /// The sample that is followed by an earlier one again and again while a note is held: the earlier one
    /// first. The sound goes on alike after both.
    pub again: Option<(u32, u32)>,
    /// What makes it as loud as its neighbours.
    pub gain: f32,
    /// The pitch that plays it, and no other, on a drum kit.
    pub pitch: Option<u8>,
}

impl Zone {
    /// Whether it lies in a sound of so many samples, and its numbers are some.
    fn fits(&self, frames: u64) -> bool {
        let numbers = [self.root, self.velocity, self.gain].iter().all(|value| value.is_finite());
        let again = self.again.is_none_or(|(from, to)| self.start <= from && from < to && to <= self.end);
        numbers && self.start < self.end && u64::from(self.end) <= frames && again
    }

    /// At another sample rate.
    fn at(self, from: u32, to: u32) -> Zone {
        let place =
            |sample: u32| u32::try_from((u64::from(sample) * u64::from(to) + u64::from(from) / 2) / u64::from(from.max(1))).unwrap_or(u32::MAX);
        Zone { start: place(self.start), end: place(self.end), again: self.again.map(|(from, to)| (place(from), place(to))), ..self }
    }
}

impl Sound {
    /// Sound of any number of channels, sample by sample and channel by channel, at `from` samples a
    /// second, as it is at `to`. The first sample stays the first one.
    ///
    /// * **Channels.** They are in the order a WAV file has them. One is on both sides. Of 3 to 8
    ///   the front ones are on their sides, and the centre and those behind and at the sides are added 3 dB
    ///   down; the low one is left out. Of more than 8 only the first two are heard.
    /// * **Rate.** At the same rate every sample is what it was. At another one, all up to nine tenths of
    ///   what the lower rate can hold (half of it: 19,845 Hz between 44,100 and 48,000) is within 100 dB of
    ///   what it was. Above that a tone is softer the nearer it is to that half, and one a little over it is
    ///   not gone but folded back to as much below it: from 48,000 to 8,000 a tone of 4,050 Hz comes out at
    ///   3,950 Hz and 9.5 dB down, one of 4,100 Hz at 3,900 Hz and 14 dB down. From 1.1 times that half on
    ///   nothing is left of a tone, 100 dB down. A song is at 44,100 or 48,000: from 48,000 to 44,100 what is
    ///   folded back comes out above 20,000 Hz.
    ///
    /// What is no number becomes silence. `None` when there are no channels, a rate is not between 1,000
    /// and 768,000, or there is not so much memory.
    pub fn of(interleaved: &[f32], channels: usize, from: u32, to: u32) -> Option<Sound> {
        if channels == 0 || !RATES.contains(&from) || !RATES.contains(&to) {
            return None;
        }
        let frames = interleaved.len() / channels;
        if from == to {
            let mut sound = Sound::with_room(frames)?;
            for block in interleaved.chunks(channels * BLOCK) {
                fold(block, channels, &mut sound);
            }
            return Some(sound);
        }
        let mut conversion = Conversion::new(from, to, frames)?;
        for block in interleaved.chunks(channels * BLOCK) {
            fold(block, channels, &mut conversion.window);
            conversion.go_on();
        }
        Some(conversion.finish())
    }

    /// With the recordings it is made of, whose places are samples at the rate `from`; the sound is at `to`.
    /// `None` when one of them does not lie in it.
    pub fn with_zones(mut self, zones: Vec<Zone>, from: u32, to: u32) -> Option<Sound> {
        self.zones = zones;
        if from != to {
            self.zones.iter_mut().for_each(|zone| *zone = zone.at(from, to));
        }
        let frames = self.frames();
        self.zones.iter().all(|zone| zone.fits(frames)).then_some(self)
    }

    /// How many samples it has a side.
    pub fn frames(&self) -> u64 {
        self.left.len().min(self.right.len()) as u64
    }

    fn with_room(frames: usize) -> Option<Sound> {
        let mut sound = Sound::default();
        sound.left.try_reserve_exact(frames).ok()?;
        sound.right.try_reserve_exact(frames).ok()?;
        Some(sound)
    }
}

/// Where a channel beside the front ones goes, 3 dB down.
#[derive(Clone, Copy, PartialEq)]
enum Place {
    Left,
    Right,
    Both,
    /// The two in front, which go to their sides as they are, and the low one.
    None,
}

/// The places of the channels in the order a WAV file has them: left, right, centre, low, then those
/// behind and at the sides. `None` where [`convert_owned`] knows what to do, or nobody does.
fn places(channels: usize) -> Option<&'static [Place]> {
    use Place::{Both, Left, None as No, Right};
    match channels {
        3 => Some(&[No, No, Both]),
        4 => Some(&[No, No, Left, Right]),
        5 => Some(&[No, No, Both, Left, Right]),
        // One behind, and two at the sides.
        7 => Some(&[No, No, Both, No, Both, Left, Right]),
        8 => Some(&[No, No, Both, No, Left, Right, Left, Right]),
        _ => None,
    }
}

/// Adds a block of interleaved samples to the end of `to`, in stereo.
fn fold(block: &[f32], channels: usize, to: &mut Sound) {
    let good = |sample: f32| if sample.is_nan() { 0.0 } else { sample.clamp(-LOUDEST, LOUDEST) };
    let side = |channel: usize| block.chunks_exact(channels).filter_map(move |frame| frame.get(channel)).map(move |sample| good(*sample));
    if channels <= 2 {
        to.left.extend(side(0));
        to.right.extend(side(channels - 1));
        return;
    }
    if let Some(places) = places(channels) {
        for (sound, own) in [(&mut to.left, 0), (&mut to.right, 1)] {
            let from = sound.len();
            sound.extend(side(own));
            for (channel, place) in places.iter().enumerate() {
                if *place == Place::Both || *place == [Place::Left, Place::Right][own] {
                    sound.iter_mut().skip(from).zip(side(channel)).for_each(|(sum, sample)| *sum += K * sample);
                }
            }
        }
        return;
    }
    let planar = (0..channels).map(|channel| side(channel).collect()).collect();
    if let [left, right] = &convert_owned(planar, Layout::Stereo, Mixdown::default())[..] {
        to.left.extend_from_slice(left);
        to.right.extend_from_slice(right);
    }
}

/// A sine over its argument under a Kaiser window that ends `lobes` to each side: 1 at 0, and exactly 0
/// at every other whole number.
pub(crate) fn kernel(x: f64, lobes: f64, shape: f64) -> f64 {
    let edge = x / lobes;
    if x == 0.0 {
        return 1.0;
    }
    if edge.abs() >= 1.0 || x == x.round() {
        return 0.0;
    }
    let turn = std::f64::consts::PI * x;
    double::sin(turn) / turn * bessel(shape * (1.0 - edge * edge).sqrt()) / bessel(shape)
}

/// The modified Bessel function of the first kind and order 0, by its power series.
fn bessel(x: f64) -> f64 {
    let quarter = x * x / 4.0;
    let (mut term, mut sum, mut n) = (1.0, 1.0, 1.0);
    while term > sum * 1e-17 {
        term *= quarter / (n * n);
        sum += term;
        n += 1.0;
    }
    sum
}

/// Sound on its way to another sample rate: each of its samples is the sum of the ones around its place
/// in the source, weighted by a row of a table.
struct Conversion {
    /// The rates without their common divisor: sample `n` is at `n * from / to` of the source.
    from: u64,
    to: u64,
    /// How many samples a row takes to each side.
    reach: usize,
    /// How many rows there are from one sample of the source to the next.
    fine: u64,
    rows: Vec<f32>,
    /// The source from sample `start` on, with `reach` samples of silence before its first one.
    window: Sound,
    start: i64,
    out: Sound,
    /// How many samples there are to be in all.
    frames: u64,
}

impl Conversion {
    fn new(from: u32, to: u32, frames: usize) -> Option<Conversion> {
        let (from, to) = (u64::from(from), u64::from(to));
        let divisor = common_divisor(from, to);
        let (from, to) = (from / divisor, to / divisor);
        // Above half the lower rate nothing may be left.
        let highest = (to as f64 / from as f64).min(1.0);
        let reach = ((LOBES as f64 / highest).ceil() as usize).next_multiple_of(LANES / 2);
        let fine = if (to as usize).saturating_mul(2 * reach) <= TABLE { to } else { (FINE * highest).ceil() as u64 };
        let mut rows = Vec::with_capacity((fine as usize + 1) * 2 * reach);
        for row in 0..=fine {
            let past = row as f64 / fine as f64 + (reach - 1) as f64;
            let weights: Vec<f64> = (0..2 * reach).map(|at| kernel((past - at as f64) * highest, LOBES as f64, SHAPE)).collect();
            let sum: f64 = weights.iter().sum();
            rows.extend(weights.iter().map(|weight| (weight / sum) as f32));
        }
        let frames = (frames as u64).checked_mul(to)?.div_ceil(from);
        let mut window = Sound::with_room(BLOCK + 4 * reach)?;
        window.left.resize(reach, 0.0);
        window.right.resize(reach, 0.0);
        let out = Sound::with_room(usize::try_from(frames).ok()?)?;
        Some(Conversion { from, to, reach, fine, rows, window, start: -(reach as i64), out, frames })
    }

    /// Computes all that the source is there for.
    fn go_on(&mut self) {
        let taps = 2 * self.reach;
        while self.out.frames() < self.frames {
            let place = self.out.frames() * self.from;
            // The first sample its row takes, and where between two samples it is, in rows.
            let first = (place / self.to) as i64 - (self.reach as i64 - 1) - self.start;
            let past = place % self.to * self.fine;
            let (row, rest) = ((past / self.to) as usize * taps, past % self.to);
            let Ok(first) = usize::try_from(first) else { return };
            let (Some(left), Some(right)) = (self.window.left.get(first..first + taps), self.window.right.get(first..first + taps)) else { break };
            let mut sound = dot(self.rows.get(row..row + taps).unwrap_or_default(), left, right);
            if rest > 0 {
                let next = dot(self.rows.get(row + taps..row + 2 * taps).unwrap_or_default(), left, right);
                let part = rest as f32 / self.to as f32;
                sound = std::array::from_fn(|side| sound[side] + (next[side] - sound[side]) * part);
            }
            self.out.left.push(sound[0]);
            self.out.right.push(sound[1]);
        }
        // What no sample to come takes any more goes.
        let next = (self.out.frames() * self.from / self.to) as i64 - (self.reach as i64 - 1);
        let done = usize::try_from(next - self.start).unwrap_or(0).min(self.window.left.len());
        self.window.left.drain(..done);
        self.window.right.drain(..done);
        self.start += done as i64;
    }

    /// The rest, with silence after the source.
    fn finish(mut self) -> Sound {
        for side in [&mut self.window.left, &mut self.window.right] {
            side.resize(side.len() + 2 * self.reach, 0.0);
        }
        self.go_on();
        self.out
    }
}

/// The sums of two rows of samples, each weighted by `weights`; all are as long as one another, a
/// multiple of [`LANES`].
#[inline]
fn dot(weights: &[f32], left: &[f32], right: &[f32]) -> [f32; 2] {
    let mut sums = [[0.0f32; LANES]; 2];
    let (weights, _) = weights.as_chunks::<LANES>();
    let (left, _) = left.as_chunks::<LANES>();
    let (right, _) = right.as_chunks::<LANES>();
    for ((weights, left), right) in weights.iter().zip(left).zip(right) {
        for i in 0..LANES {
            sums[0][i] += weights[i] * left[i];
            sums[1][i] += weights[i] * right[i];
        }
    }
    sums.map(|side| side.iter().sum())
}

fn common_divisor(a: u64, b: u64) -> u64 {
    if b == 0 { a } else { common_divisor(b, a % b) }
}
