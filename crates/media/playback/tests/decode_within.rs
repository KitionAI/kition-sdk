//! A file from anywhere is not decoded further than it may be long, whatever its header says.

use std::sync::Arc;
use std::time::Instant;

use kition_media_playback::audio::{decode, decode_within};
use kition_media_playback::{Bytes, MediaError};

const RATE: u32 = 48_000;

/// A checksum as Ogg and FLAC make theirs, the highest bit first.
fn checksum(bytes: &[u8], bits: u32, polynomial: u32) -> u32 {
    let top = 1u32 << (bits - 1);
    let mask = u32::MAX >> (32 - bits);
    bytes.iter().fold(0, |sum, byte| {
        (0..8).fold(sum ^ (u32::from(*byte) << (bits - 8)), |sum, _| if sum & top == 0 { sum << 1 } else { (sum << 1) ^ polynomial } & mask)
    })
}

/// So many blocks of 65,535 samples of silence, some twenty bytes each, under a header that says `samples`.
fn flac(blocks: u32, samples: u64) -> Bytes {
    let mut out = b"fLaC".to_vec();
    out.extend([0x80, 0, 0, 34]);
    out.extend([0xFF; 4]);
    out.extend([0; 6]);
    // The sample rate, one channel, 16 bits, and how many samples there are, 0 being unknown.
    out.extend((u64::from(RATE) << 44 | 15 << 36 | samples).to_be_bytes());
    out.extend([0; 16]);
    for number in 0..blocks {
        let start = out.len();
        out.extend([0xFF, 0xF8, 0x7A, 0x08]);
        out.extend(coded(number));
        out.extend(65_534u16.to_be_bytes());
        out.push(checksum(&out[start..], 8, 0x07) as u8);
        // One value for the whole block.
        out.extend([0, 0, 0]);
        out.extend((checksum(&out[start..], 16, 0x8005) as u16).to_be_bytes());
    }
    Arc::new(out)
}

/// A frame's number as FLAC writes it: as UTF-8 does a character.
fn coded(number: u32) -> Vec<u8> {
    if number < 0x80 {
        return vec![number as u8];
    }
    let more = (1..6).find(|more| number < 1 << (6 * more + 6 - more)).unwrap_or(5);
    let mut out = vec![(0xFFu32 << (6 - more)) as u8 | (number >> (6 * more)) as u8];
    out.extend((0..more).rev().map(|at| 0x80 | (number >> (6 * at)) as u8 & 0x3F));
    out
}

/// Opus silence in Ogg, packets of two bytes and 120 milliseconds, the last page saying `granule`.
fn opus(packets: usize, granule: i64) -> Bytes {
    let mut out = Vec::new();
    let mut number = 0u32;
    let mut page = |flags: u8, granule: i64, packets: &[&[u8]]| {
        let start = out.len();
        out.extend(b"OggS\0");
        out.push(flags);
        out.extend(granule.to_le_bytes());
        out.extend(9u32.to_le_bytes());
        out.extend(number.to_le_bytes());
        out.extend([0; 4]);
        out.push(packets.len() as u8);
        out.extend(packets.iter().map(|packet| packet.len() as u8));
        out.extend(packets.concat());
        let sum = checksum(&out[start..], 32, 0x04C1_1DB7);
        out[start + 22..start + 26].copy_from_slice(&sum.to_le_bytes());
        number += 1;
    };
    let head = [&b"OpusHead"[..], &[1, 1, 0, 0], &RATE.to_le_bytes(), &[0; 3]].concat();
    page(2, 0, &[&head]);
    page(0, 0, &[&[&b"OpusTags"[..], &[0; 8]].concat()]);
    let silence: &[u8] = &[31 << 3 | 3, 6];
    let mut left = packets;
    while left > 0 {
        let count = left.min(255);
        left -= count;
        let so_far = (packets - left) as i64 * 5_760;
        page(if left == 0 { 4 } else { 0 }, if left == 0 { granule } else { so_far }, &vec![silence; count]);
    }
    Arc::new(out)
}

#[test]
fn a_sound_within_the_limit_is_decoded_as_ever() {
    // Three blocks are 4.096 seconds.
    for bytes in [flac(3, 3 * 65_535), flac(3, 0), flac(200, 200 * 65_535), opus(30, 30 * 5_760)] {
        let whole = decode(&bytes).unwrap();
        assert!(whole.frames() > 100_000 && whole.rate == RATE);
        assert_eq!(decode_within(&bytes, whole.duration()).unwrap(), whole, "just as long");
        assert_eq!(decode_within(&bytes, whole.duration() - 0.01).err(), Some(MediaError::TooLong), "a little too long");
        assert_eq!(decode_within(&bytes, 0.0).err(), Some(MediaError::TooLong));
    }
}

/// Days of silence in a few megabytes: decoded to the end they would not fit in memory.
#[test]
fn a_file_that_says_nothing_or_a_lie_about_its_length_is_stopped() {
    for (name, bytes) in [
        ("FLAC that says nothing", flac(300_000, 0)),
        ("FLAC that says one second", flac(300_000, u64::from(RATE))),
        ("Opus", opus(3_000_000, 3_000_000 * 5_760)),
        ("Opus that says a week", opus(3_000_000, 7 * 86_400 * i64::from(RATE))),
    ] {
        let from = Instant::now();
        let answer = decode_within(&bytes, 10.0);
        println!("{name}: {} bytes, {:?} after {:?}", bytes.len(), answer.as_ref().map(|pcm| pcm.duration()), from.elapsed());
        match answer {
            Err(error) => assert_eq!(error, MediaError::TooLong, "{name}"),
            // A reader may believe the header, and stops there.
            Ok(pcm) => assert!(name.ends_with("one second") && pcm.duration() <= 10.0, "{name}: {}", pcm.duration()),
        }
    }
    // What comes after the end that Ogg says there is, is not heard, and not decoded either.
    let short = decode_within(&opus(3_000_000, i64::from(RATE)), 10.0).unwrap();
    assert_eq!(short.frames(), RATE as usize);
}

/// A file of numbers with a point may hold any: what comes out can be mixed and filtered.
#[test]
fn every_sample_is_a_number_of_a_sane_size() {
    let samples = [0.5f32, f32::NAN, f32::INFINITY, f32::NEG_INFINITY, f32::MAX, -2_000.0, -3.0, f32::MIN_POSITIVE];
    let content: Vec<u8> = samples.iter().flat_map(|sample| sample.to_le_bytes()).collect();
    let format =
        [&3u16.to_le_bytes()[..], &1u16.to_le_bytes(), &RATE.to_le_bytes(), &(4 * RATE).to_le_bytes(), &4u16.to_le_bytes(), &32u16.to_le_bytes()];
    let chunk = |id: &[u8], content: &[u8]| [id, &(content.len() as u32).to_le_bytes(), content].concat();
    let chunks = [&b"WAVE"[..], &chunk(b"fmt ", &format.concat()), &chunk(b"data", &content)].concat();
    let bytes = Arc::new(chunk(b"RIFF", &chunks));
    let pcm = decode_within(&bytes, 1.0).unwrap();
    assert_eq!(pcm.samples, [0.5, 0.0, 1_000.0, -1_000.0, 1_000.0, -1_000.0, -3.0, f32::MIN_POSITIVE]);
}
