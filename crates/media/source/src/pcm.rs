//! Interleaved and planar audio, signed PCM, RIFF/WAVE and AIFF(-C).
pub mod interchange;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum AudioFormat {
    S16,
    S24,
    F32,
}
impl AudioFormat {
    pub fn bytes(self) -> u16 {
        match self {
            Self::S16 => 2,
            Self::S24 => 3,
            Self::F32 => 4,
        }
    }
    pub fn signed(bits: u16) -> Self {
        if bits >= 24 { Self::S24 } else { Self::S16 }
    }
}
pub fn stereo_to_mono(buf: &[f32]) -> Vec<f32> {
    buf.as_chunks::<2>().0.iter().map(|s| (s[0] + s[1]) * 0.5).collect()
}
pub fn deinterleave(buf: &[f32], channels: usize) -> Vec<Vec<f32>> {
    (0..channels).map(|c| buf.chunks_exact(channels).map(|p| p[c]).collect()).collect()
}
/// PCM bytes of samples in `fmt` (little or big endian).
pub fn pcm_bytes(buf: &[f32], fmt: AudioFormat, big_endian: bool) -> Vec<u8> {
    encode(buf.iter().copied(), buf.len(), fmt, big_endian)
}
/// Interleave equal-length channels and quantise in one pass.
pub fn planar_bytes<C: AsRef<[f32]>>(channels: &[C], fmt: AudioFormat, big_endian: bool) -> Option<Vec<u8>> {
    let n = channels.first()?.as_ref().len();
    if channels.iter().any(|c| c.as_ref().len() != n) {
        return None;
    }
    let iter = (0..n).flat_map(|i| channels.iter().map(move |c| c.as_ref()[i]));
    Some(encode(iter, n * channels.len(), fmt, big_endian))
}
fn encode(samples: impl Iterator<Item = f32>, len: usize, fmt: AudioFormat, big_endian: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(len * usize::from(fmt.bytes()));
    for s in samples {
        let s = s.clamp(-1.0, 1.0);
        match fmt {
            AudioFormat::S16 => {
                let v = (s * 32767.0).round() as i16;
                out.extend_from_slice(&if big_endian { v.to_be_bytes() } else { v.to_le_bytes() });
            }
            AudioFormat::S24 => {
                let v = (s * 8_388_607.0).round() as i32;
                let b = v.to_le_bytes();
                if big_endian {
                    out.extend_from_slice(&[b[2], b[1], b[0]]);
                } else {
                    out.extend_from_slice(&b[..3]);
                }
            }
            AudioFormat::F32 => out.extend_from_slice(&if big_endian { s.to_be_bytes() } else { s.to_le_bytes() }),
        }
    }
    out
}
pub fn ieee_extended(v: f64) -> [u8; 10] {
    // 80-bit IEEE 754 extended precision (AIFF COMM sample rate).
    let mut out = [0u8; 10];
    if v <= 0.0 {
        return out;
    }
    let e = v.log2().floor() as i32;
    let mant = (v / 2f64.powi(e) * (1u64 << 63) as f64) as u64;
    out[..2].copy_from_slice(&((e + 16383) as u16).to_be_bytes());
    out[2..].copy_from_slice(&mant.to_be_bytes());
    out
}

pub fn extended(rate: u32) -> [u8; 10] {
    ieee_extended(f64::from(rate))
}
pub fn write_wav(samples: &[f32], channels: u16, rate: u32, bits: u16) -> Vec<u8> {
    let fmt = AudioFormat::signed(bits);
    file_bytes(&pcm_bytes(samples, fmt, false), channels, rate, fmt, false, false)
}
pub fn write_aiff(samples: &[f32], channels: u16, rate: u32, bits: u16) -> Vec<u8> {
    let fmt = AudioFormat::signed(bits);
    file_bytes(&pcm_bytes(samples, fmt, true), channels, rate, fmt, true, true)
}
fn wave_prefix(data_len: u32, channels: u16, sr: u32, bits: u16, tag: u16, extended: bool, pad: bool) -> Vec<u8> {
    let block_align = channels.saturating_mul(bits.div_ceil(8));
    let mut out = Vec::with_capacity(if extended { 68 } else { 44 });
    let fmt_len: u32 = if extended { 40 } else { 16 };
    let code = if extended { 0xfffe } else { tag };
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(20 + fmt_len).saturating_add(data_len).saturating_add(u32::from(pad)).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&fmt_len.to_le_bytes());
    out.extend_from_slice(&code.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sr.to_le_bytes());
    out.extend_from_slice(&sr.saturating_mul(u32::from(block_align)).to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits.to_le_bytes());
    if extended {
        out.extend_from_slice(&22u16.to_le_bytes());
        out.extend_from_slice(&bits.to_le_bytes());
        let mask: u32 = if channels == 6 { 0x3f } else { 0 };
        out.extend_from_slice(&mask.to_le_bytes());
        out.extend_from_slice(&u32::from(tag).to_le_bytes());
        out.extend_from_slice(&[0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71]);
    }
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    out
}
/// Write interleaved float audio without clamping working levels.
pub fn write_wav_f32(samples: &[f32], channels: u16, rate: u32) -> Vec<u8> {
    if channels == 0 || channels > 2 || samples.len() > (u32::MAX as usize - 36) / 4 || rate.checked_mul(4 * u32::from(channels)).is_none() {
        return Vec::new();
    }
    let mut out = wave_prefix((samples.len() * 4) as u32, channels, rate, 32, 3, false, false);
    out.reserve(samples.len() * 4);
    for value in samples {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

/// The first channel sets the length. Fill missing samples with silence.
pub fn interleave(planar: &[Vec<f32>]) -> Vec<f32> {
    let n = planar.first().map_or(0, Vec::len);
    let mut out = Vec::with_capacity(n * planar.len());
    for i in 0..n {
        for c in planar {
            out.push(c.get(i).copied().unwrap_or_default());
        }
    }
    out
}

/// Use the first two channels for stereo preview. Duplicate mono.
pub fn append_stereo(dst: &mut Vec<f32>, planar: &[Vec<f32>], frames: usize) {
    let left = planar.first();
    let right = planar.get(1).or(left);
    for i in 0..frames {
        for side in [left, right] {
            dst.push(side.and_then(|c| c.get(i)).copied().unwrap_or_default());
        }
    }
}

pub(super) fn integer_le(sample: &[u8]) -> f32 {
    match *sample {
        [a] => (a as f32 - 128.) / 128.,
        [a, b] => i16::from_le_bytes([a, b]) as f32 / 32768.,
        [a, b, c] => (i32::from_le_bytes([0, a, b, c]) >> 8) as f32 / 8388608.,
        [a, b, c, d] => i32::from_le_bytes([a, b, c, d]) as f32 / 2147483648.,
        _ => 0.,
    }
}

/// Decode complete integer PCM frames into separate channels.
pub fn integer_planes(pcm: &[u8], channels: usize, bits: u16) -> Option<Vec<Vec<f32>>> {
    let bps = bits.div_ceil(8) as usize;
    if !(1..=4).contains(&bps) || !(1..=u16::MAX as usize).contains(&channels) {
        return None;
    }
    let width = channels * bps;
    let mut out: Vec<_> = (0..channels).map(|_| Vec::with_capacity(pcm.len() / width)).collect();
    for frame in pcm.chunks_exact(width) {
        for (ch, sample) in out.iter_mut().zip(frame.chunks_exact(bps)) {
            ch.push(integer_le(sample));
        }
    }
    Some(out)
}

/// Wrap PCM in the matching byte order. AIFF always pads odd chunks. For
/// WAVE the caller may request an even file length independently of data size.
pub fn file_bytes(pcm: &[u8], channels: u16, sr: u32, fmt: AudioFormat, aiff: bool, pad_wave: bool) -> Vec<u8> {
    let bytes_per_sample = fmt.bytes();
    if channels == 0
        || channels > u16::MAX / bytes_per_sample
        || sr.checked_mul(u32::from(channels * bytes_per_sample)).is_none()
        || pcm.len() > u32::MAX as usize - 128
    {
        return Vec::new();
    }
    let block_align = channels * bytes_per_sample;
    let frames = (pcm.len() / block_align as usize) as u32;
    let mut out = vec![];
    if aiff {
        // AIFF-C (Apple, 1991) for float: a format version chunk, and the COMM chunk names the
        // compression type and its Pascal-string name, padded to an even length.
        let float = fmt == AudioFormat::F32;
        let mut comm = vec![];
        comm.extend_from_slice(&channels.to_be_bytes());
        comm.extend_from_slice(&frames.to_be_bytes());
        comm.extend_from_slice(&(bytes_per_sample * 8).to_be_bytes());
        comm.extend_from_slice(&ieee_extended(sr as f64));
        let mut fver = vec![];
        if float {
            const NAME: &[u8] = b"32-bit floating point";
            comm.extend_from_slice(b"fl32");
            comm.push(NAME.len() as u8);
            comm.extend_from_slice(NAME);
            if (1 + NAME.len()) % 2 == 1 {
                comm.push(0);
            }
            fver.extend_from_slice(b"FVER");
            fver.extend_from_slice(&4u32.to_be_bytes());
            // AIFC Version 1 (May 23, 1990, 2:40 pm).
            fver.extend_from_slice(&0xA280_5140u32.to_be_bytes());
        }
        let ssnd_len = 8 + pcm.len();
        out.extend_from_slice(b"FORM");
        out.extend_from_slice(&((4 + fver.len() + 8 + comm.len() + 8 + ssnd_len + ssnd_len % 2) as u32).to_be_bytes());
        out.extend_from_slice(if float { b"AIFC" } else { b"AIFF" });
        out.extend_from_slice(&fver);
        out.extend_from_slice(b"COMM");
        out.extend_from_slice(&(comm.len() as u32).to_be_bytes());
        out.extend_from_slice(&comm);
        out.extend_from_slice(b"SSND");
        out.extend_from_slice(&(ssnd_len as u32).to_be_bytes());
        out.extend_from_slice(&[0; 8]);
        out.extend_from_slice(pcm);
        if !ssnd_len.is_multiple_of(2) {
            out.push(0);
        }
    } else {
        let pad = pad_wave && !pcm.len().is_multiple_of(2);
        let tag = if fmt == AudioFormat::F32 { 3 } else { 1 };
        out = wave_prefix(pcm.len() as u32, channels, sr, bytes_per_sample * 8, tag, channels > 2, pad);
        out.extend_from_slice(pcm);
        if pad {
            out.push(0);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signed_and_float_layouts() {
        let samples = [1., -1., 0., 0.5];
        let channels = deinterleave(&samples, 2);
        assert_eq!(stereo_to_mono(&samples), [0., 0.25]);
        for format in [AudioFormat::S16, AudioFormat::S24, AudioFormat::F32] {
            for be in [true, false] {
                assert_eq!(planar_bytes(&channels, format, be).expect("stereo"), pcm_bytes(&samples, format, be));
            }
        }
        assert!(planar_bytes(&[vec![1.], vec![]], AudioFormat::S24, false).is_none());
        let wave = write_wav(&[1.], 1, 48000, 24);
        assert_eq!(&wave[40..], &[3, 0, 0, 0, 255, 255, 127]);
        let aiff = write_aiff(&[-1.], 1, 44100, 24);
        assert_eq!(&aiff[28..38], &[64, 14, 172, 68, 0, 0, 0, 0, 0, 0]);
        assert_eq!(&aiff[54..], &[128, 0, 1, 0]);
        let float = file_bytes(&pcm_bytes(&samples, AudioFormat::F32, true), 2, 48000, AudioFormat::F32, true, true);
        assert_eq!(&float[8..16], b"AIFCFVER");
    }
}
