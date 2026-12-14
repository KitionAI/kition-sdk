//! Convert decoded samples to display-encoded premultiplied pixels.
//! Chroma is interpolated at centered sample positions in both axes.
use crate::{Chroma, PixelData, VideoFrame};
use kition_media_color::{Matrix, Range};
use rayon::prelude::*;
pub type Pixel = [f32; 4];
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum AlphaMode {
    Ignore,
    Straight,
    Premultiplied,
}
#[derive(Clone, Copy)]
pub struct AlphaOp {
    pub mode: AlphaMode,
    pub matte: [f32; 3],
    pub preserve_rgb: bool,
}
impl AlphaOp {
    /// A linear float value as the compositor takes it: sRGB-encoded, or the file's own value
    /// under Preserve RGB.
    #[inline(always)]
    pub fn float(self, v: f32) -> f32 {
        if self.preserve_rgb { v } else { encode(v) }
    }
    /// `c` is the file's colour (straight or premultiplied as the mode says), `a` its alpha.
    #[inline(always)]
    pub fn apply(self, c: [f32; 3], a: f32) -> Pixel {
        match self.mode {
            AlphaMode::Ignore => [c[0], c[1], c[2], 1.0],
            AlphaMode::Straight => [c[0] * a, c[1] * a, c[2] * a, a],
            AlphaMode::Premultiplied => {
                // premultiplied against a matte colour m: c = s·a + m·(1−a) → s·a = c − m·(1−a)
                let k = 1.0 - a;
                let m = self.matte;
                [(c[0] - m[0] * k).max(0.0), (c[1] - m[1] * k).max(0.0), (c[2] - m[2] * k).max(0.0), a]
            }
        }
    }
}

/// The decoded frame must contain tightly packed samples. Reject short planes
/// before any allocation and keep the caller's storage when its size matches.
pub fn pixels(f: &VideoFrame, op: AlphaOp, mut buf: Vec<Pixel>) -> Option<Vec<Pixel>> {
    let (w, h) = (f.width as usize, f.height as usize);
    let size = w.checked_mul(h)?;
    let valid = |chroma: Chroma, lengths: [usize; 3], alpha: Option<usize>| {
        let (sx, sy) = chroma.shifts();
        let count = w.div_ceil(1 << sx) * h.div_ceil(1 << sy);
        lengths[0] >= size && lengths[1] >= count && lengths[2] >= count && alpha.is_none_or(|n| n >= size)
    };
    let ready = match &f.data {
        PixelData::Rgba8(d) => d.len() >= size.checked_mul(4)?,
        PixelData::RgbaF32(d) => d.len() >= size.checked_mul(4)?,
        PixelData::Yuv8 { planes, chroma, alpha } => valid(*chroma, planes.each_ref().map(|p| p.len()), alpha.as_ref().map(|p| p.len())),
        PixelData::Yuv16 { planes, chroma, bits, alpha } => {
            (8..=16).contains(bits) && valid(*chroma, planes.each_ref().map(|p| p.len()), alpha.as_ref().map(|p| p.len()))
        }
    };
    if !ready {
        return None;
    }
    buf.resize(size, [0.; 4]);
    if size == 0 {
        return Some(buf);
    }
    match &f.data {
        PixelData::Rgba8(d) => {
            buf.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
                let src = &d[y * w * 4..(y + 1) * w * 4];
                for (o, s) in row.iter_mut().zip(src.as_chunks::<4>().0.iter()) {
                    *o = op.apply([U8[s[0] as usize], U8[s[1] as usize], U8[s[2] as usize]], U8[s[3] as usize]);
                }
            });
        }
        PixelData::RgbaF32(d) => {
            // linear premultiplied → encoded premultiplied
            buf.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
                let src = &d[y * w * 4..(y + 1) * w * 4];
                for (o, s) in row.iter_mut().zip(src.as_chunks::<4>().0.iter()) {
                    let a = s[3];
                    let inv = if a > 0.0 { 1.0 / a } else { 0.0 };
                    let c = [op.float(s[0] * inv) * a, op.float(s[1] * inv) * a, op.float(s[2] * inv) * a];
                    *o = if op.mode == AlphaMode::Ignore { [c[0], c[1], c[2], 1.0] } else { [c[0], c[1], c[2], a] };
                }
            });
        }
        PixelData::Yuv8 { planes, chroma, alpha } => {
            let yuv = Yuv::new(f.color.matrix, f.color.range, 8);
            let amax = 255.0;
            convert_yuv(&mut buf, w, h, *chroma, [&planes[0][..], &planes[1][..], &planes[2][..]], alpha.as_deref().map(|a| &a[..]), amax, &yuv, op);
        }
        PixelData::Yuv16 { planes, chroma, bits, alpha } => {
            let yuv = Yuv::new(f.color.matrix, f.color.range, *bits);
            let amax = ((1u32 << *bits) - 1) as f32;
            convert_yuv(&mut buf, w, h, *chroma, [&planes[0][..], &planes[1][..], &planes[2][..]], alpha.as_deref().map(|a| &a[..]), amax, &yuv, op);
        }
    }

    Some(buf)
}

/// Convert a half-size opaque 4:2:0 preview when both dimensions permit it.
/// The caller may further scale the returned pixels in its compositor.
pub fn half_preview(f: &VideoFrame, w: u32, h: u32) -> Option<Vec<Pixel>> {
    let (fw, fh) = (f.width as usize, f.height as usize);
    if w == 0 || h == 0 || fw % 2 != 0 || fh % 2 != 0 || (w as usize).saturating_mul(2) > fw || (h as usize).saturating_mul(2) > fh {
        return None;
    }
    let half = match &f.data {
        PixelData::Yuv8 { planes, chroma: Chroma::C420, alpha: None } => {
            half_420(fw, fh, [&planes[0][..], &planes[1][..], &planes[2][..]], &Yuv::new(f.color.matrix, f.color.range, 8))?
        }
        PixelData::Yuv16 { planes, chroma: Chroma::C420, bits, alpha: None } if (8..=16).contains(bits) => {
            half_420(fw, fh, [&planes[0][..], &planes[1][..], &planes[2][..]], &Yuv::new(f.color.matrix, f.color.range, *bits))?
        }
        _ => return None,
    };
    Some(half)
}

/// An opaque 4:2:0 frame of even size `w` × `h` converted at half that size (see
/// [`half_preview`]); `None` when the planes are too short.
fn half_420<T: Sample>(w: usize, h: usize, [luma, cb, cr]: [&[T]; 3], k: &Yuv) -> Option<Vec<Pixel>> {
    /// Row `r` of a plane `n` samples wide (empty past its end).
    fn row_of<T>(p: &[T], r: usize, n: usize) -> &[T] {
        p.get(r.saturating_mul(n)..(r + 1).saturating_mul(n)).unwrap_or_default()
    }
    let (cw, ch) = (w / 2, h / 2);
    if luma.len() < w.checked_mul(h)? || cb.len() < cw * ch || cr.len() < cw * ch {
        return None;
    }
    let mut img = vec![[0.; 4]; cw * ch];
    img.par_chunks_mut(cw).enumerate().for_each_init(
        // Chroma rows with their edge samples repeated on both ends, for the horizontal [1 6 1].
        || (vec![0f32; cw + 2], vec![0f32; cw + 2]),
        |(uc, vc), (cy, row)| {
            // The chroma rows above and below weigh 1/8, as `centred` upsampling averages out.
            let rows = [cy.saturating_sub(1), cy, (cy + 1).min(ch - 1)];
            for (dst, plane) in [(&mut *uc, cb), (&mut *vc, cr)] {
                let [above, at, below] = rows.map(|r| row_of(plane, r, cw));
                for (d, ((a, b), c)) in dst[1..=cw].iter_mut().zip(above.iter().zip(at).zip(below)) {
                    *d = ((a.f() + c.f()) * 0.125 + b.f() * 0.75 - k.c_off) * k.c_scale;
                }
                (dst[0], dst[cw + 1]) = (dst[1], dst[cw]);
            }
            let (top, bottom) = (row_of(luma, 2 * cy, w), row_of(luma, 2 * cy + 1, w));
            let pixels = top.as_chunks::<2>().0.iter().zip(bottom.as_chunks::<2>().0).zip(uc.windows(3).zip(vc.windows(3)));
            for (o, ((a, b), (u, v))) in row.iter_mut().zip(pixels) {
                let (u, v) = ((u[0] + u[2]) * 0.125 + u[1] * 0.75, (v[0] + v[2]) * 0.125 + v[1] * 0.75);
                let yy = ((a[0].f() + a[1].f() + b[0].f() + b[1].f()) * 0.25 - k.y_off) * k.y_scale;
                *o = [(yy + k.cr_r * v).clamp(0.0, 1.0), (yy - k.cr_g * v - k.cb_g * u).clamp(0.0, 1.0), (yy + k.cb_b * u).clamp(0.0, 1.0), 1.0];
            }
        },
    );
    Some(img)
}

/// 0..255 → 0..1.
pub static U8: [f32; 256] = {
    let mut t = [0f32; 256];
    let mut i = 0;
    while i < 256 {
        t[i] = i as f32 / 255.0;
        i += 1;
    }
    t
};

/// Linear → sRGB-encoded (sign-preserving, unclamped above 1 for float footage).
#[inline]
fn encode(v: f32) -> f32 {
    if v < 0.0 {
        -encode(-v)
    } else if v <= 0.003_130_8 {
        v * 12.92
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

/// Integer code values → normalised Y'CbCr and the matrix coefficients.
struct Yuv {
    y_scale: f32,
    y_off: f32,
    c_scale: f32,
    c_off: f32,
    cr_r: f32,
    cr_g: f32,
    cb_g: f32,
    cb_b: f32,
}

impl Yuv {
    fn new(m: Matrix, range: Range, bits: u32) -> Self {
        let s = (1u32 << (bits - 8)) as f32;
        let (y_scale, y_off, c_scale, c_off) = match range {
            Range::Limited => (1.0 / (219.0 * s), 16.0 * s, 1.0 / (224.0 * s), 128.0 * s),
            Range::Full => {
                let max = ((1u32 << bits) - 1) as f32;
                (1.0 / max, 0.0, 1.0 / max, (1u32 << (bits - 1)) as f32)
            }
        };
        let (kr, kb) = m.kr_kb();
        let kg = 1.0 - kr - kb;
        let cr_r = 2.0 * (1.0 - kr);
        let cb_b = 2.0 * (1.0 - kb);
        Self { y_scale, y_off, c_scale, c_off, cr_r, cr_g: cr_r * kr / kg, cb_g: cb_b * kb / kg, cb_b }
    }
}

trait Sample: Copy + Send + Sync {
    fn f(self) -> f32;
}
impl Sample for u8 {
    #[inline(always)]
    fn f(self) -> f32 {
        self as f32
    }
}
impl Sample for u16 {
    #[inline(always)]
    fn f(self) -> f32 {
        self as f32
    }
}

/// Centred chroma siting: for a subsampled axis, full-resolution
/// sample `i` lies ¼ of a chroma sample from chroma sample `i/2` towards its neighbour on that
/// side. Returns (nearest chroma index, neighbour index); the weights are ¾ and ¼.
#[inline(always)]
fn centred(i: usize, n: usize) -> (usize, usize) {
    let c = (i >> 1).min(n - 1);
    let o = if i & 1 == 0 { c.saturating_sub(1) } else { (c + 1).min(n - 1) };
    (c, o)
}

#[allow(clippy::too_many_arguments)]
fn convert_yuv<T: Sample>(
    img: &mut [Pixel],
    w: usize,
    h: usize,
    chroma: Chroma,
    planes: [&[T]; 3],
    alpha: Option<&[T]>,
    amax: f32,
    k: &Yuv,
    op: AlphaOp,
) {
    let (sx, sy) = chroma.shifts();
    let cw = w.div_ceil(1 << sx);
    let ch = h.div_ceil(1 << sy);
    let inv_amax = 1.0 / amax;
    img.par_chunks_mut(w).enumerate().for_each_init(
        || (vec![0f32; cw], vec![0f32; cw], vec![0f32; w], vec![0f32; w]),
        |(uc, vc, uf, vf), (y, row)| {
            // vertical chroma interpolation into normalised rows (Cb, Cr in −0.5..0.5)
            let (r0, r1, t) = if sy == 1 {
                let (c, o) = centred(y, ch);
                (c, o, 0.25)
            } else {
                (y, y, 0.0)
            };
            for (dst, plane) in [(&mut *uc, planes[1]), (&mut *vc, planes[2])] {
                let a = &plane[r0 * cw..r0 * cw + cw];
                let b = &plane[r1 * cw..r1 * cw + cw];
                for ((d, a), b) in dst.iter_mut().zip(a).zip(b) {
                    let v = a.f() * (1.0 - t) + b.f() * t;
                    *d = (v - k.c_off) * k.c_scale;
                }
            }
            // horizontal
            if sx == 1 {
                for x in 0..w {
                    let (c, o) = centred(x, cw);
                    uf[x] = uc[c] * 0.75 + uc[o] * 0.25;
                    vf[x] = vc[c] * 0.75 + vc[o] * 0.25;
                }
            } else {
                uf.copy_from_slice(&uc[..w]);
                vf.copy_from_slice(&vc[..w]);
            }
            let yrow = &planes[0][y * w..y * w + w];
            let rgb = |x: usize| {
                let (u, v) = (uf[x], vf[x]);
                let yy = (yrow[x].f() - k.y_off) * k.y_scale;
                [(yy + k.cr_r * v).clamp(0.0, 1.0), (yy - k.cr_g * v - k.cb_g * u).clamp(0.0, 1.0), (yy + k.cb_b * u).clamp(0.0, 1.0)]
            };
            match alpha {
                // opaque: every alpha interpretation gives the colour itself
                None => {
                    for (x, o) in row.iter_mut().enumerate() {
                        let c = rgb(x);
                        *o = [c[0], c[1], c[2], 1.0];
                    }
                }
                Some(al) => {
                    let arow = &al[y * w..y * w + w];
                    for (x, o) in row.iter_mut().enumerate() {
                        *o = op.apply(rgb(x), (arow[x].f() * inv_amax).clamp(0.0, 1.0));
                    }
                }
            }
        },
    );
}
