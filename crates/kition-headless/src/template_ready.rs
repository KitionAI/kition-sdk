//! The template conformance check (`KitTemplates 1.0` section 12, the kits' engine row) a kit runs
//! from its own tests: its sample templates, instantiated through `template.instantiate` as a host
//! calls it, give documents that follow the rules.
//!
//! ```ignore
//! use kition_headless::template_ready::{self, Template};
//!
//! #[test]
//! fn templates_conform() {
//!     let manifest = include_str!("../../../kit.json");
//!     let templates = [
//!         Template::new("lease.kdoc", include_bytes!("templates/lease.kdoc")).comments(1),
//!         Template::new("letter.dotx", include_bytes!("templates/letter.dotx")).lossy(&["macros_dropped"]),
//!         Template::new("head.kdoc", head()).objects([(logo_hash, logo_object)]),
//!         Template::new("notes.md", "# Notes\n"),
//!     ];
//!     template_ready::check(manifest, &templates, &MyProbe, || my_kit()).unwrap();
//! }
//! ```
//!
//! Each [`Template`] is a file of the kit (its name gives its manifest format) with what the kit
//! knows of it: the comments and the past it holds, as its [`TemplateProbe`] counts them, the
//! losses its conversion reports, and the objects of the attachments it refers to (it is then
//! checked as a package of the template). The checks, each failure prefixed with its own:
//!
//! 1. `ids` (TP3, TI1): a template that holds a KDM state, instantiated twice, gives two documents
//!    whose internal ids differ from each other and from the template's, and each refuses the
//!    other's changes (in process); a template that holds none gives documents that hold no
//!    Kition id. A kit whose files keep a KDM state gives at least one template that holds one.
//! 2. `formats` (TF1 to TF3, TI2): every manifest format with `instantiatesAs` has a sample; each
//!    sample is written in the format it instantiates as, opens as a document, and reports exactly
//!    the losses it declares, each with a code and a sentence.
//! 3. `past` (TI4, TI5): the comments and the past each sample declares are what the probe counts
//!    in the template; no history in the new document; its comments absent by default and all
//!    present with `comments: "keep"`; a package's home comments part left out by default and
//!    carried with `keep`. The check sees a past dropped only on a sample that has one: a kit whose
//!    files embed a KDM state gives a sample whose state carries changes (written with its
//!    version), declares them with [`Template::history`] and counts them with [`kdm_history`] in
//!    its probe; a kit whose format keeps revisions gives a sample that holds some.
//! 4. `attachments` (TP4, TI3, TA1 to TA4): a template package's new document comes back as a
//!    package that holds every object it refers to, and still opens once the template is gone; a
//!    template whose package lacks one of its objects reports it in `assets.missing` and still
//!    makes the document.
//! 5. `standard` (D-rules for `.md`, `.html`, `.dxf`): such a template gives the same bytes, with
//!    no Kition id and no Kition data added.
//! 6. `refusals` (TI6, section 10): a file of no format of the kit is `template_unsupported`, a
//!    package of another kit's document `template_invalid`, a target that exists is never replaced, and a refused
//!    call writes nothing.
//!
//! 7. `page` (TI1, TI5, TF4; only with [`check_with_page`]): the page's own steps, the engine's
//!    [`KitDocument::fork_file`] and [`KitDocument::instantiate_format`], on every sample's
//!    document: a fork of a file that holds a KDM state carries a new internal id each time,
//!    refuses the template's changes and holds the content the headless fork holds; a fork of any
//!    other file is its bytes unchanged; `instantiate_format` changes no internal id, writes the
//!    format the template instantiates as with the losses the sample declares, leaves the
//!    comments out with `drop` (the default) and keeps them all with `keep`, and its document opens.
//!
//! A sample whose file refers to attachments it carries inside itself (a kit's ZIP container with
//! `assets/<hash>` entries, [`held_objects`]) needs no objects: they travel with its bytes.
//!
//! [`check`] runs it in process against the kit's backend ([`crate::Headless`]), which reads and
//! writes the workspace through a [`HostFolder`] as a host serves it; [`check_with_page`] adds the
//! page's checks, given the engine's document type ([`Page::of`]); [`check_executable`] runs it
//! against a kit's headless executable, as Kition's `kition-kit-conformance` does for Kit Process
//! Protocol check 16 (there the KDM states cannot be loaded, so `ids` compares `file.identity`
//! only).

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use kition_kit::KitDocument;
use kition_kit::kdm::{ActorId, KdmError, KdmState, Version};
use kition_kit::template::{InstantiateFormatParams, InstantiatedFormat, TemplateError};
use kition_kit_host::{HeadlessKit, LaunchOptions, TemplateOptions};
use kition_kit_server::protocol::{TemplateComments, TemplateInstantiateParams, TemplateInstantiateResult, TemplateProperties};
use kition_kit_server::template::{TemplateFormat, format_of};
use kition_kit_server::{ErrorReason, KitBackend, OpenRequest, RpcError};
use kition_package::PackRequest;
/// The package types and readers a kit's conformance test uses, so it needs no `kition-package`
/// dependency of its own: an attachment's [`Object`], a sample's [`Objects`], [`scan_document`]
/// (the hashes a document refers to) and [`held_objects`] (those it carries inside itself).
pub use kition_package::{Object, Objects, held_objects, scan_document};
use serde_json::{Value, json};

use crate::{EmbeddedKdmState, FileIdentity, HostFolder};

/// How long a kit has for one request in [`check_executable`].
const LIMIT: Duration = Duration::from_secs(60);

/// The extensions of formats a template must leave byte for byte (data standard: `.md`, `.html`
/// and `.dxf` have no place for Kition data).
const STANDARD: [&str; 5] = ["md", "markdown", "html", "htm", "dxf"];

/// One sample template: a file of the kit and what the kit knows of it.
#[derive(Clone, Debug)]
pub struct Template {
    name: String,
    bytes: Vec<u8>,
    objects: Objects,
    comments: usize,
    history: usize,
    lossy: BTreeSet<String>,
}

impl Template {
    /// The template `name` (one file name; its extension gives its manifest format) with `bytes`.
    pub fn new(name: impl Into<String>, bytes: impl Into<Vec<u8>>) -> Self {
        Self { name: name.into(), bytes: bytes.into(), objects: Objects::new(), comments: 0, history: 0, lossy: BTreeSet::new() }
    }

    /// The objects of the attachments the template refers to (`kition-asset:<hash>`): the check
    /// then writes the template as a package of them.
    pub fn objects(mut self, objects: impl IntoIterator<Item = (String, Object)>) -> Self {
        self.objects.extend(objects);
        self
    }

    /// How many comments the template's file holds, as [`TemplateProbe::comments`] counts them.
    pub fn comments(mut self, count: usize) -> Self {
        self.comments = count;
        self
    }

    /// How much past the template's file holds (revisions, versions, the changes its KDM state
    /// counts), as [`TemplateProbe::history`] counts it: checked on the template before it is
    /// instantiated, and the new document must hold none (TI4). See [`kdm_history`].
    pub fn history(mut self, count: usize) -> Self {
        self.history = count;
        self
    }

    /// The `lossy` codes instantiating it reports (TF3); none by default.
    pub fn lossy(mut self, codes: &[&str]) -> Self {
        self.lossy = codes.iter().map(|code| (*code).to_owned()).collect();
        self
    }

    fn extension(&self) -> &str {
        self.name.rsplit_once('.').map_or("", |(_, extension)| extension)
    }
}

/// What only the kit can read in its files: the comments a file holds and the past it keeps
/// (revisions, a version list). Both default to none; a kit whose formats hold either says how
/// to count it, and a sample that declares a count checks the probe sees it.
pub trait TemplateProbe {
    /// How many comments the document `file`, of the manifest format `format`, holds.
    fn comments(&self, _file: &[u8], _format: &str) -> Result<usize, String> {
        Ok(0)
    }
    /// How much past the document `file` keeps: revisions, versions, a revision number above its
    /// first.
    fn history(&self, _file: &[u8], _format: &str) -> Result<usize, String> {
        Ok(0)
    }
}

/// The probe of a kit whose files hold neither comments nor a past.
impl TemplateProbe for () {}

/// The comments of a file that keeps them in its KDM state (`Comment` objects, KitModel M23), for
/// a [`TemplateProbe`] of a kit whose files embed one: 0 for a file that holds no KDM state.
pub fn kdm_comments(kdm_state: &dyn EmbeddedKdmState, file: &[u8]) -> Result<usize, String> {
    let Some(bytes) = kdm_state.kdm_state(file).map_err(|error| error.message)? else { return Ok(0) };
    let loaded = KdmState::load(kdm_state.schema(), &bytes, ActorId::random()).map_err(|error| error.to_string())?;
    Ok(loaded.objects_of_type(kition_kit::kdm::comment::COMMENT_TYPE).len())
}

/// The past a file's KDM state carries (TI4), for a [`TemplateProbe`] of a kit whose files embed
/// one: the changes its version counts since the state began. A state written with its version
/// ([`KdmState::snapshot`]) after `n` changes counts `n`; a state written as content
/// ([`KdmState::content_snapshot`]), which is what a fork writes, counts 0, and so does a file that
/// holds no KDM state. A sample whose embedded state counts `n` declares `.history(n)`, and the new
/// document must count 0.
pub fn kdm_history(kdm_state: &dyn EmbeddedKdmState, file: &[u8]) -> Result<usize, String> {
    let Some(bytes) = kdm_state.kdm_state(file).map_err(|error| error.message)? else { return Ok(0) };
    let loaded = KdmState::load(kdm_state.schema(), &bytes, ActorId::random()).map_err(|error| error.to_string())?;
    // A version is its 16-byte lineage and its sequence number, 8 bytes big-endian (`Version::encode`).
    let encoded = loaded.version().encode();
    let seq = encoded.get(16..24).and_then(|seq| <[u8; 8]>::try_from(seq).ok()).map_or(0, u64::from_be_bytes);
    Ok(usize::try_from(seq).unwrap_or(usize::MAX))
}

/// The page's side of a kit's engine (`KitTemplates 1.0` TF4): the two pure functions the SDK's
/// editor runs where headless runs `template.instantiate`, the engine's static `forkFile` and
/// `instantiateFormat`. [`Page::of`] takes them from the kit's document type.
#[derive(Clone, Copy)]
pub struct Page {
    fork_file: fn(&[u8], &str) -> Result<Vec<u8>, String>,
    instantiate_format: fn(&[u8], &str, &InstantiateFormatParams) -> Result<InstantiatedFormat, TemplateError>,
}

impl Page {
    /// The engine of the kit's document type `D`: [`KitDocument::fork_file`] and
    /// [`KitDocument::instantiate_format`], what `export_kit_document!` exports to the page.
    pub fn of<D: KitDocument>() -> Self {
        Self { fork_file: D::fork_file, instantiate_format: D::instantiate_format }
    }

    /// An engine given as its two functions.
    pub fn new(
        fork_file: fn(&[u8], &str) -> Result<Vec<u8>, String>,
        instantiate_format: fn(&[u8], &str, &InstantiateFormatParams) -> Result<InstantiatedFormat, TemplateError>,
    ) -> Self {
        Self { fork_file, instantiate_format }
    }
}

/// Runs every check against the kit's backend `kit()` and returns every failure. `manifest` is the
/// kit's `kit.json`; `templates` its samples; `probe` reads what only the kit can. The backend
/// forks with its own file identity, so the page's fork is not checked here: a kit whose engine
/// has a `fork_file` or an `instantiate_format` of its own runs [`check_with_page`].
pub fn check<B: KitBackend>(manifest: &str, templates: &[Template], probe: &dyn TemplateProbe, kit: impl FnOnce() -> B) -> Result<(), Vec<String>> {
    in_process(manifest, templates, probe, None, kit)
}

/// [`check`], and the page's checks (`page`, check 7) on the engine `page`, usually
/// `Page::of::<MyDocument>()`: its `fork_file` forks as the backend's file identity does and its
/// `instantiate_format` follows TI5 and TF2, as the SDK's editor runs them.
pub fn check_with_page<B: KitBackend>(
    manifest: &str,
    templates: &[Template],
    probe: &dyn TemplateProbe,
    page: Page,
    kit: impl FnOnce() -> B,
) -> Result<(), Vec<String>> {
    in_process(manifest, templates, probe, Some(page), kit)
}

fn in_process<B: KitBackend>(
    manifest: &str,
    templates: &[Template],
    probe: &dyn TemplateProbe,
    page: Option<Page>,
    kit: impl FnOnce() -> B,
) -> Result<(), Vec<String>> {
    let (formats, kit_id) = read_manifest(manifest)?;
    let workspace = Workspace::new("in-process")?;
    let folder = HostFolder::new(&workspace.root).map_err(|error| vec![format!("the workspace cannot be served: {}", error.message)])?;
    let mut backend = kit();
    backend.set_host(folder.host());
    let mut failures = Vec::new();
    if backend.template_formats().is_none() || backend.file_identity().is_none() {
        failures.push("the kit does not serve template.instantiate: list it in headless.features and give the backend its file identity".into());
        return Err(failures);
    }
    let mut driver = InProcess { backend, folder, kit_id: kit_id.clone() };
    failures.extend(run(&mut driver, &workspace.root, &kit_id, &formats, templates, probe, page));
    if failures.is_empty() { Ok(()) } else { Err(failures) }
}

/// Runs every check against the kit's headless executable, launched with `env` added to its
/// environment, serving a workspace of its own. `ids` compares `file.identity` only.
pub fn check_executable(
    executable: &Path,
    env: &[(&str, &str)],
    manifest: &str,
    templates: &[Template],
    probe: &dyn TemplateProbe,
) -> Result<(), Vec<String>> {
    let (formats, kit_id) = read_manifest(manifest)?;
    let workspace = Workspace::new("executable")?;
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().map_err(|error| vec![error.to_string()])?;
    let mut options = LaunchOptions::new(executable);
    options.workspace = Some(workspace.root.clone());
    options.env.extend(env.iter().map(|(name, value)| ((*name).into(), (*value).into())));
    let kit = runtime.block_on(HeadlessKit::launch(options)).map_err(|error| vec![format!("the kit did not start: {error}")])?;
    if !kit.serves(kition_kit_server::protocol::TEMPLATE_FEATURE) {
        runtime.block_on(kit.shutdown(Duration::from_secs(5)));
        return Err(vec!["the kit does not list the feature template.instantiate".into()]);
    }
    let mut driver = Executable { runtime, kit: Some(kit) };
    let failures = run(&mut driver, &workspace.root, &kit_id, &formats, templates, probe, None);
    if let Some(kit) = driver.kit.take() {
        driver.runtime.block_on(kit.shutdown(Duration::from_secs(5)));
    }
    if failures.is_empty() { Ok(()) } else { Err(failures) }
}

/// The manifest's formats (with `instantiatesAs`) and its kit id.
fn read_manifest(manifest: &str) -> Result<(Vec<TemplateFormat>, String), Vec<String>> {
    let manifest: Value = serde_json::from_str(manifest).map_err(|error| vec![format!("kit.json is not JSON: {error}")])?;
    let kit_id = manifest["id"].as_str().ok_or_else(|| vec!["kit.json has no id".to_owned()])?.to_owned();
    let formats = manifest["formats"]
        .as_array()
        .map(|formats| {
            formats
                .iter()
                .filter_map(|format| {
                    Some(TemplateFormat {
                        id: format["id"].as_str()?.to_owned(),
                        extensions: format["extensions"].as_array()?.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
                        instantiates_as: format["instantiatesAs"].as_str().map(str::to_owned),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if formats.is_empty() {
        return Err(vec!["kit.json lists no formats".into()]);
    }
    Ok((formats, kit_id))
}

/// A folder of its own for one run, removed afterwards.
struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new(what: &str) -> Result<Self, Vec<String>> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("kition-template-ready-{what}-{}-{nanos}-{n}", std::process::id()));
        let make = || -> std::io::Result<PathBuf> {
            std::fs::create_dir_all(dir.join("out"))?;
            std::fs::canonicalize(&dir)
        };
        make().map(|root| Self { root }).map_err(|error| vec![format!("cannot make a workspace: {error}")])
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// The optional parameters of one call.
#[derive(Default)]
struct Options {
    properties: Option<TemplateProperties>,
    comments: Option<TemplateComments>,
}

/// How the checks reach the kit.
trait Driver {
    /// `template.instantiate` of the workspace file `file` to the new workspace file `target`.
    fn instantiate(&mut self, file: &str, target: &str, options: &Options) -> Result<TemplateInstantiateResult, RpcError>;
    /// The KDM internal id the workspace file `path` (whose bytes are `bytes`) carries.
    fn identity(&mut self, path: &str, bytes: &[u8]) -> Result<Option<String>, String>;
    /// Opens the workspace file `path` read-only as a document, and closes it.
    fn opens(&mut self, path: &str) -> Result<(), String>;
    /// Whether the documents `a` and `b` (file bytes) refuse each other's changes; `None` when
    /// this driver cannot load a KDM state.
    fn refuse_each_other(&self, a: &[u8], b: &[u8]) -> Option<Result<(), String>>;
    /// Whether the kit's files keep a KDM state, when the driver knows.
    fn embeds_kdm_states(&self) -> Option<bool>;
    /// The kit's file identity, when the driver runs it in process.
    fn file_identity(&self) -> Option<FileIdentity> {
        None
    }
}

struct InProcess<B> {
    backend: B,
    folder: HostFolder,
    kit_id: String,
}

impl<B: KitBackend> InProcess<B> {
    fn embedded(&self) -> Option<std::sync::Arc<dyn EmbeddedKdmState>> {
        match self.backend.file_identity() {
            Some(FileIdentity::Embedded(embedded)) => Some(embedded),
            _ => None,
        }
    }
}

impl<B: KitBackend> Driver for InProcess<B> {
    fn instantiate(&mut self, file: &str, target: &str, options: &Options) -> Result<TemplateInstantiateResult, RpcError> {
        let request = TemplateInstantiateParams {
            file: self.folder.read_only(file)?,
            target: self.folder.export(target)?,
            properties: options.properties.clone(),
            comments: options.comments,
            assets: None,
        };
        kition_kit_server::template::instantiate(&self.folder.host(), &mut self.backend, &self.kit_id, request)
    }

    fn identity(&mut self, _path: &str, bytes: &[u8]) -> Result<Option<String>, String> {
        let identity = self.backend.file_identity().ok_or("the kit has no file identity")?;
        identity.identity(bytes).map(|id| id.map(|id| id.to_string())).map_err(|error| error.message)
    }

    fn opens(&mut self, path: &str) -> Result<(), String> {
        let file = self.folder.read_only(path).map_err(|error| error.message)?;
        let info = self.backend.open(OpenRequest { file: &file, read_only: true, create: None }).map_err(|error| describe(&error))?;
        self.backend.close(&info.id, true).map_err(|error| describe(&error))
    }

    fn refuse_each_other(&self, a: &[u8], b: &[u8]) -> Option<Result<(), String>> {
        let embedded = self.embedded()?;
        let load = |file: &[u8]| -> Result<KdmState, String> {
            let bytes = embedded.kdm_state(file).map_err(|error| error.message)?.ok_or("it holds no KDM state")?;
            KdmState::load(embedded.schema(), &bytes, ActorId::random()).map_err(|error| error.to_string())
        };
        Some((|| {
            let (a, mut b) = (load(a)?, load(b)?);
            let changes = a.export_changes(&Version::empty()).map_err(|error| error.to_string())?;
            match b.import_changes(&changes) {
                Err(KdmError::WrongDocument { .. }) => Ok(()),
                Err(other) => Err(format!("refused, but as {other}, not as another document's")),
                Ok(_) => Err("one took the other's changes".to_owned()),
            }
        })())
    }

    fn embeds_kdm_states(&self) -> Option<bool> {
        Some(self.embedded().is_some())
    }

    fn file_identity(&self) -> Option<FileIdentity> {
        self.backend.file_identity()
    }
}

struct Executable {
    runtime: tokio::runtime::Runtime,
    kit: Option<HeadlessKit>,
}

impl Executable {
    fn kit(&self) -> Result<&HeadlessKit, RpcError> {
        self.kit.as_ref().ok_or_else(|| RpcError::internal("the kit stopped"))
    }
}

fn client_error(error: kition_kit_host::ClientError) -> RpcError {
    error.rpc().cloned().unwrap_or_else(|| RpcError::internal(error.to_string()))
}

impl Driver for Executable {
    fn instantiate(&mut self, file: &str, target: &str, options: &Options) -> Result<TemplateInstantiateResult, RpcError> {
        let kit = self.kit()?;
        let options = TemplateOptions { properties: options.properties.clone(), comments: options.comments, assets: None };
        self.runtime.block_on(kit.instantiate(file, target, options, LIMIT)).map_err(client_error)
    }

    fn identity(&mut self, path: &str, _bytes: &[u8]) -> Result<Option<String>, String> {
        let kit = self.kit().map_err(|error| error.message)?;
        self.runtime.block_on(kit.identity(path, LIMIT)).map(|answer| answer.doc_id).map_err(|error| error.to_string())
    }

    fn opens(&mut self, path: &str) -> Result<(), String> {
        let kit = self.kit().map_err(|error| error.message)?;
        let state = self.runtime.block_on(kit.open(path, true, LIMIT)).map_err(|error| error.to_string())?;
        let document = state["documentId"].clone();
        self.runtime
            .block_on(kit.request("file.close", json!({ "documentId": document, "discardChanges": true }), LIMIT))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn refuse_each_other(&self, _a: &[u8], _b: &[u8]) -> Option<Result<(), String>> {
        None
    }

    fn embeds_kdm_states(&self) -> Option<bool> {
        None
    }
}

/// An error as a failure names it: its reason, else its message.
fn describe(error: &RpcError) -> String {
    let detail = error.data.as_ref().and_then(|data| data.get("detail")).and_then(Value::as_str);
    match (error.reason(), detail) {
        (Some(reason), Some(detail)) => format!("{} ({detail})", reason_name(reason)),
        (Some(reason), None) => reason_name(reason),
        (None, _) => format!("{} ({})", error.message, error.code),
    }
}

/// A reason as the protocol writes it (`template_invalid`).
fn reason_name(reason: ErrorReason) -> String {
    serde_json::to_value(reason).ok().and_then(|value| value.as_str().map(str::to_owned)).unwrap_or_else(|| format!("{reason:?}"))
}

/// A sample as the checks use it: where it is in the workspace and its formats.
struct Sample<'a> {
    template: &'a Template,
    /// Its manifest format and the format it is written in.
    own: TemplateFormat,
    written: TemplateFormat,
}

impl Sample<'_> {
    fn packed(&self) -> bool {
        !self.template.objects.is_empty()
    }

    /// A target name in `out/` with the written format's extension.
    fn target(&self, index: usize, tag: &str) -> String {
        let extension = self.written.extensions.first().map_or("bin", String::as_str);
        format!("out/{index}-{tag}.{extension}")
    }
}

/// What a call wrote: the result, the file's bytes and, for a package, the document in it.
struct Made {
    result: TemplateInstantiateResult,
    target: String,
    package: Option<kition_package::Package>,
    bytes: Vec<u8>,
}

impl Made {
    fn document(&self) -> &[u8] {
        self.package.as_ref().map_or(self.bytes.as_slice(), |package| package.document.as_slice())
    }
}

/// Runs the checks through `driver` in the workspace `root`.
fn run(
    driver: &mut dyn Driver,
    root: &Path,
    kit_id: &str,
    formats: &[TemplateFormat],
    templates: &[Template],
    probe: &dyn TemplateProbe,
    page: Option<Page>,
) -> Vec<String> {
    let mut failures = Vec::new();
    let mut samples = Vec::new();
    for template in templates {
        let Some(own) = format_of(formats, &template.name).cloned() else {
            failures.push(format!("setup: {} is in no format of kit.json", template.name));
            continue;
        };
        let written = match &own.instantiates_as {
            Some(id) => match formats.iter().find(|format| &format.id == id) {
                Some(written) => written.clone(),
                None => {
                    failures.push(format!("setup: {} instantiates as {id}, which kit.json does not list", own.id));
                    continue;
                }
            },
            None => own.clone(),
        };
        let mut referred = BTreeSet::new();
        kition_package::scan_document(&template.bytes, &mut referred);
        // Attachments the file carries inside itself travel with its bytes (TA1, TA2).
        if template.objects.is_empty() && !referred.is_empty() && !referred.is_subset(&held_objects(&template.bytes)) {
            failures.push(format!("setup: {} refers to attachments: give their objects (Template::objects)", template.name));
            continue;
        }
        if let Err(error) = write_template(root, kit_id, template, &template.objects) {
            failures.push(format!("setup: {}: {error}", template.name));
            continue;
        }
        samples.push(Sample { template, own, written });
    }
    if samples.is_empty() {
        failures.push("setup: no sample template".into());
        return failures;
    }
    let mut made = BTreeMap::new();
    let call = |driver: &mut dyn Driver, index: usize, sample: &Sample<'_>, tag: &str, options: &Options| -> Result<Made, String> {
        let target = sample.target(index, tag);
        let result = driver.instantiate(&sample.template.name, &target, options).map_err(|error| describe(&error))?;
        let bytes = std::fs::read(root.join(&target)).map_err(|error| format!("{target} was not written: {error}"))?;
        let package = kition_package::unpack(&bytes).map_err(|error| format!("{target} is a damaged package: {error}"))?;
        Ok(Made { result, target, package, bytes })
    };

    // 2. formats, first: its calls with the default options are the others' starting point.
    for format in formats.iter().filter(|format| format.instantiates_as.is_some()) {
        if !samples.iter().any(|sample| sample.own.id == format.id) {
            failures.push(format!(
                "formats: no sample of {}, which instantiates as {} (TF1)",
                format.id,
                format.instantiates_as.as_deref().unwrap_or("")
            ));
        }
    }
    for (index, sample) in samples.iter().enumerate() {
        let name = &sample.template.name;
        let instance = match call(driver, index, sample, "default", &Options::default()) {
            Ok(instance) => instance,
            Err(error) => {
                failures.push(format!("formats: {name} was refused: {error}"));
                continue;
            }
        };
        if instance.result.format != sample.written.id {
            failures.push(format!("formats: {name} was written as {}, not {} (TI2)", instance.result.format, sample.written.id));
        }
        let codes: BTreeSet<String> = instance.result.lossy.iter().map(|lossy| lossy.code.clone()).collect();
        if codes != sample.template.lossy {
            failures.push(format!("formats: {name} reported the losses {codes:?}, and the sample declares {:?} (TF3)", sample.template.lossy));
        }
        for lossy in &instance.result.lossy {
            let stable = lossy.code.chars().next().is_some_and(|first| first.is_ascii_lowercase())
                && lossy.code.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_');
            if !stable || lossy.detail.trim().is_empty() {
                failures.push(format!("formats: {name}: the loss {:?} needs a lower-case code with underscores and a sentence (TF3)", lossy.code));
            }
        }
        if serde_json::to_value(&instance.result).is_ok_and(|value| value.get("docId").is_some() || value.get("id").is_some()) {
            failures.push(format!("formats: {name}: the result reports an id (TP3)"));
        }
        let opened = match &instance.package {
            None => driver.opens(&instance.target),
            Some(package) => {
                let plain = sample.target(index, "default-document");
                std::fs::write(root.join(&plain), &package.document).map_err(|error| error.to_string()).and_then(|()| driver.opens(&plain))
            }
        };
        if let Err(error) = opened {
            failures.push(format!("formats: the document made from {name} does not open: {error}"));
        }
        made.insert(index, instance);
    }

    // 1. ids
    let mut holders = 0;
    for (index, sample) in samples.iter().enumerate().filter(|(_, sample)| !sample.packed()) {
        let name = &sample.template.name;
        let Some(first) = made.get(&index) else { continue };
        let second = match call(driver, index, sample, "second", &Options::default()) {
            Ok(second) => second,
            Err(error) => {
                failures.push(format!("ids: {name} was refused the second time: {error}"));
                continue;
            }
        };
        let template_id = match driver.identity(name, &sample.template.bytes) {
            Ok(id) => id,
            Err(error) => {
                failures.push(format!("ids: the identity of {name} does not read: {error}"));
                continue;
            }
        };
        let ids = [first, &second].map(|instance| driver.identity(&instance.target, instance.document()));
        match template_id {
            Some(template_id) => {
                holders += 1;
                match ids {
                    [Ok(Some(one)), Ok(Some(two))] => {
                        if BTreeSet::from([template_id.as_str(), one.as_str(), two.as_str()]).len() != 3 {
                            failures.push(format!("ids: {name} and the two documents made from it do not carry three internal ids (TI1)"));
                        }
                    }
                    other => failures.push(format!("ids: the documents made from {name} hold no KDM state of their own: {other:?} (TI1)")),
                }
                for (a, b, what) in [
                    (first.document(), second.document(), "the two documents"),
                    (&sample.template.bytes[..], first.document(), "the template and its document"),
                ] {
                    if let Some(Err(error)) = driver.refuse_each_other(a, b) {
                        failures.push(format!("ids: {what} of {name} do not refuse each other's changes: {error} (TP3)"));
                    }
                }
            }
            None => {
                for id in ids {
                    match id {
                        Ok(None) => {}
                        Ok(Some(id)) => {
                            failures.push(format!("ids: a document made from {name}, which holds no KDM state, carries the Kition id {id} (TP3)"))
                        }
                        Err(error) => failures.push(format!("ids: the identity of a document made from {name} does not read: {error}")),
                    }
                }
            }
        }
    }
    if driver.embeds_kdm_states() == Some(true) && holders == 0 {
        failures.push("ids: the kit's files keep a KDM state, and no sample template without attachments holds one: give one (TI1)".into());
    }

    // 3. past
    for (index, sample) in samples.iter().enumerate() {
        let name = &sample.template.name;
        let template = &sample.template.bytes[..];
        let read = |what: &str, counted: Result<usize, String>| counted.map_err(|error| format!("past: the probe does not read {what}: {error}"));
        for (what, counted, declared) in [
            ("comments", probe.comments(template, &sample.own.id), sample.template.comments),
            ("history", probe.history(template, &sample.own.id), sample.template.history),
        ] {
            match read(format!("the {what} of {name}").as_str(), counted) {
                Ok(count) if count != declared => {
                    failures.push(format!("past: the probe counts {count} {what} in {name}, and the sample declares {declared}"))
                }
                Ok(_) => {}
                Err(error) => failures.push(error),
            }
        }
        let Some(dropped) = made.get(&index) else { continue };
        let format = &sample.written.id;
        match read("the new document", probe.history(dropped.document(), format)) {
            Ok(0) => {}
            Ok(count) => failures.push(format!("past: the document made from {name} keeps {count} of its past (TI4)")),
            Err(error) => failures.push(error),
        }
        match read("the new document", probe.comments(dropped.document(), format)) {
            Ok(0) => {}
            Ok(count) => failures.push(format!("past: the document made from {name} keeps {count} comments without comments: \"keep\" (TI5)")),
            Err(error) => failures.push(error),
        }
        if sample.template.comments > 0 {
            let options = Options { comments: Some(TemplateComments::Keep), ..Options::default() };
            match call(driver, index, sample, "keep", &options) {
                Ok(kept) => match read("the new document", probe.comments(kept.document(), format)) {
                    Ok(count) if count == sample.template.comments => {}
                    Ok(count) => failures.push(format!(
                        "past: the document made from {name} with comments: \"keep\" holds {count} comments, not {} (TI5)",
                        sample.template.comments
                    )),
                    Err(error) => failures.push(error),
                },
                Err(error) => failures.push(format!("past: {name} with comments: \"keep\" was refused: {error}")),
            }
        }
    }
    // A package's home comments part.
    if let Some((index, sample)) = samples.iter().enumerate().find(|(_, sample)| !sample.packed()) {
        failures.extend(comments_part(driver, root, kit_id, index, sample, probe));
    }

    // 4. attachments
    for (index, sample) in samples.iter().enumerate().filter(|(_, sample)| sample.packed()) {
        failures.extend(attachments(driver, root, kit_id, index, sample, made.get(&index)));
    }

    // 5. standard
    for (index, sample) in samples.iter().enumerate() {
        if !STANDARD.iter().any(|known| sample.template.extension().eq_ignore_ascii_case(known)) || sample.packed() {
            continue;
        }
        let name = &sample.template.name;
        let Some(plain) = made.get(&index) else { continue };
        if plain.bytes != sample.template.bytes {
            failures.push(format!("standard: the document made from {name} is not the template byte for byte"));
        }
        if let Ok(Some(id)) = driver.identity(&plain.target, &plain.bytes) {
            failures.push(format!("standard: the document made from {name} carries the Kition id {id}"));
        }
        let properties = TemplateProperties { author: Some("Template Check".into()), title: Some("Template Check".into()) };
        match call(driver, index, sample, "properties", &Options { properties: Some(properties), comments: Some(TemplateComments::Keep) }) {
            Ok(given) => {
                let count = |bytes: &[u8]| String::from_utf8_lossy(bytes).to_ascii_lowercase().matches("kition").count();
                if given.package.is_some() || count(&given.bytes) > count(&sample.template.bytes) {
                    failures.push(format!("standard: the document made from {name} with properties holds Kition data"));
                }
            }
            Err(error) => failures.push(format!("standard: {name} with properties was refused: {error}")),
        }
    }

    // 6. refusals
    failures.extend(refusals(driver, root, &samples));

    // 7. page
    if let Some(page) = page {
        failures.extend(page_steps(driver, root, &samples, probe, page));
    }
    failures
}

/// 7: the page's `fork_file` and `instantiate_format` on each sample's document, against the
/// backend's file identity (the headless fork).
fn page_steps(driver: &mut dyn Driver, root: &Path, samples: &[Sample<'_>], probe: &dyn TemplateProbe, page: Page) -> Vec<String> {
    let mut failures = Vec::new();
    let Some(identity) = driver.file_identity() else { return failures };
    let id_of = |file: &[u8]| identity.identity(file).map(|id| id.map(|id| id.to_string())).map_err(|error| error.message);
    let objects = |file: &[u8]| -> Result<Value, String> {
        let FileIdentity::Embedded(embedded) = &identity else { return Ok(Value::Null) };
        let bytes = embedded.kdm_state(file).map_err(|error| error.message)?.ok_or("it holds no KDM state")?;
        let loaded = KdmState::load(embedded.schema(), &bytes, ActorId::random()).map_err(|error| error.to_string())?;
        Ok(loaded.state_json().map_err(|error| error.to_string())?.get("objects").cloned().unwrap_or(Value::Null))
    };
    for (index, sample) in samples.iter().enumerate() {
        let name = &sample.template.name;
        let template = &sample.template.bytes[..];
        let own = &sample.own.id;
        // TI1: the page's fork beside the headless fork.
        let forked = match (page.fork_file)(template, own) {
            Ok(forked) => forked,
            Err(error) => {
                failures.push(format!("page: fork_file refused {name}: {error} (TI1)"));
                continue;
            }
        };
        let template_id = match id_of(template) {
            Ok(id) => id,
            Err(error) => {
                failures.push(format!("page: the identity of {name} does not read: {error}"));
                continue;
            }
        };
        let forked_id = match id_of(&forked) {
            Ok(id) => id,
            Err(error) => {
                failures.push(format!("page: fork_file of {name} gives a file whose identity does not read: {error} (TI1)"));
                continue;
            }
        };
        match (&template_id, &forked_id) {
            (None, _) => {
                if forked != template {
                    failures.push(format!("page: fork_file changed {name}, which holds no KDM state (TI1)"));
                }
            }
            (Some(_), None) => failures.push(format!("page: fork_file of {name} gives a file that holds no KDM state (TI1)")),
            (Some(template_id), Some(forked_id)) if template_id == forked_id => {
                failures.push(format!("page: fork_file of {name} keeps the template's internal id (TI1)"));
            }
            (Some(_), Some(forked_id)) => {
                let again = (page.fork_file)(template, own).map_err(|error| error.to_string()).and_then(|again| id_of(&again));
                if again.as_ref().ok().and_then(Option::as_ref) == Some(forked_id) {
                    failures.push(format!("page: fork_file of {name} gives the same internal id twice (TI1)"));
                }
                if let Some(Err(error)) = driver.refuse_each_other(template, &forked) {
                    failures.push(format!("page: the template {name} and the page's fork do not refuse each other's changes: {error} (TP3)"));
                }
                let headless = identity.fork(template).map_err(|error| error.message);
                match (headless.and_then(|(headless, _)| objects(&headless)), objects(&forked)) {
                    (Ok(one), Ok(other)) if one == other => {}
                    (Ok(_), Ok(_)) => failures.push(format!("page: fork_file of {name} holds other content than the headless fork (TI1, TF4)")),
                    (Err(error), _) | (_, Err(error)) => failures.push(format!("page: the forks of {name} do not load: {error}")),
                }
            }
        }
        // TI2, TI5: the format function on the page's fork.
        for comments in [TemplateComments::Drop, TemplateComments::Keep] {
            let keep = comments == TemplateComments::Keep;
            if keep && sample.template.comments == 0 {
                continue;
            }
            let label = if keep { "keep" } else { "drop" };
            let params = InstantiateFormatParams {
                instantiates_as: sample.own.instantiates_as.clone(),
                now: kition_package::instance::now(),
                properties: TemplateProperties::default(),
                comments,
            };
            let made = match (page.instantiate_format)(&forked, own, &params) {
                Ok(made) => made,
                Err(error) => {
                    failures.push(format!("page: instantiate_format refused {name} with comments: \"{label}\": {error}"));
                    continue;
                }
            };
            if made.format != sample.written.id {
                failures.push(format!("page: instantiate_format wrote {name} as {}, not {} (TF2)", made.format, sample.written.id));
            }
            let codes: BTreeSet<String> = made.lossy.iter().map(|lossy| lossy.code.clone()).collect();
            if codes != sample.template.lossy {
                failures.push(format!(
                    "page: instantiate_format reported the losses {codes:?} for {name}, and the sample declares {:?} (TF3)",
                    sample.template.lossy
                ));
            }
            match id_of(&made.bytes) {
                Ok(id) if id == forked_id => {}
                Ok(_) => failures.push(format!("page: instantiate_format changed the internal id of {name}'s fork (TI1)")),
                Err(error) => failures.push(format!("page: the identity of the document instantiate_format made from {name} does not read: {error}")),
            }
            let expected = if keep { sample.template.comments } else { 0 };
            match probe.comments(&made.bytes, &sample.written.id) {
                Ok(count) if count == expected => {}
                Ok(count) => failures.push(format!(
                    "page: the document instantiate_format made from {name} with comments: \"{label}\" holds {count} comments, not {expected} (TI5)"
                )),
                Err(error) => failures.push(format!("page: the probe does not read the comments of the document made from {name}: {error}")),
            }
            if !keep {
                if let Ok(count @ 1..) = probe.history(&made.bytes, &sample.written.id) {
                    failures.push(format!("page: the document instantiate_format made from {name} keeps {count} of its past (TI4)"));
                }
                let plain = sample.target(index, "page");
                let opened = std::fs::write(root.join(&plain), &made.bytes).map_err(|error| error.to_string()).and_then(|()| driver.opens(&plain));
                if let Err(error) = opened {
                    failures.push(format!("page: the document instantiate_format made from {name} does not open: {error}"));
                }
            }
        }
    }
    failures
}

/// Writes `template` into the workspace under its own name: as a package of `objects` when there
/// are any, else as it is.
fn write_template(root: &Path, kit_id: &str, template: &Template, objects: &Objects) -> Result<(), String> {
    let bytes = if objects.is_empty() {
        template.bytes.clone()
    } else {
        kition_package::pack(&PackRequest {
            kit: kit_id,
            file_name: &template.name,
            document: &template.bytes,
            comments: None,
            objects: objects.iter().map(|(hash, object)| (hash.as_str(), object)).collect(),
        })?
    };
    std::fs::write(root.join(&template.name), bytes).map_err(|error| error.to_string())
}

/// 3, the package side of TI5: a home comments part is left out by default and carried with
/// `keep` (as the package's part, or taken into a format that holds comments).
fn comments_part(driver: &mut dyn Driver, root: &Path, kit_id: &str, index: usize, sample: &Sample<'_>, probe: &dyn TemplateProbe) -> Vec<String> {
    let mut failures = Vec::new();
    let name = format!("commented-{}", sample.template.name);
    let part = json!({
        "format": "kition-comments/1", "role": "home", "file": { "sha256": "0".repeat(64) },
        "threads": [{ "id": "thread:template-check", "anchor": { "ids": ["template-check"] }, "resolved": false,
            "comments": [{ "id": "comment:template-check", "author": "Template Check", "body": "A comment of the template." }] }]
    });
    let part = serde_json::to_vec(&part).unwrap_or_default();
    let packed = kition_package::pack(&PackRequest {
        kit: kit_id,
        file_name: &sample.template.name,
        document: &sample.template.bytes,
        comments: Some(&part),
        objects: Vec::new(),
    });
    if let Err(error) =
        packed.map_err(|error| error.to_string()).and_then(|bytes| std::fs::write(root.join(&name), bytes).map_err(|error| error.to_string()))
    {
        return vec![format!("past: the package with a comments part cannot be written: {error}")];
    }
    for keep in [false, true] {
        let tag = if keep { "part-keep" } else { "part-drop" };
        let target = sample.target(index, tag);
        let options = Options { comments: keep.then_some(TemplateComments::Keep), ..Options::default() };
        let outcome = driver.instantiate(&name, &target, &options).map_err(|error| describe(&error)).and_then(|_| {
            let bytes = std::fs::read(root.join(&target)).map_err(|error| error.to_string())?;
            kition_package::unpack(&bytes).map(|package| (bytes, package))
        });
        match outcome {
            Err(error) => failures.push(format!("past: a package of {} with a comments part was refused: {error}", sample.template.name)),
            Ok((_, package)) => {
                let carried = package.as_ref().is_some_and(|package| package.comments.is_some());
                if !keep && carried {
                    failures.push(format!(
                        "past: the package's comments part went with the document made from {} without comments: \"keep\" (TI5)",
                        sample.template.name
                    ));
                }
                let taken = |document: &[u8]| probe.comments(document, &sample.written.id).unwrap_or(0) > sample.template.comments;
                if keep && !carried && !package.as_ref().is_some_and(|package| taken(&package.document)) {
                    failures.push(format!("past: the package's comments part was lost with comments: \"keep\" for {} (TI5)", sample.template.name));
                }
            }
        }
    }
    failures
}

/// 4: a package's objects go with the new document; a missing one is reported, never an error.
fn attachments(driver: &mut dyn Driver, root: &Path, kit_id: &str, index: usize, sample: &Sample<'_>, made: Option<&Made>) -> Vec<String> {
    let mut failures = Vec::new();
    let name = &sample.template.name;
    let mut referred = BTreeSet::new();
    kition_package::scan_document(&sample.template.bytes, &mut referred);
    let held: BTreeSet<String> = referred.iter().filter(|hash| sample.template.objects.contains_key(*hash)).cloned().collect();
    if held.is_empty() {
        return vec![format!("attachments: {name} refers to none of the objects it gives")];
    }
    let asset = |hash: &str| format!("{}{hash}", kition_kit::kdm::asset::ASSET_REF_PREFIX);
    let Some(instance) = made else { return failures };
    let Some(package) = &instance.package else {
        return vec![format!("attachments: the document made from {name} refers to attachments and was written as a plain file (TA6)")];
    };
    let mut uses = BTreeSet::new();
    kition_package::scan_document(&package.document, &mut uses);
    let missing: BTreeSet<String> = instance.result.assets.missing.iter().map(|asset| asset.asset.clone()).collect();
    let copied: BTreeSet<String> = instance.result.assets.copied.iter().map(|asset| asset.asset.clone()).collect();
    for hash in &uses {
        if !package.objects.contains_key(hash) && !missing.contains(&asset(hash)) {
            failures.push(format!(
                "attachments: the document made from {name} refers to {hash}, which is neither in its package nor reported missing (TP4)"
            ));
        }
    }
    let expected_copied: BTreeSet<String> = uses.iter().filter(|hash| package.objects.contains_key(*hash)).map(|hash| asset(hash)).collect();
    if copied != expected_copied {
        failures.push(format!("attachments: {name}: assets.copied is {copied:?}, and the package holds {expected_copied:?} (TA2)"));
    }
    // The template's objects gone: the new document is whole on its own.
    let _ = std::fs::remove_file(root.join(name));
    let plain = sample.target(index, "alone");
    let opened = std::fs::write(root.join(&plain), &package.document).map_err(|error| error.to_string()).and_then(|()| driver.opens(&plain));
    if let Err(error) = opened {
        failures.push(format!("attachments: the document made from {name} does not open once the template is gone: {error}"));
    }
    if let Err(error) = write_template(root, kit_id, sample.template, &sample.template.objects) {
        failures.push(format!("attachments: {name} cannot be written again: {error}"));
    }
    // One object missing from the template's package.
    let Some(left_out) = held.iter().next().cloned() else { return failures };
    let mut fewer = sample.template.objects.clone();
    fewer.remove(&left_out);
    let lacking = Template { name: format!("lacking-{name}"), ..sample.template.clone() };
    if let Err(error) = write_template(root, kit_id, &lacking, &fewer) {
        failures.push(format!("attachments: {}: {error}", lacking.name));
        return failures;
    }
    let target = sample.target(index, "lacking");
    match driver.instantiate(&lacking.name, &target, &Options::default()) {
        Err(error) => failures.push(format!("attachments: a package of {name} without one of its objects was refused: {} (TA4)", describe(&error))),
        Ok(result) => {
            if !result.assets.missing.iter().any(|missing| missing.asset == asset(&left_out)) {
                failures.push(format!("attachments: a package of {name} without {left_out} does not report it in assets.missing (TA4)"));
            }
            if result.assets.copied.iter().any(|copied| copied.asset == asset(&left_out)) {
                failures.push(format!("attachments: a package of {name} without {left_out} reports it copied"));
            }
            if !root.join(&target).is_file() {
                failures.push(format!("attachments: a package of {name} without one of its objects made no document (TA4)"));
            }
        }
    }
    failures
}

/// 6: the refusals of TI6 and section 10, each writing nothing.
fn refusals(driver: &mut dyn Driver, root: &Path, samples: &[Sample<'_>]) -> Vec<String> {
    let mut failures = Vec::new();
    let Some(sample) = samples.first() else { return failures };
    let written = |target: &str| root.join(target).exists();
    let mut expect =
        |file: &str, target: &str, wanted: ErrorReason, code: i64, what: &str| match driver.instantiate(file, target, &Options::default()) {
            Ok(_) => failures.push(format!("refusals: {what} made a document")),
            Err(error) => {
                if error.reason() != Some(wanted) || error.code != code {
                    failures.push(format!("refusals: {what} answered {}, not {} {code} (section 10)", describe(&error), reason_name(wanted)));
                }
                if written(target) {
                    failures.push(format!("refusals: {what} wrote {target} (TI6)"));
                }
            }
        };
    let unknown = "unknown.kition-template-check";
    if std::fs::write(root.join(unknown), b"no format of this kit").is_ok() {
        expect(unknown, &sample.target(900, "unknown"), ErrorReason::TemplateUnsupported, -32050, "a file of no format of the kit");
    }
    // A package that cannot be the kit's: it holds another kit's document.
    let damaged = format!("damaged-{}", sample.template.name);
    let foreign = kition_package::pack(&PackRequest {
        kit: "kit.template-check-other",
        file_name: &sample.template.name,
        document: &sample.template.bytes,
        comments: None,
        objects: Vec::new(),
    });
    if foreign.is_ok_and(|bytes| std::fs::write(root.join(&damaged), bytes).is_ok()) {
        expect(&damaged, &sample.target(901, "damaged"), ErrorReason::TemplateInvalid, -32051, "a package of another kit's document");
    }
    let taken = sample.target(902, "taken");
    if std::fs::write(root.join(&taken), b"someone else's").is_ok() {
        if driver.instantiate(&sample.template.name, &taken, &Options::default()).is_ok() {
            failures.push("refusals: a target that exists was written (H5)".into());
        }
        if std::fs::read(root.join(&taken)).ok().as_deref() != Some(b"someone else's".as_slice()) {
            failures.push("refusals: a target that exists was replaced (TI6, H5)".into());
        }
    }
    failures
}
