//! The music in a WAV file: the tempos, meters and sections a piece was written with, so an editor
//! that cuts to it finds its beats without guessing them from the sound.
//!
//! The `kmus` chunk holds them exactly, as JSON (`{"format": 1, "origin": 0, "map": {…}}`). The
//! standard `cue ` and `LIST`/`adtl` chunks beside it mark where the sections start, for other
//! programs. All three follow the `data` chunk, so the sound reads the same without them.

use std::io;

use kition_kdm::beat::{BEATS_PER_QUARTER, Beat};
use kition_kdm::music_map::MusicMap;
use kition_kdm::tick::{TICKS_PER_SECOND, Tick};
use serde_json::{Value, json};

use crate::ByteReader;

/// The chunk's id.
pub const CHUNK: &[u8; 4] = b"kmus";

/// The largest chunk read: far above any real piece's.
const MAX_CHUNK: u64 = 16 << 20;

/// The music a file holds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MusicTag {
    pub map: MusicMap,
    /// Where in the music the file's first sample is: 0, or the start of the exported part.
    pub origin: Tick,
}

impl MusicTag {
    /// The music `file` holds, found from its chunks' headers without reading the sound; `None` when
    /// it is no RIFF/WAVE file or holds none. An error is the reader's own.
    pub fn read(file: &dyn ByteReader) -> io::Result<Option<MusicTag>> {
        let mut head = [0; 12];
        if file.len() < 12 {
            return Ok(None);
        }
        file.read_at(0, &mut head)?;
        if !head.starts_with(b"RIFF") || !head.ends_with(b"WAVE") {
            return Ok(None);
        }
        let mut at = 12;
        while at + 8 <= file.len() {
            let mut head = [0; 8];
            file.read_at(at, &mut head)?;
            let [a, b, c, d, size @ ..] = head;
            let len = u64::from(u32::from_le_bytes(size));
            if [a, b, c, d] == *CHUNK {
                if len > MAX_CHUNK || at + 8 + len > file.len() {
                    return Ok(None);
                }
                let mut body = vec![0; len as usize];
                file.read_at(at + 8, &mut body)?;
                return Ok(MusicTag::from_chunk(&body));
            }
            at += 8 + len + len % 2;
        }
        Ok(None)
    }

    /// The tag in the body of a `kmus` chunk; `None` when it is damaged or of a later format: the
    /// file is then a recording like any other.
    pub fn from_chunk(body: &[u8]) -> Option<MusicTag> {
        let value: Value = serde_json::from_slice(body).ok()?;
        if body.len() as u64 > MAX_CHUNK || value.get("format")?.as_u64()? != 1 {
            return None;
        }
        Some(MusicTag { map: MusicMap::from_value(value.get("map")?).ok()?, origin: Tick::from_value(value.get("origin")?).ok()? })
    }

    fn to_chunk(&self) -> Vec<u8> {
        json!({ "format": 1, "origin": self.origin, "map": self.map.to_value() }).to_string().into_bytes()
    }

    /// `wav`, a whole RIFF/WAVE file, with this music after its sound. Refused when it is no such
    /// file, grows past what RIFF can say, or the map cannot be played.
    pub fn write_into(&self, mut wav: Vec<u8>, sample_rate: u32) -> Result<Vec<u8>, String> {
        if wav.len() < 12 || &wav[..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
            return Err("only a RIFF/WAVE file holds music".into());
        }
        let timing = self.map.timing()?;
        let mut cues = Vec::new();
        for section in &self.map.sections {
            let tick = timing.tick_at(section.start)?.ticks() - self.origin.ticks();
            if tick >= 0 {
                cues.push((sample_at(tick, sample_rate), section.name.as_str()));
            }
        }
        if !cues.is_empty() {
            append(&mut wav, b"cue ", &cue_chunk(&cues));
            append(&mut wav, b"LIST", &label_chunk(&cues));
        }
        append(&mut wav, CHUNK, &self.to_chunk());
        let size = u32::try_from(wav.len() - 8).map_err(|_| "a WAV file is at most 4 GB".to_owned())?;
        wav[4..8].copy_from_slice(&size.to_le_bytes());
        Ok(wav)
    }

    /// The beats (quarter notes) from `start` to before `end`, both in the file's time: each one's
    /// time in the file.
    pub fn beats(&self, start: Tick, end: Tick) -> Vec<Tick> {
        let Ok(timing) = self.map.timing() else { return Vec::new() };
        let quarter = BEATS_PER_QUARTER;
        let from = Tick::new(start.ticks().max(0).saturating_add(self.origin.ticks())).unwrap_or_default();
        let mut beat = timing.beat_at(from).units() / quarter * quarter;
        let mut out = Vec::new();
        while let Some(at) = Beat::new(beat).ok().and_then(|beat| timing.tick_at(beat).ok()) {
            let at = at.ticks() - self.origin.ticks();
            if at >= end.ticks() {
                break;
            }
            if at >= start.ticks()
                && let Ok(tick) = Tick::new(at)
            {
                out.push(tick);
            }
            beat += quarter;
        }
        out
    }

    /// The tempo at `at`, in the file's time, in beats (quarter notes) a minute.
    pub fn bpm_at(&self, at: Tick) -> f64 {
        let at = Tick::new(at.ticks().max(0).saturating_add(self.origin.ticks())).unwrap_or_default();
        self.map.timing().map_or(120.0, |timing| f64::from(timing.milli_bpm_at(timing.beat_at(at))) / 1_000.0)
    }

    /// The sections heard from `start` to before `end`, all in the file's time, cut where those cut
    /// them.
    pub fn parts(&self, start: Tick, end: Tick) -> Vec<Part> {
        let Ok(timing) = self.map.timing() else { return Vec::new() };
        let file = |beat: i64| {
            let tick = Beat::new(beat).ok().and_then(|beat| timing.tick_at(beat).ok())?.ticks() - self.origin.ticks();
            Tick::new(tick.clamp(start.ticks(), end.ticks().max(start.ticks()))).ok()
        };
        let sections = self.map.sections.iter().filter_map(|section| {
            let from = section.start.units();
            Some(Part { name: section.name.clone(), start: file(from)?, end: file(from + section.duration.units())? })
        });
        sections.filter(|part| part.start < part.end).collect()
    }
}

/// A part of the music, in the file's time.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Part {
    pub name: String,
    pub start: Tick,
    pub end: Tick,
}

/// The sample nearest to `tick`, not negative.
fn sample_at(tick: i64, sample_rate: u32) -> u32 {
    let per_second = i128::from(TICKS_PER_SECOND);
    u32::try_from((2 * i128::from(tick) * i128::from(sample_rate) + per_second) / (2 * per_second)).unwrap_or(u32::MAX)
}

/// Adds a chunk, on an even byte and filled to one.
fn append(wav: &mut Vec<u8>, id: &[u8; 4], body: &[u8]) {
    if wav.len() % 2 == 1 {
        wav.push(0);
    }
    wav.extend_from_slice(id);
    wav.extend_from_slice(&u32::try_from(body.len()).unwrap_or(u32::MAX).to_le_bytes());
    wav.extend_from_slice(body);
    if body.len() % 2 == 1 {
        wav.push(0);
    }
}

fn words(out: &mut Vec<u8>, words: &[u32]) {
    words.iter().for_each(|word| out.extend_from_slice(&word.to_le_bytes()));
}

/// The cue points: each its id, its place, the chunk it points into, and the sample.
fn cue_chunk(cues: &[(u32, &str)]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + cues.len() * 24);
    words(&mut out, &[cues.len() as u32]);
    for (id, (sample, _)) in (1..).zip(cues) {
        words(&mut out, &[id, *sample]);
        out.extend_from_slice(b"data");
        words(&mut out, &[0, 0, *sample]);
    }
    out
}

/// The cue points' names.
fn label_chunk(cues: &[(u32, &str)]) -> Vec<u8> {
    let mut out = b"adtl".to_vec();
    for (id, (_, name)) in (1u32..).zip(cues) {
        let mut body = id.to_le_bytes().to_vec();
        body.extend(name.bytes().filter(|byte| *byte != 0));
        body.push(0);
        append(&mut out, b"labl", &body);
    }
    out
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::MediaSource;
    use crate::reader::MemReader;
    use crate::wav::WavSource;

    /// A mono 16-bit file of `samples` silent samples.
    fn wav(samples: u32) -> Vec<u8> {
        let mut out = b"RIFF".to_vec();
        words(&mut out, &[36 + samples * 2]);
        out.extend_from_slice(b"WAVEfmt ");
        words(&mut out, &[16, 0x0001_0001, 48_000, 96_000, 0x0010_0002]);
        out.extend_from_slice(b"data");
        words(&mut out, &[samples * 2]);
        out.resize(out.len() + samples as usize * 2, 0);
        out
    }

    fn read(wav: &[u8]) -> Option<MusicTag> {
        MusicTag::read(&MemReader(wav.into())).unwrap()
    }

    fn chunks(wav: &[u8]) -> Vec<(String, Vec<u8>)> {
        let mut out = Vec::new();
        let mut at = 12;
        while at < wav.len() {
            let len = u32::from_le_bytes(wav[at + 4..at + 8].try_into().unwrap()) as usize;
            out.push((String::from_utf8(wav[at..at + 4].to_vec()).unwrap(), wav[at + 8..at + 8 + len].to_vec()));
            at += 8 + len + len % 2;
        }
        assert_eq!(at, wav.len(), "the chunks fill the file");
        out
    }

    fn tag(origin: i64) -> MusicTag {
        let map = json!({
            "tempos": [{ "start": 0, "bpm": 120 }, { "start": 80_640, "bpm": 110 }],
            "meters": [{ "start": 0, "numerator": 4, "denominator": 4 }],
            "sections": [{ "name": "Intro", "start": 0, "duration": 80_640 }, { "name": "副歌", "start": 80_640, "duration": 80_640 }]
        });
        MusicTag { map: MusicMap::from_value(&map).unwrap(), origin: Tick::new(origin).unwrap() }
    }

    #[test]
    fn a_file_gives_back_its_music_and_keeps_its_sound() {
        let plain = wav(5);
        let tagged = tag(0).write_into(plain.clone(), 48_000).unwrap();
        assert_eq!(tagged[8..plain.len()], plain[8..], "the sound is where it was");
        assert_eq!(u32::from_le_bytes(tagged[4..8].try_into().unwrap()) as usize, tagged.len() - 8);
        let chunks = chunks(&tagged);
        assert_eq!(chunks.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["fmt ", "data", "cue ", "LIST", "kmus"]);
        assert_eq!(MusicTag::from_chunk(&chunks[4].1), Some(tag(0)));
        assert_eq!(read(&tagged), Some(tag(0)));
        assert_eq!(read(&plain), None);
        // An opened file is the same recording with it as without.
        let open = |bytes: &[u8]| WavSource::parse("a", bytes.into()).unwrap();
        assert_eq!(open(&tagged).info().duration, open(&plain).info().duration);
        assert_eq!(open(&tagged).audio(0, 5, 48_000).unwrap().channels, open(&plain).audio(0, 5, 48_000).unwrap().channels);
        assert_eq!((open(&tagged).music(), open(&plain).music()), (Some(&tag(0)), None));
        // Two cue points: 0, and eight quarter notes at 120 = 4 s = sample 192,000.
        let cues = &chunks[2].1;
        assert_eq!((cues.len(), cues[0]), (52, 2));
        assert_eq!(u32::from_le_bytes(cues[48..52].try_into().unwrap()), 192_000);
        assert!(chunks[3].1.starts_with(b"adtllabl\x0a\0\0\0\x01\0\0\0Intro\0"));
        assert!(chunks[3].1.windows(6).any(|name| name == "副歌".as_bytes()));
    }

    #[test]
    fn beats_are_in_the_files_time() {
        let second = TICKS_PER_SECOND;
        let read = |origin: i64, start: i64, end: i64| {
            tag(origin).beats(Tick::new(start).unwrap(), Tick::new(end).unwrap()).iter().map(|t| t.ticks()).collect::<Vec<_>>()
        };
        assert_eq!(read(0, 0, second), [0, second / 2]);
        assert_eq!(read(0, 1, second + 1), [second / 2, second], "the end is not included, the start is");
        // From 4 s on at 110: a quarter note is 138,554,181,818.18 ticks.
        assert_eq!(read(4 * second, 0, 2 * second), [0, 138_554_181_818, 277_108_363_636, 415_662_545_455]);
        assert_eq!(read(second / 4, 0, second), [second / 4, second * 3 / 4], "a part that starts between two beats");
    }

    #[test]
    fn tempo_and_sections_are_in_the_files_time() {
        let second = TICKS_PER_SECOND;
        let tick = |ticks: i64| Tick::new(ticks).unwrap();
        // The song: 120 for 4 seconds, then 110; the file starts a second into it.
        let tag = tag(second);
        assert_eq!([0, 3 * second - 1, 3 * second].map(|at| tag.bpm_at(tick(at))), [120.0, 120.0, 110.0]);
        let parts = |from: i64, to: i64| {
            tag.parts(tick(from), tick(to)).into_iter().map(|part| (part.name, part.start.ticks(), part.end.ticks())).collect::<Vec<_>>()
        };
        assert_eq!(parts(0, 5 * second), [("Intro".into(), 0, 3 * second), ("副歌".into(), 3 * second, 5 * second)]);
        assert_eq!(parts(second, 3 * second), [("Intro".into(), second, 3 * second)], "one that only begins at the end is not heard");
    }

    #[test]
    fn a_damaged_chunk_is_no_music() {
        let good = tag(0).to_chunk();
        assert!(MusicTag::from_chunk(&good).is_some());
        for end in 0..good.len() {
            assert_eq!(MusicTag::from_chunk(&good[..end]), None);
        }
        for bad in
            [&b"null"[..], b"{}", b"\xff\xfe", br#"{"format":2,"origin":0,"map":{}}"#, br#"{"format":1,"origin":0,"map":{"tempos":[],"meters":[]}}"#]
        {
            assert_eq!(MusicTag::from_chunk(bad), None);
        }
        // Nor is a file cut short anywhere, or one whose sizes lie.
        let whole = tag(0).write_into(wav(5), 48_000).unwrap();
        for end in 0..whole.len() - 1 {
            assert_eq!(read(&whole[..end]), None, "cut at {end}");
        }
        for at in 4..whole.len() - good.len() {
            let mut lying = whole.clone();
            lying[at] = 0xff;
            let _ = read(&lying);
        }
        assert!(tag(0).write_into(b"not a wav".to_vec(), 48_000).is_err());
    }
}
