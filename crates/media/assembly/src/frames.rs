//! RGB frame pipes and 8-bit, limited-range BT.709 previews.
use super::*;
use image::{
    GrayImage,
    imageops::{FilterType, resize as scale},
};
use kition_media_h264::{Decoder, Picture};
use kition_media_h264enc::{Encoder, EncoderConfig, PacketFormat, Preset, RateControl, YuvFrame};

pub(super) fn dimensions([w, h]: [u32; 2]) -> Result<()> {
    if w == 0 || h == 0 || w > 8192 || h > 8192 || w * h > 33_554_432 {
        return Err(Invalid("invalid frame dimensions"));
    }
    Ok(())
}

impl<S: ByteSource> Shot<S> {
    pub(super) fn pictures(&self, start: usize, count: usize, mut visit: impl FnMut(&Picture) -> Result<()>) -> Result<()> {
        let Some(CodecConfig::Avc(avc)) = self.video.codec() else {
            return Err(Invalid("expected AVC"));
        };
        let mut dec = Decoder::new();
        dec.configure_avcc(&avc.to_bytes())?;
        let step = i64::from(self.clock.step);
        let mut next = start;
        let end = start.checked_add(count).filter(|end| count > 0 && *end <= self.video.samples.len()).ok_or(Invalid("invalid frame range"))?;
        let index = self.video.samples.iter().rposition(|s| s.is_sync && (s.pts + self.video.edit_offset) / step <= start as i64).unwrap_or(0);
        let mut accept = |pics: Vec<Picture>| -> Result<bool> {
            for pic in pics {
                let f = (pic.pts + self.video.edit_offset) / step;
                if f < start as i64 {
                    continue;
                }
                if f != next as i64 {
                    return Err(Invalid("nonsequential decoded frames"));
                }
                visit(&pic)?;
                next += 1;
                if next == end {
                    return Ok(true);
                }
            }
            Ok(false)
        };
        for s in &self.video.samples[index..] {
            if accept(dec.decode(&packet(&self.data, s)?, s.pts)?)? {
                if let Some(e) = dec.take_error() {
                    return Err(e.into());
                }
                return Ok(());
            }
        }
        let last = dec.flush();
        if let Some(e) = dec.take_error() {
            return Err(e.into());
        }
        if !accept(last)? {
            return Err(Invalid("missing decoded frames"));
        }
        Ok(())
    }
}

/// New RGB or RGBA video from a renderer's tightly packed frames.
pub struct RawFrames {
    pub size: [u32; 2],
    pub fps: u32,
    pub count: u32,
    /// RGBA input is opaque or already composited. Its fourth byte is ignored.
    pub rgba: bool,
    pub quality: u8,
}

struct Video<W: Write + Seek> {
    output: Output<W>,
    encoder: Encoder,
    step: u32,
    index: u64,
}

impl<W: Write + Read + Seek> Video<W> {
    fn new(dest: W, size: [u32; 2], clock: Clock, count: u64, options: Assembly) -> Result<Self> {
        dimensions(size)?;
        let [w, h] = size;
        let quality = options.quality.unwrap_or(18);
        if quality > 51
            || w % 2 != 0
            || h % 2 != 0
            || clock.scale == 0
            || count == 0
            || clock.step == 0
            || u64::from(clock.scale) > u64::from(clock.step) * 240
        {
            return Err(Invalid("expected even dimensions, 0–51 quality, nonzero frames and a rate up to 240 fps"));
        }
        let mut cfg = EncoderConfig::new(w, h, clock.scale, clock.step);
        cfg.format = PacketFormat::LengthPrefixed;
        cfg.preset = Preset::Speed;
        cfg.level = options.level;
        cfg.rate = match options.max_kbps {
            Some(max_kbps) if (100..=500000).contains(&max_kbps) && options.quality.is_none() => {
                RateControl::Vbr { target_kbps: max_kbps * 3 / 4, max_kbps }
            }
            Some(_) => return Err(Invalid("use maxKbps in 100..500000 without quality")),
            None => RateControl::Crf(quality.into()),
        };
        cfg.keyint = options.key_interval.unwrap_or_else(|| clock.scale.div_ceil(clock.step).div_ceil(2));
        if cfg.keyint == 0 || cfg.keyint > 10000 {
            return Err(Invalid("invalid key interval"));
        }
        cfg.bframes = 0;
        cfg.aud = false;
        let encoder = Encoder::new(cfg)?;
        let mut entry = SampleEntry::avc(mp4::AvcConfig::parse(&encoder.avcc())?, w as u16, h as u16);
        if let Some(video) = &mut entry.video {
            video.color = Some(mp4::ColorInfo::Nclx { primaries: 1, transfer: 1, matrix: 1, full_range: false });
        }
        let output = Output::new(dest, entry, clock, count, 0, options, false)?;
        Ok(Self { output, encoder, step: clock.step, index: 0 })
    }

    fn frame(&mut self, y: &[u8], u: &[u8], v: &[u8]) -> Result<()> {
        let stride = usize::from(self.output.report.width);
        let frame = YuvFrame { y, u, v, y_stride: stride, uv_stride: stride / 2 };
        for p in self.encoder.try_encode(&frame, (self.index * u64::from(self.step)) as i64)? {
            self.output.write(&p.data, 0, p.keyframe)?;
        }
        self.index += 1;
        Ok(())
    }

    fn finish(mut self, frames: u64) -> Result<Report> {
        for p in self.encoder.flush() {
            self.output.write(&p.data, 0, p.keyframe)?;
        }
        self.output.finish(frames)
    }
}

/// Write a renderer's frames in display order. A supplied mix is interleaved as
/// the pictures arrive, on the same clock. No frame is retained by the caller.
pub struct MovieWriter<W: Write + Seek> {
    video: Video<W>,
    planes: Planes,
    count: u64,
    stride: usize,
}

impl<W: Read + Write + Seek> MovieWriter<W> {
    /// The mix must span exactly the declared picture duration to the nearest sample.
    pub fn new(dest: W, raw: &RawFrames, mix: Option<Mix>) -> Result<Self> {
        let clock = Clock { scale: raw.fps, step: 1 };
        let count = u64::from(raw.count);
        let video = Video::new(dest, raw.size, clock, count, Assembly { quality: Some(raw.quality), mix, ..Default::default() })?;
        let [w, h] = raw.size.map(|v| v as usize);
        Ok(Self { video, planes: Planes::new(w, h), count, stride: if raw.rgba { 4 } else { 3 } })
    }

    /// Encode one tightly packed RGB or RGBA frame.
    pub fn push(&mut self, pixels: &[u8]) -> Result<()> {
        if self.video.index >= self.count {
            return Err(Invalid("extra frame after the final frame"));
        }
        self.planes.push(&mut self.video, pixels, self.stride)
    }

    /// Flush the encoders and write the movie index. An incomplete stream fails.
    pub fn finish(self) -> Result<Report> {
        self.video.finish(self.count)
    }
}

/// Consume exactly the declared number of frames. Reject short and overlong pipes.
pub fn encode_frames(input: impl Read, dest: impl Read + Write + Seek, raw: RawFrames) -> Result<Report> {
    encode_stream(input, dest, raw, Input::Packed)
}

/// Each PNG or JPEG is preceded by its big-endian byte count. Decode one at
/// a time, resampling to the requested picture dimensions if needed.
pub fn encode_images(input: impl Read, dest: impl Read + Write + Seek, mut raw: RawFrames) -> Result<Report> {
    raw.rgba = false;
    encode_stream(input, dest, raw, Input::Images)
}

/// Combine straight RGBA layers in display space. A fully transparent
/// result retains the foreground RGB, including its hidden colour.
pub fn composite_rgba(background: &[u8], foreground: &mut [u8]) -> Result<()> {
    if background.len() != foreground.len() || !foreground.len().is_multiple_of(4) {
        return Err(Invalid("expected two matching RGBA layers"));
    }
    for (bg, fg) in background.as_chunks::<4>().0.iter().zip(foreground.as_chunks_mut::<4>().0) {
        if fg[3] == 255 {
            continue;
        }
        let front = f64::from(fg[3]) / 255.;
        let back = f64::from(bg[3]) / 255. * (1. - front);
        let alpha = front + back;
        if alpha == 0. {
            continue;
        }
        for i in 0..3 {
            fg[i] = ((f64::from(fg[i]) * front + f64::from(bg[i]) * back) / alpha).round() as u8;
        }
        fg[3] = (alpha * 255.).round() as u8;
    }
    Ok(())
}

/// The first RGBA image on the pipe is a reusable background. Each
/// following image contributes one foreground, with no intermediate file.
pub fn encode_layers(input: impl Read, dest: impl Read + Write + Seek, mut raw: RawFrames) -> Result<Report> {
    raw.rgba = true;
    encode_stream(input, dest, raw, Input::Layers)
}

enum Input {
    Packed,
    Images,
    Layers,
}

struct Planes {
    y: Vec<u8>,
    u: Vec<u8>,
    v: Vec<u8>,
}

impl Planes {
    fn new(w: usize, h: usize) -> Self {
        Self { y: vec![0; w * h], u: vec![0; w * h / 4], v: vec![0; w * h / 4] }
    }
    fn push<W: Read + Write + Seek>(&mut self, video: &mut Video<W>, pixels: &[u8], stride: usize) -> Result<()> {
        let (w, h) = (usize::from(video.output.report.width), usize::from(video.output.report.height));
        if pixels.len() != w * h * stride {
            return Err(Invalid("invalid RGB frame length"));
        }
        let Self { y, u, v } = self;
        // Rec.709 Y'CbCr. Average chroma over each 2x2 block before rounding.
        for row in (0..h).step_by(2) {
            for col in (0..w).step_by(2) {
                let mut cb = 0.;
                let mut cr = 0.;
                let i = row * w + col;
                for j in [i, i + 1, i + w, i + w + 1] {
                    let p = &pixels[j * stride..];
                    let (r, g, b) = (p[0] as f32, p[1] as f32, p[2] as f32);
                    let l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                    y[j] = (16. + l * (219. / 255.)).round() as u8;
                    cb += b - l;
                    cr += r - l;
                }
                let j = (row / 2) * (w / 2) + col / 2;
                u[j] = (128. + cb * (56. / (255. * 1.8556))).round() as u8;
                v[j] = (128. + cr * (56. / (255. * 1.5748))).round() as u8;
            }
        }
        video.frame(y, u, v)
    }
}

fn still(data: &[u8], size: [u32; 2]) -> Result<Vec<u8>> {
    let format = image::guess_format(data)?;
    if !matches!(format, image::ImageFormat::Png | image::ImageFormat::Jpeg) {
        return Err(Invalid("expected a PNG or JPEG frame"));
    }
    let (iw, ih) = image::ImageReader::with_format(std::io::Cursor::new(data), format).into_dimensions()?;
    dimensions([iw, ih])?;
    let pic = image::load_from_memory_with_format(data, format)?.into_rgb8();
    Ok(if [iw, ih] == size { pic.into_raw() } else { scale(&pic, size[0], size[1], FilterType::Lanczos3).into_raw() })
}

fn encode_stream(mut input: impl Read, dest: impl Read + Write + Seek, raw: RawFrames, kind: Input) -> Result<Report> {
    let mut writer = MovieWriter::new(dest, &raw, None)?;
    let [w, h] = raw.size.map(|v| v as usize);
    let mut pixels = vec![0; w * h * writer.stride];
    let background = if matches!(kind, Input::Layers) {
        let mut back = vec![0; pixels.len()];
        input.read_exact(&mut back)?;
        Some(back)
    } else {
        None
    };
    for _ in 0..raw.count {
        if matches!(kind, Input::Images) {
            let mut header = [0; 4];
            input.read_exact(&mut header)?;
            let n = u32::from_be_bytes(header);
            if !(1..=64 * 1024 * 1024).contains(&n) {
                return Err(Invalid("expected an image up to 64 MiB"));
            }
            let mut data = vec![0; n as usize];
            input.read_exact(&mut data)?;
            pixels = still(&data, raw.size)?;
        } else {
            input.read_exact(&mut pixels)?;
            if let Some(bg) = &background {
                composite_rgba(bg, &mut pixels)?;
            }
        }
        writer.push(&pixels)?;
    }
    if input.read(&mut [0])? != 0 {
        return Err(Invalid("extra data after the final frame"));
    }
    writer.finish()
}

fn plane(data: &[u8], stride: usize, w: u32, h: u32, tw: u32, th: u32) -> Result<Vec<u8>> {
    let img = image::ImageBuffer::<image::Luma<u8>, _>::from_raw(stride as u32, h, data).ok_or(Invalid("invalid frame stride"))?;
    let view = image::imageops::crop_imm(&img, 0, 0, w, h);
    let scaled: GrayImage = scale(&*view, tw, th, FilterType::Lanczos3);
    Ok(scaled.into_raw())
}

pub(super) fn resize<S: ByteSource, W: Read + Write + Seek>(
    shots: Vec<Shot<S>>,
    dest: W,
    options: Assembly,
    mut clock: Clock,
    total: u64,
    size: [u32; 2],
) -> Result<Report> {
    let [w, h] = size;
    clock = reduced(clock);
    let mut video = Video::new(dest, size, clock, total, options)?;
    for shot in shots {
        shot.pictures(0, shot.video.samples.len(), |p| {
            if p.color.full_range || !matches!(p.color.matrix, 1 | 2) {
                return Err(Invalid("preview requires limited range BT.709 video"));
            }
            let y = plane(&p.y, p.y_stride, p.width, p.height, w, h)?;
            let u = plane(&p.u, p.uv_stride, p.chroma_width, p.chroma_height, w / 2, h / 2)?;
            let v = plane(&p.v, p.uv_stride, p.chroma_width, p.chroma_height, w / 2, h / 2)?;
            video.frame(&y, &u, &v)
        })?;
    }
    video.finish(total)
}

/// Store a renderer's uncompressed RGB(A) still, retaining any alpha.
pub fn encode_still(mut input: impl Read, dest: impl Write, size: [u32; 2], rgba: bool, resize: Option<[u32; 2]>) -> Result<()> {
    dimensions(size)?;
    let [w, h] = size;
    let mut pixels = vec![0; w as usize * h as usize * if rgba { 4 } else { 3 }];
    input.read_exact(&mut pixels)?;
    if input.read(&mut [0])? != 0 {
        return Err(Invalid("extra data after the still"));
    }
    let mut img = if rgba {
        image::DynamicImage::ImageRgba8(image::RgbaImage::from_raw(w, h, pixels).ok_or(Invalid("invalid RGBA data"))?)
    } else {
        image::DynamicImage::ImageRgb8(image::RgbImage::from_raw(w, h, pixels).ok_or(Invalid("invalid RGB data"))?)
    };
    if let Some([tw, th]) = resize {
        dimensions([tw, th])?;
        img = img.resize_exact(tw, th, FilterType::Lanczos3);
    }
    use image::ImageEncoder;
    image::codecs::png::PngEncoder::new(dest).write_image(img.as_bytes(), img.width(), img.height(), img.color().into())?;
    Ok(())
}

fn reduced(mut clock: Clock) -> Clock {
    // Remove the container's clock multiplier before writing the SPS frame rate.
    let (mut a, mut b) = (clock.scale, clock.step);
    while b != 0 {
        (a, b) = (b, a % b);
    }
    clock.scale /= a;
    clock.step /= a;
    clock
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Card {
    pub file: String,
    pub frames: u32,
    #[serde(default)]
    pub fade_in: u32,
    #[serde(default)]
    pub fade_out: u32,
}

#[derive(serde::Deserialize, Default)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct Cut {
    /// Ordered [first frame, count] pairs, including repeats. Omit for the whole movie.
    pub sections: Option<Vec<[usize; 2]>>,
    pub size: Option<[u32; 2]>,
    pub quality: Option<u8>,
    pub intro: Option<Card>,
    pub outro: Option<Card>,
    pub fade_in: u32,
    pub fade_out: u32,
}

fn fade(pixels: &mut [u8], i: u64, count: u64, start: u32, end: u32) {
    let mut weight = 1f64;
    if start > 0 {
        weight = weight.min(i as f64 / f64::from(start));
    }
    if end > 0 {
        weight = weight.min((count - i) as f64 / f64::from(end));
    }
    if weight < 1. {
        let lut: [u8; 256] = std::array::from_fn(|n| (n as f64 * weight).round_ties_even() as u8);
        for v in pixels {
            *v = lut[*v as usize];
        }
    }
}

/// Select frame ranges on the presentation clock. Audio is supplied separately at assembly.
pub fn cut(
    input: impl ByteSource,
    dest: impl Write + Read + Seek,
    spec: Cut,
    mut load: impl FnMut(&str) -> std::io::Result<Vec<u8>>,
) -> Result<Report> {
    let shot = Shot::open(input)?;
    let source = shot.video.video().ok_or(Invalid("missing video dimensions"))?;
    let size = spec.size.unwrap_or([source.width.into(), source.height.into()]);
    let len = shot.video.samples.len();
    let sections = spec.sections.unwrap_or_else(|| vec![[0, len]]);
    let mut main = 0u64;
    for &[start, n] in &sections {
        if n == 0 || start >= len || n > len - start {
            return Err(Invalid("section outside the movie"));
        }
        main = main.checked_add(n as u64).ok_or(Invalid("too many frames"))?;
    }
    let mut total = main;
    for card in [&spec.intro, &spec.outro].into_iter().flatten() {
        if card.frames == 0 {
            return Err(Invalid("a card needs at least one frame"));
        }
        total = total.checked_add(u64::from(card.frames)).ok_or(Invalid("too many frames"))?;
    }
    if main == 0 || total > u64::from(u32::MAX) {
        return Err(Invalid("invalid cut duration"));
    }
    let mut video = Video::new(dest, size, reduced(shot.clock), total, Assembly { quality: spec.quality, ..Default::default() })?;
    let mut planes = Planes::new(size[0] as usize, size[1] as usize);
    let mut write_card = |card: &Card, planes: &mut Planes, video: &mut Video<_>| -> Result<()> {
        let bytes = load(&card.file)?;
        let image = still(&bytes, size)?;
        let mut pixels = Vec::with_capacity(image.len());
        for i in 0..card.frames {
            pixels.clone_from(&image);
            fade(&mut pixels, u64::from(i), u64::from(card.frames), card.fade_in, card.fade_out);
            planes.push(video, &pixels, 3)?;
        }
        Ok(())
    };
    if let Some(card) = spec.intro {
        write_card(&card, &mut planes, &mut video)?;
    }
    let opts = SampleOptions { format: Format::Rgb24, size: Some(size), ..Default::default() };
    let mut index = 0;
    let mut pixels = Vec::new();
    for [start, count] in sections {
        shot.pictures(start, count, |p| {
            pixels.clear();
            samples::image(p, &opts, &mut pixels)?;
            fade(&mut pixels, index, main, spec.fade_in, spec.fade_out);
            index += 1;
            planes.push(&mut video, &pixels, 3)
        })?;
    }
    if let Some(card) = spec.outro {
        write_card(&card, &mut planes, &mut video)?;
    }
    video.finish(total)
}

#[cfg(test)]
mod layer_tests {
    use super::*;
    #[test]
    fn composite_over_a_shared_rgba_background() {
        let bg = [0, 10, 20, 255, 4, 3, 2, 0, 9, 10, 11, 254];
        let mut fg = [200, 10, 220, 128, 5, 6, 7, 0, 13, 14, 15, 255];
        composite_rgba(&bg, &mut fg).expect("matching layers");
        assert_eq!(fg, [100, 10, 120, 255, 5, 6, 7, 0, 13, 14, 15, 255]);
        assert!(composite_rgba(&bg, &mut fg[..4]).is_err());
    }
}
