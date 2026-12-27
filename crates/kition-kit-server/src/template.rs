//! `template.instantiate` (Kit Process Protocol section 5.7, `KitTemplates 1.0`): a new document
//! from a template, composed once here for every kit from what the kit gives:
//! [`KitBackend::template_formats`] (its manifest formats and their `instantiatesAs`, TF1),
//! [`KitBackend::file_identity`] (the fork, TI1) and [`KitBackend::instantiate_format`] (its
//! engine's format function, TF2, engine rule E23).
//!
//! The steps, in order, with nothing committed before the last:
//!
//! 1. Read `file`. A package (TA6) gives its document, its objects and, with `keep`, its comments
//!    part; a package that cannot be read, or one of another kit's document, is
//!    `template_invalid`.
//! 2. Find the document's format by its file name. A file in no format of the kit, or in a template
//!    format whose document format the manifest does not list, is `template_unsupported`; so is a
//!    target whose extension is another format's than the one the new document is written in.
//! 3. **TI1** Fork: a file that holds a KDM state gets a new internal id; any other is unchanged.
//!    The id is never reported (TP3).
//! 4. **TI2, TI4, TI5** The kit's `instantiate_format`, given the document format, the time of
//!    instantiation, `properties` and `comments`. The engine's error says `template_unsupported`
//!    (a format it cannot write) or `template_invalid` (bytes it cannot read). An answer in another
//!    format than the one asked for is the kit's mistake: an internal error (-32603).
//! 5. **TI3, TA1 to TA4** The attachments the new document refers to, taken from the template's
//!    package, then from `assets` (only its `objects/`). This protocol has no asset store, so a
//!    document that carries objects, or a comments part, is written as a package; any other as its
//!    plain file. A missing attachment is reported, never an error (TA4).
//! 6. **TI5** With `keep`, a package's `comments.json` whose role is `home` goes with the new
//!    document; with `drop` (the default) it is not read. A package's `history/` is never read.
//! 7. **TI6** One committed write to the `create` handle `target`: it never replaces a file (H5).

use kition_package::instance::{self, carried_comments, compose};
use kition_package::{Objects, Package};

use crate::backend::{Host, KitBackend};
use crate::protocol::{
    ErrorReason, InstantiateFormatParams, RpcError, TemplateAssets, TemplateComments, TemplateInstantiateParams, TemplateInstantiateResult,
};

/// One manifest format as `template.instantiate` reads it: its `id`, its extensions (without the
/// dot) and, for a template format, the `id` of the format it instantiates as (TF1).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TemplateFormat {
    pub id: String,
    pub extensions: Vec<String>,
    pub instantiates_as: Option<String>,
}

/// The format of the file named `name`, by its extension (case-insensitive).
pub fn format_of<'a>(formats: &'a [TemplateFormat], name: &str) -> Option<&'a TemplateFormat> {
    let (_, extension) = name.rsplit_once('.')?;
    formats.iter().find(|format| format.extensions.iter().any(|known| known.eq_ignore_ascii_case(extension)))
}

fn invalid(detail: impl Into<String>) -> RpcError {
    RpcError::kit_detail(ErrorReason::TemplateInvalid, detail.into())
}

fn unsupported(detail: impl Into<String>) -> RpcError {
    RpcError::kit_detail(ErrorReason::TemplateUnsupported, detail.into())
}

/// The file name the new document has inside a package written to `target`: the target's name
/// when it has a stem and an extension of `format`, else its stem with the format's first
/// extension; a target without a stem (`.docx`) gives `document.<extension>`.
fn document_name(target: &str, format: &TemplateFormat) -> String {
    let (stem, extension) = target.rsplit_once('.').unwrap_or((target, ""));
    let stem = if stem.is_empty() { "document" } else { stem };
    if format.extensions.iter().any(|known| known.eq_ignore_ascii_case(extension)) {
        return format!("{stem}.{extension}");
    }
    match format.extensions.first() {
        Some(first) => format!("{stem}.{first}"),
        None => target.to_owned(),
    }
}

/// The objects of the package a read handle names, for `assets`: only its objects are read, so
/// its document and comments part refuse nothing.
fn objects_of(host: &Host, handle: &str) -> Result<Objects, RpcError> {
    let read = host.read(handle)?;
    match kition_package::unpack_objects(&read.bytes) {
        Ok(Some(objects)) => Ok(objects),
        Ok(None) => Err(invalid("`assets` names no kition-package")),
        Err(why) => Err(invalid(format!("`assets`: {why}"))),
    }
}

/// Runs `template.instantiate` for the kit `kit` (its id, `kit.<name>`) through `backend`, reading
/// and writing through `host`. A kit that gives no template formats or no file identity answers
/// "method not found".
pub fn instantiate<B: KitBackend + ?Sized>(
    host: &Host,
    backend: &mut B,
    kit: &str,
    request: TemplateInstantiateParams,
) -> Result<TemplateInstantiateResult, RpcError> {
    let method = crate::protocol::TEMPLATE_FEATURE;
    let formats = backend.template_formats().ok_or_else(|| RpcError::method_not_found(method))?;
    let identity = backend.file_identity().ok_or_else(|| RpcError::method_not_found(method))?;
    let comments = request.comments.unwrap_or_default();
    let properties = request.properties.unwrap_or_default();

    // 1. The template: a package of a document, or the document itself (TA6).
    let read = host.read(&request.file)?;
    // TI5: with `drop` a package's `comments.json` is not read, so a damaged one refuses nothing.
    let keep = comments == TemplateComments::Keep;
    let (name, document, package): (String, Vec<u8>, Option<Package>) = match kition_package::unpack_with(&read.bytes, keep) {
        Ok(Some(mut package)) => {
            if !package.kit.is_empty() && package.kit != kit {
                return Err(invalid(format!("the package holds a document of {}, not of {kit}", package.kit)));
            }
            let document = std::mem::take(&mut package.document);
            (package.file_name.clone(), document, Some(package))
        }
        Ok(None) => (host.stat(&request.file)?.name, read.bytes, None),
        Err(why) => return Err(invalid(why)),
    };
    let extra = request.assets.as_deref().map(|handle| objects_of(host, handle)).transpose()?;

    // 2. Its format, and the format the new document is written in (TF1).
    let format = format_of(&formats, &name).ok_or_else(|| unsupported(format!("{name} is in no format this kit instantiates")))?;
    let written = match &format.instantiates_as {
        Some(id) => formats
            .iter()
            .find(|candidate| &candidate.id == id)
            .ok_or_else(|| unsupported(format!("{} instantiates as {id}, which is no format of this kit", format.id)))?,
        None => format,
    };
    // Nothing converts it further: a target named as another of the kit's formats would hold what
    // its name denies. One named as no format of the kit is taken as it is.
    let target = host.stat(&request.target)?.name;
    if format_of(&formats, &target).is_some() && format_of(std::slice::from_ref(written), &target).is_none() {
        let extensions = written.extensions.join(", .");
        return Err(unsupported(format!("{name} makes a {} document (.{extensions}), which {target} is not named as", written.id)));
    }

    // 3. TI1: a new internal id where the file holds one.
    let (forked, _internal_id) = identity.fork(&document).map_err(|error| match error.reason() {
        Some(ErrorReason::UnsupportedFormat) => {
            let detail = error.data.as_ref().and_then(|data| data.get("detail")).and_then(serde_json::Value::as_str);
            invalid(detail.unwrap_or("the template's KDM state does not read").to_owned())
        }
        _ => error,
    })?;

    // 4. TI2, TI4, TI5: the kit's format function.
    let params = InstantiateFormatParams { instantiates_as: format.instantiates_as.clone(), now: instance::now(), properties, comments };
    let instantiated = backend.instantiate_format(&forked, &format.id, &params)?;
    if instantiated.format != written.id {
        // The kit's mistake, not the template's: an internal error that names the wrong answer.
        return Err(RpcError::internal(format!(
            "template.instantiate: the kit's instantiate_format answered the format {:?} where {:?} was asked for",
            instantiated.format, written.id
        )));
    }

    // 5, 6. TI3 and the package side of TI5.
    let carried = carried_comments(package.as_ref().and_then(|package| package.comments.as_deref()), keep);
    let empty = Objects::new();
    let sources = [package.as_ref().map_or(&empty, |package| &package.objects), extra.as_ref().unwrap_or(&empty)];
    let composed = compose(kit, &document_name(&target, written), instantiated.bytes, carried, &sources).map_err(RpcError::internal)?;

    // 7. TI6: one commit to a `create` handle.
    let version = host.write(&request.target, &composed.bytes, None)?;
    let written_properties = (!instantiated.properties.is_empty()).then_some(instantiated.properties);
    Ok(TemplateInstantiateResult {
        name: target,
        version,
        format: instantiated.format,
        lossy: instantiated.lossy,
        assets: TemplateAssets { copied: composed.copied, missing: composed.missing },
        properties: written_properties,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn formats() -> Vec<TemplateFormat> {
        let format = |id: &str, extension: &str, instantiates_as: Option<&str>| TemplateFormat {
            id: id.into(),
            extensions: vec![extension.into()],
            instantiates_as: instantiates_as.map(str::to_owned),
        };
        vec![format("docx", "docx", None), format("dotx", "dotx", Some("docx"))]
    }

    #[test]
    fn a_file_has_the_format_of_its_extension() {
        let formats = formats();
        assert_eq!(format_of(&formats, "Lease.DOTX").map(|format| format.id.as_str()), Some("dotx"));
        assert_eq!(format_of(&formats, "a.docx").map(|format| format.id.as_str()), Some("docx"));
        assert!(format_of(&formats, "a.pdf").is_none() && format_of(&formats, "docx").is_none());
    }

    #[test]
    fn the_document_in_a_package_is_named_for_its_format() {
        let docx = &formats()[0];
        assert_eq!(document_name("contract.docx", docx), "contract.docx");
        assert_eq!(document_name("contract.zip", docx), "contract.docx");
        assert_eq!(document_name("contract", docx), "contract.docx");
        // A target without a stem still names its document.
        assert_eq!(document_name(".docx", docx), "document.docx");
        assert_eq!(document_name(".zip", docx), "document.docx");
        assert_eq!(document_name("", docx), "document.docx");
    }
}
