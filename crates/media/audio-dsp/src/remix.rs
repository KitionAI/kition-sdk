//! Music remix: retime a piece of music to a target duration by cutting it at musically similar
//! beat boundaries (Clip ▸ Remix).
//!
//! ```text
//! mono mix ─► STFT (≈46 ms Hann, ¼ hop) ─► log-magnitude spectral flux = onset envelope
//!          ─► tempo: of the periods of 50–200 BPM, the one at whose first four multiples the
//!             envelope, all that rises and the lows repeat best (mean autocorrelation), with a
//!             log-Gaussian prior at 120 BPM; a slow one with as much halfway between its beats
//!             as on them counts less
//!          ─► beats: dynamic programming (onset strength + penalty on beat-to-beat deviation
//!             from the period, squared log ratio), backtracked from the strongest end. A second
//!             grid, tracked halfway between these beats, takes their place when the lows (kick,
//!             bass) start there in nearly every interval, it is where they start, and its onsets
//!             are about as strong
//!          ─► per beat: 12-bin chroma and 12 mel cepstra (26 mel bands, DCT-II, c0 dropped)
//!          ─► beat self-similarity S(i, j) = 0.6 · cos(chroma) + 0.4 · (1 + cos(z-scored cepstra)) / 2
//! plan:  output = piece₀ ⧺ piece₁ ⧺ … ⧺ piece_k; each joint leaves the source at a beat boundary
//!        b_i and continues at another beat boundary b_j, chosen where the context of the jump
//!        (the beats before and after) is most similar: J(i, j) = mean of S along the diagonals
//!        through (i, j) over `CONTEXT` beats on both sides.
//! render: pieces concatenated with an equal-power crossfade centred on every joint.
//! ```
//!
//! **Parameters** (the Remix "Segments" and "Variations" sliders):
//!
//! | parameter | range | default | meaning |
//! |---|---|---|---|
//! | segments | 0 … 100 | 50 | number of joints: 0–33 → 1, 34–67 → 2, 68–100 → 3 (more when a long extension needs them) |
//! | variations | 0 … 100 | 50 | how far from the evenly spaced positions a joint may move to find a better match: ±(1 + 7·v/100) beats |
//!
//! The first piece starts at the beginning of the source and the last ends at its end (intro and
//! outro are kept). The plan length is within half a beat of the target whenever the beat grid
//! allows it, always within one beat. Everything is deterministic: the same audio, target and
//! parameters give the same plan.
//!
//! Positions are in samples of the analysed signal (`i64`).

use crate::fft::Fft;

/// Beats of context on each side of a joint that the similarity looks at.
pub const CONTEXT: usize = 4;
/// Shortest piece, in beats (no stutter edits).
pub const MIN_PIECE_BEATS: usize = 4;
/// Crossfade at each joint (seconds).
pub const XFADE_S: f64 = 0.02;

/// One piece of the output: `len` samples read from the source at `src`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Piece {
    pub src: i64,
    pub len: i64,
}

/// A remix: pieces played one after the other, crossfaded over `xfade` samples at the joints.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub pieces: Vec<Piece>,
    pub xfade: i64,
}

impl Plan {
    /// The plan that plays the source unchanged.
    pub fn identity(len: i64, xfade: i64) -> Plan {
        Plan { pieces: vec![Piece { src: 0, len }], xfade }
    }
    /// Output length (samples).
    pub fn len(&self) -> i64 {
        self.pieces.iter().map(|p| p.len).sum()
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    /// Output position of each joint (the start of every piece after the first).
    pub fn joints(&self) -> Vec<i64> {
        let mut out = Vec::new();
        let mut d = 0;
        for p in &self.pieces[..self.pieces.len().saturating_sub(1)] {
            d += p.len;
            out.push(d);
        }
        out
    }
    /// The source positions each joint cuts at: (end of the outgoing piece, start of the incoming one).
    pub fn cuts(&self) -> Vec<(i64, i64)> {
        self.pieces.windows(2).map(|w| (w[0].src + w[0].len, w[1].src)).collect()
    }
}

/// Remix sliders (see the module documentation).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Params {
    pub segments: f64,
    pub variations: f64,
}

impl Default for Params {
    fn default() -> Self {
        Params { segments: 50.0, variations: 50.0 }
    }
}

/// What the planner needs to know about the music.
#[derive(Clone, Debug, PartialEq)]
pub struct Analysis {
    pub sample_rate: u32,
    /// Source length (samples).
    pub len: i64,
    /// Beat positions (samples), increasing.
    pub beats: Vec<i64>,
    /// Beat period (samples).
    pub period: f64,
    /// Tempo (beats per minute).
    pub bpm: f64,
    /// Beat self-similarity, `beats.len()²`, row-major; beat `i` is `[beats[i], beats[i + 1])`
    /// (the last runs to the end).
    pub sim: Vec<f32>,
}

impl Analysis {
    pub fn sim(&self, i: usize, j: usize) -> f32 {
        let m = self.beats.len();
        self.sim[i * m + j]
    }

    /// How well a jump from beat boundary `i` (the source is left there) to beat boundary `j`
    /// (playback continues there) fits: mean similarity of the beats after `i` and after `j`, and
    /// of the beats before them, over [`CONTEXT`] beats. 0 … 1.
    pub fn jump_score(&self, i: usize, j: usize) -> f32 {
        let m = self.beats.len();
        let (mut s, mut n) = (0f32, 0f32);
        for k in 0..CONTEXT {
            if i + k < m && j + k < m {
                s += self.sim(i + k, j + k);
                n += 1.0;
            }
            if i > k && j > k {
                s += self.sim(i - 1 - k, j - 1 - k);
                n += 1.0;
            }
        }
        if n > 0.0 { s / n } else { 0.0 }
    }
}

/// Why music cannot be remixed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RemixError {
    /// Not enough rhythmic content to find a beat (silence, noise, speech, a held tone or chord), or
    /// a sample rate of 0.
    NoBeat,
    /// The source has fewer beats than a remix needs.
    TooShort,
    /// The target is shorter than the intro and outro the remix keeps.
    TargetTooShort,
}

impl std::fmt::Display for RemixError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            RemixError::NoBeat => "no beat found in the audio",
            RemixError::TooShort => "the music is too short to remix",
            RemixError::TargetTooShort => "the target duration is too short for this music",
        })
    }
}

impl std::error::Error for RemixError {}

// ------------------------------------------------------------------------------------- analysis

fn hann(n: usize) -> Vec<f32> {
    (0..n).map(|i| 0.5 - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / n as f64).cos() as f32).collect()
}

/// Magnitude spectra of `x` with frame `n` and `hop` (frames start at `t·hop`).
fn stft_mag(x: &[f32], n: usize, hop: usize) -> Vec<Vec<f32>> {
    let mut out = Vec::new();
    each_spectrum(x, n, hop, |mag| out.push(mag.to_vec()));
    out
}

/// The spectra of [`stft_mag`] one after the other: all of a long recording's do not fit in memory.
fn each_spectrum(x: &[f32], n: usize, hop: usize, mut take: impl FnMut(&[f32])) {
    let frames = if x.len() >= n { (x.len() - n) / hop + 1 } else { 1 };
    spectra_at(x, n, (0..frames).map(|t| t * hop), &mut take);
}

/// The spectra of the frames of `n` samples that start at `starts`, one after the other.
fn spectra_at(x: &[f32], n: usize, starts: impl Iterator<Item = usize>, mut take: impl FnMut(&[f32])) {
    let fft = Fft::new(n);
    let w = hann(n);
    let mut re = vec![0f32; n];
    let mut im = vec![0f32; n];
    let mut mag = vec![0f32; n / 2 + 1];
    for s in starts {
        for i in 0..n {
            re[i] = x.get(s + i).copied().unwrap_or(0.0) * w[i];
            im[i] = 0.0;
        }
        fft.forward(&mut re, &mut im);
        for (k, m) in mag.iter_mut().enumerate() {
            *m = (re[k] * re[k] + im[k] * im[k]).sqrt();
        }
        take(&mag);
    }
}

/// STFT frame for the onset envelope: the power of two nearest to 46 ms (1024 at 22.05 kHz, 2048
/// at 44.1/48 kHz).
fn onset_frame(sr: u32) -> usize {
    let n = (sr as f64 * 0.046).max(256.0);
    1usize << n.log2().round() as u32
}

/// Below this normalised autocorrelation of the onset envelope at the beat period there is no
/// usable pulse. Speech reaches about 0.14 at its syllable rate; music with a beat 0.3 and more,
/// even over six seconds.
const MIN_PULSE: f64 = 0.2;
/// …and the pulse must repeat: below this at two or three beat periods it does not (speech
/// stays under 0.16 at two and 0.05 at three, music with a beat above 0.2 at both).
const MIN_REPEAT: f64 = 0.15;

/// Of the spectrum around a beat, the part that is new after it (see [`starting`]): below this
/// nothing starts there. A held tone or chord whose partials the window tells apart stays under it,
/// the softest notes heard over a held chord (a tenth of one of its tones) reach 0.007.
const NOTHING_STARTS: f32 = 0.005;
/// …and from this on something does: the slow beating of a chord of close tones reaches 0.052, a
/// felt piano 0.10, music with drums far more. Between the two it depends on [`STANDS_OUT`].
const SOMETHING_STARTS: f32 = 0.06;
/// Notes start at the beats and not a quarter, a half and three quarters of a beat later, the
/// beating of a chord anywhere: something starts where this many times more is new at the beats than
/// at the least of the other three.
const STANDS_OUT: f32 = 3.0;
/// A short sound stands alone when it has no more than this part of its loudest energy for a quarter of a
/// beat before it and after it. The beating of a chord never has: it is that quiet for a few hundredths of its
/// period, and between louder parts.
const ALONE: f64 = 0.01;
/// The lows that tell the beat from the notes between two beats: the range of a kick and a bass.
const LOW_HZ: f64 = 150.0;
/// The lows start halfway between two beats when they rise there this many times more than on
/// either beat…
const OFF_BEAT: f32 = 2.0;
/// …and are this much of all that rises there.
const LOW_SHARE: f32 = 0.1;
/// So many intervals between two beats, and three of four of them, say so before another grid is
/// looked at: a few strong accents of a bass do not.
const MIN_INTERVALS: usize = 4;
/// The grid between the beats takes their place when its onsets are this much of theirs (medians).
/// Notes on every eighth are about as strong on both grids (0.94 to 1.03 measured); under a clear
/// drum an off-beat bass has 0.34 at most.
const AS_STRONG: f32 = 0.6;

/// What starts at each hop of a sound.
struct Onsets {
    /// Onset strength ([`onset_envelope`]).
    env: Vec<f32>,
    /// How much the magnitudes of the spectrum rise.
    rise: Vec<f32>,
    /// How much those below [`LOW_HZ`] do.
    low: Vec<f32>,
    /// Frame size and hop (samples).
    n: usize,
    hop: usize,
}

/// Onset strength per hop: half-wave rectified log-magnitude spectral flux, normalised to unit
/// standard deviation. Returns (envelope, frame size, hop). A sample rate of 0 gives the envelope of
/// the smallest frame (256 samples); [`detect`] and [`analyze`] find no beat at it.
pub fn onset_envelope(x: &[f32], sr: u32) -> (Vec<f32>, usize, usize) {
    let Onsets { env, n, hop, .. } = onsets(x, sr);
    (env, n, hop)
}

fn onsets(x: &[f32], sr: u32) -> Onsets {
    let n = onset_frame(sr);
    let hop = n / 4;
    let lows = ((LOW_HZ * n as f64 / sr.max(1) as f64) as usize).min(n / 2) + 1;
    let (mut env, mut rise, mut low): (Vec<f32>, Vec<f32>, Vec<f32>) = (Vec::new(), Vec::new(), Vec::new());
    // the magnitudes of the frame before, and their logarithms
    let (mut before, mut last): (Vec<f32>, Vec<f32>) = (Vec::new(), Vec::new());
    each_spectrum(x, n, hop, |mag| {
        let log: Vec<f32> = mag.iter().map(|v| (1.0 + 1000.0 * v).ln()).collect();
        env.push(if last.is_empty() { 0.0 } else { log.iter().zip(&last).map(|(a, b)| (a - b).max(0.0)).sum() });
        // without the lowest bin, where a tone of 30 Hz beats against its own mirror image
        let up = |bins: usize| mag.iter().zip(&before).take(bins).skip(1).map(|(a, b)| (a - b).max(0.0)).sum::<f32>();
        rise.push(up(mag.len()));
        low.push(up(lows));
        last = log;
        before.clear();
        before.extend_from_slice(mag);
    });
    let mean = env.iter().sum::<f32>() / env.len().max(1) as f32;
    let sd = (env.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / env.len().max(1) as f32).sqrt();
    if sd > 0.0 {
        env.iter_mut().for_each(|v| *v /= sd);
    }
    Onsets { env, rise, low, n, hop }
}

/// How many beats on the tempo is asked about: a period repeats at each of its multiples, and what is not
/// the beat (a third or two thirds of it, a dotted note) at few of them.
const REPEATS: usize = 4;
/// Two periods are the same tempo when they differ by no more than this.
const SAME_TEMPO: f64 = 0.03;
/// A period this slow and slower (BPM) may be two beats: then it is asked what starts halfway…
const MAY_BE_TWO: f64 = 101.0;
/// …and counts this much less when as much of the lows starts there as on the beats, nothing less when
/// only this part of it does.
const TWO_BEATS: f64 = 0.3;
const LOWS_HALFWAY: f64 = 0.6;
/// Without lows all that rises is asked. The quiet notes between the beats are more of it: under a slow
/// clap they reach 0.71.
const ANY_HALFWAY: f64 = 0.75;
/// A slower period takes the place of the envelope's own pulse only when that has no more than this part of
/// its score. Beats that alternate between strong and weak repeat best at two of them, so the slower of two
/// good periods scores a little more in a fast piece too: the beat of soft keys at 160 and 166 BPM has 0.86 and
/// more of it. Where the envelope follows the eighths or dotted notes of a slow piece, it has less.
const SLOWER: f64 = 0.8;
/// Hardly any music is counted faster than this: a pulse that is gives way to any slower period that scores
/// more. The eighths of a bass at 90 BPM are such a pulse.
const EIGHTHS_BPM: f64 = 175.0;
/// The tempo is clear while the next best one has this part of its score and less; the confidence falls to
/// [`UNCLEAR`] of itself for one as good.
const CLEAR: f64 = 0.75;
const UNCLEAR: f64 = 0.3;

/// The mean over time of `signal(t) · signal(t + lag)`, without its mean.
struct Repeats(Vec<f32>);

impl Repeats {
    fn new(signal: &[f32]) -> Repeats {
        let mean = signal.iter().sum::<f32>() / signal.len().max(1) as f32;
        Repeats(signal.iter().map(|v| v - mean).collect())
    }

    fn at(&self, lag: usize) -> f64 {
        self.0.iter().zip(&self.0[lag..]).map(|(a, b)| (*a as f64) * (*b as f64)).sum::<f64>() / (self.0.len() - lag) as f64
    }
}

/// How much less a tempo counts the further it is from 120 BPM.
fn prior(bpm: f64) -> f64 {
    (-0.5 * (bpm / 120.0).log2().powi(2)).exp()
}

/// Of what `signal` has on the beats of a `period`, the part it has halfway between them. The beats are
/// where it has most.
fn halfway(signal: &[f32], period: f64) -> f64 {
    let mean = |first: f64| {
        let beats = (0..).map(|k| (first + k as f64 * period).round() as usize).take_while(|&t| t < signal.len());
        let (sum, count) = beats.fold((0f64, 0usize), |(sum, count), t| (sum + local_max(signal, t, 1) as f64, count + 1));
        sum / count.max(1) as f64
    };
    let (mut on, mut first) = (0.0, 0.0);
    for t in 0..period.ceil() as usize {
        let here = mean(t as f64);
        if here > on {
            (on, first) = (here, t as f64);
        }
    }
    if on > 0.0 { mean((first + period / 2.0) % period) / on } else { 0.0 }
}

/// The periods between `lo` and `hi` frames the sound may have, each with its score, best first.
fn periods(onsets: &Onsets, frame_rate: f64, lo: usize, hi: usize) -> Vec<(f64, f64)> {
    let frames = onsets.env.len();
    let sum = |signal: &[f32]| signal.iter().map(|v| *v as f64).sum::<f64>();
    let lows = sum(&onsets.low) >= LOW_SHARE as f64 * sum(&onsets.rise);
    let mut signals = vec![&onsets.env, &onsets.rise];
    signals.extend(lows.then_some(&onsets.low));
    // how much they repeat at each lag, in parts of what they are
    let mut repeats = vec![0f64; (REPEATS * hi + 2).min(frames)];
    for signal in &signals {
        let near = |t: usize| signal.get(t).copied().unwrap_or(0.0);
        let smooth: Vec<f32> = (0..frames).map(|t| (t.checked_sub(1).map_or(0.0, near) + 2.0 * near(t) + near(t + 1)) / 4.0).collect();
        let of = Repeats::new(&smooth);
        let power = of.at(0);
        if power > 0.0 {
            repeats.iter_mut().enumerate().for_each(|(lag, sum)| *sum += of.at(lag) / power / signals.len() as f64);
        }
    }
    let at = |lag: f64| {
        let (whole, part) = (lag as usize, lag.fract());
        let of = |lag: usize| repeats.get(lag).copied().unwrap_or(0.0);
        of(whole) * (1.0 - part) + of(whole + 1) * part
    };
    let quarters: Vec<(f64, f64)> = (4 * lo..=4 * hi)
        .map(|quarter| {
            let period = quarter as f64 / 4.0;
            let lags = (1..=REPEATS).map(|k| k as f64 * period).filter(|&lag| lag <= frames as f64 / 2.0);
            let (sum, count) = lags.fold((0f64, 0usize), |(sum, count), lag| (sum + at(lag), count + 1));
            (period, sum / count.max(1) as f64)
        })
        .collect();
    let peaks = quarters.windows(3).filter(|w| w[1].1 > 0.0 && w[1].1 >= w[0].1 && w[1].1 > w[2].1).map(|w| w[1]);
    let mut found: Vec<(f64, f64)> = peaks
        .map(|(period, repeats)| {
            let bpm = 60.0 * frame_rate / period;
            let two = if bpm > MAY_BE_TWO {
                0.0
            } else {
                let (signal, least) = if lows { (&onsets.low, LOWS_HALFWAY) } else { (&onsets.rise, ANY_HALFWAY) };
                ((halfway(signal, period) - least) / (1.0 - least)).clamp(0.0, 1.0)
            };
            (period, repeats * prior(bpm) * (1.0 - TWO_BEATS * two))
        })
        .collect();
    found.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.total_cmp(&b.0)));
    found
}

/// Beat period in envelope frames (50–200 BPM), and how strongly the envelope repeats at it (0 … 1, see
/// [`Beats::confidence`]). None when the envelope has no pulse that repeats ([`MIN_PULSE`], [`MIN_REPEAT`]).
///
/// The envelope alone says whether there is a pulse, and where exactly; which of the periods that repeat is
/// the beat, [`periods`] says, a slower one only when it is clear ([`SLOWER`]).
fn tempo(onsets: &Onsets, frame_rate: f64) -> Option<(f64, f64)> {
    let frames = onsets.env.len();
    let lo = (frame_rate * 60.0 / 200.0).floor().max(2.0) as usize;
    let hi = ((frame_rate * 60.0 / 50.0).ceil() as usize).min(frames / 2);
    if hi <= lo + 2 {
        return None;
    }
    let envelope = Repeats::new(&onsets.env);
    let raw: Vec<f64> = (lo - 1..=hi + 1).map(|lag| envelope.at(lag)).collect();
    let power = envelope.at(0);
    // the normalised autocorrelation at k beat periods (`hi` ≤ half the envelope, so k = 2 is in range)
    let at = |period: f64, k: usize| -> Option<f64> {
        let lag = (period * k as f64).round() as usize;
        (lag < frames).then(|| envelope.at(lag) / power)
    };
    // the period at a lag, refined by a parabola, when the envelope has a pulse there that repeats
    let pulse = |lag: usize| -> Option<f64> {
        let k = lag + 1 - lo;
        if raw[k] <= 0.0 || power <= 0.0 || raw[k] <= MIN_PULSE * power {
            return None;
        }
        let (a, b, c) = (raw[k - 1], raw[k], raw[k + 1]);
        let den = a - 2.0 * b + c;
        let d = if den < 0.0 { (0.5 * (a - c) / den).clamp(-0.5, 0.5) } else { 0.0 };
        let period = lag as f64 + d;
        (at(period, 2)? >= MIN_REPEAT && at(period, 3).is_none_or(|r| r >= MIN_REPEAT)).then_some(period)
    };
    let weighted = |lag: usize| raw[lag + 1 - lo] * prior(60.0 * frame_rate / lag as f64);
    let first = (lo..=hi).max_by(|&a, &b| weighted(a).total_cmp(&weighted(b)).then(b.cmp(&a)))?;
    let mut period = pulse(first)?;
    let found = periods(onsets, frame_rate, lo, hi);
    let same = |a: f64, b: f64| (a / b - 1.0).abs() <= SAME_TEMPO;
    let first = found.iter().find(|(other, _)| same(*other, period)).map_or(0.0, |(_, score)| *score);
    let gives_way = |best: f64, score: f64| best < period || first <= SLOWER * score || 60.0 * frame_rate / period > EIGHTHS_BPM;
    if let Some(&(best, _)) = found.first().filter(|&&(best, score)| !same(best, period) && gives_way(best, score)) {
        let near = best.round() as usize;
        let lag = (near.saturating_sub(1).max(lo)..=(near + 1).min(hi)).max_by(|&a, &b| raw[a + 1 - lo].total_cmp(&raw[b + 1 - lo]));
        period = lag.and_then(pulse).unwrap_or(period);
    }
    let score = |this: bool| found.iter().find(|(other, _)| same(*other, period) == this).map(|(_, score)| *score);
    let next = score(false).map_or(0.0, |next| score(true).map_or(1.0, |own| next / own));
    let clear = 1.0 - (1.0 - UNCLEAR) * ((next - CLEAR) / (1.0 - CLEAR)).clamp(0.0, 1.0);
    let pulses: Vec<f64> = (1..=REPEATS).filter(|&k| period * k as f64 <= frames as f64 / 2.0).filter_map(|k| at(period, k)).collect();
    let confidence = (pulses.iter().sum::<f64>() / pulses.len().max(1) as f64).clamp(0.0, 1.0);
    Some((period, confidence * clear))
}

/// Dynamic-programming beat tracker: frame indices of beats.
fn track_beats(env: &[f32], period: f64) -> Vec<usize> {
    let n = env.len();
    let mut score = vec![0f64; n];
    let mut back = vec![usize::MAX; n];
    let tight = 100.0;
    let lo = (period * 0.5).round().max(1.0) as usize;
    let hi = (period * 2.0).round() as usize;
    for t in 0..n {
        let mut best = 0.0f64;
        let mut arg = usize::MAX;
        if t >= lo {
            for prev in t.saturating_sub(hi)..=t - lo {
                let r = ((t - prev) as f64 / period).ln();
                let v = score[prev] - tight * r * r;
                if arg == usize::MAX || v > best {
                    best = v;
                    arg = prev;
                }
            }
        }
        score[t] = env[t] as f64 + if arg == usize::MAX { 0.0 } else { best.max(0.0) };
        back[t] = if arg != usize::MAX && best > 0.0 { arg } else { usize::MAX };
    }
    // strongest end within the last period
    let tail = n.saturating_sub(period.ceil() as usize + 1);
    let mut t = (tail..n).max_by(|&a, &b| score[a].total_cmp(&score[b]).then(b.cmp(&a))).unwrap_or(0);
    let mut beats = vec![t];
    while back[t] != usize::MAX {
        t = back[t];
        beats.push(t);
    }
    beats.reverse();
    beats
}

fn hz_to_mel(f: f64) -> f64 {
    2595.0 * (1.0 + f / 700.0).log10()
}

fn mel_to_hz(m: f64) -> f64 {
    700.0 * (10f64.powf(m / 2595.0) - 1.0)
}

/// Per-beat chroma (12) and cepstra (12) from a 4× larger STFT.
fn beat_features(x: &[f32], sr: u32, beats: &[i64]) -> (Vec<[f32; 12]>, Vec<[f32; 12]>) {
    let n = (onset_frame(sr) * 2).max(1024);
    let hop = n / 2;
    let mags = stft_mag(x, n, hop);
    let bins = n / 2 + 1;
    let hz = |k: usize| k as f64 * sr as f64 / n as f64;
    // chroma map
    let pc: Vec<Option<usize>> = (0..bins)
        .map(|k| {
            let f = hz(k);
            (55.0..=5000.0).contains(&f).then(|| (((12.0 * (f / 440.0).log2()).round() as i64 + 9).rem_euclid(12)) as usize)
        })
        .collect();
    // mel filterbank (26 bands, 30 Hz … min(8 kHz, Nyquist))
    const BANDS: usize = 26;
    let fmax = (sr as f64 / 2.0).min(8000.0);
    let (m0, m1) = (hz_to_mel(30.0), hz_to_mel(fmax));
    let edges: Vec<f64> = (0..BANDS + 2).map(|i| mel_to_hz(m0 + (m1 - m0) * i as f64 / (BANDS + 1) as f64)).collect();
    let mut frame_chroma = Vec::with_capacity(mags.len());
    let mut frame_cep = Vec::with_capacity(mags.len());
    for m in &mags {
        let mut c = [0f32; 12];
        for (k, v) in m.iter().enumerate() {
            if let Some(p) = pc[k] {
                c[p] += v * v;
            }
        }
        frame_chroma.push(c);
        let mut band = [0f64; BANDS];
        for (b, e) in band.iter_mut().enumerate() {
            let (l, cn, r) = (edges[b], edges[b + 1], edges[b + 2]);
            for (k, v) in m.iter().enumerate() {
                let f = hz(k);
                let w = if f > l && f < cn {
                    (f - l) / (cn - l)
                } else if f >= cn && f < r {
                    (r - f) / (r - cn)
                } else {
                    0.0
                };
                *e += w * (*v as f64) * (*v as f64);
            }
        }
        let lb: Vec<f64> = band.iter().map(|e| (e + 1e-10).ln()).collect();
        let mut cep = [0f32; 12];
        for (q, c) in cep.iter_mut().enumerate() {
            let q = q + 1;
            *c =
                lb.iter().enumerate().map(|(b, v)| v * (std::f64::consts::PI * q as f64 * (b as f64 + 0.5) / BANDS as f64).cos()).sum::<f64>() as f32;
        }
        frame_cep.push(cep);
    }
    let mut chroma = Vec::with_capacity(beats.len());
    let mut cep = Vec::with_capacity(beats.len());
    let end = x.len() as i64;
    for (i, &b) in beats.iter().enumerate() {
        let e = beats.get(i + 1).copied().unwrap_or(end);
        let (mut c, mut q, mut cnt) = ([0f32; 12], [0f32; 12], 0f32);
        for (t, (fc, fq)) in frame_chroma.iter().zip(&frame_cep).enumerate() {
            let centre = (t * hop + n / 2) as i64;
            if centre >= b && centre < e {
                for k in 0..12 {
                    c[k] += fc[k];
                    q[k] += fq[k];
                }
                cnt += 1.0;
            }
        }
        if cnt > 0.0 {
            q.iter_mut().for_each(|v| *v /= cnt);
        }
        let norm = c.iter().map(|v| v * v).sum::<f32>().sqrt();
        if norm > 0.0 {
            c.iter_mut().for_each(|v| *v /= norm);
        }
        chroma.push(c);
        cep.push(q);
    }
    // z-score the cepstra across beats
    let m = cep.len().max(1) as f32;
    for k in 0..12 {
        let mean = cep.iter().map(|c| c[k]).sum::<f32>() / m;
        let sd = (cep.iter().map(|c| (c[k] - mean).powi(2)).sum::<f32>() / m).sqrt().max(1e-6);
        cep.iter_mut().for_each(|c| c[k] = (c[k] - mean) / sd);
    }
    (chroma, cep)
}

fn cos(a: &[f32; 12], b: &[f32; 12]) -> f32 {
    let d: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    let na = a.iter().map(|v| v * v).sum::<f32>().sqrt();
    let nb = b.iter().map(|v| v * v).sum::<f32>().sqrt();
    if na > 0.0 && nb > 0.0 { d / (na * nb) } else { 0.0 }
}

/// How far [`Analysis::beats`] sit before the attack of each beat (half a crossfade), samples.
pub fn beat_lead(sample_rate: u32) -> i64 {
    (XFADE_S * 0.5 * sample_rate as f64).round() as i64
}

fn local_max(env: &[f32], t: usize, r: usize) -> f32 {
    env[t.saturating_sub(r)..(t + r + 1).min(env.len())].iter().copied().fold(0.0, f32::max)
}

/// The upper median, 0 of nothing.
fn median(mut values: Vec<f32>) -> f32 {
    values.sort_by(f32::total_cmp);
    values.get(values.len() / 2).copied().unwrap_or(0.0)
}

/// How strong the onsets at `frames` are.
fn strength(env: &[f32], frames: &[usize]) -> f32 {
    median(frames.iter().map(|&t| local_max(env, t, 2)).collect())
}

/// The beats of a piece of music: what beat detection (Audio ▸ Detect Beats) reports.
#[derive(Clone, Debug, PartialEq)]
pub struct Beats {
    pub sample_rate: u32,
    /// Source length (samples).
    pub len: i64,
    /// Where each beat's attack starts (samples), increasing.
    pub beats: Vec<i64>,
    /// Tempo (beats per minute): the slope of a least-squares fit of the beat grid.
    pub bpm: f64,
    /// How strongly the onset envelope repeats at the beat period: the mean normalised
    /// autocorrelation at one to four periods, 0 … 1 (speech and noise have no beat at all; music
    /// with a steady beat scores about 0.3 and more). Less, down to 0.3 of it, when another tempo
    /// fits the music nearly as well: half or twice this one, most often.
    pub confidence: f64,
}

/// Beat tracking shared by [`detect`] and [`analyze`].
struct Tracked {
    mono: Vec<f32>,
    /// Attack of each beat (samples), increasing; may fall outside the source near its edges.
    attacks: Vec<i64>,
    /// Beat period (samples).
    period: f64,
    confidence: f64,
}

/// Drops the beats at the edges that are none: weak ones, and those off the grid.
fn trim_edges(env: &[f32], frames: &mut Vec<usize>, period: f64) {
    // weak beats at the edges (silence before / after the music) are not beats
    let least = 0.3 * strength(env, frames);
    while frames.first().is_some_and(|&t| local_max(env, t, 2) < least) {
        frames.remove(0);
    }
    while frames.last().is_some_and(|&t| local_max(env, t, 2) < least) {
        frames.pop();
    }
    // …and edge beats off the grid (the tracker's end search can settle on an off-beat)
    let off_grid = |a: usize, b: usize| ((b - a) as f64 / period - 1.0).abs() > 0.05;
    while frames.len() > 2 && off_grid(frames[frames.len() - 2], frames[frames.len() - 1]) {
        frames.pop();
    }
    while frames.len() > 2 && off_grid(frames[0], frames[1]) {
        frames.remove(0);
    }
}

/// Where the attack behind the flux of frame `t` starts (samples): the flux peaks as soon as an
/// attack enters the newer window, at about t·hop + n − ¾·hop (measured on generated drums).
fn attack(t: usize, n: usize, hop: usize) -> i64 {
    (t * hop + n) as i64 - 3 * hop as i64 / 4
}

/// How much starts `later` samples after the beats at `frames`: of the spectrum before and after
/// (four onset frames each, long enough to tell the partials of a chord apart), the part that is
/// there after and not before, the median over the beats. None when no beat has both.
fn starting(x: &[f32], frames: &[usize], n: usize, hop: usize, later: i64) -> Option<f32> {
    let long = 4 * n;
    let windows = frames.iter().filter_map(|&t| {
        let at = attack(t, n, hop) + later;
        let before = usize::try_from(at - (hop + long) as i64).ok()?;
        let after = usize::try_from(at + hop as i64).ok()?;
        (after + long <= x.len()).then_some([before, after])
    });
    let (mut before, mut new): (Vec<f32>, Vec<f32>) = (Vec::new(), Vec::new());
    spectra_at(x, long, windows.flatten(), |mag| {
        if before.is_empty() {
            before.extend_from_slice(mag);
            return;
        }
        let (mut up, mut all) = (0f32, 0f32);
        for (&b, &a) in before.iter().zip(mag).skip(1) {
            up += (a - b).max(0.0);
            all += a.max(b);
        }
        new.push(if all > 0.0 { up / all } else { 0.0 });
        before.clear();
    });
    (!new.is_empty()).then(|| median(new))
}

/// Whether nothing starts at `frames`: a steady tone or chord, whose ripple repeats by chance as
/// evenly as a beat ([`NOTHING_STARTS`], [`SOMETHING_STARTS`], [`STANDS_OUT`]).
fn steady(x: &[f32], frames: &[usize], period: f64, n: usize, hop: usize) -> bool {
    let after = |beats: f64| starting(x, frames, n, hop, (beats * period * hop as f64).round() as i64);
    let Some(on) = after(0.0).filter(|&on| on < SOMETHING_STARTS) else { return false };
    on < NOTHING_STARTS || on < STANDS_OUT * [0.25, 0.5, 0.75].into_iter().filter_map(after).fold(f32::INFINITY, f32::min)
}

/// Where the short sound at the attack `at` starts (samples), when it stands alone ([`ALONE`]).
fn alone(x: &[f32], at: i64, period: f64, hop: usize) -> Option<i64> {
    let hop = hop as i64;
    let quarter = (period / 4.0 / hop as f64).ceil() as i64;
    // the energy of the hops around the attack, the first of them half a beat before it; silence off the source
    let sample = |i: i64| usize::try_from(i).ok().and_then(|i| x.get(i)).map_or(0.0, |&v| f64::from(v));
    let first = at - 2 * quarter * hop;
    let hops: Vec<f64> = (0..4 * quarter).map(|k| (0..hop).map(|i| sample(first + k * hop + i).powi(2)).sum()).collect();
    let quarter = quarter as usize;
    let near = quarter..2 * quarter + 2;
    let loudest = near.max_by(|&a, &b| hops[a].total_cmp(&hops[b])).filter(|&k| hops[k] > 0.0)?;
    let quiet = |k: &usize| hops[*k] <= ALONE * hops[loudest];
    let before = (0..loudest).rev().find(quiet)?;
    let after = (loudest..hops.len()).find(quiet)?;
    let stands =
        before + 1 >= quarter && after + quarter <= hops.len() && (before + 1 - quarter..before).chain(after..after + quarter).all(|k| quiet(&k));
    // from the last quiet hop on: the sound may start in it
    let from = first + before as i64 * hop;
    let loud = |i: i64| sample(i).powi(2) * hop as f64 >= ALONE * hops[loudest];
    if stands { (from..from + 2 * hop).find(|&i| loud(i)) } else { None }
}

/// `attacks` with each short sound that stands alone at its start, when nearly every one is such a sound: the
/// loudest onset of a beep that is cut off can be its end, where nothing starts.
fn starts_of_short_sounds(x: &[f32], attacks: &[i64], period: f64, hop: usize) -> Option<Vec<i64>> {
    let starts: Vec<Option<i64>> = attacks.iter().map(|&at| alone(x, at, period, hop)).collect();
    let found = starts.iter().flatten().count();
    (found > 0 && 4 * found >= 3 * attacks.len()).then(|| attacks.iter().zip(starts).map(|(&at, start)| start.unwrap_or(at)).collect())
}

/// Where the lows start halfway between `frames` and hardly on them, when they do in nearly every interval
/// (nothing otherwise): a melody with many overtones on every eighth note is louder in the envelope than a
/// kick, whichever of the two notes of a beat it plays.
fn off_the_beat(onsets: &Onsets, frames: &[usize]) -> Vec<usize> {
    let low = |t: usize| local_max(&onsets.low, t, 2);
    let there = |w: &[usize]| {
        let middle = w[0].midpoint(w[1]);
        (low(middle) > OFF_BEAT * low(w[0]).max(low(w[1])) && low(middle) >= LOW_SHARE * local_max(&onsets.rise, middle, 2)).then_some(middle)
    };
    let intervals = frames.len().saturating_sub(1);
    let found: Vec<usize> = frames.windows(2).filter_map(there).collect();
    if intervals >= MIN_INTERVALS && 4 * found.len() >= 3 * intervals { found } else { Vec::new() }
}

/// How many of `places` have one of `beats` no further than `reach` away. Both are in order, so both are
/// gone through once.
fn near_a_beat(places: &[usize], beats: &[usize], reach: usize) -> usize {
    let mut beats = beats.iter().copied().peekable();
    places
        .iter()
        .filter(|&&place| {
            while beats.next_if(|&beat| beat + reach < place).is_some() {}
            beats.peek().is_some_and(|&beat| beat <= place + reach)
        })
        .count()
}

/// The beats tracked with the onsets halfway between those of the first answer alone, where the lows start:
/// what else plays between two beats (a pickup, a triplet) may be stronger there. None when they are not at
/// three of four of the places the lows start at (`lows`), or cover less than that of the first beats.
fn track_between(env: &[f32], tracked: &[usize], frames: &[usize], lows: &[usize], period: f64) -> Option<Vec<usize>> {
    let half = (period / 2.0).round() as usize;
    let reach = (period / 8.0).round().max(2.0) as usize;
    let (first, last) = (*tracked.first()?, *tracked.last()?);
    let middles = tracked.windows(2).map(|w| w[0].midpoint(w[1])).chain(first.checked_sub(half)).chain([last + half]);
    let mut kept = vec![0f32; env.len()];
    for middle in middles {
        let near = middle.saturating_sub(reach).min(env.len())..(middle + reach + 1).min(env.len());
        kept[near.clone()].copy_from_slice(&env[near]);
    }
    let mut between = track_beats(&kept, period);
    trim_edges(&kept, &mut between, period);
    let there = near_a_beat(lows, &between, reach);
    (4 * there >= 3 * lows.len() && 4 * between.len() >= 3 * frames.len()).then_some(between)
}

fn track(channels: &[&[f32]], sample_rate: u32) -> Result<Tracked, RemixError> {
    let len = channels.iter().map(|c| c.len()).max().unwrap_or(0);
    let k = 1.0 / channels.len().max(1) as f32;
    let mono: Vec<f32> = (0..len).map(|i| channels.iter().map(|c| c.get(i).copied().unwrap_or(0.0)).sum::<f32>() * k).collect();
    let onsets = onsets(&mono, sample_rate);
    let (env, n, hop) = (&onsets.env, onsets.n, onsets.hop);
    let frame_rate = sample_rate as f64 / hop as f64;
    let (period, confidence) = tempo(&onsets, frame_rate).ok_or(RemixError::NoBeat)?;
    let tracked = track_beats(env, period);
    let mut frames = tracked.clone();
    trim_edges(env, &mut frames, period);
    let lows = off_the_beat(&onsets, &frames);
    if !lows.is_empty() {
        // the period, and with it the confidence, is the same for both grids
        let between = track_between(env, &tracked, &frames, &lows, period);
        if let Some(between) = between.filter(|between| strength(env, between) >= AS_STRONG * strength(env, &frames)) {
            frames = between;
        }
    }
    let attacks: Vec<i64> = frames.iter().map(|&t| attack(t, n, hop)).collect();
    if let Some(attacks) = starts_of_short_sounds(&mono, &attacks, period * hop as f64, hop) {
        return Ok(Tracked { mono, attacks, period: period * hop as f64, confidence });
    }
    // asked of the beats there are now: a soft click halfway between them may have been the louder onset
    if steady(&mono, &frames, period, n, hop) {
        return Err(RemixError::NoBeat);
    }
    Ok(Tracked { mono, attacks, period: period * hop as f64, confidence })
}

/// Detect the beats of planar audio (channels are summed to mono). Errors with
/// [`RemixError::NoBeat`] when there is no steady beat (silence, noise, speech, a held tone or
/// chord) and for a sample rate of 0.
pub fn detect(channels: &[&[f32]], sample_rate: u32) -> Result<Beats, RemixError> {
    let t = track(channels, sample_rate)?;
    let len = t.mono.len() as i64;
    let mut beats: Vec<i64> = t.attacks.into_iter().filter(|&b| b >= 0 && b < len).collect();
    beats.dedup();
    let (Some(&first), true) = (beats.first(), beats.len() >= 2) else { return Err(RemixError::NoBeat) };
    // least-squares slope of beat position over beat number (a skipped beat keeps its number)
    let index: Vec<f64> = beats.iter().map(|&b| ((b - first) as f64 / t.period).round()).collect();
    let m = beats.len() as f64;
    let (mi, mb) = (index.iter().sum::<f64>() / m, beats.iter().map(|&b| b as f64).sum::<f64>() / m);
    let (mut cov, mut var) = (0.0, 0.0);
    for (i, &b) in index.iter().zip(&beats) {
        cov += (i - mi) * (b as f64 - mb);
        var += (i - mi) * (i - mi);
    }
    let slope = if var > 0.0 && cov > 0.0 { cov / var } else { t.period };
    Ok(Beats { sample_rate, len, beats, bpm: 60.0 * sample_rate as f64 / slope, confidence: t.confidence })
}

/// Analyse planar audio (channels are summed to mono).
pub fn analyze(channels: &[&[f32]], sample_rate: u32) -> Result<Analysis, RemixError> {
    let Tracked { mono, attacks, period: period_s, .. } = track(channels, sample_rate)?;
    let len = mono.len();
    // joints sit half a crossfade before each attack, so a joint's fade is over when the beat's
    // attack starts
    let mut beats: Vec<i64> = attacks.iter().map(|&a| a - beat_lead(sample_rate)).filter(|&b| b > 0 && b < len as i64).collect();
    beats.dedup();
    if beats.len() < 2 * MIN_PIECE_BEATS + 2 {
        return Err(if beats.len() < 4 { RemixError::NoBeat } else { RemixError::TooShort });
    }
    let (chroma, cep) = beat_features(&mono, sample_rate, &beats);
    let m = beats.len();
    let mut sim = vec![0f32; m * m];
    for i in 0..m {
        for j in 0..m {
            sim[i * m + j] = 0.6 * cos(&chroma[i], &chroma[j]) + 0.4 * (1.0 + cos(&cep[i], &cep[j])) * 0.5;
        }
    }
    Ok(Analysis { sample_rate, len: len as i64, beats, period: period_s, bpm: 60.0 * sample_rate as f64 / period_s, sim })
}

// ------------------------------------------------------------------------------------- planning

/// Number of joints the Segments slider asks for.
pub fn joints_for(segments: f64) -> usize {
    1 + (segments.clamp(0.0, 100.0) / 34.0).floor() as usize
}

/// Plan a remix of the analysed music to `target` samples.
pub fn plan(a: &Analysis, target: i64, params: Params) -> Result<Plan, RemixError> {
    let xfade = (XFADE_S * a.sample_rate as f64).round() as i64;
    let len = a.len;
    let half = (a.period / 2.0) as i64;
    if (target - len).abs() <= half {
        return Ok(Plan::identity(len, xfade));
    }
    let b = &a.beats;
    let m = b.len();
    let min_piece = (MIN_PIECE_BEATS as f64 * a.period) as i64;
    if target < 2 * min_piece {
        return Err(RemixError::TargetTooShort);
    }
    let window = 1 + (7.0 * params.variations.clamp(0.0, 100.0) / 100.0).round() as usize;
    let mut k = joints_for(params.segments).min(((target - len).abs() as f64 / a.period).round().max(1.0) as usize);
    // pieces may not get shorter than the minimum
    while k > 1 && target / (k as i64 + 1) < min_piece {
        k -= 1;
    }
    // a backwards jump can span at most the music between the intro and outro pieces
    if target > len {
        let max_span = (len - 2 * min_piece).max(a.period as i64);
        while ((target - len) as f64 / k as f64) > max_span as f64 * 0.9 && (target / (k as i64 + 2)) >= min_piece {
            k += 1;
        }
    }
    let nearest = |x: i64| -> usize { b.partition_point(|&v| v < x).min(m - 1) };
    let closest = |x: i64| -> usize {
        let i = nearest(x);
        if i > 0 && (x - b[i - 1]).abs() <= (b[i] - x).abs() { i - 1 } else { i }
    };
    let mut pieces = Vec::new();
    let mut src = 0i64; // start of the current piece in the source
    let mut out = 0i64; // output length so far
    for jn in 0..k {
        let left = (k - jn) as i64; // joints still to place (this one included)
        let out_left = target - out; // output still to make
        let piece = out_left / (left + 1); // even split of what is left
        let src_left = len - src;
        let span = (src_left - out_left) / left; // source skipped (+) or replayed (−) per joint
        let ni = closest(src + piece);
        let last = jn + 1 == k;
        let mut best: Option<(f32, i64, usize, usize)> = None;
        let lo_i = ni.saturating_sub(window);
        for i in lo_i..=(ni + window).min(m - 1) {
            if b[i] - src < min_piece {
                continue;
            }
            let nj = closest(b[i] + span);
            for j in nj.saturating_sub(window)..=(nj + window).min(m - 1) {
                if j == i || len - b[j] < min_piece || (b[j] > b[i]) != (target < len) {
                    continue;
                }
                let new_out = out + (b[i] - src);
                let rest_src = len - b[j];
                // what the remaining joints still have to absorb
                let err = (target - new_out) - rest_src;
                if last {
                    if err.abs() > half.max(1) * 2 {
                        continue;
                    }
                } else {
                    // remaining joints must still be able to fit pieces of the minimum length
                    let rem_out = target - new_out;
                    if rem_out < (left) * min_piece {
                        continue;
                    }
                    // the joints after this one must still each skip (or replay) a beat or more
                    let rem = rest_src - rem_out;
                    if rem.signum() != (len - target).signum() || (rem.abs() as f64) < (left - 1) as f64 * a.period * 0.75 {
                        continue;
                    }
                }
                let score = a.jump_score(i, j);
                // final joint: land as close to the target as possible, then by similarity
                let key_err = if last { err.abs() / half.max(1) } else { 0 };
                let better = match best {
                    None => true,
                    Some((s, e, bi, bj)) => {
                        let bad = key_err.cmp(&e);
                        bad.is_lt() || (bad.is_eq() && (score > s || (score == s && (i, j) < (bi, bj))))
                    }
                };
                if better {
                    best = Some((score, key_err, i, j));
                }
            }
        }
        let Some((_, _, i, j)) = best else {
            return Err(RemixError::TargetTooShort);
        };
        pieces.push(Piece { src, len: b[i] - src });
        out += b[i] - src;
        src = b[j];
    }
    pieces.push(Piece { src, len: len - src });
    Ok(Plan { pieces, xfade })
}

// ------------------------------------------------------------------------------------- render

/// Render output samples `[out0, out0 + n)` of `plan` with `channels` channels. `read(src, len)`
/// returns planar source samples `[src, src + len)` (silence outside the source is fine). Each
/// joint at output position `J` crossfades over `[J − xfade/2, J + xfade/2)` with equal-power
/// gains; the result does not depend on how the output is cut into requests.
pub fn render(plan: &Plan, out0: i64, n: usize, channels: usize, read: &mut dyn FnMut(i64, usize) -> Vec<Vec<f32>>) -> Vec<Vec<f32>> {
    let mut out = vec![vec![0f32; n]; channels];
    let x = plan.xfade.max(0);
    let h0 = x / 2;
    let h1 = x - h0;
    let end = out0 + n as i64;
    let last = plan.pieces.len().saturating_sub(1);
    let mut d = 0i64;
    for (pi, p) in plan.pieces.iter().enumerate() {
        let (ds, de) = (d, d + p.len);
        d = de;
        let fade_in = pi > 0 && x > 0;
        let fade_out = pi < last && x > 0;
        let s = if fade_in { ds - h0 } else { ds };
        let e = if fade_out { de + h1 } else { de };
        let (a, z) = (s.max(out0), e.min(end));
        if z <= a {
            continue;
        }
        let len = (z - a) as usize;
        let buf = read(p.src + (a - ds), len);
        for i in 0..len {
            let o = a + i as i64;
            let mut g = 1.0f64;
            if fade_in && o < ds + h1 {
                let u = (o - (ds - h0)) as f64 + 0.5;
                g *= (u / x as f64 * std::f64::consts::FRAC_PI_2).sin();
            }
            if fade_out && o >= de - h0 {
                let u = (o - (de - h0)) as f64 + 0.5;
                g *= (u / x as f64 * std::f64::consts::FRAC_PI_2).cos();
            }
            let g = g as f32;
            let k = (o - out0) as usize;
            for (c, dst) in out.iter_mut().enumerate() {
                let src = buf.get(c.min(buf.len().saturating_sub(1))).and_then(|ch| ch.get(i)).copied().unwrap_or(0.0);
                dst[k] += src * g;
            }
        }
    }
    out
}

// ------------------------------------------------------------------------------------- serialise

impl Plan {
    /// Text form: `xfade;src,len;src,len;…` (the unit is the caller's).
    pub fn to_text(&self) -> String {
        let mut s = self.xfade.to_string();
        for p in &self.pieces {
            s.push_str(&format!(";{},{}", p.src, p.len));
        }
        s
    }
    pub fn from_text(s: &str) -> Option<Plan> {
        let mut it = s.split(';');
        let xfade = it.next()?.trim().parse().ok()?;
        let mut pieces = Vec::new();
        for p in it {
            let (a, b) = p.split_once(',')?;
            pieces.push(Piece { src: a.trim().parse().ok()?, len: b.trim().parse().ok()? });
        }
        (!pieces.is_empty()).then_some(Plan { pieces, xfade })
    }
}

/// Generated rhythmic test music: drums on every beat, a bass note per beat and a chord pad per
/// bar following `sections` of four-bar progressions. Returns stereo planar audio and the true
/// beat positions (samples). Used by tests here and in the engine.
pub fn test_music(sr: u32, bpm: f64, bars: usize, seed: u32) -> (Vec<Vec<f32>>, Vec<i64>) {
    let beat = sr as f64 * 60.0 / bpm;
    let n = (bars as f64 * 4.0 * beat).round() as usize;
    let mut l = vec![0f32; n];
    let mut rng = seed.wrapping_mul(747_796_405).wrapping_add(2_891_336_453);
    let mut noise = move || {
        rng = rng.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (rng >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0
    };
    // chord roots (semitones from A3 = 220 Hz): section A: C Am F G, B: Dm G Em A
    let a_sec = [3, 0, 8, 10];
    let b_sec = [5, 10, 7, 0];
    let form = [a_sec, a_sec, b_sec, a_sec, b_sec, a_sec];
    let minor = |r: i32| matches!(r, 0 | 5 | 7);
    let tau = std::f64::consts::TAU;
    let mut beats = Vec::new();
    for bar in 0..bars {
        let root = form[(bar / 4) % form.len()][bar % 4];
        let third = if minor(root) { 3 } else { 4 };
        let notes = [root, root + third, root + 7];
        let b0 = (bar as f64 * 4.0 * beat).round() as usize;
        let b1 = (((bar + 1) as f64) * 4.0 * beat).round() as usize;
        for (i, s) in l.iter_mut().enumerate().take(b1.min(n)).skip(b0) {
            let t = (i - b0) as f64 / sr as f64;
            let env = (1.0 - (-t * 30.0).exp()) * 0.9f64.powf(t);
            let mut v = 0.0;
            for nt in notes {
                let f = 220.0 * 2f64.powf(nt as f64 / 12.0);
                v += (tau * f * i as f64 / sr as f64).sin() + 0.3 * (tau * 2.0 * f * i as f64 / sr as f64).sin();
            }
            *s += (0.06 * env * v) as f32;
        }
        for q in 0..4 {
            let start = ((bar * 4 + q) as f64 * beat).round() as usize;
            beats.push(start as i64);
            let bass_f = 110.0 * 2f64.powf(root as f64 / 12.0) / if q % 2 == 0 { 1.0 } else { 2.0f64.powf(-7.0 / 12.0) };
            let dur = (beat * 0.9) as usize;
            for k in 0..dur.min(n.saturating_sub(start)) {
                let t = k as f64 / sr as f64;
                let i = start + k;
                // kick (1 and 3) or snare (2 and 4)
                if q % 2 == 0 {
                    let f = 50.0 + 90.0 * (-t * 25.0).exp();
                    l[i] += (0.8 * (-t * 9.0).exp() * (tau * f * t).sin()) as f32;
                } else if t < 0.2 {
                    l[i] += 0.35 * (-t as f32 * 22.0).exp() * noise();
                }
                // bass
                l[i] += (0.15 * (-t * 3.0).exp() * (tau * bass_f * t).sin()) as f32;
            }
            // hats on 8ths
            for h in 0..2 {
                let hs = start + (h as f64 * beat / 2.0) as usize;
                for k in 0..(sr as usize / 25).min(n.saturating_sub(hs)) {
                    let t = k as f32 / sr as f32;
                    l[hs + k] += 0.08 * (-t * 120.0).exp() * noise();
                }
            }
        }
    }
    let r = l.clone();
    (vec![l, r], beats)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SR: u32 = 22_050;

    fn music(bpm: f64, bars: usize) -> (Vec<Vec<f32>>, Vec<i64>, Analysis) {
        let (m, truth) = test_music(SR, bpm, bars, 7);
        let refs: Vec<&[f32]> = m.iter().map(Vec::as_slice).collect();
        let a = analyze(&refs, SR).expect("analysis");
        (m, truth, a)
    }

    #[test]
    fn finds_tempo_and_beats() {
        for (bpm, sr) in [(100.0, SR), (120.0, SR), (128.0, SR), (120.0, 48_000), (90.0, 44_100)] {
            let (m, truth) = test_music(sr, bpm, 16, 7);
            let refs: Vec<&[f32]> = m.iter().map(Vec::as_slice).collect();
            let a = analyze(&refs, sr).expect("analysis");
            assert!((a.bpm - bpm).abs() < 1.0, "bpm {} vs {bpm}", a.bpm);
            // every detected beat (plus the lead) is within 10 ms of a true beat; at most 2 true beats missed
            let tol = (0.010 * sr as f64) as i64;
            let mut worst = 0;
            for b in a.beats.iter().map(|b| b + beat_lead(sr)) {
                let d = truth.iter().map(|t| (t - b).abs()).min().unwrap();
                if d > tol {
                    eprintln!("beat {b} off by {d} (first true {}, last true {}, len {})", truth[0], truth[truth.len() - 1], a.len);
                }
                worst = worst.max(d);
            }
            assert!(worst <= tol, "worst beat error {} samples ({bpm} BPM)", worst);
            assert!(a.beats.len() + 2 >= truth.len(), "{} beats of {}", a.beats.len(), truth.len());
            eprintln!(
                "{bpm} BPM at {sr} Hz: detected {:.2}, {} beats, worst error {:.1} ms",
                a.bpm,
                a.beats.len(),
                worst as f64 * 1000.0 / sr as f64
            );
        }
    }

    #[test]
    fn similarity_prefers_same_section() {
        let (_, _, a) = music(120.0, 24);
        // bar 0 (A section, C chord) is closer to bar 4 (A, C) than to bar 8 (B, Dm)
        let first = |bar: usize| a.beats.iter().position(|&b| b >= (bar as f64 * 4.0 * a.period) as i64 - (a.period / 4.0) as i64).unwrap();
        let (i, ja, jb) = (first(1), first(5), first(9));
        assert!(a.jump_score(i, ja) > a.jump_score(i, jb), "{} vs {}", a.jump_score(i, ja), a.jump_score(i, jb));
    }

    #[test]
    fn plans_hit_targets_at_beat_boundaries() {
        let (_, _, a) = music(120.0, 24); // 48 s
        let beat = a.period as i64;
        for secs in [20.0, 30.0, 40.0, 47.0, 60.0, 75.0, 100.0] {
            for segments in [0.0, 50.0, 100.0] {
                for variations in [0.0, 50.0, 100.0] {
                    let target = (secs * SR as f64) as i64;
                    let p = plan(&a, target, Params { segments, variations }).expect("plan");
                    let err = (p.len() - target).abs();
                    assert!(err <= beat, "{secs} s seg {segments} var {variations}: error {err} > beat {beat}");
                    assert_eq!(p.pieces[0].src, 0, "starts at the intro");
                    let lastp = p.pieces.last().unwrap();
                    assert_eq!(lastp.src + lastp.len, a.len, "ends at the outro");
                    for (out_end, in_start) in p.cuts() {
                        assert!(a.beats.contains(&out_end), "cut out at {out_end} is not a beat");
                        assert!(a.beats.contains(&in_start), "cut in at {in_start} is not a beat");
                    }
                    for pc in &p.pieces {
                        assert!(pc.len >= (MIN_PIECE_BEATS as f64 * a.period) as i64 - 2, "piece too short: {pc:?}");
                    }
                    if segments == 50.0 && variations == 50.0 {
                        eprintln!("{secs} s: {} pieces, error {:.1} ms", p.pieces.len(), err as f64 * 1000.0 / SR as f64);
                    }
                }
            }
        }
    }

    #[test]
    fn deterministic_and_parameters_matter() {
        let (_, _, a) = music(120.0, 24);
        let (_, _, a2) = music(120.0, 24);
        assert_eq!(a, a2);
        let t = 30 * SR as i64;
        let p = plan(&a, t, Params::default()).unwrap();
        assert_eq!(p, plan(&a2, t, Params::default()).unwrap());
        let few = plan(&a, t, Params { segments: 0.0, variations: 50.0 }).unwrap();
        let many = plan(&a, t, Params { segments: 100.0, variations: 50.0 }).unwrap();
        assert!(few.pieces.len() < many.pieces.len(), "{} vs {}", few.pieces.len(), many.pieces.len());
        // identity when the target is the source length
        assert_eq!(plan(&a, a.len, Params::default()).unwrap().pieces.len(), 1);
        assert_eq!(plan(&a, SR as i64, Params::default()), Err(RemixError::TargetTooShort));
    }

    #[test]
    fn silence_and_noise_have_no_beat() {
        let z = vec![0f32; SR as usize * 10];
        assert!(analyze(&[&z], SR).is_err());
        let tone: Vec<f32> = (0..SR as usize * 20).map(|i| (i as f32 * 0.05).sin() * 0.3).collect();
        assert!(analyze(&[&tone], SR).is_err());
        let mut x = 12345u32;
        let noise: Vec<f32> = (0..SR as usize * 20)
            .map(|_| {
                x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (x >> 8) as f32 / (1u32 << 24) as f32 - 0.5
            })
            .collect();
        assert!(analyze(&[&noise], SR).is_err());
    }

    /// A soft kick on every beat under a plucked note on every eighth and a held fifth: the pluck
    /// has more overtones than the kick, so the onsets halfway between two beats are the stronger.
    fn plucked_music(sr: u32, bpm: f64, seconds: usize) -> Vec<f32> {
        let tau = std::f64::consts::TAU;
        let beat = 60.0 / bpm;
        (0..sr as usize * seconds)
            .map(|i| {
                let t = i as f64 / sr as f64;
                let beats = t / beat;
                let root = [130.8128, 103.8262, 155.5635, 116.5409][(beats as usize / 4) % 4];
                let phase = beats.fract() * beat;
                let kick =
                    0.13 * (phase / 0.009).min(1.0) * (-phase * 17.0).exp() * (tau * (48.0 * phase + 2.4 * (1.0 - (-phase * 26.0).exp()))).sin();
                let half = (beats * 2.0).fract() * beat * 0.5;
                let note = root * [2.0, 3.0, 2.5, 3.0][(beats * 2.0) as usize % 4];
                let pluck = 0.047 * (half / 0.008).min(1.0) * (-half * 16.0).exp() * (tau * note * half).sin();
                let chord = (beats / 4.0).fract() * beat * 4.0;
                let held = (chord * 5.0).min(1.0) * ((4.0 * beat - chord) * 5.0).min(1.0);
                let pad = 0.033 * held * ((tau * root * t).sin() + 0.65 * (tau * root * 1.5 * t).sin());
                ((kick + pluck + pad) * (t * 70.0).min(1.0)) as f32
            })
            .collect()
    }

    /// The beat is where the kick is, not on the louder plucked notes between two kicks.
    #[test]
    fn beats_are_on_the_kick_and_not_on_the_notes_between() {
        for (bpm, sr) in [(120.0, SR), (120.0, 48_000), (90.0, SR), (100.0, 44_100), (130.0, SR)] {
            let music = plucked_music(sr, bpm, 12);
            let found = detect(&[&music], sr).expect("beats");
            assert!((found.bpm - bpm).abs() < 1.0, "{} for {bpm} BPM at {sr} Hz", found.bpm);
            let beat = sr as f64 * 60.0 / bpm;
            for &at in &found.beats {
                let off = (at as f64 / beat - (at as f64 / beat).round()).abs() * 60_000.0 / bpm;
                assert!(off <= 20.0, "a beat {off:.1} ms from the kick ({bpm} BPM at {sr} Hz)");
            }
            let kicks = 12.0 * bpm / 60.0;
            assert!(found.beats.len() as f64 >= kicks - 2.0, "{} of {kicks} beats", found.beats.len());
        }
    }

    /// `sound(seconds, sample, seconds of a beat)` for 16 s, faded in over the first hundredth.
    fn song(bpm: f64, sound: impl Fn(f64, usize, f64) -> f64) -> Vec<f32> {
        (0..SR as usize * 16)
            .map(|i| {
                let t = i as f64 / SR as f64;
                (0.9 * sound(t, i, 60.0 / bpm) * (t * 70.0).min(1.0)) as f32
            })
            .collect()
    }

    /// Seconds since the last of the events that come every `every` beats from beat `first` on.
    fn since(t: f64, beat: f64, first: f64, every: f64) -> f64 {
        ((t / beat - first) / every).rem_euclid(1.0) * beat * every
    }

    fn sine(hz: f64, t: f64) -> f64 {
        (std::f64::consts::TAU * hz * t).sin()
    }

    /// The first partials of a saw, those under `top` Hz.
    fn saw(hz: f64, t: f64, top: f64) -> f64 {
        (1u32..).map(f64::from).take_while(|k| k * hz < top).map(|k| sine(k * hz, t) / k).sum()
    }

    fn noise(i: usize) -> f64 {
        let mut x = (i as u32).wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        x ^= x >> 15;
        x = x.wrapping_mul(0x2c1b_3c6d);
        x ^= x >> 12;
        (x >> 8) as f64 / (1u32 << 24) as f64 * 2.0 - 1.0
    }

    fn snare(q: f64, i: usize) -> f64 {
        if q < 0.25 { (-q * 20.0).exp() * (0.65 * noise(i) + 0.35 * sine(190.0, q)) } else { 0.0 }
    }

    fn clap(q: f64, i: usize) -> f64 {
        if q < 0.2 { (-q * 25.0).exp() * noise(i) } else { 0.0 }
    }

    fn hat(q: f64, i: usize) -> f64 {
        if q < 0.1 { (-q * 90.0).exp() * (noise(i) - noise(i.wrapping_sub(1))) } else { 0.0 }
    }

    fn bass(q: f64, hz: f64) -> f64 {
        (q / 0.006).min(1.0) * (-q * 5.0).exp() * (sine(hz, q) + 0.3 * sine(2.0 * hz, q))
    }

    /// The root of the bar `t` is in.
    fn root(t: f64, beat: f64) -> f64 {
        [130.81, 103.83, 155.56, 116.54][(t / beat / 4.0) as usize % 4]
    }

    /// The tempo is `bpm` and every beat is on a multiple of it, from 0 on.
    fn on_the_beat(music: &[f32], bpm: f64, what: &str) {
        let found = detect(&[music], SR).unwrap_or_else(|error| panic!("{what} at {bpm} BPM: {error}"));
        assert!((found.bpm - bpm).abs() < 1.5, "{what}: {} for {bpm} BPM", found.bpm);
        let beat = SR as f64 * 60.0 / bpm;
        for &at in &found.beats {
            let off = (at as f64 / beat - (at as f64 / beat).round()).abs() * 60_000.0 / bpm;
            assert!(off <= 25.0, "{what} at {bpm} BPM: a beat {off:.1} ms off");
        }
        let beats = 16.0 * bpm / 60.0;
        assert!(found.beats.len() as f64 >= beats - 3.0, "{what}: {} of {beats} beats", found.beats.len());
    }

    /// A bass that plays between the beats of a clear drum does not move them, however deep it is.
    #[test]
    fn an_off_beat_bass_under_a_clear_drum_leaves_the_beats_on_the_drum() {
        for bpm in [84.0, 100.0, 120.0] {
            let sine_bass = song(bpm, |t, i, b| 0.12 * snare(since(t, b, 0.0, 1.0), i) + 0.12 * bass(since(t, b, 0.5, 1.0), root(t, b) / 2.0));
            on_the_beat(&sine_bass, bpm, "a snare over a sine bass");
            let claps = song(bpm, |t, i, b| 0.1 * clap(since(t, b, 0.0, 1.0), i) + 0.15 * bass(since(t, b, 0.5, 1.0), root(t, b) / 2.0));
            on_the_beat(&claps, bpm, "a clap over a louder bass");
            let saw_bass = song(bpm, |t, i, b| {
                let q = since(t, b, 0.5, 1.0);
                0.12 * snare(since(t, b, 0.0, 1.0), i) + 0.08 * (q / 0.004).min(1.0) * (-q * 5.0).exp() * saw(root(t, b) / 2.0, q, 2500.0)
            });
            on_the_beat(&saw_bass, bpm, "a snare over a saw bass");
        }
    }

    /// A few strong accents of a bass between the beats say nothing of the others.
    #[test]
    fn a_few_bass_accents_do_not_move_the_beats() {
        for bpm in [100.0, 120.0] {
            let music = song(bpm, |t, i, b| {
                let accent = [4, 11, 18, 25].contains(&((t / b) as usize)) && since(t, b, 0.5, 1.0) < 0.5 * b;
                let low = if accent { 0.5 * bass(since(t, b, 0.5, 1.0), 55.0) } else { 0.0 };
                0.1 * clap(since(t, b, 0.0, 1.0), i) + 0.02 * hat(since(t, b, 0.0, 0.5), i) + low
            });
            on_the_beat(&music, bpm, "claps with four accents of a bass");
        }
    }

    /// Without a kick or a bass the loudest onsets are the beats.
    #[test]
    fn percussion_without_a_kick_keeps_its_beats() {
        for bpm in [100.0, 120.0] {
            let claps = song(bpm, |t, i, b| 0.1 * clap(since(t, b, 0.0, 1.0), i) + 0.03 * hat(since(t, b, 0.0, 0.5), i));
            on_the_beat(&claps, bpm, "claps and hats");
            let back = song(bpm, |t, i, b| {
                0.1 * clap(since(t, b, 1.0, 2.0), i) + 0.05 * hat(since(t, b, 0.0, 1.0), i) + 0.02 * hat(since(t, b, 0.5, 1.0), i)
            });
            on_the_beat(&back, bpm, "claps on two and four");
        }
    }

    /// A kick, struck `q` seconds ago.
    fn kick(q: f64) -> f64 {
        (q / 0.004).min(1.0) * (-q * 14.0).exp() * (std::f64::consts::TAU * (52.0 * q + 3.2 * (1.0 - (-q * 30.0).exp()))).sin()
    }

    fn pluck(q: f64, hz: f64) -> f64 {
        (q / 0.008).min(1.0) * (-q * 16.0).exp() * sine(hz, q)
    }

    fn found(bpm: f64, sound: impl Fn(f64, usize, f64) -> f64) -> Beats {
        detect(&[&song(bpm, sound)], SR).unwrap_or_else(|error| panic!("{bpm} BPM: {error}"))
    }

    /// Drums on every beat and a run of sixteenths: a dotted eighth repeats in it about as evenly as the beat.
    fn run_of_sixteenths(t: f64, i: usize, b: f64) -> f64 {
        let (q, step) = (since(t, b, 0.0, 0.25), (t / b * 4.0) as usize);
        let chord = [[220.0, 261.63, 329.63], [174.61, 220.0, 261.63], [261.63, 329.63, 392.0], [196.0, 246.94, 293.66]][(t / b / 4.0) as usize % 4];
        let note = chord[step % 3] * if step % 8 >= 4 { 2.0 } else { 1.0 };
        let lead = (q / 0.003).min(1.0) * (-q * 18.0).exp() * (0.019 * sine(note, t).signum() + 0.018 * sine(note * 2.0, t));
        let beat = since(t, b, 0.0, 1.0);
        let low = 0.06 * (beat * 40.0).min(1.0) * (-beat * 3.0).exp() * sine(chord[0] / 2.0, t);
        0.16 * kick(beat) + 0.07 * snare(since(t, b, 1.0, 2.0), i) + low + lead + 0.015 * (-q * 90.0).exp() * noise(i)
    }

    /// Soft chords and a melody every two beats, a bass on every beat, a kick on one and three and a shaker
    /// between the beats.
    fn soft_keys(t: f64, _: usize, b: f64) -> f64 {
        let chord = [[349.23, 440.0, 523.25], [261.63, 329.63, 392.0], [293.66, 349.23, 440.0], [233.08, 293.66, 349.23]][(t / b / 4.0) as usize % 4];
        let two = since(t, b, 0.0, 2.0);
        let keys: f64 = chord.iter().map(|&hz| sine(hz, t) + 0.25 * sine(2.0 * hz, t) * (-two * 4.0).exp()).sum();
        let q = since(t, b, 0.0, 1.0);
        let fifth = if (t / b) as usize % 4 >= 2 { 1.5 } else { 1.0 };
        let melody = [523.25, 587.33, 698.46, 587.33, 523.25, 440.0, 523.25, 698.46][(t / b / 2.0) as usize % 8];
        0.016 * (two / 0.01).min(1.0) * (-two * 1.6).exp() * keys
            + 0.075 * (q / 0.01).min(1.0) * (-q * 2.2).exp() * sine(chord[0] / 4.0 * fifth, t)
            + 0.09 * kick(two)
            + 0.03 * (two / 0.006).min(1.0) * (-two * 2.5).exp() * sine(melody, t)
            + 0.009 * (-since(t, b, 0.5, 1.0) * 60.0).exp() * sine(6100.0, t) * sine(7900.0, t)
    }

    /// The tempo of a slow, a medium and a fast piece is its own, not that of its eighths or dotted notes.
    #[test]
    fn slow_and_fast_music_has_its_own_tempo() {
        for bpm in [80.0, 90.0, 100.0, 120.0, 150.0, 160.0, 170.0] {
            on_the_beat(&song(bpm, run_of_sixteenths), bpm, "a run of sixteenths");
        }
        for bpm in [80.0, 90.0, 100.0, 120.0] {
            on_the_beat(&song(bpm, soft_keys), bpm, "soft keys");
        }
        for bpm in [90.0, 100.0, 120.0, 150.0] {
            let rock = song(bpm, |t, i, b| {
                0.14 * kick(since(t, b, 0.0, 2.0))
                    + 0.1 * snare(since(t, b, 1.0, 2.0), i)
                    + 0.03 * hat(since(t, b, 0.0, 0.5), i)
                    + 0.08 * bass(since(t, b, 0.0, 0.5), root(t, b) / 2.0)
            });
            on_the_beat(&rock, bpm, "drums over eighths of a bass");
        }
    }

    /// Triplets repeat three times as often as the beat, and two of them at a tempo half as fast again.
    #[test]
    fn a_triplet_accompaniment_leaves_the_tempo_to_the_beat() {
        for bpm in [80.0, 90.0, 100.0, 120.0, 150.0, 160.0] {
            let triplets = song(bpm, |t, i, b| {
                let note = root(t, b) * [2.0, 2.5, 3.0][(t / b * 3.0) as usize % 3];
                0.14 * kick(since(t, b, 0.0, 1.0)) + 0.05 * snare(since(t, b, 1.0, 2.0), i) + 0.06 * pluck(since(t, b, 0.0, 1.0 / 3.0), note)
            });
            on_the_beat(&triplets, bpm, "triplets under drums");
        }
    }

    /// Every second beat of a fast piece is stronger, and two beats repeat a little better than one: the beat
    /// stays the faster of the two, as the ear counts it.
    #[test]
    fn strong_and_weak_beats_of_a_fast_piece_are_all_beats() {
        for bpm in [160.0, 166.0] {
            on_the_beat(&song(bpm, soft_keys), bpm, "soft keys");
        }
        for bpm in [151.0, 160.0] {
            let claps = |t: f64, i: usize, b: f64| {
                0.1 * clap(since(t, b, 1.0, 2.0), i) + 0.05 * hat(since(t, b, 0.0, 1.0), i) + 0.02 * hat(since(t, b, 0.5, 1.0), i)
            };
            on_the_beat(&song(bpm, claps), bpm, "claps on two and four");
        }
        let broken = song(148.0, |t, i, b| {
            let place = (t / b) % 4.0;
            let low = 0.05 * bass(since(t, b, 0.0, 4.0), root(t, b) / 2.0);
            let drum = 0.15 * kick((if place < 2.5 { place } else { place - 2.5 }) * b);
            drum + 0.12 * snare(since(t, b, 1.0, 2.0), i) + 0.03 * hat(since(t, b, 0.0, 0.5), i) + low
        });
        let broken = detect(&[&broken], SR).expect("beats");
        assert!((broken.bpm - 148.0).abs() < 1.5, "a broken beat: {} for 148 BPM", broken.bpm);
        for (weak, bpm) in [(0.5, 145.0), (0.5, 151.0), (0.5, 160.0), (0.5, 166.0), (0.3, 145.0), (0.3, 151.0), (0.3, 160.0)] {
            let level = |t: f64, b: f64| if ((t / b) as usize).is_multiple_of(2) { 1.0 } else { weak };
            let claps = song(bpm, |t, i, b| 0.15 * level(t, b) * clap(since(t, b, 0.0, 1.0), i));
            on_the_beat(&claps, bpm, &format!("claps, every second one {weak} as loud"));
            let kicks = song(bpm, |t, _, b| 0.2 * level(t, b) * kick(since(t, b, 0.0, 1.0)));
            on_the_beat(&kicks, bpm, &format!("kicks, every second one {weak} as loud"));
        }
    }

    /// The two scores of the envelope alone: equal peaks at every beat, whatever rises there in turn.
    #[test]
    fn a_pulse_gives_way_to_a_slower_one_only_when_that_is_clear() {
        let at = |frames: usize, every: usize| (0..frames).map(move |t| t % every == 0);
        let env: Vec<f32> = at(3000, 40).map(|on| if on { 1.0 } else { 0.0 }).collect();
        for weak in [0.5, 0.3, 0.1] {
            let rise: Vec<f32> = env.iter().enumerate().map(|(t, v)| if t % 80 == 0 { *v } else { weak * *v }).collect();
            let onsets = Onsets { env: env.clone(), rise, low: vec![0.0; 3000], n: 1024, hop: 256 };
            let (period, confidence) = tempo(&onsets, 100.0).expect("a pulse");
            assert!((period - 40.0).abs() < 0.5, "{period} frames for 40, every second rise {weak}");
            assert!(weak > 0.3 || confidence < 0.6, "{confidence}, every second rise {weak}");
        }
    }

    /// Every place counts once, whichever side of it the beat is on, and a beat may answer for two.
    #[test]
    fn places_near_a_beat_are_counted_once() {
        assert_eq!(near_a_beat(&[10, 20, 30, 41, 52], &[8, 12, 22, 33, 39, 60], 2), 3);
        assert_eq!(near_a_beat(&[10, 12], &[11], 1), 2);
        assert_eq!((near_a_beat(&[], &[1], 3), near_a_beat(&[1], &[], 3)), (0, 0));
        let every = |step: usize| (0..2000).step_by(step).collect::<Vec<_>>();
        let (places, beats) = (every(7), every(11));
        let one_by_one = places.iter().filter(|place| beats.iter().any(|&beat| usize::abs_diff(beat, **place) <= 2)).count();
        assert_eq!(near_a_beat(&places, &beats, 2), one_by_one);
    }

    /// Music of 75 BPM and of 150 may be the same sounds. Whichever is answered, not with confidence; a beat
    /// nobody would count otherwise has all of it.
    #[test]
    fn a_tempo_that_may_be_another_is_not_sure() {
        for bpm in [150.0, 160.0] {
            let unsure = found(bpm, soft_keys);
            assert!([1.0, 0.5].iter().any(|k| (unsure.bpm - bpm * k).abs() < 1.5), "{} for {bpm} BPM", unsure.bpm);
            assert!(unsure.confidence < 0.6, "{} for {bpm} BPM", unsure.confidence);
        }
        for bpm in [100.0, 110.0, 120.0] {
            let sure = found(bpm, run_of_sixteenths);
            assert!(sure.confidence > 0.75, "{} for {bpm} BPM", sure.confidence);
        }
    }

    /// Between the beats of a loud chord off the beat there are two others: the kick, and a pickup shortly
    /// before it that is louder than the kick in all but the lows.
    #[test]
    fn the_beats_move_to_the_kick_and_not_to_a_louder_note_near_it() {
        let stab = |q: f64, hz: f64| (q / 0.006).min(1.0) * (-q * 16.0).exp() * saw(hz, q, 2500.0);
        for bpm in [80.0, 90.0, 100.0, 120.0, 130.0] {
            let music = song(bpm, |t, _, b| {
                0.14 * kick(since(t, b, 0.0, 1.0))
                    + 0.05 * stab(since(t, b, 0.5, 1.0), root(t, b) * 3.0)
                    + 0.04 * stab(since(t, b, -0.2, 1.0), root(t, b) * 2.0)
                    + 0.025 * stab(since(t, b, 0.0, 1.0), root(t, b) * 2.0)
            });
            on_the_beat(&music, bpm, "a pickup before every kick");
        }
    }

    /// Quiet notes at a regular pace have a beat, also over a chord that is held and much louder.
    #[test]
    fn quiet_notes_over_a_held_chord_have_a_beat() {
        let notes = [440.0, 523.25, 659.25, 587.33];
        let chord = [220.0, 277.18, 329.63];
        for bpm in [100.0, 120.0] {
            for level in [0.05, 0.03, 0.02] {
                let sines = song(bpm, |t, _, b| {
                    let q = since(t, b, 0.0, 1.0);
                    let note = (q / 0.008).min(1.0) * (-q * 8.0).exp() * sine(notes[(t / b) as usize % 4], q);
                    chord.iter().map(|&hz| 0.1 * sine(hz, t)).sum::<f64>() + level * note
                });
                on_the_beat(&sines, bpm, &format!("notes of {level} over a triad"));
            }
            let organ = song(bpm, |t, _, b| {
                let q = since(t, b, 0.0, 1.0);
                let note = (q / 0.005).min(1.0) * (-q * 8.0).exp() * saw(notes[(t / b) as usize % 4], q, 6000.0);
                chord.iter().map(|&hz| 0.06 * saw(hz, t, hz * 6.5)).sum::<f64>() + 0.025 * note
            });
            on_the_beat(&organ, bpm, "notes over an organ");
        }
    }

    /// A tone or a chord that is held has no beat, whatever its ripple repeats at.
    #[test]
    fn a_steady_sound_has_no_beat() {
        let held = |hz: &[f64], sr: u32| -> Vec<f32> {
            (0..sr as usize * 8)
                .map(|i| hz.iter().map(|f| 0.1 * (std::f64::consts::TAU * f * i as f64 / sr as f64).sin()).sum::<f64>() as f32)
                .collect()
        };
        for sr in [SR, 48_000] {
            for hz in [&[30.0][..], &[60.0], &[100.0], &[220.0], &[440.0], &[1000.0], &[3000.0], &[220.0, 277.18, 329.63]] {
                assert_eq!(detect(&[&held(hz, sr)], sr), Err(RemixError::NoBeat), "{hz:?} Hz at {sr}");
            }
            for hz in [&[196.0, 233.08, 293.66][..], &[65.4, 98.0, 130.8, 164.8], &[130.8, 196.4], &[220.0, 233.08, 246.94, 261.63]] {
                assert_eq!(detect(&[&held(hz, sr)], sr), Err(RemixError::NoBeat), "a chord of {hz:?} Hz at {sr}");
            }
        }
    }

    /// The beating of four close tones swells and fades at a regular pace, and is no sound that starts.
    #[test]
    fn a_held_chord_that_swells_has_no_beat() {
        let held: Vec<f32> = (0..SR as usize * 8)
            .map(|i| {
                [220.0, 226.0, 232.0, 238.0].map(|f| 0.1 * (std::f64::consts::TAU * f * i as f64 / f64::from(SR)).sin()).iter().sum::<f64>() as f32
            })
            .collect();
        assert_eq!(detect(&[&held], SR), Err(RemixError::NoBeat));
    }

    /// A counting leader: a tone of 1 kHz for a 24th of a second at each second, cut off at both ends.
    #[test]
    fn a_beep_every_second_has_a_beat() {
        for (sr, long) in [(48_000, 1.0 / 24.0), (SR, 1.0 / 24.0), (48_000, 0.1)] {
            let beeps: Vec<f32> = (0..sr as usize * 30)
                .map(|i| i as f64 / sr as f64)
                .map(|t| if t.fract() < long { 0.1 * (std::f64::consts::TAU * 1000.0 * t).sin() as f32 } else { 0.0 })
                .collect();
            let found = detect(&[&beeps], sr).unwrap_or_else(|e| panic!("{long} s at {sr}: {e}"));
            assert!((found.bpm - 60.0).abs() < 0.5, "{long} s at {sr}: {} BPM", found.bpm);
            assert!(found.beats.len() >= 28, "{long} s at {sr}: {:?}", found.beats);
            for beat in found.beats {
                let second = beat as f64 / f64::from(sr);
                assert!((second - second.round()).abs() < 0.015, "{long} s at {sr}: a beat at {second} s");
            }
            assert!(analyze(&[&beeps], sr).is_ok(), "{long} s at {sr}");
        }
    }

    /// One of the beeps held longer keeps its place among the others.
    #[test]
    fn a_longer_beep_leaves_the_beats_where_they_are() {
        let sr = 48_000;
        let long = |second: f64| if second == 3.0 { 0.35 } else { 1.0 / 24.0 };
        let beeps: Vec<f32> = (0..sr as usize * 30)
            .map(|i| i as f64 / sr as f64)
            .map(|t| if t.fract() < long(t.floor()) { 0.1 * (std::f64::consts::TAU * 1000.0 * t).sin() as f32 } else { 0.0 })
            .collect();
        for beat in detect(&[&beeps], sr).unwrap().beats {
            let second = beat as f64 / f64::from(sr);
            assert!((second - second.round()).abs() < 0.015, "a beat at {second} s");
        }
    }

    /// A sample rate of 0 is no sound: no beat, and an envelope all the same.
    #[test]
    fn a_sample_rate_of_zero_has_no_beat() {
        let (music, _) = test_music(SR, 120.0, 8, 7);
        let channels: Vec<&[f32]> = music.iter().map(Vec::as_slice).collect();
        assert_eq!(detect(&channels, 0), Err(RemixError::NoBeat));
        assert_eq!(analyze(&channels, 0), Err(RemixError::NoBeat));
        let (env, n, hop) = onset_envelope(channels[0], 0);
        assert_eq!((n, hop), (256, 64));
        assert_eq!(env.len(), (channels[0].len() - n) / hop + 1);
        assert!(env.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn render_crossfades_without_clicks_and_ignores_block_size() {
        let (m, _, a) = music(120.0, 24);
        let p = plan(&a, 30 * SR as i64, Params::default()).unwrap();
        let mut read = |s: i64, n: usize| -> Vec<Vec<f32>> {
            m.iter().map(|c| (0..n as i64).map(|k| c.get((s + k).max(0) as usize).copied().unwrap_or(0.0)).collect()).collect()
        };
        let whole = render(&p, 0, p.len() as usize, 2, &mut read);
        // block-size independence
        let mut cut = vec![Vec::new(), Vec::new()];
        let mut pos = 0i64;
        let mut step = 1usize;
        while pos < p.len() {
            let n = step.min((p.len() - pos) as usize);
            let b = render(&p, pos, n, 2, &mut read);
            for c in 0..2 {
                cut[c].extend_from_slice(&b[c]);
            }
            pos += n as i64;
            step = step * 7 % 4093 + 1;
        }
        assert_eq!(whole, cut);
        // outside crossfades the output equals the source pieces exactly
        let mut d = 0i64;
        for pc in &p.pieces {
            for k in (p.xfade..pc.len - p.xfade).step_by(97) {
                assert_eq!(whole[0][(d + k) as usize], m[0][(pc.src + k) as usize]);
            }
            d += pc.len;
        }
        // no clicks: the largest sample-to-sample step at a joint is no larger than in the music
        let max_step = |x: &[f32]| x.windows(2).map(|w| (w[1] - w[0]).abs()).fold(0f32, f32::max);
        let music_step = max_step(&m[0]);
        for j in p.joints() {
            let s = (j - p.xfade) as usize;
            let e = (j + p.xfade) as usize;
            assert!(max_step(&whole[0][s..e]) <= music_step * 1.05, "click at joint {j}");
        }
        // equal-power gains: in the fade, gain² of both sides sums to 1
        let plan2 = Plan { pieces: vec![Piece { src: 0, len: 100 }, Piece { src: 0, len: 100 }], xfade: 20 };
        let mut ones = |_s: i64, n: usize| vec![vec![1.0f32; n]];
        let mut first = |s: i64, n: usize| vec![(0..n as i64).map(|k| if s + k < 100 + 10 && s + k >= 0 { 1.0 } else { 0.0 }).collect()];
        let _ = render(&plan2, 0, 200, 1, &mut ones);
        let g = render(&Plan { pieces: vec![Piece { src: 0, len: 100 }, Piece { src: 1000, len: 100 }], xfade: 20 }, 85, 30, 1, &mut first);
        for (i, v) in g[0].iter().enumerate() {
            let o = 85 + i as i64;
            if (90..110).contains(&o) {
                let u = (o - 90) as f64 + 0.5;
                let exp = (u / 20.0 * std::f64::consts::FRAC_PI_2).cos() as f32;
                assert!((v - exp).abs() < 1e-6);
            }
        }
    }

    #[test]
    fn text_roundtrip() {
        let p = Plan { pieces: vec![Piece { src: 0, len: 10 }, Piece { src: 50, len: 7 }], xfade: 3 };
        assert_eq!(Plan::from_text(&p.to_text()), Some(p));
        assert_eq!(Plan::from_text("x"), None);
    }
}
