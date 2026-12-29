//! Files packed with gzip while they are sent, for the editors' engines, scripts and fonts: tens of
//! megabytes that a browser reads through a proxy, and fetches once for each version.

use std::io::Write as _;

use axum::body::Body;
use flate2::{Compression, write::GzEncoder};
use http::{HeaderMap, header};
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;

/// A smaller file is sent as it is: packing it saves no packet.
const SMALL: u64 = 4096;
/// How much of the packed file is sent at once, and how many such pieces wait for the network.
const PIECE: usize = 64 * 1024;
const WAITING: usize = 4;

/// Whether packing makes a file of `size` bytes and this content type smaller: pictures, WOFF fonts
/// and archives are packed already.
pub fn helps(mime: &str, size: u64) -> bool {
    let kind = mime.split(';').next().unwrap_or(mime);
    size > SMALL && (kind.starts_with("text/") || matches!(kind, "application/wasm" | "application/json" | "image/svg+xml" | "font/ttf" | "font/otf"))
}

/// Whether the browser reads gzip (`Accept-Encoding: gzip;q=0` says it does not).
pub fn reads(request: &HeaderMap) -> bool {
    let asked = request.get_all(header::ACCEPT_ENCODING).iter().filter_map(|value| value.to_str().ok());
    asked.flat_map(|value| value.split(',')).any(|value| {
        let (name, quality) = value.split_once(';').unwrap_or((value, "q=1"));
        let quality = quality.trim().strip_prefix("q=").unwrap_or("1");
        name.trim().eq_ignore_ascii_case("gzip") && quality.trim().parse::<f32>().is_ok_and(|quality| quality > 0.0)
    })
}

/// What the packer writes, handed to the answer piece by piece.
struct Pieces(mpsc::Sender<std::io::Result<Vec<u8>>>);

impl std::io::Write for Pieces {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        // The browser went away: there is nobody to pack the rest for.
        self.0.blocking_send(Ok(bytes.to_vec())).map_err(|_| std::io::Error::from(std::io::ErrorKind::BrokenPipe))?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// `file` packed, on a thread of its own, at the fastest level: the usual one makes an engine a tenth
/// smaller for more than three times the work.
pub fn body(mut file: std::fs::File) -> Body {
    let (pieces, sent) = mpsc::channel(WAITING);
    tokio::task::spawn_blocking(move || {
        let failed = pieces.clone();
        let mut packer = GzEncoder::new(std::io::BufWriter::with_capacity(PIECE, Pieces(pieces)), Compression::fast());
        let packed = std::io::copy(&mut file, &mut packer).and_then(|_| packer.finish()).and_then(|mut rest| rest.flush());
        if let Err(error) = packed {
            // An answer cut off, never one that looks whole.
            let _ = failed.blocking_send(Err(error));
        }
    });
    Body::from_stream(ReceiverStream::new(sent))
}
