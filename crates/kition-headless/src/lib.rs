//! # kition-headless
//!
//! Serves any [`KitDocument`] as a headless kit over the Kit Process Protocol (`kition-kit-server`), so a
//! kit built on the Kition SDK gets its agent executable from the same code its in-page editor
//! runs. A kit's binary is a few lines; what the host is told comes from the kit's own `kit.json`:
//!
//! ```ignore
//! fn main() -> std::process::ExitCode {
//!     kition_headless::run_manifest::<VectorDocument>(include_str!("../../../kit.json"), &[], &[])
//! }
//! ```
//!
//! Files (Kit Process Protocol, section 5): the kit touches no file itself. It opens and
//! saves a document through the host's `storage.*` on the handle the host gave it, and a save
//! commits with the version it read, so a file someone changed meanwhile is a conflict, never
//! overwritten. The files a document refers to are lent through [`kition_kit::host`]: the binding
//! asks the host to resolve each path (`storage.resolve`) and reads it by handle. Engines that reach
//! the file system on their own must not be able to through the agent, so commands whose
//! parameters name a file or folder are refused and left unlisted, unless the kit lists them as
//! `sandboxed` (its I/O is in memory or through lent files).
#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::unimplemented, clippy::todo, clippy::unreachable)]

pub mod agent_ready;
pub mod comments_ready;
mod folder;
mod package_files;
pub mod template_ready;

#[cfg(test)]
mod test_support;

pub use folder::{HostFolder, give_resources};
pub use kition_kit_server::{EmbeddedKdmState, FileIdentity, KitionVersion};

use std::collections::HashMap;
use std::marker::PhantomData;
use std::process::ExitCode;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use package_files::{Missing, PackageFiles};

use kition_kit::comments::CommentMembers;
use kition_kit::dispatch::{self, Gate, Refusal, RefusalCode, Role};
use kition_kit::kdm::live_port::LiveRequest;
use kition_kit::schema::{params_schema, value_schema};
use kition_kit::session::KitSessionDocument;
use kition_kit::session::model::{self, Exchange, KdmStatePort, ModelError, ModelErrorCode, NO_KDM_OPEN};
use kition_kit::{KitCommand, KitDocument, OpenError};
use kition_kit_server::protocol::methods::{FilesResolve, FontsList, FontsMatch, FontsRead};
use kition_kit_server::protocol::{
    Empty, ErrorData, FILE_CHUNK, FileKind, FilesResolveParams, FontsMatchParams, FontsReadParams, HOST_SERVICE_FONTS, InstantiateFormatParams,
    InstantiatedFormat, Origin, Password, base64,
};
use kition_kit_server::{
    CommandSummary, Describe, DocumentInfo, ErrorReason, Executed, Host, KitBackend, LaunchConfig, OpenRequest, RpcError, Screenshot,
    ScreenshotRequest, TemplateFormat, Written, serve,
};
use serde_json::{Map, Value, json};

struct HistoricalReader {
    host: Option<Host>,
    token: Option<String>,
}
impl kition_kit::HistoricalBlobs for HistoricalReader {
    fn read(&self, hash: &str, offset: usize, length: usize) -> Result<Vec<u8>, String> {
        let host = self.host.as_ref().ok_or("unsupported")?;
        let token = self.token.as_ref().ok_or("unsupported")?;
        let result = host
            .request::<kition_kit_server::protocol::methods::HistoryBlobRead>(&kition_kit_server::protocol::HistoryBlobReadParams {
                token: token.clone(),
                hash: hash.to_owned(),
                offset,
                length,
            })
            .map_err(|error| error.to_string())?;
        if result["available"] != true {
            return Err(result["reason"].as_str().unwrap_or("unavailable").to_owned());
        }
        base64::decode(result["data"].as_str().ok_or("missing data")?).ok_or_else(|| "invalid base64".to_owned())
    }
}

/// What the host is told about the kit.
#[derive(Clone, Debug, Default)]
pub struct KitInfo {
    /// `kit.<name>`, matching `kit.json`.
    pub id: String,
    pub version: String,
    /// `(format id, extensions)` the kit opens and saves, the native format first.
    pub formats: Vec<(String, Vec<String>)>,
    /// The formats it saves: those the manifest gives the `edit` role (a kit may edit more than
    /// its native format, as Slide edits `.pptx` beside `.kslide`).
    pub saves: Vec<String>,
    /// The extensions it exports to (`kit.json` `exports`), written as new files by
    /// `file.export` through [`KitDocument::export`].
    pub exports: Vec<String>,
    /// Commands whose file parameters are safe: the engine reads them through lent files or
    /// writes them to memory.
    pub sandboxed: Vec<String>,
    /// The kit's editor state in `inspect()`: what describes the editing session, not the file
    /// (the selection, the current part or time, the playhead, the tool). `view.describe` leaves
    /// it out, so it reports only what survives saving and reopening. A name (`selection`) is left
    /// out wherever it is; a JSON Pointer (`/time`) only at that place, so a document field of the
    /// same name elsewhere (a keyframe's `time`) stays. Beyond these, only the session's
    /// bookkeeping at the top (`canUndo`, `dirty`, `revision`, `path`, …) is left out; nothing is
    /// taken for editor state by its name alone. `kit.json` publishes the same list to hosts as
    /// `engine.editorState` (platform K23); [`KitInfo::from_manifest`] refuses a manifest whose
    /// list is another.
    pub volatile: Vec<String>,
    /// The platform capabilities of the executable (`kit.json` `headless.capabilities`), which
    /// `kit.initialize` answers in `capabilities.capabilities`. With
    /// [`kition_kit::text::CAPABILITY`] the kit serves `file.text` through
    /// [`KitDocument::text`].
    pub capabilities: Vec<String>,
    /// The commands that are a person's, the editor's (`agent.editorOnly`), each with what an agent
    /// uses instead: an agent's connection neither lists nor runs them, saying what to use.
    pub editor_only: Vec<(String, String)>,
    /// The commands and parameters Kition closes to agents in every kit
    /// ([`kition_kit::schema::AGENT_CLOSED`]) that the manifest opens for its agents (`false` in
    /// `agent.editorOnly`).
    pub opened: Vec<String>,
    /// The manifest lists the feature `command.agentLabel` (`headless.features`): the kit takes
    /// the agent's own name with its commands and `kit.initialize` says so. Opt-in, so a manifest
    /// that lists exactly what `kit.initialize` answers stays true.
    pub agent_label: bool,
    /// The template formats (`KitTemplates 1.0` TF1, platform K27): each format `id` with
    /// `instantiatesAs`, and the `id` it names.
    pub instantiates: Vec<(String, String)>,
    /// The manifest lists the feature `template.instantiate` (`headless.features`): the kit serves
    /// it through [`KitDocument::instantiate_format`] (with [`Headless::with_file_identity`], since it
    /// forks first). Opt-in, as `agent_label` is.
    pub templates: bool,
    /// The manifest lists the feature `file.takeOutput` (`headless.features`): the kit hands over
    /// the files its commands answer under `outputs` through [`KitDocument::take_output`]. Opt-in,
    /// as `agent_label` is.
    pub outputs: bool,
    /// The size of a new document per extension (`creates[].size`), for a `file.open` with `create`
    /// whose host names none: what the host's own New gives.
    pub sizes: Vec<(String, (u32, u32))>,
    /// The files the kit brings that are not in the executable ([`KitInfo::with_resources`]).
    pub resources: Option<kition_resources::Lock>,
}

impl KitInfo {
    /// The files the kit brings, as the `resources.lock.json` beside its `kit.json` lists them, whose
    /// text the executable has in it as it has the manifest's.
    pub fn with_resources(mut self, lock: &str) -> Result<Self, String> {
        self.resources = Some(kition_resources::Lock::parse(lock)?);
        Ok(self)
    }

    /// The kit as its Kit Harness Protocol (KHP) manifest (`kit.json`) declares it: id, version, and
    /// formats, the `edit` formats first (the first is the native one), then those it reads.
    /// `volatile` is the engine's editor-state list; a manifest that declares
    /// `engine.editorState` must declare exactly it (platform K23).
    pub fn from_manifest(manifest: &str, sandboxed: &[&str], volatile: &[&str]) -> Result<Self, String> {
        let manifest: Value = serde_json::from_str(manifest).map_err(|error| format!("kit.json: {error}"))?;
        let text = |key: &str| manifest[key].as_str().map(str::to_owned).ok_or_else(|| format!("kit.json has no `{key}`"));
        let mut formats: Vec<(String, Vec<String>, bool)> = manifest["formats"]
            .as_array()
            .ok_or("kit.json has no `formats`")?
            .iter()
            .filter_map(|format| {
                let id = format["id"].as_str()?.to_owned();
                let extensions = format["extensions"].as_array()?.iter().filter_map(|e| e.as_str().map(str::to_owned)).collect();
                Some((id, extensions, format["role"] == "edit"))
            })
            .collect();
        formats.sort_by_key(|(_, _, edit)| !*edit);
        if !formats.first().is_some_and(|(_, _, edit)| *edit) {
            return Err("kit.json declares no `edit` format".into());
        }
        // One way to keep a command from agents: `agent.editorOnly`, saying what to use instead.
        for gone in ["include", "exclude"] {
            if manifest["agent"].get(gone).is_some() {
                return Err(format!(
                    "kit.json has `agent.{gone}`: a command an agent does not run is declared in `agent.editorOnly`, with what an agent uses instead"
                ));
            }
        }
        // The editor state the manifest publishes to hosts (platform K23) is the engine's list.
        if let Some(declared) = manifest["engine"].get("editorState") {
            let declared: Vec<&str> = declared.as_array().map(|keys| keys.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
            if declared != volatile {
                return Err(format!(
                    "kit.json declares the editor state {declared:?} (`engine.editorState`), but the engine gives {volatile:?}: they are one list, in the same order (platform K23)"
                ));
            }
        }
        Ok(Self {
            resources: None,
            id: text("id")?,
            version: text("version")?,
            saves: formats.iter().filter(|(_, _, edit)| *edit).map(|(id, _, _)| id.clone()).collect(),
            exports: manifest["exports"]
                .as_array()
                .map(|exports| {
                    exports.iter().filter_map(|export| export["extension"].as_str().map(|e| e.trim_start_matches('.').to_ascii_lowercase())).collect()
                })
                .unwrap_or_default(),
            formats: formats.into_iter().map(|(id, extensions, _)| (id, extensions)).collect(),
            sandboxed: sandboxed.iter().map(|id| (*id).to_owned()).collect(),
            volatile: volatile.iter().map(|key| (*key).to_owned()).collect(),
            capabilities: manifest["headless"]["capabilities"]
                .as_array()
                .map(|capabilities| capabilities.iter().filter_map(|c| c.as_str().map(str::to_owned)).collect())
                .unwrap_or_default(),
            editor_only: manifest["agent"]["editorOnly"]
                .as_object()
                .map(|commands| commands.iter().filter_map(|(id, instead)| Some((id.clone(), instead.as_str()?.to_owned()))).collect())
                .unwrap_or_default(),
            agent_label: manifest["headless"]["features"]
                .as_array()
                .is_some_and(|features| features.iter().any(|feature| feature == kition_kit_server::protocol::AGENT_LABEL_FEATURE)),
            instantiates: manifest["formats"]
                .as_array()
                .map(|formats| {
                    formats
                        .iter()
                        .filter_map(|format| Some((format["id"].as_str()?.to_owned(), format["instantiatesAs"].as_str()?.to_owned())))
                        .collect()
                })
                .unwrap_or_default(),
            templates: manifest["headless"]["features"]
                .as_array()
                .is_some_and(|features| features.iter().any(|feature| feature == kition_kit_server::protocol::TEMPLATE_FEATURE)),
            outputs: manifest["headless"]["features"]
                .as_array()
                .is_some_and(|features| features.iter().any(|feature| feature == kition_kit_server::protocol::TAKE_OUTPUT_FEATURE)),
            opened: manifest["agent"]["editorOnly"]
                .as_object()
                .map(|commands| commands.iter().filter(|(_, instead)| **instead == Value::Bool(false)).map(|(id, _)| id.clone()).collect())
                .unwrap_or_default(),
            sizes: manifest["creates"]
                .as_array()
                .map(|creates| {
                    creates
                        .iter()
                        .filter_map(|made| {
                            let side = |key: &str| made["size"][key].as_u64().and_then(|side| u32::try_from(side).ok());
                            Some((made["extension"].as_str()?.to_ascii_lowercase(), (side("width")?, side("height")?)))
                        })
                        .collect()
                })
                .unwrap_or_default(),
        })
    }

    /// The size of a new document named `name`, when its host names none.
    fn new_size(&self, name: &str) -> (u32, u32) {
        let extension = name.rsplit_once('.').map(|(_, extension)| extension.to_ascii_lowercase());
        self.sizes.iter().find(|(made, _)| Some(made) == extension.as_ref()).map_or(DEFAULT_SIZE, |(_, size)| *size)
    }

    fn native(&self) -> Option<&str> {
        self.formats.first().map(|(id, _)| id.as_str())
    }

    fn has(&self, capability: &str) -> bool {
        self.capabilities.iter().any(|known| known == capability)
    }

    fn is_sandboxed(&self, command: &str) -> bool {
        self.sandboxed.iter().any(|id| id == command)
    }

    /// Whether a command is listed at all: a protocol id that names no file it may not name.
    fn listed(&self, command: &KitCommand) -> bool {
        is_protocol_id(&command.id) && (self.is_sandboxed(&command.id) || !names_files(command))
    }

    /// What an agent uses instead of `command`, when the manifest keeps it for a person
    /// (`agent.editorOnly`). Undo and redo are never held back here: the host takes back a failed
    /// run's own steps with them on the agent's connection (Kition's tools refuse an agent's step
    /// that names one the kit keeps for a person).
    fn editor_only(&self, command: &str) -> Option<&str> {
        if matches!(command, "edit.undo" | "edit.redo") {
            return None;
        }
        kition_kit::schema::editor_only_text(
            self.editor_only
                .iter()
                .map(|(id, instead)| (id.as_str(), Some(instead.as_str())))
                .chain(self.opened.iter().map(|id| (id.as_str(), None))),
            command,
        )
    }

    /// Whether the manifest offers `command` to the agent: it is not a person's (`agent.editorOnly`).
    fn offers_agent(&self, command: &str) -> bool {
        self.editor_only(command).is_none()
    }
}

/// Parameter names that make a command without a schema reach the file system. A command with a
/// schema names its files by type instead (KHP A28, [`kition_kit::schema::file_params`]).
const FILE_PARAMS: &[&str] = &["path", "paths", "folder", "dir", "directory", "output", "outputDir", "file", "files", "target"];

/// The largest screenshot side.
const MAX_SCREENSHOT: u32 = 4096;
/// New documents' size when `file.open` with `create` gives none and the manifest's `creates` has
/// none for the extension.
const DEFAULT_SIZE: (u32, u32) = (1920, 1080);

struct Open<D> {
    id: u64,
    doc: D,
    /// The file's display name (a last segment): it names the format and the title.
    name: String,
    /// The handle of the document's file. A KDM state opened with `model.open` (a draft, a server's
    /// room) has none until it is saved to a target: it is never found by a file's handle, and
    /// never writes one, so it can never stand in for the file (KHP A12).
    file: Option<String>,
    /// What an encrypted file was opened with, to read it again when it changed on disk.
    password: Option<Password>,
    read_only: bool,
    /// Created by `file.open` with `create` and not saved yet.
    unsaved: bool,
    /// The file's version as last read or written here: a save replaces only this version.
    version: Option<String>,
    /// The version of the file that is known to open only with a password.
    encrypted: Option<String>,
    /// The file changed since `version` while the document has unsaved edits (Kit Process Protocol section 5).
    conflict: bool,
    /// The object model's scratch KDM state, for documents served through their [`KdmStatePort`].
    exchange: Exchange,
    /// The outputs the last command answered (engine contract E16), dropped when the next one runs.
    outputs: Vec<String>,
}

struct Planned<D> {
    document: String,
    doc: D,
    exchange: Exchange,
    step: usize,
    changes: Value,
    before_state: Value,
    before: kition_kit::kdm::Version,
    before_document: kition_kit::kdm::DocId,
    before_model: Value,
    refs: Map<String, Value>,
    operations: usize,
    bytes: usize,
}

/// How a [`Headless`] serves the object model (`model.describe`, `model.batch`) and the KDM state
/// methods (`model.open`, `model.import`, `model.export`, `model.save`) for `D`.
struct ModelHooks<D> {
    describe: fn(&mut D, &mut Exchange) -> Result<Value, ModelError>,
    batch: fn(&mut D, &mut Exchange, &Value, bool) -> Result<Value, ModelError>,
    /// The document's KDM state as the object model reads it: what `model.version` and
    /// `model.changes` answer from.
    kdm_state: for<'a> fn(&'a mut D, &'a mut Exchange) -> Result<&'a kition_kit::kdm::KdmState, ModelError>,
    /// [`KdmStatePort::model_open_kdm_state`]; `None` when `D` has no way to open a KDM state.
    open: Option<OpenKdmState<D>>,
    /// [`KdmStatePort::model_open_draft`], for a KDM state that comes with the file it is a draft of.
    open_draft: OpenDraft<D>,
    import: fn(&mut D, &[u8]) -> Result<(), String>,
    export: fn(&mut D, &[u8]) -> Result<Vec<u8>, String>,
    /// [`KdmStatePort::model_add_blobs`] and [`KdmStatePort::model_blobs_since`]: the media that
    /// `model.import` takes and `model.export` answers beside the changes (`blobs`).
    add_blobs: fn(&mut D, &[u8]) -> Result<(), String>,
    blobs_since: fn(&mut D, &[u8]) -> Result<Vec<u8>, String>,
}

/// Opens a document from a KDM state: name, snapshot, blobs.
type OpenKdmState<D> = fn(&str, &[u8], &[u8]) -> Result<D, String>;

/// Opens the KDM state of a draft: name, what reads the file it is a draft of, snapshot, blobs.
type OpenDraft<D> = fn(&str, &dyn Fn() -> Result<Vec<u8>, String>, &[u8], &[u8]) -> Result<D, String>;

/// How a [`Headless`] serves the document data a host keeps beside a file (document-data standard
/// section 5; review fix R2), for a document on a KDM session ([`Headless::with_document_data`]) or
/// on a [`KdmStatePort`] with the editor's comment members ([`Headless::with_comment_members`]):
/// `model.reconcileComments { documentId, part }` brings the comments part the host stored into
/// the document opened from its file, as an editor does on opening (UI-R8), and answers the damage;
/// `model.state { documentId }` answers the KDM state the host stores with the part (`snapshot`,
/// `blobs`, `version`, base64), as an editor's save takes it.
struct DataHooks<D> {
    reconcile: Reconcile<D>,
    state: KdmStateNow<D>,
}

/// The KDM state's snapshot and the version it holds; the open document's change exchange is the
/// object model's KDM state of a [`KdmStatePort`].
type KdmStateNow<D> = fn(&mut D, &mut Exchange) -> Result<(Vec<u8>, Vec<u8>), String>;

/// Brings a comments part into a document; answers the damage.
type Reconcile<D> = fn(&mut D, &kition_kit::kdm::comments_part::KitionComments) -> Result<Value, String>;

/// The Kit Process Protocol features of the document data methods ([`Headless::with_document_data`]).
pub const DOCUMENT_DATA_FEATURES: [&str; 2] = ["model.reconcileComments", "model.state"];

/// The Kit Process Protocol features of the KDM state methods, listed beside [`kition_kit_server::MODEL_FEATURES`]
/// by a kit whose documents open from a KDM state: what a server's headless kit pool needs to render
/// previews, export, validate changes, and run batches on a sync room's state.
pub const KDM_STATE_FEATURES: [&str; 4] = ["model.open", "model.import", "model.export", "model.save"];

/// The calls that give out or take in the content of a document beside its file: none is answered for
/// one that opens only with a password, asked of the engine as the call runs (document data D21).
const BESIDE_THE_FILE: [&str; 6] = ["model.export", "model.import", "model.liveStart", "model.liveExport", "model.liveReceive", "model.liveAccept"];

fn encrypted_refusal() -> RpcError {
    RpcError::kit_detail(
        ErrorReason::UnsupportedFormat,
        "the document opens only with a password: its state is not given out, shared or changed from elsewhere",
    )
}

/// `model.changes`: what changed in `kdm_state` since `since` (a receipt, KDM
/// `KdmState::changes_since`) and its version now; `changes` is `null` with `unavailable` when its
/// history does not hold `since` (the document was reloaded or replaced since), never an empty
/// change set that would read as "nothing changed".
fn changes_answer(kdm_state: &kition_kit::kdm::KdmState, since: &kition_kit::kdm::Version) -> Value {
    let version = base64::encode(&kdm_state.version().encode());
    match kdm_state.changes_since(since) {
        Ok(changes) => json!({ "changes": changes.to_recorded_json(kdm_state.schema()), "version": version }),
        Err(error) => json!({ "changes": null, "unavailable": error.to_string(), "version": version }),
    }
}

/// An object-model failure as a protocol error: `data.model` holds `{ code, index, message }`.
fn model_error(error: &ModelError) -> RpcError {
    let reason = match error.code {
        ModelErrorCode::ReadOnly => ErrorReason::CommandDisabled,
        ModelErrorCode::NotFound | ModelErrorCode::InvalidOp | ModelErrorCode::InvalidValue | ModelErrorCode::CommandFailed => {
            ErrorReason::InvalidParams
        }
    };
    let mut rpc = RpcError::kit_detail(reason, error.to_string());
    if let Some(Value::Object(data)) = rpc.data.as_mut() {
        data.insert("model".into(), error.to_json());
    }
    rpc
}

/// The headless backend for documents of type `D`.
pub struct Headless<D> {
    kit: KitInfo,
    /// The host's files, once it initialized.
    host: Option<Host>,
    /// What answers the engine's reads of lent and granted files.
    lent: Arc<Lent>,
    docs: Vec<Open<D>>,
    next: u64,
    plans: HashMap<String, Planned<D>>,
    next_plan: u64,
    model: Option<ModelHooks<D>>,
    /// The document data methods (`model.reconcileComments`, `model.state`); `None`: not served.
    data: Option<DataHooks<D>>,
    /// Runs a command as an origin (KHP A11: an agent's edit is the agent's, for the person who
    /// started it), for engines that record who acts: contract 2 kits. `None`: contract 1, whose
    /// `execute` knows no origin.
    run_as: Option<RunAs<D>>,
    /// How the kit's files carry their document's identity (`file.identity`,
    /// `file.fork`); `None`: the kit says nothing and serves neither.
    file_identity: Option<FileIdentity>,
    /// The oldest Kition it works with ([`Headless::with_oldest_kition`]).
    oldest_kition: Option<KitionVersion>,
    /// The tool-id prefix of each of the kit's types (`toolId.prefix`), read from the object
    /// model's schema the first time a document has one: what a refusal of a parameter that
    /// names objects says of its id form ([`kition_kit::schema::with_id_forms`]).
    id_prefixes: Option<kition_kit::schema::IdPrefixes>,
    /// The fonts the host lent this process (engine contract E9b).
    fonts: LentFonts,
    /// The files the kit brings (engine contract E9c).
    resources: Arc<PackageFiles>,
    _doc: PhantomData<fn() -> D>,
}

/// What a host that serves `fonts` (Kit Process Protocol section 5.1a) was asked for: the
/// families it can lend once, then each family a document uses once ([`kition_kit::fonts::Asked`]).
/// The engine keeps what it was given for the life of the process, as the page's does.
#[derive(Default)]
struct LentFonts {
    listed: bool,
    /// How often the host failed to list its families; it is asked as often as for a font.
    list_failures: u8,
    asked: kition_kit::fonts::Asked,
}

impl LentFonts {
    /// Tells the engine once which families `host` can lend (engine contract E9b), before it is asked
    /// which it needs: it picks a stand-in among them.
    fn list<D: KitDocument>(&mut self, host: Option<&Host>) {
        let Some(host) = host.filter(|host| host.serves(HOST_SERVICE_FONTS)) else { return };
        if self.listed || self.list_failures >= kition_kit::fonts::Asked::TRIES {
            return;
        }
        match host.request::<FontsList>(&Empty {}) {
            Ok(list) => {
                self.listed = true;
                D::set_font_families(&list.font_families);
            }
            Err(_) => self.list_failures += 1,
        }
    }

    /// Asks `host` for those of `uses` it was not asked for, and gives the engine what it lends,
    /// all at once (engine contract E9b). A host that fails is a host that lends nothing: the text
    /// keeps the kit's own fonts, and the next use asks again. Answers whether there was anything new
    /// to ask and the host answered all of it.
    fn lend<D: KitDocument>(&mut self, host: Option<&Host>, uses: &[kition_kit::fonts::FontUse]) -> bool {
        let Some(host) = host.filter(|host| host.serves(HOST_SERVICE_FONTS)) else { return false };
        let wanted = self.asked.take(uses);
        if wanted.is_empty() {
            return false;
        }
        let Ok(answer) = host.request::<FontsMatch>(&FontsMatchParams { font_families: wanted.clone() }) else {
            self.asked.failed(&wanted);
            return false;
        };
        // Each file once, with the faces lent from it: a collection's faces share its bytes.
        let mut lent: Vec<(String, u64, Vec<u32>)> = Vec::new();
        for face in answer.faces {
            match lent.iter_mut().find(|(font, ..)| *font == face.font) {
                Some((_, _, indices)) => indices.push(face.index),
                None => lent.push((face.font, face.byte_length, vec![face.index])),
            }
        }
        // A file too large to read is not one the host failed: asking again would not change it.
        lent.retain(|(_, byte_length, _)| *byte_length <= LENT_FONT_LIMIT);
        let asked = lent.len();
        let files: Vec<kition_kit::fonts::FontFile> = lent
            .into_iter()
            .filter_map(|(font, byte_length, indices)| {
                Some(kition_kit::fonts::FontFile { bytes: read_lent_font(host, &font, byte_length)?, indices })
            })
            .collect();
        let failed = files.len() < asked;
        if failed {
            self.asked.failed(&wanted);
        }
        if !files.is_empty() {
            D::add_fonts(files);
        }
        !failed
    }

    /// Has the host lend what `document` uses, and then what it uses besides, now that it knows
    /// which families the host can lend and which it did (the stand-in of a family it has not), until
    /// there is nothing new to ask for.
    fn settle<D: KitDocument>(&mut self, host: Option<&Host>, document: &mut D) {
        self.list::<D>(host);
        let mut came = false;
        for _ in 0..FONT_ROUNDS {
            if !self.lend::<D>(host, &document.font_families()) {
                break;
            }
            came = true;
        }
        if came {
            document.resources_came();
        }
    }
}

/// How often one document is asked again which fonts it uses, after the host lent some: more than
/// the stand-ins an engine tries for one family.
const FONT_ROUNDS: usize = 16;

/// How long a command, an export or an opening waits for the files it needs that are on their way.
const RESOURCES_WAIT: std::time::Duration = std::time::Duration::from_secs(60);
/// How long a command that only reads does: an agent runs many of them one after another.
const READ_WAIT: std::time::Duration = std::time::Duration::from_secs(3);
/// How long a preview does: its request itself has 30 seconds (Kit Process Protocol section 11).
const PREVIEW_WAIT: std::time::Duration = std::time::Duration::from_secs(20);

/// The most bytes one lent font file may have: a font collection larger than this is not read.
const LENT_FONT_LIMIT: u64 = 256 << 20;

/// The whole font file `font` names (`fonts.read`, chunk by chunk), or `None` when the host
/// fails a read. The caller leaves out a file larger than [`LENT_FONT_LIMIT`].
fn read_lent_font(host: &Host, font: &str, byte_length: u64) -> Option<Vec<u8>> {
    let mut bytes = Vec::with_capacity(usize::try_from(byte_length).ok()?);
    while (bytes.len() as u64) < byte_length {
        let length = (byte_length - bytes.len() as u64).min(FILE_CHUNK as u64);
        let read = host.request::<FontsRead>(&FontsReadParams { font: font.to_owned(), offset: bytes.len() as u64, length }).ok()?;
        let chunk = base64::decode(&read.data)?;
        if chunk.is_empty() {
            break;
        }
        bytes.extend(chunk);
    }
    (bytes.len() as u64 == byte_length).then_some(bytes)
}

type RunAs<D> = fn(&mut D, &str, Value, &kition_kit::kdm::Origin) -> Result<Value, String>;

/// The origin an agent's command runs as: for the person the host serves (KHP A11), labelled with
/// the agent's own name when the host gives it (`originLabel`, Kit Process Protocol section 6).
fn agent_origin(label: Option<&str>) -> kition_kit::kdm::Origin {
    let origin = kition_kit::kdm::Origin::agent(HOST_PERSON);
    match label {
        Some(label) => origin.with_label(label),
        None => origin,
    }
}

/// Who a command runs as: the person, an agent acting for them (KHP A11), or a host feature
/// (origin `system`, its label).
#[derive(Clone, Copy)]
enum Acting<'a> {
    Person,
    /// An agent, with its own name when the host gives it (`originLabel`).
    Agent(Option<&'a str>),
    System(&'a str),
}

/// How kition-headless runs every document (engine contract E22): the host owns every file.
const HOSTING: kition_kit::host::Hosting = kition_kit::host::Hosting { files_only: true };

/// A document the engine just opened or created, told how the host runs it.
fn hosted<D: KitDocument>(mut doc: D) -> D {
    doc.hosted(&HOSTING);
    doc
}

/// The person a headless kit's host acts for. An agent's calls run as `agent` with this principal
/// (KHP A11), so they are recorded as the agent's and undo in the agent's scope (KitModel M12a).
pub const HOST_PERSON: &str = "person:local";

/// The engine's reads of the files a document refers to (E5) and of granted handles (E15),
/// answered by the host: a path is resolved against the document being served
/// (`storage.resolve`) and read by the handle it answers (`storage.read`).
#[derive(Default)]
struct Lent {
    host: Mutex<Option<Host>>,
    /// The handle of the document the engine is serving now.
    document: Mutex<Option<String>>,
    /// `(document handle, path)` to the handle `storage.resolve` answered.
    resolved: Mutex<HashMap<(String, String), String>>,
}

impl Lent {
    fn host(&self) -> Result<Host, String> {
        self.host.lock().unwrap_or_else(PoisonError::into_inner).clone().ok_or_else(|| "this host lends no files".to_owned())
    }

    /// The handle the host gives for `path` in the current document.
    fn handle(&self, path: &str) -> Result<String, String> {
        self.look_up(path)?.map_err(|error| refusal(path, &error))
    }

    /// [`Lent::handle`], with the host's answer as it gave it: the outer error is one the host
    /// was never asked about (no host, no document).
    fn look_up(&self, path: &str) -> Result<Result<String, RpcError>, String> {
        if kition_kit::host::is_handle(path) {
            return Ok(Ok(path.to_owned()));
        }
        let document =
            self.document.lock().unwrap_or_else(PoisonError::into_inner).clone().ok_or_else(|| format!("{path}: this document lends no files"))?;
        let key = (document.clone(), path.to_owned());
        if let Some(handle) = self.resolved.lock().unwrap_or_else(PoisonError::into_inner).get(&key) {
            return Ok(Ok(handle.clone()));
        }
        let answer = self.host()?.request::<FilesResolve>(&FilesResolveParams { document_id: None, file: Some(document), link: path.to_owned() });
        Ok(answer.map(|stat| {
            self.resolved.lock().unwrap_or_else(PoisonError::into_inner).insert(key, stat.handle.clone());
            stat.handle
        }))
    }

    /// `kition_kit::host::exists`: `false` only when the host answers `file_not_found` (Kit Process
    /// Protocol section 10), which it does only for a path that passes every check; any other
    /// error, a refusal among them, is the host's error.
    fn exists(&self, path: &str) -> Result<bool, String> {
        match self.look_up(path)? {
            Ok(_) => Ok(true),
            Err(error) if error.reason() == Some(ErrorReason::FileNotFound) => Ok(false),
            Err(error) => Err(refusal(path, &error)),
        }
    }

    fn size(&self, path: &str) -> Result<u64, String> {
        let handle = self.handle(path)?;
        let host = self.host()?;
        match host.stat(&handle).map_err(|error| refusal(path, &error))?.size {
            Some(size) => Ok(size),
            None => host.read_range(&handle, 0, 0).map(|(_, size)| size).map_err(|error| refusal(path, &error)),
        }
    }

    fn read_range(&self, path: &str, offset: u64, len: usize) -> Result<Vec<u8>, String> {
        let handle = self.handle(path)?;
        let host = self.host()?;
        let mut out = Vec::with_capacity(len.min(kition_kit_server::protocol::FILE_CHUNK));
        while out.len() < len {
            let (bytes, size) =
                host.read_range(&handle, offset + out.len() as u64, (len - out.len()) as u64).map_err(|error| refusal(path, &error))?;
            let done = bytes.is_empty() || offset + (out.len() + bytes.len()) as u64 >= size;
            out.extend(bytes);
            if done {
                break;
            }
        }
        Ok(out)
    }
}

/// A host's refusal as the engine reads it: its detail, else its message.
fn refusal(path: &str, error: &RpcError) -> String {
    let detail = error.data.as_ref().and_then(|data| data.get("detail")).and_then(Value::as_str).unwrap_or(&error.message);
    format!("{path}: {detail}")
}

/// [`Lent`] as the SDK's lender of paths and of handles.
struct Lender(Arc<Lent>);

impl kition_kit::host::LentFiles for Lender {
    fn size(&self, path: &str) -> Result<u64, String> {
        self.0.size(path)
    }

    fn read_range(&self, path: &str, offset: u64, len: usize) -> Result<Vec<u8>, String> {
        self.0.read_range(path, offset, len)
    }

    fn exists(&self, path: &str) -> Result<bool, String> {
        self.0.exists(path)
    }
}

impl kition_kit::host::HandleFiles for Lender {
    fn size(&self, handle: &str) -> Result<u64, String> {
        self.0.size(handle)
    }

    fn read_range(&self, handle: &str, offset: u64, len: usize) -> Result<Vec<u8>, String> {
        self.0.read_range(handle, offset, len)
    }
}

/// Whether a command id fits the protocol's pattern (`group.name`, lowercase first letter).
fn is_protocol_id(id: &str) -> bool {
    let ok = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let mut segments = id.split('.');
    segments.next().is_some_and(|first| first.starts_with(|c: char| c.is_ascii_lowercase()) && first.chars().all(ok))
        && segments.all(|s| !s.is_empty() && s.chars().all(ok))
}

/// Whether a command's parameters, as documented or as given, name a file or folder.
fn touches_files(notation: Option<&str>, params: Option<&Map<String, Value>>) -> bool {
    let named = |key: &str| FILE_PARAMS.iter().any(|file| file.eq_ignore_ascii_case(key));
    if params.is_some_and(|params| params.keys().any(|key| named(key))) {
        return true;
    }
    let Some(notation) = notation else { return false };
    // `{path?, paths: [..], "folder":...}`: any word followed by `?`, `:` or `,` or `}`.
    let mut word = String::new();
    for c in notation.chars().chain(std::iter::once(' ')) {
        if c.is_ascii_alphanumeric() || c == '_' {
            word.push(c);
            continue;
        }
        if !word.is_empty() && matches!(c, '?' | ':' | ',' | '}' | '"' | ' ' | '|') && named(&word) {
            return true;
        }
        word.clear();
    }
    false
}

/// Whether a command names files. With a schema, a parameter does when its schema is typed `file`
/// (KHP A28), whatever its name: `target` may be a table field and `path` a place in the document.
/// This server resolves no file parameter (A29), so such a command stays off the agent's list.
/// Without a schema, the parameter notes' names are the only guess there is.
fn names_files(command: &KitCommand) -> bool {
    match &command.schema {
        Some(schema) => !kition_kit::schema::file_params(schema).is_empty(),
        None => touches_files(command.params.as_deref(), None),
    }
}

/// What `command.execute` answers when a command names files the agent may not name.
const NAMES_FILES: &str = "commands that name files are not available to the agent; the host opens and saves documents";

/// The one gate every way a caller runs a command passes (KHP A28, A29, §10.6): `command.execute`,
/// each `command` operation of `model.batch`, and every step a kit's own batch, macro, or script
/// command dispatches through [`kition_kit::dispatch::may_run`] while either runs. It holds the
/// document's commands as they were when the call began.
#[derive(Clone)]
struct CommandGate {
    role: Role,
    commands: Vec<KitCommand>,
    sandboxed: Vec<String>,
    editor_only: Vec<(String, String)>,
    opened: Vec<String>,
    /// The kit's tool-id prefixes by type: a refused parameter that names objects says its id form.
    id_prefixes: kition_kit::schema::IdPrefixes,
}

impl CommandGate {
    fn new(kit: &KitInfo, commands: Vec<KitCommand>, role: Role) -> Self {
        Self {
            role,
            commands,
            sandboxed: kit.sandboxed.clone(),
            editor_only: kit.editor_only.clone(),
            opened: kit.opened.clone(),
            id_prefixes: std::collections::BTreeMap::new(),
        }
    }

    /// The gate, its refusals of a parameter that names objects stating the id form of their types
    /// (`prefixes`, the kit's `toolId.prefix` by type).
    fn with_id_prefixes(mut self, prefixes: Option<&kition_kit::schema::IdPrefixes>) -> Self {
        if let Some(prefixes) = prefixes {
            self.id_prefixes = prefixes.clone();
        }
        self
    }

    fn rules(&self) -> KitInfo {
        KitInfo { sandboxed: self.sandboxed.clone(), editor_only: self.editor_only.clone(), opened: self.opened.clone(), ..KitInfo::default() }
    }

    /// The parameters of `command` an agent is not offered, and the written form the kit declares
    /// for it ([`kition_kit::schema::agent_withheld`]).
    fn withheld(&self, command: &str) -> (Vec<String>, Option<String>) {
        let declared: Map<String, Value> = self
            .editor_only
            .iter()
            .map(|(key, instead)| (key.clone(), Value::String(instead.clone())))
            .chain(self.opened.iter().map(|key| (key.clone(), Value::Bool(false))))
            .collect();
        kition_kit::schema::agent_withheld(&serde_json::json!({ "editorOnly": declared }), command)
    }

    /// Whether this caller is offered `command`: listed (no file it may not name), and for the
    /// agent not a person's (`agent.editorOnly`).
    fn offered(&self, rules: &KitInfo, command: &KitCommand) -> bool {
        rules.listed(command) && (self.role != Role::Agent || rules.offers_agent(&command.id))
    }

    /// The part of the check that does not read parameter values: the command exists and this
    /// caller may run it. A batch checks every command operation so before anything runs.
    fn allowed(&self, command: &str, params: &Value) -> Result<&KitCommand, Refusal> {
        let rules = self.rules();
        let Some(spec) = self.commands.iter().find(|candidate| candidate.id == command) else {
            let offered: Vec<&KitCommand> = self.commands.iter().filter(|candidate| self.offered(&rules, candidate)).collect();
            return Err(Refusal::new(RefusalCode::UnknownCommand, command, unknown_command(command, &offered)));
        };
        if !rules.listed(spec) || (!rules.is_sandboxed(command) && spec.schema.is_none() && touches_files(None, params.as_object())) {
            return Err(Refusal::new(RefusalCode::NotAllowed, command, NAMES_FILES));
        }
        if self.role == Role::Agent
            && let Some(instead) = rules.editor_only(command)
        {
            return Err(Refusal::new(
                RefusalCode::NotAllowed,
                command,
                format!("`{command}` is the editor's, not an agent's command (agent.editorOnly){}", kition_kit::schema::editor_only_instead(instead)),
            ));
        }
        Ok(spec)
    }
}

impl Gate for CommandGate {
    fn role(&self) -> Role {
        self.role
    }

    /// [`CommandGate::allowed`], then the parameters its schema states (KHP A5, A18), by
    /// [`kition_kit::schema::call_refusal`], the check a kit's binding applies with
    /// `refuse_call`: a key the schema does not name is refused first, in the words of
    /// `refuse_unknown`, so a misspelt required key is named rather than reported missing; a
    /// command whose top level is open (`open_params`) takes any key.
    fn check(&self, command: &str, params: &Value) -> Result<(), Refusal> {
        let spec = self.allowed(command, params)?;
        let Some(schema) = &spec.schema else { return Ok(()) };
        // An agent is told only the members it is offered, and the one form to write.
        let (withheld, form) = if self.role == Role::Agent { self.withheld(command) } else { (Vec::new(), None) };
        let withheld: Vec<&str> = withheld.iter().map(String::as_str).collect();
        match kition_kit::schema::call_refusal(command, schema, params, spec.open_params, &withheld, form.as_deref()) {
            None => Ok(()),
            Some(kition_kit::schema::CallRefusal::Unknown(message)) => {
                let errors = kition_kit::schema::unknown_key(schema, params, &message).into_iter().collect();
                Err(Refusal { errors, ..Refusal::new(RefusalCode::InvalidParams, command, message) })
            }
            Some(kition_kit::schema::CallRefusal::Params(errors)) => {
                let errors = kition_kit::schema::with_id_forms(schema, errors, &self.id_prefixes);
                let message = errors.first().map(|first| first.message.clone()).unwrap_or_default();
                Err(Refusal { errors, ..Refusal::new(RefusalCode::InvalidParams, command, message) })
            }
        }
    }
}

/// A refusal of the gate as the protocol error `command.execute` answers for it, with `detail`.
fn refusal_error(refusal: &Refusal, detail: String) -> RpcError {
    match refusal.code {
        RefusalCode::UnknownCommand => RpcError::kit_detail(ErrorReason::CommandNotFound, detail),
        RefusalCode::NotAllowed => RpcError::kit_detail(ErrorReason::CommandDisabled, detail),
        RefusalCode::InvalidParams if refusal.errors.is_empty() => RpcError::kit_detail(ErrorReason::InvalidParams, detail),
        RefusalCode::InvalidParams => RpcError::kit_data(ErrorData {
            reason: ErrorReason::InvalidParams,
            detail: Some(detail),
            errors: Some(refusal.errors.iter().map(|error| serde_json::to_value(error).unwrap_or(Value::Null)).collect()),
            step: None,
        }),
    }
}

/// Runs `run` (one command) under `gate`, which holds for what the engine dispatches while it
/// runs: its error as `command.execute` answers it, a refusal of the gate's included.
fn run_gated(gate: CommandGate, run: impl FnOnce() -> Result<Value, String>) -> Result<Value, RpcError> {
    dispatch::with_gate(Arc::new(gate), run).map_err(|message| match dispatch::take_refusal() {
        Some(refusal) => nested_refusal(&refusal),
        None => command_error(message),
    })
}

/// Runs `command` on `doc` as `command.execute` runs it for the gate's caller: the gate's checks
/// (the command is listed and offered, its parameters are those its schema states), then the
/// command as `origin` when the kit runs commands as an origin, and the error `command.execute`
/// answers when it fails.
fn execute_gated<D: KitDocument>(
    gate: CommandGate,
    doc: &mut D,
    run_as: Option<RunAs<D>>,
    command: &str,
    params: Value,
    origin: &kition_kit::kdm::Origin,
) -> Result<Value, RpcError> {
    gate.check(command, &params).map_err(|refusal| refusal_error(&refusal, refusal.message.clone()))?;
    run_gated(gate, || match run_as {
        Some(run) => run(doc, command, params, origin),
        None => doc.execute(command, params),
    })
}

/// A refusal inside a command the caller may run (a step the kit's own dispatcher was refused),
/// naming the step's command.
fn nested_refusal(refusal: &Refusal) -> RpcError {
    refusal_error(refusal, format!("`{}`: {}", refusal.command, refusal.message))
}

/// A refused `command` operation of a batch: what `command.execute` answers for the command,
/// with the object model's `data.model` (`{ code, index, message }`, KHP A18 codes).
fn batch_refusal(refusal: &Refusal, index: Option<usize>) -> RpcError {
    let message = format!("`{}`: {}", refusal.command, refusal.message);
    let mut error = refusal_error(refusal, message.clone());
    if let Some(Value::Object(data)) = error.data.as_mut() {
        data.insert("model".into(), json!({ "code": refusal.code.as_str(), "index": index, "message": message }));
    }
    error
}

/// Who a batch runs for, by its `origin` (`kition_kdm::batch::parse_origin`): the agent, or else
/// the person (a person's, an extension's or a script's batch).
fn batch_role(request: &Value) -> Role {
    if request["origin"]["kind"] == "agent" { Role::Agent } else { Role::Person }
}

/// The batch's `command` operations: index, id, and parameters.
fn command_ops(request: &Value) -> Vec<(usize, String, Value)> {
    let ops = request["ops"].as_array().map(Vec::as_slice).unwrap_or_default();
    ops.iter()
        .enumerate()
        .filter(|(_, op)| op["op"] == "command")
        .filter_map(|(index, op)| Some((index, op["id"].as_str()?.to_owned(), op.get("params").cloned().unwrap_or_else(|| json!({})))))
        .collect()
}

/// What [`KitDocument::command_fonts`] is asked before a batch: each command it runs, and once the
/// batch itself (`model.batch`, its request being the parameters) for operations that are no command.
fn batch_fonts_asked(request: &Value) -> Vec<(&str, &Value)> {
    let ops = request["ops"].as_array().map(Vec::as_slice).unwrap_or_default();
    let is_command = |op: &&Value| op["op"] == "command";
    let mut asked: Vec<_> =
        ops.iter().filter(is_command).filter_map(|op| Some((op["id"].as_str()?, op.get("params").unwrap_or(&Value::Null)))).collect();
    if !ops.iter().all(|op| is_command(&op)) {
        asked.push(("model.batch", request));
    }
    asked
}

/// An optional base64 parameter, decoded.
fn base64_param(params: &Value, key: &str) -> Result<Option<Vec<u8>>, RpcError> {
    match params.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => base64::decode(text).map(Some).ok_or_else(|| RpcError::invalid_params(format!("`{key}` is not base64"))),
        Some(_) => Err(RpcError::invalid_params(format!("`{key}` is a base64 string"))),
    }
}

/// An engine's error message as a protocol error.
/// `CommandNotFound`'s detail, at most three ids: the commands with a keyword holding every word
/// of the id first (`layer.delete` finds the command whose keywords say "delete layers"), then the
/// ids that go on from it (`table.delete`: `table.deleteTable`), then the closest listed ids by edit distance and the commands whose title holds a word of the id (KHP
/// A18).
fn unknown_command(command: &str, offered: &[&KitCommand]) -> String {
    let wanted = command.to_ascii_lowercase();
    let words: Vec<&str> = wanted.split(|c: char| !c.is_ascii_alphanumeric()).filter(|word| word.len() >= 3).collect();
    let mut picks: Vec<&str> = offered
        .iter()
        .filter(|candidate| {
            !words.is_empty() && candidate.keywords.iter().any(|keyword| words.iter().all(|word| keyword.to_ascii_lowercase().contains(word)))
        })
        .map(|candidate| candidate.id.as_str())
        .take(3)
        .collect();
    let distance = |id: &str| if id.starts_with(&wanted) { 0 } else { edit_distance(&wanted, id) };
    let mut scored: Vec<(usize, &str)> =
        offered.iter().map(|candidate| (distance(&candidate.id.to_ascii_lowercase()), candidate.id.as_str())).collect();
    scored.sort_unstable();
    let limit = wanted.len().max(4) / 2;
    for (_, id) in scored.iter().filter(|(distance, _)| *distance <= limit) {
        if picks.len() >= 3 {
            break;
        }
        if !picks.contains(id) {
            picks.push(id);
        }
    }
    for candidate in offered {
        if picks.len() >= 3 {
            break;
        }
        let title = candidate.title.to_ascii_lowercase();
        if !picks.contains(&candidate.id.as_str()) && words.iter().any(|word| title.contains(word)) {
            picks.push(&candidate.id);
        }
    }
    if picks.is_empty() {
        format!("no command `{command}`; search the kit's commands for the right id")
    } else {
        format!("no command `{command}`; did you mean {}?", picks.iter().map(|id| format!("`{id}`")).collect::<Vec<_>>().join(", "))
    }
}

fn edit_distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut previous = row.first().copied().unwrap_or(0);
        if let Some(first) = row.first_mut() {
            *first = i + 1;
        }
        for (j, cb) in b.iter().enumerate() {
            let above = row.get(j + 1).copied().unwrap_or(0);
            let left = row.get(j).copied().unwrap_or(0);
            let cost = usize::from(ca != *cb);
            let value = (previous + cost).min(above + 1).min(left + 1);
            previous = above;
            if let Some(cell) = row.get_mut(j + 1) {
                *cell = value;
            }
        }
    }
    row.last().copied().unwrap_or(0)
}

/// `invalid_params` for a refusal of the call's parameters that does not say which one is wrong:
/// `data.errors` names the params as a whole (the pointer `""`), so a client tells it from a command
/// that failed (Kit Process Protocol section 10).
fn params_refused(message: &str) -> RpcError {
    RpcError::kit_data(ErrorData {
        reason: ErrorReason::InvalidParams,
        detail: Some(message.to_owned()),
        errors: Some(vec![json!({ "path": "", "message": message })]),
        step: None,
    })
}

/// How an engine's own message begins when it refuses the call's parameters and gives no typed
/// reason: the words the kits' engines share.
const PARAMS_WORDS: [&str; 2] = ["invalid parameters for `", "invalid-params: "];

/// The error of a command that did not run: the reason the kit gave (`kition_kit::failure`), else
/// its refusal of the call's parameters (`kition_kit::schema::refusal`); only a message that
/// carries neither is read by its wording. One that says nothing of the parameters either is a
/// command that failed: `invalid_params` without `data.errors`.
fn command_error(message: String) -> RpcError {
    if let Some((text, reason)) = kition_kit::failure::parse_failure(&message) {
        let reason = match reason {
            kition_kit::failure::CommandFailure::NotFound => ErrorReason::CommandNotFound,
            kition_kit::failure::CommandFailure::Disabled => ErrorReason::CommandDisabled,
            kition_kit::failure::CommandFailure::InvalidParams => return params_refused(text),
        };
        return RpcError::kit_detail(reason, text);
    }
    // An engine's refusal of the call's parameters (`kition_kit::schema::refusal`).
    if let Some((detail, errors)) = kition_kit::schema::parse_refusal(&message) {
        return RpcError::kit_data(ErrorData {
            reason: ErrorReason::InvalidParams,
            detail: Some(detail.to_owned()),
            errors: Some(errors.iter().map(|error| serde_json::to_value(error).unwrap_or(Value::Null)).collect()),
            step: None,
        });
    }
    if PARAMS_WORDS.iter().any(|words| message.starts_with(words)) {
        return params_refused(&message);
    }
    let lower = message.to_ascii_lowercase();
    if lower.contains("unknown command") || lower.contains("no such command") {
        RpcError::kit_detail(ErrorReason::CommandNotFound, message)
    } else if lower.contains("disabled") || lower.contains("not enabled") || lower.contains("not available") {
        RpcError::kit_detail(ErrorReason::CommandDisabled, message)
    } else {
        RpcError::kit_detail(ErrorReason::InvalidParams, message)
    }
}

/// Whether `command` hands over a file or a picture of the document, which would stay wrong when it
/// was made without a font.
fn writes_out(command: &str) -> bool {
    ["file.export", "file.print", "file.render", "file.package"].iter().any(|name| command.starts_with(name))
}

/// All requests for files during a call share its start time, including steps of a plan.
fn command_deadline(started: Instant, command: &str, reads: bool) -> Instant {
    started + if reads && !writes_out(command) { READ_WAIT } else { RESOURCES_WAIT }
}

/// RGBA8 as a PNG.
fn encode_png(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, RpcError> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|error| RpcError::internal(error.to_string()))?;
        writer.write_image_data(rgba).map_err(|error| RpcError::internal(error.to_string()))?;
    }
    Ok(out)
}

impl<D: KitDocument + Send + 'static> Headless<D> {
    pub fn new(kit: KitInfo) -> Self {
        let resources = Arc::new(PackageFiles::new(kit.resources.clone()));
        Self {
            kit,
            host: None,
            lent: Arc::default(),
            docs: Vec::new(),
            next: 1,
            plans: HashMap::new(),
            next_plan: 0,
            model: None,
            data: None,
            run_as: None,
            file_identity: None,
            oldest_kition: None,
            id_prefixes: None,
            fonts: LentFonts::default(),
            resources,
            _doc: PhantomData,
        }
    }

    /// Serves `file.identity` and `file.fork` (Kit Process Protocol section 5.6):
    /// [`FileIdentity::NotEmbedded`] for a kit whose files embed no KDM state,
    /// [`FileIdentity::Embedded`] with where its container keeps one.
    pub fn with_file_identity(mut self, identity: FileIdentity) -> Self {
        self.file_identity = Some(identity);
        self
    }

    /// The oldest Kition the kit works with, 0.2.12 as `[0, 2, 12]`: the one that first knew what the kit's
    /// manifest or object model says. An older one is told so when it starts the kit, and which to update
    /// to (Kit Process Protocol section 4). A kit that says nothing works with each.
    #[must_use]
    pub fn with_oldest_kition(mut self, version: KitionVersion) -> Self {
        self.oldest_kition = Some(version);
        self
    }

    /// Reads the kit's tool-id prefixes from the object model's schema of document `index`, once
    /// ([`Headless::id_prefixes`]); a kit without an object model has none.
    fn read_id_prefixes(&mut self, index: usize) {
        if self.id_prefixes.is_some() {
            return;
        }
        let Some(read) = self.model.as_ref().map(|hooks| hooks.kdm_state) else { return };
        let Some(open) = self.docs.get_mut(index) else { return };
        if let Ok(kdm_state) = read(&mut open.doc, &mut open.exchange) {
            self.id_prefixes = Some(kition_kit::schema::tool_id_prefixes(kdm_state.schema()));
        }
    }

    /// Has the host lend what document `index` uses and it was not asked for ([`LentFonts::lend`]):
    /// once the document opened and after each command that changed it, as the page's editor does.
    fn borrow_fonts(&mut self, index: usize) {
        let Some(open) = self.docs.get_mut(index) else { return };
        self.fonts.settle(self.host.as_ref(), &mut open.doc);
    }

    /// Has the host lend what `commands` on document `index` need while they run
    /// (`KitDocument::command_fonts`), before any of them does, and gives the engine the files of the
    /// kit's package they need. One that measures text and cannot have its files is refused: it would
    /// store places that are wrong wherever the files are there.
    fn borrow_command_fonts<'a>(
        &mut self,
        index: usize,
        commands: impl IntoIterator<Item = (&'a str, &'a Value)>,
        until: Instant,
    ) -> Result<(), RpcError> {
        let Some(open) = self.docs.get_mut(index) else { return Ok(()) };
        let uses: Vec<_> = commands.into_iter().flat_map(|(command, params)| open.doc.command_fonts(command, params)).collect();
        if uses.is_empty() {
            return Ok(());
        }
        if self.fonts.lend::<D>(self.host.as_ref(), &uses) {
            open.doc.resources_came();
        }
        self.resources.settle(self.host.as_ref(), &mut open.doc, until).map(|_| ()).map_err(|missing| missing.error("the document was not changed"))
    }

    /// Runs `read`, which changes nothing, on document `index` once the files the document needs are
    /// here, and again each time it asked for another that then came: what it drew or wrote without it
    /// is not answered. Answers with the last try what it still lacks.
    fn with_resources<T>(
        &mut self,
        index: usize,
        until: Instant,
        mut read: impl FnMut(&mut D) -> Result<T, RpcError>,
    ) -> Result<(T, Option<Missing>), RpcError> {
        let document = || RpcError::kit(ErrorReason::DocumentNotFound);
        let open = self.docs.get_mut(index).ok_or_else(document)?;
        let mut missing = self.resources.settle(self.host.as_ref(), &mut open.doc, until).err();
        let mut answer = self.resources.run_with_background(self.host.as_ref(), &mut open.doc, until, &mut read)?;
        for _ in 0..FONT_ROUNDS {
            if missing.is_some() {
                break;
            }
            let open = self.docs.get_mut(index).ok_or_else(document)?;
            match self.resources.settle(self.host.as_ref(), &mut open.doc, until) {
                Ok(false) => break,
                Ok(true) => answer = read(&mut open.doc)?,
                Err(left) => missing = Some(left),
            }
        }
        Ok((answer, missing))
    }

    /// The object model's methods (`KitBackend::model`).
    fn model_answer(&mut self, method: &str, params: Value) -> Result<Value, RpcError> {
        if method == "model.readBlob" {
            let id = params["documentId"].as_str().ok_or_else(|| RpcError::invalid_params("documentId required"))?;
            let index = self.position(id)?;
            let unavailable = || json!({"available": false, "reason":"missing"});
            let Some(source) = self.docs.get(index).and_then(|open| open.doc.blob_source()) else { return Ok(unavailable()) };
            let Some(bytes) = params["hash"].as_str().and_then(|hash| source.get(hash)) else { return Ok(unavailable()) };
            let offset = params["offset"].as_u64().and_then(|n| usize::try_from(n).ok()).filter(|n| *n <= bytes.len());
            let length = params["length"].as_u64().and_then(|n| usize::try_from(n).ok()).filter(|n| *n <= 1024 * 1024);
            let (Some(offset), Some(length)) = (offset, length) else { return Err(RpcError::invalid_params("invalid blob range")) };
            return Ok(
                json!({"available":true,"size":bytes.len(),"data":base64::encode(&bytes[offset..offset.saturating_add(length).min(bytes.len())])}),
            );
        }
        if method == "model.derived" {
            return self.model_derived(&params);
        }
        if method == "model.carried" {
            return self.model_carried(&params);
        }
        if DOCUMENT_DATA_FEATURES.contains(&method) {
            return self.document_data(method, &params);
        }
        let Some(hooks) = &self.model else {
            return Err(RpcError::new(RpcError::METHOD_NOT_FOUND, format!("{} has no object model", self.kit.id)));
        };
        let (describe, batch, open_kdm_state, import, export) = (hooks.describe, hooks.batch, hooks.open, hooks.import, hooks.export);
        let open_draft = hooks.open_draft;
        let kdm_state = hooks.kdm_state;
        let (add_blobs, blobs_since) = (hooks.add_blobs, hooks.blobs_since);
        if method == "model.open" {
            let open_kdm_state = open_kdm_state.ok_or_else(|| self.no_kdm_open())?;
            return self.open_kdm_state(open_kdm_state, open_draft, &params);
        }
        let id = params.get("documentId").and_then(Value::as_str).ok_or_else(|| RpcError::invalid_params("`documentId` is a string"))?;
        let index = self.position(id)?;
        let file = self.docs.get(index).map(|open| open.file.clone()).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        self.lend_for(file.as_deref());
        if method == "model.batch" {
            self.read_id_prefixes(index);
            self.borrow_command_fonts(index, batch_fonts_asked(&params), Instant::now() + RESOURCES_WAIT)?;
        }
        let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        if BESIDE_THE_FILE.contains(&method) && open.doc.encrypted() {
            return Err(encrypted_refusal());
        }
        let answer = match method {
            "model.describe" => describe(&mut open.doc, &mut open.exchange).map(|mut answer| {
                if open.doc.blob_source().is_some() {
                    answer["blobBytes"] = json!(true);
                }
                answer
            }),
            // Its `command` operations pass the gate `command.execute` applies, for whom the
            // batch runs (its `origin`): every one before anything runs, then each again with the
            // parameters it gets, and what the engine dispatches while one runs.
            "model.batch" if !command_ops(&params).is_empty() => {
                let gate = CommandGate::new(&self.kit, open.doc.commands(), batch_role(&params)).with_id_prefixes(self.id_prefixes.as_ref());
                for (at, command, op_params) in command_ops(&params) {
                    gate.allowed(&command, &op_params).map_err(|refusal| batch_refusal(&refusal, Some(at)))?;
                }
                let answer = dispatch::with_gate(Arc::new(gate), || batch(&mut open.doc, &mut open.exchange, &params, open.read_only));
                return answer.map_err(|error| match dispatch::take_refusal() {
                    Some(refusal) => batch_refusal(&refusal, error.index),
                    None => model_error(&error),
                });
            }
            "model.batch" => batch(&mut open.doc, &mut open.exchange, &params, open.read_only),
            "model.import" => {
                let changes = base64_param(&params, "changes")?.ok_or_else(|| RpcError::invalid_params("`changes` is base64 KDM changes"))?;
                // The media the changes reference (`blobs`, as `model.open` takes them) go in first,
                // as a page's `addBlobs` before `importChanges`. Damaged blobs refuse the call before
                // anything is imported; the document stays open.
                let blobs = base64_param(&params, "blobs")?.unwrap_or_default();
                if !blobs.is_empty() {
                    add_blobs(&mut open.doc, &blobs).map_err(|message| RpcError::invalid_params(format!("`blobs`: {message}")))?;
                }
                return match import(&mut open.doc, &changes) {
                    Ok(()) => Ok(json!({})),
                    Err(message) => {
                        // The engine may hold part of what it refused: the document is closed.
                        self.docs.remove(index);
                        let mut error = RpcError::kit_detail(ErrorReason::InvalidParams, format!("the kit refused the changes: {message}"));
                        if let Some(Value::Object(data)) = error.data.as_mut() {
                            data.insert("refused".into(), Value::Bool(true));
                        }
                        Err(error)
                    }
                };
            }
            "model.touchedObjects" => {
                let batches = params["batches"].as_array().ok_or_else(|| RpcError::invalid_params("batches must be an array"))?;
                let bytes = batches
                    .iter()
                    .map(|batch| batch.as_str().and_then(base64::decode).ok_or_else(|| RpcError::invalid_params("each batch must be base64")))
                    .collect::<Result<Vec<_>, _>>()?;
                let result =
                    LiveRequest::TouchedObjects(bytes).through(|key| export(&mut open.doc, key), str::to_owned).map_err(RpcError::invalid_params)?;
                let objects: Vec<Vec<String>> = serde_json::from_slice(&result).map_err(|e| RpcError::internal(e.to_string()))?;
                Ok(json!({ "objects": objects }))
            }
            "model.liveStart" | "model.liveReceive" | "model.liveAccept" => {
                let seq = params["seq"].as_u64().ok_or_else(|| RpcError::invalid_params("a live sequence is an unsigned integer"))?;
                let mut moves = Vec::<kition_kit::axis::AxisMove>::new();
                let request = if method == "model.liveStart" {
                    LiveRequest::Start(seq)
                } else {
                    let changes = base64_param(&params, "changes")?.ok_or_else(|| RpcError::invalid_params("missing live changes"))?;
                    if method == "model.liveReceive" {
                        if let Some(value) = params.get("axisMoves") {
                            moves = serde_json::from_value(value.clone()).map_err(|e| RpcError::invalid_params(e.to_string()))?;
                            for movement in &moves {
                                movement.validate().map_err(RpcError::invalid_params)?;
                            }
                        }
                        if let Some(blobs) = base64_param(&params, "blobs")? {
                            add_blobs(&mut open.doc, &blobs).map_err(RpcError::invalid_params)?;
                        }
                        kition_kit::session::__live_receive(&open.doc, seq, &changes)
                    } else {
                        LiveRequest::Accept(seq, changes)
                    }
                };
                request.through(|key| import(&mut open.doc, key), str::to_owned).map_err(RpcError::invalid_params)?;
                if !moves.is_empty() {
                    open.doc.remote_axis_moves(&moves);
                }
                Ok(json!({}))
            }
            "model.export" | "model.liveExport" => {
                let since = base64_param(&params, "since")?.unwrap_or_default();
                let changes = if method == "model.liveExport" {
                    LiveRequest::Export.through(|key| export(&mut open.doc, key), str::to_owned)
                } else {
                    export(&mut open.doc, &since)
                }
                .map_err(RpcError::internal)?;
                // The blobs a KDM state at `since` needs for them, so the changes open elsewhere whole.
                let blobs = if method == "model.liveExport" && changes.is_empty() {
                    Vec::new()
                } else {
                    blobs_since(&mut open.doc, &since).map_err(RpcError::internal)?
                };
                let mut answer = json!({ "changes": base64::encode(&changes) });
                if method == "model.liveExport" {
                    let batch = kition_kit::session::LiveExport::from_changes::<D>(changes).map_err(|e| RpcError::internal(e.to_string()))?;
                    if !batch.axis_moves.is_empty() {
                        answer["axisMoves"] = json!(batch.axis_moves);
                    }
                }
                if !blobs.is_empty() {
                    answer["blobs"] = Value::String(base64::encode(&blobs));
                }
                return Ok(answer);
            }
            "model.save" => return self.save_bytes(index, params.get("format").and_then(Value::as_str)),
            "model.version" => {
                let kdm_state = kdm_state(&mut open.doc, &mut open.exchange).map_err(|error| model_error(&error))?;
                return Ok(json!({ "version": base64::encode(&kdm_state.version().encode()) }));
            }
            "model.changes" => {
                let since = base64_param(&params, "since")?
                    .ok_or_else(|| RpcError::invalid_params("`since` is a base64 version, as `model.version` answers it"))?;
                let since = kition_kit::kdm::Version::decode(&since).map_err(|error| RpcError::invalid_params(format!("`since`: {error}")))?;
                let kdm_state = kdm_state(&mut open.doc, &mut open.exchange).map_err(|error| model_error(&error))?;
                return Ok(changes_answer(kdm_state, &since));
            }
            _ => return Err(RpcError::new(RpcError::METHOD_NOT_FOUND, format!("method not found: {method}"))),
        };
        answer.map_err(|error| model_error(&error))
    }

    fn host(&self) -> Result<Host, RpcError> {
        self.host.clone().ok_or_else(|| RpcError::kit_detail(ErrorReason::FileNotGranted, "the host serves no files"))
    }

    /// The export formats the manifest declares and the engine writes ([`KitDocument::exports`]).
    fn exports(&self) -> Vec<String> {
        let engine = D::exports();
        self.kit.exports.iter().filter(|format| engine.contains(&format.as_str())).cloned().collect()
    }

    fn format_of(&self, name: &str) -> Option<&str> {
        let extension = name.rsplit_once('.')?.1.to_ascii_lowercase();
        self.kit.formats.iter().find(|(_, extensions)| extensions.contains(&extension)).map(|(id, _)| id.as_str())
    }

    /// `model.derived`: the derived values `names` of the objects `ids`
    /// ([`kition_kit::KitDocument::derived`]), computed now; nothing changes.
    fn model_derived(&self, params: &Value) -> Result<Value, RpcError> {
        let id = params.get("documentId").and_then(Value::as_str).ok_or_else(|| RpcError::invalid_params("`documentId` is a string"))?;
        let index = self.position(id)?;
        let ids: Vec<Value> = params.get("ids").and_then(Value::as_array).cloned().unwrap_or_default();
        let names: Vec<String> =
            params.get("names").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let objects = open.doc.derived(&ids, &names).map_err(RpcError::invalid_params)?;
        Ok(json!({ "objects": objects }))
    }

    /// `model.carried`: what the changes of the objects `ids` carry with them
    /// ([`kition_kit::KitDocument::carried`]) and which of them are no longer shown on their own
    /// (`gone`, [`kition_kit::KitDocument::gone`]), read now; nothing changes.
    fn model_carried(&self, params: &Value) -> Result<Value, RpcError> {
        let id = params.get("documentId").and_then(Value::as_str).ok_or_else(|| RpcError::invalid_params("`documentId` is a string"))?;
        let index = self.position(id)?;
        let ids: Vec<Value> = params.get("ids").and_then(Value::as_array).cloned().unwrap_or_default();
        let changes = params.get("changes").and_then(Value::as_array).cloned().unwrap_or_default();
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let objects = open.doc.carried(&ids, &changes).map_err(RpcError::invalid_params)?;
        let mut answer = json!({ "objects": objects });
        // The objects the changes left in the model but no longer shown on their own.
        let gone = open.doc.gone(&ids, &changes).map_err(RpcError::invalid_params)?;
        if !gone.is_empty() {
            answer["gone"] = json!(gone);
        }
        Ok(answer)
    }

    fn position(&self, id: &str) -> Result<usize, RpcError> {
        let id: u64 = id.parse().map_err(|_| RpcError::kit(ErrorReason::DocumentNotFound))?;
        self.docs.iter().position(|open| open.id == id).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))
    }

    /// Points the lent files at the document of handle `file` before the engine reads any, and
    /// says the host owns every file ([`kition_kit::host::Hosting`], engine contract E22).
    fn lend_for(&self, file: Option<&str>) {
        kition_kit::host::set_hosting(HOSTING);
        *self.lent.document.lock().unwrap_or_else(PoisonError::into_inner) = file.map(str::to_owned);
        kition_kit::host::set_root(None);
        kition_kit::host::set_lender(Some(Box::new(Lender(Arc::clone(&self.lent)))));
        kition_kit::host::set_handles(Some(Box::new(Lender(Arc::clone(&self.lent)))));
    }

    fn info(&self, index: usize) -> Result<DocumentInfo, RpcError> {
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let inspected = open.doc.inspect().unwrap_or(Value::Null);
        Ok(DocumentInfo {
            id: open.id.to_string(),
            name: open.name.clone(),
            title: open.name.clone(),
            format: self.format_of(&open.name).or(self.kit.native()).unwrap_or_default().to_owned(),
            read_only: open.read_only,
            dirty: open.doc.dirty() || open.unsaved,
            can_undo: inspected["canUndo"] == true,
            can_redo: inspected["canRedo"] == true,
            conflict: open.conflict,
            encrypted: open.doc.encrypted(),
        })
    }

    /// The document in the file of handle `file`, read through the host, and the version read.
    fn read(&self, file: &str, name: &str, password: Option<&str>) -> Result<(D, String), RpcError> {
        let read = self.host()?.read(file)?;
        self.lend_for(Some(file));
        // What the engine measures text with while it reads the file is there before it does.
        let first = D::package_resources_to_open(name, &read.bytes);
        self.resources
            .give::<D>(self.host.as_ref(), &first, Instant::now() + RESOURCES_WAIT)
            .map_err(|missing| missing.error("the file was not opened"))?;
        let doc = D::open_with_password(name, &read.bytes, password).map(hosted).map_err(|refusal| match refusal.without(password) {
            OpenError::PasswordRequired => RpcError::kit(ErrorReason::PasswordRequired),
            OpenError::PasswordIncorrect => RpcError::kit(ErrorReason::PasswordIncorrect),
            OpenError::Unreadable(message) => RpcError::kit_detail(ErrorReason::UnsupportedFormat, message),
        })?;
        Ok((doc, read.version))
    }

    /// The kit has no `model.open`: a host makes its drafts as copies of the file. A document that the kit
    /// refuses to open is another answer.
    fn no_kdm_open(&self) -> RpcError {
        RpcError::new(RpcError::METHOD_NOT_FOUND, format!("model.open: {} opens no document from its KDM state", self.kit.id))
    }

    /// `model.open`: a document from a KDM state (`snapshot`, `blobs`, base64), with no file. It is
    /// named `name` (a file name in one of the kit's formats) and is never written unless saved.
    /// `file` is a handle on the file it is a draft of: the engine reads it to keep the file's rules
    /// ([`KdmStatePort::model_open_draft`]), and the document still has no file.
    fn open_kdm_state(&mut self, open: OpenKdmState<D>, open_draft: OpenDraft<D>, params: &Value) -> Result<Value, RpcError> {
        let name = params.get("name").and_then(Value::as_str).ok_or_else(|| RpcError::invalid_params("`name` is the document's file name"))?;
        if name.is_empty() || name.contains(['/', '\\']) || name.starts_with('.') {
            return Err(RpcError::invalid_params("`name` is a plain file name"));
        }
        if self.format_of(name).is_none() {
            return Err(RpcError::kit(ErrorReason::UnsupportedFormat));
        }
        let snapshot = base64_param(params, "snapshot")?.ok_or_else(|| RpcError::invalid_params("`snapshot` is a base64 KDM snapshot"))?;
        let blobs = base64_param(params, "blobs")?.unwrap_or_default();
        self.lend_for(None);
        let opened = match params.get("file") {
            None | Some(Value::Null) => open(name, &snapshot, &blobs),
            Some(file) => {
                let file = file.as_str().ok_or_else(|| RpcError::invalid_params("`file` is a handle"))?;
                let host = self.host()?;
                open_draft(name, &|| host.read(file).map(|read| read.bytes).map_err(|error| error.to_string()), &snapshot, &blobs)
            }
        };
        let doc = opened.map(hosted).map_err(|message| match message.as_str() {
            NO_KDM_OPEN => self.no_kdm_open(),
            _ => RpcError::kit_detail(ErrorReason::UnsupportedFormat, message),
        })?;
        let id = self.next;
        self.next += 1;
        let read_only = params.get("readOnly") == Some(&Value::Bool(true));
        self.docs.push(Open {
            id,
            doc,
            name: name.to_owned(),
            file: None,
            password: None,
            encrypted: None,
            read_only,
            unsaved: true,
            version: None,
            conflict: false,
            exchange: Exchange::new(),
            outputs: Vec::new(),
        });
        self.borrow_fonts(self.docs.len() - 1);
        let info = self.info(self.docs.len() - 1)?;
        Ok(json!({ "documentId": info.id, "title": info.title, "format": info.format, "readOnly": info.read_only }))
    }

    /// `model.reconcileComments` and `model.state` ([`DataHooks`]).
    fn document_data(&mut self, method: &str, params: &Value) -> Result<Value, RpcError> {
        let Some(hooks) = &self.data else {
            return Err(RpcError::new(RpcError::METHOD_NOT_FOUND, format!("{} keeps no document data beside its files", self.kit.id)));
        };
        let (reconcile, state) = (hooks.reconcile, hooks.state);
        let blobs_since = self.model.as_ref().map(|hooks| hooks.blobs_since);
        let id = params.get("documentId").and_then(Value::as_str).ok_or_else(|| RpcError::invalid_params("`documentId` is a string"))?;
        let index = self.position(id)?;
        let file = self.docs.get(index).and_then(|open| open.file.clone());
        self.lend_for(file.as_deref());
        let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        if method == "model.reconcileComments" {
            if open.read_only {
                return Err(RpcError::kit(ErrorReason::RoleForbidden));
            }
            let text = serde_json::to_vec(params.get("part").unwrap_or(&Value::Null)).map_err(|error| RpcError::invalid_params(error.to_string()))?;
            let part =
                kition_kit::kdm::comments_part::parse(&text).map_err(|why| RpcError::invalid_params(format!("`part` is a comments part: {why}")))?;
            let damage = reconcile(&mut open.doc, &part).map_err(|why| RpcError::kit_detail(ErrorReason::InvalidParams, why))?;
            return Ok(json!({ "damage": damage }));
        }
        if open.doc.encrypted() {
            return Err(encrypted_refusal());
        }
        let (snapshot, version) = state(&mut open.doc, &mut open.exchange).map_err(|why| RpcError::kit_detail(ErrorReason::IoError, why))?;
        let blobs = match blobs_since {
            Some(blobs_since) => blobs_since(&mut open.doc, &[]).map_err(|why| RpcError::kit_detail(ErrorReason::IoError, why))?,
            None => Vec::new(),
        };
        Ok(json!({ "snapshot": base64::encode(&snapshot), "blobs": base64::encode(&blobs), "version": base64::encode(&version) }))
    }

    /// `model.save`: the document as file bytes in `format` (the native one by default), without
    /// writing a file; the document stays unsaved.
    fn save_bytes(&mut self, index: usize, format: Option<&str>) -> Result<Value, RpcError> {
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let format = format.or_else(|| self.format_of(&open.name)).or(self.kit.native()).unwrap_or_default().to_owned();
        if !self.kit.saves.contains(&format) {
            return Err(RpcError::kit_detail(ErrorReason::UnsupportedFormat, format!("{} saves {} files", self.kit.id, self.kit.saves.join(", "))));
        }
        let extension =
            self.kit.formats.iter().find(|(id, _)| *id == format).and_then(|(_, extensions)| extensions.first()).cloned().unwrap_or_default();
        let stem = open.name.rsplit_once('.').map_or(open.name.as_str(), |(stem, _)| stem);
        let name = format!("{stem}.{extension}");
        self.lend_for(open.file.as_deref());
        let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let bytes = open.doc.save(Some(&name)).map_err(|message| RpcError::kit_detail(ErrorReason::IoError, message))?;
        // They are the caller's: the document's own file is not written with them.
        open.doc.save_dropped();
        Ok(json!({ "data": base64::encode(&bytes), "format": format, "name": name }))
    }

    /// Runs `command` on document `id` as `acting`, after the checks every caller gets
    /// ([`CommandGate`]): the command is listed, names no file it may not, is offered to the agent
    /// when the agent runs it, and has the parameters its schema states. The gate holds for what
    /// the engine dispatches while it runs ([`kition_kit::dispatch::may_run`]).
    fn run_command(&mut self, id: &str, command: &str, params: Map<String, Value>, acting: Acting<'_>) -> Result<Executed, RpcError> {
        let started = Instant::now();
        let index = self.position(id)?;
        self.read_id_prefixes(index);
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let role = match acting {
            Acting::Person => Role::Person,
            Acting::Agent(_) => Role::Agent,
            Acting::System(_) => Role::System,
        };
        let gate = CommandGate::new(&self.kit, open.doc.commands(), role).with_id_prefixes(self.id_prefixes.as_ref());
        let params = Value::Object(params);
        gate.check(command, &params).map_err(|refusal| refusal_error(&refusal, refusal.message.clone()))?;
        if gate.allowed(command, &params).is_ok_and(|spec| spec.mutates) && open.read_only {
            return Err(RpcError::kit_detail(ErrorReason::CommandDisabled, "the document is read-only"));
        }
        if matches!(acting, Acting::System(_)) && self.run_as.is_none() {
            return Err(RpcError::kit_detail(
                ErrorReason::CommandDisabled,
                "this kit cannot keep a host's change out of the undo history; send origin user instead",
            ));
        }
        self.lend_for(open.file.as_deref());
        let run_as = self.run_as;
        let reads = gate.allowed(command, &params).is_ok_and(|spec| !spec.mutates);
        // A file written or drawn without a font it needs is a wrong one: it is made again with it.
        let writes_file = reads && writes_out(command);
        let until = command_deadline(started, command, reads);
        self.borrow_command_fonts(index, [(command, &params)], until)?;
        // What another read measures, it measures with the fonts the document has. It runs once: it may
        // move the selection or the playhead.
        if reads && !writes_file {
            let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
            if let Err(missing) = self.resources.settle(self.host.as_ref(), &mut open.doc, until) {
                eprintln!("{}: {command} is answered without {missing}", self.kit.id);
            }
        }
        let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        // Outputs nobody took are dropped, not kept for as long as the document is open.
        for output in std::mem::take(&mut open.outputs) {
            let _ = open.doc.take_output(&output, None);
        }
        let before = open.doc.revision();
        let run = |doc: &mut D| {
            run_gated(gate.clone(), || match (acting, run_as) {
                (Acting::Agent(label), Some(run_as)) => run_as(doc, command, params.clone(), &agent_origin(label)),
                // A host's change is no undo step in any history (Kit Process Protocol section 6, KitModel M12a).
                (Acting::System(label), Some(run_as)) => run_as(doc, command, params.clone(), &kition_kit::kdm::Origin::system(label)),
                _ => doc.execute(command, params.clone()),
            })
        };
        let result = if writes_file {
            let (result, missing) = self.with_resources(index, until, run)?;
            if let Some(missing) = missing {
                return Err(missing.error("nothing was written"));
            }
            result
        } else {
            self.resources.run_with_background(self.host.as_ref(), &mut open.doc, until, run)?
        };
        let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        if result["closed"] == true {
            self.docs.remove(index);
            return Ok(Executed { changed: false, result: Some(result) });
        }
        let changed = open.doc.revision() != before;
        if self.kit.outputs {
            open.outputs = result["outputs"].as_array().into_iter().flatten().filter_map(|output| output["id"].as_str().map(str::to_owned)).collect();
        }
        if changed {
            self.borrow_fonts(index);
        }
        let result = self.reply(id, result)?;
        Ok(Executed { changed, result: (!result.is_null()).then_some(result) })
    }

    /// Run a step on the plan's copy with the same caller and wait as an agent command.
    fn plan_step(&mut self, doc: &mut D, command: &str, given: Value, started: Instant) -> Result<Value, RpcError> {
        let gate = CommandGate::new(&self.kit, doc.commands(), Role::Agent).with_id_prefixes(self.id_prefixes.as_ref());
        let reads = gate.allowed(command, &given).is_ok_and(|spec| !spec.mutates);
        let until = command_deadline(started, command, reads);
        let uses = doc.command_fonts(command, &given);
        if !uses.is_empty() {
            if self.fonts.lend::<D>(self.host.as_ref(), &uses) {
                doc.resources_came();
            }
            self.resources.settle(self.host.as_ref(), doc, until).map_err(|missing| missing.error("the document was not changed"))?;
        }
        let step = |doc: &mut D| execute_gated(gate.clone(), doc, self.run_as, command, given.clone(), &agent_origin(None));
        self.resources.run_with_background(self.host.as_ref(), doc, until, step)
    }

    /// Runs an editor-state hook (`hook`) on document `id`, which must leave the document as it was:
    /// a hook that moves its revision or dirty state broke the contract (`KitDocument::set_context`)
    /// and is answered as the kit's internal error, so it is never taken for an edit.
    fn unchanged(&mut self, id: &str, hook: &str, call: impl FnOnce(&mut D) -> Result<(), String>) -> Result<(), RpcError> {
        let index = self.position(id)?;
        let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let (revision, dirty) = (open.doc.revision(), open.doc.dirty());
        call(&mut open.doc).map_err(command_error)?;
        if open.doc.revision() != revision || open.doc.dirty() != dirty {
            return Err(RpcError::internal(format!("the kit's {hook} changed the document; setting editor state must not be an edit")));
        }
        Ok(())
    }

    /// The commands listed on document `id` (a new one's without), for the agent when `agent`.
    fn summaries(&mut self, id: Option<&str>, agent: bool) -> Result<Vec<CommandSummary>, RpcError> {
        // Without a document, the commands of a new one: what the kit can do at all.
        let scratch;
        let (doc, read_only) = match id {
            Some(id) => {
                let open = self.docs.get(self.position(id)?).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
                self.lend_for(open.file.as_deref());
                (&open.doc, open.read_only)
            }
            None => {
                self.lend_for(None);
                scratch = D::create("untitled", 64, 64).map(hosted).map_err(RpcError::internal)?;
                (&scratch, false)
            }
        };
        Ok(doc
            .commands()
            .into_iter()
            .filter(|command| if agent { self.offered_to_agent(command) } else { self.listed(command) })
            .map(|command| CommandSummary {
                group: command.id.split('.').next().unwrap_or_default().to_owned(),
                params: params_schema(&command),
                output: command.output_schema.as_ref().map(value_schema),
                description: (!command.description.is_empty()).then(|| command.description.clone()),
                enabled: command.enabled && !(read_only && command.mutates),
                mutates: command.mutates,
                menu: command.menu.clone().unwrap_or_default(),
                shortcut: command.shortcut.clone(),
                keywords: command.keywords.clone(),
                title: command.title,
                id: command.id,
            })
            .collect())
    }

    fn listed(&self, command: &KitCommand) -> bool {
        self.kit.listed(command)
    }

    /// Whether the agent is offered `command`: listed, and not a person's (`agent.editorOnly`).
    fn offered_to_agent(&self, command: &KitCommand) -> bool {
        self.kit.listed(command) && self.kit.offers_agent(&command.id)
    }

    /// The stored values the document's schema does not allow (standard 2.0 A21a), from the KDM state
    /// the object model reads; none for a kit without an object model.
    fn invalid_values(&mut self, id: &str) -> Result<Vec<kition_kit::diagnostics::Diagnostic>, RpcError> {
        let Some(read) = self.model.as_ref().map(|model| model.kdm_state) else { return Ok(Vec::new()) };
        let index = self.position(id)?;
        let open = &mut self.docs[index];
        let kdm_state = read(&mut open.doc, &mut open.exchange).map_err(|error| model_error(&error))?;
        Ok(kition_kit::diagnostics::invalid_values(&kdm_state.invalid_values(kition_kit::diagnostics::INVALID_VALUES_LISTED)))
    }

    fn reply(&mut self, id: &str, value: Value) -> Result<Value, RpcError> {
        let Some(model) = &self.model else { return Ok(value) };
        let read = model.kdm_state;
        let index = self.position(id)?;
        let open = &mut self.docs[index];
        let kdm_state = read(&mut open.doc, &mut open.exchange).map_err(|error| model_error(&error))?;
        Ok(kition_kit::kdm::tool_ids::ToolIds::show_reply(kdm_state, &value))
    }
}

impl<D: KitDocument + KdmStatePort + Send + 'static> Headless<D> {
    /// Serves the object model through the engine's change exchange ([`Exchange`]): any contract 2
    /// engine, with no object model of its own.
    pub fn with_kdm_state_port(kit: KitInfo) -> Self {
        let mut headless = Self::new(kit);
        headless.model = Some(ModelHooks {
            describe: |doc, exchange| exchange.describe(doc),
            batch: |doc, exchange, request, read_only| exchange.batch(doc, request, read_only),
            kdm_state: |doc, exchange| exchange.kdm_state(doc),
            open: Some(D::model_open_kdm_state),
            open_draft: D::model_open_draft,
            import: |doc, bytes| doc.model_import(bytes),
            export: |doc, since| doc.model_export(since),
            add_blobs: |doc, blobs| doc.model_add_blobs(blobs),
            blobs_since: |doc, since| doc.model_blobs_since(since),
        });
        headless.run_as = Some(|doc, command, params, origin| doc.model_command(command, params, origin));
        headless
    }
}

impl<D: KitDocument + KdmStatePort + CommentMembers + Send + 'static> Headless<D> {
    /// Serves the document data a host keeps beside a file ([`DOCUMENT_DATA_FEATURES`]) for a kit on
    /// [`KdmStatePort`] whose document is not on a session (a home format's comments, a `.dxf`'s,
    /// are otherwise lost when a headless session ends): the comments part reconciled by the
    /// document's [`CommentMembers::reconcile_comments`], as the editor's `reconcileComments` member
    /// does, and the KDM state the host stores with it, the object model's ([`Exchange`]): the
    /// document's changes under its own document id.
    #[must_use]
    pub fn with_comment_members(mut self) -> Self {
        self.data = Some(DataHooks {
            reconcile: |doc, part| CommentMembers::reconcile_comments(doc, part),
            state: |doc, exchange| {
                let kdm_state = exchange.kdm_state(doc).map_err(|error| error.to_string())?;
                Ok((kdm_state.snapshot().map_err(|error| error.to_string())?, kdm_state.version().encode()))
            },
        });
        self
    }
}

impl<D: KitSessionDocument + Send + 'static> Headless<D> {
    /// Serves the document data a host keeps beside a file ([`DOCUMENT_DATA_FEATURES`]): the comments
    /// part reconciled into a document opened from its file, and the KDM state the host stores with
    /// it, from the document's session. [`Headless::with_session_model`] serves them already; a kit on
    /// [`KdmStatePort`] whose document is also on a session adds them with this; one whose document
    /// is not, with [`Headless::with_comment_members`].
    #[must_use]
    pub fn with_document_data(mut self) -> Self {
        self.data = Some(DataHooks {
            reconcile: |doc, part| {
                KitSessionDocument::reconcile_comments(doc, part).map(|damage| serde_json::to_value(damage).unwrap_or(Value::Null))
            },
            state: |doc, _| {
                let session = doc.session();
                Ok((session.snapshot().map_err(|error| error.to_string())?, session.version().encode()))
            },
        });
        self
    }

    /// Serves the object model on the document's own session: a batch is one undo step.
    pub fn with_session_model(kit: KitInfo) -> Self {
        let mut headless = Self::new(kit).with_document_data();
        headless.model = Some(ModelHooks {
            describe: |doc, _| Ok(model::session_describe(doc)),
            batch: |doc, _, request, read_only| model::session_batch(doc, request, read_only),
            kdm_state: |doc, _| Ok(doc.session().kdm_state()),
            open: None,
            open_draft: |_, _, _, _| Err(NO_KDM_OPEN.into()),
            import: |doc, bytes| KitSessionDocument::import_changes(doc, bytes).map(|_| ()),
            export: |doc, since| kition_kit::session::__export_changes(doc, since),
            add_blobs: |_, blobs| if blobs.is_empty() { Ok(()) } else { Err("this kit's changes carry no blobs".into()) },
            blobs_since: |_, _| Ok(Vec::new()),
        });
        headless.run_as = Some(|doc, command, params, origin| KitSessionDocument::execute_as(doc, command, params, origin));
        headless
    }
}

impl<D: KitDocument + Send + 'static> KitBackend for Headless<D> {
    fn kit_id(&self) -> &str {
        &self.kit.id
    }

    fn kit_version(&self) -> &str {
        &self.kit.version
    }

    fn oldest_kition(&self) -> Option<KitionVersion> {
        self.oldest_kition
    }

    fn file_identity(&self) -> Option<FileIdentity> {
        self.file_identity.clone()
    }

    fn template_formats(&self) -> Option<Vec<TemplateFormat>> {
        self.kit.templates.then(|| {
            self.kit
                .formats
                .iter()
                .map(|(id, extensions)| TemplateFormat {
                    id: id.clone(),
                    extensions: extensions.clone(),
                    instantiates_as: self.kit.instantiates.iter().find(|(template, _)| template == id).map(|(_, document)| document.clone()),
                })
                .collect()
        })
    }

    fn instantiate_format(&mut self, bytes: &[u8], format: &str, params: &InstantiateFormatParams) -> Result<InstantiatedFormat, RpcError> {
        D::instantiate_format(bytes, format, params).map_err(RpcError::from)
    }

    fn capabilities(&self) -> Value {
        let formats: Vec<&str> = self.kit.formats.iter().map(|(id, _)| id.as_str()).collect();
        let mut features = vec!["view.describe", "file.check"];
        if self.model.as_ref().is_some_and(|hooks| hooks.open.is_some()) {
            features.extend(KDM_STATE_FEATURES);
        }
        let mut capabilities = json!({
            "surfaces": ["headless"],
            "formats": { "open": formats, "save": self.kit.native().map(|native| vec![native]).unwrap_or_default(), "export": self.exports() },
            "features": features,
        });
        if !self.kit.capabilities.is_empty() {
            capabilities["capabilities"] = json!(self.kit.capabilities);
        }
        capabilities
    }

    fn set_host(&mut self, host: Host) {
        self.docs.clear();
        *self.lent.host.lock().unwrap_or_else(PoisonError::into_inner) = Some(host.clone());
        self.lent.resolved.lock().unwrap_or_else(PoisonError::into_inner).clear();
        self.host = Some(host);
    }

    fn open(&mut self, request: OpenRequest<'_>) -> Result<DocumentInfo, RpcError> {
        self.open_with_password(request, None)
    }

    fn open_with_password(&mut self, request: OpenRequest<'_>, password: Option<&str>) -> Result<DocumentInfo, RpcError> {
        let host = self.host()?;
        let stat = host.stat(request.file)?;
        let previous = if let Some(index) = self.docs.iter().position(|open| open.file.as_deref() == Some(request.file)) {
            let info = self.info(index)?;
            let replaced = self.docs.get(index).is_some_and(|open| open.version.is_some() && open.version != stat.version);
            if info.dirty || !replaced {
                if let Some(given) = password {
                    self.check_password(index, request.file, given)?;
                }
                return Ok(info);
            }
            Some(index)
        } else {
            None
        };
        if stat.kind != FileKind::File {
            return Err(RpcError::invalid_params("the handle names a folder, not a document's file"));
        }
        if self.format_of(&stat.name).is_none() {
            return Err(RpcError::kit(ErrorReason::UnsupportedFormat));
        }
        let held = previous.and_then(|index| self.docs.get(index)?.password.clone());
        let password = password.map(Password::new).or(held);
        let (mut doc, unsaved, version) = match request.create {
            // A new document in a file its first save makes (H3).
            Some((_, options)) if stat.version.is_none() => {
                let size = |key: &str, default: u32| {
                    options.and_then(|o| o.get(key)).and_then(Value::as_u64).and_then(|v| u32::try_from(v).ok()).unwrap_or(default)
                };
                self.lend_for(Some(request.file));
                let (width, height) = self.kit.new_size(&stat.name);
                let doc = D::create(&stat.name, size("width", width), size("height", height)).map(hosted).map_err(RpcError::internal)?;
                (doc, true, None)
            }
            _ => {
                let (doc, version) = self.read(request.file, &stat.name, password.as_ref().map(Password::reveal))?;
                (doc, false, Some(version))
            }
        };
        if let Some(index) = previous {
            self.preserve_reread(index, &mut doc, true)?;
            self.docs.remove(index);
        }
        let id = self.next;
        self.next += 1;
        self.docs.push(Open {
            id,
            encrypted: version.clone().filter(|_| doc.encrypted()),
            doc,
            name: stat.name,
            file: Some(request.file.to_owned()),
            password,
            read_only: request.read_only,
            unsaved,
            version,
            conflict: false,
            exchange: Exchange::new(),
            outputs: Vec::new(),
        });
        self.borrow_fonts(self.docs.len() - 1);
        self.info(self.docs.len() - 1)
    }

    fn document(&mut self, id: &str) -> Result<DocumentInfo, RpcError> {
        let index = self.position(id)?;
        self.info(index)
    }

    fn documents(&mut self) -> Vec<DocumentInfo> {
        (0..self.docs.len()).filter_map(|index| self.info(index).ok()).collect()
    }

    fn activate(&mut self, id: &str) -> Result<(), RpcError> {
        self.position(id).map(|_| ())
    }

    /// Saves through the host: staged `storage.write` on the document's handle (or `target`'s),
    /// committed with the version read, so a file changed meanwhile is a `file_conflict` (FA9).
    fn save(&mut self, id: &str, target: Option<&str>, format: Option<&str>) -> Result<(DocumentInfo, Written), RpcError> {
        let index = self.position(id)?;
        let host = self.host()?;
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        if open.read_only {
            return Err(RpcError::kit_detail(ErrorReason::IoError, "the document is read-only"));
        }
        let (handle, name, expected) = match (target, &open.file) {
            (Some(target), _) => {
                let stat = host.stat(target)?;
                (target.to_owned(), stat.name, stat.version)
            }
            (None, Some(file)) => (file.clone(), open.name.clone(), open.version.clone()),
            (None, None) => {
                return Err(RpcError::kit_detail(
                    ErrorReason::IoError,
                    "this document was opened from a KDM state and has no file: save it to a target",
                ));
            }
        };
        let wanted = format.or_else(|| self.format_of(&name));
        if !wanted.is_some_and(|id| self.kit.saves.iter().any(|saved| saved == id)) {
            return Err(RpcError::kit_detail(ErrorReason::UnsupportedFormat, format!("{} saves {} files", self.kit.id, self.kit.saves.join(", "))));
        }
        self.lend_for(open.file.as_deref());
        let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let bytes = open.doc.save(Some(&name)).map_err(|message| RpcError::kit_detail(ErrorReason::IoError, message))?;
        let encrypted = open.doc.encrypted();
        let protects = encrypted && (expected.is_none() || expected != open.encrypted);
        let version = match host.write_document(&handle, &bytes, expected.as_deref(), protects) {
            Ok(version) => version,
            Err(error) => {
                if let Some(open) = self.docs.get_mut(index) {
                    open.doc.save_dropped();
                    // The file is not the version the document was read from: it is in conflict.
                    open.conflict |= error.reason() == Some(ErrorReason::FileConflict) && target.is_none();
                }
                return Err(error);
            }
        };
        if let Some(open) = self.docs.get_mut(index) {
            open.doc.mark_saved();
            open.name = name.clone();
            open.file = Some(handle);
            open.unsaved = false;
            open.version = Some(version.clone());
            open.encrypted = encrypted.then(|| version.clone());
            open.conflict = false;
        }
        Ok((self.info(index)?, Written { name, version }))
    }

    /// Writes the document in an export format (`kit.json` `exports`) to the file of the `create`
    /// handle `target`: an export never replaces a file (KHP A41), and the document itself is left
    /// as it is.
    fn export(&mut self, id: &str, target: &str, format: &str, options: Option<&Map<String, Value>>) -> Result<Written, RpcError> {
        let index = self.position(id)?;
        let host = self.host()?;
        let stat = host.stat(target)?;
        let format = format.trim_start_matches('.').to_ascii_lowercase();
        let format = if format.is_empty() { stat.name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default() } else { format };
        let exports = self.exports();
        if !exports.contains(&format) {
            let known = if exports.is_empty() { "nothing".to_owned() } else { exports.join(", ") };
            return Err(RpcError::kit_detail(ErrorReason::UnsupportedFormat, format!("{} exports {known}, not {format}", self.kit.id)));
        }
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        self.lend_for(open.file.as_deref());
        let options = options.cloned().map(Value::Object).unwrap_or(Value::Object(Map::new()));
        let write = |doc: &mut D| doc.export(&format, &options).map_err(|message| RpcError::kit_detail(ErrorReason::UnsupportedFormat, message));
        let (bytes, missing) = self.with_resources(index, Instant::now() + RESOURCES_WAIT, write)?;
        if let Some(missing) = missing {
            return Err(missing.error("nothing was exported"));
        }
        let version = host.write(target, &bytes, None)?;
        Ok(Written { name: stat.name, version })
    }

    fn close(&mut self, id: &str, discard_changes: bool) -> Result<(), RpcError> {
        let index = self.position(id)?;
        if self.info(index)?.dirty && !discard_changes {
            return Err(RpcError::kit(ErrorReason::DocumentDirty));
        }
        self.docs.remove(index);
        self.plans.retain(|_, plan| plan.document != id);
        Ok(())
    }

    fn commands(&mut self, id: Option<&str>) -> Result<Vec<CommandSummary>, RpcError> {
        self.summaries(id, false)
    }

    /// What the agent's connection lists: [`KitBackend::commands`] less the person's commands
    /// (`agent.editorOnly`).
    fn agent_commands(&mut self, id: Option<&str>) -> Result<Vec<CommandSummary>, RpcError> {
        self.summaries(id, true)
    }

    fn execute(&mut self, id: &str, command: &str, params: Map<String, Value>, origin: Origin) -> Result<Executed, RpcError> {
        let acting = match origin {
            Origin::User => Acting::Person,
            Origin::Agent => Acting::Agent(None),
            Origin::System => Acting::System(kition_kit_server::protocol::SYSTEM_LABEL),
        };
        self.run_command(id, command, params, acting)
    }

    fn execute_system(&mut self, id: &str, command: &str, params: Map<String, Value>, label: &str) -> Result<Executed, RpcError> {
        self.run_command(id, command, params, Acting::System(label))
    }

    fn execute_agent(&mut self, id: &str, command: &str, params: Map<String, Value>, label: &str) -> Result<Executed, RpcError> {
        self.run_command(id, command, params, Acting::Agent(Some(label)))
    }

    fn takes_agent_label(&self) -> bool {
        self.kit.agent_label
    }

    fn take_output(&mut self, id: &str, output: &str, max: usize) -> Result<Vec<u8>, RpcError> {
        let index = self.position(id)?;
        let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        open.doc.take_output(output, Some(max)).map_err(|message| RpcError::kit_detail(ErrorReason::InvalidParams, message))
    }

    fn hands_over_outputs(&self) -> bool {
        self.kit.outputs
    }

    /// The whole document at the request's `scale` (KHP A39), brought down to fit `maxSize`, by
    /// [`KitDocument::render`]: below 1 an exact reduction, above 1 only up to
    /// [`KitDocument::max_render_scale`], since a larger scale the engine could only enlarge would
    /// show nothing more than scale 1. A `target` (A24) is the kit's own render command's: this
    /// screenshot draws none, and says so rather than answer the whole document.
    fn screenshot(&mut self, id: &str, request: &ScreenshotRequest) -> Result<Screenshot, RpcError> {
        let index = self.position(id)?;
        if request.target.is_some() {
            return Err(RpcError::kit_detail(
                ErrorReason::InvalidParams,
                format!("{} draws the whole document in view.screenshot, not a `target` (KHP A24): call it without `target`", self.kit.id),
            ));
        }
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        self.lend_for(open.file.as_deref());
        let (kit, side) = (self.kit.id.clone(), request.max_size.clamp(1, MAX_SCREENSHOT));
        // A page of flowing text is as high as its fonts make it, so the size is asked for with them.
        let draw = |doc: &mut D| {
            let (w, h) = (doc.width().max(1), doc.height().max(1));
            let scale = request.scale.min(f64::from(side) / f64::from(w.max(h)));
            let most = doc.max_render_scale().max(1.0);
            if scale > most + 1e-9 {
                return Err(RpcError::kit_detail(
                    ErrorReason::InvalidParams,
                    format!(
                        "{kit} draws previews at scale {most} at most: at scale {scale} its engine would only enlarge the scale {most} image (KHP A39); ask for scale {most} or less, or a smaller maxSize"
                    ),
                ));
            }
            let fit = |size: u32| ((f64::from(size) * scale).round() as u32).clamp(1, side);
            let (width, height) = (fit(w), fit(h));
            Ok((doc.render(0.0, 0.0, scale, width, height).map_err(RpcError::internal)?, width, height))
        };
        // A preview shows what there is; a file that did not come says so on standard error.
        let ((rgba, width, height), missing) = self.with_resources(index, Instant::now() + PREVIEW_WAIT, draw)?;
        if let Some(missing) = missing {
            eprintln!("{}: the preview is drawn without {missing}", self.kit.id);
        }
        Ok(Screenshot { png: encode_png(&rgba, width, height)?, width, height })
    }

    fn describe(&mut self, id: &str) -> Result<Describe, RpcError> {
        let index = self.position(id)?;
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        self.lend_for(open.file.as_deref());
        let read = |doc: &mut D| Ok((doc.inspect().map_err(RpcError::internal)?, doc.summary()));
        let ((inspected, summary), missing) = self.with_resources(index, Instant::now() + PREVIEW_WAIT, read)?;
        if let Some(missing) = missing {
            eprintln!("{}: the description is made without {missing}", self.kit.id);
        }
        let inspected = self.reply(id, inspected)?;
        let state = match kition_kit::document_content(inspected, &self.kit.volatile) {
            Value::Object(state) => state,
            other => Map::from_iter([("inspect".to_owned(), other)]),
        };
        Ok(Describe { summary, state })
    }

    fn check(&mut self, id: &str) -> Result<Value, RpcError> {
        let index = self.position(id)?;
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        self.lend_for(open.file.as_deref());
        // It checks what the document looks and sounds like, so with the files both need.
        let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let until = Instant::now() + PREVIEW_WAIT;
        let silent = self.resources.settle_background(self.host.as_ref(), &mut open.doc, until).err();
        let (mut found, missing) = self.with_resources(index, until, |doc| Ok(doc.check()))?;
        for missing in [silent, missing].into_iter().flatten() {
            eprintln!("{}: the document is checked without {missing}", self.kit.id);
        }
        found.extend(self.invalid_values(id)?);
        self.reply(id, kition_kit::diagnostics::report(&found))
    }

    fn check_stored(&mut self, id: &str) -> Result<Value, RpcError> {
        let found = self.invalid_values(id)?;
        self.reply(id, kition_kit::diagnostics::report(&found))
    }

    fn text(&mut self, id: &str, limit: u64) -> Result<Value, RpcError> {
        if !self.kit.has(kition_kit::text::CAPABILITY) {
            return Err(RpcError::new(RpcError::METHOD_NOT_FOUND, format!("{} does not answer file.text", self.kit.id)));
        }
        let index = self.position(id)?;
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        self.lend_for(open.file.as_deref());
        let limit = usize::try_from(limit).unwrap_or(usize::MAX);
        open.doc.text(limit).map(|text| text.to_json()).map_err(RpcError::internal)
    }

    fn serves_model(&mut self) -> bool {
        self.model.is_some()
    }

    fn context_get(&mut self, id: &str) -> Result<Value, RpcError> {
        let index = self.position(id)?;
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        Ok(open.doc.editor_state())
    }

    fn context_set(&mut self, id: &str, context: &Map<String, Value>) -> Result<(), RpcError> {
        let context: kition_kit::CallContext =
            serde_json::from_value(Value::Object(context.clone())).map_err(|error| RpcError::invalid_params(format!("the call context: {error}")))?;
        self.unchanged(id, "set_context", |doc| doc.set_context(&context))
    }

    fn context_restore(&mut self, id: &str, state: &Value) -> Result<(), RpcError> {
        self.unchanged(id, "restore_editor_state", |doc| doc.restore_editor_state(state))
    }

    /// `context.under`: the step's `on` (as the selection), part and time set (as for `context.set`), what the command
    /// names by its place asked of the document, and the editor state put back; no edit.
    fn context_under(&mut self, id: &str, params: &Map<String, Value>) -> Result<Value, RpcError> {
        let command =
            params.get("command").and_then(Value::as_str).ok_or_else(|| RpcError::invalid_params("`command` names the command"))?.to_owned();
        let given = params.get("params").cloned().unwrap_or_else(|| Value::Object(Map::new()));
        let context = kition_kit::CallContext {
            on: params.get("on").and_then(Value::as_array).cloned().unwrap_or_default(),
            part: params.get("part").filter(|part| !part.is_null()).cloned(),
            time: params.get("time").and_then(Value::as_f64),
        };
        let saved = self.context_get(id)?;
        self.unchanged(id, "set_context", |doc| doc.set_context(&context))?;
        let index = self.position(id)?;
        let answered = match self.docs.get(index) {
            Some(open) => {
                let mut step: kition_kit::PremiseStep =
                    serde_json::from_value(json!(params)).map_err(|error| RpcError::invalid_params(error.to_string()))?;
                step.state = open.doc.editor_state();
                kition_kit::premise::under(&open.doc, &command, &given, &step)
            }
            None => Err("the document is not open".to_owned()),
        };
        self.context_restore(id, &saved)?;
        match answered.map_err(RpcError::invalid_params)? {
            Some(under) => serde_json::to_value(under).map_err(|error| RpcError::internal(error.to_string())),
            None => Err(RpcError::kit_detail(ErrorReason::CommandDisabled, format!("`{command}` names nothing this kit can tell by its place"))),
        }
    }

    fn context_plan(&mut self, id: &str, params: &Map<String, Value>) -> Result<Value, RpcError> {
        let started = Instant::now();
        let index = self.position(id)?;
        match params.get("action").and_then(Value::as_str) {
            Some(action @ ("begin" | "advance")) => {
                let steps = params.get("steps").and_then(Value::as_array).ok_or_else(|| RpcError::invalid_params("steps required"))?;
                let ops = params.get("ops").and_then(Value::as_array);
                let operations = steps.len() + ops.map_or(0, Vec::len);
                let bytes = json!(params).to_string().len();
                if action == "begin" && self.plans.len() >= 16 || operations > 256 || bytes > 1024 * 1024 {
                    return Err(RpcError::invalid_params("premise planning limit exceeded"));
                }
                let hooks = self.model.as_ref().ok_or_else(|| RpcError::invalid_params("premise planning requires an object model"))?;
                let read = hooks.kdm_state;
                let (token, mut plan) = if action == "advance" {
                    let token = params.get("token").and_then(Value::as_str).ok_or_else(|| RpcError::invalid_params("token required"))?;
                    let plan = self
                        .plans
                        .remove(token)
                        .filter(|plan| plan.document == id)
                        .ok_or_else(|| RpcError::invalid_params("premise plan unavailable"))?;
                    (token.to_owned(), plan)
                } else {
                    let source = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
                    let kdm_state = read(&mut source.doc, &mut source.exchange).map_err(|error| model_error(&error))?;
                    let before = kdm_state.version();
                    let before_document = kdm_state.doc_id();
                    let before_model = kdm_state.state_json().map_err(|error| RpcError::internal(error.to_string()))?;
                    let before_state = source.doc.editor_state();
                    let mut doc = match source.doc.fork_for_premises() {
                        Ok(doc) => doc,
                        Err(error) => {
                            let open = hooks.open.ok_or_else(|| RpcError::invalid_params(error))?;
                            let snapshot = read(&mut source.doc, &mut source.exchange)
                                .map_err(|error| model_error(&error))?
                                .snapshot()
                                .map_err(|error| RpcError::internal(error.to_string()))?;
                            let mut blobs = (hooks.blobs_since)(&mut source.doc, &[]).map_err(RpcError::invalid_params)?;
                            // The copy carries the large data its snapshot refers to: the blobs
                            // the document holds, when the kit's own export of them gave none.
                            if blobs.is_empty()
                                && let Some(held) = source.doc.blob_source()
                            {
                                blobs = kition_kit::session::encode_referenced_blobs(held, &before_model);
                            }
                            open(&source.name, &snapshot, &blobs).map_err(RpcError::invalid_params)?
                        }
                    };
                    doc.restore_editor_state(&before_state).map_err(RpcError::invalid_params)?;
                    // The plan's KDM state starts at `before`, before any step runs: a KDM state loaded
                    // later holds no history before its load, and the changes of the earlier
                    // steps would be missing from the receipt a later step's premises read.
                    let mut exchange = Exchange::new();
                    read(&mut doc, &mut exchange).map_err(|error| model_error(&error))?;
                    self.next_plan += 1;
                    (
                        self.next_plan.to_string(),
                        Planned {
                            document: id.to_owned(),
                            doc,
                            exchange,
                            step: 0,
                            changes: Value::Null,
                            before_state,
                            before,
                            before_document,
                            before_model,
                            refs: Map::new(),
                            operations: 0,
                            bytes: 0,
                        },
                    )
                };
                plan.operations += operations;
                plan.bytes += bytes;
                if plan.operations > 256 || plan.bytes > 1024 * 1024 {
                    return Err(RpcError::invalid_params("premise planning limit exceeded"));
                }
                if let Some(ops) = ops {
                    if ops.iter().any(|op| op["ref"].as_str().is_some_and(|name| plan.refs.contains_key(name))) {
                        return Err(RpcError::invalid_params("premise batch reference is already bound"));
                    }
                    let refs = plan
                        .refs
                        .iter()
                        .filter_map(|(key, value)| value.as_str().map(|value| (key.clone(), kition_kit::kdm::ObjectId::from_string(value))))
                        .collect();
                    let ops = kition_kit::kdm::batch::resolve_values(&json!(ops), &refs);
                    // An operation's own error, as `model.batch` answers it, names the operation.
                    let answer = (hooks.batch)(
                        &mut plan.doc,
                        &mut plan.exchange,
                        &json!({"ops":ops,"origin":{"kind":"agent","principal":HOST_PERSON}}),
                        false,
                    )
                    .map_err(|error| model_error(&error).at_step(error.index.unwrap_or(0)))?;
                    plan.refs.extend(answer["refs"].as_object().into_iter().flatten().map(|(key, value)| (key.clone(), value.clone())));
                }
                let first_step = ops.map_or(0, Vec::len);
                // The last step's answer: a step named with `as` stands for the object it answers
                // (`{id}`), as in the run itself, also when the object is one the kit projects and
                // the KDM state's changes list no creation of it.
                let mut answered = Value::Null;
                for (at, step) in steps.iter().enumerate() {
                    let command = step["command"].as_str().ok_or_else(|| RpcError::invalid_params("step command required"))?;
                    let given = step.get("params").cloned().unwrap_or(json!({}));
                    if let Some(context) = step.get("context") {
                        let context =
                            serde_json::from_value(context.clone()).map_err(|error| RpcError::invalid_params(format!("step context: {error}")))?;
                        // What the step acts on is the step's: it fails as setting it for the run would.
                        plan.doc
                            .set_context(&context)
                            .map_err(|error| RpcError::kit_detail(ErrorReason::InvalidParams, error).at_step(first_step + at))?;
                    }
                    // The step runs as `command.execute` runs it for the agent, and fails as it
                    // would: its own error, which names the step (`data.step`).
                    let result = self.plan_step(&mut plan.doc, command, given, started).map_err(|error| error.at_step(first_step + at))?;
                    // Closing can destroy the KDM state and editor state. There is no next
                    // premise to read, and the consumed scratch plan is released here.
                    if result["closed"] == true {
                        return Ok(json!({"closed":true}));
                    }
                    answered = result;
                }
                let kdm_state = read(&mut plan.doc, &mut plan.exchange).map_err(|error| model_error(&error))?;
                // The receipt from the KDM state's log; when the log does not reach `before` (a step
                // replaced the KDM state on a new line), from the whole states, which it equals.
                let logged = if kdm_state.doc_id() == plan.before_document {
                    match kdm_state.changes_since(&plan.before) {
                        Ok(changes) => Some(changes),
                        Err(kition_kit::kdm::KdmError::HistoryMissing(_)) => None,
                        Err(error) => return Err(RpcError::invalid_params(error.to_string())),
                    }
                } else {
                    None
                };
                plan.changes = if let Some(changes) = logged {
                    changes
                } else {
                    let now = kdm_state.state_json().map_err(|error| RpcError::internal(error.to_string()))?;
                    kition_kit::kdm::diff::diff_states(&plan.before_model, &now)
                        .without_texts()
                        .without_bookkeeping(kdm_state.schema())
                        .with_leaf_edits(kdm_state.schema())
                        .with_tool_ids(
                            kdm_state.schema(),
                            &kition_kit::kdm::tool_ids::ToolIds::of_state(kdm_state.schema(), &plan.before_model),
                            &kdm_state.tool_ids(),
                        )
                }
                .to_recorded_json(kdm_state.schema());
                plan.step = params.get("step").and_then(Value::as_u64).unwrap_or(plan.operations as u64) as usize;
                let answer = json!({"token":token,"state":plan.doc.editor_state(),"beforeState":plan.before_state,"changes":plan.changes,"refs":plan.refs,"result":answered});
                self.plans.insert(token, plan);
                Ok(answer)
            }
            Some("end") => {
                let token = params.get("token").and_then(Value::as_str).ok_or_else(|| RpcError::invalid_params("token required"))?;
                if self.plans.get(token).is_some_and(|plan| plan.document == id) {
                    self.plans.remove(token);
                }
                Ok(json!({}))
            }
            Some("read") => {
                let token = params.get("token").and_then(Value::as_str).ok_or_else(|| RpcError::invalid_params("token required"))?;
                let method = params.get("method").and_then(Value::as_str).ok_or_else(|| RpcError::invalid_params("method required"))?;
                let mut given = params.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
                if method == "model.batch" && given.get("ops").and_then(Value::as_array).is_none_or(|ops| !ops.is_empty()) {
                    return Err(RpcError::invalid_params("a premise plan only accepts model reads"));
                }
                if !matches!(method, "under" | "covered" | "content" | "state" | "identity" | "model.batch" | "model.describe" | "model.derived") {
                    return Err(RpcError::invalid_params("unsupported premise plan read"));
                }
                let mut plan = self
                    .plans
                    .remove(token)
                    .filter(|plan| plan.document == id)
                    .ok_or_else(|| RpcError::invalid_params("premise plan unavailable"))?;
                given.insert("step".into(), json!(plan.step));
                given.insert("state".into(), plan.doc.editor_state());
                given.insert("changes".into(), plan.changes.clone());
                let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
                std::mem::swap(&mut open.doc, &mut plan.doc);
                std::mem::swap(&mut open.exchange, &mut plan.exchange);
                let result = match method {
                    "under" => self.context_under(id, &given),
                    "covered" => self.context_covered(id, &given),
                    "content" => self.context_content(id, &given),
                    "identity" => self.context_identity(id, &given),
                    "state" => self.context_get(id).map(|state| json!({"state":state,"beforeState":plan.before_state})),
                    _ => {
                        for key in ["step", "state", "changes"] {
                            given.remove(key);
                        }
                        given.insert("documentId".into(), json!(id));
                        self.model(method, json!(given))
                    }
                };
                let open = self.docs.get_mut(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
                std::mem::swap(&mut open.doc, &mut plan.doc);
                std::mem::swap(&mut open.exchange, &mut plan.exchange);
                self.plans.insert(token.to_owned(), plan);
                result
            }
            _ => Err(RpcError::invalid_params("plan action is begin, advance, read or end")),
        }
    }

    /// `context.covered`: the step's part and time set as for `context.under`, whether
    /// each object of `objects` was under the place at `basis` asked of the document, and the
    /// editor state put back; no edit.
    fn context_identity(&mut self, id: &str, params: &Map<String, Value>) -> Result<Value, RpcError> {
        let objects = params.get("objects").and_then(Value::as_array).ok_or_else(|| RpcError::invalid_params("objects required"))?;
        let index = self.position(id)?;
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let unproven = open.doc.unproven_identities(objects).map_err(RpcError::invalid_params)?;
        Ok(json!({"unproven":unproven}))
    }

    fn context_inputs(&mut self, id: &str, _params: &Map<String, Value>) -> Result<Value, RpcError> {
        let index = self.position(id)?;
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let inputs = open.doc.external_inputs().map_err(RpcError::invalid_params)?;
        Ok(json!({"inputs":inputs}))
    }

    fn context_content(&mut self, id: &str, params: &Map<String, Value>) -> Result<Value, RpcError> {
        let mut given = params.clone();
        given.remove("history");
        let mut ask: kition_kit::ContentAsk = serde_json::from_value(json!(given)).map_err(|error| RpcError::invalid_params(error.to_string()))?;
        let history = HistoricalReader { host: self.host.clone(), token: params.get("history").and_then(Value::as_str).map(str::to_owned) };
        let index = self.position(id)?;
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        ask.step.state = open.doc.editor_state();
        let changed = open.doc.content_at(&ask, &history).map_err(RpcError::invalid_params)?;
        Ok(json!({"changed":changed}))
    }

    fn context_covered(&mut self, id: &str, params: &Map<String, Value>) -> Result<Value, RpcError> {
        let command =
            params.get("command").and_then(Value::as_str).ok_or_else(|| RpcError::invalid_params("`command` names the command"))?.to_owned();
        let given = params.get("params").cloned().unwrap_or_else(|| Value::Object(Map::new()));
        let objects: Vec<kition_kit::CoveredAsk> = serde_json::from_value(params.get("objects").cloned().unwrap_or(Value::Null))
            .map_err(|error| RpcError::invalid_params(format!("`objects` lists {{ id, before, deleted?, unknown? }}: {error}")))?;
        let context = kition_kit::CallContext {
            on: params.get("on").and_then(Value::as_array).cloned().unwrap_or_default(),
            part: params.get("part").filter(|part| !part.is_null()).cloned(),
            time: params.get("time").and_then(Value::as_f64),
        };
        let saved = self.context_get(id)?;
        self.unchanged(id, "set_context", |doc| doc.set_context(&context))?;
        let index = self.position(id)?;
        let history = HistoricalReader { host: self.host.clone(), token: params.get("history").and_then(Value::as_str).map(str::to_owned) };
        let answered = match self.docs.get(index) {
            Some(open) => {
                let mut step: kition_kit::PremiseStep =
                    serde_json::from_value(json!(params)).map_err(|error| RpcError::invalid_params(error.to_string()))?;
                step.state = open.doc.editor_state();
                open.doc.covered_step(&command, &given, &objects, &history, &step)
            }
            None => Err("the document is not open".to_owned()),
        };
        self.context_restore(id, &saved)?;
        match answered.map_err(RpcError::invalid_params)? {
            Some(covered) => serde_json::to_value(covered).map_err(|error| RpcError::internal(error.to_string())),
            None => Err(RpcError::kit_detail(ErrorReason::CommandDisabled, format!("`{command}` names no place this kit can tell as it was"))),
        }
    }

    fn model(&mut self, method: &str, params: Value) -> Result<Value, RpcError> {
        // What a batch or imported changes newly use is lent once they are in (E9b), as after a command.
        let document =
            matches!(method, "model.batch" | "model.import").then(|| params.get("documentId").and_then(Value::as_str).map(str::to_owned)).flatten();
        let answer = self.model_answer(method, params)?;
        if let Some(index) = document.and_then(|id| self.position(&id).ok()) {
            self.borrow_fonts(index);
        }
        Ok(answer)
    }

    /// A clean document is read again; one with unsaved edits keeps them and is in conflict when
    /// the file is no longer the version it was read from (Kit Process Protocol section 5), which the state the
    /// server sends says (`conflict`).
    fn did_change_on_disk(&mut self, id: &str) -> Option<DocumentInfo> {
        let index = self.position(id).ok()?;
        let open = self.docs.get(index)?;
        let file = open.file.clone()?;
        if open.doc.dirty() || open.unsaved {
            let now = self.host.as_ref()?.stat(&file).ok()?.version;
            if open.conflict || now == open.version {
                return None;
            }
            self.docs.get_mut(index)?.conflict = true;
            return self.info(index).ok();
        }
        self.reload(id).ok()
    }

    fn reload(&mut self, id: &str) -> Result<DocumentInfo, RpcError> {
        let index = self.position(id)?;
        let open = self.docs.get(index).ok_or_else(|| RpcError::kit(ErrorReason::DocumentNotFound))?;
        let file = open
            .file
            .clone()
            .ok_or_else(|| RpcError::kit_detail(ErrorReason::IoError, "this document was opened from a KDM state and has no file"))?;
        let name = open.name.clone();
        let previous_version = open.version.clone();
        let (mut doc, version) = self.read(&file, &name, open.password.as_ref().map(Password::reveal))?;
        self.preserve_reread(index, &mut doc, previous_version.as_ref() != Some(&version))?;
        if let Some(open) = self.docs.get_mut(index) {
            open.encrypted = doc.encrypted().then(|| version.clone());
            open.doc = doc;
            open.version = Some(version);
            open.unsaved = false;
            open.conflict = false;
            open.exchange.reset();
        }
        self.info(index)
    }
}

impl<D: KitDocument + Send + 'static> Headless<D> {
    /// A password given for a document that is open already opens its file, or the call is refused:
    /// the caller may keep it for the next time. One that a plain document does not need is ignored.
    fn check_password(&mut self, index: usize, file: &str, given: &str) -> Result<(), RpcError> {
        let Some(open) = self.docs.get(index) else { return Ok(()) };
        if !open.doc.encrypted() || open.password.as_ref().is_some_and(|held| held.reveal() == given) {
            return Ok(());
        }
        let name = open.name.clone();
        self.read(file, &name, Some(given))?;
        if let Some(open) = self.docs.get_mut(index) {
            open.password = Some(Password::new(given));
        }
        Ok(())
    }

    fn preserve_reread(&mut self, index: usize, fresh: &mut D, outside: bool) -> Result<(), RpcError> {
        let open = &mut self.docs[index];
        fresh.carry_kdm_state_objects(&open.doc).map_err(RpcError::internal)?;
        if open.doc.dirty() || open.unsaved {
            return Ok(());
        }
        let saved = open.doc.editor_state();
        fresh
            .restore_editor_state(&saved)
            .map_err(|message| RpcError::kit_detail(ErrorReason::FileConflict, format!("editor state no longer resolves after reread: {message}")))?;
        if !outside {
            return Ok(());
        }
        if open.doc.reconcile_reread(fresh).map_err(|message| RpcError::kit_detail(ErrorReason::FileConflict, message))? {
            open.doc.mark_saved();
            std::mem::swap(&mut open.doc, fresh);
            return Ok(());
        }
        let state = open.doc.inspect().map_err(RpcError::internal)?;
        let mut history = open.doc.revision() != 0 || state["canUndo"] == true || state["canRedo"] == true;
        if let Some(model) = &self.model {
            let kdm_state = (model.kdm_state)(&mut open.doc, &mut open.exchange).map_err(|error| model_error(&error))?;
            history |= [kition_kit::kdm::UndoScope::Person, kition_kit::kdm::UndoScope::Agent]
                .into_iter()
                .any(|scope| kdm_state.can_undo_in(scope) || kdm_state.can_redo_in(scope));
        }
        if history {
            return Err(RpcError::kit_detail(ErrorReason::FileConflict, "this kit cannot reconcile retained session history after a file reread"));
        }
        Ok(())
    }
}

/// [`run`] for the kit `manifest` (its `kit.json`) declares, with the commands that are
/// [`KitInfo::sandboxed`] and the [`KitInfo::volatile`] inspect keys.
pub fn run_manifest<D: KitDocument + Send + 'static>(manifest: &str, sandboxed: &[&str], volatile: &[&str]) -> ExitCode {
    match KitInfo::from_manifest(manifest, sandboxed, volatile) {
        Ok(kit) => run::<D>(&kit),
        Err(error) => {
            eprintln!("kit: {error}");
            ExitCode::from(2)
        }
    }
}

/// [`run_manifest`] with the object model served through the engine's change exchange
/// ([`Headless::with_kdm_state_port`]).
pub fn run_manifest_model<D: KitDocument + KdmStatePort + Send + 'static>(manifest: &str, sandboxed: &[&str], volatile: &[&str]) -> ExitCode {
    match KitInfo::from_manifest(manifest, sandboxed, volatile) {
        Ok(kit) => serve_backend(&kit, Headless::<D>::with_kdm_state_port(kit.clone())),
        Err(error) => {
            eprintln!("kit: {error}");
            ExitCode::from(2)
        }
    }
}

/// The kit executable's `main`: serves documents of type `D` headless when the
/// host launches it (`--kition-kit` and the `KITION_KIT_*` environment).
pub fn run<D: KitDocument + Send + 'static>(kit: &KitInfo) -> ExitCode {
    serve_backend(kit, Headless::<D>::new(kit.clone()))
}

/// Serves `backend` (a [`Headless`] built with or without the object model) when the host
/// launches the kit.
pub fn serve_backend<D: KitDocument + Send + 'static>(kit: &KitInfo, backend: Headless<D>) -> ExitCode {
    // Before anything of the engine runs: the host owns every file (engine contract E22).
    kition_kit::host::set_hosting(HOSTING);
    let name = kit.id.trim_start_matches("kit.");
    let config = match LaunchConfig::from_env() {
        Ok(config) => config,
        Err(error) => {
            eprintln!("kition-{name}: {error}");
            return ExitCode::from(2);
        }
    };
    match serve(config, backend) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("kition-{name}: {error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod comment_tests;
#[cfg(test)]
mod font_tests;
#[cfg(test)]
mod gate_tests;
#[cfg(test)]
mod hosting_tests;
#[cfg(test)]
mod invalid_value_tests;
#[cfg(test)]
mod password_tests;
#[cfg(test)]
mod resource_tests;
#[cfg(test)]
mod template_ready_tests;
#[cfg(test)]
mod template_tests;
