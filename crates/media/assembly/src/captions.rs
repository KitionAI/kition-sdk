//! Plain UTF-8 timed text, with explicit empty samples for gaps.
use super::*;
use serde::Deserialize;

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cue {
    pub start_ms: u32,
    pub end_ms: u32,
    pub text: String,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Captions {
    pub language: String,
    pub cues: Vec<Cue>,
}

pub(super) fn language(code: &str) -> Result<()> {
    if code.len() != 3 || !code.bytes().all(|b| b.is_ascii_lowercase()) {
        return Err(Invalid("expected a three-letter lowercase language code"));
    }
    Ok(())
}

impl Captions {
    pub(super) fn write<W: Write + Seek>(self, mux: &mut Mp4Writer<W>, end: u64) -> Result<()> {
        language(&self.language)?;
        if self.cues.is_empty() {
            return Err(Invalid("empty subtitle track"));
        }
        let format = mp4::FourCc(*b"tx3g");
        // SampleEntry, display flags, centre/bottom justification, transparent
        // background, default box, white 18px text and one font table entry.
        let mut raw = vec![0; 38];
        raw[7] = 1;
        raw[12] = 1;
        raw[13] = 255;
        raw[31] = 1;
        raw[33] = 18;
        raw[34..].fill(255);
        raw.extend_from_slice(b"\0\0\0\x12ftab\0\x01\0\x01\x05Arial");
        let entry = SampleEntry {
            format,
            data_reference_index: 1,
            codec: CodecConfig::Unknown { fourcc: format, raw },
            video: None,
            audio: None,
            bitrate: None,
        };
        let mut cfg = TrackConfig::new(entry, 1000);
        cfg.language = self.language;
        let id = mux.add_track(cfg)?;
        let mut at = 0;
        for cue in self.cues {
            if cue.start_ms < at || cue.end_ms <= cue.start_ms || u64::from(cue.end_ms) > end || cue.text.trim().is_empty() {
                return Err(Invalid("expected ordered, nonoverlapping captions inside the picture"));
            }
            if cue.start_ms > at {
                mux.write_sample(id, WriteSample { data: &[0, 0], duration: cue.start_ms - at, composition_offset: 0, is_sync: true })?;
            }
            let len = u16::try_from(cue.text.len()).map_err(|_| Invalid("subtitle exceeds 65535 UTF-8 bytes"))?;
            let mut data = len.to_be_bytes().to_vec();
            data.extend_from_slice(cue.text.as_bytes());
            mux.write_sample(id, WriteSample { data: &data, duration: cue.end_ms - cue.start_ms, composition_offset: 0, is_sync: true })?;
            at = cue.end_ms;
        }
        Ok(())
    }
    pub(super) fn read(data: &impl ByteSource, movie: &mp4::Mp4File) -> Result<Option<Self>> {
        let Some(t) = movie.tracks.iter().find(|t| t.kind == TrackKind::Subtitle) else { return Ok(None) };
        if t.entries.len() != 1 || t.entries[0].format.0 != *b"tx3g" || t.timescale == 0 {
            return Ok(None);
        }
        let ms = |v: i64| {
            u32::try_from((i128::from(v) * 1000 + i128::from(t.timescale / 2)) / i128::from(t.timescale))
                .map_err(|_| Invalid("invalid subtitle time"))
        };
        let mut cues = Vec::new();
        for s in &t.samples {
            let bytes = packet(data, s)?;
            let [a, b, rest @ ..] = bytes.as_slice() else { return Err(Invalid("short subtitle packet")) };
            let n = usize::from(u16::from_be_bytes([*a, *b]));
            if n == 0 {
                continue;
            }
            let text =
                std::str::from_utf8(rest.get(..n).ok_or(Invalid("short subtitle text"))?).map_err(|_| Invalid("expected UTF-8 subtitle"))?.to_owned();
            let pts = s.pts.checked_add(t.edit_offset).ok_or(Invalid("invalid subtitle timestamp"))?;
            cues.push(Cue { start_ms: ms(pts)?, end_ms: ms(pts.checked_add(s.duration.into()).ok_or(Invalid("invalid subtitle end"))?)?, text });
        }
        Ok(Some(Self { language: t.language.clone(), cues }))
    }
}
