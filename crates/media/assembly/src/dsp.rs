//! Batch processing of little-endian interleaved f64 samples.
//! Analysis vectors use the same precision as the input.
use super::{Invalid, MAX_SAMPLES, Result, rate};
use kition_media_audio_dsp::{design::Band, offline, remix};
use kition_media_source::pcm::{self, AudioFormat};
use serde::Deserialize;
use std::io::{Read, Write};

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Dsp {
    Filter { sample_rate: u32, channels: usize, kind: String, order: usize, frequency: Vec<f64> },
    Convolve { kernel: usize },
    Correlate { kernel: usize, valid: bool },
    Resample { channels: usize, frames: usize },
    Rate { channels: usize, sample_rate: u32, target_rate: u32 },
    Window { width: usize, maximum: bool },
    Peaks { distance: usize, prominence: f64 },
    Rms { frame: usize, hop: usize },
    Centroid { sample_rate: u32, frame: usize, hop: usize },
    Pitch { sample_rate: u32, frame: usize, hop: usize, low: f64, high: f64 },
    ActiveRms { frame: usize, hop: usize, gate_db: f64 },
    Bounds { threshold_db: f64 },
    ShortenPauses { threshold: f64, minimum: usize, keep: usize },
    Trim { frame: usize, hop: usize, top_db: f64 },
    Beats { sample_rate: u32 },
    Onsets { sample_rate: u32 },
}

fn read(input: impl Read) -> Result<Vec<f64>> {
    const LIMIT: u64 = MAX_SAMPLES as u64 * 8;
    let mut raw = Vec::new();
    input.take(LIMIT + 1).read_to_end(&mut raw)?;
    if raw.len() as u64 > LIMIT || !raw.len().is_multiple_of(8) || raw.is_empty() {
        return Err(Invalid("expected complete f64le samples within the processing limit"));
    }
    let x: Vec<_> = raw.as_chunks::<8>().0.iter().copied().map(f64::from_le_bytes).collect();
    if x.iter().any(|v| !v.is_finite() || v.abs() > f32::MAX as f64) {
        return Err(Invalid("invalid PCM sample"));
    }
    Ok(x)
}

fn rate(hz: u32) -> Result<u32> {
    if !(8000..=192000).contains(&hz) {
        return Err(Invalid("invalid sample rate"));
    }
    Ok(hz)
}

fn window(frame: usize, hop: usize) -> Result<()> {
    if !(64..=8192).contains(&frame) || !frame.is_power_of_two() || !(frame / 32..=frame).contains(&hop) {
        return Err(Invalid("invalid analysis window or hop"));
    }
    Ok(())
}

/// Process a single buffer. In convolution and correlation the last `kernel`
/// samples are the second signal. Beat times, onset times and pitch use seconds
/// and Hz respectively. Trim bounds and peak positions are sample indices.
pub fn process_signal(input: impl Read, mut out: impl Write, op: Dsp) -> Result<usize> {
    let mut x = read(input)?;
    let values = match op {
        Dsp::Filter { sample_rate, channels, kind, order, frequency } => {
            let band = match kind.as_str() {
                "lowpass" => Band::LowPass,
                "highpass" => Band::HighPass,
                "bandpass" => Band::BandPass,
                "bandstop" => Band::BandStop,
                _ => return Err(Invalid("invalid filter response")),
            };
            if !(1..=2).contains(&channels) || !offline::butterworth(&mut x, channels, rate(sample_rate)?, order, band, &frequency) {
                return Err(Invalid("invalid channel layout, filter order or cutoff"));
            }
            x
        }
        Dsp::Convolve { kernel } | Dsp::Correlate { kernel, .. } => {
            if kernel == 0 || kernel >= x.len() || kernel.min(x.len() - kernel) > 8 * 1024 * 1024 {
                return Err(Invalid("invalid or oversized kernel"));
            }
            let split = x.len() - kernel;
            let (signal, h) = x.split_at_mut(split);
            if matches!(op, Dsp::Correlate { .. }) {
                h.reverse();
            }
            let mut y = offline::convolve(signal, h);
            if matches!(op, Dsp::Correlate { valid: true, .. }) {
                let offset = signal.len().min(h.len()) - 1;
                y.truncate(y.len() - offset);
                y.drain(..offset);
            }
            y
        }
        Dsp::Resample { channels, frames } => {
            kition_media_audio_dsp::periodic::resample(&x, channels, frames).ok_or(Invalid("invalid periodic clip or target length"))?
        }
        Dsp::Rate { channels, sample_rate, target_rate } => {
            let step = f64::from(rate(sample_rate)?) / f64::from(rate(target_rate)?);
            rate::convert_samples(&x, channels, step, usize::MAX, |v| v)?
        }
        Dsp::Window { width, maximum } => {
            if !(1..=1_000_000).contains(&width) {
                return Err(Invalid("invalid smoothing window"));
            }
            offline::window(&x, width, maximum)
        }
        Dsp::Peaks { distance, prominence } => {
            if distance == 0 || prominence < 0. {
                return Err(Invalid("invalid peak distance or prominence"));
            }
            offline::peaks(&x, distance, prominence).into_iter().map(|i| i as f64).collect()
        }
        Dsp::Rms { frame, hop } => {
            window(frame, hop)?;
            offline::rms(&x, frame, hop)
        }
        Dsp::Centroid { sample_rate, frame, hop } => {
            window(frame, hop)?;
            offline::centroid(&x, rate(sample_rate)?, frame, hop)
        }
        Dsp::Pitch { sample_rate, frame, hop, low, high } => {
            window(frame, hop)?;
            let sr = rate(sample_rate)?;
            if !(low > 0. && high > low && high <= sr as f64 / 2. && (sr as f64 / low).ceil() < (frame - 2) as f64) {
                return Err(Invalid("invalid pitch range or window"));
            }
            let f = offline::pitch(&x, sr, frame, hop, low, high);
            if f.is_empty() {
                return Err(Invalid("pitch range too narrow or recording too long"));
            }
            f
        }
        Dsp::ActiveRms { frame, hop, gate_db } => {
            window(frame, hop)?;
            if gate_db > 0. {
                return Err(Invalid("gate must be at or below the loudest frame"));
            }
            // Unpadded, left-aligned windows. Exclude the partial trailing window.
            let squares: Vec<f64> = (0..x.len().saturating_sub(frame).max(1))
                .step_by(hop)
                .map(|i| {
                    let block = &x[i..(i + frame).min(x.len())];
                    block.iter().map(|v| v * v).sum::<f64>() / block.len() as f64 + 1e-12
                })
                .collect();
            let gate = squares.iter().copied().fold(0., f64::max) * 10f64.powf(gate_db / 10.);
            let (sum, n) = squares.into_iter().filter(|v| *v >= gate).fold((0., 0usize), |(sum, n), v| (sum + v, n + 1));
            vec![10. * (sum / n as f64).log10()]
        }
        Dsp::Bounds { threshold_db } => {
            let threshold = 10f64.powf(threshold_db / 20.);
            let active = |s: &f64| s.abs() > threshold;
            vec![x.iter().position(active).unwrap_or_default() as f64, x.iter().rposition(active).map_or(0, |i| i + 1) as f64]
        }
        Dsp::ShortenPauses { threshold, minimum, keep } => {
            if threshold <= 0. || minimum == 0 || keep > minimum {
                return Err(Invalid("invalid pause duration or amplitude"));
            }
            let mut end = 0;
            let mut start = 0;
            while start < x.len() {
                if x[start].abs() >= threshold {
                    x[end] = x[start];
                    end += 1;
                    start += 1;
                    continue;
                }
                let first = start;
                while start < x.len() && x[start].abs() < threshold {
                    start += 1;
                }
                let length = if start - first >= minimum { keep } else { start - first };
                x.copy_within(first..first + length, end);
                end += length;
            }
            x.truncate(end);
            x
        }
        Dsp::Trim { frame, hop, top_db } => {
            window(frame, hop)?;
            if top_db < 0. {
                return Err(Invalid("negative trim threshold"));
            }
            let rms = offline::rms(&x, frame, hop);
            let threshold = rms.iter().copied().fold(1e-5, f64::max) * 10f64.powf(-top_db / 20.);
            let active = |v: &f64| v.max(1e-5) > threshold;
            let first = rms.iter().position(active).unwrap_or_default();
            let end = rms.iter().rposition(active).map_or(0, |i| i + 1);
            vec![(first * hop) as f64, (end * hop).min(x.len()) as f64]
        }
        Dsp::Beats { sample_rate } | Dsp::Onsets { sample_rate } => {
            let hz = rate(sample_rate)?;
            if x.len() > 16 * 1024 * 1024 {
                return Err(Invalid("rhythm analysis exceeds input limit"));
            }
            let src: Vec<_> = x.into_iter().map(|s| s as f32).collect();
            if matches!(op, Dsp::Beats { .. }) {
                if let Ok(b) = remix::detect(&[&src], hz) {
                    std::iter::once(b.bpm).chain(b.beats.into_iter().map(|i| i as f64 / hz as f64)).collect()
                } else {
                    vec![0.]
                }
            } else {
                let (env, n, hop) = remix::onset_envelope(&src, hz);
                env.into_iter().enumerate().flat_map(|(i, e)| [(i * hop + n - 3 * hop / 4) as f64 / hz as f64, e as f64]).collect()
            }
        }
    };
    if values.iter().any(|s| !s.is_finite()) {
        return Err(Invalid("non-finite result"));
    }
    for v in &values {
        out.write_all(&v.to_le_bytes())?;
    }
    out.flush()?;
    Ok(values.len())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Wave {
    pub channels: u16,
    pub sample_rate: u32,
    pub bits: u16,
}

/// Store a working recording without mastering, clipping float headroom,
/// applying a limiter or changing the length. Signed PCM uses full-scale
/// normalised input. Float output preserves values outside the unit interval.
pub fn wave(input: impl Read, mut out: impl Write, config: Wave) -> Result<usize> {
    let Wave { channels, sample_rate, bits } = config;
    rate(sample_rate)?;
    let x = read(input)?;
    if !(1..=2).contains(&channels) || !x.len().is_multiple_of(channels as usize) {
        return Err(Invalid("invalid channel layout"));
    }
    let fmt = match bits {
        16 => AudioFormat::S16,
        24 => AudioFormat::S24,
        32 => AudioFormat::F32,
        _ => return Err(Invalid("expected 16/24-bit PCM or 32-bit float")),
    };
    let frames = x.len() / channels as usize;
    let mut pcm = Vec::with_capacity(x.len() * fmt.bytes() as usize);
    for v in x {
        if bits == 32 {
            pcm.extend((v as f32).to_le_bytes());
        } else {
            // Quantise once to signed Q31, then retain the high bits. A
            // saturating cast handles both full-scale endpoints.
            let q = ((v * 2147483648.0).round_ties_even() as i32) >> (32 - bits);
            pcm.extend_from_slice(&q.to_le_bytes()[..fmt.bytes() as usize]);
        }
    }
    out.write_all(&pcm::file_bytes(&pcm, channels, sample_rate, fmt, false, true))?;
    out.flush()?;
    Ok(frames)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserve_pcm_boundaries_and_partial_low_bits() {
        let input = [-2., -1., -0.5, -2f64.powi(-34), 0., 0.5, 1.];
        let raw: Vec<_> = input.into_iter().flat_map(f64::to_le_bytes).collect();
        for bits in [16, 24] {
            let mut out = Vec::new();
            let count = wave(&raw[..], &mut out, Wave { channels: 1, sample_rate: 44100, bits }).expect("wave");
            assert_eq!(count, 7);
            let width = bits as usize / 8;
            for (i, high) in [128, 128, 192, 0, 0, 64, 127].into_iter().enumerate() {
                assert_eq!(out[44 + (i + 1) * width - 1], high);
            }
            assert!(out[44 + 3 * width..44 + 4 * width].iter().all(|b| *b == 0));
        }
    }
}

#[cfg(test)]
mod speech_tests {
    use super::*;
    fn run(x: &[f64], op: Dsp) -> Vec<f64> {
        let input: Vec<_> = x.iter().flat_map(|v| v.to_le_bytes()).collect();
        let mut out = Vec::new();
        process_signal(&input[..], &mut out, op).expect("process signal");
        out.as_chunks::<8>().0.iter().copied().map(f64::from_le_bytes).collect()
    }
    #[test]
    fn preserve_short_pauses_and_voice_bounds() {
        let x = [0., 0., 1., 0., 0., 0., 0., -0.25, 0.];
        assert_eq!(run(&x, Dsp::Bounds { threshold_db: -40. }), [2., 8.]);
        assert_eq!(run(&x, Dsp::ShortenPauses { threshold: 0.01, minimum: 4, keep: 1 }), [0., 0., 1., 0., -0.25, 0.]);
        let active = run(&[0.5; 1000], Dsp::ActiveRms { frame: 128, hop: 64, gate_db: -30. });
        assert!((active[0] - 20. * 0.5f64.log10()).abs() < 1e-8);
    }
    #[test]
    fn fractional_sample_duration_rounds_up() {
        let out = run(&[0.; 5], Dsp::Rate { channels: 1, sample_rate: 24000, target_rate: 32000 });
        assert_eq!(out, [0.; 7]);
    }
}
