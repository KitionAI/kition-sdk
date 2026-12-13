use super::*;
use kition_media_aac::{Encoder, EncoderConfig};
use kition_media_source::{MediaSource, wav::WavSource};

pub(super) struct Soundtrack {
    pub rate: u32,
    pub total: u64,
    mode: Mode,
}

enum Mode {
    Encode(Box<Encoding>),
    Copy { data: Box<dyn ByteSource + Send + Sync>, track: usize, samples: std::vec::IntoIter<mp4::Sample>, skip: u64 },
}

struct Encoding {
    wav: WavSource,
    encoder: Encoder,
    track: usize,
    rate: u32,
    total: u64,
    read: u64,
    remaining: u64,
}

impl Soundtrack {
    pub fn new<W: Write + Seek>(mux: &mut Mp4Writer<W>, clock: Clock, frames: u64, mix: Mix, language: Option<String>) -> Result<Self> {
        let (wav, bitrate) = match mix {
            Mix::Aac(data) => return Self::copy(mux, clock, frames, data, language),
            Mix::Wav { wav, bitrate } => (wav, bitrate),
        };
        if !kition_media_source::wav::sniff(&wav) {
            return Err(Invalid("expected a WAV mix"));
        }
        let wav = WavSource::parse("soundtrack", wav)?;
        let info = &wav.info().audio_streams[0];
        let (rate, channels) = (info.sample_rate, info.channels);
        if !(1..=2).contains(&channels) || !matches!(rate, 32000 | 44100 | 48000) {
            return Err(Invalid("expected a mono or stereo 32/44.1/48 kHz mix"));
        }
        let total = clock.audio_frames(frames, rate)?;
        if total == 0 || wav.info().duration.to_units_floor(i64::from(rate)) as u64 != total {
            return Err(Invalid("WAV length does not match the picture duration to the nearest sample"));
        }
        let encoder = Encoder::new(EncoderConfig::cbr(rate, channels as usize, bitrate.unwrap_or(128_000 * channels)))?;
        let mut config = TrackConfig::new(SampleEntry::aac(encoder.audio_specific_config(), channels, rate), rate);
        if let Some(lang) = language {
            config.language = lang;
        }
        let priming = encoder.priming_samples();
        config.edits.push(Edit { segment_duration: clock.duration(frames)?, media_time: priming.into(), media_rate: 65536 });
        let track = mux.add_track(config)?;
        let enc = Encoding { wav, encoder, track, rate, total, read: 0, remaining: total + u64::from(priming) };
        Ok(Self { rate, total, mode: Mode::Encode(Box::new(enc)) })
    }

    fn copy<W: Write + Seek>(
        mux: &mut Mp4Writer<W>,
        clock: Clock,
        frames: u64,
        data: Box<dyn ByteSource + Send + Sync>,
        language: Option<String>,
    ) -> Result<Self> {
        let movie = mp4::open(&data)?;
        let src = track(&movie, TrackKind::Audio)?;
        let report = samples::audio_info(&movie, src)?.0;
        let rate = report.timescale;
        let total = clock.audio_frames(frames, rate)?;
        let skip = src.edit_offset.unsigned_abs();
        if total == 0 || total != report.frames || src.duration != skip + total {
            return Err(Invalid("expected a complete AAC track matching the picture duration"));
        }
        let mut config = TrackConfig::new(src.entries[0].clone(), rate);
        config.language = language.unwrap_or_else(|| src.language.clone());
        config.edits.push(Edit { segment_duration: clock.duration(frames)?, media_time: skip as i64, media_rate: 65536 });
        let track = mux.add_track(config)?;
        let samples = movie.tracks.into_iter().find(|t| t.kind == TrackKind::Audio).ok_or(Invalid("missing audio"))?.samples.into_iter();
        Ok(Self { rate, total, mode: Mode::Copy { data, track, samples, skip } })
    }

    pub fn write_until<W: Write + Seek>(&mut self, mux: &mut Mp4Writer<W>, end: u64) -> Result<()> {
        match &mut self.mode {
            Mode::Encode(encoder) => encoder.write_until(mux, end),
            Mode::Copy { data, track, samples, skip } => {
                while samples.as_slice().first().is_some_and(|s| (s.dts as u64) < *skip + end) {
                    let s = samples.next().ok_or(Invalid("missing AAC sample"))?;
                    mux.write_sample(
                        *track,
                        WriteSample { data: &packet(data, &s)?, duration: s.duration, composition_offset: 0, is_sync: s.is_sync },
                    )?;
                }
                Ok(())
            }
        }
    }

    pub fn finish<W: Write + Seek>(self, mux: &mut Mp4Writer<W>) -> Result<()> {
        match self.mode {
            Mode::Encode(enc) => enc.finish(mux),
            Mode::Copy { samples, .. } if samples.len() != 0 => Err(Invalid("incomplete AAC copy")),
            Mode::Copy { .. } => Ok(()),
        }
    }
}

impl Encoding {
    fn write<W: Write + Seek>(&mut self, mux: &mut Mp4Writer<W>, units: Vec<Vec<u8>>) -> Result<()> {
        for data in units {
            let duration = self.remaining.min(1024) as u32;
            if duration == 0 {
                return Err(Invalid("unexpected AAC padding packet"));
            }
            mux.write_sample(self.track, WriteSample { data: &data, duration, composition_offset: 0, is_sync: true })?;
            self.remaining -= u64::from(duration);
        }
        Ok(())
    }
    pub fn write_until<W: Write + Seek>(&mut self, mux: &mut Mp4Writer<W>, end: u64) -> Result<()> {
        while self.read < end {
            let count = (end - self.read).min(8192) as usize;
            let block = self.wav.audio(self.read as i64, count, self.rate)?;
            let channels = block.channels.iter().map(Vec::as_slice).collect::<Vec<_>>();
            let units = self.encoder.encode(&channels);
            self.write(mux, units)?;
            self.read += count as u64;
        }
        Ok(())
    }
    pub fn finish<W: Write + Seek>(mut self, mux: &mut Mp4Writer<W>) -> Result<()> {
        let units = self.encoder.flush();
        self.write(mux, units)?;
        if self.remaining != 0 || self.read != self.total {
            return Err(Invalid("incomplete AAC stream"));
        }
        Ok(())
    }
}
