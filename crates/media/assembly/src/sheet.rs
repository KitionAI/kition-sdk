//! Review images from video or a stream of tightly packed RGBA frames.
use super::*;
use image::{ImageEncoder, Rgb, RgbImage, imageops};

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Sheet {
    pub size: Option<[u32; 2]>,
    pub cols: u32,
    pub rows: u32,
    #[serde(default)]
    pub padding: u32,
    #[serde(default)]
    pub margin: u32,
    #[serde(default)]
    pub background: [u8; 3],
    /// Presentation frame numbers for video. For raw input specify source instead.
    pub frames: Option<Vec<usize>>,
    pub source: Option<[u32; 2]>,
}

struct Grid {
    canvas: RgbImage,
    tile: [u32; 2],
    columns: u32,
    margin: u32,
    gap: u32,
    slots: usize,
}

impl Grid {
    fn new(spec: &Sheet, source: [u32; 2]) -> Result<Self> {
        let tile = spec.size.unwrap_or(source);
        frames::dimensions(tile)?;
        let axis = |count: u32, size: u32| -> Result<u32> {
            if count == 0 || count > 8192 || spec.padding > 8192 || spec.margin > 8192 {
                return Err(Invalid("invalid contact sheet layout"));
            }
            Ok(2 * spec.margin + count * size + (count - 1) * spec.padding)
        };
        let w = axis(spec.cols, tile[0])?;
        let h = axis(spec.rows, tile[1])?;
        frames::dimensions([w, h])?;
        Ok(Self {
            canvas: RgbImage::from_pixel(w, h, Rgb(spec.background)),
            tile,
            columns: spec.cols,
            margin: spec.margin,
            gap: spec.padding,
            slots: (spec.cols * spec.rows) as usize,
        })
    }
    fn put(&mut self, i: usize, frame: &RgbImage) -> Result<()> {
        if i >= self.slots {
            return Err(Invalid("too many frames for sheet"));
        }
        let x = self.margin + (i as u32 % self.columns) * (self.tile[0] + self.gap);
        let y = self.margin + (i as u32 / self.columns) * (self.tile[1] + self.gap);
        imageops::replace(&mut self.canvas, frame, x.into(), y.into());
        Ok(())
    }
    fn finish(self, jpeg: bool, out: impl Write) -> Result<[u32; 2]> {
        let (w, h) = self.canvas.dimensions();
        let pixels = self.canvas.as_raw();
        let color = image::ExtendedColorType::Rgb8;
        if jpeg {
            image::codecs::jpeg::JpegEncoder::new_with_quality(out, 96).write_image(pixels, w, h, color)?;
        } else {
            image::codecs::png::PngEncoder::new(out).write_image(pixels, w, h, color)?;
        }
        Ok([w, h])
    }
}

pub fn sheet(input: impl ByteSource, spec: Sheet, jpeg: bool, out: impl Write) -> Result<[u32; 2]> {
    if spec.source.is_some() {
        return Err(Invalid("source is for raw RGBA sheets"));
    }
    let shot = Shot::open(input)?;
    let video = shot.video.video().ok_or(Invalid("missing movie size"))?;
    let mut grid = Grid::new(&spec, [video.width.into(), video.height.into()])?;
    let frames = spec.frames.ok_or(Invalid("give the frame numbers"))?;
    if frames.is_empty() || frames.len() > grid.slots {
        return Err(Invalid("invalid frame count for sheet"));
    }
    let opts = SampleOptions { format: Format::Rgb24, size: Some(grid.tile), ..Default::default() };
    for (i, index) in frames.into_iter().enumerate() {
        shot.pictures(index, 1, |p| {
            let mut rgb = Vec::new();
            samples::image(p, &opts, &mut rgb)?;
            let tile = RgbImage::from_raw(grid.tile[0], grid.tile[1], rgb).ok_or(Invalid("invalid sheet tile"))?;
            grid.put(i, &tile)
        })?;
    }
    grid.finish(jpeg, out)
}

pub fn raw_sheet(mut input: impl Read, spec: Sheet, jpeg: bool, out: impl Write) -> Result<[u32; 2]> {
    if spec.frames.is_some() {
        return Err(Invalid("raw sheets consume every frame"));
    }
    let size = spec.source.ok_or(Invalid("missing raw frame size"))?;
    frames::dimensions(size)?;
    let mut grid = Grid::new(&spec, size)?;
    let [w, h] = size;
    let mut bytes = vec![0; (w * h * 4) as usize];
    let mut count = 0;
    while input.read(&mut bytes[..1])? != 0 {
        if count >= grid.slots {
            return Err(Invalid("too many raw frames for sheet"));
        }
        input.read_exact(&mut bytes[1..])?;
        let rgb = RgbImage::from_fn(w, h, |x, y| {
            let i = ((y * w + x) * 4) as usize;
            Rgb([bytes[i], bytes[i + 1], bytes[i + 2]])
        });
        let tile = if grid.tile == size { rgb } else { imageops::resize(&rgb, grid.tile[0], grid.tile[1], imageops::FilterType::Lanczos3) };
        grid.put(count, &tile)?;
        count += 1;
    }
    if count == 0 {
        return Err(Invalid("empty frame stream"));
    }
    grid.finish(jpeg, out)
}
