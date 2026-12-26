//! A decoder for each kind of sound: what is in a packet, channel by channel.

use kition_media_aac::ElementType;
use kition_media_isobmff::PcmConfig;
use symphonia::core::codecs::audio::well_known::{CODEC_ID_MP1, CODEC_ID_MP2, CODEC_ID_MP3, CODEC_ID_VORBIS};
use symphonia::core::codecs::audio::{AudioCodecParameters, AudioDecoder, AudioDecoderOptions};
use symphonia::core::errors::Error as SymError;
use symphonia::core::packet::PacketRef;
use symphonia::core::units::{Duration, Timestamp};

use crate::{Error, Result, claims, guarded, pcm};

/// Opus always decodes at 48 kHz (RFC 7845 §5.1: the input rate in the header is informational).
pub const OPUS_RATE: u32 = 48_000;

/// Opus pre-roll decoded before a random-access target, in 48 kHz frames: 320 ms.
///
/// The containers' 80 ms (RFC 7845 §4.6, Matroska `SeekPreRoll`) is enough to sound right, but the
/// CELT energy predictor converges only ~24 dB per 80 ms: measured against a continuous decode, a
/// cold start 80 ms early is ~26 dB off, 320 ms early ~89 dB (float-exact). Seeking must give the
/// same samples as playback (render caches, scrubbing), so we pay the extra few packets.
pub const OPUS_PRE_ROLL: u32 = 4 * 3840;

/// Which AAC decoder is asked first; the other one gets what the first does not know. Their samples need
/// not be the same to the bit, so a program that saved or exported a sound with one stays with it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Aac {
    /// Our own: AAC-LC with any channels, and the AAC-LC core of HE-AAC.
    Ours,
    /// That of symphonia: AAC-LC with one or two channels.
    Theirs,
}

enum Inner {
    /// Our own AAC-LC decoder. `up` interpolates HE-AAC's core to the output rate (see [`Upsample2x`]).
    Aac { dec: Box<kition_media_aac::Decoder>, asc: Vec<u8>, up: Option<Box<Upsample2x>> },
    /// AAC whose configuration arrives with the first frame (ADTS / LATM).
    AacPending,
    /// Our own Opus decoder (always 48 kHz output; pre-skip is left to container timestamps).
    /// `order` maps output channel → decoded channel (Vorbis → WAV/SMPTE order for surround).
    Opus { dec: Box<kition_media_opus::Decoder>, order: Option<&'static [usize]> },
    /// Our AC-3 decoder (ATSC A/52).
    Ac3(Box<kition_media_ac3::Decoder>),
    /// Samples that are not compressed.
    Pcm(PcmConfig),
    /// MPEG audio, ALAC, FLAC, Vorbis and the rest. `full_scale`: nothing is louder than that.
    Symphonia { dec: Box<dyn AudioDecoder>, full_scale: bool },
}

/// The WAV order (L R C LFE Ls Rs, then the sides) of the channels an AAC decoder gives in the order of
/// their elements (C first, LFE last): output channel → decoded channel, as [`Inner::Opus`]'s `order`.
/// `None` for one or two channels and for a layout that is not one of the numbered configurations.
fn aac_wav_order(layout: &[(ElementType, u8)]) -> Option<&'static [usize]> {
    use ElementType::{Cpe, Lfe, Sce};
    let elements: Vec<ElementType> = layout.iter().map(|(element, _)| *element).collect();
    match elements.as_slice() {
        [Sce, Cpe] => Some(&[1, 2, 0]),
        [Sce, Cpe, Sce] => Some(&[1, 2, 0, 3]),
        [Sce, Cpe, Cpe] => Some(&[1, 2, 0, 3, 4]),
        [Sce, Cpe, Cpe, Lfe] => Some(&[1, 2, 0, 5, 3, 4]),
        [Sce, Cpe, Cpe, Sce, Lfe] => Some(&[1, 2, 0, 6, 5, 3, 4]),
        [Sce, Cpe, Cpe, Cpe, Lfe] => Some(&[1, 2, 0, 7, 5, 6, 3, 4]),
        _ => None,
    }
}

/// A packet decoder producing planar f32, channels in WAV order. [`crate::Coded::decoder`] makes the one for a track.
pub struct PacketDecoder {
    inner: Inner,
    rate: u32,
}

impl PacketDecoder {
    fn of(inner: Inner) -> Self {
        Self { inner, rate: 0 }
    }

    /// A decoder of symphonia, once what it is set up with was looked at. `gapless`: a packet says how much
    /// of it an encoder added, and that is left out.
    pub(crate) fn theirs(params: &AudioCodecParameters, gapless: bool) -> Result<Self> {
        let codecs = symphonia::default::get_codecs();
        if codecs.get_audio_decoder(params.codec).is_none() {
            return Err(Error::Unsupported("no decoder for this kind of sound".into()));
        }
        claims::codec(params)?;
        let options = AudioDecoderOptions::default().gapless(gapless);
        let dec = guarded(|| codecs.make_audio_decoder(params, &options).map_err(|e| Error::Unsupported(e.to_string())))?;
        // A sound that was full scale comes a little louder out of these, and is cut off there. What a file
        // of numbers with a point holds beyond that is meant.
        let full_scale = [CODEC_ID_MP1, CODEC_ID_MP2, CODEC_ID_MP3, CODEC_ID_VORBIS].contains(&params.codec);
        Ok(Self::of(Inner::Symphonia { dec, full_scale }))
    }

    /// AAC-LC and the AAC-LC core of HE-AAC (v1/v2), by our decoder. `sample_rate` is the stream's output
    /// rate: when it is twice the core rate (HE-AAC, see [`aac_output_rate`]) the decoded core is
    /// upsampled to it.
    pub fn aac(asc: &[u8], sample_rate: u32) -> Result<Self> {
        let dec = kition_media_aac::Decoder::new(asc).map_err(|e| Error::Unsupported(format!("AAC: {e}")))?;
        let up = upsamples_core(dec.sample_rate(), sample_rate).then(|| Box::new(Upsample2x::new(dec.channels())));
        Ok(Self::of(Inner::Aac { dec: Box::new(dec), asc: asc.to_vec(), up }))
    }

    /// Opus from an `OpusHead` (Matroska `CodecPrivate`, Ogg) or a `dOps` box payload. Output is
    /// 48 kHz; pre-skip is *not* trimmed here (Matroska `CodecDelay` / MP4 edit lists do that).
    pub fn opus(head: kition_media_opus::OpusHead) -> Result<Self> {
        let dec = kition_media_opus::Decoder::from_head(head, OPUS_RATE).map_err(|e| Error::Unsupported(format!("Opus: {e}")))?;
        let order = dec.head().wav_order();
        Ok(Self::of(Inner::Opus { dec: Box::new(dec), order }))
    }

    /// AC-3 (ATSC A/52).
    pub(crate) fn ac3() -> Self {
        Self::of(Inner::Ac3(Box::new(kition_media_ac3::Decoder::new())))
    }

    pub(crate) fn pcm(config: PcmConfig) -> Self {
        Self::of(Inner::Pcm(config))
    }

    /// AAC configured by [`Self::ensure_aac`] from in-band headers (ADTS, LATM).
    pub fn lazy_aac() -> Self {
        Self::of(Inner::AacPending)
    }

    /// (Re)configure for the AudioSpecificConfig `asc` unless it is the current one.
    pub fn ensure_aac(&mut self, asc: &[u8]) -> Result<()> {
        if let Inner::Aac { asc: cur, .. } = &self.inner
            && cur == asc
        {
            return Ok(());
        }
        let dec = kition_media_aac::Decoder::new(asc).map_err(|e| Error::Unsupported(format!("AAC: {e}")))?;
        self.inner = Inner::Aac { dec: Box::new(dec), asc: asc.to_vec(), up: None };
        Ok(())
    }

    /// The samples a second of the packet decoded last; 0 before the first.
    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// Decode one packet into planar channels.
    pub fn decode(&mut self, data: &[u8]) -> Result<Vec<Vec<f32>>> {
        self.packet(&PacketRef::new(0, Timestamp::ZERO, Duration::ZERO, data))
    }

    /// The same for a packet that says what an encoder added to it.
    pub(crate) fn packet(&mut self, packet: &PacketRef<'_>) -> Result<Vec<Vec<f32>>> {
        let bad = Error::Packet;
        let (rate, out) = match &mut self.inner {
            Inner::Aac { dec, up, .. } => {
                let mut out = dec.decode(packet.data).map_err(|e| bad(e.to_string()))?;
                if let Some(order) = aac_wav_order(dec.layout()).filter(|order| order.len() == out.len()) {
                    out = order.iter().map(|&c| std::mem::take(&mut out[c])).collect();
                }
                match up {
                    Some(up) => (dec.sample_rate() * 2, up.process(out)),
                    None => (dec.sample_rate(), out),
                }
            }
            Inner::AacPending => return Err(bad("AAC: no configuration yet".into())),
            Inner::Opus { dec, order } => {
                // A corrupt packet is concealed like a lost one (keeps timing and decoder state).
                let mut out = match dec.decode(Some(packet.data)) {
                    Ok(o) => o,
                    Err(_) => dec.decode(None).map_err(|e| bad(e.to_string()))?,
                };
                if let Some(order) = order {
                    out = order.iter().map(|&c| std::mem::take(&mut out[c])).collect();
                }
                (OPUS_RATE, out)
            }
            Inner::Ac3(d) => {
                // a packet may hold several syncframes (MP4 / Matroska)
                let mut out: Vec<Vec<f32>> = Vec::new();
                let mut rate = 0;
                let mut p = 0;
                while p < packet.data.len() {
                    let f = d.decode(&packet.data[p..]).map_err(|e| bad(e.to_string()))?;
                    p += f.header.frame_bytes;
                    if out.is_empty() {
                        rate = f.header.sample_rate;
                        out = f.channels;
                    } else {
                        for (o, c) in out.iter_mut().zip(f.channels) {
                            o.extend(c);
                        }
                    }
                }
                (rate, out)
            }
            Inner::Pcm(config) => (config.sample_rate.round() as u32, pcm::decode_pcm(packet.data, config)),
            Inner::Symphonia { dec, full_scale } => guarded(|| {
                let decoded = dec.decode_ref(packet).map_err(|e| match e {
                    SymError::DecodeError(_) | SymError::IoError(_) => Error::Packet(e.to_string()),
                    SymError::Unsupported(what) => Error::Unsupported(what.to_string()),
                    other => Error::Corrupt(other.to_string()),
                })?;
                let mut out: Vec<Vec<f32>> = Vec::new();
                decoded.copy_to_vecs_planar(&mut out);
                if *full_scale {
                    out.iter_mut().flatten().for_each(|sample| *sample = sample.clamp(-1.0, 1.0));
                }
                Ok::<_, Error>((decoded.spec().rate(), out))
            })?,
        };
        self.rate = rate;
        Ok(out)
    }

    pub fn reset(&mut self) {
        match &mut self.inner {
            Inner::Aac { dec, asc, up } => {
                if let Ok(d) = kition_media_aac::Decoder::new(asc) {
                    **dec = d;
                }
                if let Some(up) = up {
                    up.reset();
                }
            }
            Inner::Opus { dec, .. } => dec.reset(),
            Inner::Symphonia { dec, .. } => dec.reset(),
            Inner::Ac3(d) => d.reset(),
            Inner::AacPending | Inner::Pcm(_) => {}
        }
    }
}

/// The output rate of an AAC stream: twice the core rate for HE-AAC (ISO/IEC 14496-3 §1.6.5).
/// Explicit signalling names the rate in the `AudioSpecificConfig`; with implicit signalling (an
/// AAC-LC config at 24 kHz or less) SBR is only visible as fill-element data in the access units,
/// so the first ones are decoded to look for it. `None` if `asc` is not one our decoder reads.
pub fn aac_output_rate<'a>(asc: &[u8], first_units: impl IntoIterator<Item = &'a [u8]>) -> Option<u32> {
    let mut dec = kition_media_aac::Decoder::new(asc).ok()?;
    let core = dec.sample_rate();
    if let Some(ext) = dec.config().extension_sample_rate {
        return Some(ext);
    }
    if core <= 24_000 {
        for au in first_units {
            let _ = dec.decode(au);
            if dec.sbr() {
                return Some(core * 2);
            }
        }
    }
    Some(core)
}

/// Whether [`PacketDecoder::aac`] upsamples a decoded AAC core at `core` Hz to `rate` (HE-AAC).
pub(crate) fn upsamples_core(core: u32, rate: u32) -> bool {
    core.checked_mul(2) == Some(rate)
}

/// Taps on each side of the interpolation point in [`Upsample2x`].
const UPSAMPLE_HALF: usize = 12;

/// 2× upsampler for HE-AAC. Our decoder reconstructs the AAC-LC core at half the output rate and
/// not yet the SBR high band, so the core is interpolated to the output rate: timing and pitch are
/// right and the band above the core's Nyquist stays empty. Even outputs are the input samples,
/// odd ones a Blackman-windowed sinc half-band interpolation over 2 × [`UPSAMPLE_HALF`] inputs.
/// The look-ahead delays the output by `UPSAMPLE_HALF` input samples (0.5 ms at 24 kHz); the
/// state carries across packets, so a seek primed with the preceding packet gives the same
/// samples as continuous decoding.
#[derive(Clone)]
struct Upsample2x {
    taps: [f32; 2 * UPSAMPLE_HALF],
    /// The last `2 × UPSAMPLE_HALF` input samples per channel.
    hist: Vec<Vec<f32>>,
}

impl Upsample2x {
    fn new(channels: usize) -> Self {
        let m = UPSAMPLE_HALF as f64;
        let mut taps = [0f32; 2 * UPSAMPLE_HALF];
        let mut sum = 0.0;
        for (k, t) in taps.iter_mut().enumerate() {
            // distance from the interpolation point (halfway between two inputs)
            let x = k as f64 - m + 0.5;
            let sinc = (std::f64::consts::PI * x).sin() / (std::f64::consts::PI * x);
            let w = 0.42 + 0.5 * (std::f64::consts::PI * x / m).cos() + 0.08 * (2.0 * std::f64::consts::PI * x / m).cos();
            *t = (sinc * w) as f32;
            sum += sinc * w;
        }
        for t in &mut taps {
            *t = (*t as f64 / sum) as f32;
        }
        Self { taps, hist: vec![vec![0.0; 2 * UPSAMPLE_HALF]; channels] }
    }

    fn reset(&mut self) {
        for h in &mut self.hist {
            h.fill(0.0);
        }
    }

    fn process(&mut self, input: Vec<Vec<f32>>) -> Vec<Vec<f32>> {
        if self.hist.len() < input.len() {
            self.hist.resize(input.len(), vec![0.0; 2 * UPSAMPLE_HALF]);
        }
        let m = UPSAMPLE_HALF;
        input
            .into_iter()
            .zip(&mut self.hist)
            .map(|(x, hist)| {
                let mut buf = std::mem::take(hist);
                buf.extend_from_slice(&x);
                let mut out = Vec::with_capacity(x.len() * 2);
                // output pair i is centred on buf[i + m]: the sample itself, then the point halfway
                // to the next one from buf[i + 1 ..= i + 2m]
                for w in buf.windows(2 * m + 1).take(x.len()) {
                    out.push(w[m]);
                    out.push(w[1..].iter().zip(&self.taps).map(|(a, b)| a * b).sum());
                }
                *hist = buf.split_off(buf.len() - 2 * m);
                out
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// AAC-LC config, 22.05 kHz stereo.
    const LC_22K: [u8; 2] = [0x13, 0x90];
    /// An access unit holding only a fill element with SBR data (ID_FIL, EXT_SBR_DATA, ID_END).
    const SBR_FILL: [u8; 3] = [0b1100_0011, 0b1010_0001, 0b1100_0000];

    #[test]
    fn output_rate_doubles_for_he_aac() {
        // explicit: the extension rate from the config
        assert_eq!(aac_output_rate(&[0x2B, 0x92, 0x08, 0x00], []), Some(44_100));
        // implicit: SBR data in the first access units of a ≤ 24 kHz AAC-LC stream
        assert_eq!(aac_output_rate(&LC_22K, [&SBR_FILL[..]]), Some(44_100));
        assert_eq!(aac_output_rate(&LC_22K, []), Some(22_050));
        // AAC-LC at 44.1 kHz stays as it is, even with SBR-looking fill data
        assert_eq!(aac_output_rate(&[0x12, 0x10], [&SBR_FILL[..]]), Some(44_100));
    }

    /// AAC holds the centre first and the LFE last; what comes out is in WAV order, so a voice in the centre
    /// stays there.
    #[test]
    fn aac_channels_come_in_wav_order() {
        // By place in the AAC stream: how many of the tones below each output channel holds.
        for (channels, order) in [(2, &[0, 1][..]), (5, &[1, 2, 0, 3, 4]), (6, &[1, 2, 0, 5, 3, 4]), (8, &[1, 2, 0, 7, 5, 6, 3, 4])] {
            let rate = 48_000;
            // The LFE channel holds low tones alone, so all are low: 40, 60, 80… Hz.
            let tone = |c: usize| {
                let hz = 40.0 + 20.0 * c as f32;
                (0..rate).map(|i| 0.4 * (std::f32::consts::TAU * hz * i as f32 / rate as f32).sin()).collect::<Vec<f32>>()
            };
            let tones: Vec<Vec<f32>> = (0..channels).map(tone).collect();
            let config = kition_media_aac::EncoderConfig::cbr(rate, channels, 96_000 * channels as u32);
            let mut encoder = kition_media_aac::Encoder::new(config).unwrap();
            let mut units = encoder.encode(&tones.iter().map(Vec::as_slice).collect::<Vec<_>>());
            units.extend(encoder.flush());
            let mut decoder = PacketDecoder::aac(&encoder.audio_specific_config(), rate).unwrap();
            let mut heard = vec![Vec::new(); channels];
            for unit in &units {
                for (all, new) in heard.iter_mut().zip(decoder.decode(unit).unwrap()) {
                    all.extend(new);
                }
            }
            let hz = |x: &[f32]| x[8_000..40_000].windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count() as f32 * 1.5;
            for (out, from) in order.iter().enumerate() {
                let want = 40.0 + 20.0 * *from as f32;
                assert!((hz(&heard[out]) - want).abs() < 5.0, "{channels} channels: {out} is {} Hz, not {want}", hz(&heard[out]));
            }
        }
    }

    /// A frame of MPEG-1 layer I, 48 kHz, one channel, 384 kbit/s: the lowest band as loud as it can be.
    fn loudest_frame() -> Vec<u8> {
        let mut bits = Vec::new();
        let mut put = |value: u32, count: u32| bits.extend((0..count).rev().map(|at| value >> at & 1 == 1));
        put(0xFFFF_C4C0, 32);
        put(14, 4);
        (0..31).for_each(|_| put(0, 4));
        put(0, 6);
        for _ in 0..12 {
            put(0x7FFE, 15);
        }
        bits.resize(384 * 8, false);
        bits.chunks(8).map(|byte| byte.iter().fold(0, |all, bit| all << 1 | u8::from(*bit))).collect()
    }

    /// Lossy sound at full scale comes out a little louder, and was always cut off there.
    #[test]
    fn mpeg_audio_is_never_louder_than_full_scale() {
        let sound = crate::Coded { codec: crate::Codec::Mpeg(1), rate: 48_000, channels: 1 };
        let mut decoder = sound.decoder(Aac::Ours).unwrap();
        let frame = loudest_frame();
        let heard: Vec<f32> = (0..4).flat_map(|_| decoder.decode(&frame).unwrap().remove(0)).collect();
        assert_eq!(heard.len(), 4 * 384);
        assert_eq!(heard.iter().fold(0.0, |most: f32, sample| most.max(sample.abs())), 1.0);
    }

    /// Numbers with a point may be beyond full scale: a mix that is turned down later.
    #[test]
    fn samples_that_are_not_compressed_may_be_louder() {
        let config = PcmConfig { bits: 32, float: true, big_endian: false, signed: true, channels: 1, sample_rate: 48_000.0 };
        let sound = crate::Coded { codec: crate::Codec::Pcm(config), rate: 48_000, channels: 1 };
        let heard = sound.decoder(Aac::Ours).unwrap().decode(&[1.5f32.to_le_bytes(), (-3.0f32).to_le_bytes()].concat()).unwrap();
        assert_eq!(heard, [[1.5, -3.0]]);
    }

    #[test]
    fn upsampler_interpolates_continuously_across_packets() {
        let f = 1000.0 / 22_050.0;
        let x: Vec<f32> = (0..4096).map(|i| (2.0 * std::f32::consts::PI * f * i as f32).sin()).collect();
        let mut up = Upsample2x::new(1);
        let mut y = Vec::new();
        for chunk in x.chunks(1024) {
            y.extend(up.process(vec![chunk.to_vec()]).remove(0));
        }
        assert_eq!(y.len(), 8192);
        // output 2k + 1 is input k − UPSAMPLE_HALF + ½ (the look-ahead delay), within 0.1 %
        let d = UPSAMPLE_HALF as f32;
        for k in 100..4000 {
            let want = (2.0 * std::f32::consts::PI * f * (k as f32 - d + 0.5)).sin();
            assert!((y[2 * k + 1] - want).abs() < 1e-3, "{k}: {} vs {want}", y[2 * k + 1]);
            assert_eq!(y[2 * k], x[k - UPSAMPLE_HALF]);
        }
    }
}
