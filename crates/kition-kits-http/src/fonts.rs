//! The fonts of the machine, lent to the editor pages (Kit UI protocol capability `lend-fonts`, engine
//! contract E9b): the same ones, from the same source, the headless kits are lent
//! (`KitManager::with_fonts`), so a person and an agent see one layout (KHP A26). A host that lends
//! none answers no family and no face.
//!
//! - `GET /kits/fonts`: `{ fontFamilies: [{ fontFamily, localNames? }] }`;
//! - `POST /kits/fonts/match` with `{ fontFamilies: [{ fontFamily, weight?, italic? }] }`:
//!   `{ faces: [{ font, fontFamily, weight, italic, index, byteLength }] }`;
//! - `GET /kits/fonts/<font>`: the bytes of a font file a match named; `404` for any other. No answer
//!   names a path.
//!
//! `@kition/sdk/host` `fontsOver` makes a page's `fonts` handler of them.

use axum::Router;
use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use http::{StatusCode, header};
use kition_http_guard::gate::RequireToken;
use kition_http_guard::{ApiError, ApiResult, JsonBody, ok};
use kition_kit_host::HostFonts;
use kition_kit_process_protocol::types::{FontsListResult, FontsMatchParams, FontsMatchResult};

use crate::KitsState;

pub(crate) fn routes() -> Router<KitsState> {
    Router::new().route("/kits/fonts", get(list)).route("/kits/fonts/match", post(matched)).route("/kits/fonts/{font}", get(read))
}

/// Runs `work` on the lent fonts where it may block: the first look at the machine's fonts takes a
/// while, and a font file may be large. `None` for a host that lends none.
async fn with<T: Send + 'static>(state: &KitsState, work: impl FnOnce(&HostFonts) -> T + Send + 'static) -> ApiResult<Option<T>> {
    let Some(fonts) = state.fonts.clone() else { return Ok(None) };
    let done = tokio::task::spawn_blocking(move || work(&fonts)).await;
    done.map(Some).map_err(|error| ApiError::new(500, 50000, format!("the fonts could not be read: {error}")))
}

async fn list(State(state): State<KitsState>, _caller: RequireToken) -> ApiResult<Response> {
    let families = with(&state, HostFonts::list).await?;
    Ok(ok(families.unwrap_or(FontsListResult { font_families: Vec::new() })))
}

async fn matched(State(state): State<KitsState>, _caller: RequireToken, JsonBody(uses): JsonBody<FontsMatchParams>) -> ApiResult<Response> {
    let faces = with(&state, move |fonts| fonts.matched(&uses)).await?;
    Ok(ok(faces.unwrap_or(FontsMatchResult { faces: Vec::new() })))
}

async fn read(State(state): State<KitsState>, _caller: RequireToken, Path(font): Path<String>) -> ApiResult<Response> {
    match with(&state, move |fonts| fonts.file(&font)).await?.flatten() {
        Some(Ok(bytes)) => {
            let headers = [(header::CONTENT_TYPE, "application/octet-stream"), (header::CACHE_CONTROL, "no-store")];
            Ok((StatusCode::OK, headers, bytes).into_response())
        }
        Some(Err(error)) => Err(ApiError::new(500, 50000, format!("the font file could not be read: {}", error.kind()))),
        None => Err(ApiError::new(404, 40400, "no font is lent under this name".to_owned())),
    }
}
