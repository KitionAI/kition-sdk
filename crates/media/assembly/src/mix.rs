//! Place decoded sources on a sample clock, then finish the bus once.
use super::{Invalid, Levels, Master, Result, Write, master, rate};
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MixPlan {
    pub duration: f64,
    pub cues: Vec<AudioCue>,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct AudioCue {
    pub file: String,
    pub at: f64,
    pub offset: f64,
    pub duration: Option<f64>,
    pub rate: Option<f64>,
    pub gain: Option<f64>,
    pub fade_in: f64,
    pub fade_out: f64,
    pub dips: Vec<[f64; 3]>,
    pub envelope: Vec<[f64; 2]>,
}

impl AudioCue {
    fn valid(&self, window: bool) -> bool {
        !self.file.is_empty()
            && self.at.is_finite()
            && (window || self.at >= 0.)
            && [self.offset, self.fade_in, self.fade_out].into_iter().all(|v| v.is_finite() && v >= 0.)
            && self.duration.is_none_or(|d| d.is_finite() && d > 0.)
            && self.gain.is_none_or(f64::is_finite)
            && (1. / 32. ..=32.).contains(&self.rate.unwrap_or(1.))
            && self.dips.iter().all(|d| d.iter().all(|v| v.is_finite()) && d[1] > 0.)
            && self.envelope.iter().flatten().all(|v| v.is_finite())
            && self.envelope.windows(2).all(|p| p[0][0] < p[1][0])
    }

    fn level(&self, t: f64, duration: f64, next: &mut usize) -> f64 {
        let mut gain = self.gain.unwrap_or(1.);
        for &[centre, width, depth] in &self.dips {
            gain -= depth * (-((t - centre) / width).powi(2)).exp();
        }
        let points = &self.envelope;
        while *next < points.len() && points[*next][0] <= t {
            *next += 1;
        }
        if !points.is_empty() {
            gain *= if *next == 0 {
                points[0][1]
            } else if *next == points.len() {
                points[*next - 1][1]
            } else {
                let [a, lo] = points[*next - 1];
                let [b, hi] = points[*next];
                lo + (hi - lo) * (t - a) / (b - a)
            };
        }
        if self.fade_in > 0. {
            gain *= (t / self.fade_in).min(1.);
        }
        if self.fade_out > 0. {
            gain *= ((duration - t) / self.fade_out).min(1.);
        }
        gain
    }
}

/// The host resolves source names into interleaved PCM at the bus rate and channel count.
/// Times are in seconds. Offsets refer to source time and curves refer to local output time.
pub fn mix(plan: MixPlan, load: impl FnMut(&str, u32, usize) -> Result<Vec<f32>>, out: impl Write, cfg: Master) -> Result<Levels> {
    render(plan, load, out, cfg, false)
}

/// In an excerpt, a recording may already be playing at frame zero. Advance
/// both the source and its gain curves by the same number of output samples.
pub(super) fn render(
    plan: MixPlan,
    mut load: impl FnMut(&str, u32, usize) -> Result<Vec<f32>>,
    out: impl Write,
    cfg: Master,
    window: bool,
) -> Result<Levels> {
    let hz = f64::from(cfg.sample_rate);
    let channels = cfg.channels;
    let frames = |v: f64| (v * hz).round_ties_even() as usize;
    let len = frames(plan.duration);
    if !(1..=2).contains(&channels) || !(8000..=192000).contains(&cfg.sample_rate) || len == 0 || len > rate::MAX_SAMPLES / channels {
        return Err(Invalid("mix needs a positive duration up to 256 MiB of PCM"));
    }
    let mut uses = HashMap::<&str, usize>::new();
    for cue in &plan.cues {
        if !cue.valid(window) || frames(cue.at) >= len {
            return Err(Invalid("invalid cue time, gain or curve"));
        }
        *uses.entry(&cue.file).or_default() += 1;
    }
    let mut bus = vec![0f64; len * channels];
    let mut cache = HashMap::<&str, Vec<f32>>::new();
    let mut cached = 0;
    for cue in &plan.cues {
        let file = cue.file.as_str();
        let at = frames(cue.at);
        let lead = frames(-cue.at);
        // Round both endpoints on the same clock so adjacent cues share a boundary.
        let end = cue.duration.map_or(len, |d| frames(cue.at + d).min(len));
        let count = end.saturating_sub(at);
        let through = lead.checked_add(count).ok_or(Invalid("cue time overflow"))?;
        let remaining = uses.get_mut(file).ok_or(Invalid("missing cue"))?;
        *remaining -= 1;
        let pcm = if let Some(samples) = cache.remove(file) {
            cached -= samples.len();
            samples
        } else {
            load(file, cfg.sample_rate, channels)?
        };
        let offset = frames(cue.offset);
        if !pcm.len().is_multiple_of(channels) || offset >= pcm.len() / channels || count == 0 {
            return Err(Invalid("cue selects no complete audio frames"));
        }
        let source = &pcm[offset * channels..];
        let speed = cue.rate.unwrap_or(1.);
        let converted;
        let track = if speed == 1. {
            source
        } else {
            converted = rate::convert(source, channels, speed, through)?;
            &converted
        };
        let duration = through as f64 / hz;
        let level_duration = if window { cue.duration.unwrap_or(duration) } else { duration };
        let mut next = 0;
        for (i, samples) in track.chunks_exact(channels).skip(lead).take(count).enumerate() {
            let level = cue.level((lead + i) as f64 / hz, level_duration, &mut next);
            for ch in 0..channels {
                bus[(at + i) * channels + ch] += f64::from(samples[ch]) * level;
            }
        }
        if *remaining > 0 && cached + pcm.len() <= rate::MAX_SAMPLES {
            cached += pcm.len();
            cache.insert(file, pcm);
        }
    }
    master::finish(bus.into_iter().map(|v| v as f32).collect(), out, cfg)
}
