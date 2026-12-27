//! Standard MIDI files: the notes, tempos, time signatures, key and markers of a piece.
//!
//! [`MidiSong::read`] takes a file of format 0 or 1, [`MidiSong::write`] makes one of format 1. Every
//! time is in units of [`QUARTER`] to a quarter note, whatever the file counts in, so a triplet of a
//! file this module wrote comes back as it was. Controllers other than volume, pan and the sustain
//! pedal, pitch bends, pressure and messages of a maker's own are passed over.

use std::collections::VecDeque;

/// Units a quarter note has: 10,080, which halves, thirds, fifths and sevenths divide.
pub const QUARTER: u64 = 10_080;

/// The tempo a file has until it says another: 120 quarter notes a minute.
const TEMPO: u32 = 500_000;
/// The channel of percussion, counted from 0.
const DRUMS: u8 = 9;
/// The last port there is.
const MAX_PORT: u8 = 127;
/// The most a time in a file can be.
const MAX_DELTA: u64 = 0x0FFF_FFFF;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct MidiSong {
    pub name: String,
    /// From where on, and microseconds a quarter note. In order; the first starts at 0.
    pub tempos: Vec<(u64, u32)>,
    /// From where on, beats in a bar, and what a beat is (4: a quarter note). In order; the first
    /// starts at 0.
    pub meters: Vec<(u64, u8, u8)>,
    /// Sharps, or flats below 0, and whether it is minor.
    pub key: Option<(i8, bool)>,
    pub markers: Vec<(u64, String)>,
    pub tracks: Vec<MidiTrack>,
}

/// What one channel of a track plays.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MidiTrack {
    pub name: String,
    /// It plays percussion: a pitch is a drum.
    pub drums: bool,
    /// The sound it asks for, 0 to 127.
    pub program: Option<u8>,
    /// 0 to 127, 100 when a file does not say.
    pub volume: Option<u8>,
    /// 0, left, to 127, right; 64 is the middle.
    pub pan: Option<u8>,
    /// In the order they start, then by pitch.
    pub notes: Vec<MidiNote>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct MidiNote {
    pub start: u64,
    pub pitch: u8,
    /// Above 0.
    pub duration: u64,
    /// 1 to 127.
    pub velocity: u8,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MidiError {
    /// It does not start as a MIDI file does.
    NotMidi,
    /// It holds songs of their own one after another (format 2), or a format there is not.
    Format(u16),
    /// The file ends in the middle, or holds a message there is not.
    Damaged {
        /// Where in the file.
        at: usize,
        what: &'static str,
    },
}

impl std::fmt::Display for MidiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            MidiError::NotMidi => write!(f, "it is not a MIDI file"),
            MidiError::Format(format) => write!(f, "it is a MIDI file of format {format}; formats 0 and 1 are read"),
            MidiError::Damaged { at, what } => write!(f, "the MIDI file is damaged: {what} at byte {at}"),
        }
    }
}

impl std::error::Error for MidiError {}

/// The bytes of a file, or of one of its tracks.
#[derive(Clone, Copy)]
struct Bytes<'a> {
    all: &'a [u8],
    at: usize,
    end: usize,
}

impl<'a> Bytes<'a> {
    fn damaged(&self, what: &'static str) -> MidiError {
        MidiError::Damaged { at: self.at, what }
    }

    fn take(&mut self, count: usize) -> Result<&'a [u8], MidiError> {
        let end = self.at.checked_add(count).filter(|end| *end <= self.end).ok_or_else(|| self.damaged("it ends too early"))?;
        let taken = self.all.get(self.at..end).ok_or_else(|| self.damaged("it ends too early"))?;
        self.at = end;
        Ok(taken)
    }

    fn byte(&mut self) -> Result<u8, MidiError> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16, MidiError> {
        let two = self.take(2)?;
        Ok(u16::from_be_bytes([two[0], two[1]]))
    }

    fn u32(&mut self) -> Result<u32, MidiError> {
        let four = self.take(4)?;
        Ok(u32::from_be_bytes([four[0], four[1], four[2], four[3]]))
    }

    /// A number of 7 bits a byte, at most 4 bytes.
    fn varying(&mut self) -> Result<u64, MidiError> {
        let mut value = 0;
        for _ in 0..4 {
            let byte = self.byte()?;
            value = value << 7 | u64::from(byte & 0x7F);
            if byte & 0x80 == 0 {
                return Ok(value);
            }
        }
        Err(self.damaged("a number is too long"))
    }

    /// A data byte of a message.
    fn data(&mut self) -> Result<u8, MidiError> {
        let byte = self.byte()?;
        if byte & 0x80 != 0 {
            self.at -= 1;
            return Err(self.damaged("a message is cut short"));
        }
        Ok(byte)
    }
}

/// How the file counts: `quarter` of its ticks are `of` quarter notes.
#[derive(Clone, Copy)]
struct Clock {
    ticks: u64,
    quarters: u64,
}

impl Clock {
    fn read(division: u16) -> Option<Clock> {
        if division & 0x8000 == 0 {
            return (division > 0).then_some(Clock { ticks: u64::from(division), quarters: 1 });
        }
        // Frames a second (as -24, -25, -29 or -30) and ticks a frame: at the tempo a file starts
        // with, a second is two quarter notes.
        let frames = u64::from(((division >> 8) as u8 as i8).unsigned_abs());
        let ticks = frames * u64::from(division & 0xFF);
        (ticks > 0 && frames <= 60).then_some(Clock { ticks, quarters: 2 })
    }

    /// The nearest unit to a tick of the file.
    fn units(self, tick: u64) -> u64 {
        let ticks = u128::from(self.ticks);
        ((u128::from(tick) * u128::from(QUARTER * self.quarters) * 2 + ticks) / (ticks * 2)) as u64
    }
}

/// What one channel plays while its track is read.
#[derive(Clone, Default)]
struct Channel {
    /// The notes held, by pitch, in the order they began: where, how hard, and whether the key is up
    /// already and only the pedal holds it.
    held: Vec<VecDeque<(u64, u8, bool)>>,
    pedal: bool,
    program: Option<u8>,
    volume: Option<u8>,
    pan: Option<u8>,
    /// Start, end, pitch and velocity in ticks of the file.
    notes: Vec<(u64, u64, u8, u8)>,
}

impl Channel {
    fn on(&mut self, tick: u64, pitch: u8, velocity: u8) {
        // A key struck again while only the pedal holds it ends what it held.
        self.end(tick, pitch, |up| up);
        self.held.resize(128, VecDeque::new());
        self.held[usize::from(pitch)].push_back((tick, velocity, false));
    }

    fn off(&mut self, tick: u64, pitch: u8) {
        let Some(held) = self.held.get_mut(usize::from(pitch)) else { return };
        let Some(at) = held.iter().position(|(.., up)| !up) else { return };
        if self.pedal {
            held[at].2 = true;
        } else if let Some((start, velocity, _)) = held.remove(at) {
            self.notes.push((start, tick, pitch, velocity));
        }
    }

    /// Ends the notes of a pitch that `which` says.
    fn end(&mut self, tick: u64, pitch: u8, which: impl Fn(bool) -> bool) {
        let Some(held) = self.held.get_mut(usize::from(pitch)) else { return };
        let notes = &mut self.notes;
        held.retain(|&(start, velocity, up)| {
            if which(up) {
                notes.push((start, tick, pitch, velocity));
            }
            !which(up)
        });
    }

    fn set_pedal(&mut self, tick: u64, down: bool) {
        self.pedal = down;
        if !down {
            (0..128).for_each(|pitch| self.end(tick, pitch, |up| up));
        }
    }
}

/// Text of a file: UTF-8, or else one character a byte.
fn text(bytes: &[u8]) -> String {
    let text = std::str::from_utf8(bytes).map_or_else(|_| bytes.iter().map(|byte| char::from(*byte)).collect(), str::to_owned);
    text.trim_matches(|c: char| c == '\0' || c.is_whitespace()).to_owned()
}

/// Keeps the last entry of each place, in order, and puts `first` at the start when nothing is there.
fn in_order<T: Copy>(mut entries: Vec<(u64, T)>, first: T) -> Vec<(u64, T)> {
    entries.sort_by_key(|(at, _)| *at);
    let mut kept: Vec<(u64, T)> = Vec::with_capacity(entries.len() + 1);
    for entry in entries {
        match kept.last_mut() {
            Some(last) if last.0 == entry.0 => *last = entry,
            _ => kept.push(entry),
        }
    }
    if kept.first().is_none_or(|(at, _)| *at > 0) {
        kept.insert(0, (0, first));
    }
    kept
}

/// What the tracks of a file say of the whole piece.
#[derive(Default)]
struct Said {
    tempos: Vec<(u64, u32)>,
    meters: Vec<(u64, (u8, u8))>,
    key: Option<(i8, bool)>,
    markers: Vec<(u64, String)>,
}

impl MidiSong {
    /// Reads a file.
    ///
    /// # Errors
    ///
    /// What [`MidiError`] says. A track that ends without saying so is read to its end, and a note
    /// that is never let go of ends with its track.
    pub fn read(bytes: &[u8]) -> Result<MidiSong, MidiError> {
        let mut file = Bytes { all: bytes, at: 0, end: bytes.len() };
        if bytes.get(..4) != Some(b"MThd") {
            return Err(MidiError::NotMidi);
        }
        file.at = 4;
        let length = file.u32()? as usize;
        if length < 6 {
            return Err(file.damaged("its header is too short"));
        }
        let mut header = Bytes { end: file.at.saturating_add(length).min(bytes.len()), ..file };
        file.take(length)?;
        let format = header.u16()?;
        header.u16()?;
        let clock = header.u16()?;
        if format > 1 {
            return Err(MidiError::Format(format));
        }
        let clock = Clock::read(clock).ok_or_else(|| header.damaged("it counts in nothing"))?;
        let mut said = Said::default();
        let mut song = MidiSong::default();
        let mut first = true;
        while file.at < file.end {
            let kind = file.take(4)?;
            let length = file.u32()? as usize;
            let start = file.at;
            file.take(length)?;
            if kind == b"MTrk" {
                let (name, tracks) = read_track(Bytes { all: bytes, at: start, end: start + length }, clock, &mut said)?;
                if std::mem::take(&mut first) {
                    song.name.clone_from(&name);
                }
                song.tracks.extend(tracks);
            }
        }
        song.tempos = in_order(said.tempos, TEMPO);
        song.meters = in_order(said.meters, (4, 4)).into_iter().map(|(at, (beats, beat))| (at, beats, beat)).collect();
        song.key = said.key;
        said.markers.sort_by_key(|(at, _)| *at);
        song.markers = said.markers;
        Ok(song)
    }
}

/// The name of a track and what each of its channels plays.
fn read_track(mut bytes: Bytes<'_>, clock: Clock, said: &mut Said) -> Result<(String, Vec<MidiTrack>), MidiError> {
    let mut channels: Vec<Channel> = vec![Channel::default(); 16];
    let mut name = String::new();
    let mut tick = 0u64;
    let mut running = 0u8;
    while bytes.at < bytes.end {
        tick += bytes.varying()?;
        let first = bytes.byte()?;
        let status = if first & 0x80 != 0 { first } else { running };
        if first & 0x80 == 0 {
            if running == 0 {
                return Err(bytes.damaged("a message has no kind"));
            }
            bytes.at -= 1;
        }
        match status {
            0xFF => {
                let kind = bytes.byte()?;
                let length = bytes.varying()? as usize;
                let held = bytes.take(length)?;
                let at = clock.units(tick);
                match (kind, held) {
                    (0x03, _) if name.is_empty() => name = text(held),
                    (0x06, _) => said.markers.push((at, text(held))),
                    (0x2F, _) => break,
                    // A clock of frames has no tempo of its own: a second stays two quarter notes.
                    (0x51, &[a, b, c]) if clock.quarters == 1 => {
                        let tempo = u32::from_be_bytes([0, a, b, c]);
                        if tempo > 0 {
                            said.tempos.push((at, tempo));
                        }
                    }
                    (0x58, &[beats, power, ..]) if beats > 0 && power <= 6 => said.meters.push((at, (beats, 1 << power))),
                    (0x59, &[sharps, minor]) if said.key.is_none() && (sharps as i8).unsigned_abs() <= 7 => {
                        said.key = Some((sharps as i8, minor == 1));
                    }
                    _ => {}
                }
                running = 0;
            }
            0xF0 | 0xF7 => {
                let length = bytes.varying()? as usize;
                bytes.take(length)?;
                running = 0;
            }
            0x80..=0xEF => {
                running = status;
                let channel = &mut channels[usize::from(status & 0x0F)];
                let one = bytes.data()?;
                match status >> 4 {
                    0x8 => {
                        bytes.data()?;
                        channel.off(tick, one);
                    }
                    0x9 => match bytes.data()? {
                        0 => channel.off(tick, one),
                        velocity => channel.on(tick, one, velocity),
                    },
                    0xB => match (one, bytes.data()?) {
                        (7, value) => _ = channel.volume.get_or_insert(value),
                        (10, value) => _ = channel.pan.get_or_insert(value),
                        (64, value) => channel.set_pedal(tick, value >= 64),
                        // All sound off, all notes off.
                        (120 | 123, _) => (0..128).for_each(|pitch| channel.end(tick, pitch, |_| true)),
                        _ => {}
                    },
                    0xC => _ = channel.program.get_or_insert(one),
                    0xD => {}
                    _ => _ = bytes.data()?,
                }
            }
            _ => return Err(bytes.damaged("a message there is not")),
        }
    }
    let mut tracks = Vec::new();
    let playing = channels.iter().filter(|channel| !channel.notes.is_empty() || channel.held.iter().any(|held| !held.is_empty())).count();
    for (number, mut channel) in (0u8..).zip(channels) {
        (0..128).for_each(|pitch| channel.end(tick, pitch, |_| true));
        if channel.notes.is_empty() {
            continue;
        }
        let mut notes: Vec<MidiNote> = channel
            .notes
            .iter()
            .map(|&(start, end, pitch, velocity)| {
                let from = clock.units(start);
                MidiNote { start: from, pitch, duration: clock.units(end).saturating_sub(from).max(1), velocity }
            })
            .collect();
        notes.sort_unstable();
        let name = if playing > 1 { format!("{name} {}", number + 1).trim().to_owned() } else { name.clone() };
        tracks.push(MidiTrack { name, drums: number == DRUMS, program: channel.program, volume: channel.volume, pan: channel.pan, notes });
    }
    Ok((name, tracks))
}

fn put_varying(out: &mut Vec<u8>, value: u64) {
    let started = (1..4).rev().find(|at| value >> (7 * at) != 0).unwrap_or(0);
    for at in (0..=started).rev() {
        out.push((value >> (7 * at)) as u8 & 0x7F | if at > 0 { 0x80 } else { 0 });
    }
}

fn put_meta(message: &mut Vec<u8>, kind: u8, held: &[u8]) {
    message.extend([0xFF, kind]);
    put_varying(message, held.len() as u64);
    message.extend(held);
}

fn meta(kind: u8, held: &[u8]) -> Vec<u8> {
    let mut message = Vec::with_capacity(held.len() + 4);
    put_meta(&mut message, kind, held);
    message
}

/// Writes messages, each with its time and what orders it among those of the same time, as a track.
fn put_track(out: &mut Vec<u8>, mut messages: Vec<(u64, u8, Vec<u8>)>) {
    messages.sort_by_key(|(at, order, _)| (*at, *order));
    let mut track = Vec::new();
    let mut now = 0;
    for (at, _, message) in messages {
        let mut wait = at - now;
        while wait > MAX_DELTA {
            put_varying(&mut track, MAX_DELTA);
            put_meta(&mut track, 0x01, &[]);
            wait -= MAX_DELTA;
        }
        put_varying(&mut track, wait);
        track.extend(message);
        now = at;
    }
    put_varying(&mut track, 0);
    put_meta(&mut track, 0x2F, &[]);
    out.extend(b"MTrk");
    out.extend((track.len() as u32).to_be_bytes());
    out.extend(track);
}

/// The port and the channel each track plays on: what a channel is set to holds for every track on it, so
/// a port has fifteen of the pitched ones, and percussion, which is the tenth channel of any port, is on
/// one port only where it is set the same. Of the 128 ports there are, the last takes what is beyond it.
fn places(tracks: &[MidiTrack]) -> Vec<(u8, u8)> {
    let mut pitched = (0..=MAX_PORT).flat_map(|port| (0..16).filter(|channel| *channel != DRUMS).map(move |channel| (port, channel)));
    let mut beyond = (0..16).filter(|channel| *channel != DRUMS).map(|channel| (MAX_PORT, channel)).cycle();
    let mut kits = Vec::new();
    let place = |track: &MidiTrack| {
        if !track.drums {
            return pitched.next().or_else(|| beyond.next()).unwrap_or_default();
        }
        let set = (track.program, track.volume, track.pan);
        let port = kits.iter().position(|kit| *kit == set).unwrap_or_else(|| {
            kits.push(set);
            kits.len() - 1
        });
        (u8::try_from(port).unwrap_or(MAX_PORT).min(MAX_PORT), DRUMS)
    };
    tracks.iter().map(place).collect()
}

impl MidiSong {
    /// The piece as a file of format 1: its tempos, meters, key and markers, then a track each. The
    /// tracks take the channels in turn, percussion the tenth. Where the sixteen channels do not hold
    /// them, or two drum kits are set differently, each track says the port it is on as well.
    pub fn write(&self) -> Vec<u8> {
        let mut out = b"MThd\0\0\0\x06\0\x01".to_vec();
        out.extend((self.tracks.len() as u16 + 1).to_be_bytes());
        out.extend((QUARTER as u16).to_be_bytes());
        let mut song = vec![(0, 0, meta(0x03, self.name.as_bytes()))];
        if let Some((sharps, minor)) = self.key {
            song.push((0, 1, meta(0x59, &[sharps as u8, u8::from(minor)])));
        }
        for &(at, tempo) in &self.tempos {
            song.push((at, 2, meta(0x51, &tempo.min(0xFF_FFFF).to_be_bytes()[1..])));
        }
        for &(at, beats, beat) in &self.meters {
            song.push((at, 3, meta(0x58, &[beats, beat.trailing_zeros() as u8, 24, 8])));
        }
        song.extend(self.markers.iter().map(|(at, name)| (*at, 4, meta(0x06, name.as_bytes()))));
        put_track(&mut out, song);
        let places = places(&self.tracks);
        let ports = places.iter().any(|(port, _)| *port > 0);
        for (track, (port, channel)) in self.tracks.iter().zip(places) {
            let mut messages = vec![(0, 0, meta(0x03, track.name.as_bytes()))];
            if ports {
                messages.push((0, 0, meta(0x21, &[port])));
            }
            if let Some(program) = track.program {
                messages.push((0, 1, vec![0xC0 | channel, program & 0x7F]));
            }
            for (control, value) in [(7, track.volume), (10, track.pan)] {
                if let Some(value) = value {
                    messages.push((0, 2, vec![0xB0 | channel, control, value & 0x7F]));
                }
            }
            for note in &track.notes {
                let pitch = note.pitch & 0x7F;
                // What ends is let go of before what starts at the same time.
                messages.push((note.start, 5, vec![0x90 | channel, pitch, note.velocity.clamp(1, 127)]));
                messages.push((note.start + note.duration.max(1), 3, vec![0x80 | channel, pitch, 64]));
            }
            put_track(&mut out, messages);
        }
        out
    }
}
