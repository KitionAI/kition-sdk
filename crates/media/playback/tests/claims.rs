//! What a small file says of itself is held against what can be before a reader makes room for it: an
//! error of the file, whatever it asks for. And the same files without the lie are decoded.

use std::io::Cursor;
use std::sync::Arc;

use kition_media_assembly::{Mix, MovieWriter, RawFrames};
use kition_media_playback::audio::{decode, decode_within};
use kition_media_playback::{Bytes, MediaError};

const RATE: u32 = 48_000;
/// Samples in a block of the silence below, a tenth of a second.
const BLOCK: u16 = 4_800;
/// A length no small file has, and none a program has room for on 32 bits.
const HUGE: u32 = 0xFFFF_FF00;

/// Bits after one another, the highest of a byte first, or the lowest.
fn packed(numbers: &[(u64, u32)], lowest: bool) -> Vec<u8> {
    let bits: Vec<bool> =
        numbers.iter().flat_map(|(number, bits)| (0..*bits).map(move |bit| number >> if lowest { bit } else { bits - 1 - bit } & 1 == 1)).collect();
    let byte = |bits: &[bool]| bits.iter().enumerate().fold(0, |byte, (at, bit)| byte | u8::from(*bit) << if lowest { at } else { 7 - at });
    bits.chunks(8).map(byte).collect()
}

fn chunk(id: &[u8], content: &[u8]) -> Vec<u8> {
    [id, &(content.len() as u32).to_le_bytes(), content].concat()
}

fn riff(chunks: &[Vec<u8>]) -> Bytes {
    Arc::new(chunk(b"RIFF", &[b"WAVE".to_vec(), chunks.concat()].concat()))
}

fn format(kind: u16, channels: u16, rate: u32, block: u16, bits: u16, more: &[u8]) -> Vec<u8> {
    let numbers = [&kind.to_le_bytes()[..], &channels.to_le_bytes(), &rate.to_le_bytes(), &[0; 4], &block.to_le_bytes(), &bits.to_le_bytes(), more];
    chunk(b"fmt ", &numbers.concat())
}

/// The format of samples of 16 bits that says where each channel is heard.
fn placed(channels: u16, places: u32) -> Vec<u8> {
    let plain = [1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xAA, 0, 0x38, 0x9B, 0x71];
    format(0xFFFE, channels, RATE, 2 * channels, 16, &[&[22, 0, 16, 0][..], &places.to_le_bytes(), &plain].concat())
}

/// A chunk of notes, the last of which says it has `length` bytes.
fn notes(length: Option<u32>) -> Vec<u8> {
    let mut note = chunk(b"INAM", b"Name\0\0");
    if let Some(length) = length {
        note[4..8].copy_from_slice(&length.to_le_bytes());
    }
    chunk(b"LIST", &[b"INFO".to_vec(), note].concat())
}

/// The same with the lengths of the chunks around it as long as they can be.
fn endless(notes: Vec<u8>) -> Bytes {
    let mut file = [&b"RIFF"[..], &u32::MAX.to_le_bytes(), b"WAVE", &notes].concat();
    file[16..20].copy_from_slice(&(u32::MAX - 100).to_le_bytes());
    Arc::new(file)
}

fn aiff(rate: [u8; 10]) -> Bytes {
    let chunk = |id: &[u8], content: &[u8]| [id, &(content.len() as u32).to_be_bytes(), content].concat();
    let common = [&[0, 1, 0, 0, 0, 100, 0, 16][..], &rate].concat();
    Arc::new(chunk(b"FORM", &[b"AIFF".to_vec(), chunk(b"COMM", &common), chunk(b"SSND", &[0; 208])].concat()))
}

fn caf(desc: &[u8], more: &[Vec<u8>]) -> Bytes {
    Arc::new([&b"caff\0\x01\0\0"[..], &caf_chunk(b"desc", desc), &more.concat()].concat())
}

fn caf_chunk(id: &[u8], content: &[u8]) -> Vec<u8> {
    [id, &(content.len() as i64).to_be_bytes(), content].concat()
}

fn described(kind: &[u8], rate: f64, bytes: u32, frames: u32, channels: u32, bits: u32) -> Vec<u8> {
    let numbers = [bytes, frames, channels, bits].map(u32::to_be_bytes).concat();
    [&rate.to_be_bytes()[..], kind, &[0; 4], &numbers].concat()
}

/// ALAC with one packet of 64 samples that are not compressed, under these numbers.
fn alac(frames: u32, bits: u8, channels: u8, rate: u32) -> Bytes {
    let mut packet = vec![(1, 3), (0, 4), (0, 12), (0, 1), (0, 2), (1, 1)];
    packet.extend((0..128).map(|at| (at * 100, 16)));
    packet.push((7, 3));
    let packet = packed(&packet, false);
    let setup = [&frames.to_be_bytes()[..], &[0, bits, 40, 10, 14, channels, 0, 255], &[0; 8], &rate.to_be_bytes()].concat();
    let length = [0x80 | (packet.len() >> 7) as u8, (packet.len() & 0x7F) as u8];
    let table = [&1i64.to_be_bytes()[..], &64i64.to_be_bytes(), &[0; 8], &length].concat();
    let sound = [&[0; 4][..], &packet].concat();
    caf(&described(b"alac", 48_000.0, 0, 64, 2, 0), &[caf_chunk(b"kuki", &setup), caf_chunk(b"pakt", &table), caf_chunk(b"data", &sound)])
}

fn checksum(bytes: &[u8], bits: u32, polynomial: u32) -> u32 {
    let top = 1u32 << (bits - 1);
    let mask = u32::MAX >> (32 - bits);
    bytes.iter().fold(0, |sum, byte| {
        (0..8).fold(sum ^ (u32::from(*byte) << (bits - 8)), |sum, _| if sum & top == 0 { sum << 1 } else { (sum << 1) ^ polynomial } & mask)
    })
}

/// How a sound in FLAC is made, and three blocks of silence.
fn silence() -> (Vec<u8>, [Vec<u8>; 3]) {
    let setup = [
        &BLOCK.to_be_bytes()[..],
        &BLOCK.to_be_bytes(),
        &[0; 6],
        &(u64::from(RATE) << 44 | 15 << 36 | (3 * u64::from(BLOCK))).to_be_bytes(),
        &[0; 16],
    ];
    let block = |number: u8| {
        let mut out = [&[0xFF, 0xF8, 0x7A, 0x08, number][..], &(BLOCK - 1).to_be_bytes()].concat();
        out.push(checksum(&out, 8, 0x07) as u8);
        out.extend([0, 0, 0]);
        out.extend((checksum(&out, 16, 0x8005) as u16).to_be_bytes());
        out
    };
    (setup.concat(), [block(0), block(1), block(2)])
}

/// A part of what is before the sound in FLAC.
fn part(kind: u8, content: &[u8]) -> Vec<u8> {
    [&[kind], &(content.len() as u32).to_be_bytes()[1..], content].concat()
}

/// Something, and then the silence with one more part.
fn flac(before: &[u8], kind: u8, content: &[u8]) -> Bytes {
    let (setup, blocks) = silence();
    Arc::new([before, b"fLaC", &part(0, &setup), &part(0x80 | kind, content), &blocks.concat()].concat())
}

/// Notes: who made it, and one of so many bytes.
fn comments(length: u32, comment: &[u8]) -> Vec<u8> {
    [&2u32.to_le_bytes()[..], b"us", &1u32.to_le_bytes(), &length.to_le_bytes(), comment].concat()
}

/// A picture of 5 bytes that says so of its type, its name and itself.
fn picture(kind: u32, name: u32, length: u32) -> Vec<u8> {
    let parts = [&3u32.to_be_bytes()[..], &kind.to_be_bytes(), b"image/png", &name.to_be_bytes(), b"us", &[0; 16], &length.to_be_bytes(), b"12345"];
    parts.concat()
}

/// A note that is a picture, in letters.
fn lettered(picture: &[u8]) -> Vec<u8> {
    let letters = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let six = |bytes: &[u8]| packed(&bytes.iter().map(|byte| (u64::from(*byte), 8)).collect::<Vec<_>>(), false);
    let bits: Vec<u8> = six(picture).iter().flat_map(|byte| (0..8).rev().map(move |bit| byte >> bit & 1)).collect();
    let encoded = bits.chunks(6).map(|bits| letters[(0..6).fold(0, |all, at| all << 1 | usize::from(bits.get(at) == Some(&1)))]);
    b"METADATA_BLOCK_PICTURE=".iter().copied().chain(encoded).collect()
}

/// FLAC in Ogg with one packet of notes.
fn ogg(comments: &[u8]) -> Bytes {
    let (setup, blocks) = silence();
    let mut out = Vec::new();
    let first = [&b"\x7FFLAC\x01\0\0\x01fLaC"[..], &part(0, &setup)].concat();
    let packets = [&[first, part(0x84, comments)][..], &blocks].concat();
    for (number, packet) in packets.iter().enumerate() {
        let start = out.len();
        out.extend(b"OggS\0");
        out.push(if number == 0 { 2 } else { 0 });
        out.extend((number.saturating_sub(1) as i64 * i64::from(BLOCK)).to_le_bytes());
        out.extend([9, 0, 0, 0, number as u8, 0, 0, 0, 0, 0, 0, 0, (packet.len() / 255 + 1) as u8]);
        out.extend(vec![255; packet.len() / 255]);
        out.push((packet.len() % 255) as u8);
        out.extend(packet);
        let sum = checksum(&out[start..], 32, 0x04C1_1DB7);
        out[start + 22..start + 26].copy_from_slice(&sum.to_le_bytes());
    }
    Arc::new(out)
}

/// Tags before the sound, one frame that says it has `length` bytes.
fn tags(version: u8, frame: &[u8], length: usize) -> Vec<u8> {
    let sevens = [21, 14, 7, 0].map(|bits| (length >> bits & 0x7F) as u8);
    [&b"ID3"[..], &[version, 0, 0], &sevens, frame].concat()
}

fn element(id: u32, content: &[u8]) -> Vec<u8> {
    longer(id, content, content.len() as u64)
}

/// An element that says it has `length` bytes.
fn longer(id: u32, content: &[u8], length: u64) -> Vec<u8> {
    let id = id.to_be_bytes();
    let id = &id[id.iter().take_while(|byte| **byte == 0).count()..];
    [id, &(1u64 << 56 | length).to_be_bytes(), content].concat()
}

/// A Matroska file: how fast its clock is, how its sound is coded, and what is in its cluster.
fn matroska(clock: u64, codec: &[u8], setup: &[u8], cluster: &[u8]) -> Bytes {
    matroska_of(1, clock, codec, setup, cluster)
}

/// The same with so many channels.
fn matroska_of(channels: u8, clock: u64, codec: &[u8], setup: &[u8], cluster: &[u8]) -> Bytes {
    let sound = [element(0xB5, &f64::from(RATE).to_be_bytes()), element(0x9F, &[channels])].concat();
    let track =
        [element(0xD7, &[1]), element(0x73C5, &[1]), element(0x83, &[2]), element(0x86, codec), element(0x63A2, setup), element(0xE1, &sound)];
    let parts = [
        element(0x1549_A966, &element(0x2A_D7B1, &clock.to_be_bytes())),
        element(0x1654_AE6B, &element(0xAE, &track.concat())),
        element(0x1F43_B675, &[&element(0xE7, &[0]), cluster].concat()),
    ];
    Arc::new([element(0x1A45_DFA3, &element(0x4282, b"matroska")), element(0x1853_8067, &parts.concat())].concat())
}

fn flac_in_matroska(clock: u64, more: &[u8]) -> Bytes {
    let (setup, blocks) = silence();
    let blocks = blocks.iter().enumerate().flat_map(|(at, block)| element(0xA3, &[&[0x81, 0, at as u8 * 100, 0], &block[..]].concat()));
    matroska(clock, b"A_FLAC", &[&b"fLaC"[..], &part(0x80, &setup)].concat(), &blocks.chain(more.iter().copied()).collect::<Vec<_>>())
}

/// Vorbis whose first code book is as these bits say.
fn vorbis(book: &[(u64, u32)]) -> Bytes {
    let first = [&b"\x01vorbis\0\0\0\0\x01"[..], &RATE.to_le_bytes(), &[0; 12], &[0xB8, 1]].concat();
    let notes = [&b"\x03vorbis"[..], &comments(0, &[]), &[1]].concat();
    let book = [&[(0, 8), (0x56_4342, 24)], book].concat();
    let setup = [&[2, first.len() as u8, notes.len() as u8], &first[..], &notes, b"\x05vorbis", &packed(&book, true), &[0; 64]].concat();
    matroska(1_000_000, b"A_VORBIS", &setup, &[])
}

/// A film with a sound in AAC.
fn film() -> Vec<u8> {
    let samples: Vec<u8> = (0..RATE / 2).flat_map(|at| (((f64::from(at) * 0.05).sin() * 9_000.0) as i16).to_le_bytes()).collect();
    let wav = riff(&[format(1, 1, RATE, 2, 16, &[]), chunk(b"data", &samples)]);
    let mut file = Cursor::new(Vec::new());
    let raw = RawFrames { size: [32, 24], fps: 2, count: 1, rgba: false, quality: 10 };
    let mut writer = MovieWriter::new(&mut file, &raw, Some(Mix::Wav { wav: wav.to_vec().into(), bitrate: None })).unwrap();
    writer.push(&[90; 32 * 24 * 3]).unwrap();
    writer.finish().unwrap();
    file.into_inner()
}

/// The film with some bytes changed, counted from the last atom of this kind.
fn changed(kind: &[u8], from: isize, bytes: &[u8]) -> Bytes {
    let mut film = film();
    let at = film.windows(4).rposition(|four| four == kind).unwrap().checked_add_signed(from).unwrap();
    film[at..at + bytes.len()].copy_from_slice(bytes);
    Arc::new(film)
}

#[test]
fn a_header_that_can_be_is_believed() {
    let cookie = [comments(5, b"A=one"), b"more".to_vec()].concat();
    let picture = picture(9, 2, 5);
    let lettered = lettered(&picture);
    let title = [&b"TIT2"[..], &5u32.to_be_bytes(), &[0, 0], b"\0Name"].concat();
    let plain = described(b"lpcm", 48_000.0, 2, 1, 1, 16);
    let mut cut = riff(&[format(1, 2, RATE, 4, 16, &[]), chunk(b"data", &[0; 4_000])]).to_vec();
    cut.truncate(cut.len() - 3_600);
    let cut = Arc::new(cut);
    for (name, bytes, frames) in [
        ("WAV", riff(&[format(1, 2, RATE, 4, 16, &[]), notes(None), chunk(b"data", &[0; 400])]), 100),
        ("WAV of four bits", riff(&[format(0x11, 1, RATE, 36, 4, &[2, 0, 65, 0]), chunk(b"data", &[0; 72])]), 130),
        ("WAV that was cut off", cut, 100),
        ("AIFF", aiff([0x40, 0x0E, 0xBB, 0x80, 0, 0, 0, 0, 0, 0]), 100),
        ("CAF", caf(&plain, &[caf_chunk(b"data", &[0; 204])]), 100),
        ("ALAC", alac(64, 16, 2, RATE), 64),
        ("FLAC with notes", flac(&[], 4, &cookie), 14_400),
        ("FLAC with a picture", flac(&[], 6, &picture), 14_400),
        ("FLAC with a picture in letters", flac(&[], 4, &comments(lettered.len() as u32, &lettered)), 14_400),
        ("FLAC after tags", flac(&tags(3, &title, title.len() + 100).into_iter().chain([0; 100]).collect::<Vec<_>>(), 1, &[0; 8]), 14_400),
        ("FLAC in Ogg", ogg(&cookie), 14_400),
        ("FLAC in Matroska", flac_in_matroska(1_000_000, &[]), 14_400),
        ("AAC in MP4", Arc::new(film()), 24_000),
    ] {
        let pcm = decode(&bytes).unwrap_or_else(|error| panic!("{name}: {error}"));
        assert_eq!(pcm.frames(), frames, "{name}");
        assert_eq!(decode_within(&bytes, 1.0).unwrap(), pcm, "{name}");
    }
}

#[test]
fn a_header_that_cannot_be_is_an_error_of_the_file() {
    let coded = |bytes: u32, channels: u32| described(b"aac ", 48_000.0, bytes, 1_024, channels, 0);
    let table = |packets: i64, first: &[u8]| caf_chunk(b"pakt", &[&packets.to_be_bytes()[..], &[0; 16], first].concat());
    let title = |length: u32| [&b"TIT2"[..], &length.to_be_bytes(), &[0, 0], b"\0Name"].concat();
    let mut many = aiff([0x40, 0x0E, 0xBB, 0x80, 0, 0, 0, 0, 0, 0]).to_vec();
    many[20..22].copy_from_slice(&0x8001u16.to_be_bytes());
    let many = Arc::new(many);
    let refused = [
        // Lengths and tables.
        ("notes in WAV", endless(notes(Some(HUGE - 1_000)))),
        ("the setup in CAF", caf(&coded(0, 2), &[[&b"kuki"[..], &i64::MAX.to_be_bytes()].concat()])),
        ("the packets in CAF", caf(&coded(0, 2), &[table(1 << 40, &[])])),
        ("the packets in CAF, of one size", caf(&coded(8, 2), &[table(i64::MAX, &[])])),
        ("a packet in CAF", caf(&coded(0, 2), &[table(1, &[0xFF, 0xFF, 0xFF, 0xFF, 0x7F])])),
        ("a note in FLAC", flac(&[], 4, &comments(HUGE, b"A=one"))),
        ("the type of a picture", flac(&[], 6, &picture(HUGE, 2, 5))),
        ("the name of a picture", flac(&[], 6, &picture(9, HUGE, 5))),
        ("a picture", flac(&[], 6, &picture(9, 2, HUGE))),
        ("a picture in letters", flac(&[], 4, &comments(lettered(&picture(9, 2, HUGE)).len() as u32, &lettered(&picture(9, 2, HUGE))))),
        ("a note in Ogg", ogg(&comments(HUGE, b"A=one"))),
        ("a tag", flac(&tags(3, &title(HUGE), 200), 1, &[0; 8])),
        ("a tag after another", flac(&[tags(3, &title(5), 15), tags(3, &title(HUGE), 200)].concat(), 1, &[0; 8])),
        ("a tag of the newest kind", flac(&tags(4, &title(0x7F7F_7F7F), 200), 1, &[0; 8])),
        (
            "a name in Matroska",
            flac_in_matroska(1_000_000, &element(0x1254_C367, &longer(0x7373, &longer(0x67C8, &longer(0x45A3, b"N", 1 << 50), 1 << 51), 1 << 52))),
        ),
        ("a block in Matroska", flac_in_matroska(1_000_000, &longer(0xA3, &[0x81, 0, 0, 0], 1 << 40))),
        ("a frame in a block", flac_in_matroska(1_000_000, &element(0xA3, &[0x81, 0, 0, 6, 1, 0x01, 0, 0, 0xFF, 0, 0, 0, 0, 1]))),
        ("a frame shorter than none", flac_in_matroska(1_000_000, &element(0xA3, &[0x81, 0, 0, 6, 2, 0x81, 0x80, 1]))),
        ("the sizes in MP4", changed(b"stsz", 8, &[&[0; 4][..], &HUGE.to_be_bytes()].concat())),
        ("the one size in MP4", changed(b"stsz", 8, &[HUGE.to_be_bytes(), 9u32.to_be_bytes()].concat())),
        ("a size in MP4", changed(b"stsz", 16, &HUGE.to_be_bytes())),
        ("the places in MP4", changed(b"stco", 8, &HUGE.to_be_bytes())),
        ("the chunks in MP4", changed(b"stsc", 8, &HUGE.to_be_bytes())),
        ("the times in MP4", changed(b"stts", 8, &HUGE.to_be_bytes())),
        ("a handler in MP4 with no room for its name", changed(b"hdlr", -4, &20u32.to_be_bytes())),
        ("the coding in MP4", changed(b"esds", 8, &[5, 0xFF, 0xFF, 0xFF, 0x7F])),
        // Clocks and samples.
        ("the rate of WAV", riff(&[format(1, 1, 0, 2, 16, &[]), chunk(b"data", &[0; 200])])),
        ("the channels of WAV", riff(&[format(1, 0x4002, RATE, 4, 32, &[]), chunk(b"data", &[0; 200])])),
        ("the channels of WAV, of none", riff(&[format(1, 0, RATE, 4, 16, &[]), chunk(b"data", &[0; 200])])),
        ("the places of the channels of WAV", riff(&[placed(2, 0x8000_0000), chunk(b"data", &[0; 200])])),
        ("the rate of AIFF", aiff([0; 10])),
        ("the channels of AIFF", many),
        ("the rate of CAF", caf(&described(b"lpcm", 0.25, 2, 1, 1, 16), &[caf_chunk(b"data", &[0; 204])])),
        ("the clock of Matroska", flac_in_matroska(0, &[])),
        ("the clock of Matroska, faster than any", flac_in_matroska(1 << 40, &[])),
        ("the clock of MP4", changed(b"mdhd", 16, &[0; 4])),
        ("the channels of CAF", caf(&described(b"lpcm", 48_000.0, 2, 1, 40, 16), &[caf_chunk(b"data", &[0; 204])])),
        ("the samples of CAF", caf(&described(b"lpcm", 48_000.0, 0, 1, 1, 16), &[caf_chunk(b"data", &[0; 204])])),
        ("blocks of four bits", riff(&[format(0x11, 4, RATE, 8, 4, &[2, 0, 1, 0]), chunk(b"data", &[0; 80])])),
        // What a decoder is made with.
        ("the packets of ALAC", alac(u32::MAX, 16, 8, RATE)),
        ("the packets of ALAC, a little too long", alac(65_537, 16, 2, RATE)),
        ("the packets of ALAC, of nothing", alac(0, 16, 2, RATE)),
        ("the bits of ALAC", alac(64, 17, 2, RATE)),
        ("the channels of ALAC", alac(64, 16, 9, RATE)),
        ("the rate of ALAC", alac(64, 16, 2, u32::MAX)),
        ("the code books of Vorbis", vorbis(&[(1, 16), (0xFF_FFFF, 24), (1, 1), (30, 5)])),
        ("the tables of Vorbis", vorbis(&[(0xFFFF, 16), (64, 24), (1, 1), (5, 5), (64, 7), (2, 4), (0, 64), (0, 5)])),
        ("the tables of Vorbis, of no number", vorbis(&[(0, 16), (64, 24), (1, 1), (5, 5), (64, 7), (1, 4), (0, 64), (0, 5)])),
        ("the codes of Vorbis", vorbis(&[(1, 16), (1, 24), (1, 1), (31, 5), (0, 1), (1, 1), (0, 4)])),
    ];
    for (name, bytes) in refused {
        assert!(bytes.len() < 100_000, "{name}");
        match decode_within(&bytes, 1.0).map(|pcm| pcm.frames()) {
            Err(MediaError::Corrupt(why)) => assert!(why.starts_with("the header says that "), "{name}: {why}"),
            other => panic!("{name}: {other:?}"),
        }
        assert!(kition_media_playback::probe(&bytes).map(|info| info.audio).ok().flatten().is_none_or(|audio| audio.sample_rate > 0), "{name}");
    }
}

/// Parts in one another without end, and parts that say they hold what comes after them, each of which would
/// be gone through again and again.
#[test]
fn a_file_is_gone_through_once() {
    let sized = |kind: &[u8], length: u32| [&length.to_be_bytes()[..], kind].concat();
    let start = [sized(b"ftyp", 16), b"M4A \0\0\0\0".to_vec()].concat();
    let film = |parts: Vec<u8>| Arc::new([&start[..], &parts].concat());
    let deep = (1..=100_000).rev().flat_map(|deep| sized(b"moov", 8 * deep)).collect();
    let coding =
        [sized(b"mp4a", 100_000), vec![0; 28], sized(b"esds", 90_000), vec![0; 4], [3, 0x84, 0x80, 0x80, 0, 0, 0, 0].repeat(10_000)].concat();
    let again = [sized(b"moov", 16), sized(b"moov", HUGE)].concat().repeat(5_000);
    let sizes = [sized(b"stsz", 20), vec![0; 8], 100_000u32.to_be_bytes().to_vec()].concat().repeat(40_000);
    let pictures = [&[6, 0, 0, 0][..], &[4, 0, 0, 0]].concat().repeat(40_000);
    for (name, bytes) in [
        ("atoms in one another", film(deep)),
        ("descriptions in one another", film([sized(b"moov", 200_000), sized(b"stsd", 190_000), vec![0; 8], coding].concat())),
        ("atoms that hold those after them", film(again)),
        ("tables that hold those after them", film(sizes)),
        ("blocks of FLAC", Arc::new([&b"fLaC"[..], &pictures].concat())),
    ] {
        let started = std::time::Instant::now();
        assert!(decode_within(&bytes, 1.0).is_err(), "{name}");
        assert!(started.elapsed().as_secs() < 30, "{name}: {:?}", started.elapsed());
    }
}

/// AAC in frames that say how many bands of frequencies they have.
fn aac(bands: u64) -> Bytes {
    // One channel, a long window, nothing in any band.
    let sections = [(0, 4), (31, 5), (31, 5), (1, 5)];
    let sections = if bands == 63 { &sections[..] } else { &[(0, 4), (bands, 5)] };
    let sound = [&[(0, 7), (100, 8), (0, 4), (bands, 6), (0, 1)], sections, &[(0, 3), (7, 3)]].concat();
    let sound = packed(&sound, false);
    let length = sound.len() as u64 + 7;
    let start = packed(&[(0xFFF1, 16), (1, 2), (3, 4), (0, 1), (1, 3), (0, 4), (length, 13), (0x7FF, 11), (0, 2)], false);
    Arc::new([start, sound].concat().repeat(4))
}

/// One code book, and a floor whose line goes from 0 to `place` first.
fn floor(place: u64) -> Bytes {
    let book = [(1, 16), (1, 24), (0, 2), (0, 5), (0, 4)];
    let floor = [(0, 6), (0, 16), (0, 6), (1, 16), (1, 5), (0, 4), (0, 3), (0, 2), (0, 8), (0, 2), (4, 4), (place, 4)];
    vorbis(&[&book[..], &floor].concat())
}

/// What the program itself stopped at, caught: in a page nothing catches it.
fn is_caught(answer: &Result<kition_media_playback::audio::Pcm, MediaError>) -> bool {
    matches!(answer, Err(MediaError::Corrupt(why)) if why == "the sound is not as its header says")
}

/// Each of these once stopped the program, or had it read the same place for ever.
#[test]
fn what_a_decoder_would_stop_at_is_refused() {
    let line = |place| decode(&floor(place)).unwrap_err().to_string();
    assert!(line(0).contains("a line in it goes nowhere"), "{}", line(0));
    assert!(!line(5).contains("the header says"), "{}", line(5));
    assert_eq!(decode(&aac(20)).unwrap().frames(), 4 * 1_024);
    // One that says its samples have no size, and holds a hundred.
    assert_eq!(decode(&riff(&[format(1, 1, RATE, 0, 16, &[]), chunk(b"data", &[0; 200])])).unwrap().frames(), 100);
    // Too few places for the channels, too many, and none at all.
    for places in [0b1, 0xFFFF_FFFF, 0] {
        assert_eq!(decode(&riff(&[placed(2, places), chunk(b"data", &[0; 200])])).unwrap().frames(), 50, "{places:b}");
    }
    let far = |kind: &[u8], from| changed(kind, from, &0xFFFF_FFF0u32.to_be_bytes());
    for (name, frames, bytes) in [
        ("more bands than there are", None, aac(63)),
        ("two channels in a block for one", None, riff(&[format(0x11, 2, RATE, 75, 4, &[2, 0, 68, 0]), chunk(b"data", &[0; 750])])),
        ("a place far away in MP4", None, far(b"stco", 12)),
        ("less than a sample", Some(0), matroska(1_000_000, b"A_PCM/INT/LIT", &[], &element(0xA3, &[0x81, 0, 0, 0, 1]))),
        ("no channels, and nothing else that says how many", None, matroska_of(0, 1_000_000, b"A_AAC", &[], &element(0xA3, &[0x81, 0, 0, 0, 1]))),
    ] {
        let started = std::time::Instant::now();
        let answer = decode_within(&bytes, 1.0);
        assert!(!is_caught(&answer), "{name}");
        assert_eq!(answer.ok().map(|pcm| pcm.frames()), frames, "{name}");
        assert!(started.elapsed().as_secs() < 10, "{name}: {:?}", started.elapsed());
    }
}

/// How the picture of a film is coded is nothing to its sound.
#[test]
fn a_film_is_heard_whatever_its_picture_is() {
    let sound = decode(&Arc::new(film())).unwrap();
    for bytes in [&[0xFF; 8][..], &[0; 8]] {
        assert_eq!(decode(&changed(b"avcC", 4, bytes)).unwrap(), sound);
    }
}

/// Matroska that was cut off is heard as far as it goes, and samples that are not compressed are heard.
#[test]
fn matroska_is_heard_as_far_as_it_goes() {
    let whole = flac_in_matroska(1_000_000, &[]);
    let cut = Arc::new(whole[..whole.len() - 10].to_vec());
    assert_eq!(decode(&cut).unwrap().frames(), 9_600);
    let track = [element(0xD7, &[1]), element(0x83, &[2]), element(0x86, b"A_PCM/INT/LIT")].concat();
    let sound = element(0xE1, &[element(0xB5, &f64::from(RATE).to_be_bytes()), element(0x9F, &[2]), element(0x6264, &[16])].concat());
    let parts = [
        element(0x1549_A966, &element(0x2A_D7B1, &1_000_000u64.to_be_bytes())),
        element(0x1654_AE6B, &element(0xAE, &[track, sound].concat())),
        element(0x1F43_B675, &[element(0xE7, &[0]), element(0xA3, &[0x81, 0, 0, 0, 0, 0x40, 0, 0xC0, 0, 0x20, 0, 0])].concat()),
    ];
    let file = [element(0x1A45_DFA3, &element(0x4282, b"matroska")), element(0x1853_8067, &parts.concat())].concat();
    let pcm = decode(&Arc::new(file)).unwrap();
    assert_eq!((pcm.rate, pcm.channels, &pcm.samples[..]), (RATE, 2, &[0.5, -0.5, 0.25, 0.0][..]));
}

/// Good files with some bytes changed at random, the same ones each time: an error of the file or a sound,
/// and never a stop of the program.
#[test]
fn a_damaged_file_stops_nothing() {
    let notes = [comments(5, b"A=one"), b"more".to_vec()].concat();
    let plain = described(b"lpcm", 48_000.0, 2, 1, 1, 16);
    let files = [
        riff(&[format(1, 2, RATE, 4, 16, &[]), chunk(b"data", &[7; 400])]),
        riff(&[format(0x11, 2, RATE, 72, 4, &[2, 0, 65, 0]), chunk(b"data", &[7; 720])]),
        riff(&[format(2, 1, RATE, 71, 4, &[2, 0, 130, 0]), chunk(b"data", &[1; 710])]),
        aiff([0x40, 0x0E, 0xBB, 0x80, 0, 0, 0, 0, 0, 0]),
        caf(&plain, &[caf_chunk(b"data", &[0; 204])]),
        alac(64, 16, 2, RATE),
        flac(&[], 4, &notes),
        ogg(&notes),
        flac_in_matroska(1_000_000, &[]),
        floor(5),
        aac(20),
        Arc::new(film()),
    ];
    let mut state = 0x9E37_79B9_7F4A_7C15u64;
    let mut next = |below: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 11) as usize % below
    };
    let started = std::time::Instant::now();
    for round in 0..1_800 {
        let mut bytes = files[round % files.len()].to_vec();
        for _ in 0..=next(5) {
            // Half of them near the start, where a file says what it is.
            let reach = if next(2) == 0 { bytes.len().min(200) } else { bytes.len() };
            let at = next(reach);
            match next(5) {
                0 => bytes[at] = 0xFF,
                1 => bytes[at] = 0,
                2 => bytes[at] ^= 1 << next(8),
                3 => bytes[at] = next(256) as u8,
                _ => drop(bytes.drain(at..(at + 1 + next(20)).min(reach))),
            }
            bytes.push(0);
        }
        let bytes = Arc::new(bytes);
        assert!(!is_caught(&decode_within(&bytes, 1.0)), "round {round}");
        let _ = kition_media_playback::probe(&bytes);
    }
    assert!(started.elapsed().as_secs() < 120, "{:?}", started.elapsed());
}
