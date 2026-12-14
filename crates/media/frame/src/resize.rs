//! Resize interleaved premultiplied RGBA and constrain display luma.
use rayon::prelude::*;

/// Separable triangle filter, widening the support when shrinking.
pub fn rgba_f32(src: &[f32], [sw, sh]: [usize; 2], [w, h]: [usize; 2]) -> Option<Vec<f32>> {
    if [sw, sh, w, h].contains(&0) || sw.checked_mul(sh)?.checked_mul(4)? != src.len() {
        return None;
    }
    w.checked_mul(sh.max(h))?.checked_mul(16).filter(|&x| x <= isize::MAX as usize)?;
    if sw == w {
        return Some(resample_axis(src, sw, sh, h, false));
    }
    let tmp = resample_axis(src, sw, sh, w, true);
    Some(if sh == h { tmp } else { resample_axis(&tmp, w, sh, h, false) })
}

fn weights(n_src: usize, n_dst: usize) -> Vec<(usize, Vec<f32>)> {
    let scale = n_src as f32 / n_dst as f32;
    let support = scale.max(1.0);
    (0..n_dst)
        .map(|i| {
            let c = (i as f32 + 0.5) * scale - 0.5;
            let lo = ((c - support).ceil() as i64).max(0) as usize;
            let hi = ((c + support).floor() as i64).min(n_src as i64 - 1).max(lo as i64) as usize;
            let mut ws: Vec<f32> = (lo..=hi).map(|j| (1.0 - (j as f32 - c).abs() / support).max(0.0)).collect();
            let sum: f32 = ws.iter().sum();
            if sum > 0.0 {
                ws.iter_mut().for_each(|w| *w /= sum);
            } else {
                ws.iter_mut().for_each(|w| *w = 0.0);
                if let Some(w) = ws.first_mut() {
                    *w = 1.0;
                }
            }
            (lo, ws)
        })
        .collect()
}

fn resample_axis(src: &[f32], sw: usize, sh: usize, n: usize, horizontal: bool) -> Vec<f32> {
    let (w, h) = if horizontal { (n, sh) } else { (sw, n) };
    if (horizontal && n == sw) || (!horizontal && n == sh) {
        return src.to_vec();
    }
    let ws = weights(if horizontal { sw } else { sh }, n);
    let mut out = vec![0.; w * h * 4];
    out.par_chunks_mut(w * 4).enumerate().for_each(|(y, row)| {
        for x in 0..w {
            let (lo, k) = if horizontal { &ws[x] } else { &ws[y] };
            let mut acc = [0f32; 4];
            for (j, wt) in k.iter().enumerate() {
                let (sx, sy) = if horizontal { (lo + j, y) } else { (x, lo + j) };
                let p = &src[(sy * sw + sx) * 4..][..4];
                for c in 0..4 {
                    acc[c] += p[c] * wt;
                }
            }
            row[x * 4..x * 4 + 4].copy_from_slice(&acc);
        }
    });
    out
}

/// Keep BT.709 luma of display-encoded RGBA8 inside [min, max], ratios of the video range: above
/// the ceiling the pixel is scaled down, below the floor it is lifted (hue kept), then channels are
/// clipped.
pub fn limit_rgba8(rgba: &mut [u8], min: f32, max: f32) {
    let (lo, hi) = (min.clamp(0.0, 1.0), max.clamp(0.0, 1.0));
    rgba.par_chunks_mut(4 * 1024).for_each(|chunk| {
        for p in chunk.as_chunks_mut::<4>().0 {
            let mut c = [p[0] as f32 / 255.0, p[1] as f32 / 255.0, p[2] as f32 / 255.0];
            limit_px(&mut c, lo, hi);
            for i in 0..3 {
                p[i] = (c[i] * 255.0).floor().clamp(0.0, 255.0) as u8;
            }
        }
    });
}

pub fn limit_f32(rgb: &mut [f32], min: f32, max: f32) {
    let (lo, hi) = (min.clamp(0.0, 1.0), max.clamp(0.0, 1.0));
    rgb.par_chunks_mut(3 * 1024).for_each(|chunk| {
        for p in chunk.as_chunks_mut::<3>().0 {
            let mut c = [p[0], p[1], p[2]];
            limit_px(&mut c, lo, hi);
            p.copy_from_slice(&c);
        }
    });
}

fn limit_px(c: &mut [f32; 3], lo: f32, hi: f32) {
    let y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    if y > hi && y > 0.0 {
        let k = hi / y;
        c.iter_mut().for_each(|v| *v *= k);
    } else if y < lo {
        let d = lo - y;
        c.iter_mut().for_each(|v| *v += d);
    }
    c.iter_mut().for_each(|v| *v = v.clamp(0.0, hi.max(lo)));
}
