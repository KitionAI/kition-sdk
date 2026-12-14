//! File-oriented SDK operations. These do not require an installed editor.
use kition_media_assembly::{self as media, Assembly, Mix, RawFrames};
use serde::Deserialize;
use serde_json::Value;
use std::fs::File;
use std::io;
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Assemble {
    #[serde(default)]
    files: Vec<String>,
    audio: Option<String>,
    audio_from: Option<String>,
    #[serde(default)]
    silent: bool,
    audio_bitrate: Option<u32>,
    size: Option<[u32; 2]>,
    quality: Option<u8>,
    title: Option<String>,
    comment: Option<String>,
    captions: Option<media::Captions>,
    cover_png: Option<String>,
    audio_language: Option<String>,
    level: Option<u8>,
    max_kbps: Option<u32>,
    key_interval: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Encode {
    size: [u32; 2],
    fps: Option<u32>,
    resize: Option<[u32; 2]>,
    frames: u32,
    pixel_format: String,
    quality: Option<u8>,
}

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn open(path: &str) -> Result<File> {
    File::open(path).map_err(|e| format!("{path}: {e}").into())
}

fn mp4(input: &str, params: Value, dest: &mut File) -> Result<Value> {
    let options: Assemble = serde_json::from_value(params)?;
    if [options.silent, options.audio.is_some(), options.audio_from.is_some()].into_iter().filter(|v| *v).count() != 1
        || (options.audio.is_none() && options.audio_bitrate.is_some())
    {
        return Err("choose audio (WAV), audioFrom (MP4) or silent=true. audioBitrate applies only to WAV".into());
    }
    let files = std::iter::once(input).chain(options.files.iter().map(String::as_str)).map(open).collect::<Result<Vec<_>>>()?;
    let mix = if let Some(path) = options.audio {
        let wav = std::fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
        Some(Mix::Wav { wav: wav.into(), bitrate: options.audio_bitrate })
    } else if let Some(path) = options.audio_from {
        Some(Mix::Aac(Box::new(open(&path)?)))
    } else {
        None
    };
    let metadata = [("©nam", options.title), ("©cmt", options.comment)].into_iter().filter_map(|(k, v)| v.map(|v| (k.to_owned(), v))).collect();
    let assembly = Assembly {
        mix,
        metadata,
        captions: options.captions,
        cover_png: options.cover_png.map(std::fs::read).transpose()?,
        audio_language: options.audio_language,
        level: options.level,
        max_kbps: options.max_kbps,
        key_interval: options.key_interval,
        size: options.size,
        quality: options.quality,
    };
    Ok(serde_json::to_value(media::assemble(files, dest, assembly)?)?)
}

fn encode(input: &str, params: Value, dest: &mut File, png: bool) -> Result<Value> {
    let p: Encode = serde_json::from_value(params)?;
    let rgba = match p.pixel_format.as_str() {
        "rgb24" => false,
        "image" if !png => false,
        "rgba" => true,
        "rgba-over" if !png => true,
        _ => return Err("pixelFormat must be rgba, rgb24 or (MP4 only) image or rgba-over".into()),
    };
    if png {
        if p.frames != 1 || p.fps.is_some() || p.quality.is_some() {
            return Err("PNG needs one frame without fps or quality".into());
        }
        if input == "-" {
            media::encode_still(io::stdin().lock(), dest, p.size, rgba, p.resize)?;
        } else {
            media::encode_still(open(input)?, dest, p.size, rgba, p.resize)?;
        }
        return Ok(serde_json::json!({"size":p.resize.unwrap_or(p.size),"frames":1}));
    }
    if p.resize.is_some() {
        return Err("resize is for PNG stills".into());
    }
    let raw = RawFrames { size: p.size, fps: p.fps.ok_or("MP4 requires fps")?, count: p.frames, rgba, quality: p.quality.unwrap_or(18) };
    let mut source: Box<dyn io::Read> = if input == "-" { Box::new(io::stdin().lock()) } else { Box::new(open(input)?) };
    let report = match p.pixel_format.as_str() {
        "image" => media::encode_images(&mut source, dest, raw)?,
        "rgba-over" => media::encode_layers(&mut source, dest, raw)?,
        _ => media::encode_frames(&mut source, dest, raw)?,
    };
    Ok(serde_json::to_value(report)?)
}

fn extract(input: &str, opts: media::SampleOptions, out: &mut dyn io::Write) -> std::result::Result<media::SampleReport, media::Error> {
    let ext = Path::new(input).extension().and_then(|v| v.to_str()).unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "mp3" | "flac" | "wav" | "aiff" => media::recording(input, std::fs::read(input)?.into(), opts, out),
        "png" | "jpg" | "jpeg" => media::texture(&std::fs::read(input)?, opts, out),
        _ => media::samples(File::open(input)?, opts, out),
    }
}

#[derive(Default)]
struct Pcm(Vec<f32>);

impl io::Write for Pcm {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let (samples, rest) = bytes.as_chunks::<4>();
        if !rest.is_empty() || self.0.len() + samples.len() > media::MAX_SAMPLES {
            return Err(io::Error::other("expected complete PCM up to 256 MiB"));
        }
        self.0.extend(samples.iter().copied().map(f32::from_le_bytes));
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn cue(name: &str, hz: u32, channels: usize) -> std::result::Result<Vec<f32>, media::Error> {
    let opts = media::SampleOptions { format: media::Format::F32le, sample_rate: Some(hz), channels: Some(channels), ..Default::default() };
    let mut pcm = Pcm::default();
    extract(name, opts, &mut pcm).map_err(|e| io::Error::other(format!("{name}: {e}")))?;
    Ok(pcm.0)
}

pub(super) fn run(operation: &str, input: &str, output: Option<&str>, params: Value) -> Result<Value> {
    if operation == "composite" {
        use std::io::{Read, Write};
        if input != "-" || output != Some("-") || params != serde_json::json!({}) {
            return Err("composite reads two RGBA planes from stdin and requires --output -".into());
        }
        const MAX: usize = 2 * 4 * 33_554_432;
        let mut data = Vec::new();
        io::stdin().lock().take(MAX as u64 + 1).read_to_end(&mut data)?;
        if data.is_empty() || data.len() > MAX || !data.len().is_multiple_of(8) {
            return Err("expected two RGBA layers of up to 32 megapixels".into());
        }
        let n = data.len() / 2;
        let (bg, fg) = data.split_at_mut(n);
        media::composite_rgba(bg, fg)?;
        io::stdout().lock().write_all(fg)?;
        return Ok(serde_json::json!({"pixels":n/4}));
    }
    if operation == "dsp" {
        if output != Some("-") {
            return Err("dsp requires --output -".into());
        }
        let settings: media::Dsp = serde_json::from_value(params)?;
        let source: Box<dyn io::Read> = if input == "-" { Box::new(io::stdin().lock()) } else { Box::new(open(input)?) };
        let count = media::process_signal(source, io::BufWriter::new(io::stdout().lock()), settings)?;
        return Ok(serde_json::json!({"samples":count,"format":"f64le"}));
    }
    if operation == "levels" {
        if output.is_some() || params != serde_json::json!({}) {
            return Err("levels accepts a source file only".into());
        }
        let opts = media::SampleOptions { format: media::Format::F32le, ..Default::default() };
        let report = extract(input, opts, &mut io::sink())?;
        return Ok(serde_json::json!({"integratedLufs":report.integrated_lufs,"truePeakDbtp":report.true_peak_dbtp,"frames":report.frames}));
    }
    if operation == "black" {
        if output.is_some() {
            return Err("black intervals go to stdout, omit --output".into());
        }
        return Ok(serde_json::to_value(media::black(open(input)?, serde_json::from_value(params)?)?)?);
    }
    if operation == "samples" {
        let opts: media::SampleOptions = serde_json::from_value(params)?;
        if opts.format == media::Format::Packets {
            if output.is_some() {
                return Err("packet reports go to stdout, omit --output".into());
            }
            return Ok(serde_json::to_value(media::samples(open(input)?, opts, io::sink())?)?);
        }
        let extract = |out: &mut dyn io::Write| extract(input, opts, out);
        if output == Some("-") {
            let mut stream = io::BufWriter::new(io::stdout().lock());
            let report = extract(&mut stream)?;
            io::Write::flush(&mut stream)?;
            return Ok(serde_json::to_value(report)?);
        }
        return create(output, |_, file| {
            let mut dest = io::BufWriter::new(file);
            let report = extract(&mut dest)?;
            io::Write::flush(&mut dest)?;
            Ok(serde_json::to_value(report)?)
        });
    }
    create(output, |path, file| {
        let ext = path.extension().and_then(|v| v.to_str()).unwrap_or("").to_ascii_lowercase();
        match (operation, ext.as_str()) {
            ("cut", "mp4") => {
                let spec: media::Cut = serde_json::from_value(params)?;
                let report = media::cut(open(input)?, file, spec, |path| {
                    use io::Read;
                    let mut bytes = Vec::new();
                    const MAX: u64 = 64 * 1024 * 1024;
                    File::open(path)?.take(MAX + 1).read_to_end(&mut bytes)?;
                    if bytes.len() as u64 > MAX {
                        return Err(io::Error::other("card exceeds 64 MiB"));
                    }
                    Ok(bytes)
                })?;
                Ok(serde_json::to_value(report)?)
            }
            ("sheet", "png" | "jpg" | "jpeg") => {
                let spec: media::Sheet = serde_json::from_value(params)?;
                let jpeg = ext != "png";
                let size = if spec.source.is_some() {
                    media::raw_sheet(open(input)?, spec, jpeg, file)?
                } else {
                    media::sheet(open(input)?, spec, jpeg, file)?
                };
                Ok(serde_json::json!({"size":size}))
            }
            ("wave", "wav") => {
                let settings: media::Wave = serde_json::from_value(params)?;
                let source: Box<dyn io::Read> = if input == "-" { Box::new(io::stdin().lock()) } else { Box::new(open(input)?) };
                let frames = media::wave(source, io::BufWriter::new(file), settings)?;
                Ok(serde_json::json!({"frames":frames}))
            }
            ("mix", "wav") => {
                use io::Read;
                let source: Box<dyn Read> = if input == "-" { Box::new(io::stdin().lock()) } else { Box::new(open(input)?) };
                let mut recipe = Vec::new();
                const MAX: u64 = 16 * 1024 * 1024;
                source.take(MAX + 1).read_to_end(&mut recipe)?;
                if recipe.len() as u64 > MAX {
                    return Err("mix plan exceeds 16 MiB".into());
                }
                let plan: media::MixPlan = serde_json::from_slice(&recipe)?;
                let settings: media::Master = serde_json::from_value(params)?;
                Ok(serde_json::to_value(media::mix(plan, cue, io::BufWriter::new(file), settings)?)?)
            }
            ("master", "wav") => {
                let settings: media::Master = serde_json::from_value(params)?;
                let dest = io::BufWriter::new(file);
                let report =
                    if input == "-" { media::master(io::stdin().lock(), dest, settings)? } else { media::master(open(input)?, dest, settings)? };
                Ok(serde_json::to_value(report)?)
            }
            ("assemble", "mp4") => mp4(input, params, file),
            ("encode-frames", "mp4" | "png") => encode(input, params, file, ext == "png"),
            _ => Err("expected WAV for master or mix, PNG or JPEG for sheet, MP4 for assemble or cut, MP4 or PNG for encode-frames".into()),
        }
    })
}

fn create(output: Option<&str>, write: impl FnOnce(&Path, &mut File) -> Result<Value>) -> Result<Value> {
    let path = Path::new(output.ok_or("give a new file with --output")?);
    if path.try_exists()? {
        return Err(format!("output already exists: {}", path.display()).into());
    }
    let dir = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    let value = write(path, temp.as_file_mut())?;
    temp.persist_noclobber(path)?;
    Ok(value)
}
