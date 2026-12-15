//! Sound for movie exports. Hosts resolve paths. Kits supply the playback
//! intervals of embedded media, all on the same sample clock as the writer.
use super::{AudioCue, Format, Invalid, Master, Mix, MixPlan, Result, SampleOptions, recording};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use std::sync::Arc;

const HZ: u32 = 48000;
const LIMIT: usize = super::MAX_SAMPLES / 2;
const WINDOW_LIMIT: usize = 120 * HZ as usize;

struct Input {
    name: String,
    bytes: Arc<[u8]>,
    frames: usize,
    repeat: bool,
}

fn decode(name: &str, bytes: Arc<[u8]>, count: usize) -> Result<Vec<f32>> {
    if count == 0 || count > LIMIT {
        return Err(Invalid("sound exceeds the sample budget"));
    }
    let opts = SampleOptions { format: Format::F32le, channels: Some(2), sample_rate: Some(HZ), count: Some(count), ..Default::default() };
    let mut pcm = Vec::new();
    recording(name, bytes, opts, &mut pcm)?;
    Ok(pcm.as_chunks::<4>().0.iter().copied().map(f32::from_le_bytes).collect())
}

/// Keep the sound of an editable clip without retaining its encoded pictures.
/// The caller has already established that the clip contains an audio track.
pub fn clip_sound(name: &str, bytes: Arc<[u8]>, seconds: f64) -> Result<Arc<[u8]>> {
    let pcm = decode(name, bytes, (seconds * f64::from(HZ)).ceil() as usize)?;
    Ok(kition_media_source::wav::write_wav16(&pcm, 2, HZ).into())
}

pub struct Soundtrack {
    plan: MixPlan,
    inputs: Vec<Input>,
    source_audio: bool,
    window: bool,
}

impl Soundtrack {
    /// Read optional audio cues from an export request. No path reaches a decoder.
    pub fn new(count: u32, fps: u32, options: &Value) -> Result<Self> {
        Self::read(count, fps, options, None)
    }

    /// Read cues placed at absolute frame numbers. An excerpt starts with
    /// the source and its automation already advanced to its first frame.
    pub fn from_frames(count: u32, fps: u32, first: i32, options: &Value) -> Result<Self> {
        Self::read(count, fps, options, Some(first))
    }

    fn read(count: u32, fps: u32, options: &Value, first: Option<i32>) -> Result<Self> {
        if count == 0 || fps == 0 {
            return Err(Invalid("invalid movie duration"));
        }
        let frames = (u64::from(count) * u64::from(HZ) + u64::from(fps / 2)) / u64::from(fps);
        let duration = frames as f64 / f64::from(HZ);
        let source_audio = match options.get("sourceAudio") {
            None => true,
            Some(v) => v.as_bool().ok_or(Invalid("sourceAudio must be a boolean"))?,
        };
        let mut track = Self { plan: MixPlan { duration, cues: Vec::new() }, inputs: Vec::new(), source_audio, window: first.is_some() };
        if let Some(value) = options.get("audio") {
            let cues = value.as_array().filter(|a| a.len() <= 128).ok_or(Invalid("audio must be an array of up to 128 cues"))?;
            let mut remaining = 64 << 20;
            for cue in cues {
                let wav = first.is_some() && cue.get("wav").is_some();
                let field = if wav { "wav" } else { "data" };
                let encoded = cue.get(field).and_then(Value::as_str).ok_or(Invalid("expected base64 recording data"))?;
                if encoded.len() > remaining {
                    return Err(Invalid("encoded recordings exceed 64 MiB"));
                }
                remaining -= encoded.len();
                let bytes = STANDARD.decode(encoded).map_err(|_| Invalid("invalid base64 recording"))?;
                if wav && (cue.get("name").is_some() || !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WAVE")) {
                    return Err(Invalid("expected a WAV recording"));
                }
                let mut timing = serde_json::Map::new();
                for (key, value) in cue.as_object().ok_or(Invalid("expected an audio cue"))? {
                    if key != field {
                        timing.insert(key.clone(), value.clone());
                    }
                }
                if let Some(start) = first {
                    let frame = timing
                        .remove("frame")
                        .and_then(|v| v.as_i64())
                        .and_then(|v| i32::try_from(v).ok())
                        .ok_or(Invalid("expected an integer cue frame"))?;
                    let delta = i64::from(frame) - i64::from(start);
                    let sample = (delta * i64::from(HZ) + i64::from(fps / 2)).div_euclid(i64::from(fps));
                    if timing.insert("at".into(), Value::from(sample as f64 / f64::from(HZ))).is_some() {
                        return Err(Invalid("use frame for absolute cues"));
                    }
                }
                let repeat = match timing.remove("loop") {
                    Some(v) => v.as_bool().ok_or(Invalid("loop must be a boolean"))?,
                    None => false,
                };
                let name = match timing.remove("name") {
                    None => String::from("audio.wav"),
                    Some(Value::String(s)) if !s.contains(['/', '\\']) => s,
                    _ => return Err(Invalid("expected a recording name")),
                };
                if timing.contains_key("file") {
                    return Err(Invalid("unexpected file in cue"));
                }
                let cue = serde_json::from_value(Value::Object(timing)).map_err(|_| Invalid("invalid audio cue options"))?;
                track.add(&name, bytes.into(), cue, repeat)?;
            }
        }
        Ok(track)
    }

    /// Whether the kit should include the original sounds of visible media.
    pub fn source_audio(&self) -> bool {
        self.source_audio
    }

    /// Mix an embedded recording at the given time in seconds. Each source
    /// gets its own key even if two assets share the same display name.
    pub fn add(&mut self, name: &str, bytes: Arc<[u8]>, mut cue: AudioCue, repeat: bool) -> Result<()> {
        if self.inputs.len() >= 256 || !(0.0..=8.0).contains(&cue.gain.unwrap_or(1.)) {
            return Err(Invalid("expected at most 256 sounds with gain between 0 and 8"));
        }
        if self.window {
            if cue.duration.is_some_and(|d| !d.is_finite() || d <= 0.) {
                return Err(Invalid("expected a positive cue duration"));
            }
            if cue.at >= self.plan.duration || cue.duration.is_some_and(|d| cue.at + d <= 0.) {
                return Ok(());
            }
        }
        let end = cue.duration.map_or(self.plan.duration, |d| (cue.at + d).min(self.plan.duration));
        let seconds = cue.offset + (end - cue.at) * cue.rate.unwrap_or(1.);
        let mut frames = (seconds * f64::from(HZ)).ceil() as usize;
        if self.window {
            frames = frames.min(WINDOW_LIMIT);
        }
        if frames == 0 || frames > LIMIT {
            return Err(Invalid("invalid or excessive cue duration"));
        }
        cue.file = self.inputs.len().to_string();
        self.inputs.push(Input { name: name.into(), bytes, frames, repeat });
        self.plan.cues.push(cue);
        Ok(())
    }

    pub fn finish(self) -> Result<Option<Mix>> {
        if self.inputs.is_empty() {
            return Ok(None);
        }
        let mut inputs = self.inputs.into_iter();
        let mut budget = if self.window { WINDOW_LIMIT * 4 } else { LIMIT * 2 };
        let load = |_: &str, _: u32, _: usize| {
            let input = inputs.next().ok_or(Invalid("missing sound"))?;
            if budget == 0 {
                return Err(Invalid("too much audio to decode at once"));
            }
            let mut pcm = decode(&input.name, input.bytes, input.frames.min(budget.saturating_add(1)))?;
            if input.repeat {
                if input.frames > budget || pcm.is_empty() {
                    return Err(Invalid("invalid or excessive audio loop"));
                }
                let n = pcm.len();
                pcm.resize(input.frames * 2, 0.);
                for i in n..pcm.len() {
                    pcm[i] = pcm[i % n];
                }
            }
            budget = budget.checked_sub(pcm.len() / 2).ok_or(Invalid("too much audio to decode at once"))?;
            Ok(pcm)
        };
        let mut wav = Vec::new();
        let cfg = Master { channels: 2, sample_rate: HZ, bits: Some(16), peak_dbtp: Some(-1.5), ..Default::default() };
        super::mix::render(self.plan, load, &mut wav, cfg, self.window)?;
        Ok(Some(Mix::Wav { wav: wav.into(), bitrate: None }))
    }
}
