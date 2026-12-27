//! Standard MIDI files: files written by hand, byte by byte, and files this crate wrote.

use kition_media_music::midi::{MidiError, MidiNote, MidiSong, MidiTrack, QUARTER};

/// A file of these tracks, counting `division` to a quarter note.
fn file(format: u16, division: u16, tracks: &[&[u8]]) -> Vec<u8> {
    let mut out = b"MThd\0\0\0\x06".to_vec();
    for number in [format, tracks.len() as u16, division] {
        out.extend(number.to_be_bytes());
    }
    for track in tracks {
        out.extend(b"MTrk");
        out.extend((track.len() as u32).to_be_bytes());
        out.extend(*track);
    }
    out
}

fn note(start: u64, duration: u64, pitch: u8, velocity: u8) -> MidiNote {
    MidiNote { start, pitch, duration, velocity }
}

const END: [u8; 4] = [0, 0xFF, 0x2F, 0];

#[test]
fn a_file_of_format_0_with_running_status() {
    let mut track = Vec::new();
    track.extend(b"\0\xFF\x03\x04Tune");
    track.extend([0, 0xFF, 0x51, 3, 0x07, 0xA1, 0x20]); // 500,000 µs
    track.extend([0, 0xFF, 0x58, 4, 6, 3, 24, 8]); // 6/8
    track.extend([0, 0xFF, 0x59, 2, 0xFD, 1]); // three flats, minor
    track.extend([0, 0xC0, 33, 0, 0xB0, 7, 90, 0, 10, 20]);
    track.extend([0, 0x90, 60, 100, 0, 64, 80]); // two notes, one status
    track.extend([0x60, 60, 0, 0, 0x80, 64, 0]); // 96 ticks later: velocity 0, and a note off
    track.extend([0, 0x99, 36, 127, 0x81, 0x40, 0x89, 36, 0]); // a drum for 192 ticks
    track.extend(END);
    let song = MidiSong::read(&file(0, 96, &[&track])).unwrap();
    assert_eq!(song.name, "Tune");
    assert_eq!((song.tempos.as_slice(), song.meters.as_slice()), ([(0, 500_000)].as_slice(), [(0, 6, 8)].as_slice()));
    assert_eq!(song.key, Some((-3, true)));
    assert_eq!(
        song.tracks,
        [
            MidiTrack {
                name: "Tune 1".into(),
                drums: false,
                program: Some(33),
                volume: Some(90),
                pan: Some(20),
                notes: vec![note(0, QUARTER, 60, 100), note(0, QUARTER, 64, 80)],
            },
            MidiTrack { name: "Tune 10".into(), drums: true, notes: vec![note(QUARTER, 2 * QUARTER, 36, 127)], ..MidiTrack::default() },
        ]
    );
}

#[test]
fn tempos_and_meters_of_any_track_are_the_songs() {
    let tempo = [&[0x83, 0x00, 0xFF, 0x51, 3, 0x06, 0x1A, 0x80][..], &END].concat(); // 384 ticks in: 400,000 µs
    let notes = [&[0, 0x90, 60, 1, 0x20, 0x80, 60, 0][..], b"\0\xFF\x06\x05Verse", &END].concat();
    let song = MidiSong::read(&file(1, 96, &[&tempo, &notes])).unwrap();
    // Until a file says otherwise it is 120 bpm and 4/4.
    assert_eq!((song.tempos, song.meters), (vec![(0, 500_000), (4 * QUARTER, 400_000)], vec![(0, 4, 4)]));
    assert_eq!(song.markers, [(QUARTER / 3, "Verse".to_owned())]);
    assert_eq!(song.tracks.len(), 1);
}

#[test]
fn the_pedal_holds_notes() {
    let track = [
        &[0, 0xB0, 64, 127][..],
        &[0, 0x90, 60, 100, 0x60, 0x80, 60, 0],  // the key is up after a quarter, the pedal is not
        &[0x60, 0x90, 60, 90],                   // struck again after two: the first ends here
        &[0x60, 0x80, 60, 0, 0x60, 0xB0, 64, 0], // the pedal is up after four
        &[0, 0x90, 62, 90, 0x60, 0x80, 62, 0],
        &END,
    ]
    .concat();
    let song = MidiSong::read(&file(0, 96, &[&track])).unwrap();
    assert_eq!(song.tracks[0].notes, [note(0, 2 * QUARTER, 60, 100), note(2 * QUARTER, 2 * QUARTER, 60, 90), note(4 * QUARTER, QUARTER, 62, 90)]);
}

#[test]
fn notes_of_one_pitch_end_in_the_order_they_began_and_open_ones_with_the_track() {
    let track = [&[0, 0x90, 60, 10, 0x30, 60, 20, 0x30, 0x80, 60, 0, 0x30, 0xF0, 2, 1, 0xF7][..], &END].concat();
    let song = MidiSong::read(&file(0, 96, &[&track])).unwrap();
    assert_eq!(song.tracks[0].notes, [note(0, QUARTER, 60, 10), note(QUARTER / 2, QUARTER, 60, 20)]);
}

#[test]
fn a_clock_of_frames_is_two_quarters_a_second() {
    // 25 frames of 40 ticks: 1,000 ticks a second.
    let track = [&[0, 0x90, 60, 64, 0x83, 0x74, 0x80, 60, 0][..], &END].concat(); // 500 ticks
    let song = MidiSong::read(&file(0, 0xE728, &[&track])).unwrap();
    assert_eq!(song.tracks[0].notes, [note(0, QUARTER, 60, 64)]);
}

fn piece() -> MidiSong {
    let third = QUARTER / 3;
    MidiSong {
        name: "Vals för två".into(),
        tempos: vec![(0, 666_667), (3 * QUARTER, 500_000), (3 * QUARTER + QUARTER / 4, 499_999)],
        meters: vec![(0, 3, 4), (3 * QUARTER, 7, 8), (10 * QUARTER, 4, 4)],
        key: Some((5, false)),
        markers: vec![(0, "Intro".into()), (3 * QUARTER, "Vers".into())],
        tracks: vec![
            MidiTrack {
                name: "Lead".into(),
                program: Some(4),
                volume: Some(100),
                pan: Some(64),
                // A triplet, the same pitch over and over, and one far into the piece.
                notes: (0..3).map(|at| note(at * third, third, 72, 90)).chain([note(400_000_000, 1, 0, 1)]).collect(),
                ..MidiTrack::default()
            },
            MidiTrack { name: "Kit".into(), drums: true, notes: vec![note(0, 1, 36, 127), note(1, 1, 36, 1)], ..MidiTrack::default() },
        ],
    }
}

#[test]
fn a_written_file_reads_as_the_same_piece() {
    let bytes = piece().write();
    assert_eq!(MidiSong::read(&bytes).unwrap(), piece());
    assert_eq!(MidiSong::read(&bytes).unwrap().write(), bytes);
}

/// A note as a player sounds it: when, its pitch, and the program, the volume and the pan its channel has then.
type Sounding = (u64, u8, [Option<u8>; 3]);

/// Plays a file as a sequencer does: the messages of all tracks in one line, by their time, to sixteen
/// channels of the port each track says. Whether a channel is percussion comes with a note.
fn play(file: &[u8]) -> Vec<(Sounding, bool)> {
    let mut messages: Vec<(u64, usize, u8, Vec<u8>)> = Vec::new();
    let mut at = 14;
    let mut number = 0;
    while at < file.len() {
        assert_eq!(&file[at..at + 4], b"MTrk");
        let end = at + 8 + u32::from_be_bytes(file[at + 4..at + 8].try_into().unwrap()) as usize;
        at += 8;
        let varying = |at: &mut usize| {
            let mut value = 0u64;
            loop {
                let byte = file[*at];
                *at += 1;
                value = value << 7 | u64::from(byte & 0x7F);
                if byte < 0x80 {
                    return value;
                }
            }
        };
        let (mut now, mut port) = (0, 0);
        while at < end {
            now += varying(&mut at);
            let status = file[at];
            let long = match status {
                0xFF => {
                    let kind = file[at + 1];
                    at += 2;
                    let long = varying(&mut at) as usize;
                    if kind == 0x21 {
                        port = file[at];
                    }
                    at += long;
                    continue;
                }
                0xC0..=0xDF => 2,
                _ => 3,
            };
            messages.push((now, number, port, file[at..at + long].to_vec()));
            at += long;
        }
        number += 1;
    }
    messages.sort_by_key(|(at, number, ..)| (*at, *number));
    let mut set = std::collections::HashMap::<(u8, u8), [Option<u8>; 3]>::new();
    let mut out = Vec::new();
    for (at, _, port, message) in messages {
        let channel = message[0] & 0x0F;
        let set = set.entry((port, channel)).or_default();
        match (message[0] >> 4, message[1]) {
            (0xC, program) => set[0] = Some(program),
            (0xB, 7) => set[1] = Some(message[2]),
            (0xB, 10) => set[2] = Some(message[2]),
            (0x9, pitch) => out.push(((at, pitch, *set), channel == 9)),
            _ => {}
        }
    }
    out
}

/// A track of one note, `at` quarters in, that is told from the others by its pitch.
fn sounding(at: u64, pitch: u8, drums: bool, set: [u8; 3]) -> MidiTrack {
    let [program, volume, pan] = set.map(Some);
    MidiTrack { name: String::new(), drums, program, volume, pan, notes: vec![note(at * QUARTER, QUARTER, pitch, 90)] }
}

#[test]
fn every_track_sounds_as_it_is_set_when_a_player_has_them_all_at_once() {
    // More than the fifteen channels of a port have room for, twice; two kits, and one of them again softer.
    let pitched = (0..40).map(|at| sounding(u64::from(at), 40 + at, false, [at, 50 + at, 3 * at]));
    let kits = [(100, [0, 100, 64]), (101, [24, 100, 64]), (102, [0, 60, 64]), (103, [0, 100, 64])];
    let tracks: Vec<MidiTrack> = pitched.chain(kits.map(|(pitch, set)| sounding(2, pitch, true, set))).collect();
    let song = MidiSong { tempos: vec![(0, 500_000)], meters: vec![(0, 4, 4)], tracks, ..MidiSong::default() };
    let bytes = song.write();
    let mut heard = play(&bytes);
    heard.sort_by_key(|((_, pitch, _), _)| *pitch);
    let set = |track: &MidiTrack| ((track.notes[0].start, track.notes[0].pitch, [track.program, track.volume, track.pan]), track.drums);
    assert_eq!(heard, song.tracks.iter().map(set).collect::<Vec<_>>());
    assert_eq!(MidiSong::read(&bytes).unwrap(), song);
}

#[test]
fn a_port_is_named_only_where_there_is_more_than_one() {
    let port = b"\xFF\x21\x01";
    let named = |tracks: Vec<MidiTrack>| {
        let bytes = MidiSong { tracks, ..MidiSong::default() }.write();
        bytes.windows(port.len()).filter(|at| at == port).count()
    };
    let fifteen: Vec<MidiTrack> = (0..15).map(|at| sounding(0, 60, false, [at, 100, 64])).collect();
    let kit = |program| sounding(0, 36, true, [program, 100, 64]);
    assert_eq!(named([fifteen.clone(), vec![kit(0), kit(0)]].concat()), 0);
    assert_eq!(named([fifteen.clone(), vec![kit(0), kit(24)]].concat()), 17, "every track says which it is on");
    assert_eq!(named([fifteen, vec![sounding(0, 60, false, [15, 100, 64])]].concat()), 16);
}

#[test]
fn what_is_no_midi_file_is_refused() {
    assert_eq!(MidiSong::read(b""), Err(MidiError::NotMidi));
    assert_eq!(MidiSong::read(b"RIFF1234"), Err(MidiError::NotMidi));
    assert_eq!(MidiSong::read(&file(2, 96, &[&END])), Err(MidiError::Format(2)));
    for division in [0, 0xE700] {
        assert!(matches!(MidiSong::read(&file(0, division, &[&END])), Err(MidiError::Damaged { .. })));
    }
    for (track, what) in [
        (&[0, 60, 100][..], "a message has no kind"),
        (&[0, 0x90, 60], "it ends too early"),
        (&[0, 0x90, 0x90, 60], "a message is cut short"),
        (&[0, 0xF4], "a message there is not"),
        (&[0xFF, 0xFF, 0xFF, 0xFF, 0], "a number is too long"),
        (&[0, 0xFF, 1, 9, 0], "it ends too early"),
    ] {
        match MidiSong::read(&file(0, 96, &[track])) {
            Err(MidiError::Damaged { what: said, .. }) => assert_eq!(said, what, "{track:?}"),
            other => panic!("{track:?}: {other:?}"),
        }
    }
}

/// A file with any byte changed, or cut anywhere, is read or refused; it never takes the reader down.
#[test]
fn damage_is_an_error_not_a_panic() {
    let bytes = piece().write();
    for at in 0..bytes.len() {
        _ = MidiSong::read(&bytes[..at]);
        for value in [0, 0x7F, 0x80, 0xFF, bytes[at] ^ 0x10] {
            let mut damaged = bytes.clone();
            damaged[at] = value;
            if let Ok(song) = MidiSong::read(&damaged) {
                _ = song.write();
            }
        }
    }
}
