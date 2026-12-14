//! Limited-range Y′CbCr planes for video encoders. RGB inputs are display encoded.
//! For 4:2:0 each odd edge uses just the pixels present in the last block.
//! Invalid input yields empty 4:2:0 planes or leaves fixed-size 4:2:2 buffers untouched.
use rayon::prelude::*;

fn valid_422(w: usize, h: usize, cw: usize, input: usize, stride: usize, y: usize, u: usize, v: usize) -> bool {
    w > 0 && h > 0 && w.checked_mul(h).and_then(|n| n.checked_mul(stride)).is_some_and(|n| input >= n) && y >= w * h && u >= cw * h && v >= cw * h
}
/// BT.709 limited-range 4:2:0 planes at `bits` (8 or 10) from RGBA8 (2×2 chroma average;
/// alpha ignored). Chroma planes are `ceil(w/2)` × `ceil(h/2)`.
fn rgba420<T: Copy + Send + Default>(
    rgba: &[u8],
    w: usize,
    h: usize,
    bits: u8,
    y: &mut Vec<T>,
    u: &mut Vec<T>,
    v: &mut Vec<T>,
    code: impl Fn(f32) -> T + Sync,
) {
    if w == 0 || h == 0 || !(8..=16).contains(&bits) || w.checked_mul(h).and_then(|n| n.checked_mul(4)) != Some(rgba.len()) {
        y.clear();
        u.clear();
        v.clear();
        return;
    }
    let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
    let scale = (1u32 << (bits - 8)) as f32;
    let (lo, hi) = (scale, 254.0 * scale + (scale - 1.0));
    y.resize(w * h, T::default());
    u.resize(cw * ch, T::default());
    v.resize(cw * ch, T::default());
    let quantize = |x: f32| code(x.round().clamp(lo, hi));
    y.par_chunks_mut(w * 2).zip(u.par_chunks_mut(cw).zip(v.par_chunks_mut(cw))).enumerate().for_each(|(cy, (yr, (ur, vr)))| {
        let rows = yr.len() / w;
        let mut acc = vec![(0f32, 0f32, 0f32); cw];
        for dy in 0..rows {
            let src = &rgba[(cy * 2 + dy) * w * 4..][..w * 4];
            for x in 0..w {
                let (r, g, b) = (src[x * 4] as f32 / 255.0, src[x * 4 + 1] as f32 / 255.0, src[x * 4 + 2] as f32 / 255.0);
                let l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                yr[dy * w + x] = quantize((16.0 + 219.0 * l) * scale);
                let a = &mut acc[x / 2];
                a.0 += (b - l) / 1.8556;
                a.1 += (r - l) / 1.5748;
                a.2 += 1.0;
            }
        }
        for (cx, a) in acc.iter().enumerate() {
            ur[cx] = quantize((128.0 + 224.0 * a.0 / a.2) * scale);
            vr[cx] = quantize((128.0 + 224.0 * a.1 / a.2) * scale);
        }
    });
}

/// BT.709 from straight RGBA, ignoring alpha.
pub fn rgba_to_yuv420_8(rgba: &[u8], w: usize, h: usize, y: &mut Vec<u8>, u: &mut Vec<u8>, v: &mut Vec<u8>) {
    rgba420(rgba, w, h, 8, y, u, v, |x| x as u8)
}

/// BT.709 from straight RGBA to low-aligned samples.
pub fn rgba_to_yuv420_bits(rgba: &[u8], w: usize, h: usize, bits: u8, y: &mut Vec<u16>, u: &mut Vec<u16>, v: &mut Vec<u16>) {
    rgba420(rgba, w, h, bits, y, u, v, |x| x as u16)
}

/// BT.709 limited-range 10-bit 4:2:2 (horizontal chroma average) or 4:4:4 from RGBA8.
pub fn rgba_to_yuv_10(rgba: &[u8], w: usize, h: usize, full_chroma: bool, y: &mut [u16], cb: &mut [u16], cr: &mut [u16]) {
    let cw = if full_chroma { w } else { w.div_ceil(2) };
    if !valid_422(w, h, cw, rgba.len(), 4, y.len(), cb.len(), cr.len()) {
        return;
    }
    y[..w * h].par_chunks_mut(w).zip(cb[..cw * h].par_chunks_mut(cw).zip(cr[..cw * h].par_chunks_mut(cw))).enumerate().for_each(
        |(row, (yr, (cbr, crr)))| {
            let src = &rgba[row * w * 4..(row + 1) * w * 4];
            let mut us = vec![0f32; w];
            let mut vs = vec![0f32; w];
            for x in 0..w {
                let (r, g, b) = (src[x * 4] as f32 / 255.0, src[x * 4 + 1] as f32 / 255.0, src[x * 4 + 2] as f32 / 255.0);
                let l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                yr[x] = (64.0 + 876.0 * l).round().clamp(4.0, 1019.0) as u16;
                us[x] = (b - l) / 1.8556;
                vs[x] = (r - l) / 1.5748;
            }
            for cx in 0..cw {
                let (u, v) = if full_chroma {
                    (us[cx], vs[cx])
                } else {
                    let (a, b2) = (cx * 2, (cx * 2 + 1).min(w - 1));
                    ((us[a] + us[b2]) * 0.5, (vs[a] + vs[b2]) * 0.5)
                };
                cbr[cx] = (512.0 + 896.0 * u).round().clamp(4.0, 1019.0) as u16;
                crr[cx] = (512.0 + 896.0 * v).round().clamp(4.0, 1019.0) as u16;
            }
        },
    );
}

/// BT.709 4:2:2 with horizontal chroma averaging.
pub fn rgba_to_yuv422_10(rgba: &[u8], w: usize, h: usize, y: &mut [u16], u: &mut [u16], v: &mut [u16]) {
    rgba_to_yuv_10(rgba, w, h, false, y, u, v)
}

/// Limited-range 10-bit 4:2:2 from encoded R'G'B' floats with matrix (Kr, Kb).
#[allow(clippy::too_many_arguments)]
pub fn rgbf_to_yuv422_10(rgb: &[f32], w: usize, h: usize, kr: f32, kb: f32, y: &mut [u16], cb: &mut [u16], cr: &mut [u16]) {
    let cw = w.div_ceil(2);
    debug_assert!(rgb.len() >= w * h * 3 && y.len() >= w * h);
    if !valid_422(w, h, cw, rgb.len(), 3, y.len(), cb.len(), cr.len()) {
        return;
    }
    let kg = 1.0 - kr - kb;
    let (sb, sr) = (2.0 * (1.0 - kb), 2.0 * (1.0 - kr));
    y[..w * h].par_chunks_mut(w).zip(cb[..cw * h].par_chunks_mut(cw).zip(cr[..cw * h].par_chunks_mut(cw))).enumerate().for_each(
        |(row, (yr, (cbr, crr)))| {
            let src = &rgb[row * w * 3..(row + 1) * w * 3];
            let mut us = vec![0f32; w];
            let mut vs = vec![0f32; w];
            for x in 0..w {
                let (r, g, b) = (src[x * 3], src[x * 3 + 1], src[x * 3 + 2]);
                let yy = kr * r + kg * g + kb * b;
                yr[x] = (64.0 + 876.0 * yy).round().clamp(4.0, 1019.0) as u16;
                us[x] = (b - yy) / sb;
                vs[x] = (r - yy) / sr;
            }
            for cx in 0..cw {
                let a = cx * 2;
                let b2 = (a + 1).min(w - 1);
                cbr[cx] = (512.0 + 896.0 * (us[a] + us[b2]) * 0.5).round().clamp(4.0, 1019.0) as u16;
                crr[cx] = (512.0 + 896.0 * (vs[a] + vs[b2]) * 0.5).round().clamp(4.0, 1019.0) as u16;
            }
        },
    );
}

/// Limited-range 8-bit 4:2:0 from encoded R'G'B' floats with matrix (Kr, Kb).
#[allow(clippy::too_many_arguments)]
pub fn rgbf_to_yuv420_8(rgb: &[f32], w: usize, h: usize, kr: f32, kb: f32, y: &mut Vec<u8>, u: &mut Vec<u8>, v: &mut Vec<u8>) {
    if w == 0 || h == 0 || w.checked_mul(h).and_then(|n| n.checked_mul(3)) != Some(rgb.len()) {
        y.clear();
        u.clear();
        v.clear();
        return;
    }
    let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
    let kg = 1.0 - kr - kb;
    let (sb, sr) = (2.0 * (1.0 - kb), 2.0 * (1.0 - kr));
    y.resize(w * h, 0);
    u.resize(cw * ch, 0);
    v.resize(cw * ch, 0);
    y.par_chunks_mut(w * 2).zip(u.par_chunks_mut(cw).zip(v.par_chunks_mut(cw))).enumerate().for_each(|(cy, (yr, (ur, vr)))| {
        let rows = yr.len() / w;
        let mut us = vec![0f32; cw];
        let mut vs = vec![0f32; cw];
        let mut cnt = vec![0f32; cw];
        for dy in 0..rows {
            let row = cy * 2 + dy;
            let src = &rgb[row * w * 3..(row + 1) * w * 3];
            for x in 0..w {
                let (r, g, b) = (src[x * 3], src[x * 3 + 1], src[x * 3 + 2]);
                let yy = kr * r + kg * g + kb * b;
                yr[dy * w + x] = (16.0 + 219.0 * yy).round().clamp(1.0, 254.0) as u8;
                us[x / 2] += (b - yy) / sb;
                vs[x / 2] += (r - yy) / sr;
                cnt[x / 2] += 1.0;
            }
        }
        for cx in 0..cw {
            ur[cx] = (128.0 + 224.0 * us[cx] / cnt[cx]).round().clamp(1.0, 254.0) as u8;
            vr[cx] = (128.0 + 224.0 * vs[cx] / cnt[cx]).round().clamp(1.0, 254.0) as u8;
        }
    });
}

/// Limited-range 10-bit 4:2:0 (code values 0..1023, not MSB-aligned) from encoded R'G'B' floats with
/// matrix (Kr, Kb): Y = 64 + 876·Y', C = 512 + 896·C, chroma averaged over each 2x2 block (one pixel
/// or pair at an odd edge). `rgb` is 3 floats per pixel; NaN counts as 0, infinities and
/// out-of-range values clamp to 0..1 first, and codes clamp to 4..1019 like [`rgbf_to_yuv422_10`]
/// (so black is 64, peak white 940 and the chroma of any colour stays within 64..960).
/// The planes are resized to `w * h` and `ceil(w / 2) * ceil(h / 2)`. A `rgb` slice of the wrong
/// length, a zero size or a size whose arithmetic overflows is an error.
#[allow(clippy::too_many_arguments)]
pub fn rgbf_to_yuv420_10(
    rgb: &[f32],
    w: usize,
    h: usize,
    kr: f32,
    kb: f32,
    y: &mut Vec<u16>,
    u: &mut Vec<u16>,
    v: &mut Vec<u16>,
) -> Result<(), String> {
    let bad = || format!("a {w}x{h} HDR picture needs w*h*3 floats, got {}", rgb.len());
    let px = w.checked_mul(h).ok_or_else(bad)?;
    if w == 0 || h == 0 || px.checked_mul(3) != Some(rgb.len()) {
        return Err(bad());
    }
    let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
    let kg = 1.0 - kr - kb;
    let (sb, sr) = (2.0 * (1.0 - kb), 2.0 * (1.0 - kr));
    y.clear();
    y.resize(px, 0);
    u.clear();
    u.resize(cw * ch, 0);
    v.clear();
    v.resize(cw * ch, 0);
    let unit = |x: f32| if x.is_nan() { 0.0 } else { x.clamp(0.0, 1.0) };
    let code = |x: f32| x.round().clamp(4.0, 1019.0) as u16;
    y.par_chunks_mut(w * 2).zip(u.par_chunks_mut(cw).zip(v.par_chunks_mut(cw))).enumerate().for_each(|(cy, (yr, (ur, vr)))| {
        let rows = yr.len() / w;
        let mut us = vec![0f32; cw];
        let mut vs = vec![0f32; cw];
        let mut cnt = vec![0f32; cw];
        for (dy, yrow) in yr.chunks_exact_mut(w).enumerate().take(rows) {
            let row = cy * 2 + dy;
            let Some(src) = rgb.get(row * w * 3..(row + 1) * w * 3) else { continue };
            for (x, (&[r, g, b], yo)) in src.as_chunks::<3>().0.iter().zip(yrow.iter_mut()).enumerate() {
                let (r, g, b) = (unit(r), unit(g), unit(b));
                let yy = kr * r + kg * g + kb * b;
                *yo = code(64.0 + 876.0 * yy);
                if let (Some(a), Some(c), Some(n)) = (us.get_mut(x / 2), vs.get_mut(x / 2), cnt.get_mut(x / 2)) {
                    *a += (b - yy) / sb;
                    *c += (r - yy) / sr;
                    *n += 1.0;
                }
            }
        }
        for (cx, (uo, vo)) in ur.iter_mut().zip(vr.iter_mut()).enumerate() {
            let n = cnt.get(cx).copied().unwrap_or(1.0).max(1.0);
            *uo = code(512.0 + 896.0 * us.get(cx).copied().unwrap_or(0.0) / n);
            *vo = code(512.0 + 896.0 * vs.get(cx).copied().unwrap_or(0.0) / n);
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Chroma, PixelData, VideoFrame, display::*, downmix, resize};
    use std::sync::Arc;

    #[test]
    fn odd_chroma_and_limited_range() {
        let src = [0, 0, 0, 255, 255, 255, 255, 0, 255, 0, 0, 0];
        let (mut y, mut u, mut v) = Default::default();
        rgba_to_yuv420_8(&src, 3, 1, &mut y, &mut u, &mut v);
        assert_eq!((&y[..], &u[..], &v[..]), (&[16, 235, 63][..], &[128, 102][..], &[128, 240][..]));
        let (mut yy, mut cb, mut cr) = Default::default();
        rgba_to_yuv420_bits(&src, 3, 1, 10, &mut yy, &mut cb, &mut cr);
        assert_eq!(yy, [64, 940, 250]);
        assert_eq!(cb, [512, 409]);
        assert_eq!(cr, [512, 960]);
        let mut guard = [1234; 4];
        rgba_to_yuv422_10(&src, 3, 1, &mut guard, &mut cb, &mut cr);
        assert_eq!(guard, [64, 940, 250, 1234]);
        assert!(rgbf_to_yuv420_10(&[0.; 2], 1, 1, 0.2126, 0.0722, &mut yy, &mut cb, &mut cr).is_err());
        rgba_to_yuv420_8(&src, usize::MAX, 2, &mut y, &mut u, &mut v);
        assert!(y.is_empty() && u.is_empty() && v.is_empty());
    }
    #[test]
    fn alpha_and_preview() {
        let op = AlphaOp { mode: AlphaMode::Straight, matte: [0.; 3], preserve_rgb: false };
        let mut f = VideoFrame::rgba8(2, 2, [255, 0, 0, 128].repeat(4));
        let buf = pixels(&f, op, vec![[5.; 4]; 4]).expect("rgba");
        assert_eq!(buf[0], [128. / 255., 0., 0., 128. / 255.]);
        assert_eq!(resize::rgba_f32(buf.as_flattened(), [2, 2], [1, 1]).expect("shrink"), buf[0]);
        assert!(resize::rgba_f32(&[], [1, 1], [2, 2]).is_none());
        f.data = PixelData::Yuv16 {
            planes: [Arc::new(vec![64; 4]), Arc::new(vec![512]), Arc::new(vec![512])],
            bits: 10,
            chroma: Chroma::C420,
            alpha: None,
        };
        f.color = kition_media_color::ColorInfo::REC709;
        assert_eq!(half_preview(&f, 1, 1).expect("preview"), [[0., 0., 0., 1.]]);
        if let PixelData::Yuv16 { planes, .. } = &mut f.data {
            planes[1] = Arc::new(vec![]);
        }
        assert!(half_preview(&f, 1, 1).is_none() && pixels(&f, op, buf).is_none());
        assert_eq!(downmix(&[vec![1., 1.], vec![-1., 0.]]), [0., 0.5]);
    }
}
