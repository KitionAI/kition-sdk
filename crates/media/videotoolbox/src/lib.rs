//! Thin macOS VideoToolbox bindings for decoding batches of AV1 samples from memory.
#![cfg(target_os = "macos")]

// SAFETY: CXX verifies the native signatures. The implementation copies compressed bytes
// into owned sample buffers and drains every callback before releasing its output slots.
#[allow(unsafe_code, reason = "CXX generates the FFI for the VideoToolbox bridge")]
#[cxx::bridge(namespace = "kition_media")]
mod ffi {
    struct Packet {
        offset: u64,
        size: u32,
        wanted: bool,
    }

    struct Planes {
        y: Vec<u8>,
        cb: Vec<u8>,
        cr: Vec<u8>,
    }

    extern "Rust" {
        fn plane_storage(width: u32, height: u32) -> Planes;
    }

    unsafe extern "C++" {
        include!("videotoolbox.h");

        type Decoder;
        fn open_av1(width: u32, height: u32, output_width: u32, output_height: u32, full_range: bool, config: &[u8]) -> UniquePtr<Decoder>;
        fn decode(self: Pin<&mut Decoder>, bytes: &[u8], packets: &[Packet], frames: &mut Vec<Planes>) -> bool;
    }
}

fn plane_storage(width: u32, height: u32) -> ffi::Planes {
    let len = width as usize * height as usize;
    ffi::Planes { y: vec![0; len], cb: vec![0; len / 4], cr: vec![0; len / 4] }
}

use kition_media_codecs::hw::FrameStreamInfo;
use kition_media_color::Range;
use kition_media_frame::{Chroma, PixelData, VideoFrame};
use kition_media_isobmff::{CodecConfig, TrackKind};
use kition_media_time::Tick;
use rayon::prelude::*;

/// Return the indices still needing software decode. A hardware batch is delivered only after
/// every requested output in it has arrived, so callbacks run once even on a midstream failure.
/// Returns `None` when the source needs a software decoder. Convert each unique
/// decoded frame once, even if multiple requests address the same sample.
pub fn scan<T: Clone>(
    bytes: &[u8],
    times: &[Tick],
    size: (u32, u32),
    convert: &(dyn Fn(&VideoFrame) -> T + Sync),
    each: &(dyn Fn(usize, T) + Sync),
) -> Option<Vec<usize>> {
    let file = kition_media_isobmff::open(bytes).ok()?;
    let track = file.tracks.iter().find(|t| t.kind == TrackKind::Video && !t.samples.is_empty() && !t.entries.is_empty() && t.timescale > 0)?;
    let entry = track.entries.first()?;
    let CodecConfig::Av1(config) = &entry.codec else { return None };
    let info = FrameStreamInfo::from_entry(entry)?.ok()?;
    let (w, h) = info.size;
    if info.profile != 0
        || info.bit_depth != 8
        || info.mono
        || info.subsampling != (1, 1)
        || track.display_rotation() != Some(0)
        || track.entries.len() != 1
        || w % 2 != 0
        || h % 2 != 0
        || size.0 == 0
        || size.1 == 0
        || size.0 > w / 2
        || size.1 > h / 2
    {
        return None;
    }
    let color = info.color?;
    let (ow, oh) = (size.0 * 2, size.1 * 2);
    let mut wanted: Vec<_> = times
        .iter()
        .enumerate()
        .map(|(i, t)| Some((track.sample_at_presentation_time(t.to_rational_round(1, i64::from(track.timescale)))?, i)))
        .collect::<Option<_>>()?;
    wanted.sort_unstable();
    // Bound decoded plane storage even when all the frames of a large movie are requested.
    let batch = (24_000_000 / (u64::from(ow) * u64::from(oh))).clamp(1, 128) as usize;
    let config = config.to_bytes();
    let sync: Vec<usize> = track
        .sync_samples()
        .iter()
        .map(|&i| i as usize)
        .filter(|&i| {
            let s = &track.samples[i];
            let start = s.offset as usize;
            bytes.get(start..start.saturating_add(s.size as usize)).is_some_and(|sample| info.is_random_access(sample))
        })
        .collect();
    let chunk = wanted.len().div_ceil(3).max(64);
    Some(
        wanted
            .par_chunks(chunk)
            .flat_map_iter(|wanted| {
                let mut decoder = ffi::open_av1(w, h, ow, oh, color.range == Range::Full, &config);
                let mut next = 0;

                let mut at = 0;
                while !decoder.is_null()
                    && let Some(&(target, _)) = wanted.get(next)
                {
                    let preceding = sync.partition_point(|&i| i <= target);
                    at = at.max(preceding.checked_sub(1).map_or(0, |i| sync[i]));
                    let end = at.saturating_add(batch).min(track.samples.len()).min(wanted.last().map_or(0, |r| r.0 + 1));
                    let count = wanted[next..].partition_point(|&(sample, _)| sample < end);
                    let requests = &wanted[next..next + count];
                    let packets: Vec<_> = track.samples[at..end]
                        .iter()
                        .enumerate()
                        .map(|(j, s)| ffi::Packet {
                            offset: s.offset,
                            size: s.size,
                            wanted: requests.binary_search_by_key(&(at + j), |r| r.0).is_ok(),
                        })
                        .collect();
                    let mut frames = vec![];
                    if !decoder.pin_mut().decode(bytes, &packets, &mut frames) || frames.len() != packets.iter().filter(|p| p.wanted).count() {
                        break;
                    }
                    for (group, planes) in requests.chunk_by(|a, b| a.0 == b.0).zip(frames) {
                        let frame = VideoFrame {
                            width: ow,
                            height: oh,
                            color,
                            par: (1, 1),
                            pts: Tick::ZERO,
                            data: PixelData::Yuv8 {
                                planes: [planes.y.into(), planes.cb.into(), planes.cr.into()],
                                chroma: Chroma::C420,
                                alpha: None,
                            },
                        };
                        let image = convert(&frame);
                        for &(_, i) in group {
                            each(i, image.clone());
                        }
                    }
                    next += count;
                    at = end;
                }
                wanted[next..].iter().map(|&(_, i)| i)
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malformed_input_requests_software_without_emitting_frames() {
        let seen = std::sync::atomic::AtomicUsize::new(0);
        let r = scan(b"invalid", &[Tick::ZERO], (16, 16), &|frame| frame.width, &|_, _| {
            seen.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        });
        assert!(r.is_none());
        assert_eq!(seen.into_inner(), 0);
    }
}
