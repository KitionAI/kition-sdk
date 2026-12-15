//! Assemble complete, constant-rate AVC shots with a sample-aligned WAV or AAC mix.
//! Elementary video bytes are copied unless the caller requests a different size.
//! All paths are supplied by the host. No child processes are started.

mod audio;
mod dsp;
pub use dsp::{Dsp, Wave, process_signal, wave};
mod captions;
pub use captions::{Captions, Cue};
mod frames;
mod sheet;
pub use sheet::{Sheet, raw_sheet, sheet};
mod master;
pub use master::{Levels, Master, master};
mod mix;
mod soundtrack;
pub use soundtrack::{Soundtrack, clip_sound};
mod rate;
pub use mix::{AudioCue, MixPlan, mix};
pub use rate::MAX_SAMPLES;
mod samples;
pub use samples::{BlackOptions, Filter, Format, SampleOptions, SampleReport, black, recording, samples, texture};

pub use frames::{Card, Cut, MovieWriter, RawFrames, composite_rgba, cut, encode_frames, encode_images, encode_layers, encode_still};
use kition_media_isobmff::{
    self as mp4, Brand, ByteSource, CodecConfig, Edit, Mp4Writer, SampleEntry, Track, TrackConfig, TrackKind, WriteSample, WriterOptions,
};
use serde::Serialize;
use std::io::{Read, Seek, Write};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(&'static str),
    #[error(transparent)]
    Container(#[from] mp4::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Audio(#[from] kition_media_aac::Error),
    #[error(transparent)]
    Source(#[from] kition_media_source::MediaError),
    #[error(transparent)]
    Decode(#[from] kition_media_h264::Error),
    #[error(transparent)]
    Encode(#[from] kition_media_h264enc::Error),
    #[error(transparent)]
    Image(#[from] image::ImageError),
}
use Error::Invalid;
type Result<T> = std::result::Result<T, Error>;

/// The movie track uses one frame per `step` ticks of the media clock.
#[derive(Clone, Copy, Debug)]
struct Clock {
    scale: u32,
    step: u32,
}

impl Clock {
    fn duration(self, frames: u64) -> Result<u64> {
        frames.checked_mul(u64::from(self.step)).ok_or(Invalid("video duration overflow"))
    }

    fn audio_frames(self, frames: u64, rate: u32) -> Result<u64> {
        let units = u128::from(self.duration(frames)?) * u128::from(rate);
        u64::try_from((units + u128::from(self.scale / 2)) / u128::from(self.scale)).map_err(|_| Invalid("audio duration overflow"))
    }
}

struct Shot<S> {
    data: S,
    video: Track,
    track_count: usize,
    metadata: mp4::Metadata,
    captions: Option<Captions>,
    clock: Clock,
}

fn track(movie: &mp4::Mp4File, kind: TrackKind) -> Result<&Track> {
    let mut tracks = movie.tracks.iter().filter(|t| t.kind == kind);
    let t = tracks.next().ok_or(Invalid("requested track is absent"))?;
    if tracks.next().is_some() || t.entries.len() != 1 || t.timescale == 0 || t.samples.is_empty() || movie.timescale == 0 {
        return Err(Invalid("expected one nonempty track with a single sample description and a valid clock"));
    }
    if !matches!(t.edits.as_slice(), [] | [Edit { media_time: 0.., media_rate: 65536, .. }]) {
        return Err(Invalid("complex edit lists are unsupported"));
    }
    Ok(t)
}

fn packet<S: ByteSource>(data: &S, sample: &mp4::Sample) -> Result<Vec<u8>> {
    if sample.size == 0 || sample.size > 128 * 1024 * 1024 || data.len().saturating_sub(sample.offset) < u64::from(sample.size) {
        return Err(Invalid("truncated or oversized packet"));
    }
    let mut bytes = vec![0; sample.size as usize];
    data.read_at(sample.offset, &mut bytes)?;
    Ok(bytes)
}

impl<S: ByteSource> Shot<S> {
    fn open(data: S) -> Result<Self> {
        let movie = mp4::open(&data)?;
        let t = track(&movie, TrackKind::Video)?;
        let first = &t.samples[0];
        let step = first.duration;
        let clock = Clock { scale: t.timescale, step };
        if !matches!(t.codec(), Some(CodecConfig::Avc(_))) || t.video().is_none() || t.matrix != [65536, 0, 0, 0, 65536, 0, 0, 0, 1 << 30] {
            return Err(Invalid("expected an unrotated H.264 video"));
        }
        if !first.is_sync || step == 0 || t.presentation_pts(0) != Some(0) {
            return Err(Invalid("each shot must start on a sync frame at presentation time zero"));
        }
        // Decode order can differ from presentation order. Require a permutation of
        // all frames and a continuous decode clock, including the final B frames.
        let mut seen = vec![false; t.samples.len()];
        for (i, s) in t.samples.iter().enumerate() {
            let pts = s.pts.checked_add(t.edit_offset).ok_or(Invalid("presentation timestamp overflow"))?;
            let frame = usize::try_from(pts / i64::from(step)).ok().and_then(|j| seen.get_mut(j));
            if s.description_index != 1
                || s.duration != step
                || s.dts < 0
                || s.dts as u64 != clock.duration(i as u64)?
                || pts % i64::from(step) != 0
                || frame.is_none_or(|item| std::mem::replace(item, true))
            {
                return Err(Invalid("expected continuous constant-rate timestamps with no missing or repeated frames"));
            }
        }
        if let Some(edit) = t.edits.first() {
            let full = u128::from(clock.duration(t.samples.len() as u64)?) * u128::from(movie.timescale);
            if full.abs_diff(u128::from(edit.segment_duration) * u128::from(t.timescale)) >= u128::from(t.timescale) {
                return Err(Invalid("trimmed edits cannot be copied as complete shots"));
            }
        }
        let track_count = movie.tracks.len();
        let captions = Captions::read(&data, &movie)?;
        let video = movie.tracks.into_iter().find(|t| t.kind == TrackKind::Video).ok_or(Invalid("missing video"))?;
        Ok(Self { data, video, clock, track_count, captions, metadata: movie.metadata })
    }
}

/// Optional replacement mix. Original shot audio is intentionally discarded.
pub enum Mix {
    Wav {
        wav: std::sync::Arc<[u8]>,
        bitrate: Option<u32>,
    },
    /// Copy one complete AAC-LC track from an MP4, including its priming.
    Aac(Box<dyn ByteSource + Send + Sync>),
}

#[derive(Default)]
pub struct Assembly {
    pub mix: Option<Mix>,
    pub audio_language: Option<String>,
    pub captions: Option<Captions>,
    pub cover_png: Option<Vec<u8>>,
    pub level: Option<u8>,
    pub max_kbps: Option<u32>,
    pub key_interval: Option<u32>,
    /// Encode a new AVC picture at this size. None means exact packet copy.
    pub size: Option<[u32; 2]>,
    pub quality: Option<u8>,
    pub metadata: Vec<(String, String)>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub frames: u64,
    pub width: u16,
    pub height: u16,
    pub duration: f64,
    pub copied_video: bool,
    pub audio_frames: u64,
}

struct Output<W: Write + Seek> {
    mux: Mp4Writer<W>,
    video: usize,
    audio: Option<audio::Soundtrack>,
    clock: Clock,
    report: Report,
}

impl<W: Write + Seek + Read> Output<W> {
    fn new(dest: W, entry: SampleEntry, clock: Clock, frames: u64, delay: i64, options: Assembly, copy: bool) -> Result<Self> {
        let desc = entry.video.as_ref().ok_or(Invalid("missing picture dimensions"))?;
        let duration = clock.duration(frames)?;
        let mut report = Report {
            frames: 0,
            width: desc.width,
            height: desc.height,
            duration: duration as f64 / clock.scale as f64,
            copied_video: copy,
            audio_frames: 0,
        };
        let mut opts = WriterOptions::new(Brand::Mp4);
        opts.movie_timescale = clock.scale;
        if options.metadata.iter().any(|(_, v)| v.len() > u16::MAX as usize) {
            return Err(Invalid("metadata field exceeds the MP4 text length limit"));
        }
        opts.metadata = options.metadata;
        if let Some(png) = options.cover_png {
            if png.len() > 16 * 1024 * 1024 || image::guess_format(&png)? != image::ImageFormat::Png {
                return Err(Invalid("expected a PNG cover up to 16 MiB"));
            }
            let (w, h) = image::ImageReader::with_format(std::io::Cursor::new(&png), image::ImageFormat::Png).into_dimensions()?;
            frames::dimensions([w, h])?;
            image::load_from_memory_with_format(&png, image::ImageFormat::Png)?;
            opts.cover_png = Some(png);
        }
        if let Some(lang) = &options.audio_language {
            captions::language(lang)?;
            if options.mix.is_none() {
                return Err(Invalid("audioLanguage requires audio"));
            }
        }
        let mut mux = Mp4Writer::new(dest, opts)?;
        let mut config = TrackConfig::new(entry, clock.scale);
        if delay != 0 {
            config.edits.push(Edit { segment_duration: duration, media_time: delay, media_rate: 65536 });
        }
        let video = mux.add_track(config)?;
        let audio = options.mix.map(|mix| audio::Soundtrack::new(&mut mux, clock, frames, mix, options.audio_language)).transpose()?;
        if let Some(sub) = options.captions {
            sub.write(&mut mux, clock.audio_frames(frames, 1000)?)?;
        }
        if let Some(sound) = &audio {
            report.audio_frames = sound.total;
        }
        Ok(Self { mux, video, audio, clock, report })
    }
    fn write(&mut self, bytes: &[u8], offset: i32, key: bool) -> Result<()> {
        self.mux.write_sample(self.video, WriteSample { data: bytes, duration: self.clock.step, composition_offset: offset, is_sync: key })?;
        self.report.frames += 1;
        if let Some(audio) = &mut self.audio {
            audio.write_until(&mut self.mux, self.clock.audio_frames(self.report.frames, audio.rate)?)?;
        }
        Ok(())
    }
    fn finish(mut self, expected: u64) -> Result<Report> {
        if self.report.frames != expected {
            return Err(Invalid("unexpected output frame count"));
        }
        if let Some(audio) = self.audio {
            audio.finish(&mut self.mux)?;
        }
        self.mux.finish_faststart()?;
        Ok(self.report)
    }
}

fn compatible(a: &SampleEntry, b: &SampleEntry) -> bool {
    let (Some(x), Some(y)) = (&a.video, &b.video) else {
        return false;
    };
    a.format == b.format
        && a.codec == b.codec
        && x.width == y.width
        && x.height == y.height
        && x.depth == y.depth
        && x.pixel_aspect.unwrap_or((1, 1)) == y.pixel_aspect.unwrap_or((1, 1))
        && x.clean_aperture == y.clean_aperture
        && x.field_info == y.field_info
        && x.mastering_display == y.mastering_display
        && x.content_light == y.content_light
        && (x.color.is_none() || y.color.is_none() || x.color == y.color)
}

/// Write an interleaved, fast-start MP4 to an empty, seekable destination.
/// Inputs may use different integer timescales for the same frame rate.
pub fn assemble<S: ByteSource, W: Read + Write + Seek>(inputs: Vec<S>, dest: W, options: Assembly) -> Result<Report> {
    let shots = inputs.into_iter().map(Shot::open).collect::<Result<Vec<_>>>()?;
    let first = shots.first().ok_or(Invalid("no shots"))?;
    let clock = first.clock;
    let mut entry = first.video.entries[0].clone();
    entry.bitrate = None;
    let mut total = 0u64;
    for shot in &shots {
        let other = &shot.video.entries[0];
        if u64::from(shot.clock.step) * u64::from(clock.scale) != u64::from(clock.step) * u64::from(shot.clock.scale) {
            return Err(Invalid("shot frame rates differ"));
        }
        if options.size.is_none() {
            if !compatible(&entry, other) {
                return Err(Invalid("incompatible AVC configurations or display properties"));
            }
            if let Some(v) = entry.video.as_mut()
                && v.color.is_none()
            {
                v.color = other.video.as_ref().and_then(|x| x.color.clone());
            }
        }
        total = total.checked_add(shot.video.samples.len() as u64).ok_or(Invalid("too many frames"))?;
    }
    if let Some(size) = options.size {
        return frames::resize(shots, dest, options, clock, total, size);
    }
    if options.quality.is_some() || options.level.is_some() || options.max_kbps.is_some() || options.key_interval.is_some() {
        return Err(Invalid("encoder settings require a target size"));
    }
    let delay = first.video.edit_offset.checked_neg().ok_or(Invalid("invalid edit offset"))?;
    let mut out = Output::new(dest, entry, clock, total, delay, options, true)?;
    for shot in shots {
        for s in &shot.video.samples {
            // Translate both the clock and the edit-list origin to those of the first shot.
            let relative = (i128::from(s.pts) + i128::from(shot.video.edit_offset) - i128::from(s.dts)) / i128::from(shot.clock.step);
            let offset = i32::try_from(relative * i128::from(clock.step) + i128::from(delay)).map_err(|_| Invalid("composition offset overflow"))?;
            out.write(&packet(&shot.data, s)?, offset, s.is_sync)?;
        }
    }
    out.finish(total)
}
