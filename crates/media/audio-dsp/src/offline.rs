//! Offline processing for interleaved recordings and analysis signals.
use crate::{
    design::{self, Band, Family},
    fft::Fft64,
};
use std::collections::{BTreeSet, VecDeque};
use std::f64::consts::TAU;

/// Cascade with independent filter memory per channel. Reject invalid
/// frequencies instead of silently shifting a requested cutoff.
pub fn butterworth(x: &mut [f64], channels: usize, rate: u32, order: usize, band: Band, hz: &[f64]) -> bool {
    let pair = matches!(band, Band::BandPass | Band::BandStop);
    if channels == 0
        || !x.len().is_multiple_of(channels)
        || !(1..=design::MAX_ORDER).contains(&order)
        || hz.len() != if pair { 2 } else { 1 }
        || hz.iter().any(|&f| !(1.0..=rate as f64 * 0.49).contains(&f))
        || pair && hz[1] < hz[0] * 1.001
    {
        return false;
    }
    let proto = design::prototype(Family::Butterworth, order, 0., 0.);
    let sections = design::realize(&proto, band, hz[0], hz[hz.len() - 1], rate as f64);
    for c in sections.as_slice() {
        for channel in 0..channels {
            let (mut a, mut b) = (0., 0.);
            for s in x.iter_mut().skip(channel).step_by(channels) {
                let y = c.b0 * *s + a;
                a = c.b1 * *s - c.a1 * y + b;
                b = c.b2 * *s - c.a2 * y;
                *s = y;
            }
        }
    }
    true
}

/// Full linear convolution. Pack two real transforms in one complex FFT.
/// Split long recordings into overlapping output blocks for short impulses.
pub fn convolve(x: &[f64], impulse: &[f64]) -> Vec<f64> {
    if impulse.is_empty() || x.is_empty() {
        return Vec::new();
    }
    let (x, h) = if x.len() >= impulse.len() { (x, impulse) } else { (impulse, x) };
    let mut out = vec![0.; x.len() + h.len() - 1];
    if h.len() <= 16 {
        for (i, &a) in x.iter().enumerate() {
            for (dst, &b) in out[i..].iter_mut().zip(h) {
                *dst += a * b;
            }
        }
        return out;
    }
    let n = out.len().min((h.len() * 4).max(4096)).next_power_of_two();
    let step = n + 1 - h.len();
    let fft = Fft64::new(n);
    let mut re = vec![0.; n];
    let mut im = vec![0.; n];
    for (index, block) in x.chunks(step).enumerate() {
        re[..block.len()].copy_from_slice(block);
        re[block.len()..].fill(0.);
        im[..h.len()].copy_from_slice(h);
        im[h.len()..].fill(0.);
        fft.forward(&mut re, &mut im);
        // X[k] = (Z[k] + conj Z[-k])/2, H[k] = (Z[k] - conj Z[-k])/(2i).
        for i in 0..=n / 2 {
            let j = (n - i) % n;
            let (a, b) = (re[i] + re[j], im[i] - im[j]);
            let (c, d) = (im[i] + im[j], re[j] - re[i]);
            let (real, imag) = ((a * c - b * d) * 0.25, (a * d + b * c) * 0.25);
            re[i] = real;
            re[j] = real;
            im[i] = imag;
            im[j] = -imag;
        }
        fft.inverse(&mut re, &mut im);
        for (dst, &s) in out[index * step..].iter_mut().zip(&re) {
            *dst += s / n as f64;
        }
    }
    out
}

/// Half-sample symmetric boundary extension, with even windows centred
/// between the sample and its predecessor.
pub fn window(x: &[f64], width: usize, maximum: bool) -> Vec<f64> {
    if x.is_empty() || width == 0 {
        return vec![];
    }
    let n = x.len();
    let value = |i: usize| {
        let j = (i + 2 * n - width / 2 % (2 * n)) % (2 * n);
        x[j.min(2 * n - 1 - j)]
    };
    let mut out = Vec::with_capacity(n);
    let mut q = VecDeque::new();
    let mut sum = 0.;
    for i in 0..n + width - 1 {
        let v = value(i);
        if maximum {
            if q.front().is_some_and(|&j| j + width <= i) {
                q.pop_front();
            }
            while q.back().is_some_and(|&j| value(j) <= v) {
                q.pop_back();
            }
            q.push_back(i);
            if i + 1 >= width {
                out.push(value(q[0]));
            }
        } else {
            if i >= width {
                sum -= value(i - width);
            }
            sum += v;
            if i + 1 >= width {
                out.push(sum / width as f64);
            }
        }
    }
    out
}

/// Peak centres after separation by height and rejection of shallow peaks.
pub fn peaks(x: &[f64], distance: usize, prominence: f64) -> Vec<usize> {
    let mut candidates = vec![];
    let mut i = 1;
    while i + 1 < x.len() {
        if x[i - 1] < x[i] {
            let start = i;
            while i + 1 < x.len() && x[i + 1] == x[i] {
                i += 1;
            }
            if i + 1 < x.len() && x[i] > x[i + 1] {
                candidates.push((start + i) / 2);
            }
        }
        i += 1;
    }
    candidates.sort_by(|&a, &b| x[b].total_cmp(&x[a]).then(b.cmp(&a)));
    let mut kept = BTreeSet::new();
    for i in candidates {
        if kept.range(i.saturating_sub(distance.saturating_sub(1))..i.saturating_add(distance)).next().is_none() {
            kept.insert(i);
        }
    }
    kept.into_iter()
        .filter(|&i| {
            let deep = |v: &f64| *v <= x[i] - prominence;
            x[..i].iter().rev().take_while(|&&v| v <= x[i]).any(deep) && x[i + 1..].iter().take_while(|&&v| v <= x[i]).any(deep)
        })
        .collect()
}

/// Zero-padded, centred short-time RMS. The last frame centre may be
/// exactly at the end of the signal.
pub fn rms(x: &[f64], frame: usize, hop: usize) -> Vec<f64> {
    if frame == 0 || hop == 0 {
        return vec![];
    }
    (0..=x.len())
        .step_by(hop)
        .map(|center| {
            let start = center.saturating_sub(frame / 2);
            let end = (center + frame - frame / 2).min(x.len());
            (x[start..end].iter().map(|s| s * s).sum::<f64>() / frame as f64).sqrt()
        })
        .collect()
}

/// Magnitude-weighted centre of each Hann-windowed spectrum, in Hz.
pub fn centroid(x: &[f64], rate: u32, frame: usize, hop: usize) -> Vec<f64> {
    if !frame.is_power_of_two() || frame < 2 || hop == 0 {
        return vec![];
    }
    let plan = Fft64::new(frame);
    let mut re = vec![0.; frame];
    let mut im = vec![0.; frame];
    let taper: Vec<_> = (0..frame).map(|i| 0.5 - 0.5 * (TAU * i as f64 / frame as f64).cos()).collect();
    (0..=x.len())
        .step_by(hop)
        .map(|center| {
            for i in 0..frame {
                re[i] = taper[i] * x.get((center + i).wrapping_sub(frame / 2)).copied().unwrap_or_default();
            }
            im.fill(0.);
            plan.forward(&mut re, &mut im);
            let (mut total, mut weighted) = (0., 0.);
            for i in 0..=frame / 2 {
                let magnitude = re[i].hypot(im[i]);
                total += magnitude;
                weighted += magnitude * i as f64;
            }
            if total > 0. { weighted * rate as f64 / (total * frame as f64) } else { 0. }
        })
        .collect()
}

/// Probability mass of a YIN trough at each pitch. Integrate the threshold
/// over a Beta(2,18) prior. At a given threshold prefer earlier minima,
/// since multiples of a true period are also valid autocorrelation peaks.
fn candidates(buf: &[f64], range: std::ops::RangeInclusive<usize>, reference: f64, bins: usize) -> Vec<(f64, f64)> {
    let (first, last) = (*range.start(), *range.end());
    let mut obs = vec![(0., 0.); bins];
    if buf.iter().map(|s| s * s).sum::<f64>() < 1e-12 * buf.len() as f64 {
        return obs;
    }
    let mut cmnd = vec![1.; last + 2];
    let mut mismatch = vec![0.; last + 2];
    let mut sum = 0.;
    // Extend the delayed signal by zero to keep the comparison window
    // constant. A shorter overlap would favour large lags (subharmonics).
    let mut tail_energy = 0.;
    for lag in 1..=last + 1 {
        tail_energy += buf[buf.len() - lag].powi(2);
        let (a, b) = (&buf[..buf.len() - lag], &buf[lag..]);
        let mut total = [0.; 4];
        let (a4, ar) = a.as_chunks::<4>();
        let (b4, br) = b.as_chunks::<4>();
        for (x, y) in a4.iter().zip(b4) {
            for i in 0..4 {
                total[i] += (x[i] - y[i]).powi(2);
            }
        }
        let d = tail_energy + total.iter().sum::<f64>() + ar.iter().zip(br).map(|(x, y)| (x - y).powi(2)).sum::<f64>();
        mismatch[lag] = (d - tail_energy) / (buf.len() - lag) as f64;
        sum += d;
        if sum > 0. {
            cmnd[lag] = d * lag as f64 / sum;
        }
    }
    let troughs: Vec<_> = range.filter(|&k| (k == first || cmnd[k] <= cmnd[k - 1]) && (k == last || cmnd[k] < cmnd[k + 1])).collect();
    let Some(&deepest) = troughs.iter().min_by(|&&i, &&j| cmnd[i].total_cmp(&cmnd[j])) else {
        return obs;
    };
    let mut mass = vec![0.; cmnd.len()];
    let mut tail = 1.;
    for t in 1..=100 {
        let threshold = t as f64 / 100.;
        let remaining = (1. - threshold).powi(18) * (1. + 18. * threshold);
        let p = tail - remaining;
        tail = remaining;
        let peaks = troughs.iter().filter(|&&k| cmnd[k] < threshold);
        let count = peaks.clone().count();
        if count == 0 {
            mass[deepest] += 0.01 * p;
            continue;
        }
        let ratio = (-2f64).exp();
        let mut weight = p * (1. - ratio) / (1. - ratio.powi(count as i32));
        for &k in peaks {
            mass[k] += weight;
            weight *= ratio;
        }
    }
    for i in troughs {
        // Refine the chosen period on overlapping samples only. This
        // removes the boundary term from the frequency estimate.
        let j = ((i.saturating_sub(2)).max(first)..=(i + 2).min(last)).min_by(|&a, &b| mismatch[a].total_cmp(&mismatch[b])).unwrap_or(i);
        let curvature = mismatch[j - 1] + mismatch[j + 1] - 2. * mismatch[j];
        let offset =
            if curvature > 0. && j != first && j != last { (0.5 * (mismatch[j - 1] - mismatch[j + 1]) / curvature).clamp(-0.5, 0.5) } else { 0. };
        let period = j as f64 + offset;
        let slot = ((reference / period).log2() * 120.).round() as usize;
        if let Some(item) = obs.get_mut(slot)
            && mass[i] > item.0
        {
            *item = (mass[i], period);
        }
    }
    obs
}

/// Probabilistic YIN with joint voicing and pitch tracking. Each state
/// represents one tenth of a semitone, either voiced or unvoiced.
/// Retain the interpolated frequency within the selected bin.
pub fn pitch(x: &[f64], rate: u32, frame: usize, hop: usize, low: f64, high: f64) -> Vec<f64> {
    if !(64..=8192).contains(&frame) || hop == 0 || !(low > 0. && high > low && high <= rate as f64 * 0.5) {
        return vec![];
    }
    let min = (rate as f64 / high).floor() as usize;
    let max = (rate as f64 / low).ceil() as usize;
    if min < 2 || min >= max || max >= frame - 2 {
        return vec![];
    }
    let bins = 1 + (120. * (high / low).log2()).floor() as usize;
    let count = x.len() / hop + 1;
    if count > 8_000_000 / bins {
        return vec![];
    }
    // The per-frame step follows a 36 octave/s upper speed, tapered
    // towards the boundary of the transition band.
    let width = ((36. * 12. * hop as f64 / rate as f64).round() as usize * 5 + 1).min(bins);
    let weights: Vec<_> = (0..width).map(|i| (width - i) as f64).collect();
    let norm: Vec<_> = (0..bins)
        .map(|i| {
            let start = (i + 1).saturating_sub(width);
            let end = (i + width).min(bins);
            (start..end).map(|j| weights[i.abs_diff(j)]).sum::<f64>()
        })
        .collect();
    let transition: Vec<_> = weights.iter().map(|v| v.ln()).collect();
    let mut history = Vec::with_capacity(count * 2 * bins);
    let mut observed = Vec::with_capacity(count * bins);
    let mut score = vec![0.; 2 * bins];
    let mut next = score.clone();
    let mut buf = vec![0.; frame];
    for center in (0..=x.len()).step_by(hop) {
        for (i, v) in buf.iter_mut().enumerate() {
            *v = x.get((center + i).wrapping_sub(frame / 2)).copied().unwrap_or_default();
        }
        let obs = candidates(&buf, min..=max, rate as f64 / low, bins);
        let unvoiced = ((1. - obs.iter().map(|v| v.0).sum::<f64>()).max(0.) / bins as f64).ln();
        observed.extend(obs.iter().map(|v| if v.1 > 0. { rate as f64 / v.1 } else { 0. }));
        for (i, v) in score.iter_mut().enumerate() {
            *v -= norm[i % bins].ln();
        }
        for state in 0..2 * bins {
            let slot = state % bins;
            let likelihood = if state < bins { obs[slot].0.ln() } else { unvoiced };
            let mut best = f64::NEG_INFINITY;
            let mut parent = state;
            if center == 0 {
                best = 0.;
            } else if likelihood.is_finite() {
                for j in (slot + 1).saturating_sub(width)..(slot + width).min(bins) {
                    let a = j + (state / bins) * bins;
                    let b = if a < bins { a + bins } else { a - bins };
                    let stay = score[a] + 0.99f64.ln();
                    let switch = score[b] + 0.01f64.ln();
                    let cost = stay.max(switch) + transition[slot.abs_diff(j)];
                    if cost > best {
                        best = cost;
                        parent = if stay > switch { a } else { b };
                    }
                }
            }
            next[state] = best + likelihood;
            history.push(parent as u16);
        }
        std::mem::swap(&mut score, &mut next);
    }
    let mut state = (0..2 * bins).max_by(|&a, &b| score[a].total_cmp(&score[b])).unwrap_or_default();
    let mut out = vec![0.; count];
    for i in (0..count).rev() {
        if state < bins {
            out[i] = observed[i * bins + state].clamp(low, high);
        }
        state = usize::from(history[2 * bins * i + state]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unequal_blocks_and_asymmetric_kernel() {
        let mut x = vec![0.; 9011];
        x[0] = 1.;
        x[4020] = -2.;
        x[9010] = 0.5;
        let kernel: Vec<_> = (0..263).map(|i| (i as f64).sin()).collect();
        let mut expected = vec![0.; 9273];
        for i in [0, 4020, 9010] {
            for (j, k) in kernel.iter().enumerate() {
                expected[i + j] += x[i] * k;
            }
        }
        let actual = convolve(&x, &kernel);
        assert_eq!(actual.len(), expected.len());
        assert!(actual.iter().zip(expected).all(|(a, b)| (a - b).abs() < 1e-10));
    }
    #[test]
    fn channel_state_and_windows() {
        let mut v = [1., 0., 0., 0., 0., 0.];
        assert!(butterworth(&mut v, 2, 48000, 2, Band::LowPass, &[12000.]));
        assert!((v[0] - (1. - 0.5f64.sqrt())).abs() < 1e-10);
        assert_eq!([v[1], v[3], v[5]], [0.; 3]);
        assert!(!butterworth(&mut v, 2, 48000, 3, Band::BandPass, &[440., 100.]));
        assert_eq!(window(&[1., 3., 2.], 2, false), [1., 2., 2.5]);
        assert_eq!(window(&[1., 3., 2.], 3, true), [3.; 3]);
        assert_eq!(peaks(&[0., 1., 1., 0., 0.2, 0., 2., 0.], 2, 0.5), [1, 6]);
    }
    #[test]
    fn track_short_high_voice_through_silence() {
        let mut clip = vec![0.; 8192];
        for (i, x) in clip[2048..6144].iter_mut().enumerate() {
            *x = (TAU * 278. * i as f64 / 24000.).sin() * (std::f64::consts::PI * i as f64 / 4096.).sin();
        }
        let f = pitch(&clip, 24000, 1024, 256, 60., 300.);
        assert_eq!(f[0], 0.);
        assert!((f[16] - 278.).abs() < 1.);
        assert_eq!(f[32], 0.);
    }
    #[test]
    fn pitched_and_unvoiced() {
        let tone: Vec<_> = (0..4096).map(|i| (TAU * i as f64 / 128.).sin()).collect();
        let f = pitch(&tone, 24000, 1024, 256, 60., 300.);
        assert!((f[6] - 187.5).abs() < 0.1);
        assert_eq!(pitch(&[0.; 2048], 24000, 1024, 256, 60., 300.), [0.; 9]);
        assert!((centroid(&tone, 24000, 2048, 512)[4] - 187.5).abs() < 1e-7);
        assert!((rms(&tone, 2048, 512)[4] - 0.5f64.sqrt()).abs() < 1e-10);
    }
}
