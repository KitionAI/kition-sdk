//! A player and the memory it shares with the worklet.

use std::sync::Arc;

use kition_media_music::synth::{Sound, Zone, create_instrument};
use kition_media_music::{Live, Plan};

/// The most samples in one call.
const FRAMES: usize = 8_192;

/// The most samples a side in one part of a sound.
const PART: usize = 65_536;

/// The most recordings a sound is made of, and how many numbers say what one is.
const ZONES: usize = 4_096;
const NUMBERS: usize = 8;

/// The most samples of sound it keeps: 90 minutes at 48,000 a second, two gigabytes.
const SOUND: u64 = 90 * 60 * 48_000;

/// No sample is louder than this, 60 dB above full scale: a damaged file may hold any number.
const LOUDEST: f32 = 1_000.0;

/// A sound that is being brought part by part.
struct Coming {
    key: u64,
    frames: usize,
    /// It has room for all of them and holds as many as have come: memory is not touched before.
    sound: Sound,
    /// The recordings it is made of, eight numbers each.
    zones: Vec<f64>,
}

pub(crate) struct Worklet {
    pub(crate) live: Live,
    input: Vec<u8>,
    sound: Vec<f32>,
    part: Vec<f32>,
    coming: Option<Coming>,
}

impl Worklet {
    pub(crate) fn new() -> Worklet {
        Worklet { live: Live::new(), input: Vec::new(), sound: vec![0.0; 2 * FRAMES], part: Vec::new(), coming: None }
    }

    /// Room for a plan; `None` when there is not so much memory.
    pub(crate) fn input(&mut self, bytes: usize) -> Option<&mut [u8]> {
        if let Some(more) = bytes.checked_sub(self.input.len()) {
            self.input.try_reserve_exact(more).ok()?;
            self.input.resize(bytes, 0);
        }
        self.input.get_mut(..bytes)
    }

    pub(crate) fn load(&mut self, bytes: usize) -> i32 {
        let Some(Ok(plan)) = self.input.get(..bytes).map(Plan::from_bytes) else { return -1 };
        match self.live.replace(plan, &create_instrument) {
            Ok(()) => 0,
            Err(_) => -2,
        }
    }

    /// Gets ready for a sound of so many samples; false when there is no room for it. One that is still
    /// coming is dropped.
    pub(crate) fn begin(&mut self, key: u64, frames: usize) -> bool {
        self.coming = None;
        if self.live.sound_frames().saturating_add(frames as u64) > SOUND {
            return false;
        }
        let mut sound = Sound::default();
        if sound.left.try_reserve_exact(frames).is_err() || sound.right.try_reserve_exact(frames).is_err() {
            return false;
        }
        self.coming = Some(Coming { key, frames, sound, zones: Vec::new() });
        true
    }

    /// Room for what the recordings are that the coming sound is made of; `None` when none is coming, or they
    /// are too many.
    pub(crate) fn zones(&mut self, count: usize) -> Option<&mut [f64]> {
        let coming = self.coming.as_mut().filter(|_| count <= ZONES)?;
        coming.zones.clear();
        coming.zones.resize(NUMBERS * count, 0.0);
        Some(&mut coming.zones)
    }

    /// Room for a part of a sound, all of the left and then all of the right; `None` when it is too long.
    pub(crate) fn part(&mut self, frames: usize) -> Option<&mut [f32]> {
        if frames > PART {
            return None;
        }
        if self.part.len() < 2 * frames {
            self.part.resize(2 * frames, 0.0);
        }
        self.part.get_mut(..2 * frames)
    }

    /// Takes the part written to its room. False, and nothing is taken, when it is not the next one of the
    /// sound that is coming, or goes beyond its end.
    pub(crate) fn write(&mut self, at: usize, frames: usize) -> bool {
        let Some(coming) = &mut self.coming else { return false };
        let ready = coming.sound.left.len();
        if at != ready || frames > coming.frames - ready {
            return false;
        }
        let Some((left, right)) = self.part.get(..2 * frames).map(|part| part.split_at(frames)) else { return false };
        // What is no number would never leave a filter again, and two of the largest ones make one.
        let good = |sample: &f32| if sample.is_nan() { 0.0 } else { sample.clamp(-LOUDEST, LOUDEST) };
        coming.sound.left.extend(left.iter().map(good));
        coming.sound.right.extend(right.iter().map(good));
        true
    }

    /// Gives the player the sound that was brought. False when it is not all there, or one of its recordings
    /// does not lie in it; it is dropped then.
    pub(crate) fn end(&mut self) -> bool {
        let Some(Coming { key, sound, zones, .. }) = self.coming.take().filter(|coming| coming.sound.left.len() == coming.frames) else {
            return false;
        };
        let zones = zones.as_chunks::<NUMBERS>().0.iter().map(zone).collect();
        let Some(sound) = sound.with_zones(zones, 1, 1) else { return false };
        self.live.set_sound(key, Some(Arc::new(sound)));
        true
    }

    pub(crate) fn forget(&mut self, key: u64) {
        self.coming = self.coming.take().filter(|coming| coming.key != key);
        self.live.set_sound(key, None);
    }

    /// All of the left, then all of the right.
    pub(crate) fn process(&mut self, frames: usize) -> &[f32] {
        let frames = frames.min(FRAMES);
        let (left, right) = self.sound.split_at_mut(frames);
        self.live.process(left, &mut right[..frames]);
        &self.sound
    }
}

/// A recording as the numbers that [`Worklet::zones`] has room for.
fn zone([root, velocity, start, end, from, to, gain, pitch]: &[f64; NUMBERS]) -> Zone {
    Zone {
        root: *root as f32,
        velocity: *velocity as f32,
        start: *start as u32,
        end: *end as u32,
        again: (*to > 0.0).then_some((*from as u32, *to as u32)),
        gain: *gain as f32,
        pitch: (*pitch >= 0.0).then_some(*pitch as u8),
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use kition_media_music::mixer::{Graph, Strip};
    use kition_media_music::{Click, Part, PartNote, Renderer, Score, Take};

    fn plan() -> Plan {
        let notes = (0..20).map(|n| PartNote { key: n, start: n * 6_000, end: n * 6_000 + 4_000, pitch: 48.0 + n as f32, velocity: 0.7 }).collect();
        let part = Part { strip: 1, instrument: "subtractive".into(), notes, ..Part::default() };
        let score = Score { sample_rate: 48_000, length: 120_000, parts: vec![part], mix: Graph { strips: vec![Strip::default(); 2], master: 0 } };
        Plan { score, keys: vec![7, 8], clicks: vec![Click { at: 1_000, strong: true }] }
    }

    fn load(worklet: &mut Worklet, bytes: &[u8]) -> i32 {
        worklet.input(bytes.len()).unwrap().copy_from_slice(bytes);
        worklet.load(bytes.len())
    }

    #[test]
    fn a_plan_written_to_its_memory_is_played() {
        let mut worklet = Worklet::new();
        assert!(worklet.process(128).iter().all(|sample| *sample == 0.0));
        worklet.live.play(true);
        assert_eq!(load(&mut worklet, &plan().to_bytes()), 0);
        let mut renderer = Renderer::new(&plan().score, &create_instrument).unwrap();
        for block in 0..400 {
            let frames = [128, 1_024, 1][block % 3];
            let (mut left, mut right) = (vec![0.0; frames], vec![0.0; frames]);
            renderer.process(&mut left, &mut right);
            let sound = worklet.process(frames);
            assert!(sound[..frames] == left && sound[frames..2 * frames] == right, "block {block}");
        }
        assert_eq!(worklet.live.position(), renderer.position());
        assert_eq!(worklet.live.strips(), 2);
        assert!(worklet.live.take_peaks()[1][0] > 0.01);
    }

    #[test]
    fn what_is_refused_leaves_the_old_plan() {
        let mut worklet = Worklet::new();
        assert_eq!(load(&mut worklet, b"nothing"), -1);
        assert_eq!(load(&mut worklet, &plan().to_bytes()), 0);
        worklet.live.play(true);
        let bytes = plan().to_bytes();
        assert_eq!(load(&mut worklet, &bytes[..bytes.len() - 1]), -1);
        assert_eq!(worklet.load(usize::MAX), -1);
        let mut other = plan();
        other.score.parts[0].instrument = "organ".into();
        assert_eq!(load(&mut worklet, &other.to_bytes()), -2);
        assert!((0..100).any(|_| worklet.process(128)[..128].iter().any(|sample| sample.abs() > 0.01)));
        assert!(worklet.input(usize::MAX / 2 + 1).is_none(), "no room is no crash");
    }

    fn write(worklet: &mut Worklet, at: usize, left: &[f32], right: &[f32]) -> bool {
        worklet.part(left.len()).unwrap().copy_from_slice(&[left, right].concat());
        worklet.write(at, left.len())
    }

    #[test]
    fn a_sound_brought_in_parts_is_played_once_it_is_all_there() {
        let sides = [0.0f32, 0.5].map(|more| (0..1_000).map(|n| (n % 97) as f32 / 200.0 + more).collect::<Vec<f32>>());
        let takes = vec![Take { key: 1, sound: (5 << 32) | 9, start: 0, end: 9_000, from: 0 }];
        let mut plan = plan();
        plan.score.parts = vec![Part { strip: 1, takes, ..Part::default() }];
        let mut worklet = Worklet::new();
        assert_eq!(load(&mut worklet, &plan.to_bytes()), 0);
        assert!(!write(&mut worklet, 0, &[1.0], &[1.0]) && !worklet.end(), "none has begun");
        assert!(worklet.begin((5 << 32) | 9, 1_000));
        for at in [0, 300, 600] {
            let part = at..(at + 300).min(1_000);
            assert!(write(&mut worklet, at, &sides[0][part.clone()], &sides[1][part.clone()]));
            assert!(!write(&mut worklet, at, &sides[0][part.clone()], &sides[1][part]), "each comes once");
        }
        assert!(!write(&mut worklet, 950, &[0.0; 50], &[0.0; 50]) && !write(&mut worklet, 900, &[0.0; 101], &[0.0; 101]));
        worklet.live.play(true);
        assert!(worklet.process(128).iter().all(|sample| *sample == 0.0));
        worklet.live.seek(0);
        assert!(write(&mut worklet, 900, &sides[0][900..], &sides[1][900..]) && worklet.end() && !worklet.end());
        let sound = worklet.process(1_100);
        assert!(sound[..1_000] == sides[0] && sound[1_100..2_100] == sides[1] && sound[1_000..1_100] == [0.0; 100]);
        // One that is not whole is not heard, and the one before stays.
        assert!(worklet.begin((5 << 32) | 9, 1_000) && write(&mut worklet, 0, &[9.0], &[9.0]) && !worklet.end());
        worklet.live.seek(0);
        worklet.process(512);
        assert!(worklet.process(100)[..100] == sides[0][512..612]);
        worklet.forget((5 << 32) | 9);
        worklet.process(1_024);
        assert_eq!(worklet.live.sound_frames(), 0);
    }

    #[test]
    fn a_sound_made_of_recordings_plays_the_one_for_a_note() {
        let mut plan = plan();
        let notes = [(1, 60.0, 0), (2, 72.0, 2_000)].map(|(key, pitch, start)| PartNote { key, start, end: start + 2_000, pitch, velocity: 1.0 });
        plan.score.parts = vec![Part { strip: 1, instrument: "piano".into(), sound: Some(3), notes: notes.to_vec(), ..Part::default() }];
        let mut worklet = Worklet::new();
        assert_eq!(load(&mut worklet, &plan.to_bytes()), 0);
        assert!(worklet.zones(1).is_none(), "of no sound");
        let bring = |worklet: &mut Worklet, zones: &[[f64; NUMBERS]]| {
            let left: Vec<f32> = (0..4_000).map(|n| if n < 2_000 { 0.1 } else { 0.4 }).collect();
            assert!(worklet.begin(3, 4_000));
            worklet.zones(zones.len()).unwrap().copy_from_slice(zones.as_flattened());
            write(worklet, 0, &left, &left) && worklet.end()
        };
        let zones = [[60.0, 1.0, 0.0, 1_900.0, 0.0, 0.0, 1.0, -1.0], [72.0, 1.0, 2_000.0, 4_000.0, 2_500.0, 3_500.0, 1.0, -1.0]];
        let mut outside = zones;
        outside[1][3] = 4_001.0;
        assert!(!bring(&mut worklet, &outside), "it goes beyond the sound");
        assert!(bring(&mut worklet, &zones));
        worklet.live.play(true);
        let mut level = |frames: usize| worklet.process(frames)[frames / 2];
        let (first, second) = (level(1_800), {
            level(1_000);
            level(1_000)
        });
        assert!(first > 0.05 && second > 3.0 * first, "{first} {second}");
        assert!(worklet.begin(4, 1) && worklet.zones(ZONES + 1).is_none());
    }

    /// Two takes of a sound of the largest numbers at once, and what is played still has numbers.
    #[test]
    fn no_sound_is_too_loud_to_be_a_number() {
        let mut worklet = Worklet::new();
        let takes = [1, 2].map(|key| Take { key, sound: 1, start: 0, end: 128, from: 0 });
        let mut plan = plan();
        plan.score.parts = vec![Part { strip: 1, takes: takes.to_vec(), ..Part::default() }];
        assert_eq!(load(&mut worklet, &plan.to_bytes()), 0);
        let mut left = [f32::MAX; 128];
        (left[1], left[2], left[3]) = (f32::NAN, f32::INFINITY, 0.5);
        assert!(worklet.begin(1, 128) && write(&mut worklet, 0, &left, &[f32::MIN; 128]) && worklet.end());
        worklet.live.play(true);
        let sound = worklet.process(128);
        assert_eq!(sound[..4], [2_000.0, 0.0, 2_000.0, 1.0]);
        assert_eq!(sound[128..256], [-2_000.0; 128]);
    }

    #[test]
    fn there_is_a_limit_to_the_sound_it_keeps() {
        let mut worklet = Worklet::new();
        assert!(!worklet.begin(1, SOUND as usize + 1) && !worklet.begin(1, usize::MAX));
        assert!(worklet.begin(1, 1_000) && write(&mut worklet, 0, &[0.0; 1_000], &[0.0; 1_000]) && worklet.end());
        assert!(!worklet.begin(2, SOUND as usize - 999), "of all together");
        worklet.forget(1);
        assert!(worklet.begin(2, 10));
        worklet.forget(2);
        assert!(!write(&mut worklet, 0, &[0.0], &[0.0]), "one that is coming is forgotten too");
        assert!(worklet.part(PART + 1).is_none() && worklet.part(usize::MAX).is_none());
    }
}
