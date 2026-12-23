//! What a music editor plays: a score, what its strips are in the document, and a metronome's clicks.
//!
//! As bytes, for a player that runs elsewhere, all numbers are little-endian:
//!
//! ```text
//! plan   "KMPL", format u32 = 2, sample rate u32, length u64, master u32,
//!        strips [strip], parts [part], keys [u64], clicks [at u64, strong u8]
//! strip  volume lane, pan lane, muted lane, solo u8, output u8 (0 the master) then u32 if 1,
//!        inserts [effect text, params, enabled u8, mix lane], sends [to u32, level lane, pre-fader u8]
//! part   strip u32, instrument text, params, gain u8 then lane if 1,
//!        notes [key u64, start u64, end u64, pitch f32, velocity f32],
//!        takes [key u64, sound u64, start u64, end u64, from i64], sound u8 then u64 if 1
//! params [id text, lane]
//! lane   value f32, keys [at u64, value f32, curve u8: 0 line, 1 hold, 2 bezier then f32 × 4]
//! ```
//!
//! `[…]` is a u32 count and that many; `text` is a u32 count of bytes and UTF-8.

use kition_media_mixer::{Curve, Graph, Insert, Key, Lane, Send, Strip};

use crate::{Part, PartNote, Score, ScoreError, Take};

const MAGIC: [u8; 4] = *b"KMPL";
const FORMAT: u32 = 2;

/// The sample rates a plan may have.
const RATES: std::ops::RangeInclusive<u32> = 8_000..=384_000;

/// A beat a metronome tells.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Click {
    /// The sample of the music it is at.
    pub at: u64,
    /// The first of a bar.
    pub strong: bool,
}

/// What a music editor plays.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Plan {
    pub score: Score,
    /// One for each strip of the mix: what the strip is in the document, so that it is found again after
    /// an edit.
    pub keys: Vec<u64>,
    /// In increasing time. They are heard through a metronome only, never in an export.
    pub clicks: Vec<Click>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PlanError {
    /// The bytes are no plan, or damaged, or cut short.
    Damaged,
    /// The bytes are a plan of another format.
    Format(u32),
    /// The sample rate is not one that is played.
    SampleRate(u32),
    /// There are not as many keys as strips.
    Keys { strips: usize, keys: usize },
    /// A lane's keys are not in increasing time, or one of its values is no number.
    Lane,
    /// The clicks are not in increasing time.
    Clicks,
    /// The score cannot be played.
    Score(ScoreError),
}

impl std::fmt::Display for PlanError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PlanError::Damaged => write!(f, "these bytes are no plan, or damaged"),
            PlanError::Format(format) => write!(f, "this is a plan of format {format}, and {FORMAT} is read"),
            PlanError::SampleRate(rate) => write!(f, "a sample rate of {rate} is not played"),
            PlanError::Keys { strips, keys } => write!(f, "there are {strips} strips and {keys} keys for them"),
            PlanError::Lane => write!(f, "a lane's keys are not in increasing time, or a value is no number"),
            PlanError::Clicks => write!(f, "the clicks are not in increasing time"),
            PlanError::Score(why) => why.fmt(f),
        }
    }
}

impl std::error::Error for PlanError {}

impl From<ScoreError> for PlanError {
    fn from(why: ScoreError) -> Self {
        PlanError::Score(why)
    }
}

impl Plan {
    /// The plan as bytes, all of it exactly.
    pub fn to_bytes(&self) -> Vec<u8> {
        let Score { sample_rate, length, parts, mix } = &self.score;
        let notes: usize = parts.iter().map(|part| part.notes.len()).sum();
        let mut out = Vec::with_capacity(1_024 + 256 * mix.strips.len() + 32 * notes + 9 * self.clicks.len());
        out.extend(MAGIC);
        FORMAT.write(&mut out);
        sample_rate.write(&mut out);
        length.write(&mut out);
        mix.master.write(&mut out);
        mix.strips.write(&mut out);
        parts.write(&mut out);
        self.keys.write(&mut out);
        self.clicks.write(&mut out);
        out
    }

    /// The plan that [`Plan::to_bytes`] gave. Bytes that are not a whole plan, or one whose times go
    /// backwards or whose controls are no numbers, are refused; whether its score can be played is told
    /// by what plays it.
    pub fn from_bytes(bytes: &[u8]) -> Result<Plan, PlanError> {
        let mut bytes = bytes.strip_prefix(&MAGIC).ok_or(PlanError::Damaged)?;
        let from = &mut bytes;
        let format = u32::read(from).ok_or(PlanError::Damaged)?;
        if format != FORMAT {
            return Err(PlanError::Format(format));
        }
        let plan = Plan::read(from).filter(|_| from.is_empty()).ok_or(PlanError::Damaged)?;
        plan.check()?;
        Ok(plan)
    }

    /// Whether everything but the score's own rules is as it should be.
    pub(crate) fn check(&self) -> Result<(), PlanError> {
        let Score { sample_rate, parts, mix, .. } = &self.score;
        if !RATES.contains(sample_rate) {
            return Err(PlanError::SampleRate(*sample_rate));
        }
        if self.keys.len() != mix.strips.len() {
            return Err(PlanError::Keys { strips: mix.strips.len(), keys: self.keys.len() });
        }
        let params = |params: &[(String, Lane)]| params.iter().all(|(_, lane)| good(lane));
        let insert = |insert: &Insert| good(&insert.mix) && params(&insert.params);
        let strips = mix.strips.iter().all(|strip| {
            [&strip.volume_db, &strip.pan, &strip.muted].into_iter().all(good)
                && strip.sends.iter().all(|send| good(&send.level_db))
                && strip.inserts.iter().all(insert)
        });
        if !strips || !parts.iter().all(|part| params(&part.params) && part.gain.as_ref().is_none_or(good)) {
            return Err(PlanError::Lane);
        }
        if !self.clicks.is_sorted_by_key(|click| click.at) {
            return Err(PlanError::Clicks);
        }
        Ok(())
    }

    fn read(from: &mut &[u8]) -> Option<Plan> {
        let (sample_rate, length, master) = (u32::read(from)?, u64::read(from)?, usize::read(from)?);
        let strips = Vec::read(from)?;
        let parts = Vec::read(from)?;
        let score = Score { sample_rate, length, parts, mix: Graph { strips, master } };
        Some(Plan { score, keys: Vec::read(from)?, clicks: Vec::read(from)? })
    }
}

fn good(lane: &Lane) -> bool {
    let key = |key: &Key| {
        key.value.is_finite()
            && match key.curve {
                Curve::Bezier(bezier) => bezier.iter().all(|value| value.is_finite()),
                Curve::Line | Curve::Hold => true,
            }
    };
    lane.value.is_finite() && lane.keys.iter().all(key) && lane.keys.is_sorted_by_key(|key| key.at)
}

/// Something of a plan as bytes.
trait Wire: Sized {
    /// The fewest bytes one takes, so that a count is believed only when there are bytes for it.
    const LEAST: usize;
    fn write(&self, out: &mut Vec<u8>);
    /// Takes one off the front of `from`; `None` when it is not there.
    fn read(from: &mut &[u8]) -> Option<Self>;
    /// Takes `count` of them, for which there may be bytes.
    fn read_many(from: &mut &[u8], count: usize) -> Option<Vec<Self>> {
        let mut all = Vec::with_capacity(count);
        for _ in 0..count {
            all.push(Self::read(from)?);
        }
        Some(all)
    }
}

macro_rules! numbers {
    ($($number:ty),*) => {$(
        impl Wire for $number {
            const LEAST: usize = size_of::<$number>();
            fn write(&self, out: &mut Vec<u8>) {
                out.extend(self.to_le_bytes());
            }
            #[inline]
            fn read(from: &mut &[u8]) -> Option<Self> {
                let (bytes, rest) = from.split_first_chunk()?;
                *from = rest;
                Some(<$number>::from_le_bytes(*bytes))
            }
        }
    )*};
}
numbers!(u8, u32, u64, i64, f32);

/// A place or a count, in four bytes: there are never more.
impl Wire for usize {
    const LEAST: usize = 4;
    fn write(&self, out: &mut Vec<u8>) {
        u32::try_from(*self).unwrap_or(u32::MAX).write(out);
    }
    fn read(from: &mut &[u8]) -> Option<Self> {
        usize::try_from(u32::read(from)?).ok()
    }
}

impl Wire for bool {
    const LEAST: usize = 1;
    fn write(&self, out: &mut Vec<u8>) {
        u8::from(*self).write(out);
    }
    fn read(from: &mut &[u8]) -> Option<Self> {
        match u8::read(from)? {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        }
    }
}

impl Wire for String {
    const LEAST: usize = 4;
    fn write(&self, out: &mut Vec<u8>) {
        self.len().write(out);
        out.extend(self.as_bytes());
    }
    fn read(from: &mut &[u8]) -> Option<Self> {
        let count = usize::read(from)?;
        let (text, rest) = from.split_at_checked(count)?;
        *from = rest;
        Some(std::str::from_utf8(text).ok()?.to_owned())
    }
}

impl<T: Wire> Wire for Vec<T> {
    const LEAST: usize = 4;
    fn write(&self, out: &mut Vec<u8>) {
        self.len().write(out);
        self.iter().for_each(|one| one.write(out));
    }
    fn read(from: &mut &[u8]) -> Option<Self> {
        let count = usize::read(from)?;
        if count > from.len() / T::LEAST {
            return None;
        }
        T::read_many(from, count)
    }
}

impl<T: Wire> Wire for Option<T> {
    const LEAST: usize = 1;
    fn write(&self, out: &mut Vec<u8>) {
        self.is_some().write(out);
        if let Some(one) = self {
            one.write(out);
        }
    }
    fn read(from: &mut &[u8]) -> Option<Self> {
        Some(if bool::read(from)? { Some(T::read(from)?) } else { None })
    }
}

impl<A: Wire, B: Wire> Wire for (A, B) {
    const LEAST: usize = A::LEAST + B::LEAST;
    fn write(&self, out: &mut Vec<u8>) {
        self.0.write(out);
        self.1.write(out);
    }
    fn read(from: &mut &[u8]) -> Option<Self> {
        Some((A::read(from)?, B::read(from)?))
    }
}

/// A thing whose fields are written in the order they are named here.
macro_rules! fields {
    ($($thing:ident { $($field:ident: $kind:ty),* })*) => {$(
        impl Wire for $thing {
            const LEAST: usize = 0 $(+ <$kind as Wire>::LEAST)*;
            fn write(&self, out: &mut Vec<u8>) {
                $(self.$field.write(out);)*
            }
            #[inline]
            fn read(from: &mut &[u8]) -> Option<Self> {
                $(let $field = <$kind>::read(from)?;)*
                Some($thing { $($field),* })
            }
        }
    )*};
}
fields! {
    Lane { value: f32, keys: Vec<Key> }
    Insert { effect: String, params: Vec<(String, Lane)>, enabled: bool, mix: Lane }
    Send { to: usize, level_db: Lane, pre_fader: bool }
    Strip { volume_db: Lane, pan: Lane, muted: Lane, solo: bool, output: Option<usize>, inserts: Vec<Insert>, sends: Vec<Send> }
    Part { strip: usize, instrument: String, params: Vec<(String, Lane)>, gain: Option<Lane>, notes: Vec<PartNote>, takes: Vec<Take>, sound: Option<u64> }
    Take { key: u64, sound: u64, start: u64, end: u64, from: i64 }
    Click { at: u64, strong: bool }
}

impl Wire for PartNote {
    const LEAST: usize = 32;
    fn write(&self, out: &mut Vec<u8>) {
        (self.key, (self.start, self.end)).write(out);
        (self.pitch, self.velocity).write(out);
    }
    #[inline]
    fn read(from: &mut &[u8]) -> Option<Self> {
        let (key, (start, end)) = Wire::read(from)?;
        let (pitch, velocity) = Wire::read(from)?;
        Some(PartNote { key, start, end, pitch, velocity })
    }
    /// There may be very many, and each is 32 bytes that mean something whatever they are.
    fn read_many(from: &mut &[u8], count: usize) -> Option<Vec<Self>> {
        let (notes, rest) = from.split_at_checked(count.checked_mul(Self::LEAST)?)?;
        *from = rest;
        let none = PartNote { key: 0, start: 0, end: 0, pitch: 0.0, velocity: 0.0 };
        let (notes, _) = notes.as_chunks::<{ Self::LEAST }>();
        Some(notes.iter().map(|note| PartNote::read(&mut &note[..]).unwrap_or(none)).collect())
    }
}

impl Wire for Key {
    const LEAST: usize = 13;
    fn write(&self, out: &mut Vec<u8>) {
        self.at.write(out);
        self.value.write(out);
        match self.curve {
            Curve::Line => 0u8.write(out),
            Curve::Hold => 1u8.write(out),
            Curve::Bezier(bezier) => {
                2u8.write(out);
                bezier.iter().for_each(|value| value.write(out));
            }
        }
    }
    fn read(from: &mut &[u8]) -> Option<Self> {
        let (at, value) = (u64::read(from)?, f32::read(from)?);
        let curve = match u8::read(from)? {
            0 => Curve::Line,
            1 => Curve::Hold,
            2 => Curve::Bezier([f32::read(from)?, f32::read(from)?, f32::read(from)?, f32::read(from)?]),
            _ => return None,
        };
        Some(Key { at, value, curve })
    }
}
