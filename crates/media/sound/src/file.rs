//! Files of sound alone, by the readers of symphonia.

use std::io::Cursor;

use symphonia::core::codecs::audio::{AudioCodecParameters, CODEC_ID_NULL_AUDIO};
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::{FormatOptions, FormatReader, Track, probe::Hint};
use symphonia::core::io::{MediaSourceStream, MediaSourceStreamOptions};
use symphonia::core::meta::MetadataOptions;

use crate::{Error, PacketDecoder, Result, claims, guarded};

/// How often in a row a reader may answer that something is no packet. One that goes on after a damaged
/// place finds the next packet soon; one that stays where it is would answer the same for ever.
const FAILURES: usize = 1_000;

/// A file of sound alone, one packet after another: MP3, FLAC, WAV, AIFF, CAF, AAC in ADTS, and FLAC or
/// Vorbis in Ogg.
pub struct FileReader {
    format: Box<dyn FormatReader>,
    track: u32,
    decoder: PacketDecoder,
    codec: &'static str,
    bits: Option<u32>,
    /// Whether anything was decoded yet: a file that cannot be read further is heard as far as it goes.
    heard: bool,
}

impl FileReader {
    /// `kind` is what such a file is usually called at its end (`mp3`), if that is known. `gapless` leaves
    /// out what the file says an encoder added at its ends.
    pub fn open(bytes: impl AsRef<[u8]> + Send + Sync + 'static, kind: &str, gapless: bool) -> Result<Self> {
        claims::container(bytes.as_ref())?;
        guarded(|| {
            let format = opened(bytes, kind).map_err(|e| match e {
                SymError::Unsupported(_) => Error::Unsupported("this audio format".into()),
                other => Error::Corrupt(other.to_string()),
            })?;
            // The first track there is a decoder for.
            let (track, decoder, codec, bits) = 'found: {
                for (track, params) in format.tracks().iter().filter_map(|t| Some((t.id, params_of(t)?))) {
                    match PacketDecoder::theirs(params, gapless) {
                        Ok(decoder) => break 'found (track, decoder, name_of(params).unwrap_or_default(), params.bits_per_sample),
                        Err(Error::Unsupported(_)) => {}
                        Err(e) => return Err(e),
                    }
                }
                return Err(Error::NoTrack);
            };
            Ok(Self { format, track, decoder, codec, bits, heard: false })
        })
    }

    /// The short name of what it is coded with (`mp3`); empty when it has none.
    pub fn codec(&self) -> &'static str {
        self.codec
    }

    /// The bits of a sample, where the file says how many.
    pub fn bits_per_sample(&self) -> Option<u32> {
        self.bits
    }

    /// The samples a second of the packet read last.
    pub fn rate(&self) -> u32 {
        self.decoder.rate()
    }

    /// What the next packet holds, channel by channel. `None` at the end, and where the file cannot be read
    /// further; an error only when nothing was heard before.
    pub fn read(&mut self) -> Result<Option<Vec<Vec<f32>>>> {
        guarded(|| {
            let mut failures = 0;
            loop {
                match self.format.next_packet() {
                    Ok(Some(packet)) => {
                        failures = 0;
                        if packet.track_id != self.track {
                            continue;
                        }
                        match self.decoder.packet(&packet.as_packet_ref()) {
                            Ok(channels) => {
                                self.heard |= channels.first().is_some_and(|samples| !samples.is_empty());
                                return Ok(Some(channels));
                            }
                            Err(Error::Packet(e)) => log::debug!("audio packet: {e}"),
                            Err(Error::Stopped) => return Err(Error::Stopped),
                            Err(e) => return if self.heard { Ok(None) } else { Err(e) },
                        }
                    }
                    Ok(None) | Err(SymError::IoError(_) | SymError::ResetRequired) => return Ok(None),
                    Err(SymError::DecodeError(e)) if failures < FAILURES => {
                        log::debug!("audio demux: {e}");
                        failures += 1;
                    }
                    Err(_) if self.heard => return Ok(None),
                    Err(SymError::Unsupported(what)) => return Err(Error::Unsupported(what.to_string())),
                    Err(e) => return Err(Error::Corrupt(e.to_string())),
                }
            }
        })
    }
}

/// What a file of sound alone says of itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileInfo {
    /// The short name of what it is coded with; `unknown` when there is no decoder for it.
    pub codec: &'static str,
    /// 0 when the file does not say, as `channels`.
    pub rate: u32,
    pub channels: u16,
    pub frames: Option<u64>,
}

/// The same without decoding anything; `None` when it is no such file.
pub fn inspect(bytes: impl AsRef<[u8]> + Send + Sync + 'static, kind: &str) -> Option<FileInfo> {
    claims::container(bytes.as_ref()).ok()?;
    guarded(|| {
        let format = opened(bytes, kind).map_err(|e| Error::Corrupt(e.to_string()))?;
        let known = |t: &Track| params_of(t).filter(|params| params.codec != CODEC_ID_NULL_AUDIO).cloned();
        let (params, frames) = format.tracks().iter().find_map(|t| Some((known(t)?, t.num_frames))).ok_or(Error::NoTrack)?;
        Ok::<_, Error>(FileInfo {
            codec: name_of(&params).unwrap_or("unknown"),
            rate: params.sample_rate.unwrap_or(0),
            channels: params.channels.map_or(0, |channels| channels.count() as u16),
            frames,
        })
    })
    .ok()
}

/// The reader of a file's container.
fn opened(bytes: impl AsRef<[u8]> + Send + Sync + 'static, kind: &str) -> std::result::Result<Box<dyn FormatReader>, SymError> {
    let stream = MediaSourceStream::new(Box::new(Cursor::new(bytes)), MediaSourceStreamOptions::default());
    let mut hint = Hint::new();
    if kind != "unknown" {
        hint.with_extension(kind);
    }
    symphonia::default::get_probe().probe(&hint, stream, FormatOptions::default(), MetadataOptions::default())
}

fn params_of(track: &Track) -> Option<&AudioCodecParameters> {
    track.codec_params.as_ref()?.audio()
}

fn name_of(params: &AudioCodecParameters) -> Option<&'static str> {
    symphonia::default::get_codecs().get_audio_decoder(params.codec).map(|decoder| decoder.codec.info.short_name)
}
