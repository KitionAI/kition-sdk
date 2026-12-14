//! Offline rate conversion. A symmetric Kaiser-windowed sinc suppresses aliases
//! during downsampling. Absolute source positions avoid accumulating timing error.
use super::{Invalid, Result};
use std::f64::consts::PI;

fn i0(x: f64) -> f64 {
    let mut term = 1.;
    let mut sum = term;
    for k in 1..=16 {
        term *= (x / (2 * k) as f64).powi(2);
        sum += term;
    }
    sum
}

/// Maximum number of interleaved f32 values per offline mix or recording.
pub const MAX_SAMPLES: usize = 64 * 1024 * 1024;

/// Interleaved mono or stereo. Step is the number of input frames per output frame.
pub(super) fn convert(src: &[f32], channels: usize, step: f64, limit: usize) -> Result<Vec<f32>> {
    convert_samples(src, channels, step, limit, |x| x as f32)
}

pub(super) fn convert_samples<T: Copy + Into<f64>>(src: &[T], channels: usize, step: f64, limit: usize, sample: impl Fn(f64) -> T) -> Result<Vec<T>> {
    if !(1..=2).contains(&channels) || !(1. / 32. ..=32.).contains(&step) || !src.len().is_multiple_of(channels) {
        return Err(Invalid("invalid audio conversion"));
    }
    let frames = src.len() / channels;
    let duration = frames as f64 / step;
    let rounded = duration.round();
    let count = if (duration - rounded).abs() <= f64::EPSILON * duration * 2. { rounded } else { duration.ceil() };
    let count = (count as usize).min(limit);
    if count > MAX_SAMPLES / channels {
        return Err(Invalid("converted recording exceeds 256 MiB"));
    }
    if step == 1. {
        return Ok(src[..count * channels].to_vec());
    }
    let width = step.max(1.);
    let half = (10. * width).ceil() as isize;
    let phases = (1..=1024)
        .find(|&n| {
            let p = step * n as f64;
            (p - p.round()).abs() < 1e-9
        })
        .unwrap_or(1024);
    let mut filters = Vec::with_capacity(phases);
    for phase in 0..phases {
        let frac = phase as f64 / phases as f64;
        let mut taps = Vec::with_capacity((2 * half) as usize);
        for j in 1 - half..=half {
            let x = (j as f64 - frac) / width;
            let sinc = if x == 0. { 1. } else { (PI * x).sin() / (PI * x) };
            let window = if x.abs() < 10. { i0(5. * (1. - (x / 10.).powi(2)).sqrt()) } else { 0. };
            taps.push(window * sinc);
        }
        filters.push(taps);
    }
    let norm = phases as f64 / filters.iter().flatten().sum::<f64>();
    for coefficient in filters.iter_mut().flatten() {
        *coefficient *= norm;
    }
    let mut result = Vec::with_capacity(count * channels);
    for i in 0..count {
        let pos = (i as f64 * step * phases as f64).round() as u64;
        let centre = (pos / phases as u64) as isize;
        let taps = &filters[(pos % phases as u64) as usize];
        let start = centre + 1 - half;
        let mut value = [0.; 2];
        for (j, tap) in taps.iter().enumerate() {
            let k = (start + j as isize) as usize;
            if k < frames {
                for c in 0..channels {
                    value[c] += *tap * src[k * channels + c].into();
                }
            }
        }
        result.extend(value[..channels].iter().map(|v| sample(*v)));
    }
    Ok(result)
}
