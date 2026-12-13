use super::*;
use kition_media_aac::{Encoder, EncoderConfig};
use kition_media_source::{MediaSource, wav::WavSource};

pub(super) struct Soundtrack {
    wav: WavSource,
    encoder: Encoder,
    track: usize,
    pub rate: u32,
    pub total: u64,
    read: u64,
    remaining: u64,
}

impl Soundtrack {
    pub fn new<W: Write + Seek>(mux: &mut Mp4Writer<W>, clock: Clock, frames: u64, mix: Mix) -> Result<Self> {
        if !kition_media_source::wav::sniff(&mix.wav) {
            return Err(Invalid("expected a WAV mix"));
        }
        let wav = WavSource::parse("soundtrack", mix.wav)?;
        let info = &wav.info().audio_streams[0];
        let (rate, channels) = (info.sample_rate, info.channels);
        if !(1..=2).contains(&channels) || !matches!(rate, 32000 | 44100 | 48000) {
            return Err(Invalid("expected a mono or stereo 32/44.1/48 kHz mix"));
        }
        let total = clock.audio_frames(frames, rate)?;
        if total == 0 || wav.info().duration.to_units_floor(i64::from(rate)) as u64 != total {
            return Err(Invalid("WAV length does not match the picture duration to the nearest sample"));
        }
        let encoder = Encoder::new(EncoderConfig::cbr(rate, channels as usize, mix.bitrate.unwrap_or(128_000 * channels)))?;
        let mut config = TrackConfig::new(SampleEntry::aac(encoder.audio_specific_config(), channels, rate), rate);
        let priming = encoder.priming_samples();
        config.edits.push(Edit { segment_duration: clock.duration(frames)?, media_time: priming.into(), media_rate: 65536 });
        let track = mux.add_track(config)?;
        Ok(Self { wav, encoder, track, rate, total, read: 0, remaining: total + u64::from(priming) })
    }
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
