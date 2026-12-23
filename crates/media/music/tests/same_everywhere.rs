//! The same to the bit on every platform: each compares its own result with the one written here.
//! CI runs it natively and in WebAssembly (`wasm-pack test --node crates/media/music --test same_everywhere`).

mod common;

use kition_media_audio_dsp::{create_effect, effects::effect_info, math};

#[cfg(target_arch = "wasm32")]
use wasm_bindgen_test::wasm_bindgen_test as test;

/// FNV-1a over the bits of the samples.
fn digest(samples: impl IntoIterator<Item = f32>) -> u64 {
    samples
        .into_iter()
        .flat_map(|sample| sample.to_bits().to_le_bytes())
        .fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3))
}

#[test]
fn the_functions_of_sound() {
    let over = |from: f32, to: f32, function: fn(f32) -> f32| digest((0..100_000).map(|n| function(from + (to - from) * n as f32 / 100_000.0)));
    let digests = [
        ("sin", over(-50.0, 50.0, math::sin)),
        ("cos", over(-50.0, 50.0, math::cos)),
        ("tan", over(-1.5, 1.5, math::tan)),
        ("tanh", over(-6.0, 6.0, math::tanh)),
        ("exp", over(-30.0, 10.0, math::exp)),
        ("exp2", over(-20.0, 20.0, math::exp2)),
        ("ln", over(1e-6, 100.0, math::ln)),
        ("log2", over(1e-6, 100.0, math::log2)),
        ("log10", over(1e-6, 100.0, math::log10)),
        ("pow", over(-96.0, 24.0, math::db_to_gain)),
        ("pitch", over(0.0, 127.0, math::pitch_to_hertz)),
    ];
    assert_eq!(digests, FUNCTIONS, "{digests:#x?}");
}

#[test]
fn a_score_through_a_mix() {
    let [left, right] = common::export(&common::score(), 4_096);
    let sound = digest(left.into_iter().chain(right));
    assert_eq!(sound, SCORE, "{sound:#x}");
}

/// Each effect a song may have, its parameters going through their ranges.
#[test]
fn the_effects_of_music() {
    let digests = EFFECTS.map(|(kind, _)| {
        let mut effect = create_effect(kind, 48_000.0, 2).unwrap();
        let params = effect_info(kind).unwrap().params;
        let mut chance = 1u64;
        let mut out = Vec::new();
        for block in 0..1_500usize {
            for (at, param) in params.iter().enumerate() {
                let through = (block * (at + 1) * 7 % 1_500) as f32 / 1_500.0;
                effect.set_param(param.id, param.min + (param.max - param.min) * through);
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
        assert!(out.iter().all(|sample| sample.is_finite()) && out.iter().any(|sample| sample.abs() > 0.01), "{kind}");
        (kind, digest(out))
    });
    assert_eq!(digests, EFFECTS, "{digests:#x?}");
}

/// Each instrument with each of its presets, played over its pitches while its first parameters move.
#[test]
fn the_instruments_of_music() {
    use kition_media_music::synth::{GRID, Note, create_instrument, instrument_info};
    let digests = INSTRUMENTS.map(|(id, _)| {
        let info = instrument_info(id).unwrap();
        let pitches: Vec<u8> = (0..=127).filter(|pitch| info.pitches.contains(*pitch)).collect();
        let mut out = Vec::new();
        for preset in info.presets {
            let mut instrument = create_instrument(id, 48_000.0).unwrap();
            for (param, value) in preset.params {
                assert!(instrument.set_param(param, *value));
            }
            for step in 0..300usize {
                if step % 12 == 0 {
                    let key = (step / 12) as u64;
                    instrument.note_off(key.wrapping_sub(3));
                    instrument.note_on(Note { key, pitch: f32::from(pitches[step * 7 % pitches.len()]), velocity: 0.3 + 0.1 * (step % 7) as f32 });
                }
                if step > 200 {
                    let param = &info.params[step % info.params.len()];
                    instrument.set_param(param.id, param.min + (param.max - param.min) * (step - 200) as f32 / 100.0);
                }
                let mut sound = [[0.0f32; GRID]; 2];
                let [left, right] = &mut sound;
                instrument.render((step * GRID) as u64, left, right);
                out.extend(sound.into_iter().flatten());
            }
        }
        assert!(out.iter().all(|sample| sample.is_finite()) && out.iter().any(|sample| sample.abs() > 0.01), "{id}");
        (id, digest(out))
    });
    assert_eq!(digests, INSTRUMENTS, "{digests:#x?}");
}

/// A recording at another sample rate, and played by a sampler over its pitches, up to three octaves away.
#[test]
fn recordings_and_the_sampler() {
    use kition_media_music::synth::{GRID, Note, Sound, create_instrument, instrument_info};
    let mut chance = 1u64;
    let mut saw = |n: usize| {
        chance = chance.wrapping_mul(0x5851_F42D_4C95_7F2D).wrapping_add(0x1405_7B7E_F767_814F);
        ((n * 131 % 44_100) as f32 / 44_100.0 - 0.5) + ((chance >> 40) as f32 / (1u32 << 24) as f32 - 0.5) * 0.2
    };
    let recorded: Vec<f32> = (0..40_000).map(&mut saw).collect();
    let converted = [48_000, 22_050, 47_999].map(|to| {
        let sound = Sound::of(&recorded, 2, 44_100, to).unwrap();
        (sound.left.iter().chain(&sound.right).copied().collect::<Vec<f32>>(), sound)
    });
    let conversions = converted.each_ref().map(|(samples, _)| digest(samples.iter().copied()));
    let sound = std::sync::Arc::new(converted[0].1.clone());
    let info = instrument_info("sampler").unwrap();
    let mut out = Vec::new();
    for preset in info.presets {
        let mut instrument = create_instrument("sampler", 48_000.0).unwrap();
        instrument.set_sound(Some(sound.clone()));
        for (param, value) in preset.params {
            assert!(instrument.set_param(param, *value));
        }
        for step in 0..300usize {
            if step % 12 == 0 {
                let key = (step / 12) as u64;
                instrument.note_off(key.wrapping_sub(3));
                instrument.note_on(Note { key, pitch: 24.0 + (step * 7 % 73) as f32, velocity: 0.3 + 0.1 * (step % 7) as f32 });
            }
            if step > 200 {
                let param = &info.params[step % info.params.len()];
                instrument.set_param(param.id, param.min + (param.max - param.min) * (step - 200) as f32 / 100.0);
            }
            let mut sound = [[0.0f32; GRID]; 2];
            let [left, right] = &mut sound;
            instrument.render((step * GRID) as u64, left, right);
            out.extend(sound.into_iter().flatten());
        }
    }
    assert!(out.iter().all(|sample| sample.is_finite()) && out.iter().any(|sample| sample.abs() > 0.01));
    let sampler = digest(out);
    assert_eq!((conversions, sampler), RECORDINGS, "{conversions:#x?} {sampler:#x}");
}

const RECORDINGS: ([u64; 3], u64) = ([0xf166_4263_fa0e_4a9e, 0xf598_2aeb_f909_7865, 0xfb93_c13e_7e08_9fcc], 0xb816_9e40_3f1c_13c3);
const INSTRUMENTS: [(&str, u64); 4] = [
    ("drums", 0x73e2_4fdd_fb9f_f584),
    ("bass", 0xc4c6_6e30_389b_551d),
    ("subtractive", 0x01d6_f384_1e55_2591),
    ("electricPiano", 0x3e27_94a6_de43_73fd),
];
const EFFECTS: [(&str, u64); 11] = [
    ("simpleEq", 0xfed2_1da6_05b5_97e1),
    ("parametricEq", 0x1a1e_c6c4_889d_eb6f),
    ("compressor", 0xe3d2_c7ab_2ddf_40ac),
    ("gate", 0x336e_1f5f_6e28_0f5f),
    ("limiter", 0xe340_ed29_0784_0327),
    ("delay", 0x315e_b6f4_d7dd_e67a),
    ("reverb", 0xee67_b856_d38b_d5b0),
    ("chorusFlanger", 0x8293_c1ec_97a5_f647),
    ("phaser", 0x720e_c0ef_978e_e036),
    ("distortion", 0xcd55_6f2a_2d5b_69f4),
    ("stereoWidth", 0xd22c_b2d4_77a8_b549),
];
const FUNCTIONS: [(&str, u64); 11] = [
    ("sin", 0xd394_3afe_c524_d30f),
    ("cos", 0xf3b4_427b_3ab9_6bf6),
    ("tan", 0x14a0_bb63_2243_31fd),
    ("tanh", 0xba14_e570_7897_4534),
    ("exp", 0x7b97_c729_dd05_09e4),
    ("exp2", 0xaaf5_6eaf_9688_ac0c),
    ("ln", 0xee81_863b_7955_c8ef),
    ("log2", 0x30cd_12b5_047a_22c5),
    ("log10", 0x26a5_a151_098f_ce13),
    ("pow", 0x5293_ba93_bf81_d9a1),
    ("pitch", 0x8d79_8fd5_1686_b00b),
];
const SCORE: u64 = 0xc33e_eef6_8eee_a02d;
