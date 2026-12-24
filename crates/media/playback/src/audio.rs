//! The sound of a whole file as interleaved f32 PCM.
//!
//! The decoders and the reader of sound files are those of `kition-media-sound`, with gapless trimming
//! on; MP4, QuickTime, Matroska and Ogg Opus files are read by our own readers.

use kition_media_sound::{Aac, Codec, Coded, Error, FileReader, PacketDecoder, claims, guarded};

use crate::{Bytes, Container, MediaError, Result};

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

    /// Takes a decoded packet, its channels in the order `order` says (as they are without one).
    fn push(planes: &[Vec<f32>], order: Option<&[usize]>, out: &mut Vec<f32>, limit: Limit, rate: u32) -> Result<()> {
        let n = planes.iter().map(Vec::len).min().unwrap_or(0);
        limit.make_room(out, n * planes.len(), rate, planes.len())?;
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

/// Bytes for a reader without copying them.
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
            None => read_file(bytes, "ogg", limit),
        },
        Container::Matroska => match decode_mkv_opus(bytes, limit) {
            Some(r) => r,
            None => {
                claims::container(bytes)?;
                guarded(|| read_matroska(bytes, limit))
            }
        },
        Container::Mp4 => {
            claims::container(bytes)?;
            guarded(|| read_mp4(bytes, limit))
        }
        c => read_file(bytes, c.name(), limit),
    }
}

/// A single normal-speed edit selects the audible part of the AAC or Opus track `t` that `pcm` is. Apply it
/// only to complete, untrimmed output, never twice if a decoder has already removed delay or dropped a packet.
fn presentation(movie: &kition_media_isobmff::Mp4File, t: &kition_media_isobmff::Track, pcm: &Pcm) -> Option<std::ops::Range<usize>> {
    use kition_media_isobmff::CodecConfig;
    let channels = usize::from(pcm.channels);
    if t.timescale != pcm.rate {
        return None;
    }
    match t.codec()? {
        // Each packet is 1,024 samples, and twice that when the core of HE-AAC is brought to its rate.
        CodecConfig::Aac(_) if [1024, 2048].iter().any(|n| t.samples.len().checked_mul(n * channels) == Some(pcm.samples.len())) => {}
        // A packet that is lost is made up for. Without an edit the header says what comes before the sound.
        CodecConfig::Opus(opus) if t.edits.is_empty() => {
            let start = (usize::from(opus.pre_skip) * channels).min(pcm.samples.len());
            return Some(start..pcm.samples.len());
        }
        CodecConfig::Opus(_) => {}
        _ => return None,
    }
    let [edit] = t.edits.as_slice() else { return None };
    if movie.timescale == 0 || edit.media_rate != 0x10000 || edit.segment_duration == 0 {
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
                Ok(planes) => Pcm::push(&planes, order, &mut out, limit, 48_000)?,
                Err(e) => log::debug!("opus packet {i}: {e}"),
            }
        }
        if total > 0 && total < out.len() {
            out.truncate(total);
        }
        Ok(Pcm { rate: 48_000, channels, samples: out })
    })())
}

/// WebM / Matroska Opus with our decoder; `None` when another sound comes first.
fn decode_mkv_opus(bytes: &Bytes, limit: Limit) -> Option<Result<Pcm>> {
    let src: &[u8] = bytes;
    let file = kition_media_matroska::open(src).ok()?;
    let (ti, first) = full_first(&file.tracks, |t| t.samples.is_empty()).find(|(_, t)| Coded::matroska(t).is_some())?;
    let kition_media_matroska::Codec::Opus { head } = &first.codec else { return None };
    Some((|| {
        let mut dec = kition_media_opus::Decoder::new(head).map_err(|e| MediaError::Corrupt(e.to_string()))?;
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
                    Ok(planes) => Pcm::push(&planes, order, &mut out, limit, 48_000)?,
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

/// A file of sound alone.
fn read_file(bytes: &Bytes, kind: &str, limit: Limit) -> Result<Pcm> {
    let mut file = FileReader::open(Shared(bytes.clone()), kind, true)?;
    let mut sound = Heard::new(limit);
    while let Some(packet) = file.read()? {
        sound.take(&packet, file.rate())?;
    }
    sound.done()
}

/// WebM / Matroska with a sound that is not Opus.
fn read_matroska(bytes: &Bytes, limit: Limit) -> Result<Pcm> {
    let src: &[u8] = bytes;
    let file = kition_media_matroska::open(src).map_err(|e| MediaError::Corrupt(e.to_string()))?;
    let tracks = full_first(&file.tracks, |t| t.samples.is_empty());
    let (track, mut decoder) = decoder_of(tracks.filter_map(|(at, t)| Some((at, Coded::matroska(t)?))))?;
    let mut sound = Heard::new(limit);
    for at in 0..file.tracks.get(track).map_or(0, |t| t.samples.len()) {
        let Ok(data) = file.read_sample(src, track, at) else { continue };
        if !sound.add(&mut decoder, &data)? {
            break;
        }
    }
    sound.done()
}

/// MP4 and QuickTime.
fn read_mp4(bytes: &Bytes, limit: Limit) -> Result<Pcm> {
    let file: &[u8] = bytes;
    let movie = kition_media_isobmff::open(file).map_err(|e| MediaError::Corrupt(e.to_string()))?;
    let coded = |t: &kition_media_isobmff::Track| t.audio().and_then(|audio| Coded::mp4(t.codec()?, audio.sample_rate, audio.channels));
    let tracks = full_first(&movie.tracks, |t| t.samples.is_empty());
    let (track, mut decoder) = decoder_of(tracks.filter_map(|(_, t)| Some((t, coded(t)?))))?;
    // One sample for each channel is a sample of the file when it is not compressed; those that follow one
    // another are decoded together.
    let plain = coded(track).is_some_and(|sound| matches!(sound.codec, Codec::Pcm(_) | Codec::Alaw | Codec::Mulaw));
    let together = if plain { 1 << 14 } else { 0 };
    let mut sound = Heard::new(limit);
    let mut samples = track.samples.iter().peekable();
    while let Some(first) = samples.next() {
        let mut end = first.offset.saturating_add(u64::from(first.size));
        while let Some(next) = samples.next_if(|next| next.offset == end && end - first.offset < together) {
            end = end.saturating_add(u64::from(next.size));
        }
        let place = usize::try_from(first.offset).ok().zip(usize::try_from(end).ok());
        let Some(data) = place.and_then(|(start, end)| file.get(start..end)) else { continue };
        if !sound.add(&mut decoder, data)? {
            break;
        }
    }
    let mut pcm = sound.done()?;
    if let Some(range) = presentation(&movie, track, &pcm) {
        pcm.samples.copy_within(range.clone(), 0);
        pcm.samples.truncate(range.len());
    }
    Ok(pcm)
}

/// The tracks of a film in its order, those that hold nothing last: an export leaves them out.
fn full_first<T>(tracks: &[T], is_empty: fn(&T) -> bool) -> impl Iterator<Item = (usize, &T)> {
    let those = move |empty| tracks.iter().enumerate().filter(move |(_, track)| is_empty(track) == empty);
    those(false).chain(those(true))
}

/// A decoder for the first track there is one for (a video's audio track follows its video track): the one an
/// export takes, too.
fn decoder_of<T>(tracks: impl Iterator<Item = (T, Coded)>) -> Result<(T, PacketDecoder)> {
    for (track, coded) in tracks {
        match coded.decoder(Aac::Theirs) {
            Ok(decoder) => return Ok((track, decoder)),
            Err(Error::Unsupported(_)) => {}
            Err(e) => return Err(e.into()),
        }
    }
    Err(Error::NoTrack.into())
}

/// What is heard of a file, packet after packet.
struct Heard {
    limit: Limit,
    pcm: Pcm,
}

impl Heard {
    fn new(limit: Limit) -> Self {
        Self { limit, pcm: Pcm::default() }
    }

    /// Decodes a packet. Answers whether those after it can be decoded.
    fn add(&mut self, decoder: &mut PacketDecoder, packet: &[u8]) -> Result<bool> {
        match decoder.decode(packet) {
            Ok(planes) => self.take(&planes, decoder.rate()).map(|()| true),
            Err(Error::Packet(_)) => Ok(true),
            Err(Error::Stopped) => Err(Error::Stopped.into()),
            Err(e) if self.pcm.samples.is_empty() => Err(e.into()),
            Err(_) => Ok(false),
        }
    }

    /// Takes a decoded packet, unless it has other channels than those before.
    fn take(&mut self, planes: &[Vec<f32>], rate: u32) -> Result<()> {
        if self.pcm.rate == 0 {
            if rate > claims::MOST_RATE {
                return Err(MediaError::Corrupt("no sound has so many samples a second".into()));
            }
            (self.pcm.rate, self.pcm.channels) = (rate, planes.len() as u16);
        }
        if planes.len() == usize::from(self.pcm.channels) {
            Pcm::push(planes, None, &mut self.pcm.samples, self.limit, self.pcm.rate)?;
        }
        Ok(())
    }

    fn done(self) -> Result<Pcm> {
        if self.pcm.rate == 0 {
            return Err(MediaError::Corrupt("no audio could be decoded".into()));
        }
        Ok(Pcm { channels: self.pcm.channels.max(1), ..self.pcm })
    }
}

/// What a file of sound alone says of itself (no decoding).
pub(crate) fn inspect(bytes: &Bytes, kind: &str) -> Option<kition_media_sound::FileInfo> {
    kition_media_sound::inspect(Shared(bytes.clone()), kind)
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
