//! Audio decoding to interleaved f32 PCM.
//!
//! Opus (Ogg, WebM / Matroska) uses our own decoder; everything else — MP3, AAC (M4A / MP4 / MOV /
//! ADTS), ALAC, FLAC, WAV, AIFF, CAF, Vorbis, PCM in MP4 / Matroska — goes through symphonia
//! (MPL-2.0, used unmodified), with gapless trimming on.

use std::io::Cursor;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{CODEC_TYPE_NULL, DecoderOptions};
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::{MediaSourceStream, MediaSourceStreamOptions};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

use crate::{Bytes, Container, MediaError, Result, claims};

/// Decoded audio: interleaved f32 samples in −1..1.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Pcm {
    pub rate: u32,
    pub channels: u16,
    pub samples: Vec<f32>,
}

impl Pcm {
    /// Sample frames (samples per channel).
    pub fn frames(&self) -> usize {
        self.samples.len() / self.channels.max(1) as usize
    }
    pub fn duration(&self) -> f64 {
        self.frames() as f64 / self.rate.max(1) as f64
    }
    /// Sample `frame` of channel `ch` (0 past the end).
    pub fn at(&self, frame: usize, ch: usize) -> f32 {
        let c = self.channels.max(1) as usize;
        self.samples.get(frame * c + ch.min(c - 1)).copied().unwrap_or(0.0)
    }
    /// Root-mean-square level over all samples.
    pub fn rms(&self) -> f32 {
        if self.samples.is_empty() {
            return 0.0;
        }
        (self.samples.iter().map(|s| s * s).sum::<f32>() / self.samples.len() as f32).sqrt()
    }

    /// Takes a decoded Opus packet, its channels in the order of WAV: `order` says where each is.
    fn push_planar(planes: &[Vec<f32>], order: Option<&[usize]>, out: &mut Vec<f32>, limit: Limit) -> Result<()> {
        let n = planes.iter().map(Vec::len).min().unwrap_or(0);
        limit.make_room(out, n * planes.len(), 48_000, planes.len())?;
        for i in 0..n {
            for (at, p) in planes.iter().enumerate() {
                out.push(order.and_then(|order| planes.get(*order.get(at)?)).unwrap_or(p)[i]);
            }
        }
        Ok(())
    }
}

/// The longest sound to decode, in seconds; `None` is as long as it is.
#[derive(Clone, Copy)]
struct Limit(Option<f64>);

impl Limit {
    /// Makes room for `more` samples, unless there are too many then. A second over the limit is decoded
    /// yet, because what an encoder added at the ends is cut off afterwards.
    fn make_room(self, out: &mut Vec<f32>, more: usize, rate: u32, channels: usize) -> Result<()> {
        if self.0.is_some_and(|seconds| seconds_of(out.len() + more, rate, channels) > seconds.max(0.0) + 1.0) {
            return Err(MediaError::TooLong);
        }
        out.try_reserve(more).map_err(|_| MediaError::TooLong)
    }
}

fn seconds_of(samples: usize, rate: u32, channels: usize) -> f64 {
    (samples / channels.max(1)) as f64 / f64::from(rate.max(1))
}

/// Bytes as a symphonia source without copying them.
struct Shared(Bytes);

impl AsRef<[u8]> for Shared {
    fn as_ref(&self) -> &[u8] {
        &self.0
    }
}

/// Decode the audio of `bytes` (an audio file, or the audio track of a video) to PCM, however long it is.
pub fn decode(bytes: &Bytes) -> Result<Pcm> {
    decode_up_to(bytes, Limit(None))
}

/// As [`decode`], for a file from anywhere: [`MediaError::TooLong`] when it holds more than `seconds` of
/// sound. Silence takes hardly any bytes, and a header may say anything, so the sound is counted while it
/// is decoded, and no more than a second beyond the limit ever is. A file of numbers with a point may
/// hold any of them: here each sample is one, 0 in place of what is not a number, and none is beyond
/// [`LOUDEST`].
pub fn decode_within(bytes: &Bytes, seconds: f64) -> Result<Pcm> {
    let mut pcm = decode_up_to(bytes, Limit(Some(seconds)))?;
    if pcm.duration() > seconds {
        return Err(MediaError::TooLong);
    }
    for sample in &mut pcm.samples {
        *sample = if sample.is_nan() { 0.0 } else { sample.clamp(-LOUDEST, LOUDEST) };
    }
    Ok(pcm)
}

/// The most a sample of [`decode_within`] is, either way: 60 dB above full scale.
pub const LOUDEST: f32 = 1_000.0;

fn decode_up_to(bytes: &Bytes, limit: Limit) -> Result<Pcm> {
    match Container::sniff(bytes) {
        Container::Asf => Err(MediaError::Unsupported("Windows Media Audio (WMA)".into())),
        Container::Ogg => match decode_ogg_opus(bytes, limit) {
            Some(r) => r,
            None => decode_symphonia(bytes, "ogg", limit),
        },
        Container::Matroska => match decode_mkv_opus(bytes, limit) {
            Some(r) => r,
            None => decode_symphonia(bytes, "mkv", limit),
        },
        Container::Mp4 => {
            let mut pcm = decode_symphonia(bytes, "mp4", limit)?;
            if let Some(range) = aac_presentation(bytes, &pcm) {
                pcm.samples.copy_within(range.clone(), 0);
                pcm.samples.truncate(range.len());
            }
            Ok(pcm)
        }
        c => decode_symphonia(bytes, c.name(), limit),
    }
}

/// A single normal-speed edit selects the audible part of an AAC track.
/// Apply it only to complete, untrimmed AAC-LC output, never twice if a
/// decoder has already removed delay or dropped a packet.
fn aac_presentation(bytes: &Bytes, pcm: &Pcm) -> Option<std::ops::Range<usize>> {
    use kition_media_isobmff::{CodecConfig, TrackKind};
    let movie = kition_media_isobmff::open(bytes.as_slice()).ok()?;
    let mut tracks = movie.tracks.iter().filter(|t| t.kind == TrackKind::Audio);
    let t = tracks.next()?;
    let [edit] = t.edits.as_slice() else { return None };
    let channels = usize::from(pcm.channels);
    if movie.timescale == 0
        || tracks.next().is_some()
        || !matches!(t.codec(), Some(CodecConfig::Aac(_)))
        || t.timescale != pcm.rate
        || edit.media_rate != 0x10000
        || edit.segment_duration == 0
        || t.samples.len().checked_mul(1024)?.checked_mul(channels)? != pcm.samples.len()
    {
        return None;
    }
    let start = usize::try_from(edit.media_time).ok()?.checked_mul(channels)?;
    let frames = (u128::from(edit.segment_duration) * u128::from(pcm.rate) + u128::from(movie.timescale / 2)) / u128::from(movie.timescale);
    let end = start.checked_add(usize::try_from(frames).ok()?.checked_mul(channels)?)?.min(pcm.samples.len());
    (start < end).then_some(start..end)
}

/// Ogg Opus with our decoder; `None` when the file holds no Opus stream.
fn decode_ogg_opus(bytes: &Bytes, limit: Limit) -> Option<Result<Pcm>> {
    let src: &[u8] = bytes;
    let file = kition_media_ogg::open(src).ok()?;
    let s = file.stream_of(kition_media_ogg::Codec::Opus)?;
    let stream = file.streams.get(s)?;
    Some((|| {
        let head = stream.headers.first().ok_or(MediaError::Corrupt("Opus header missing".into()))?;
        let mut dec = kition_media_opus::Decoder::new(head).map_err(|e| MediaError::Corrupt(e.to_string()))?;
        dec.set_trim_pre_skip(true);
        let channels = dec.channels() as u16;
        let order = dec.head().wav_order();
        let timing = kition_media_ogg::OpusTiming::of(stream, dec.pre_skip() as u32);
        // End trimming (RFC 7845 §4.5): what comes after this many samples is not heard.
        let total = timing.total.max(0) as usize * channels.max(1) as usize;
        let mut out = Vec::new();
        for i in 0..stream.packets.len() {
            if total > 0 && out.len() >= total {
                break;
            }
            let Ok(p) = file.read_packet(src, s, i) else { continue };
            match dec.decode(Some(&p)) {
                Ok(planes) => Pcm::push_planar(&planes, order, &mut out, limit)?,
                Err(e) => log::debug!("opus packet {i}: {e}"),
            }
        }
        if total > 0 && total < out.len() {
            out.truncate(total);
        }
        Ok(Pcm { rate: 48_000, channels, samples: out })
    })())
}

/// WebM / Matroska Opus with our decoder; `None` when there is no Opus track.
fn decode_mkv_opus(bytes: &Bytes, limit: Limit) -> Option<Result<Pcm>> {
    let src: &[u8] = bytes;
    let file = kition_media_matroska::open(src).ok()?;
    let (ti, head) = file.tracks.iter().enumerate().find_map(|(i, t)| match &t.codec {
        kition_media_matroska::Codec::Opus { head } => Some((i, head.clone())),
        _ => None,
    })?;
    Some((|| {
        let mut dec = kition_media_opus::Decoder::new(&head).map_err(|e| MediaError::Corrupt(e.to_string()))?;
        dec.set_trim_pre_skip(true);
        let channels = dec.channels() as u16;
        let order = dec.head().wav_order();
        let mut out = Vec::new();
        let samples = file.tracks.get(ti).map(|t| t.samples.as_slice()).unwrap_or_default();
        // Where the block starts in `out`: what an encoder added at an end of it is not heard.
        let mut start = 0;
        for (i, sample) in samples.iter().enumerate() {
            if sample.lace == 0 {
                start = out.len();
            }
            if let Ok(p) = file.read_sample(src, ti, i) {
                match dec.decode(Some(&p)) {
                    Ok(planes) => Pcm::push_planar(&planes, order, &mut out, limit)?,
                    Err(e) => log::debug!("opus packet {i}: {e}"),
                }
            }
            if samples.get(i + 1).is_none_or(|next| next.lace == 0) {
                cut_padding(&mut out, start, sample.discard_padding_ns, usize::from(channels));
            }
        }
        Ok(Pcm { rate: 48_000, channels, samples: out })
    })())
}

/// Takes the silence an encoder added to a block out of what it was decoded to, from `start` on: at its
/// end, or at its start when `padding` (nanoseconds) is negative.
fn cut_padding(out: &mut Vec<f32>, start: usize, padding: i64, channels: usize) {
    let frames = (u128::from(padding.unsigned_abs()) * 48_000 + 500_000_000) / 1_000_000_000;
    let samples = usize::try_from(frames).unwrap_or(usize::MAX).saturating_mul(channels).min(out.len() - start);
    if padding < 0 {
        out.drain(start..start + samples);
    } else {
        out.truncate(out.len() - samples);
    }
}

fn sym_err(e: SymError) -> MediaError {
    match e {
        SymError::Unsupported(what) => MediaError::Unsupported(what.to_string()),
        other => MediaError::Corrupt(other.to_string()),
    }
}

/// Runs a reader that is not ours. It is only given what [`claims`] let through; where it stops at
/// something else it did not expect, that is an error of the file and not of the program.
fn guarded<T>(read: impl FnOnce() -> Result<T>) -> Result<T> {
    let answer = std::panic::catch_unwind(std::panic::AssertUnwindSafe(read));
    answer.unwrap_or_else(|_| Err(MediaError::Corrupt("the sound is not as its header says".into())))
}

fn decode_symphonia(bytes: &Bytes, ext: &str, limit: Limit) -> Result<Pcm> {
    claims::container(bytes)?;
    guarded(|| read_symphonia(bytes, ext, limit))
}

fn read_symphonia(bytes: &Bytes, ext: &str, limit: Limit) -> Result<Pcm> {
    let mss = MediaSourceStream::new(Box::new(Cursor::new(Shared(bytes.clone()))), MediaSourceStreamOptions::default());
    let mut hint = Hint::new();
    match ext {
        "unknown" => {}
        "mp4" => {
            hint.with_extension("mp4");
        }
        e => {
            hint.with_extension(e);
        }
    }
    let opts = FormatOptions { enable_gapless: true, ..Default::default() };
    let probed = symphonia::default::get_probe().format(&hint, mss, &opts, &MetadataOptions::default()).map_err(|e| match e {
        SymError::Unsupported(_) => MediaError::Unsupported("this audio format".into()),
        other => sym_err(other),
    })?;
    let mut format = probed.format;
    let codecs = symphonia::default::get_codecs();
    // The first track we can decode (a video's audio track follows its video track).
    let mut found = None;
    for t in format.tracks().iter().filter(|t| codecs.get_codec(t.codec_params.codec).is_some()) {
        claims::codec(&t.codec_params)?;
        if let Ok(decoder) = codecs.make(&t.codec_params, &DecoderOptions::default()) {
            found = Some((t.id, decoder));
            break;
        }
    }
    let (track_id, mut decoder) = found.ok_or(MediaError::Missing("audio track we can decode"))?;
    let mut out: Vec<f32> = Vec::new();
    let mut rate = 0;
    let mut channels = 0u16;
    let mut buf: Option<SampleBuffer<f32>> = None;
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymError::IoError(_)) | Err(SymError::ResetRequired) => break,
            Err(SymError::DecodeError(e)) => {
                log::debug!("audio demux: {e}");
                continue;
            }
            Err(e) => {
                if out.is_empty() {
                    return Err(sym_err(e));
                }
                break;
            }
        };
        if packet.track_id() != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec = *decoded.spec();
                let ch = spec.channels.count() as u16;
                if rate == 0 {
                    if spec.rate > claims::MOST_RATE {
                        return Err(MediaError::Corrupt("no sound has so many samples a second".into()));
                    }
                    rate = spec.rate;
                    channels = ch;
                }
                if ch != channels || decoded.frames() == 0 {
                    continue;
                }
                let need = decoded.capacity() as u64;
                if buf.as_ref().is_none_or(|b| (b.capacity() as u64) < need * ch as u64) {
                    buf = Some(SampleBuffer::<f32>::new(need, spec));
                }
                if let Some(b) = buf.as_mut() {
                    b.copy_interleaved_ref(decoded);
                    limit.make_room(&mut out, b.samples().len(), rate, usize::from(channels))?;
                    out.extend_from_slice(b.samples());
                }
            }
            Err(SymError::DecodeError(e)) => log::debug!("audio decode: {e}"),
            Err(SymError::IoError(_)) => continue,
            Err(e) => {
                if out.is_empty() {
                    return Err(sym_err(e));
                }
                break;
            }
        }
    }
    if rate == 0 {
        return Err(MediaError::Corrupt("no audio could be decoded".into()));
    }
    Ok(Pcm { rate, channels: channels.max(1), samples: out })
}

/// Sample rate, channels and frame count from symphonia's container probe (no decoding).
pub(crate) fn probe_symphonia(bytes: &Bytes, ext: &str) -> Option<(String, u32, u16, Option<u64>)> {
    claims::container(bytes).ok()?;
    guarded(|| Ok(ask_symphonia(bytes, ext))).ok()?
}

fn ask_symphonia(bytes: &Bytes, ext: &str) -> Option<(String, u32, u16, Option<u64>)> {
    let mss = MediaSourceStream::new(Box::new(Cursor::new(Shared(bytes.clone()))), MediaSourceStreamOptions::default());
    let mut hint = Hint::new();
    if ext != "unknown" {
        hint.with_extension(ext);
    }
    let opts = FormatOptions { enable_gapless: true, ..Default::default() };
    let probed = symphonia::default::get_probe().format(&hint, mss, &opts, &MetadataOptions::default()).ok()?;
    let codecs = symphonia::default::get_codecs();
    let t = probed.format.tracks().iter().find(|t| t.codec_params.codec != CODEC_TYPE_NULL)?;
    let p = &t.codec_params;
    let name = codecs.get_codec(p.codec).map(|d| d.short_name.to_string()).unwrap_or_else(|| "unknown".into());
    Some((name, p.sample_rate.unwrap_or(0), p.channels.map(|c| c.count() as u16).unwrap_or(0), p.n_frames))
}

/// Interleaved PCM resampled (linear) to `rate`.
pub fn resample(pcm: &Pcm, rate: u32) -> Pcm {
    if pcm.rate == rate || pcm.rate == 0 || rate == 0 {
        return pcm.clone();
    }
    let c = pcm.channels.max(1) as usize;
    let n_in = pcm.frames();
    let n_out = (n_in as u64 * rate as u64 / pcm.rate as u64) as usize;
    let step = pcm.rate as f64 / rate as f64;
    let mut out = Vec::with_capacity(n_out * c);
    for i in 0..n_out {
        let x = i as f64 * step;
        let k = x as usize;
        let f = (x - k as f64) as f32;
        for ch in 0..c {
            let a = pcm.at(k, ch);
            let b = if k + 1 < n_in { pcm.at(k + 1, ch) } else { a };
            out.push(a + (b - a) * f);
        }
    }
    Pcm { rate, channels: pcm.channels, samples: out }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resample_keeps_duration_and_shape() {
        let pcm = Pcm { rate: 100, channels: 1, samples: (0..100).map(|i| i as f32 / 100.0).collect() };
        let r = resample(&pcm, 200);
        assert_eq!(r.frames(), 200);
        assert!((r.duration() - 1.0).abs() < 1e-9);
        assert!((r.at(101, 0) - 0.505).abs() < 1e-3);
    }

    #[test]
    fn wma_is_reported_unsupported() {
        let mut b = crate::ASF_HEADER.to_vec();
        b.extend_from_slice(&[0; 64]);
        assert!(matches!(decode(&std::sync::Arc::new(b)), Err(MediaError::Unsupported(_))));
    }
}

#[cfg(test)]
mod waveform {
    use super::*;

    #[test]
    fn stereo_probe_and_decode_agree_on_clock_and_order() -> Result<()> {
        let mut wav = b"RIFF".to_vec();
        wav.extend(68_u32.to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16_u32.to_le_bytes());
        wav.extend(1_u16.to_le_bytes());
        wav.extend(2_u16.to_le_bytes());
        wav.extend(8000_u32.to_le_bytes());
        wav.extend(32000_u32.to_le_bytes());
        wav.extend(4_u16.to_le_bytes());
        wav.extend(16_u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend(32_u32.to_le_bytes());
        for i in 0..8_i16 {
            wav.extend((i * 4096).to_le_bytes());
            wav.extend((-i * 4096).to_le_bytes());
        }
        let bytes = std::sync::Arc::new(wav);
        let info = crate::probe(&bytes)?;
        assert_eq!(info.duration_ms, 1);
        let audio = info.audio.ok_or(MediaError::Missing("audio"))?;
        assert_eq!((audio.sample_rate, audio.channels), (8000, 2));
        let pcm = decode(&bytes)?;
        assert_eq!((pcm.rate, pcm.channels, pcm.frames()), (8000, 2, 8));
        for i in 0..8 {
            assert_eq!([pcm.at(i, 0), pcm.at(i, 1)], [i as f32 / 8.0, -(i as f32) / 8.0]);
        }
        Ok(())
    }
}
