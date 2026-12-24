//! The sound of a film is the same whichever way it is decoded: all of it at once, as an editor plays it,
//! and piece by piece from anywhere, as it is exported.

use std::io::Cursor;
use std::sync::Arc;

use kition_media_aac::{Encoder, EncoderConfig};
use kition_media_isobmff::{
    Brand, CodecConfig, FlacConfig, FourCc, Mp4Writer, OpusConfig, PcmConfig, SampleEntry, TrackConfig, WriteSample, WriterOptions,
};
use kition_media_matroska::{MkvWriter, MuxOptions, TrackKind, TrackSpec};
use kition_media_opusenc::OpusEncoder;
use kition_media_playback::audio::decode;
use kition_media_playback::{Pcm, probe};

const RATE: u32 = 48_000;
/// Samples in a packet of the lossless sounds, a tenth of a second.
const BLOCK: u16 = 4_800;
const BLOCKS: u8 = 3;

/// A sound in packets, and what a file says of it.
struct Track {
    entry: SampleEntry,
    /// The same for Matroska: the name of its kind, and what the decoder is set up with.
    kind: &'static str,
    setup: Vec<u8>,
    channels: u32,
    rate: u32,
    bits: Option<u64>,
    packets: Vec<Vec<u8>>,
    /// Samples of each channel in a packet.
    length: u32,
    /// Samples an encoder added before the sound, which an edit of an MP4 leaves out.
    added: Option<i64>,
}

impl Track {
    fn mp4(&self, brand: Brand) -> Vec<u8> {
        mp4(brand, &[self])
    }

    fn matroska(&self) -> Vec<u8> {
        matroska(&[self])
    }

    fn frames(&self) -> usize {
        self.packets.len() * self.length as usize
    }
}

fn mp4(brand: Brand, sounds: &[&Track]) -> Vec<u8> {
    let mut file = Mp4Writer::new(Cursor::new(Vec::new()), WriterOptions { movie_timescale: RATE, ..WriterOptions::new(brand) }).unwrap();
    for sound in sounds {
        let track = file.add_track(TrackConfig { media_start: sound.added, ..TrackConfig::new(sound.entry.clone(), sound.rate) }).unwrap();
        for data in &sound.packets {
            file.write_sample(track, WriteSample { data, duration: sound.length, composition_offset: 0, is_sync: true }).unwrap();
        }
    }
    file.finish().unwrap().into_inner()
}

fn matroska(sounds: &[&Track]) -> Vec<u8> {
    let spec = |sound: &&Track| {
        let mut track = TrackSpec::new(TrackKind::Audio, sound.kind);
        track.codec_private = sound.setup.clone();
        track.audio = Some((sound.rate.into(), sound.channels.into(), sound.bits));
        track
    };
    let mut file = MkvWriter::new(Cursor::new(Vec::new()), sounds.iter().map(spec).collect(), MuxOptions::default()).unwrap();
    let mut packets: Vec<(i64, usize, &Vec<u8>)> = Vec::new();
    for (track, sound) in sounds.iter().enumerate() {
        let start = |at: usize| at as i64 * i64::from(sound.length) * 1_000_000_000 / i64::from(sound.rate);
        packets.extend(sound.packets.iter().enumerate().map(|(at, data)| (start(at), track, data)));
    }
    packets.sort_by_key(|(start, track, _)| (*start, *track));
    for (start, track, data) in packets {
        file.write_frame(track, start, true, data, None).unwrap();
    }
    file.finish().unwrap().into_inner()
}

/// The sound of `file` decoded at once and, channel by channel, in pieces. The pieces are as long as they
/// were asked for, and hold the same when they are taken from the end to the start.
fn both(name: &str, file: Vec<u8>) -> (Pcm, Vec<Vec<f32>>) {
    const PIECE: usize = 700;
    let film = kition_media_codecs::open_bytes(name, file.clone().into()).unwrap_or_else(|e| panic!("{name}: {e}"));
    let file = Arc::new(file);
    assert!(probe(&file).unwrap().audio.unwrap().decodable, "{name}");
    let whole = decode(&file).unwrap_or_else(|e| panic!("{name}: {e}"));
    if let Some(sound) = film.info().audio_streams.first() {
        assert_eq!((sound.sample_rate, sound.channels), (whole.rate, whole.channels.into()), "{name}");
    }
    let piece = |start: usize| {
        let frames = PIECE.min(whole.frames() - start);
        let piece = film.audio(start as i64, frames, whole.rate).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(piece.channels.iter().map(Vec::len).collect::<Vec<_>>(), vec![frames; whole.channels.into()], "{name}");
        piece.channels
    };
    let starts: Vec<usize> = (0..whole.frames()).step_by(PIECE).collect();
    let mut forward: Vec<_> = starts.iter().map(|start| piece(*start)).collect();
    let mut backward: Vec<_> = starts.iter().rev().map(|start| piece(*start)).collect();
    backward.reverse();
    assert!(forward == backward, "{name}: another sound from the end to the start");
    let join = |channel: usize| forward.iter_mut().flat_map(|piece| std::mem::take(&mut piece[channel])).collect();
    let pieces = (0..usize::from(whole.channels)).map(join).collect();
    (whole, pieces)
}

/// How far apart the two are where they are furthest.
fn apart(whole: &Pcm, pieces: &[Vec<f32>]) -> f32 {
    assert!(whole.frames() > 0 && pieces.iter().all(|samples| samples.len() == whole.frames()));
    let far = |(channel, samples): (usize, &Vec<f32>)| {
        let at = |(frame, sample): (usize, &f32)| (whole.at(frame, channel) - sample).abs();
        samples.iter().enumerate().map(at).fold(0.0, f32::max)
    };
    pieces.iter().enumerate().map(far).fold(0.0, f32::max)
}

/// What the lossless sounds hold, of 16 bits: another ramp on each channel.
fn ramp(frame: usize, channel: usize) -> i16 {
    ((frame * (97 + 31 * channel)) % 20_000) as i16 - 10_000
}

fn ramps_are_heard(name: &str, file: Vec<u8>, channels: usize) {
    let (whole, pieces) = both(name, file);
    assert_eq!((whole.rate, usize::from(whole.channels), whole.frames()), (RATE, channels, usize::from(BLOCK) * usize::from(BLOCKS)), "{name}");
    for (channel, samples) in pieces.iter().enumerate() {
        for (frame, sample) in samples.iter().enumerate() {
            let sound = f32::from(ramp(frame, channel)) / 32_768.0;
            assert_eq!((whole.at(frame, channel), *sample), (sound, sound), "{name}: channel {channel}, sample {frame}");
        }
    }
}

fn checksum(bytes: &[u8], bits: u32, polynomial: u32) -> u32 {
    let top = 1u32 << (bits - 1);
    let mask = u32::MAX >> (32 - bits);
    bytes.iter().fold(0, |sum, byte| {
        (0..8).fold(sum ^ (u32::from(*byte) << (bits - 8)), |sum, _| if sum & top == 0 { sum << 1 } else { (sum << 1) ^ polynomial } & mask)
    })
}

/// The ramps in FLAC, each block with its samples as they are.
fn flac(channels: u8) -> Track {
    let total = u64::from(BLOCK) * u64::from(BLOCKS);
    let numbers = u64::from(RATE) << 44 | u64::from(channels - 1) << 41 | 15 << 36 | total;
    let info = [&BLOCK.to_be_bytes()[..], &BLOCK.to_be_bytes(), &[0; 6], &numbers.to_be_bytes(), &[0; 16]].concat();
    let block = |number: u8| {
        let mut out = [&[0xFF, 0xF8, 0x7A, (channels - 1) << 4 | 8, number][..], &(BLOCK - 1).to_be_bytes()].concat();
        out.push(checksum(&out, 8, 0x07) as u8);
        let first = usize::from(number) * usize::from(BLOCK);
        for channel in 0..usize::from(channels) {
            out.push(2);
            out.extend((first..first + usize::from(BLOCK)).flat_map(|frame| ramp(frame, channel).to_be_bytes()));
        }
        out.extend((checksum(&out, 16, 0x8005) as u16).to_be_bytes());
        out
    };
    let info = [&[0x80, 0, 0, info.len() as u8][..], &info].concat();
    let config = FlacConfig { metadata_blocks: info.clone(), sample_rate: RATE, channels, bits_per_sample: 16, total_samples: total };
    Track {
        entry: SampleEntry::audio(FourCc::new(b"fLaC"), CodecConfig::Flac(config), channels.into(), RATE.into(), 16),
        kind: "A_FLAC",
        setup: [&b"fLaC"[..], &info].concat(),
        channels: channels.into(),
        rate: RATE,
        bits: Some(16),
        packets: (0..BLOCKS).map(block).collect(),
        length: BLOCK.into(),
        added: None,
    }
}

/// The ramps as samples that are not compressed, each written by `sample`.
fn plain(channels: u32, bits: u16, float: bool, big_endian: bool, kind: &'static str, sample: impl Fn(i16) -> Vec<u8>) -> Track {
    let block = |number: usize| {
        let frames = number * usize::from(BLOCK)..(number + 1) * usize::from(BLOCK);
        frames.flat_map(|frame| (0..channels as usize).map(move |channel| ramp(frame, channel))).flat_map(&sample).collect()
    };
    Track {
        entry: SampleEntry::pcm(PcmConfig { bits, float, big_endian, signed: true, channels, sample_rate: RATE.into() }),
        kind,
        setup: Vec::new(),
        channels,
        rate: RATE,
        bits: Some(bits.into()),
        packets: (0..usize::from(BLOCKS)).map(block).collect(),
        length: BLOCK.into(),
        added: None,
    }
}

/// A tone in AAC, another on each channel. `setup` stands for what the encoder says of it, `rate` for the
/// samples a second a file says it has, `length` for those in a packet.
fn aac(channels: usize, core: u32, setup: Option<Vec<u8>>, rate: u32, length: u32) -> Track {
    let tone = |channel: usize| {
        let step = std::f32::consts::TAU * (220.0 + 110.0 * channel as f32) / core as f32;
        (0..core as usize / 2).map(|at| 0.4 * (step * at as f32).sin()).collect::<Vec<f32>>()
    };
    let tones: Vec<Vec<f32>> = (0..channels).map(tone).collect();
    let mut encoder = Encoder::new(EncoderConfig::cbr(core, channels, 64_000 * channels as u32)).unwrap();
    let mut packets = encoder.encode(&tones.iter().map(Vec::as_slice).collect::<Vec<_>>());
    packets.extend(encoder.flush());
    let setup = setup.unwrap_or_else(|| encoder.audio_specific_config());
    Track {
        entry: SampleEntry::aac(setup.clone(), channels as u32, rate),
        kind: "A_AAC",
        setup,
        channels: channels as u32,
        rate,
        bits: None,
        packets,
        length,
        added: None,
    }
}

/// A tone in Opus, before which an encoder added `added` samples.
fn opus(added: u16) -> Track {
    let mut encoder = OpusEncoder::new(1, 64_000);
    let sound = |at: usize| 0.5 * (std::f32::consts::TAU * 440.0 * at as f32 / RATE as f32).sin();
    let packets = (0..10).map(|packet| encoder.encode_float(&(packet * 960..(packet + 1) * 960).map(sound).collect::<Vec<_>>())).collect();
    let config = OpusConfig {
        output_channels: 1,
        pre_skip: added,
        input_sample_rate: RATE,
        output_gain: 0,
        channel_mapping_family: 0,
        channel_mapping: Vec::new(),
    };
    Track {
        entry: SampleEntry::audio(FourCc::new(b"Opus"), CodecConfig::Opus(config), 1, RATE.into(), 16),
        kind: "A_OPUS",
        setup: [&b"OpusHead"[..], &[1, 1], &added.to_le_bytes(), &RATE.to_le_bytes(), &[0; 3]].concat(),
        channels: 1,
        rate: RATE,
        bits: None,
        packets,
        length: 960,
        added: None,
    }
}

/// FLAC in MP4 was refused by an export, which gave its decoder nothing to set it up with.
#[test]
fn flac_in_a_film() {
    for channels in [1, 2] {
        let sound = flac(channels);
        ramps_are_heard("flac.mp4", sound.mp4(Brand::Mp4), channels.into());
        ramps_are_heard("flac.mkv", sound.matroska(), channels.into());
    }
}

#[test]
fn samples_that_are_not_compressed() {
    let unit = |sample: i16| f32::from(sample) / 32_768.0;
    for channels in [1, 2, 6] {
        let sounds = [
            plain(channels, 16, false, false, "A_PCM/INT/LIT", |sample| sample.to_le_bytes().to_vec()),
            plain(channels, 16, false, true, "A_PCM/INT/BIG", |sample| sample.to_be_bytes().to_vec()),
            plain(channels, 24, false, false, "A_PCM/INT/LIT", |sample| (i32::from(sample) << 8).to_le_bytes()[..3].to_vec()),
            plain(channels, 32, true, false, "A_PCM/FLOAT/IEEE", |sample| unit(sample).to_le_bytes().to_vec()),
        ];
        for sound in sounds {
            ramps_are_heard("plain.mov", sound.mp4(Brand::Mov), channels as usize);
            ramps_are_heard("plain.mkv", sound.matroska(), channels as usize);
        }
    }
}

/// Stereo is decoded by two decoders, which round differently.
#[test]
fn aac_of_two_channels() {
    let sound = aac(2, RATE, None, RATE, 1024);
    for (name, file) in [("aac.mp4", sound.mp4(Brand::Mp4)), ("aac.mkv", sound.matroska())] {
        let (whole, pieces) = both(name, file);
        assert_eq!((whole.rate, whole.channels, whole.frames()), (RATE, 2, sound.frames()), "{name}");
        assert!(whole.rms() > 0.2, "{name}: {}", whole.rms());
        let apart = apart(&whole, &pieces);
        assert!(apart < 1e-6, "{name}: {apart}");
    }
}

/// Surround sound and HE-AAC, which an editor refused to play and an export had.
#[test]
fn aac_an_editor_did_not_play() {
    let surround = aac(6, RATE, None, RATE, 1024);
    // What says HE-AAC of a core of 22,050 samples a second, played at twice that.
    let high = aac(2, 22_050, Some(vec![0x2B, 0x92, 0x08, 0x00]), 44_100, 2048);
    for (name, sound) in [("surround", surround), ("high", high)] {
        for (name, file) in [(format!("{name}.mp4"), sound.mp4(Brand::Mp4)), (format!("{name}.mkv"), sound.matroska())] {
            let (whole, pieces) = both(&name, file);
            assert_eq!((whole.rate, u32::from(whole.channels), whole.frames()), (sound.rate, sound.channels, sound.frames()), "{name}");
            assert!(whole.rms() > 0.1, "{name}: {}", whole.rms());
            assert_eq!(apart(&whole, &pieces), 0.0, "{name}");
        }
    }
}

/// An editor played the second sound of a film whose first it could not decode, and an export had the first.
#[test]
fn the_first_sound_of_several() {
    let (surround, stereo, voice) = (aac(6, RATE, None, RATE, 1024), aac(2, RATE, None, RATE, 1024), opus(0));
    for sounds in [[&surround, &stereo], [&stereo, &surround], [&stereo, &voice], [&voice, &stereo]] {
        let name = |kind: &str| format!("{}-{}.{kind}", sounds[0].kind, sounds[0].channels);
        for (name, file) in [(name("mp4"), mp4(Brand::Mp4, &sounds)), (name("mkv"), matroska(&sounds))] {
            let (whole, pieces) = both(&name, file);
            assert_eq!((u32::from(whole.channels), whole.frames()), (sounds[0].channels, sounds[0].frames()), "{name}");
            let apart = apart(&whole, &pieces);
            assert!(whole.rms() > 0.1 && apart < 1e-6, "{name}: {apart}");
        }
    }
}

/// A track without sound, as one that was armed and never recorded to, is not the first.
#[test]
fn a_track_that_holds_nothing_is_passed_over() {
    let (nothing, stereo) = (Track { packets: Vec::new(), ..aac(1, RATE, None, RATE, 1024) }, aac(2, RATE, None, RATE, 1024));
    for (name, file) in [("empty.mp4", mp4(Brand::Mp4, &[&nothing, &stereo])), ("empty.mkv", matroska(&[&nothing, &stereo]))] {
        let (whole, pieces) = both(name, file);
        assert_eq!((whole.channels, whole.frames()), (2, stereo.frames()), "{name}");
        assert!(apart(&whole, &pieces) < 1e-6, "{name}");
    }
}

/// What an encoder added before the sound is not heard, whichever other sounds there are.
#[test]
fn an_encoder_s_start_is_left_out() {
    let stereo = Track { added: Some(1024), ..aac(2, RATE, None, RATE, 1024) };
    let edited = Track { added: Some(312), ..opus(312) };
    let voice = opus(312);
    for (added, sounds) in
        [(1024, vec![&stereo]), (1024, vec![&stereo, &voice]), (312, vec![&voice]), (312, vec![&voice, &stereo]), (312, vec![&edited, &stereo])]
    {
        let name = format!("{}-of-{}.mp4", sounds[0].kind, sounds.len());
        let (whole, pieces) = both(&name, mp4(Brand::Mp4, &sounds));
        assert_eq!(whole.frames(), sounds[0].frames() - added, "{name}");
        let apart = apart(&whole, &pieces);
        assert!(whole.rms() > 0.1 && apart < 1e-6, "{name}: {apart}");
    }
}

/// An export opened a sound file without a look at what it says of itself.
#[test]
fn a_file_that_cannot_be_is_an_error_both_ways() {
    let chunk = |id: &[u8], content: &[u8]| [id, &(content.len() as u32).to_be_bytes(), content].concat();
    let aiff = |rate: [u8; 10]| {
        let common = [&[0, 1, 0, 0, 0, 100, 0, 16][..], &rate].concat();
        chunk(b"FORM", &[b"AIFF".to_vec(), chunk(b"COMM", &common), chunk(b"SSND", &[0; 208])].concat())
    };
    let (whole, pieces) = both("plain.aiff", aiff([0x40, 0x0E, 0xBB, 0x80, 0, 0, 0, 0, 0, 0]));
    assert_eq!((whole.rate, whole.frames(), pieces), (RATE, 100, vec![vec![0.0; 100]]));
    let no_rate = aiff([0; 10]);
    assert!(kition_media_codecs::open_bytes("no-rate.aiff", no_rate.clone().into()).is_err());
    assert!(decode(&Arc::new(no_rate)).is_err());
}
