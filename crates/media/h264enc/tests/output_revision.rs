//! What the encoder says of itself in the stream, and that its number goes up when its output changes.

use kition_media_h264enc::{Encoder, EncoderConfig, OUTPUT_REVISION, Preset, Profile, RateControl, YuvFrame};

const W: usize = 96;
const H: usize = 64;

/// The FNV-1a hashes of what [`streams`] are written as at a revision, on Linux, where CI runs. A
/// revision's file is an expected result: it is never changed, other output is another revision.
fn written_at(revision: u32) -> Vec<u64> {
    let file = format!("{}/tests/expected/output-revision-{revision}.txt", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&file).unwrap_or_else(|error| panic!("{file}, the hashes at revision {revision}: {error}"));
    text.lines().map(|line| line.parse().unwrap()).collect()
}

/// Picture `t`, in whole numbers only: a moving slope, noise and a hard-edged moving square, and
/// another scene from picture 8 on.
fn picture(t: usize) -> [Vec<u8>; 3] {
    let noise = |x: usize, y: usize| {
        let mixed = x.wrapping_mul(7919) ^ y.wrapping_mul(104_729) ^ t.wrapping_mul(1_000_003);
        (mixed.wrapping_mul(2_654_435_761) >> 7) & 15
    };
    let luma = |x: usize, y: usize| {
        let square = (20 + 3 * t..44 + 3 * t).contains(&x) && (16 + t..40 + t).contains(&y);
        let value = if square { 220 } else { 40 + x + y + 2 * t + noise(x, y) };
        (if t < 8 { value } else { 255 - value.min(255) }) as u8
    };
    let y = (0..W * H).map(|i| luma(i % W, i / W)).collect();
    let u = (0..W * H / 4).map(|i| (110 + i % (W / 2) / 4 + t) as u8).collect();
    let v = (0..W * H / 4).map(|i| (140 - i / (W / 2) / 4) as u8).collect();
    [y, u, v]
}

fn stream(profile: Profile, preset: Preset, bframes: u8, rate: RateControl) -> Vec<u8> {
    let mut cfg = EncoderConfig::new(W as u32, H as u32, 30, 1);
    (cfg.profile, cfg.preset, cfg.bframes, cfg.rate) = (profile, preset, bframes, rate);
    (cfg.threads, cfg.slices) = (1, 1);
    let mut encoder = Encoder::new(cfg).unwrap();
    let mut packets = Vec::new();
    for t in 0..12 {
        let [y, u, v] = picture(t);
        packets.extend(encoder.encode(&YuvFrame { y: &y, u: &u, v: &v, y_stride: W, uv_stride: W / 2 }, t as i64).unwrap());
    }
    packets.extend(encoder.flush());
    assert_eq!(packets.len(), 12);
    packets.into_iter().flat_map(|packet| packet.data).collect()
}

/// One stream of each entropy coder, prediction structure and mode decision.
fn streams() -> [Vec<u8>; 3] {
    [
        stream(Profile::Baseline, Preset::Speed, 0, RateControl::Qp(28)),
        stream(Profile::Main, Preset::Balanced, 1, RateControl::Qp(24)),
        stream(Profile::High, Preset::Quality, 2, RateControl::Crf(23.0)),
    ]
}

fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3))
}

#[test]
fn a_stream_names_the_encoder_and_its_revision_never_the_packages_version() {
    let name = format!("kition-media-h264enc {OUTPUT_REVISION} - Kition H.264 encoder");
    let version = env!("CARGO_PKG_VERSION").as_bytes();
    for stream in streams() {
        assert_eq!(stream.windows(name.len()).filter(|part| *part == name.as_bytes()).count(), 1);
        assert!(!stream.windows(version.len()).any(|part| part == version));
    }
}

#[test]
fn the_revision_goes_up_when_the_output_changes() {
    let revisions: Vec<Vec<u64>> = (1..=OUTPUT_REVISION).map(written_at).collect();
    let written: Vec<u64> = streams().iter().map(|stream| fnv1a(stream)).collect();
    assert_eq!(
        Some(&written),
        revisions.last(),
        "the encoder writes other bytes than at revision {OUTPUT_REVISION} for the same pictures: raise OUTPUT_REVISION by one and \
         write the left side to that revision's file, a new one; the file of an earlier revision stays as it is"
    );
    for (i, hashes) in revisions.iter().enumerate() {
        assert!(!revisions[..i].contains(hashes), "revision {} writes what an earlier one wrote", i + 1);
    }
}
