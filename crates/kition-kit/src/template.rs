//! `KitTemplates 1.0` on the engine's side: the one step of making a document from a template that
//! depends on the file format, [`KitDocument::instantiate_format`](crate::KitDocument::instantiate_format)
//! (engine rule E23, TF2), exported to WebAssembly as the static `instantiateFormat` by
//! [`export_kit_document!`](crate::export_kit_document) (manifest rule K3b). The SDK runs it in a
//! page and headless alike (TF4), between the fork (TI1) and the attachments (TI3).
//!
//! A kit with template formats (manifest formats with `instantiatesAs`, K27) writes the document
//! format there; a kit whose formats keep created and modified times, a revision, comments or
//! document properties applies the parts of TI4 and TI5 that [`InstantiateFormatParams`] carries.
//! Every other kit needs nothing: the default answers the bytes it was given
//! ([`InstantiatedFormat::unchanged`]).
//!
//! ```ignore
//! fn instantiate_format(bytes: &[u8], format: &str, params: &InstantiateFormatParams) -> Result<InstantiatedFormat, String> {
//!     match (format, params.instantiates_as.as_deref()) {
//!         ("dotx", Some("docx")) => convert_template(bytes, params),
//!         _ => Ok(InstantiatedFormat::unchanged(bytes, format)),
//!     }
//! }
//! ```

pub use kition_kit_process_protocol::template::{InstantiateFormatParams, InstantiatedFormat, Lossy, TemplateComments, TemplateProperties};

/// The WebAssembly `instantiateFormat` of a kit's document type: `params` as JSON in, the report
/// (`{format, lossy, properties?}`, [`InstantiatedFormat`] without its bytes) as JSON and the bytes
/// out. A format that is not the one `instantiatesAs` names, or not the template's own, is refused
/// here, so a page never takes a kit's mistake for a document.
pub fn instantiate_json<D: crate::KitDocument>(bytes: &[u8], format: &str, params: &str) -> Result<(Vec<u8>, String), String> {
    let params: InstantiateFormatParams =
        serde_json::from_str(params).map_err(|error| format!("instantiateFormat: the params do not read: {error}"))?;
    let mut instantiated = D::instantiate_format(bytes, format, &params)?;
    let expected = params.instantiates_as.as_deref().unwrap_or(format);
    if instantiated.format != expected {
        return Err(format!("instantiateFormat: the engine wrote {:?}, not {expected:?}", instantiated.format));
    }
    let bytes = std::mem::take(&mut instantiated.bytes);
    let report = serde_json::to_string(&instantiated).map_err(|error| error.to_string())?;
    Ok((bytes, report))
}
