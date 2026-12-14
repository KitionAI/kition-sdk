//! WAVE and AIFF headers and payloads for embedded audio and format descriptors.
//! Raw PCM is interleaved little-endian signed integers (8-bit unsigned for WAVE).

/// A complete WAVE file around little-endian PCM.
pub fn wav_file(pcm: &[u8], channels: u16, sample_rate: u32, bits: u16) -> Vec<u8> {
    let mut v = wav_header(pcm.len() as u32, channels, sample_rate, bits);
    v.extend_from_slice(pcm);
    if !pcm.len().is_multiple_of(2) {
        v.push(0);
    }
    v
}

/// The RIFF header of a WAVE file up to and including the `data` chunk header.
pub fn wav_header(data_len: u32, channels: u16, sample_rate: u32, bits: u16) -> Vec<u8> {
    super::wave_prefix(data_len, channels.max(1), sample_rate, bits, 1, false, !data_len.is_multiple_of(2))
}

/// PCM, channels, sample rate and bits of a WAVE file (integer PCM only).
pub fn parse_wav(b: &[u8]) -> Option<(Vec<u8>, u16, u32, u16)> {
    let (bytes, ch, sr, bits, tag) = wave_payload(b)?;
    if tag != 1 && tag != 0xfffe {
        return None;
    }
    Some((bytes.to_vec(), ch, sr, bits))
}

/// Read an interleaved IEEE float WAVE track of the given channel count.
pub fn read_wav_f32(b: &[u8], channels: u16) -> Option<Vec<f32>> {
    let (bytes, ch, _, bits, tag) = wave_payload(b)?;
    if tag != 3 || bits != 32 || ch != channels {
        return None;
    }
    Some(bytes.as_chunks::<4>().0.iter().copied().map(f32::from_le_bytes).collect())
}

/// Descriptors may declare audio data without including the payload.
fn wave_payload(b: &[u8]) -> Option<(&[u8], u16, u32, u16, u16)> {
    if b.len() < 12 || &b[..4] != b"RIFF" || &b[8..12] != b"WAVE" {
        return None;
    }
    let mut at = 12;
    let mut fmt = None;
    while at + 8 <= b.len() {
        let id = &b[at..at + 4];
        let len = u32::from_le_bytes(b[at + 4..at + 8].try_into().ok()?) as usize;
        let body = &b[at + 8..(at + 8).saturating_add(len).min(b.len())];
        if id == b"fmt " && body.len() >= 16 {
            let tag = u16::from_le_bytes([body[0], body[1]]);
            let ch = u16::from_le_bytes([body[2], body[3]]);
            let sr = u32::from_le_bytes(body[4..8].try_into().ok()?);
            let bits = u16::from_le_bytes([body[14], body[15]]);
            fmt = Some((ch, sr, bits, tag));
        } else if id == b"data" {
            let (ch, sr, bits, tag) = fmt?;
            return Some((body, ch, sr, bits, tag));
        }
        at = at.checked_add(8)?.checked_add(len)?.checked_add(len & 1)?;
    }
    None
}

/// A complete AIFF file (big-endian PCM) from little-endian PCM.
pub fn aiff_file(pcm: &[u8], channels: u16, sample_rate: u32, bits: u16) -> Vec<u8> {
    let bps = bits.div_ceil(8) as usize;
    let frames = pcm.len() / (bps * channels.max(1) as usize).max(1);
    let mut v = aiff_header(frames as u32, channels, sample_rate, bits);
    for s in pcm.chunks_exact(bps.max(1)) {
        if bps == 1 {
            v.push(s[0] ^ 0x80); // WAVE 8-bit is unsigned, AIFF signed
        } else {
            v.extend(s.iter().rev());
        }
    }
    if !v.len().is_multiple_of(2) {
        v.push(0);
    }
    v
}

/// The AIFF header up to the sound data (`FORM`, `COMM`, `SSND` with offset and block size).
pub fn aiff_header(frames: u32, channels: u16, sample_rate: u32, bits: u16) -> Vec<u8> {
    let data_len = frames.saturating_mul(channels.max(1) as u32).saturating_mul(bits.div_ceil(8) as u32);
    let mut v = Vec::with_capacity(54);
    v.extend_from_slice(b"FORM");
    v.extend_from_slice(&46u32.saturating_add(data_len).saturating_add(data_len & 1).to_be_bytes());
    v.extend_from_slice(b"AIFFCOMM");
    v.extend_from_slice(&18u32.to_be_bytes());
    v.extend_from_slice(&channels.max(1).to_be_bytes());
    v.extend_from_slice(&frames.to_be_bytes());
    v.extend_from_slice(&bits.to_be_bytes());
    v.extend_from_slice(&super::extended(sample_rate));
    v.extend_from_slice(b"SSND");
    v.extend_from_slice(&data_len.saturating_add(8).to_be_bytes());
    v.extend_from_slice(&[0; 8]);
    v
}

/// PCM (converted to little-endian), channels, sample rate and bits of an AIFF / AIFF-C (`NONE`
/// / `twos` / `sowt`) file.
pub fn parse_aiff(b: &[u8]) -> Option<(Vec<u8>, u16, u32, u16)> {
    if b.len() < 12 || &b[..4] != b"FORM" || !(&b[8..12] == b"AIFF" || &b[8..12] == b"AIFC") {
        return None;
    }
    let mut at = 12;
    let mut comm = None;
    while at + 8 <= b.len() {
        let id = &b[at..at + 4];
        let len = u32::from_be_bytes(b[at + 4..at + 8].try_into().ok()?) as usize;
        let body = &b[at + 8..(at + 8).saturating_add(len).min(b.len())];
        if id == b"COMM" && body.len() >= 18 {
            let ch = u16::from_be_bytes([body[0], body[1]]);
            let bits = u16::from_be_bytes([body[6], body[7]]);
            let sr = from_extended(body[8..18].try_into().ok()?).round() as u32;
            let little = body.len() >= 22 && &body[18..22] == b"sowt";
            comm = Some((ch, sr, bits, little));
        } else if id == b"SSND" && body.len() >= 8 {
            let (ch, sr, bits, little) = comm?;
            let off = u32::from_be_bytes(body[..4].try_into().ok()?) as usize;
            let data = body.get(8usize.checked_add(off)?..)?;
            let bps = bits.div_ceil(8) as usize;
            let mut pcm = Vec::with_capacity(data.len());
            for s in data.chunks_exact(bps.max(1)) {
                if bps == 1 {
                    pcm.push(s[0] ^ 0x80);
                } else if little {
                    pcm.extend_from_slice(s);
                } else {
                    pcm.extend(s.iter().rev());
                }
            }
            return Some((pcm, ch, sr, bits));
        }
        at = at.checked_add(8)?.checked_add(len)?.checked_add(len & 1)?;
    }
    None
}

fn from_extended(b: [u8; 10]) -> f64 {
    let e = (u16::from_be_bytes([b[0], b[1]]) & 0x7FFF) as i32;
    let m = u64::from_be_bytes(b[2..10].try_into().unwrap_or([0; 8]));
    if e == 0 && m == 0 {
        return 0.0;
    }
    m as f64 / (1u64 << 63) as f64 * 2f64.powi(e - 16383)
}

#[cfg(test)]
mod tests {
    use super::super::{append_stereo, integer_planes, interleave, write_wav_f32};
    use super::*;
    #[test]
    fn integer_headers_and_swapped_payloads() {
        for bits in [8, 16, 24, 32] {
            let pcm: Vec<u8> = (0..bits / 8 * 3).map(|i| i as u8).collect();
            let expected = Some((pcm.clone(), 1, 44100, bits));
            let w = wav_file(&pcm, 1, 44100, bits);
            let a = aiff_file(&pcm, 1, 44100, bits);
            assert_eq!(parse_wav(&w), expected);
            assert_eq!(parse_aiff(&a), expected);
            assert_eq!(parse_aiff(&a[..54]).expect("summary").0.len(), 0);
            assert_eq!(parse_wav(&w[..44]).expect("summary").0.len(), 0);
            assert_eq!(integer_planes(&pcm, 1, bits).expect("PCM")[0].len(), 3);
        }
        assert_eq!(&wav_header(u32::MAX, 2, u32::MAX, 24)[4..8], &u32::MAX.to_le_bytes());
        assert_eq!(&aiff_header(u32::MAX, 2, u32::MAX, 24)[4..8], &u32::MAX.to_be_bytes());
    }
    #[test]
    fn float_preview_and_channel_positions() {
        let mut x = vec![];
        append_stereo(&mut x, &[vec![1.5, -2.]], 2);
        assert_eq!(x, [1.5, 1.5, -2., -2.]);
        assert_eq!(interleave(&[vec![1., 2.], vec![3.]]), [1., 3., 2., 0.]);
        let wav = write_wav_f32(&x, 2, 48000);
        assert!(read_wav_f32(&wav, 1).is_none());
        assert_eq!(read_wav_f32(&wav, 2), Some(x));
        assert!(parse_wav(&wav).is_none());
        assert_eq!(integer_planes(&[0, 128, 255], 1, 8), Some(vec![vec![-1., 0., 127. / 128.]]));
    }
}
