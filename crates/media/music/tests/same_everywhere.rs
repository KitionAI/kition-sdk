//! The same to the bit on every platform: each compares its own result with the one written here.
//! CI runs it natively and in WebAssembly (`wasm-pack test --node crates/media/music --test same_everywhere`).

mod common;

use kition_media_audio_dsp::math;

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
