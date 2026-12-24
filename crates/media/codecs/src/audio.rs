//! Files of sound alone, and sound at another rate. The decoders are in `kition-media-sound`.

use std::sync::Arc;

use kition_media_frame::{AudioBuffer, VideoFrame};
use kition_media_sound::FileReader;
use kition_media_source::{AudioStreamInfo, FrameRequest, MediaError, MediaInfo, MediaKind, MediaSource, SharedSource};
use kition_media_time::Tick;

use crate::{CodecError, Result};

/// Whether AC-3 audio decodes (our ATSC A/52 decoder).
pub const AC3_DECODER: bool = true;

/// Resample-read `frames` from planar source audio at `src_rate` into a buffer at `rate`,
/// starting at output sample `start` (linear interpolation; the audio crate adds sinc later).
pub fn read_resampled(src: &[Vec<f32>], src_rate: u32, start: i64, frames: usize, rate: u32) -> AudioBuffer {
    let ch = src.len().max(1);
    let mut out = AudioBuffer::silence(rate, ch, frames);
    let total = src.first().map_or(0, Vec::len);
    let ratio = src_rate as f64 / rate as f64;
    for i in 0..frames {
        let pos = (start + i as i64) as f64 * ratio;
        if pos < 0.0 {
            continue;
        }
        let i0 = pos.floor() as usize;
        if i0 >= total {
            break;
        }
        let f = (pos - i0 as f64) as f32;
        for (c, s) in src.iter().enumerate() {
            let a = s[i0];
            let b = s.get(i0 + 1).copied().unwrap_or(a);
            out.channels[c][i] = a + (b - a) * f;
        }
    }
    out
}

/// A file of sound alone decoded fully into memory (such files are small next to video): MP3, FLAC, WAV, AIFF,
/// CAF, AAC in ADTS, and FLAC or Vorbis in Ogg. [`crate::open_bytes`] opens M4A and everything else.
pub struct AudioFileSource {
    info: MediaInfo,
    rate: u32,
    samples: Vec<Vec<f32>>,
}

impl AudioFileSource {
    pub fn decode(name: &str, bytes: Arc<[u8]>) -> Result<Self> {
        let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
        // What an encoder added at the ends stays in, as the times of a film's clips are counted.
        let mut file = FileReader::open(bytes.clone(), &ext, false)?;
        let mut rate = 0;
        let mut samples: Vec<Vec<f32>> = Vec::new();
        while let Some(packet) = file.read()? {
            if samples.is_empty() {
                rate = file.rate();
                samples = vec![Vec::new(); packet.len()];
            }
            if packet.len() == samples.len() {
                for (all, one) in samples.iter_mut().zip(packet) {
                    all.extend(one);
                }
            }
        }
        let frames = samples.first().map(Vec::len).filter(|_| rate > 0).ok_or_else(|| CodecError::Decode("no audio decoded".into()))?;
        let info = MediaInfo {
            name: name.to_string(),
            kind: MediaKind::AudioOnly,
            duration: Tick::from_units(frames as i64, rate as i64),
            video: None,
            audio_streams: vec![AudioStreamInfo {
                sample_rate: rate,
                channels: samples.len() as u32,
                codec: file.codec().to_uppercase(),
                bits_per_sample: file.bits_per_sample(),
            }],
            container: ext.to_uppercase(),
            start_timecode: None,
            file_size: Some(bytes.len() as u64),
        };
        Ok(Self { info, rate, samples })
    }
}

impl MediaSource for AudioFileSource {
    fn info(&self) -> &MediaInfo {
        &self.info
    }
    fn video_frame(&self, _req: FrameRequest) -> std::result::Result<Arc<VideoFrame>, MediaError> {
        Err(MediaError::NoStream("video"))
    }
    fn audio(&self, start: i64, frames: usize, sample_rate: u32) -> std::result::Result<AudioBuffer, MediaError> {
        Ok(read_resampled(&self.samples, self.rate, start, frames, sample_rate))
    }
}

pub fn opener(name: &str, bytes: Arc<[u8]>) -> Option<std::result::Result<SharedSource, MediaError>> {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    if !matches!(ext.as_str(), "mp3" | "mp2" | "flac" | "ogg" | "oga" | "aif" | "aiff" | "aifc") {
        return None;
    }
    Some(AudioFileSource::decode(name, bytes).map(|s| Arc::new(s) as SharedSource).map_err(Into::into))
}
