//! Opus out of Ogg and WebM: its channels in the order of WAV, and what an encoder added left out.

use std::sync::Arc;

use kition_media_opusenc::OpusEncoder;
use kition_media_playback::audio::{decode, decode_within};
use kition_media_playback::{Bytes, Pcm};

const RATE: u32 = 48_000;

/// Packets of 20 milliseconds of a tone on one channel.
fn tone(packets: usize) -> Vec<Vec<u8>> {
    let mut encoder = OpusEncoder::new(1, 64_000);
    let sound = |at: usize| 0.5 * (std::f32::consts::TAU * 440.0 * at as f32 / RATE as f32).sin();
    (0..packets).map(|packet| encoder.encode_float(&(packet * 960..(packet + 1) * 960).map(sound).collect::<Vec<_>>())).collect()
}

/// The start of a stream whose one coded channel is heard on channel `on` of `channels`, in the order of
/// Opus, and nothing on the others.
fn head(channels: u8, on: u8) -> Vec<u8> {
    let mut head = [&b"OpusHead"[..], &[1, channels, 0, 0], &RATE.to_le_bytes(), &[0, 0, 1, 1, 0]].concat();
    head.extend((0..channels).map(|channel| if channel == on { 0 } else { 255 }));
    head
}

fn ogg(head: &[u8], packets: &[Vec<u8>]) -> Bytes {
    let mut out = Vec::new();
    let tags = [&b"OpusTags"[..], &[0; 8]].concat();
    let last = packets.len() + 1;
    for (number, packet) in [head, &tags].into_iter().chain(packets.iter().map(Vec::as_slice)).enumerate() {
        let start = out.len();
        out.extend(b"OggS\0");
        out.push(if number == 0 { 2 } else { 4 * u8::from(number == last) });
        out.extend((number.saturating_sub(1) as i64 * 960).to_le_bytes());
        out.extend(9u32.to_le_bytes());
        out.extend((number as u32).to_le_bytes());
        out.extend([0; 4]);
        let lengths = [vec![255; packet.len() / 255], vec![(packet.len() % 255) as u8]].concat();
        out.push(lengths.len() as u8);
        out.extend(&lengths);
        out.extend(packet);
        let sum = out[start..].iter().fold(0u32, |sum, byte| {
            (0..8).fold(sum ^ (u32::from(*byte) << 24), |sum, _| if sum >> 31 == 0 { sum << 1 } else { (sum << 1) ^ 0x04C1_1DB7 })
        });
        out[start + 22..start + 26].copy_from_slice(&sum.to_le_bytes());
    }
    Arc::new(out)
}

fn element(id: u32, content: &[u8]) -> Vec<u8> {
    let id = id.to_be_bytes();
    let id = &id[id.iter().take_while(|byte| **byte == 0).count()..];
    [id, &(1u64 << 56 | content.len() as u64).to_be_bytes(), content].concat()
}

/// WebM with these blocks.
fn webm(head: &[u8], blocks: &[u8]) -> Bytes {
    let sound = [element(0xB5, &f64::from(RATE).to_be_bytes()), element(0x9F, &[head[9]])].concat();
    let track =
        [element(0xD7, &[1]), element(0x73C5, &[1]), element(0x83, &[2]), element(0x86, b"A_OPUS"), element(0x63A2, head), element(0xE1, &sound)];
    let parts = [
        element(0x1549_A966, &element(0x2A_D7B1, &1_000_000u32.to_be_bytes())),
        element(0x1654_AE6B, &element(0xAE, &track.concat())),
        element(0x1F43_B675, &[&element(0xE7, &[0]), blocks].concat()),
    ];
    Arc::new([element(0x1A45_DFA3, &element(0x4282, b"webm")), element(0x1853_8067, &parts.concat())].concat())
}

/// Some packets in one block, which starts so many milliseconds in.
fn block(at: usize, packets: &[Vec<u8>]) -> Vec<u8> {
    let laced = packets.len() > 1;
    let mut out = [&[0x81][..], &(at as i16).to_be_bytes(), &[if laced { 2 } else { 0 }]].concat();
    if laced {
        out.push(packets.len() as u8 - 1);
        for packet in &packets[..packets.len() - 1] {
            out.extend(vec![255; packet.len() / 255]);
            out.push((packet.len() % 255) as u8);
        }
    }
    out.extend(packets.concat());
    out
}

/// A block of which so many nanoseconds are not heard.
fn padded(at: usize, packets: &[Vec<u8>], padding: i64) -> Vec<u8> {
    element(0xA0, &[element(0xA1, &block(at, packets)), element(0x75A2, &padding.to_be_bytes())].concat())
}

fn simple(packets: &[Vec<u8>]) -> Vec<u8> {
    packets.iter().enumerate().flat_map(|(at, packet)| element(0xA3, &block(at * 20, std::slice::from_ref(packet)))).collect()
}

#[test]
fn channels_of_surround_sound_are_in_the_order_of_wav() {
    let packets = tone(3);
    // RFC 7845, 5.1.1.2, and the order of the speakers in WAV.
    for (opus, wav) in [
        ("L C R", "L R C"),
        ("L C R BL BR", "L R C BL BR"),
        ("L C R BL BR LFE", "L R C LFE BL BR"),
        ("L C R SL SR BC LFE", "L R C LFE BC SL SR"),
        ("L C R SL SR BL BR LFE", "L R C LFE BL BR SL SR"),
    ] {
        let wav: Vec<&str> = wav.split(' ').collect();
        for (on, speaker) in opus.split(' ').enumerate() {
            let head = head(wav.len() as u8, on as u8);
            for (kind, bytes) in [("Ogg", ogg(&head, &packets)), ("WebM", webm(&head, &simple(&packets)))] {
                let pcm = decode(&bytes).unwrap();
                assert_eq!((usize::from(pcm.channels), pcm.frames()), (wav.len(), 2_880), "{kind}, {opus}");
                let heard: Vec<&str> =
                    (0..wav.len()).filter(|channel| (0..pcm.frames()).any(|at| pcm.at(at, *channel) != 0.0)).map(|at| wav[at]).collect();
                assert_eq!(heard, [speaker], "{kind}, {opus}");
                assert_eq!(decode_within(&bytes, 1.0).unwrap(), pcm);
            }
        }
    }
}

#[test]
fn what_an_encoder_added_to_a_block_is_not_heard() {
    let packets = tone(10);
    let head = head(1, 0);
    let whole = decode(&webm(&head, &simple(&packets))).unwrap();
    assert_eq!(whole.frames(), 9_600);
    let cut = |from: usize, to: usize| Pcm { samples: [&whole.samples[..from], &whole.samples[to..]].concat(), ..whole.clone() };

    // Five milliseconds at the end of the last packet, and a third of a sample more.
    let last = [simple(&packets[..9]), padded(180, &packets[9..], 5_006_944)].concat();
    // More than the last packet of a block of three; it is of the block, not of each packet in it.
    let laced = [simple(&packets[..7]), padded(140, &packets[7..], 25_000_000)].concat();
    // At the start of a block, and in the middle of the sound.
    let start = [padded(0, &packets[..1], -10_000_000), simple(&packets[1..])].concat();
    let middle = [padded(0, &packets[..2], 10_000_000), simple(&packets[2..])].concat();
    // More than there is.
    let all = [simple(&packets[..9]), padded(180, &packets[9..], i64::MAX)].concat();
    for (name, blocks, expected) in [
        ("last", last, cut(9_360, 9_600)),
        ("laced", laced, cut(8_400, 9_600)),
        ("start", start, cut(0, 480)),
        ("middle", middle, cut(1_440, 1_920)),
        ("all", all, cut(8_640, 9_600)),
    ] {
        let bytes = webm(&head, &blocks);
        let pcm = decode(&bytes).unwrap();
        assert_eq!(pcm.frames(), expected.frames(), "{name}");
        assert!(pcm == expected, "{name}");
        assert_eq!(decode_within(&bytes, 1.0).unwrap(), pcm);
    }
}
