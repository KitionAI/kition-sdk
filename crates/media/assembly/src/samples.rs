//! Inspect packet timing and payloads, or stream decoded pictures and PCM to a writer.
use super::*;
use image::{GrayImage, ImageEncoder, RgbImage, imageops::FilterType};
use kition_media_audio_dsp::LoudnessMeter;
use serde::Deserialize;
use sha2::{Digest, Sha256};

#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    #[default]
    Packets,
    Gray8,
    Rgb24,
    Rgba,
    Png,
    F32le,
}

/// Reconstruction kernel for a resized video frame.
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Filter {
    Bilinear,
    Bicubic,
    Lanczos3,
}

impl From<Filter> for FilterType {
    fn from(value: Filter) -> Self {
        match value {
            Filter::Bilinear => Self::Triangle,
            Filter::Bicubic => Self::CatmullRom,
            Filter::Lanczos3 => Self::Lanczos3,
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct SampleOptions {
    pub format: Format,
    pub filter: Option<Filter>,
    /// Select the AAC track for a packet-only report. PCM implies audio.
    pub audio: bool,
    pub sample_rate: Option<u32>,
    pub channels: Option<usize>,
    pub hashes: bool,
    pub start_frame: usize,
    pub count: Option<usize>,
    pub crop: Option<[u32; 4]>,
    pub size: Option<[u32; 2]>,
}

#[derive(Serialize)]
pub struct Packet {
    pub pts: i64,
    pub sha256: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleReport {
    pub codec: &'static str,
    pub track_count: usize,
    pub timescale: u32,
    pub duration: f64,
    pub start_time: f64,
    pub frames: u64,
    pub size: Option<[u32; 2]>,
    pub pixel_aspect: Option<(u32, u32)>,
    pub matrix: Option<u16>,
    pub pixel_format: Option<&'static str>,
    pub profile_idc: Option<u8>,
    pub level: Option<u8>,
    pub language: Option<String>,
    pub captions: Option<Captions>,
    pub cover_png_sha256: Option<String>,
    pub title: Option<String>,
    pub comment: Option<String>,
    pub frame_duration: Option<u32>,
    pub channels: Option<usize>,
    pub sample_rate: Option<u32>,
    pub integrated_lufs: Option<f64>,
    pub true_peak_dbtp: Option<f64>,
    pub sha256: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub packets: Vec<Packet>,
}

fn hash(data: &impl ByteSource, t: &Track, r: &mut SampleReport) -> Result<()> {
    let mut digest = Sha256::new();
    for s in &t.samples {
        let bytes = packet(data, s)?;
        digest.update(&bytes);
        let pts = s.pts.checked_add(t.edit_offset).ok_or(Invalid("packet timestamp overflow"))?;
        r.packets.push(Packet { pts, sha256: format!("{:x}", Sha256::digest(&bytes)) });
    }
    r.sha256 = Some(format!("{:x}", digest.finalize()));
    Ok(())
}

pub(super) fn audio_info(movie: &mp4::Mp4File, t: &Track) -> Result<(SampleReport, kition_media_aac::Decoder)> {
    let Some(CodecConfig::Aac(config)) = t.codec() else {
        return Err(Invalid("expected an AAC audio track"));
    };
    let dec = kition_media_aac::Decoder::new(&config.asc)?;
    let (rate, n) = (dec.sample_rate(), dec.channels());
    if rate != t.timescale || dec.sbr() || !(1..=2).contains(&n) {
        return Err(Invalid("expected mono or stereo AAC-LC at its native clock"));
    }
    let skip = t.edit_offset.unsigned_abs();
    let mut frames = t.duration.checked_sub(skip).ok_or(Invalid("invalid AAC priming"))?;
    if let Some(edit) = t.edits.first() {
        let exact = (u128::from(edit.segment_duration) * u128::from(rate) + u128::from(movie.timescale / 2)) / u128::from(movie.timescale);
        frames = frames.min(u64::try_from(exact).map_err(|_| Invalid("AAC duration overflow"))?);
    }
    let mut dts = 0i64;
    for s in &t.samples {
        if s.dts != dts || s.pts != dts || s.description_index != 1 || !(1..=1024).contains(&s.duration) {
            return Err(Invalid("discontinuous AAC samples"));
        }
        dts += i64::from(s.duration);
    }
    if dts as u64 != t.duration {
        // Some audio-only movies store the edited duration in mdhd. Accept
        // that layout only when the edit accounts for every priming sample.
        let edited = t
            .edits
            .first()
            .is_some_and(|e| u128::from(e.segment_duration) * u128::from(rate) == u128::from(t.duration) * u128::from(movie.timescale));
        if !edited || t.duration.checked_add(skip) != Some(dts as u64) {
            return Err(Invalid("AAC track duration does not match the sample table"));
        }
        frames = t.duration;
    }
    let result = SampleReport {
        codec: "aac",
        language: Some(t.language.clone()),
        // An edit removes the negative-time part of the first access units.
        start_time: t.presentation_pts(0).ok_or(Invalid("missing AAC timestamp"))?.max(0) as f64 / rate as f64,
        track_count: movie.tracks.len(),
        timescale: rate,
        channels: Some(n),
        sample_rate: Some(rate),
        duration: frames as f64 / rate as f64,
        frames,
        ..Default::default()
    };
    Ok((result, dec))
}

fn soundtrack(data: &impl ByteSource, opts: &SampleOptions, mut dest: impl Write) -> Result<SampleReport> {
    if !matches!(opts.format, Format::F32le | Format::Packets)
        || opts.crop.is_some()
        || opts.filter.is_some()
        || opts.size.is_some()
        || opts.start_frame != 0
        || opts.count.is_some()
    {
        return Err(Invalid("audio accepts only packets or f32le for the complete track"));
    }
    let movie = mp4::open(data)?;
    let t = track(&movie, TrackKind::Audio)?;
    let (mut result, mut dec) = audio_info(&movie, t)?;
    let (rate, n) = (dec.sample_rate(), dec.channels());
    let mut skip = t.edit_offset.unsigned_abs();
    let frames = result.frames;
    if opts.hashes {
        hash(data, t, &mut result)?;
    }
    if opts.format == Format::F32le {
        let mut meter = LoudnessMeter::new(rate.into(), n);
        let mut remaining = frames;
        for s in &t.samples {
            let block = dec.decode(&packet(data, s)?)?;
            if block.len() != n || block.iter().any(|ch| ch.len() < s.duration as usize) {
                return Err(Invalid("short AAC access unit"));
            }
            let drop = skip.min(u64::from(s.duration));
            skip -= drop;
            let len = remaining.min(u64::from(s.duration) - drop);
            let channels = block.iter().map(|ch| &ch[drop as usize..(drop + len) as usize]).collect::<Vec<_>>();
            meter.process(&channels);
            let mut bytes = Vec::with_capacity(len as usize * n * 4);
            for i in 0..len as usize {
                for ch in &channels {
                    bytes.extend_from_slice(&ch[i].to_le_bytes());
                }
            }
            dest.write_all(&bytes)?;
            remaining -= len;
        }
        if skip != 0 || remaining != 0 {
            return Err(Invalid("incomplete audio"));
        }
        result.integrated_lufs = Some(meter.integrated());
        result.true_peak_dbtp = Some(meter.true_peak_dbtp());
    }
    Ok(result)
}

fn image(p: &kition_media_h264::Picture, opts: &SampleOptions, mut out: impl Write) -> Result<()> {
    let [x, y, w, h] = opts.crop.unwrap_or([0, 0, p.width, p.height]);
    frames::dimensions([w, h])?;
    if x > p.width || y > p.height || w > p.width - x || h > p.height - y {
        return Err(Invalid("crop lies outside the picture"));
    }
    let [tw, th] = opts.size.unwrap_or([w, h]);
    frames::dimensions([tw, th])?;
    let y_at = |i: u32, j: u32| {
        let l = p.y[(y + j) as usize * p.y_stride + (x + i) as usize];
        if p.color.full_range { l as f32 } else { (l as f32 - 16.) * (255. / 219.) }
    };
    if opts.format == Format::Gray8 {
        let gray = GrayImage::from_fn(w, h, |i, j| image::Luma([y_at(i, j).round() as u8]));
        let gray = image::imageops::resize(&gray, tw, th, opts.filter.unwrap_or(Filter::Bilinear).into());
        out.write_all(gray.as_raw())?;
    } else {
        let (kr, kb) = match p.color.matrix {
            1 | 2 => (0.2126, 0.0722),
            5 | 6 => (0.299, 0.114),
            _ => return Err(Invalid("unsupported RGB conversion matrix")),
        };
        let scale = if p.color.full_range { 1. } else { 255. / 224. };
        let rgb = RgbImage::from_fn(w, h, |i, j| {
            let l = y_at(i, j);
            let off = ((j + y) / 2) as usize * p.uv_stride + ((i + x) / 2) as usize;
            let b = l + (p.u[off] as f32 - 128.) * scale * 2. * (1. - kb);
            let r = l + (p.v[off] as f32 - 128.) * scale * 2. * (1. - kr);
            let g = (l - kr * r - kb * b) / (1. - kr - kb);
            image::Rgb([r.round() as u8, g.round() as u8, b.round() as u8])
        });
        let rgb = if (tw, th) == (w, h) { rgb } else { image::imageops::resize(&rgb, tw, th, opts.filter.unwrap_or(Filter::Lanczos3).into()) };
        if opts.format == Format::Png {
            image::codecs::png::PngEncoder::new(out).write_image(rgb.as_raw(), tw, th, image::ExtendedColorType::Rgb8)?;
        } else if opts.format == Format::Rgba {
            out.write_all(image::DynamicImage::ImageRgb8(rgb).to_rgba8().as_raw())?;
        } else {
            out.write_all(rgb.as_raw())?;
        }
    }
    Ok(())
}

/// Report on one track. Timestamps are in presentation ticks, hashes follow decode order.
/// Optional raw output is tightly packed and follows presentation order.
pub fn samples(data: impl ByteSource, opts: SampleOptions, mut dest: impl Write) -> Result<SampleReport> {
    if opts.filter.is_some() && opts.size.is_none() {
        return Err(Invalid("a resize filter requires a target size"));
    }
    if opts.sample_rate.is_some() || opts.channels.is_some() {
        return Err(Invalid("sampleRate and channels are for stand-alone recordings"));
    }
    if opts.audio || opts.format == Format::F32le {
        return soundtrack(&data, &opts, dest);
    }
    let mut shot = Shot::open(data)?;
    let t = &shot.video;
    let v = t.video().ok_or(Invalid("missing video dimensions"))?;
    let frames = t.samples.len() as u64;
    let Some(CodecConfig::Avc(avc)) = t.codec() else {
        return Err(Invalid("missing AVC configuration"));
    };
    let sps = avc
        .sps
        .first()
        .and_then(|s| s.get(1..))
        .and_then(|bytes| kition_media_h264::params::Sps::parse(&kition_media_bitstream::unescape_rbsp(bytes)).ok());
    let vui = sps.as_ref().and_then(|s| s.vui.as_ref());
    let pixel_aspect = v.pixel_aspect.or_else(|| vui.map(|v| (u32::from(v.sar.0), u32::from(v.sar.1))).filter(|&(w, h)| w > 0 && h > 0));
    let matrix = match v.color {
        Some(mp4::ColorInfo::Nclx { matrix, .. } | mp4::ColorInfo::Nclc { matrix, .. }) => Some(matrix),
        _ => vui.map(|v| u16::from(v.matrix_coefficients)),
    };
    let pixel_format = sps.as_ref().filter(|s| s.chroma_format_idc == 1 && s.bit_depth_luma == 8 && s.bit_depth_chroma == 8).map(|_| "yuv420p");
    let mut result = SampleReport {
        codec: "h264",
        profile_idc: sps.as_ref().map(|s| s.profile_idc),
        level: sps.as_ref().map(|s| s.level_idc),
        captions: shot.captions.take(),
        cover_png_sha256: shot.metadata.cover_png.as_ref().map(|p| format!("{:x}", Sha256::digest(p))),
        start_time: t.presentation_pts(0).ok_or(Invalid("missing picture timestamp"))? as f64 / t.timescale as f64,
        track_count: shot.track_count,
        timescale: t.timescale,
        frames,
        size: Some([v.width.into(), v.height.into()]),
        pixel_aspect,
        matrix,
        pixel_format,
        title: shot.metadata.title().map(String::from),
        comment: shot.metadata.get("©cmt").map(String::from),
        frame_duration: Some(shot.clock.step),
        duration: shot.clock.duration(frames)? as f64 / t.timescale as f64,
        ..Default::default()
    };
    if opts.hashes {
        hash(&shot.data, t, &mut result)?;
    }
    if opts.format == Format::Packets {
        if opts.crop.is_some() || opts.size.is_some() || opts.start_frame != 0 || opts.count.is_some() {
            return Err(Invalid("packet reports cover the full track"));
        }
    } else {
        let count = opts.count.unwrap_or_else(|| t.samples.len().saturating_sub(opts.start_frame));
        if opts.format == Format::Png && count != 1 {
            return Err(Invalid("PNG output requires one frame"));
        }
        shot.pictures(opts.start_frame, count, |pic| image(pic, &opts, &mut dest))?;
    }
    Ok(result)
}

/// Decode a stand-alone sound for the mixer. The optional count caps the
/// recording at that many output frames, without padding shorter sources.
pub fn recording(name: &str, bytes: std::sync::Arc<[u8]>, opts: SampleOptions, mut out: impl Write) -> Result<SampleReport> {
    if opts.filter.is_some() || opts.format != Format::F32le || opts.hashes || opts.start_frame != 0 || opts.crop.is_some() || opts.size.is_some() {
        return Err(Invalid("recordings require f32le, with optional sampleRate, channels and count"));
    }
    let source = kition_media_codecs::open_bytes(name, bytes)?;
    let info = source.info().audio().ok_or(Invalid("no audio stream"))?;
    let rate = opts.sample_rate.unwrap_or(info.sample_rate);
    let channels = opts.channels.unwrap_or(info.channels as usize);
    if !(8000..=192000).contains(&rate) || !(1..=2).contains(&channels) || !(1..=2).contains(&info.channels) {
        return Err(Invalid("expected mono or stereo audio and 8–192 kHz output"));
    }
    let available = source.info().duration.to_units_floor(i64::from(rate));
    let frames = usize::try_from(available).unwrap_or_default().min(opts.count.unwrap_or(usize::MAX));
    if frames == 0 {
        return Err(Invalid("empty recording"));
    }
    let mut meter = LoudnessMeter::new(rate.into(), channels);
    for start in (0..frames).step_by(8192) {
        let count = (frames - start).min(8192);
        let block = source.audio(start as i64, count, rate)?;
        if block.channels.len() != info.channels as usize || block.channels.iter().any(|c| c.len() != count) {
            return Err(Invalid("short recording"));
        }
        let mut pcm = Vec::with_capacity(count * channels);
        for i in 0..count {
            let left = block.channels[0][i];
            let right = block.channels.last().ok_or(Invalid("missing samples"))?[i];
            if channels == 1 {
                pcm.push((left + right) * 0.5);
            } else {
                let gain = if info.channels == 1 { std::f32::consts::FRAC_1_SQRT_2 } else { 1.0 };
                pcm.push(left * gain);
                pcm.push(right * gain);
            }
        }
        meter.process_interleaved(&pcm);
        out.write_all(&pcm.into_iter().flat_map(f32::to_le_bytes).collect::<Vec<_>>())?;
    }
    Ok(SampleReport {
        integrated_lufs: Some(meter.integrated()),
        true_peak_dbtp: Some(meter.true_peak_dbtp()),
        codec: "f32le",
        track_count: 1,
        timescale: rate,
        sample_rate: Some(rate),
        channels: Some(channels),
        frames: frames as u64,
        duration: frames as f64 / rate as f64,
        ..Default::default()
    })
}

/// Decode a PNG or JPEG as a tightly packed RGBA texture.
pub fn texture(bytes: &[u8], opts: SampleOptions, mut out: impl Write) -> Result<SampleReport> {
    if opts.format != Format::Rgba
        || opts.audio
        || opts.hashes
        || opts.start_frame != 0
        || opts.count.is_some()
        || opts.crop.is_some()
        || opts.filter.is_some()
        || opts.size.is_some()
        || opts.sample_rate.is_some()
        || opts.channels.is_some()
    {
        return Err(Invalid("a texture requires rgba at its original size"));
    }
    let format = image::guess_format(bytes)?;
    if !matches!(format, image::ImageFormat::Png | image::ImageFormat::Jpeg) {
        return Err(Invalid("expected a PNG or JPEG"));
    }
    let (w, h) = image::ImageReader::with_format(std::io::Cursor::new(bytes), format).into_dimensions()?;
    frames::dimensions([w, h])?;
    let pixels = image::load_from_memory_with_format(bytes, format)?.into_rgba8();
    out.write_all(pixels.as_raw())?;
    Ok(SampleReport { codec: "rgba", track_count: 1, frames: 1, size: Some([w, h]), ..Default::default() })
}
