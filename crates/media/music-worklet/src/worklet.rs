//! A player and the memory it shares with the worklet.

use kition_media_music::{Live, Plan, synth};

/// The most samples in one call.
const FRAMES: usize = 8_192;

pub(crate) struct Worklet {
    pub(crate) live: Live,
    input: Vec<u8>,
    sound: Vec<f32>,
}

impl Worklet {
    pub(crate) fn new() -> Worklet {
        Worklet { live: Live::new(), input: Vec::new(), sound: vec![0.0; 2 * FRAMES] }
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
        match self.live.replace(plan, &synth::create_instrument) {
            Ok(()) => 0,
            Err(_) => -2,
        }
    }

    /// All of the left, then all of the right.
    pub(crate) fn process(&mut self, frames: usize) -> &[f32] {
        let frames = frames.min(FRAMES);
        let (left, right) = self.sound.split_at_mut(frames);
        self.live.process(left, &mut right[..frames]);
        &self.sound
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use kition_media_music::mixer::{Graph, Strip};
    use kition_media_music::{Click, Part, PartNote, Renderer, Score};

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
        let mut renderer = Renderer::new(&plan().score, &synth::create_instrument).unwrap();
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
}
