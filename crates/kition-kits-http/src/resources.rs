//! The files the kits bring that not every document needs, for the editor pages:
//! `GET /resources/<kind>/<sha256>.<extension>`, the same name in every kit and every version, so a browser
//! keeps one copy for all of them. A file the machine does not have yet is got when it is asked for;
//! the request is answered once it is there.
//!
//! - `200`: the file. It never changes under its name.
//! - `404`: no kit of this machine lists it. Asking again changes nothing.
//! - `503`: it cannot be had now, with why as text. Asking again later tries again.

use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Path, Request, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use http::{HeaderValue, StatusCode, header};

/// Where the router is mounted.
pub const PREFIX: &str = "/resources";

/// What there is under a name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Resource {
    /// The file, whole.
    Here(PathBuf),
    /// It cannot be had now, and why.
    Unavailable(String),
    /// No kit lists it.
    Unlisted,
}

/// The host's folder of resources.
pub trait ResourceStore: Send + Sync + 'static {
    /// The file named `name` (`<kind>/<sha256>.<extension>`), got first when it is not there; waits for it.
    fn get(&self, name: &str) -> Resource;
}

/// The router serving `store` at its root; mount it at [`PREFIX`].
pub fn router(store: Arc<dyn ResourceStore>) -> Router {
    Router::new().route("/{kind}/{file}", get(serve)).with_state(store)
}

/// Whether `kind` is a plain word and `file` a SHA-256 and an extension: nothing else is looked for.
fn plain(kind: &str, file: &str) -> bool {
    let word = !kind.is_empty() && kind.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    word && file.split_once('.').is_some_and(|(hash, extension)| {
        hash.len() == 64
            && hash.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
            && !extension.is_empty()
            && extension.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
    })
}

async fn serve(State(store): State<Arc<dyn ResourceStore>>, Path((kind, file)): Path<(String, String)>, request: Request) -> Response {
    if !plain(&kind, &file) {
        return crate::editors::status(StatusCode::NOT_FOUND);
    }
    let found = tokio::task::spawn_blocking(move || match store.get(&format!("{kind}/{file}")) {
        Resource::Here(path) => {
            let opened = std::fs::File::open(&path).and_then(|file| file.metadata().map(|metadata| (file, metadata)));
            opened.map(|(file, metadata)| Some((file, path, metadata))).map_err(|error| error.to_string())
        }
        Resource::Unavailable(why) => Err(why),
        Resource::Unlisted => Ok(None),
    })
    .await
    .unwrap_or_else(|error| Err(error.to_string()));
    match found {
        Ok(Some((file, path, metadata))) => crate::editors::answer(request.method(), request.headers(), file, &path, &metadata, false),
        Ok(None) => crate::editors::status(StatusCode::NOT_FOUND),
        Err(why) => {
            let mut response = (StatusCode::SERVICE_UNAVAILABLE, why).into_response();
            response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_kind_with_a_hash_and_an_extension_is_looked_for() {
        let hash = "0f".repeat(32);
        assert!(plain("fonts", &format!("{hash}.ttf")));
        for name in
            [hash.clone(), format!("{hash}."), format!("{hash}.t/f"), format!("{hash}.TTF"), format!("{}.ttf", "0F".repeat(32)), "../x.ttf".into()]
        {
            assert!(!plain("fonts", &name), "{name}");
        }
        for kind in ["", ".", "..", "../fonts", "fonts/inter", "Fonts", "%2e%2e"] {
            assert!(!plain(kind, &format!("{hash}.ttf")), "{kind}");
        }
    }
}
