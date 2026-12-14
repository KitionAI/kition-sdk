//! Offline finishing for interleaved floating-point mixes. All channels share the
//! same splice points and limiter envelope to preserve the stereo image.
use super::*;
use kition_media_audio_dsp::LoudnessMeter;
use serde::Deserialize;

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Master {
    pub channels: usize,
    pub sample_rate: u32,
    pub bits: Option<u8>,
    pub highpass: Option<f64>,
    pub eq: Option<[f64; 3]>,
    #[serde(default)]
    pub compressor: bool,
    pub tempo: Option<f64>,
    pub target_lufs: Option<f64>,
    pub peak_dbtp: Option<f64>,
    pub limit: Option<f32>,
    pub attack_ms: Option<f32>,
    pub release_ms: Option<f32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Levels {
    pub frames: usize,
    pub integrated_lufs: f64,
    pub true_peak_dbtp: f64,
}

fn measure(data: &[f32], cfg: &Master) -> Levels {
    let mut meter = LoudnessMeter::new(cfg.sample_rate.into(), cfg.channels);
    meter.process_interleaved(data);
    Levels { frames: data.len() / cfg.channels, integrated_lufs: meter.integrated(), true_peak_dbtp: meter.true_peak_dbtp() }
}

// Waveform similarity overlap-add. Pick the splice by normalized correlation
// around the absolute source position so local alignment never accumulates drift.
fn stretch(x: Vec<f32>, n: usize, hz: usize, speed: f64) -> Vec<f32> {
    if speed == 1.0 {
        return x;
    }
    let len = x.len() / n;
    let target = ((len as f64 / speed).round() as usize).max(1);
    let hop = (hz / 50).min(len / 2).max(1);
    let mut y = vec![0.; target * n];
    let start = target.min(len).min(hop * 2) * n;
    y[..start].copy_from_slice(&x[..start]);
    for pos in (hop..target).step_by(hop) {
        let count = (target - pos).min(2 * hop).min(len);
        let overlap = hop.min(count);
        let expected = ((pos as f64 * speed).round() as usize).min(len - count);
        let low = expected.saturating_sub(hop / 2);
        let high = (expected + hop / 2).min(len - count);
        let score = |i: usize, step: usize| {
            let (mut dot, mut power) = (0.0f64, 1e-14f64);
            for j in (0..overlap).step_by(step) {
                for ch in 0..n {
                    let b = f64::from(x[(i + j) * n + ch]);
                    dot += f64::from(y[(pos + j) * n + ch]) * b;
                    power += b * b;
                }
            }
            dot / power.sqrt()
        };
        let stride = (hz / 12000).max(1);
        let best = (low..=high).step_by(stride).map(|i| (i, score(i, stride))).max_by(|a, b| a.1.total_cmp(&b.1)).map_or(expected, |p| p.0);
        let src = (best.saturating_sub(stride).max(low)..=(best + stride).min(high))
            .map(|i| (i, score(i, 1)))
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map_or(best, |p| p.0);
        for j in 0..count {
            let blend = ((j + 1) as f32 / overlap as f32).min(1.);
            for ch in 0..n {
                let v = &mut y[(pos + j) * n + ch];
                *v += blend * (x[(src + j) * n + ch] - *v);
            }
        }
    }
    y
}

fn limit(x: &mut [f32], n: usize, ceiling: f32, attack: f32, release: f32) {
    let mut envelope = Vec::with_capacity(x.len() / n);
    let mut gain = 1.0_f32;
    for frame in x.chunks_exact(n).rev() {
        let peak = frame.iter().map(|v| v.abs()).fold(ceiling, f32::max);
        gain = (gain + 1. / attack).min(ceiling / peak);
        envelope.push(gain);
    }
    gain = 1.;
    for (frame, max) in x.chunks_exact_mut(n).zip(envelope.into_iter().rev()) {
        gain = (gain + (1. - gain) / release).min(max);
        for v in frame {
            *v *= gain
        }
    }
}

fn tone(x: &mut [f32], cfg: &Master) -> Result<()> {
    use kition_media_audio_dsp::biquad::{Biquad, Coeffs, FilterType};
    use std::f64::consts::{FRAC_1_SQRT_2, LN_2, TAU};
    let hz = f64::from(cfg.sample_rate);
    let valid = |f: f64| (1. ..=hz * 0.49).contains(&f);
    let mut sections = Vec::new();
    if let Some(f) = cfg.highpass {
        if !valid(f) {
            return Err(Invalid("invalid highpass frequency"));
        }
        sections.push(Coeffs::design(FilterType::HighPass, hz, f, FRAC_1_SQRT_2, 0.));
    }
    if let Some([f, octaves, gain]) = cfg.eq {
        if !valid(f) || !(0.01..=8.).contains(&octaves) || !(-48. ..=48.).contains(&gain) {
            return Err(Invalid("invalid EQ frequency, width or gain"));
        }
        let w = TAU * f / hz;
        let q = 0.5 / (LN_2 * octaves * 0.5 * w / w.sin()).sinh();
        if q < 1e-3 {
            return Err(Invalid("EQ bandwidth is too wide for this frequency"));
        }
        sections.push(Coeffs::design(FilterType::Peaking, hz, f, q, gain));
    }
    for coeffs in sections {
        let mut filters = [Biquad::new(); 2];
        for frame in x.chunks_exact_mut(cfg.channels) {
            for (state, v) in filters.iter_mut().zip(frame) {
                *v = state.tick(&coeffs, f64::from(*v)) as f32;
            }
        }
    }
    if cfg.compressor {
        // A shared peak follower keeps the stereo image stable. Attack 10 ms, release 110 ms.
        let mut env = 0.;
        for frame in x.chunks_exact_mut(cfg.channels) {
            let peak = frame.iter().map(|v| f64::from(v.abs())).fold(0., f64::max);
            env += (peak - env) / (hz * if peak > env { 0.01 } else { 0.11 });
            let gain = (1.45 * (env / 0.1).max(1.).powf(-0.6)) as f32;
            for v in frame {
                *v *= gain;
            }
        }
    }
    Ok(())
}

pub fn master(input: impl Read, out: impl Write, cfg: Master) -> Result<Levels> {
    let n = cfg.channels;
    if !(1..=2).contains(&n) {
        return Err(Invalid("invalid channel count"));
    }
    let mut bytes = Vec::new();
    const MAX: u64 = rate::MAX_SAMPLES as u64 * 4;
    input.take(MAX + 1).read_to_end(&mut bytes)?;
    if bytes.is_empty() || bytes.len() as u64 > MAX || !bytes.len().is_multiple_of(n * 4) {
        return Err(Invalid("expected complete f32le frames up to 256 MiB"));
    }
    let x: Vec<_> = bytes.as_chunks::<4>().0.iter().copied().map(f32::from_le_bytes).collect();
    drop(bytes);
    finish(x, out, cfg)
}

pub(super) fn finish(x: Vec<f32>, mut out: impl Write, cfg: Master) -> Result<Levels> {
    let n = cfg.channels;
    let hz = cfg.sample_rate;
    let bits = cfg.bits.unwrap_or(24);
    let tempo = cfg.tempo.unwrap_or(1.);
    let limit_value = cfg.limit.unwrap_or(1.);
    let attack = cfg.attack_ms.unwrap_or(5.);
    let release = cfg.release_ms.unwrap_or(80.);
    if !(1..=2).contains(&n)
        || !(8000..=192000).contains(&hz)
        || !matches!(bits, 16 | 24)
        || !(0.5..=2.).contains(&tempo)
        || !(0.001..=1.).contains(&limit_value)
        || !(0.1..=100.).contains(&attack)
        || !(1.0..=5000.).contains(&release)
        || cfg.target_lufs.is_some_and(|t| !(-70.0..=0.).contains(&t))
        || cfg.peak_dbtp.is_some_and(|t| !(-60.0..=0.).contains(&t))
    {
        return Err(Invalid("invalid mastering parameters"));
    }
    if x.iter().any(|v| !v.is_finite() || v.abs() > 1024.) {
        return Err(Invalid("invalid PCM sample"));
    }
    let mut x = stretch(x, n, hz as usize, tempo);
    tone(&mut x, &cfg)?;
    if let Some(target) = cfg.target_lufs {
        let level = measure(&x, &cfg).integrated_lufs;
        if !level.is_finite() || level < -70. {
            return Err(Invalid("cannot normalize a silent or ungated recording"));
        }
        let gain = 10f64.powf((target - level) / 20.) as f32;
        for sample in &mut x {
            *sample *= gain;
        }
    }
    let ceiling = cfg.peak_dbtp.map_or(limit_value, |p| limit_value.min(10f64.powf(p / 20.) as f32));
    limit(&mut x, n, ceiling, attack * hz as f32 / 1000., release * hz as f32 / 1000.);
    if let Some(peak) = cfg.peak_dbtp {
        let over = measure(&x, &cfg).true_peak_dbtp - peak;
        if over > 0. {
            let gain = 10f64.powf((-over - 0.001) / 20.) as f32;
            for v in &mut x {
                *v *= gain;
            }
        }
    }
    let width = u32::from(bits / 8);
    let len = width * x.len() as u32;
    let pad = len % 2;
    let stride = width * n as u32;
    out.write_all(b"RIFF")?;
    out.write_all(&(36 + len + pad).to_le_bytes())?;
    out.write_all(b"WAVEfmt \x10\0\0\0\x01\0")?;
    out.write_all(&(n as u16).to_le_bytes())?;
    out.write_all(&hz.to_le_bytes())?;
    out.write_all(&(hz * stride).to_le_bytes())?;
    out.write_all(&(stride as u16).to_le_bytes())?;
    out.write_all(&u16::from(bits).to_le_bytes())?;
    out.write_all(b"data")?;
    out.write_all(&len.to_le_bytes())?;
    let scale = 1i32 << (bits - 1);
    for v in &mut x {
        let q = ((*v * scale as f32).round() as i32).clamp(-scale, scale - 1);
        out.write_all(&q.to_le_bytes()[..width as usize])?;
        *v = q as f32 / scale as f32;
    }
    if pad != 0 {
        out.write_all(&[0])?;
    }
    out.flush()?;
    Ok(measure(&x, &cfg))
}
