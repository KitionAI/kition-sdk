//! What a file says of itself, looked at before a reader believes it.
//!
//! The readers and decoders [`crate`] uses beside our own make room for what a header says there is
//! before they look whether it is there, and stop the program at a number that cannot be one. So a file of
//! a hundred bytes could ask for gigabytes. Here the lengths and tables of a file are gone through in the
//! order such a reader goes through them ([`container`]), and what a codec is to be set up with is held
//! against what the codec allows ([`codec`]); one that is out of bounds is an error of the file.
//!
//! What ends too early, or is nothing a reader makes room for, is left to the reader to refuse.

use std::cell::{Cell, OnceCell};
use std::collections::HashSet;

use symphonia::core::codecs::audio::AudioCodecParameters;
use symphonia::core::codecs::audio::well_known::{CODEC_ID_ALAC, CODEC_ID_VORBIS};

use crate::{Error, Result};

/// So many bytes may always be asked for, also by a file that has not so many: one that was cut off is
/// decoded as far as it goes. A larger file may ask for as many as it has.
const LEAST: u64 = 16 << 20;

/// The most samples a second, twice what the fastest recorders make.
pub const MOST_RATE: u32 = 768_000;

/// The most samples of a channel in an ALAC packet. Encoders make 4,096.
const MOST_IN_PACKET: u32 = 65_536;

/// The most samples in a packet that is not compressed, or in blocks of four bits, all channels together.
const MOST_PLAIN: u64 = 1 << 20;

/// The most entries of all code books of a Vorbis stream together, and the most numbers in their tables.
/// Encoders make some ten thousands.
const MOST_ENTRIES: u64 = 1 << 18;
const MOST_NUMBERS: u64 = 1 << 21;

/// How far a reader looks for the start of something it knows.
const SEARCHED: usize = 1 << 20;

/// The most parts in one another. The description of a track's sound is some ten deep.
const DEEPEST: u32 = 32;

/// The most steps in going through a file, for each of its bytes and to start with. One that is well made
/// is gone through once; parts that overlap could be gone through for ever.
const STEPS: (u64, u64) = (8, 1 << 20);

/// Why a file is looked at no further.
enum Stop {
    /// It ends, or goes on as nothing a reader would follow.
    End,
    /// It says something no file has.
    Refused(&'static str),
}

type Look<T = ()> = std::result::Result<T, Stop>;

/// The rest of a file from some place on.
#[derive(Clone, Copy)]
struct Rest<'a> {
    bytes: &'a [u8],
    most: u64,
    /// The steps there are left for all of the file.
    steps: &'a Cell<u64>,
    /// In how many parts this is.
    depth: u32,
}

impl<'a> Rest<'a> {
    fn left(&self) -> u64 {
        self.bytes.len() as u64
    }

    /// Counts so many steps.
    fn spend(&self, steps: u64) -> Look {
        self.steps.set(self.steps.get().checked_sub(steps).ok_or(Stop::Refused("its parts overlap"))?);
        Ok(())
    }

    /// The same place, in one part more.
    fn deeper(&self) -> Look<Rest<'a>> {
        if self.depth >= DEEPEST { Err(Stop::Refused("it has too many parts in one another")) } else { Ok(Rest { depth: self.depth + 1, ..*self }) }
    }

    fn take(&mut self, count: u64) -> Look<&'a [u8]> {
        self.spend(1)?;
        let split = usize::try_from(count).ok().and_then(|count| self.bytes.split_at_checked(count));
        let (taken, rest) = split.ok_or(Stop::End)?;
        self.bytes = rest;
        Ok(taken)
    }

    /// A number of up to eight bytes, the highest first.
    fn number(&mut self, bytes: u64) -> Look<u64> {
        Ok(self.take(bytes)?.iter().fold(0, |number, byte| number << 8 | u64::from(*byte)))
    }

    /// The same with the lowest first.
    fn little(&mut self, bytes: u64) -> Look<u64> {
        Ok(self.take(bytes)?.iter().rev().fold(0, |number, byte| number << 8 | u64::from(*byte)))
    }

    /// Four bytes of seven bits.
    fn sevens(&mut self) -> Look<u64> {
        Ok(self.take(4)?.iter().fold(0, |number, byte| number << 7 | u64::from(byte & 0x7F)))
    }

    /// Checks that a reader can make room for so many bytes.
    fn room(&self, bytes: u64) -> Look {
        if bytes > self.most { Err(Stop::Refused("a part of it is longer than the file")) } else { Ok(()) }
    }

    /// Takes what a reader makes room for first.
    fn held(&mut self, bytes: u64) -> Look<&'a [u8]> {
        self.room(bytes)?;
        self.take(bytes)
    }
}

/// Checks the lengths and tables of a file as the readers go through them.
pub fn container(file: &[u8]) -> Result<()> {
    let steps = Cell::new((file.len() as u64).saturating_mul(STEPS.0).saturating_add(STEPS.1));
    answer(look(Rest { bytes: file, most: LEAST.max(file.len() as u64), steps: &steps, depth: 0 }))
}

fn answer(look: Look) -> Result<()> {
    match look {
        Ok(()) | Err(Stop::End) => Ok(()),
        Err(Stop::Refused(what)) => Err(Error::Corrupt(format!("the header says that {what}"))),
    }
}

fn look(whole: Rest<'_>) -> Look {
    let file = whole.bytes;
    let mut from = 0usize;
    loop {
        // What a reader takes for the start of something is what it finds first, anywhere.
        let (at, start) = (from..file.len().min(from.saturating_add(SEARCHED)))
            .find_map(|at| Some((at, file.get(at..).filter(|start| is_start(start))?)))
            .ok_or(Stop::End)?;
        let rest = Rest { bytes: start, ..whole };
        return match start {
            [b'I', b'D', b'3', ..] => {
                // Tags of any file: what they belong to comes after them.
                from = at.saturating_add(usize::try_from(tags(rest)?).map_err(|_| Stop::End)?);
                continue;
            }
            [b'c', ..] => caf(rest),
            [b'f', b'L', ..] => flac(rest),
            [b'f', ..] => atoms(&mut Rest { bytes: file.get(at.saturating_sub(4)..).unwrap_or(start), ..whole }, u64::MAX, Within::File),
            [b'F', ..] => riff(rest, false),
            [b'R', ..] => riff(rest, true),
            [b'O', ..] => ogg(rest),
            [0x1A, ..] => matroska(rest),
            // Frames after one another, which say nothing of more than themselves.
            _ => Ok(()),
        };
    }
}

fn is_start(bytes: &[u8]) -> bool {
    matches!(
        bytes,
        [0xFF, 0xF1 | 0xE2..=0xE7 | 0xF2..=0xF7 | 0xFA..=0xFF, ..]
            | [b'I', b'D', b'3', ..]
            | [b'c', b'a', b'f', b'f', ..]
            | [b'f', b'L', b'a', b'C', ..]
            | [b'f', b't', b'y', b'p', ..]
            | [b'F', b'O', b'R', b'M', ..]
            | [b'R', b'I', b'F', b'F', ..]
            | [b'O', b'g', b'g', b'S', ..]
            | [0x1A, 0x45, 0xDF, 0xA3, ..]
    )
}

/// The tags at the start of a file (ID3v2); answers how long they are.
fn tags(mut file: Rest<'_>) -> Look<u64> {
    file.take(3)?;
    let version = file.number(1)?;
    file.take(1)?;
    let flags = file.number(1)?;
    let length = file.sevens()?;
    let mut tag = Rest { bytes: file.bytes.get(..usize::try_from(length).unwrap_or(usize::MAX)).unwrap_or(file.bytes), ..file };
    // Before version 4 a zero after each byte of ones is none of the content, in all of the tag.
    let plain;
    if version < 4 && flags & 0x80 != 0 {
        let mut last = 0;
        plain = tag.bytes.iter().copied().filter(|byte| !(std::mem::replace(&mut last, *byte) == 0xFF && *byte == 0)).collect::<Vec<_>>();
        tag.bytes = &plain;
    }
    if flags & 0x40 != 0 {
        match version {
            3 => {
                let more = tag.number(4)? == 10;
                let sum = tag.number(2)? & 0x8000 != 0;
                tag.take(if more && sum { 8 } else { 4 })?;
            }
            4 => {
                tag.take(5)?;
                let flags = tag.number(1)?;
                for (flag, bytes) in [(0x40, 1), (0x20, 6), (0x10, 2)] {
                    tag.take(if flags & flag != 0 { bytes } else { 0 })?;
                }
            }
            _ => return Err(Stop::End),
        }
    }
    let header = if version == 2 { 6 } else { 10 };
    while tag.left() >= header {
        let id = tag.take(if version == 2 { 3 } else { 4 })?;
        if id.first() == Some(&0) {
            break;
        }
        let length = match version {
            2 => tag.number(3)?,
            3 => tag.number(4)?,
            _ => tag.sevens()?,
        };
        tag.take(if version == 2 { 0 } else { 2 })?;
        tag.held(length)?;
    }
    Ok(length.saturating_add(10))
}

/// Notes as FLAC, Vorbis and Opus have them, each a name and what it is.
fn comments(mut packet: Rest<'_>) -> Look {
    let maker = packet.little(4)?;
    packet.take(maker)?;
    for _ in 0..packet.little(4)? {
        let length = packet.little(4)?;
        let comment = packet.held(length)?;
        let name = b"metadata_block_picture=";
        if let Some((start, encoded)) = comment.split_at_checked(name.len())
            && start.eq_ignore_ascii_case(name)
        {
            packet.spend(encoded.len() as u64)?;
            // A picture that is none is a note like any other.
            refused(picture(Rest { bytes: &sixes(encoded), ..packet }))?;
        }
    }
    Ok(())
}

/// The bytes that are written with six bits in each letter.
fn sixes(letters: &[u8]) -> Vec<u8> {
    let (mut held, mut bits) = (0u32, 0);
    let mut out = Vec::new();
    for letter in letters {
        let value = match letter {
            b'A'..=b'Z' => letter - b'A',
            b'a'..=b'z' => letter - b'a' + 26,
            b'0'..=b'9' => letter - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => break,
        };
        held = held << 6 | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
        }
    }
    out
}

/// A picture as FLAC has it: its kind, its type, what it shows, how large it is, and itself.
fn picture(mut block: Rest<'_>) -> Look {
    block.take(4)?;
    for _ in 0..2 {
        let length = block.number(4)?;
        block.held(length)?;
    }
    block.take(16)?;
    let length = block.number(4)?;
    block.room(length)
}

fn flac(mut file: Rest<'_>) -> Look {
    file.take(4)?;
    loop {
        let kind = file.number(1)?;
        let block = Rest { bytes: file.bytes.get(3..).unwrap_or_default(), ..file };
        let length = file.number(3)?;
        block_of(kind, block)?;
        file.take(length)?;
        if kind & 0x80 != 0 {
            return Ok(());
        }
    }
}

fn block_of(kind: u64, block: Rest<'_>) -> Look {
    match kind & 0x7F {
        4 => comments(block),
        6 => picture(block),
        _ => Ok(()),
    }
}

/// What a reader puts together from pages is no longer than the file, but the notes in it say how long
/// they are, and may come in any packet.
fn ogg(whole: Rest<'_>) -> Look {
    use kition_media_ogg::Codec;
    let read = kition_media_ogg::open(whole.bytes).map_err(|_| Stop::End)?;
    for (at, stream) in read.streams.iter().enumerate() {
        let notes = |packet: &[u8]| {
            let mut packet = Rest { bytes: packet, ..whole };
            refused(match (stream.codec, packet.bytes) {
                (Codec::Vorbis, [3, ..]) => packet.take(7).and_then(|_| comments(packet)),
                (Codec::Opus, [b'O', b'p', b'u', b's', b'T', ..]) => packet.take(8).and_then(|_| comments(packet)),
                (Codec::Flac, [kind, _, _, _, block @ ..]) if !matches!(kind, 0x7F | 0xFF) => {
                    block_of(u64::from(*kind), Rest { bytes: block, ..whole })
                }
                _ => Ok(()),
            })
        };
        stream.headers.iter().try_for_each(|packet| notes(packet))?;
        for packet in 0..stream.packets.len() {
            if let Ok(packet) = read.read_packet(whole.bytes, at, packet) {
                notes(&packet)?;
            }
        }
    }
    Ok(())
}

/// WAV (`little`) and AIFF.
fn riff(mut file: Rest<'_>, little: bool) -> Look {
    let length = |file: &mut Rest<'_>| if little { file.little(4) } else { file.number(4) };
    file.take(12)?;
    loop {
        let id = file.take(4)?;
        let size = length(&mut file)?;
        let mut chunk = file;
        let start = chunk.left();
        let mut read = size;
        match (id, little) {
            (b"data", true) | (b"SSND", false) => return Ok(()),
            (b"fmt ", true) => {
                let (kind, channels, rate) = (chunk.little(2)?, chunk.little(2)?, chunk.little(4)?);
                chunk.take(4)?;
                let block = chunk.little(2)?;
                chunk.take(2)?;
                rate_of(rate as f64)?;
                // A reader multiplies by it before it looks whether there are so many places for a speaker.
                if !(1..32).contains(&channels) {
                    return Err(Stop::Refused("it has no possible number of channels"));
                }
                // Each block of four-bit samples starts with some bytes for each channel.
                let each = match kind {
                    0x02 => 7,
                    0x11 => 4,
                    _ => 0,
                };
                if each * channels > block {
                    return Err(Stop::Refused("its blocks have no room for sound"));
                }
                if kind == 0xFFFE {
                    let mut more = chunk;
                    more.take(4)?;
                    let places = more.little(4)?;
                    // A reader puts the places that are missing above the highest, and there is none above the last.
                    if places >> 31 == 1 && u64::from(places.count_ones()) < channels {
                        return Err(Stop::Refused("its channels have no place"));
                    }
                }
                // As far as a reader goes, whatever the length is said to be.
                read = match kind {
                    0x02 | 0x06 | 0x07 | 0x11 => chunk.little(2)? + 18,
                    0xFFFE => 40,
                    _ => size,
                };
            }
            (b"COMM", false) => {
                // It may have more than there are places for a speaker. A reader multiplies by it.
                if !(1..256).contains(&chunk.number(2)?) {
                    return Err(Stop::Refused("it has no possible number of channels"));
                }
                chunk.take(6)?;
                let power = chunk.number(2)?;
                let digits = chunk.number(8)?;
                rate_of(if power < 0x8000 { digits as f64 * 2f64.powi(power as i32 - 16_446) } else { 0.0 })?;
            }
            (b"LIST", true) => {
                let notes = chunk.take(4)? == b"INFO";
                let inside = size.checked_sub(4).ok_or(Stop::End)?;
                let mut gone = 0;
                loop {
                    // Only a list of notes is read; another one is passed over.
                    if !notes {
                        break;
                    }
                    chunk.take(gone & 1)?;
                    gone += gone & 1;
                    if gone + 8 > inside {
                        break;
                    }
                    chunk.take(4)?;
                    let note = chunk.little(4)?;
                    chunk.held(note)?;
                    gone += 8 + note;
                }
                // A reader makes the length even here, and once more after the chunk.
                chunk.take(inside.saturating_sub(gone) + (inside & 1))?;
                read = start - chunk.left();
            }
            _ => {}
        }
        file.take(read)?;
        file.take(size & 1)?;
    }
}

/// A clock that does not run cannot be told the time by.
fn rate_of(rate: f64) -> Look {
    if (1.0..=f64::from(MOST_RATE)).contains(&rate) { Ok(()) } else { Err(Stop::Refused("it has no possible number of samples a second")) }
}

fn caf(mut file: Rest<'_>) -> Look {
    // A reader holds 32 bytes for each packet, and there is no packet without a byte.
    let most_packets = file.left().max(LEAST / 32);
    file.take(8)?;
    let (mut bytes_each, mut frames_each) = (0, 0);
    loop {
        let id = file.take(4)?;
        // Up to the end, when the sound comes last.
        let size = i64::try_from(file.number(8)?).map_err(|_| Stop::End)?.unsigned_abs();
        let mut chunk = file;
        let start = chunk.left();
        let mut read = size;
        match id {
            b"desc" => {
                rate_of(f64::from_bits(chunk.number(8)?))?;
                let plain = matches!(chunk.take(4)?, b"lpcm" | b"ulaw" | b"alaw");
                chunk.take(4)?;
                bytes_each = chunk.number(4)?;
                frames_each = chunk.number(4)?;
                let channels = chunk.number(4)?;
                chunk.room(bytes_each)?;
                if !(1..32).contains(&channels) || (plain && bytes_each == 0) {
                    return Err(Stop::Refused("it has no possible number of channels or no size of a sample"));
                }
            }
            b"kuki" => chunk.room(size)?,
            b"pakt" => {
                let packets = chunk.number(8)?;
                if packets > most_packets {
                    return Err(Stop::Refused("it has more packets than bytes"));
                }
                chunk.take(16)?;
                if bytes_each == 0 || frames_each == 0 {
                    for _ in 0..packets {
                        if bytes_each == 0 {
                            let packet = varied(&mut chunk)?;
                            chunk.room(packet)?;
                        }
                        if frames_each == 0 {
                            varied(&mut chunk)?;
                        }
                    }
                }
                read = start - chunk.left();
            }
            _ => {}
        }
        file.take(read)?;
    }
}

/// A number of as many bytes of seven bits as it needs.
fn varied(chunk: &mut Rest<'_>) -> Look<u64> {
    let mut number = 0u64;
    for _ in 0..9 {
        let byte = chunk.number(1)?;
        number = number << 7 | byte & 0x7F;
        if byte & 0x80 == 0 {
            return Ok(number);
        }
    }
    Err(Stop::End)
}

/// What the atoms of an MP4 file are found in.
#[derive(Clone, Copy, PartialEq)]
enum Within {
    File,
    /// The description of a track's samples.
    Entry,
    /// The list of tags, and one of them.
    Tags,
    Tag,
}

/// The atoms in the next `length` bytes.
fn atoms(file: &mut Rest<'_>, length: u64, within: Within) -> Look {
    let mut left = length;
    while left > 0 {
        let start = file.left();
        let size = file.number(4)?;
        let kind = file.take(4)?;
        // As long as what it is in, or with a longer length after the kind.
        let (whole, inside) = match size {
            0 => (left, 0),
            1 => {
                let whole = file.number(8)?;
                (whole, whole.checked_sub(16).ok_or(Stop::End)?)
            }
            _ => (size, size.checked_sub(8).ok_or(Stop::End)?),
        };
        // A reader may pass over it, and what comes after it is looked at either way.
        refused(atom(*file, kind, inside, within))?;
        file.take(whole.saturating_sub(start - file.left()))?;
        left = left.saturating_sub(whole);
    }
    Ok(())
}

/// One atom, `length` bytes from the start of `file` on. A reader reads a table to the end it says it has,
/// also beyond that.
fn atom(file: Rest<'_>, kind: &[u8], length: u64, within: Within) -> Look {
    let mut file = file.deeper()?;
    match within {
        Within::Tags => return atoms(&mut file, length, Within::Tag),
        Within::Tag => {
            let header = if kind == b"data" { 8 } else { 4 };
            if length < header {
                return Err(Stop::Refused("a part of it is shorter than its start"));
            }
            return file.room(length);
        }
        Within::Entry | Within::File => {}
    }
    let mut table = |bytes: u64| {
        file.take(4)?;
        let entries = file.number(4)?;
        file.room(entries.saturating_mul(bytes))
    };
    match kind {
        b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" | b"mvex" | b"moof" | b"traf" | b"udta" | b"wave" => {
            let within = if kind == b"wave" { Within::Entry } else { Within::File };
            atoms(&mut file, length, within)
        }
        b"meta" => {
            file.take(4)?;
            atoms(&mut file, length.saturating_sub(4), Within::File)
        }
        b"ilst" => atoms(&mut file, length, Within::Tags),
        b"stsd" => {
            file.take(8)?;
            atoms(&mut file, length.saturating_sub(8), Within::Entry)
        }
        b"esds" => {
            file.take(4)?;
            descriptors(&mut file, length.saturating_sub(4))
        }
        b"hdlr" if length < 24 => Err(Stop::Refused("a part of it is shorter than its start")),
        b"hdlr" => file.room(length),
        b"mdhd" => {
            let long = file.number(1)? == 1;
            file.take(if long { 19 } else { 11 })?;
            if file.number(4)? == 0 { Err(Stop::Refused("its clock does not run")) } else { Ok(()) }
        }
        b"stts" | b"co64" => table(8),
        b"stco" => table(4),
        b"stsc" => table(12),
        b"stsz" => {
            file.take(4)?;
            let (size, samples) = (file.number(4)?, file.number(4)?);
            file.room(if size == 0 { samples.saturating_mul(4) } else { size })?;
            for _ in 0..if size == 0 { samples } else { 0 } {
                let size = file.number(4)?;
                file.room(size)?;
            }
            Ok(())
        }
        b"trex" => {
            file.take(16)?;
            let size = file.number(4)?;
            file.room(size)
        }
        b"tfhd" => {
            let flags = file.number(4)?;
            file.take(4)?;
            for (flag, bytes) in [(0x01, 8), (0x02, 4), (0x08, 4)] {
                file.take(if flags & flag != 0 { bytes } else { 0 })?;
            }
            let size = if flags & 0x10 != 0 { file.number(4)? } else { 0 };
            file.room(size)
        }
        b"trun" => {
            let flags = file.number(4)?;
            let samples = file.number(4)?;
            for flag in [0x01, 0x04] {
                file.take(if flags & flag != 0 { 4 } else { 0 })?;
            }
            for _ in 0..if flags & 0x200 != 0 { samples } else { 0 } {
                file.take(if flags & 0x100 != 0 { 4 } else { 0 })?;
                let size = file.number(4)?;
                file.room(size)?;
                for flag in [0x400, 0x800] {
                    file.take(if flags & flag != 0 { 4 } else { 0 })?;
                }
            }
            Ok(())
        }
        // The description of a track's sound: some numbers, more of them in a later version, then atoms.
        _ if within == Within::Entry => {
            file.take(8)?;
            let version = file.number(2)?;
            let more = match version {
                0 => 18,
                1 => 34,
                2 => 54,
                _ => return Err(Stop::End),
            };
            file.take(more)?;
            atoms(&mut file, length.saturating_sub(10 + more), Within::Entry)
        }
        _ => Ok(()),
    }
}

/// How the sound of an MP4 track is coded, in the next `length` bytes: descriptions in one another.
fn descriptors(file: &mut Rest<'_>, length: u64) -> Look {
    let end = file.left().saturating_sub(length);
    let inside = |file: &mut Rest<'_>, length: u64| -> Look {
        let mut part = file.deeper()?;
        descriptors(&mut part, length)?;
        file.take(file.left() - part.left())?;
        Ok(())
    };
    while file.left().saturating_sub(end) > 2 {
        let kind = file.number(1)?;
        let mut length = 0;
        for _ in 0..4 {
            let byte = file.number(1)?;
            length = length << 7 | byte & 0x7F;
            if byte & 0x80 == 0 {
                break;
            }
        }
        let short = Stop::Refused("a part of it is shorter than its start");
        match kind {
            3 => {
                file.take(2)?;
                let flags = file.number(1)?;
                file.take(if flags & 0x80 != 0 { 2 } else { 0 })?;
                let address = if flags & 0x40 != 0 { file.number(1)? } else { 0 };
                file.take(address)?;
                file.take(if flags & 0x20 != 0 { 2 } else { 0 })?;
                inside(file, length.checked_sub(3).ok_or(short)?)?;
            }
            4 => {
                file.take(13)?;
                inside(file, length.checked_sub(13).ok_or(short)?)?;
            }
            5 => {
                file.held(length)?;
            }
            _ => {
                file.take(length)?;
            }
        }
    }
    file.take(file.left().saturating_sub(end))?;
    Ok(())
}

/// The elements of a Matroska file, one after another and one in another, from its start and from each
/// place its table of contents names.
fn matroska(whole: Rest<'_>) -> Look {
    let file = whole.bytes;
    let mut starts = vec![0];
    let mut seen = HashSet::new();
    let mut segment = 0;
    // Where a reader goes on from something that is no element.
    let known = OnceCell::new();
    let next_known = |from: usize| {
        let places = known.get_or_init(|| (0..file.len()).filter(|at| file.get(*at..).is_some_and(is_known)).collect::<Vec<_>>());
        places.get(places.partition_point(|at| *at < from)).copied()
    };
    while let Some(start) = starts.pop() {
        let mut rest = Rest { bytes: file.get(start..).unwrap_or_default(), ..whole };
        while let Ok(first) = rest.number(1) {
            let more = u64::from((first as u8).leading_zeros());
            let id = if more < 4 {
                rest.number(more).map(|id| first << (8 * more) | id)
            } else {
                rest.bytes = next_known(file.len() - rest.bytes.len()).and_then(|at| file.get(at..)).unwrap_or_default();
                rest.number(4)
            };
            let Ok(id) = id else { break };
            let at = file.len() - rest.bytes.len();
            let Ok((size, _)) = sized(&mut rest) else { break };
            // One that does not say how long it is, is as if it had nothing in it.
            let size = if size == u64::MAX { 0 } else { size };
            if !seen.insert(at) {
                break;
            }
            let data = file.len() - rest.bytes.len();
            let after = usize::try_from(size).ok().and_then(|size| data.checked_add(size));
            if is_master(id) {
                if id == 0x1853_8067 {
                    segment = data;
                }
                // A reader goes through what is in it, or passes over it.
                starts.extend(after.filter(|after| *after < file.len()));
                continue;
            }
            // Files that are attached are never read.
            if id != 0x465C {
                rest.room(size)?;
            }
            let mut content = Rest { bytes: rest.bytes.get(..usize::try_from(size).unwrap_or(usize::MAX)).unwrap_or(rest.bytes), ..rest };
            match id {
                0x53AC => {
                    let place = usize::try_from(content.number(size.min(8)).unwrap_or(0)).unwrap_or(usize::MAX);
                    starts.extend(segment.checked_add(place).filter(|place| *place < file.len()));
                }
                0x2A_D7B1 => {
                    let clock = content.number(size.min(8)).unwrap_or(0);
                    if !(1..=u64::from(u32::MAX)).contains(&clock) {
                        return Err(Stop::Refused("its clock does not run"));
                    }
                }
                0xA1 | 0xA3 => refused(block(content))?,
                // Vorbis is set up with three packets, the lengths of the first ones before them.
                0x63A2 => {
                    content.spend(content.left())?;
                    if content.bytes.windows(7).any(|bytes| bytes == b"\x01vorbis") {
                        refused(bytewise(content))?;
                    }
                }
                _ => {}
            }
            if rest.take(size).is_err() {
                break;
            }
        }
    }
    Ok(())
}

/// Only what is refused; what ends too early is the reader's to say.
fn refused(look: Look) -> Look {
    match look {
        Err(Stop::Refused(what)) => Err(Stop::Refused(what)),
        _ => Ok(()),
    }
}

/// Whether an element starts here that a reader goes on with after what is none.
fn is_known(bytes: &[u8]) -> bool {
    matches!(
        bytes,
        [0x1F, 0x43, 0xB6, 0x75, ..]
            | [0x1C, 0x53, 0xBB, 0x6B, ..]
            | [0x15, 0x49, 0xA9, 0x66, ..]
            | [0x11, 0x4D, 0x9B, 0x74, ..]
            | [0x12, 0x54, 0xC3, 0x67, ..]
            | [0x16, 0x54, 0xAE, 0x6B, ..]
    )
}

fn is_master(id: u64) -> bool {
    matches!(
        id,
        0x1A45_DFA3
            | 0x1853_8067
            | 0x114D_9B74
            | 0x4DBB
            | 0x1549_A966
            | 0x1F43_B675
            | 0xA0
            | 0x75A1
            | 0xA6
            | 0x1654_AE6B
            | 0xAE
            | 0xE0
            | 0xE1
            | 0x6D80
            | 0x6240
            | 0x5035
            | 0x47E7
            | 0x55B0
            | 0x55D0
            | 0x1C53_BB6B
            | 0xBB
            | 0xB7
            | 0x1043_A770
            | 0x45B9
            | 0xB6
            | 0x80
            | 0x1254_C367
            | 0x7373
            | 0x63C0
            | 0x67C8
    )
}

/// A number that says itself how long it is, and how many bytes that were.
fn sized(rest: &mut Rest<'_>) -> Look<(u64, u32)> {
    let first = rest.number(1)?;
    if first == 0xFF {
        return Ok((u64::MAX, 1));
    }
    let more = (first as u8).leading_zeros();
    let start = first & 0x7F >> more;
    let after = rest.number(u64::from(more))?;
    Ok((if more < 8 { start << (8 * more) | after } else { after }, more + 1))
}

/// Several frames in one block, each with its length.
fn block(mut block: Rest<'_>) -> Look {
    sized(&mut block)?;
    block.take(2)?;
    let laced = block.number(1)? >> 1 & 3;
    match laced {
        1 => bytewise(block),
        3 => {
            let mut size = 0u64;
            for at in 0..block.number(1)? {
                let (number, bytes) = sized(&mut block)?;
                // The first is a length, the others are how much longer or shorter than the one before.
                size = if at == 0 { number } else { size.wrapping_add(number).wrapping_sub((1 << (7 * bytes - 1)) - 1) };
                block.room(size)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

/// How many lengths there are, and each as the sum of some bytes, all but the last of them 255.
fn bytewise(mut content: Rest<'_>) -> Look {
    for _ in 0..content.number(1)? {
        let mut length = 0;
        loop {
            let byte = content.number(1)?;
            length += byte;
            if byte < 255 {
                break;
            }
        }
        content.room(length)?;
    }
    Ok(())
}

/// Checks what a decoder is to be made with against what its codec allows.
pub(crate) fn codec(params: &AudioCodecParameters) -> Result<()> {
    let setup = params.extra_data.as_deref().unwrap_or_default();
    answer(match params.codec {
        CODEC_ID_ALAC => alac(Rest { bytes: setup, most: LEAST, steps: &Cell::new(STEPS.1), depth: 0 }),
        CODEC_ID_VORBIS => vorbis(setup),
        _ => {
            let channels = params.channels.as_ref().map_or(1, |channels| channels.count() as u64);
            if params.max_frames_per_packet.unwrap_or(0).saturating_mul(channels) > MOST_PLAIN {
                Err(Stop::Refused("a packet holds more than any does"))
            } else {
                Ok(())
            }
        }
    })
}

fn alac(mut setup: Rest<'_>) -> Look {
    // Of another length, or in atoms as in an old movie, it is none a decoder reads.
    if !matches!(setup.left(), 24 | 48) || setup.bytes.get(4..8) == Some(b"frma") {
        return Err(Stop::End);
    }
    let frames = setup.number(4)?;
    setup.take(1)?;
    let bits = setup.number(1)?;
    setup.take(3)?;
    let channels = setup.number(1)?;
    setup.take(10)?;
    let rate = setup.number(4)?;
    if !(1..=u64::from(MOST_IN_PACKET)).contains(&frames) {
        return Err(Stop::Refused("a packet holds more than any does"));
    }
    if !matches!(bits, 16 | 20 | 24 | 32) || !(1..=8).contains(&channels) {
        return Err(Stop::Refused("its samples or channels are none ALAC has"));
    }
    rate_of(rate as f64)
}

/// Bits, the lowest of a byte first.
struct Bits<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    fn take(&mut self, count: u32) -> Look<u64> {
        let mut number = 0;
        for bit in 0..count {
            let byte = self.bytes.get(self.at / 8).ok_or(Stop::End)?;
            number |= u64::from(byte >> (self.at % 8) & 1) << bit;
            self.at += 1;
        }
        Ok(number)
    }

    fn skip(&mut self, count: u64) -> Look {
        let at = usize::try_from(count).ok().and_then(|count| self.at.checked_add(count));
        self.at = at.filter(|at| *at <= self.bytes.len().saturating_mul(8)).ok_or(Stop::End)?;
        Ok(())
    }
}

/// The code books of a Vorbis stream (specification, 3.2.1): a few bits can say that there are millions of
/// entries, and a table of so many numbers for each.
fn vorbis(setup: &[u8]) -> Look {
    // After the first packet, which is as long always.
    let books = setup.get(30..).and_then(|packet| packet.strip_prefix(b"\x05vorbis")).ok_or(Stop::End)?;
    let mut bits = Bits { bytes: books, at: 0 };
    let (mut all_entries, mut all_numbers) = (0, 0);
    for _ in 0..=bits.take(8)? {
        if bits.take(24)? != 0x56_4342 {
            return Err(Stop::End);
        }
        let (dimensions, entries) = (bits.take(16)?, bits.take(24)?);
        all_entries += entries;
        if all_entries > MOST_ENTRIES {
            return Err(Stop::Refused("its code books have more entries than any have"));
        }
        if bits.take(1)? == 1 {
            // So many of one length, then so many of the next.
            let mut length = bits.take(5)? + 1;
            let mut left = entries;
            while left > 0 {
                let same = bits.take(64 - left.leading_zeros())?;
                if same > 0 && length > 32 {
                    return Err(Stop::Refused("its code books have longer codes than any have"));
                }
                left = left.checked_sub(same).ok_or(Stop::End)?;
                length += 1;
            }
        } else if bits.take(1)? == 1 {
            for _ in 0..entries {
                let used = bits.take(1)?;
                bits.skip(5 * used)?;
            }
        } else {
            bits.skip(5 * entries)?;
        }
        let kind = bits.take(4)?;
        if kind == 1 || kind == 2 {
            all_numbers += entries * dimensions;
            if all_numbers > MOST_NUMBERS || dimensions == 0 || (kind == 1 && dimensions > 31) {
                return Err(Stop::Refused("the tables of its code books are larger than any are"));
            }
            bits.skip(64)?;
            let each = bits.take(4)? + 1;
            bits.skip(1)?;
            // One for each number, or as many as give the entries when each stands with each other.
            let numbers = if kind == 2 { entries * dimensions } else { root(entries, dimensions) };
            bits.skip(numbers * each)?;
        }
    }
    // What it says of times is not used.
    let times = bits.take(6)? + 1;
    bits.skip(16 * times)?;
    for _ in 0..=bits.take(6)? {
        if bits.take(16)? == 0 {
            bits.skip(8 + 16 + 16 + 6 + 8)?;
            let books = bits.take(4)? + 1;
            bits.skip(8 * books)?;
        } else {
            floor(&mut bits)?;
        }
    }
    Ok(())
}

/// The places a line goes through (specification, 7.2.2). It starts at 0, and there is no line between two
/// that are the same; a decoder divides by how far they are apart.
fn floor(bits: &mut Bits<'_>) -> Look {
    let parts = (0..bits.take(5)?).map(|_| bits.take(4)).collect::<Look<Vec<_>>>()?;
    let mut sizes = Vec::new();
    for _ in 0..parts.iter().max().map_or(0, |last| last + 1) {
        sizes.push(bits.take(3)? + 1);
        let more = bits.take(2)?;
        bits.skip(8 * (u64::from(more > 0) + (1 << more)))?;
    }
    bits.skip(2)?;
    let wide = bits.take(4)? as u32;
    for size in parts.iter().filter_map(|part| sizes.get(*part as usize)) {
        for _ in 0..*size {
            if bits.take(wide)? == 0 {
                return Err(Stop::Refused("a line in it goes nowhere"));
            }
        }
    }
    Ok(())
}

/// The largest number that is at most `entries` when it is taken `dimensions` times.
fn root(entries: u64, dimensions: u64) -> u64 {
    let fits = |number: u64| number.checked_pow(dimensions as u32).is_some_and(|all| all <= entries);
    (0..64 - entries.leading_zeros()).rev().fold(0, |number, bit| if fits(number | 1 << bit) { number | 1 << bit } else { number })
}
