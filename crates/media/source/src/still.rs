//! Still images (PNG, JPEG, GIF (first frame), WebP, TIFF, BMP) as media sources.

use std::sync::Arc;

use kition_media_frame::{
    VideoFrame,
    display::{AlphaMode, AlphaOp, Pixel, U8},
};
use kition_media_time::{FrameRate, TICKS_PER_SECOND, Tick};
use rayon::prelude::*;

use crate::{FrameRequest, MediaError, MediaInfo, MediaKind, MediaSource, Result, VideoStreamInfo};

/// Default still duration: 5 seconds.
pub const DEFAULT_STILL_DURATION: Tick = Tick(5 * TICKS_PER_SECOND);

pub fn sniff(b: &[u8]) -> bool {
    b.starts_with(b"\x89PNG")
        || b.starts_with(&[0xFF, 0xD8, 0xFF])
        || b.starts_with(b"GIF8")
        || (b.len() > 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP")
        || b.starts_with(b"II*\0")
        || b.starts_with(b"MM\0*")
        || b.starts_with(b"BM")
}

pub struct StillSource {
    info: MediaInfo,
    frame: Arc<VideoFrame>,
}

/// The picture in `bytes` as its camera held it: a photo taken upright says so in its EXIF data, and its
/// pixels lie on their side.
pub(crate) fn upright(bytes: &[u8]) -> image::ImageResult<image::DynamicImage> {
    use image::ImageDecoder;
    let mut decoder = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format()?.into_decoder()?;
    let turned = decoder.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut picture = image::DynamicImage::from_decoder(decoder)?;
    picture.apply_orientation(turned);
    Ok(picture)
}

impl StillSource {
    pub fn decode(name: &str, bytes: &[u8]) -> Result<Self> {
        let img = upright(bytes).map_err(|e| MediaError::Decode(format!("{name}: {e}")))?;
        let has_alpha = img.color().has_alpha();
        let rgba = img.to_rgba8();
        let (w, h) = rgba.dimensions();
        Ok(Self::from_rgba(name, w, h, rgba.into_raw(), has_alpha, bytes.len() as u64))
    }

    pub fn from_rgba(name: &str, w: u32, h: u32, rgba: Vec<u8>, has_alpha: bool, file_size: u64) -> Self {
        let codec = name.rsplit('.').next().unwrap_or("image").to_ascii_uppercase();
        let info = MediaInfo {
            name: name.to_string(),
            kind: MediaKind::Still,
            duration: DEFAULT_STILL_DURATION,
            video: Some(VideoStreamInfo {
                width: w,
                height: h,
                frame_rate: FrameRate::FPS_29_97,
                par: (1, 1),
                codec,
                pixel_format: if has_alpha { "RGBA 8-bit".into() } else { "RGB 8-bit".into() },
                color: kition_media_color::ColorInfo::SRGB_FULL,
                has_alpha,
                bitrate: None,
                hdr: None,
            }),
            audio_streams: Vec::new(),
            container: "Image".into(),
            start_timecode: None,
            file_size: Some(file_size),
        };
        Self { info, frame: Arc::new(VideoFrame::rgba8(w, h, rgba)) }
    }
}

impl MediaSource for StillSource {
    fn info(&self) -> &MediaInfo {
        &self.info
    }
    fn video_frame(&self, _req: FrameRequest) -> Result<Arc<VideoFrame>> {
        Ok(self.frame.clone())
    }
    fn audio(&self, _start: i64, _frames: usize, _sample_rate: u32) -> Result<kition_media_frame::AudioBuffer> {
        Err(MediaError::NoStream("audio"))
    }
}

/// Convert integer or linear float stills to premultiplied display pixels.
/// Preserve RGB keeps the original linear values, even beyond unit range.
pub fn display_pixels(img: &image::DynamicImage, op: AlphaOp) -> Vec<Pixel> {
    use image::DynamicImage as D;
    let wu = img.width() as usize;
    if wu == 0 || img.height() == 0 {
        return Vec::new();
    }
    let mut out = vec![[0.; 4]; wu * img.height() as usize];
    match img {
        D::ImageRgb32F(_) | D::ImageRgba32F(_) => {
            let px = img.to_rgba32f();
            let raw = px.as_raw();
            let premul = op.mode == AlphaMode::Premultiplied;
            out.par_chunks_mut(wu).enumerate().for_each(|(y, row)| {
                for (x, o) in row.iter_mut().enumerate() {
                    let s = &raw[(y * wu + x) * 4..(y * wu + x) * 4 + 4];
                    let a = s[3];
                    let c = if premul {
                        let inv = if a > 0.0 { 1.0 / a } else { 0.0 };
                        [op.float(s[0] * inv) * a, op.float(s[1] * inv) * a, op.float(s[2] * inv) * a]
                    } else {
                        [op.float(s[0]), op.float(s[1]), op.float(s[2])]
                    };
                    *o = op.apply(c, a.clamp(0.0, 1.0));
                }
            });
        }
        D::ImageLuma16(_) | D::ImageLumaA16(_) | D::ImageRgb16(_) | D::ImageRgba16(_) => {
            let px = img.to_rgba16();
            let raw = px.as_raw();
            let k = 1.0 / 65535.0;
            out.par_chunks_mut(wu).enumerate().for_each(|(y, row)| {
                for (x, o) in row.iter_mut().enumerate() {
                    let s = &raw[(y * wu + x) * 4..(y * wu + x) * 4 + 4];
                    *o = op.apply([s[0] as f32 * k, s[1] as f32 * k, s[2] as f32 * k], s[3] as f32 * k);
                }
            });
        }
        _ => {
            let px = img.to_rgba8();
            let raw = px.as_raw();
            out.par_chunks_mut(wu).enumerate().for_each(|(y, row)| {
                for (x, o) in row.iter_mut().enumerate() {
                    let s = &raw[(y * wu + x) * 4..(y * wu + x) * 4 + 4];
                    *o = op.apply([U8[s[0] as usize], U8[s[1] as usize], U8[s[2] as usize]], U8[s[3] as usize]);
                }
            });
        }
    }
    out
}

/// Apply the footage alpha policy to display-encoded layered artwork.
pub fn straight_pixels(px: &[Pixel], op: AlphaOp) -> Vec<Pixel> {
    px.par_iter().map(|s| op.apply([s[0], s[1], s[2]], s[3].clamp(0.0, 1.0))).collect()
}
#[cfg(test)]
mod tests {
    use super::*;

    /// A JPEG, white on its left half, that says its camera was held on the side (EXIF orientation 6: a
    /// quarter turn clockwise shows it upright).
    pub(crate) fn turned_photo() -> Vec<u8> {
        use image::ImageEncoder;
        let pixels: Vec<u8> = (0..32 * 16).flat_map(|i| [if i % 32 < 16 { 255 } else { 0 }; 3]).collect();
        let exif = b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
        let mut bytes = Vec::new();
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 95);
        encoder.set_exif_metadata(exif.to_vec()).expect("exif");
        encoder.write_image(&pixels, 32, 16, image::ExtendedColorType::Rgb8).expect("jpeg");
        bytes
    }

    /// A photo taken with the phone upright stands upright, alone and as a frame of a sequence.
    #[test]
    fn a_photo_stands_as_its_camera_was_held() {
        let upright = |source: &dyn MediaSource| {
            let frame = source.video_frame(FrameRequest::full(Tick::ZERO)).expect("frame");
            assert_eq!((frame.width, frame.height), (16, 32));
            assert_eq!(source.info().video.as_ref().map(|v| (v.width, v.height)), Some((16, 32)));
            let luma = frame.luma8();
            assert!(luma[..16 * 14].iter().all(|v| *v > 200) && luma[16 * 18..].iter().all(|v| *v < 50), "white on top");
        };
        upright(&StillSource::decode("photo.jpg", &turned_photo()).expect("photo"));
        let loader: crate::sequence::FrameLoader = Arc::new(|_: &str| Ok(turned_photo()));
        let frames = vec![Some("p1.jpg".to_string()), Some("p2.jpg".to_string())];
        upright(&crate::sequence::ImageSequenceSource::new("p", frames, FrameRate::FPS_25, loader).expect("sequence"));
    }
    #[test]
    fn linear_still_and_straight_artwork() {
        let img = image::DynamicImage::ImageRgba32F(image::ImageBuffer::from_raw(1, 1, vec![0.25, 0., 1.5, 0.5]).expect("one pixel"));
        let op = AlphaOp { mode: AlphaMode::Straight, matte: [0.; 3], preserve_rgb: true };
        let p = display_pixels(&img, op);
        assert_eq!(p, [[0.125, 0., 0.75, 0.5]]);
        assert_eq!(p, straight_pixels(&[[0.25, 0., 1.5, 0.5]], op));
        let encoded = display_pixels(&img, AlphaOp { preserve_rgb: false, ..op });
        assert!(encoded[0][0] > 0.26 && encoded[0][2] > 0.5);
    }
}
