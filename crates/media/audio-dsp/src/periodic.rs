//! Fourier-domain resizing for periodic notes and loops. The stereo
//! channels travel as the real and imaginary parts of a single signal.
use crate::fft::Fft64;
use std::f64::consts::PI;

fn rotate(a: f64, b: f64, re: f64, im: f64) -> (f64, f64) {
    (a * re - b * im, b * re + a * im)
}

/// Unnormalised DFT of an arbitrary length. Turn the cross-term in
/// 2jk = j² + k² - (j-k)² into a convolution with a quadratic chirp.
fn transform(re: &mut [f64], im: &mut [f64], inverse: bool) {
    let n = re.len();
    if n < 2 {
        return;
    }
    if n.is_power_of_two() {
        let plan = Fft64::new(n);
        if inverse {
            plan.inverse(re, im)
        } else {
            plan.forward(re, im)
        }
        return;
    }
    let size = (2 * n - 1).next_power_of_two();
    let fft = Fft64::new(size);
    let (mut a, mut b) = (vec![0.; size], vec![0.; size]);
    let (mut c, mut d) = (vec![0.; size], vec![0.; size]);
    let factor = if inverse { PI } else { -PI } / n as f64;
    for k in 0..n {
        let phase = (k as u64 * k as u64) % (2 * n as u64);
        let (sin, cos) = (factor * phase as f64).sin_cos();
        (a[k], b[k]) = rotate(re[k], im[k], cos, sin);
        (re[k], im[k]) = (cos, sin);
        c[k] = cos;
        d[k] = -sin;
        if k > 0 {
            c[size - k] = cos;
            d[size - k] = -sin;
        }
    }
    fft.forward(&mut a, &mut b);
    fft.forward(&mut c, &mut d);
    for k in 0..size {
        (a[k], b[k]) = rotate(a[k], b[k], c[k], d[k]);
    }
    fft.inverse(&mut a, &mut b);
    for k in 0..n {
        (re[k], im[k]) = rotate(a[k] / size as f64, b[k] / size as f64, re[k], im[k]);
    }
}

/// Resize a periodic mono or stereo clip to exactly `frames` frames.
pub fn resample(x: &[f64], channels: usize, frames: usize) -> Option<Vec<f64>> {
    if !(1..=2).contains(&channels) || !x.len().is_multiple_of(channels) {
        return None;
    }
    let n = x.len() / channels;
    if n.min(frames) == 0 || n.max(frames) > 4_194_304 {
        return None;
    }
    if n == frames {
        return Some(x.to_vec());
    }
    let mut re = Vec::with_capacity(n);
    let mut im = Vec::with_capacity(n);
    for p in x.chunks_exact(channels) {
        re.push(p[0]);
        im.push(p.get(1).copied().unwrap_or_default());
    }
    transform(&mut re, &mut im, false);
    for part in [&mut re, &mut im] {
        let keep = n.min(frames);
        let mid = keep / 2;
        let mut dst = vec![0.; frames];
        dst[..=mid].copy_from_slice(&part[..=mid]);
        let neg = (keep - 1) / 2;
        dst[frames - neg..].copy_from_slice(&part[n - neg..]);
        // A lone Nyquist bin represents two frequencies. Splitting or
        // merging them keeps the signal amplitude across parity changes.
        if keep.is_multiple_of(2) {
            if n < frames {
                dst[mid] *= 0.5;
                dst[frames - mid] = dst[mid];
            } else {
                dst[mid] += part[n - mid];
            }
        }
        *part = dst;
    }
    transform(&mut re, &mut im, true);
    let mut out = Vec::with_capacity(frames * channels);
    for (a, b) in re.into_iter().zip(im) {
        out.push(a / n as f64);
        if channels == 2 {
            out.push(b / n as f64);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserve_nyquist_stereo_and_prime_lengths() {
        for n in [2, 5, 6, 8, 13, 59] {
            let x: Vec<_> = (0..n).flat_map(|i| [if i % 2 == 0 { 1. } else { -1. }, i as f64 / n as f64]).collect();
            for m in [64, 91] {
                let up = resample(&x, 2, m).expect("up");
                assert_eq!(up.len(), 2 * m);
                let down = resample(&up, 2, n).expect("down");
                assert!(down.iter().zip(&x).all(|(a, b)| (a - b).abs() < 1e-10));
            }
        }
        let flat = resample(&[2.; 7], 1, 3).expect("DC");
        assert!(flat.iter().all(|x| (x - 2.).abs() < 1e-10));
    }
}
