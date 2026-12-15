//! Read the frame at a host clock position without decoding the whole clip in advance.
use crate::{Bytes, Frame, MediaError, Result, VideoDecoder, probe};

/// A clock-driven reader. Consecutive reads retain just the displayed and upcoming
/// pictures in addition to the codec's reference and reordering buffers.
pub struct VideoClock {
    decoder: VideoDecoder,
    current: Frame,
    next: Option<Frame>,
    duration: f64,
}

impl VideoClock {
    pub fn open(bytes: Bytes) -> Result<Self> {
        let metadata = probe(&bytes)?;
        let duration = metadata.duration();
        let video = metadata.video.ok_or(MediaError::Missing("video track"))?;
        if video.width == 0 || video.height == 0 || u64::from(video.width) * u64::from(video.height) > 16_777_216 {
            return Err(MediaError::Unsupported("video frame size".into()));
        }
        let mut decoder = VideoDecoder::open(bytes)?;
        let current = decoder.next_frame()?.ok_or(MediaError::Missing("video frame"))?;
        let next = decoder.next_frame()?;
        let duration = if duration > 0.0 {
            duration
        } else if video.fps > 0.0 {
            video.frames as f64 / video.fps
        } else {
            0.0
        };
        Ok(Self { decoder, current, next, duration })
    }

    /// The length in seconds, or zero if unknown.
    pub fn duration(&self) -> f64 {
        self.duration
    }

    /// Presentation timestamp of the next picture, when known.
    pub fn next_time(&self) -> Option<f64> {
        self.next.as_ref().map(|f| f.time)
    }

    /// Seconds from the start. Holds the last picture after the end. A caller
    /// that loops passes the time within the current iteration.
    pub fn at(&mut self, seconds: f64) -> Result<&Frame> {
        if !seconds.is_finite() || seconds < 0.0 {
            return Err(MediaError::Corrupt("invalid playback time".into()));
        }
        let t = if self.duration > 0.0 { seconds.min(self.duration) } else { seconds };
        if t + 1e-6 < self.current.time || (self.next.is_some() && t - self.current.time > 1.0) {
            self.decoder.seek(t);
            self.current = self.decoder.next_frame()?.ok_or(MediaError::Missing("video frame"))?;
            self.next = self.decoder.next_frame()?;
        }
        while self.next_time().is_some_and(|next| next <= t + 1e-6) {
            if let Some(frame) = self.next.take() {
                self.current = frame;
            }
            self.next = self.decoder.next_frame()?;
        }
        Ok(&self.current)
    }
}
