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

/// Consume exactly the declared number of frames. Reject short and overlong pipes.
pub fn encode_frames(input: impl Read, dest: impl Read + Write + Seek, raw: RawFrames) -> Result<Report> {
    encode_stream(input, dest, raw, false)
}

/// Each PNG or JPEG is preceded by its big-endian byte count. Decode one at
/// a time, resampling to the requested picture dimensions if needed.
pub fn encode_images(input: impl Read, dest: impl Read + Write + Seek, mut raw: RawFrames) -> Result<Report> {
    raw.rgba = false;
    encode_stream(input, dest, raw, true)
}

fn encode_stream(mut input: impl Read, dest: impl Read + Write + Seek, raw: RawFrames, images: bool) -> Result<Report> {
    let clock = Clock { scale: raw.fps, step: 1 };
    let count = u64::from(raw.count);
    let mut video = Video::new(dest, raw.size, clock, count, Assembly { quality: Some(raw.quality), ..Default::default() })?;
    let [w, h] = raw.size.map(|v| v as usize);
    let stride = if raw.rgba { 4 } else { 3 };
    let mut pixels = vec![0; w * h * stride];
    let (mut y, mut u, mut v) = (vec![0; w * h], vec![0; w * h / 4], vec![0; w * h / 4]);
    for _ in 0..count {
        if images {
            let mut header = [0; 4];
            input.read_exact(&mut header)?;
            let n = u32::from_be_bytes(header);
            if !(1..=64 * 1024 * 1024).contains(&n) {
                return Err(Invalid("expected an image up to 64 MiB"));
            }
            let mut data = vec![0; n as usize];
            input.read_exact(&mut data)?;
            let format = image::guess_format(&data)?;
            if !matches!(format, image::ImageFormat::Png | image::ImageFormat::Jpeg) {
                return Err(Invalid("expected a PNG or JPEG frame"));
            }
            let (iw, ih) = image::ImageReader::with_format(std::io::Cursor::new(&data), format).into_dimensions()?;
            dimensions([iw, ih])?;
            let pic = image::load_from_memory_with_format(&data, format)?.into_rgb8();
            pixels = if [iw, ih] == raw.size { pic.into_raw() } else { scale(&pic, raw.size[0], raw.size[1], FilterType::Lanczos3).into_raw() };
        } else {
            input.read_exact(&mut pixels)?;
        }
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
        video.frame(&y, &u, &v)?;
    }
    if input.read(&mut [0])? != 0 {
        return Err(Invalid("extra data after the final frame"));
    }
    video.finish(count)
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
    // Remove the container's clock multiplier before writing the SPS frame rate.
    let (mut a, mut b) = (clock.scale, clock.step);
    while b != 0 {
        (a, b) = (b, a % b);
    }
    clock.scale /= a;
    clock.step /= a;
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
