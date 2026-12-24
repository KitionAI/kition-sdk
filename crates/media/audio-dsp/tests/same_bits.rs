//! The effects a kit has made songs and films with sound the same to the bit whatever is added to them:
//! each goes through the settings it had, and past their ends, and is compared with the number written
//! here. `crates/media/music/tests/same_everywhere.rs` does it for the effects of music.

use kition_media_audio_dsp::biquad::{Coeffs, FilterType};
use kition_media_audio_dsp::create_effect;

/// FNV-1a.
fn digest(bytes: impl IntoIterator<Item = u8>) -> u64 {
    bytes.into_iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3))
}

/// A setting, and the least and the most of it.
type Setting = (&'static str, f32, f32);

const ON: (f32, f32) = (0.0, 1.0);

const EFFECTS: [(&str, &[Setting], u64); 4] = [
    (
        "dynamicsRack",
        &[
            ("gateOn", ON.0, ON.1),
            ("gateThreshold", -80.0, 0.0),
            ("gateAttack", 0.1, 100.0),
            ("gateRelease", 1.0, 3000.0),
            ("gateHold", 0.0, 1000.0),
            ("compOn", ON.0, ON.1),
            ("compThreshold", -60.0, 0.0),
            ("compRatio", 1.0, 30.0),
            ("compAttack", 0.1, 300.0),
            ("compRelease", 1.0, 3000.0),
            ("compAuto", ON.0, ON.1),
            ("compMakeup", 0.0, 30.0),
            ("expOn", ON.0, ON.1),
            ("expThreshold", -80.0, 0.0),
            ("expRatio", 1.0, 30.0),
            ("limOn", ON.0, ON.1),
            ("limThreshold", -30.0, 0.0),
            ("limRelease", 1.0, 1000.0),
            ("softClip", ON.0, ON.1),
            ("output", -30.0, 30.0),
        ],
        0x3256_c1a4_eb58_15c4,
    ),
    (
        "channelMixer",
        &[
            ("lFromL", -100.0, 100.0),
            ("lFromR", -100.0, 100.0),
            ("rFromL", -100.0, 100.0),
            ("rFromR", -100.0, 100.0),
            ("invertL", ON.0, ON.1),
            ("invertR", ON.0, ON.1),
        ],
        0xc1ee_658a_96e4_5726,
    ),
    (
        "flanger",
        &[
            ("initialDelay", 0.1, 20.0),
            ("finalDelay", 0.1, 20.0),
            ("stereoPhasing", 0.0, 180.0),
            ("feedback", -100.0, 100.0),
            ("rate", 0.01, 10.0),
            ("inverted", ON.0, ON.1),
            ("special", ON.0, ON.1),
            ("sinusoidal", ON.0, ON.1),
            ("mix", 0.0, 100.0),
        ],
        0x5991_3d26_2fb2_821d,
    ),
    (
        "surroundReverb",
        &[
            ("centerInput", 0.0, 100.0),
            ("roomSize", 0.0, 100.0),
            ("decay", 0.1, 20.0),
            ("predelay", 0.0, 200.0),
            ("damping", 0.0, 100.0),
            ("early", 0.0, 100.0),
            ("lowCut", 20.0, 1000.0),
            ("highCut", 1000.0, 20000.0),
            ("width", 0.0, 100.0),
            ("dry", 0.0, 100.0),
            ("wet", 0.0, 100.0),
        ],
        0xe332_9fc2_4ae2_69ac,
    ),
];

#[test]
fn effects_at_the_settings_they_had() {
    let digests = EFFECTS.map(|(id, settings, _)| {
        let mut chance = 1u64;
        let mut out = Vec::new();
        for rate in [48_000.0, 44_100.0] {
            let mut effect = create_effect(id, rate, 2).unwrap();
            for block in 0..2_000usize {
                // Each setting on a way of its own, a tenth past both ends, and now and then all stand still.
                for (at, (name, least, most)) in settings.iter().enumerate().filter(|_| block % 200 < 100) {
                    let through = (block * (at + 1) * 7 % 1_999) as f32 / 1_999.0 * 1.2 - 0.1;
                    assert!(effect.set_param(name, least + (most - least) * through), "{id}.{name}");
                }
                if block == 1_500 {
                    effect.reset();
                }
                let mut sound = [[0.0f32; 64]; 2];
                for i in 0..64 {
                    let n = block * 64 + i;
                    chance = chance.wrapping_mul(0x5851_F42D_4C95_7F2D).wrapping_add(0x1405_7B7E_F767_814F);
                    let noise = (chance >> 40) as f32 / (1u32 << 24) as f32 - 0.5;
                    let saw = (n * 110 % 48_000) as f32 / 48_000.0 - 0.5;
                    let swell = (n % 24_000) as f32 / 24_000.0;
                    sound[0][i] = (saw + noise * 0.2) * swell;
                    sound[1][i] = (saw * 0.6 - noise * 0.3) * swell;
                }
                let [left, right] = &mut sound;
                effect.process(&mut [&mut left[..], &mut right[..]]);
                out.extend(sound.into_iter().flatten());
            }
        }
        assert!(out.iter().all(|sample| sample.is_finite()) && out.iter().any(|sample| sample.abs() > 0.01), "{id}");
        (id, digest(out.into_iter().flat_map(|sample| sample.to_bits().to_le_bytes())))
    });
    assert_eq!(digests, EFFECTS.map(|(id, _, digest)| (id, digest)), "{digests:#x?}");
}

#[test]
fn filters_from_a_q() {
    let kinds = FilterType::ALL.into_iter().chain([FilterType::AllPass, FilterType::Cut]);
    let settings = kinds.flat_map(|kind| {
        [44_100.0, 48_000.0].into_iter().flat_map(move |rate| {
            // Q ends at 0.001, below which nobody has had another.
            [0.0, 1e-5, 0.001, 0.05, std::f64::consts::FRAC_1_SQRT_2, 3.0, 40.0].into_iter().flat_map(move |q| {
                [0.5, 20.0, 440.0, 4_000.0, 20_000.0, 30_000.0]
                    .into_iter()
                    .flat_map(move |hertz| [-24.0, 0.0, 6.0, 24.0].map(|gain| Coeffs::design(kind, rate, hertz, q, gain)))
            })
        })
    });
    let digest = digest(settings.flat_map(|c| [c.b0, c.b1, c.b2, c.a1, c.a2]).flat_map(|v| v.to_bits().to_le_bytes()));
    assert_eq!(digest, FILTERS, "{digest:#x}");
}

const FILTERS: u64 = 0xd1dc_9a45_e5ce_db95;
