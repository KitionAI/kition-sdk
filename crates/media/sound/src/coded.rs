//! How a sound is coded: what a container says of its track, put the way a decoder is set up with it.

use kition_media_isobmff::{CodecConfig, PcmConfig};
use kition_media_opus::OpusHead;
use symphonia::core::audio::Channels;
use symphonia::core::codecs::audio::well_known::{
    CODEC_ID_AAC, CODEC_ID_ALAC, CODEC_ID_FLAC, CODEC_ID_MP1, CODEC_ID_MP2, CODEC_ID_MP3, CODEC_ID_PCM_ALAW, CODEC_ID_PCM_MULAW, CODEC_ID_VORBIS,
};
use symphonia::core::codecs::audio::{AudioCodecId, AudioCodecParameters};

use crate::{Aac, Error, PacketDecoder, Result, aac_output_rate};

/// A kind of sound with what its decoder needs to know.
#[derive(Clone, Debug, PartialEq)]
pub enum Codec {
    /// The `AudioSpecificConfig`; empty when the file has none.
    Aac(Vec<u8>),
    Ac3,
    /// The magic cookie.
    Alac(Vec<u8>),
    /// STREAMINFO, without what says that it is one.
    Flac(Vec<u8>),
    /// MPEG-1/2 audio, layer I, II or III.
    Mpeg(u8),
    Opus(Box<OpusHead>),
    /// The identification header and, after it, the setup header.
    Vorbis(Vec<u8>),
    Pcm(PcmConfig),
    Alaw,
    Mulaw,
}

/// A track's sound: what it is coded with, its samples a second, and its channels (0 when the file does not say).
#[derive(Clone, Debug, PartialEq)]
pub struct Coded {
    pub codec: Codec,
    pub rate: u32,
    pub channels: u16,
}

impl Coded {
    /// The sound of an MP4 or QuickTime track; `None` when there is no decoder for it.
    pub fn mp4(codec: &CodecConfig, rate: f64, channels: u32) -> Option<Self> {
        let codec = match codec {
            CodecConfig::Aac(aac) => Codec::Aac(aac.asc.clone()),
            CodecConfig::Ac3 { .. } => Codec::Ac3,
            CodecConfig::Alac { cookie } => Codec::Alac(cookie.clone()),
            CodecConfig::Flac(flac) => Codec::Flac(flac.metadata_blocks.get(4..38)?.to_vec()),
            CodecConfig::Mp3 => Codec::Mpeg(3),
            CodecConfig::Opus(opus) => Codec::Opus(Box::new(OpusHead::from_dops(&opus.to_bytes()).ok()?)),
            CodecConfig::Pcm(pcm) => plain(PcmConfig { channels, sample_rate: rate, ..*pcm })?,
            CodecConfig::Unknown { fourcc, .. } if fourcc.0 == *b"alaw" => Codec::Alaw,
            CodecConfig::Unknown { fourcc, .. } if fourcc.0 == *b"ulaw" => Codec::Mulaw,
            _ => return None,
        };
        Some(Self { codec, rate: rate.round() as u32, channels: u16::try_from(channels).ok()? })
    }

    /// The sound of a Matroska or WebM track; `None` when there is no decoder for it.
    pub fn matroska(track: &kition_media_matroska::Track) -> Option<Self> {
        use kition_media_matroska::Codec as Named;
        let audio = track.audio.clone().unwrap_or_default();
        let (rate, channels) = (audio.sampling_frequency, u16::try_from(audio.channels).ok()?);
        let codec = match &track.codec {
            Named::Aac { asc } => Codec::Aac(asc.clone()),
            Named::Ac3 => Codec::Ac3,
            Named::Flac { private } => Codec::Flac(private.get(8..42)?.to_vec()),
            Named::Mp3 => Codec::Mpeg(3),
            Named::Mp2 => Codec::Mpeg(2),
            Named::Opus { head } => Codec::Opus(Box::new(OpusHead::parse(head).ok()?)),
            Named::Vorbis { headers } => return Self::vorbis(headers, rate.round() as u32, channels),
            Named::Pcm { float, big_endian, bits } => plain(PcmConfig {
                bits: *bits,
                float: *float,
                big_endian: *big_endian,
                signed: *bits > 8,
                channels: channels.into(),
                sample_rate: rate,
            })?,
            _ if track.codec_id == "A_MPEG/L1" => Codec::Mpeg(1),
            _ => return None,
        };
        Some(Self { codec, rate: rate.round() as u32, channels })
    }

    /// Vorbis from its headers: the identification, the notes and the setup.
    pub fn vorbis(headers: &[Vec<u8>], rate: u32, channels: u16) -> Option<Self> {
        let [identification, _, setup] = headers else { return None };
        Some(Self { codec: Codec::Vorbis([identification.as_slice(), setup].concat()), rate, channels })
    }

    /// Its decoder; `aac` matters for AAC only.
    pub fn decoder(&self, aac: Aac) -> Result<PacketDecoder> {
        let theirs = |codec, setup: &[u8]| PacketDecoder::theirs(&self.params(codec, setup), true);
        match &self.codec {
            Codec::Aac(asc) => {
                let theirs = || theirs(CODEC_ID_AAC, asc);
                match aac {
                    Aac::Ours => PacketDecoder::aac(asc, self.rate).or_else(|_| theirs()),
                    // What a file says of its rate is not always the output's.
                    Aac::Theirs => theirs().or_else(|_| PacketDecoder::aac(asc, aac_output_rate(asc, []).unwrap_or(self.rate))),
                }
            }
            Codec::Ac3 => Ok(PacketDecoder::ac3()),
            Codec::Alac(cookie) => theirs(CODEC_ID_ALAC, cookie),
            Codec::Flac(info) => theirs(CODEC_ID_FLAC, info),
            Codec::Mpeg(layer) => theirs([CODEC_ID_MP1, CODEC_ID_MP2, CODEC_ID_MP3][usize::from(*layer).clamp(1, 3) - 1], &[]),
            Codec::Opus(head) => PacketDecoder::opus((**head).clone()),
            Codec::Vorbis(setup) => theirs(CODEC_ID_VORBIS, setup),
            // Nothing says how the samples are shared out.
            Codec::Pcm(config) if config.channels == 0 => Err(Error::Unsupported("PCM without channels".into())),
            Codec::Pcm(config) => Ok(PacketDecoder::pcm(*config)),
            Codec::Alaw => theirs(CODEC_ID_PCM_ALAW, &[]),
            Codec::Mulaw => theirs(CODEC_ID_PCM_MULAW, &[]),
        }
    }

    fn params(&self, codec: AudioCodecId, setup: &[u8]) -> AudioCodecParameters {
        let mut params = AudioCodecParameters::new();
        params.for_codec(codec).with_sample_rate(self.rate);
        // A decoder that needs to know how many there are refuses a file that does not say, and one that is
        // told there are none divides by it.
        if self.channels > 0 {
            params.with_channels(Channels::Discrete(self.channels));
        }
        if !setup.is_empty() {
            params.with_extra_data(setup.to_vec().into_boxed_slice());
        }
        params
    }
}

/// Samples that are not compressed, of a size there is.
fn plain(config: PcmConfig) -> Option<Codec> {
    let known = if config.float { matches!(config.bits, 32 | 64) } else { matches!(config.bits, 8 | 16 | 24 | 32) };
    known.then_some(Codec::Pcm(config))
}
