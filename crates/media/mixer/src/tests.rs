#![allow(clippy::unwrap_used)]

use super::*;

/// One sample of 1 on both sides at `at`.
struct Click {
    at: u64,
}
impl Source for Click {
    fn render(&mut self, start: u64, left: &mut [f32], right: &mut [f32]) {
        if let Some(i) = self.at.checked_sub(start).filter(|i| *i < left.len() as u64) {
            left[i as usize] += 1.0;
            right[i as usize] += 1.0;
        }
    }
    fn seek(&mut self, _: u64) {}
}

/// Noise that depends only on the sample's number.
struct Noise(u64);
impl Source for Noise {
    fn render(&mut self, start: u64, left: &mut [f32], right: &mut [f32]) {
        for (i, (left, right)) in left.iter_mut().zip(right).enumerate() {
            let bits = (start + i as u64 + self.0).wrapping_mul(0x9E37_79B9_7F4A_7C15);
            *left += (bits >> 40) as f32 / (1u32 << 24) as f32 - 0.5;
            *right += (bits >> 32 & 0xFF_FFFF) as f32 / (1u32 << 24) as f32 - 0.5;
        }
    }
    fn seek(&mut self, _: u64) {}
}

fn click(at: u64) -> Option<Box<dyn Source>> {
    Some(Box::new(Click { at }))
}

fn render(mixer: &mut Mixer, frames: usize, cut: usize) -> [Vec<f32>; 2] {
    let (mut left, mut right) = (vec![0.0; frames], vec![0.0; frames]);
    for (left, right) in left.chunks_mut(cut).zip(right.chunks_mut(cut)) {
        mixer.process(left, right);
    }
    [left, right]
}

/// An insert that is all effect.
fn insert(effect: &str, params: &[(&str, f32)]) -> Insert {
    Insert {
        effect: effect.into(),
        params: params.iter().map(|(id, value)| ((*id).to_owned(), Lane::fixed(*value))).collect(),
        enabled: true,
        mix: Lane::fixed(1.0),
    }
}

fn late_effect() -> (String, usize) {
    kition_media_audio_dsp::effects()
        .iter()
        .find_map(|info| {
            create_effect(info.id, 48_000.0, 2).filter(|effect| effect.latency() > 0).map(|effect| (info.id.to_owned(), effect.latency()))
        })
        .unwrap()
}

fn close(a: f32, b: f32) -> bool {
    (a - b).abs() < 1e-5
}

#[test]
fn levels_and_balance_are_what_they_say() {
    let strip = Strip { volume_db: Lane::fixed(-6.0), pan: Lane::fixed(0.5), ..Strip::default() };
    let graph = Graph { strips: vec![Strip::default(), strip], master: 0 };
    let mut mixer = Mixer::new(&graph, vec![None, click(10)], 48_000.0).unwrap();
    let [left, right] = render(&mut mixer, 64, 64);
    // −6 dB is 0.501187; half right leaves the left side √2 × cos(67.5°) = 0.541196.
    assert!(close(right[10], 0.501_187) && close(left[10], 0.501_187 * 0.541_196), "{} {}", left[10], right[10]);
    assert_eq!(mixer.take_peak(1), [right[10]; 2], "the meter is before the pan");
    assert_eq!(mixer.take_peak(1), [0.0; 2]);
    assert_eq!((balance(0.0), balance(-1.0), balance(1.0)), ((1.0, 1.0), (1.0, 0.0), (0.0, 1.0)));
    assert_eq!(fader(-96.0, 0.0), 0.0);
}

#[test]
fn sends_leave_before_or_after_the_fader() {
    let send = |pre_fader| Send { to: 2, level_db: Lane::fixed(0.0), pre_fader };
    for (pre_fader, muted, expected) in [(true, 1.0, 1.0), (false, 1.0, 0.0), (false, 0.0, 1.5)] {
        let strip =
            Strip { volume_db: Lane::fixed(-6.020_6), muted: Lane::fixed(muted), sends: vec![send(pre_fader), send(pre_fader)], ..Strip::default() };
        let graph = Graph { strips: vec![Strip::default(), strip, Strip { volume_db: Lane::fixed(-6.020_6), ..Strip::default() }], master: 0 };
        let mut mixer = Mixer::new(&graph, vec![None, click(0), None], 48_000.0).unwrap();
        // Muted, two sends of 1 at half: 1. Not muted, the strip's half and two halves at half: 1.
        let heard = render(&mut mixer, 8, 8)[0][0];
        let expected = if muted < 0.5 { 1.0 } else { expected };
        assert!(close(heard, expected), "{pre_fader} {muted}: {heard}");
    }
}

/// A strip with an effect that answers late meets one without at the same sample, also through a
/// submix, and the whole mix is that much late.
#[test]
fn late_strips_line_up() {
    let (effect, latency) = late_effect();
    // The effect's own sound is left out (mix 0), so what comes back is the click, late.
    let late = Strip { inserts: vec![Insert { mix: Lane::fixed(0.0), ..insert(&effect, &[]) }], output: Some(3), ..Strip::default() };
    let graph = Graph { strips: vec![Strip::default(), late, Strip::default(), Strip::default()], master: 0 };
    let mut mixer = Mixer::new(&graph, vec![None, click(5), click(5), None], 48_000.0).unwrap();
    assert_eq!(mixer.latency(), latency as u64);
    let [left, _] = render(&mut mixer, latency + 64, 37);
    let sounding: Vec<_> = left.iter().enumerate().filter(|(_, value)| **value != 0.0).collect();
    assert_eq!(sounding, [(latency + 5, &2.0)]);
}

/// The silence before an echo is that of the way with the longest delays, through sends too.
#[test]
fn an_echo_is_as_late_as_the_longest_way() {
    let delay = |time| insert("delay", &[("time", time)]);
    let strip = |inserts, output| Strip { inserts, output, ..Strip::default() };
    let sent = Strip { sends: vec![Send { to: 3, level_db: Lane::fixed(0.0), pre_fader: false }], ..strip(vec![delay(500.0)], None) };
    let strips = vec![strip(vec![], None), strip(vec![delay(1_500.0)], None), sent, strip(vec![delay(750.0), delay(500.0)], None)];
    let echo = |strips: Vec<Strip>| Mixer::new(&Graph { strips, master: 0 }, vec![], 48_000.0).unwrap().echo();
    assert_eq!(echo(strips.clone()), 48_000 * 7 / 4);
    let mut late = strips;
    late[0].inserts.push(delay(250.0));
    assert_eq!(echo(late), 48_000 * 2);
    assert_eq!(echo(vec![Strip::default(), strip(vec![insert("reverb", &[])], None)]), 0);
}

/// A lane acts on the sound at its own time, however late that sound comes out.
#[test]
fn a_lane_follows_the_sound_through_a_late_effect() {
    let (effect, latency) = late_effect();
    let step = Lane { value: 0.0, keys: vec![Key { at: 0, value: 0.0, curve: Curve::Hold }, Key { at: 100, value: 1.0, curve: Curve::Hold }] };
    let strip = Strip { inserts: vec![Insert { mix: Lane::fixed(0.0), ..insert(&effect, &[]) }], muted: step, ..Strip::default() };
    let graph = Graph { strips: vec![Strip::default(), strip], master: 0 };
    for (at, heard) in [(99, 1.0), (100, 0.0)] {
        let mut mixer = Mixer::new(&graph, vec![None, click(at)], 48_000.0).unwrap();
        assert_eq!(render(&mut mixer, latency + 200, 64)[0][latency + at as usize], heard, "a click at {at}");
    }
}

#[test]
fn a_mix_is_the_same_however_it_is_cut() {
    let moving = |from, to| Lane {
        value: 0.0,
        keys: vec![
            Key { at: 700, value: from, curve: Curve::Line },
            Key { at: 5000, value: to, curve: Curve::Bezier([0.4, 0.0, 0.2, 1.0]) },
            Key { at: 9000, value: from, curve: Curve::Line },
        ],
    };
    let (late, _) = late_effect();
    let effects = kition_media_audio_dsp::effects();
    let named = |id: &str| effects.iter().find(|info| info.id == id).map(|info| insert(info.id, &[]));
    let mut inserts: Vec<Insert> = ["delay", "chorus", "reverb", "compressor"].iter().filter_map(|id| named(id)).collect();
    assert!(!inserts.is_empty());
    inserts.push(Insert { mix: moving(0.2, 0.9), ..insert(&late, &[]) });
    let graph = Graph {
        strips: vec![
            Strip { inserts: vec![insert(&late, &[])], volume_db: Lane::fixed(-3.0), ..Strip::default() },
            Strip {
                inserts,
                volume_db: moving(-20.0, 0.0),
                pan: moving(-1.0, 1.0),
                sends: vec![Send { to: 3, level_db: moving(-30.0, 0.0), pre_fader: true }],
                ..Strip::default()
            },
            Strip { output: Some(3), ..Strip::default() },
            Strip {
                inserts: vec![insert("reverb", &[])].into_iter().filter(|i| effects.iter().any(|info| info.id == i.effect)).collect(),
                ..Strip::default()
            },
        ],
        master: 0,
    };
    let make = || Mixer::new(&graph, vec![None, Some(Box::new(Noise(1))), Some(Box::new(Noise(77))), None], 48_000.0).unwrap();
    let whole = render(&mut make(), 12_000, 12_000);
    assert!(whole[0].iter().any(|value| value.abs() > 0.01));
    for cut in [1, 7, 63, 64, 65, 128, 1000, 4096] {
        assert!(render(&mut make(), 12_000, cut) == whole, "in pieces of {cut}");
    }
    let mut again = make();
    render(&mut again, 3_333, 100);
    again.seek(0);
    assert!(render(&mut again, 12_000, 480) == whole, "from the start again");
}

#[test]
fn an_unknown_effect_is_refused() {
    let graph = Graph { strips: vec![Strip { inserts: vec![insert("no-such", &[])], ..Strip::default() }], master: 0 };
    assert_eq!(Mixer::new(&graph, vec![], 48_000.0).err(), Some(GraphError::UnknownEffect("no-such".into())));
}

/// A soloed submix sounds as it does in the whole mix: what is sent to it is heard through it, and
/// not beside it.
#[test]
fn a_soloed_submix_has_all_that_is_sent_to_it() {
    let send = |level: f32| vec![Send { to: 3, level_db: Lane::fixed(level), pre_fader: false }];
    let mut strips = vec![Strip::default(); 4];
    strips[1].output = Some(3);
    strips[2].sends = send(-20.0);
    let level = |strips: &[Strip]| {
        let sources = vec![None, click(10), click(10), None];
        render(&mut Mixer::new(&Graph { strips: strips.to_vec(), master: 0 }, sources, 48_000.0).unwrap(), 64, 64)[0][10]
    };
    assert!(close(level(&strips), 2.1));
    strips[3].solo = true;
    assert!(close(level(&strips), 1.1), "one that plays into it, and a tenth of the one that sends");
    strips[3].solo = false;
    strips[2].solo = true;
    assert!(close(level(&strips), 1.1), "one that sends, with what it sends");
}

/// A meter shows what is heard: a strip that solo leaves out has no level, though what it sends to the
/// soloed one is computed.
#[test]
fn a_strip_that_solo_leaves_out_has_no_level() {
    let sends = Strip { sends: vec![Send { to: 2, ..Send::default() }], ..Strip::default() };
    let mut graph = Graph { strips: vec![Strip::default(), sends, Strip::default(), Strip::default()], master: 0 };
    let peaks = |graph: &Graph| {
        let mut mixer = Mixer::new(graph, vec![None, click(10), None, click(10)], 48_000.0).unwrap();
        render(&mut mixer, 64, 64);
        [0, 1, 2, 3].map(|at| mixer.take_peak(at)[0])
    };
    assert_eq!(peaks(&graph), [3.0, 1.0, 1.0, 1.0]);
    graph.strips[2].solo = true;
    assert_eq!(peaks(&graph), [1.0, 0.0, 1.0, 0.0]);
}

/// The sound of each strip as it is told, by the numbers of its samples.
fn tapped(mixer: &mut Mixer, frames: usize, cut: usize) -> (Vec<[Vec<f32>; 2]>, [Vec<f32>; 2]) {
    let mut strips = vec![[Vec::new(), Vec::new()]; mixer.channels.len()];
    let (mut left, mut right) = (vec![0.0; frames], vec![0.0; frames]);
    for (left, right) in left.chunks_mut(cut).zip(right.chunks_mut(cut)) {
        mixer.process_tapped(left, right, &mut |strip, first, left, right| {
            assert_eq!(strips[strip][0].len() as u64, first, "strip {strip} without a gap");
            strips[strip][0].extend_from_slice(left);
            strips[strip][1].extend_from_slice(right);
        });
    }
    (strips, [left, right])
}

/// 1 is late and plays into 3, 2 sends to 3 and plays into the master, 4 plays half as loud to the left.
#[test]
fn each_strip_is_told_at_the_time_of_its_sound() {
    let (effect, latency) = late_effect();
    let late = Strip { inserts: vec![Insert { mix: Lane::fixed(0.0), ..insert(&effect, &[]) }], output: Some(3), ..Strip::default() };
    let sends = Strip { sends: vec![Send { to: 3, ..Send::default() }], ..Strip::default() };
    let left = Strip { volume_db: Lane::fixed(-6.0206), pan: Lane::fixed(-1.0), ..Strip::default() };
    let mut graph = Graph { strips: vec![Strip::default(), late, sends, Strip::default(), left], master: 0 };
    let make = |graph: &Graph| Mixer::new(graph, vec![None, click(5), click(70), None, click(70)], 48_000.0).unwrap();
    let clicks = |side: &[f32]| -> Vec<(usize, f32)> {
        side.iter().enumerate().filter(|(_, value)| **value != 0.0).map(|(at, value)| (at, (value * 1e3).round() / 1e3)).collect()
    };
    for cut in [1, 37, 64, 500] {
        let (strips, mix) = tapped(&mut make(&graph), latency + 128, cut);
        assert_eq!(
            strips.iter().map(|[left, _]| clicks(left)).collect::<Vec<_>>(),
            [vec![(5, 1.0), (70, 2.5)], vec![(5, 1.0)], vec![(70, 1.0)], vec![(5, 1.0), (70, 1.0)], vec![(70, 0.5)],]
        );
        assert_eq!(clicks(&strips[4][1]), []);
        assert!(mix[0][latency..] == strips[0][0] && mix[1][latency..] == strips[0][1], "the master's is the mix");
        assert!(mix == render(&mut make(&graph), latency + 128, 64), "telling changes nothing");
    }
    // Only what plays into its output is told.
    graph.strips[3].solo = true;
    let (strips, _) = tapped(&mut make(&graph), latency + 128, 64);
    assert_eq!(strips.iter().map(|[left, _]| clicks(left).len()).collect::<Vec<_>>(), [2, 1, 0, 2, 0]);
    assert!(strips[2][0].is_empty() && strips[4][0].is_empty());
}
