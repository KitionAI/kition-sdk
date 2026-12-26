//! Minimal WAV (RIFF/RF64 PCM 8/16/24/32-bit int, 32/64-bit float) source, with the Broadcast Wave
//! start time: `bext` TimeReference (EBU Tech 3285), else iXML `BWF_TIME_REFERENCE_LOW/HIGH`. The
//! full `riff` crate (all BWF metadata, AIFF) will replace this.

use std::sync::Arc;

use kition_media_frame::{AudioBuffer, VideoFrame};
use kition_media_time::Tick;

use crate::music::{CHUNK, MusicTag};
use crate::{AudioStreamInfo, FrameRequest, MediaError, MediaInfo, MediaKind, MediaSource, Result};

pub fn sniff(b: &[u8]) -> bool {
    b.len() >= 12 && (&b[0..4] == b"RIFF" || &b[0..4] == b"RF64") && &b[8..12] == b"WAVE"
}

pub struct WavSource {
    info: MediaInfo,
    bytes: Arc<[u8]>,
    data_off: usize,
    data_len: usize,
    channels: usize,
    bits: u16,
    float: bool,
    rate: u32,
    time_reference: Option<u64>,
    music: Option<MusicTag>,
}

fn le16(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([b[o], b[o + 1]])
}
fn le32(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}
fn le64(b: &[u8], o: usize) -> u64 {
    u64::from(le32(b, o)) | u64::from(le32(b, o + 4)) << 32
}

impl WavSource {
    pub fn parse(name: &str, bytes: Arc<[u8]>) -> Result<Self> {
        let b = &bytes[..];
        let mut pos = 12;
        let mut fmt = None;
        let mut data = None;
        let mut bext_tr = None;
        let mut ixml_tr = None;
        let mut music = None;
        // The size of the samples in a file of more than 4 GB, or one made to grow to it (RF64, EBU Tech 3306).
        let mut data64 = None;
        while pos + 8 <= b.len() {
            let id = &b[pos..pos + 4];
            let mut len = le32(b, pos + 4) as usize;
            let body = pos + 8;
            let left = b.len() - body;
            if id == b"data" && (len == 0xFFFF_FFFF || len > left) {
                len = data64.filter(|_| len == 0xFFFF_FFFF).and_then(|n: u64| usize::try_from(n).ok()).unwrap_or(left).min(left);
            }
            if len > left {
                break;
            }
            match id {
                b"ds64" if len >= 16 => data64 = Some(le64(b, body + 8)).filter(|n| *n > 0),
                b"fmt " if len >= 16 => {
                    let mut tag = le16(b, body);
                    let ch = le16(b, body + 2);
                    let rate = le32(b, body + 4);
                    let bits = le16(b, body + 14);
                    if tag == 0xFFFE && len >= 40 {
                        tag = le16(b, body + 24);
                    }
                    fmt = Some((tag, ch, rate, bits));
                }
                b"data" => data = Some((body, len)),
                // bext: Description 256, Originator 32, OriginatorReference 32, OriginationDate 10,
                // OriginationTime 8, then TimeReference (low u32, high u32)
                b"bext" if len >= 346 => bext_tr = Some(le32(b, body + 338) as u64 | (le32(b, body + 342) as u64) << 32),
                id if id == CHUNK => music = MusicTag::from_chunk(&b[body..body + len]),
                b"iXML" => ixml_tr = ixml_time_reference(&b[body..body + len]),
                _ => {}
            }
            pos = body + len + (len & 1);
        }
        let (tag, ch, rate, bits) = fmt.ok_or_else(|| MediaError::Decode(format!("{name}: missing fmt chunk")))?;
        let (off, len) = data.ok_or_else(|| MediaError::Decode(format!("{name}: missing data chunk")))?;
        let float = tag == 3;
        if !(tag == 1 || float) || ch == 0 || !matches!(bits, 8 | 16 | 24 | 32 | 64) {
            return Err(MediaError::Unsupported(format!("{name}: WAV format tag {tag}, {bits} bits")));
        }
        let frame_bytes = ch as usize * bits as usize / 8;
        let frames = len / frame_bytes;
        let time_reference = bext_tr.or(ixml_tr);
        let mut info = MediaInfo {
            name: name.into(),
            kind: MediaKind::AudioOnly,
            duration: Tick::from_units(frames as i64, rate as i64),
            video: None,
            audio_streams: vec![AudioStreamInfo {
                sample_rate: rate,
                channels: ch as u32,
                codec: if float { "PCM float".into() } else { "PCM".into() },
                bits_per_sample: Some(bits as u32),
            }],
            container: if time_reference.is_some() { "Broadcast WAV".into() } else { "WAV".into() },
            start_timecode: None,
            file_size: Some(b.len() as u64),
        };
        // start timecode: frames at the media's frame rate (the default rate for audio-only media)
        if let Some(tr) = time_reference.filter(|_| rate > 0) {
            let r = info.frame_rate();
            let n = tr as i128 * r.num as i128;
            let d = rate as i128 * r.den as i128;
            info.start_timecode = Some(((n + d / 2) / d) as i64);
        }
        Ok(Self { info, data_off: off, data_len: frames * frame_bytes, channels: ch as usize, bits, float, rate, bytes, time_reference, music })
    }

    /// Broadcast Wave start time: samples since midnight.
    pub fn time_reference(&self) -> Option<u64> {
        self.time_reference
    }

    fn sample(&self, frame: usize, ch: usize) -> f32 {
        let bps = self.bits as usize / 8;
        let o = self.data_off + (frame * self.channels + ch) * bps;
        let b = &self.bytes;
        match (self.bits, self.float) {
            (8 | 16 | 24, _) | (32, false) => super::pcm::integer_le(&b[o..o + bps]),
            (32, true) => f32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]),
            (64, true) => f64::from_le_bytes(b[o..o + 8].try_into().unwrap_or([0; 8])) as f32,
            _ => 0.0,
        }
    }
}

impl MediaSource for WavSource {
    fn info(&self) -> &MediaInfo {
        &self.info
    }
    fn video_frame(&self, _req: FrameRequest) -> Result<Arc<VideoFrame>> {
        Err(MediaError::NoStream("video"))
    }
    fn music(&self) -> Option<&MusicTag> {
        self.music.as_ref()
    }
    fn audio(&self, start: i64, frames: usize, sample_rate: u32) -> Result<AudioBuffer> {
        let total = self.data_len / (self.channels * self.bits as usize / 8);
        let mut out = AudioBuffer::silence(sample_rate, self.channels, frames);
        // Linear-interpolating resample when rates differ (the audio crate provides sinc resampling).
        let ratio = self.rate as f64 / sample_rate as f64;
        for i in 0..frames {
            let src = (start + i as i64) as f64 * ratio;
            if src < 0.0 {
                continue;
            }
            let i0 = src.floor() as usize;
            if i0 >= total {
                break;
            }
            let fr = (src - i0 as f64) as f32;
            for c in 0..self.channels {
                let a = self.sample(i0, c);
                let b = if i0 + 1 < total { self.sample(i0 + 1, c) } else { a };
                out.channels[c][i] = a + (b - a) * fr;
            }
        }
        Ok(out)
    }
}

/// TimeReference from an iXML chunk (`<BWF_TIME_REFERENCE_LOW>` / `<BWF_TIME_REFERENCE_HIGH>`).
fn ixml_time_reference(x: &[u8]) -> Option<u64> {
    let text = String::from_utf8_lossy(x);
    let field = |tag: &str| -> Option<u64> {
        let open = format!("<{tag}>");
        let a = text.find(&open)? + open.len();
        let b = a + text[a..].find('<')?;
        text[a..b].trim().parse().ok()
    };
    let low = field("BWF_TIME_REFERENCE_LOW")?;
    Some(low | field("BWF_TIME_REFERENCE_HIGH").unwrap_or(0) << 32)
}

/// Encode interleaved f32 samples as a 16-bit PCM WAV file.
pub fn write_wav16(samples: &[f32], channels: u16, rate: u32) -> Vec<u8> {
    let data_len = samples.len() * 2;
    let mut v = Vec::with_capacity(44 + data_len);
    v.extend_from_slice(b"RIFF");
    v.extend_from_slice(&((36 + data_len) as u32).to_le_bytes());
    v.extend_from_slice(b"WAVEfmt ");
    v.extend_from_slice(&16u32.to_le_bytes());
    v.extend_from_slice(&1u16.to_le_bytes());
    v.extend_from_slice(&channels.to_le_bytes());
    v.extend_from_slice(&rate.to_le_bytes());
    v.extend_from_slice(&(rate * channels as u32 * 2).to_le_bytes());
    v.extend_from_slice(&(channels * 2).to_le_bytes());
    v.extend_from_slice(&16u16.to_le_bytes());
    v.extend_from_slice(b"data");
    v.extend_from_slice(&(data_len as u32).to_le_bytes());
    for s in samples {
        v.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes());
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip() {
        let s: Vec<f32> = (0..200).map(|i| ((i as f32) * 0.1).sin() * 0.5).collect();
        let bytes = write_wav16(&s, 2, 48000);
        let src = WavSource::parse("t.wav", bytes.into()).unwrap();
        assert_eq!(src.info().audio().unwrap().channels, 2);
        let a = src.audio(0, 100, 48000).unwrap();
        assert!((a.channels[0][3] - s[6]).abs() < 1e-4);
        assert!((a.channels[1][3] - s[7]).abs() < 1e-4);
        assert_eq!(src.info().duration, Tick::from_units(100, 48000));
        assert_eq!(src.time_reference(), None);
        assert_eq!(src.info().start_timecode, None);
    }

    /// Insert a chunk before `data`.
    fn with_chunk(wav: &[u8], id: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut v = wav[..36].to_vec();
        v.extend_from_slice(id);
        v.extend_from_slice(&(body.len() as u32).to_le_bytes());
        v.extend_from_slice(body);
        if body.len() % 2 == 1 {
            v.push(0);
        }
        v.extend_from_slice(&wav[36..]);
        let riff = (v.len() - 8) as u32;
        v[4..8].copy_from_slice(&riff.to_le_bytes());
        v
    }

    /// A file made to grow past 4 GB says how long its samples are in `ds64`; what follows them is not sound.
    #[test]
    fn rf64_ends_where_its_samples_do() {
        let mut wav = write_wav16(&[0.5; 100], 1, 48_000);
        wav.extend_from_slice(b"LIST");
        wav.extend_from_slice(&64u32.to_le_bytes());
        wav.extend_from_slice(&[0x7F; 64]);
        let ds64: Vec<u8> = [0u64, 200, 100].iter().flat_map(|n| n.to_le_bytes()).chain([0; 4]).collect();
        let mut rf64 = with_chunk(&wav, b"ds64", &ds64);
        rf64[..4].copy_from_slice(b"RF64");
        let data = rf64.windows(4).position(|w| w == b"data").unwrap();
        rf64[data + 4..data + 8].copy_from_slice(&u32::MAX.to_le_bytes());
        let src = WavSource::parse("long.wav", rf64.into()).unwrap();
        assert_eq!(src.info().duration, Tick::from_units(100, 48_000));
        assert_eq!(src.audio(100, 32, 48_000).unwrap().channels[0], vec![0.0; 32]);
    }

    /// A chunk that says it is longer than any file ends the reading.
    #[test]
    fn a_chunk_of_an_impossible_length_is_left() {
        for id in [b"iXML", b"kmus", b"LIST"] {
            let mut wav = write_wav16(&[0.5; 100], 1, 48_000);
            wav.extend_from_slice(id);
            wav.extend_from_slice(&(u32::MAX - 7).to_le_bytes());
            wav.extend_from_slice(&[0; 32]);
            assert_eq!(WavSource::parse("t.wav", wav.into()).unwrap().info().duration, Tick::from_units(100, 48_000));
        }
    }

    #[test]
    fn bwf_time_reference_from_bext() {
        let wav = write_wav16(&[0.0; 96], 2, 48_000);
        // 01:00:00:00 at 23.976 fps: 86 400 frames of 2002 samples
        let tr: u64 = 86_400 * 2002;
        let mut bext = vec![0u8; 602];
        bext[338..342].copy_from_slice(&(tr as u32).to_le_bytes());
        bext[342..346].copy_from_slice(&((tr >> 32) as u32).to_le_bytes());
        let src = WavSource::parse("bwf.wav", with_chunk(&wav, b"bext", &bext).into()).unwrap();
        assert_eq!(src.time_reference(), Some(tr));
        assert_eq!(src.info().frame_rate(), kition_media_time::FrameRate::FPS_23_976);
        assert_eq!(src.info().start_timecode, Some(86_400));
        assert_eq!(src.info().container, "Broadcast WAV");
        // the audio is unaffected
        assert_eq!(src.info().duration, Tick::from_units(48, 48_000));
    }

    #[test]
    fn bwf_time_reference_from_ixml_and_large_values() {
        let wav = write_wav16(&[0.0; 4], 1, 48_000);
        let tr: u64 = (1 << 32) + 5;
        let xml = format!(
            "<?xml version=\"1.0\"?><BWFXML><BEXT><BWF_TIME_REFERENCE_LOW>{}</BWF_TIME_REFERENCE_LOW><BWF_TIME_REFERENCE_HIGH>{}</BWF_TIME_REFERENCE_HIGH></BEXT></BWFXML>",
            tr & 0xFFFF_FFFF,
            tr >> 32
        );
        let src = WavSource::parse("ixml.wav", with_chunk(&wav, b"iXML", xml.as_bytes()).into()).unwrap();
        assert_eq!(src.time_reference(), Some(tr));
        // a short bext (no TimeReference) is ignored
        let src = WavSource::parse("short.wav", with_chunk(&wav, b"bext", &[0u8; 100]).into()).unwrap();
        assert_eq!(src.time_reference(), None);
    }
}
