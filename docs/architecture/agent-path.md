---
layer: architecture
summary: One agent tool call from an MCP client to its receipt: kition mcp, checks before anything runs, premises, headless or live steps, rollback, drafts, save.
read-when: You change how kition mcp, kition-kits' tools or the Kit AI bridge handle an agent's call, or need where in the code a call is checked, run or refused.
deeper: ../standards/commands.md, ../standards/agent-interface.md, ../platform/sets/agent.md, ../sdk/agent.md, ../platform/kits/call-context.md
---

# One agent call, end to end

This page follows one `<prefix>_run` from an MCP client to the answer it gets back. It names the
code that checks, plans, runs, rolls back and saves the call, and the protocol message at each
boundary. The rules the call obeys are in the [command naming](../standards/commands.md) and
[agent interface](../standards/agent-interface.md) standards; the tool shapes and options are in
[the agent guide](../sdk/agent.md) and [`KitAgent`](../platform/sets/agent.md).

## The route of one call

```text
MCP client --stdio, JSON-RPC--> kition mcp            crates/kition-cli/src/main.rs (mcp)
                                  | a compatible gateway for this workspace, relay not disabled?
                                  |   yes: relay.rs --POST /api/v1/mcp/kits--> kition gateway (same code below)
                                  v   no: this process
                         kition_kits::mcp::handle_inner     tools/call
                                  | install_on_demand        kit supply (kition-cli supply.rs)
                                  v
                         kition_kits::tools::call_as_inner  checks, basis, guard
                                  |
            file open in a matching editor attached to the gateway, and no headless draft?
      yes: bridge "kit/call" {tool: "run"} --> gateway page --> "ai/run" (Kit UI protocol) --> editor engine
      no:  run_steps --> KitManager --agent connection, Kit Process Protocol--> headless kit
                                  |                              "command.execute" per step
                                  v
                         receipt, revision, save ("file.save"), document data
```

From `handle_inner` down the code is `crates/kition-kits`; the HTTP routes are
`crates/kition-kits-http`, the bridge's page `packages/gateway-page`, the editor's side
`packages/kit-editor`. A relayed call takes the same path inside the gateway's process.

## Where the call is served

`kition mcp` (`crates/kition-cli/src/main.rs`, `fn mcp`) first looks for a gateway unless it was
started with `--no-relay`: `relay::Plan::read` reads the options, and the relay then looks for the
workspace gateway's lockfile in the Kition run directory (`gateway.rs`). A gateway that is live,
serves the same canonical workspace, and has the same `--unified` setting, kition version and
gateway protocol gets every JSON-RPC message at its `POST /api/v1/mcp/kits`, with its token and the
call options (`--drafts`, `--guard`, `--require-basis`) in `Kition-Mcp-Options`. Any other gateway
is passed over, saying so on standard error. Without one, `kition_kits::cli::mcp::main` serves the
kits in this process over stdio (`mcp::serve_stdio`). When the gateway goes away, a message it never
received is served locally; one it may have run is not sent again, and the call answers a tool
error that says so (`relay.rs` module comment;
[editors attached to a gateway](../sdk/agent.md#editors-attached-to-a-gateway)). While relaying,
the gateway's kits serve: the options that choose this process's kits (`--kit`, `--kits-dir`,
`--sandbox`, the limits, `--index`, `--no-install`) apply only when this process serves, and
server-to-client notifications do not pass the relay.

The workspace is the folder given by `--workspace`, or the folder `kition mcp` starts in.
`KitManager` (`manager.rs`) starts kit processes on first use and keeps one per kit and document
path, with another for calls that name no path. Each process has two connections: `host`, which
answers the kit's `storage.*` and `history.readBlob` requests from the workspace, and `agent`, on
which the agent's calls run and which offers the kit no host services, so the kit itself knows the
caller is an agent. The kit never sees a path: the manager gives it a handle for each file.
`--sandbox` runs each kit process of this process under the platform's sandbox and refuses to
start where there is none.

An MCP connection is one agent, named by `mcp::Session` on `initialize` from `clientInfo.name`
and a suffix; that name is the author of its writes in the revision journal.

## Tools, and a kit installed on first use

`initialize` answers the server's instructions (`instructions_with`): what the installed kits
edit, whether drafts are on, and each kit's guide start section within 8,000 characters
([agent interface](../standards/agent-interface.md#rules) R12, C8). `tools/list` answers
`tools::offered`: each installed kit's `<prefix>_<action>` tools (`<prefix>_batch` only for a kit
with `agent.batch`), or with `--unified` one `kit_<action>` set routed by the file's extension.
With a kit supply that has kits not installed yet, the default mode adds `kit_inspect` for them.

`kition mcp` builds its kit list from the kit store (`crates/kition-cli/src/supply.rs`,
`installed`) and hands `KitManager` a `StoreSupply`; kits named by `--kit` or `--kits-dir` give it
no supply. On `tools/call`, `mcp::handle_inner` first answers a tool the server does not offer with
the JSON-RPC error `-32602`. For an offered `kit_<action>` tool, `mcp::install_on_demand` takes the
extension of `path`; when no installed kit opens it, it installs the kit from the index, one
install at a time per process, adds it to the manager and tries to send
`notifications/tools/list_changed` on stdio. A kit that cannot be installed is the call's answer:
`invalid-params` for an extension no kit opens, `not-allowed` for `--no-install` or another
protocol, and `unavailable` for any other failure, retryable only when the index or archive could
not be reached ([kits installed on first use](../sdk/cli.md#kits-installed-on-first-use)).

## Checks before anything runs

`tools::call_timed` and `tools::call_as_inner` (`tools.rs`) refuse a call before the kit is asked
to change anything. The main checks, in the order the code meets them:

| Check | Where | Answer |
| --- | --- | --- |
| A time in a run's or batch's parameters is not a number of seconds | `call_timed` (`kition_kit_process_protocol::seconds`) | `invalid-params`; seconds become the ticks the kit takes |
| A step names a command the kit keeps for a person (`agent.editorOnly`) | `refuse_editor_only`, then `context::refusal_before` | `unknown-command` with the call to use instead ([agent interface](../standards/agent-interface.md#rules) R4); an earlier step's own refusal, or the same step's invalid fields, is answered instead |
| Arguments a model filled in but left empty (`basis: ""`, `target: {}`) | `given::arguments` | read as not given |
| `draft: true`, or `--drafts` without `draft: false`, on a kit without `agent.drafts` | `call_as_inner` | `unsupported`, nothing changed |
| A host's system write (`origin: "system"`) as a draft, a batch, or with `edit.undo`/`edit.redo` | `refuse_system` | refused |
| `<prefix>_batch` on a kit without `agent.batch` (over MCP the tool is not offered: `-32602` first) | `call_as_inner` | `unsupported` ([agent interface](../standards/agent-interface.md#rules) R8) |
| `target` part and `basis` shape | `check_target_part`, `call_as_inner` | `invalid-params` |
| A write without `basis` under `--require-basis`, when the document has a journal (below) | `call_as_inner` | `invalid-params` |
| The file changed outside the server since the agent last read it, and the write has no `basis` (not with `--guard off` or a system write) | `outside::take_refusal` | `failed`, retryable, `changedOutside` |
| The write's premises, and an undo or redo that would take back another agent's step | `guarded`, `undo_refusal` | `conflict`, retryable (below) |
| `path` is a file of this kit | `kit_path` | `invalid-params`, naming the kit that opens the extension when one is known |
| `path` stays in the workspace: no `..`, no hidden segment, no link out | `KitManager::resolve` | `not-allowed` |
| An export command or export path in a run | `refuse_export_command`, `refuse_export_path` | refused; `<prefix>_export` is the way |
| Each step: five fields, `params` an object, `on` and `at` as the kit declares, `as` names, `$name` only for earlier steps | `context::plan_for`, `context::step_names` | `invalid-params` at the step ([commands](../standards/commands.md#steps) S1-S6, [V7](../standards/commands.md#values-and-order)) |
| A file parameter leaves the workspace or has an extension it does not take | `refuse_files` | `not-allowed` at the step |

The path, export and step checks run once the call is dispatched (`run_steps`, `run_on_draft`), so
a bad path is reported after the guard checks; in an open editor, the editor's own checks replace
`plan_for`. Not everything can be checked before the first step: a `$name` is resolved and each
command is checked by the kit as the step runs, after earlier steps changed the document. Of the
refusals found first, the earliest step's is answered (for one step, its own fields first), so a
later step never hides an earlier step's error ([agent interface](../standards/agent-interface.md#rules)
C7). `edit.undo`/`edit.redo` `params` that are not an object are refused like any command's.

The headless kit checks once more: `kition-headless` passes every `command.execute` through one
`CommandGate` (`crates/kition-headless/src/lib.rs`), which refuses unknown parameters and closed
commands in the same words, so a call that skipped the server's checks is still refused.

## Premises: `basis` and `revision`

The server keeps a journal (`tools/journal.rs`) for each document it can follow: the file the
headless kit edits, an agent's headless draft of it (`#draft`), and a file open in an editor with
the capability `changes` (`#editor`). Every agent connection to the server shares the journal of
the document it addresses. Inspect, query, run and batch on such a document answer a `revision`,
a short tag of the journal's head; a write that recorded no change set (a kit without an object
model) may answer none. The journal records each accepted write with its author and each change
found in the file by `outside.rs`. A call that passes `basis`, a revision it was given, is told
what others changed since (`others`) when the journal still covers that revision, and a write is
checked against it by `guarded` and `tools/guard.rs`, in the mode of `--guard`:

- `premise` (the default): refused when others deleted or relocated a target or its part, or
  changed a field the write reads or replaces;
- `epoch`: refused when anyone else changed the document at all;
- `off`: no premise or outside-change refusal, still told; the other checks, and the refusal of
  an undo that would take back another agent's step, still apply.

A write's premises are what it names: the ids in `on` and in the command's target parameter, other
parameters whose whole value names an object, the part it addresses. When the kit can plan,
`guard.rs` asks it through the Kit Process Protocol's `context.plan` (`begin`, `read`, `advance`,
`end` on a copy of the document) and `context.under`, which name the objects a place parameter
covers and the fields a command needs ([editor context](../platform/reference/kit-process-protocol.md#7a-editor-context)).
A refusal is `conflict`, retryable, with `conflicts` (each naming the object by its typed id and
why, or the whole document when the history is unknown) and the `revision` to read again from;
when another program renumbered a target, that revision is the agent's own `basis`, so it must read
again. A step that fails on its own while its premises are read is answered as that step's error,
not as a conflict, when the kit names the step and the cause is the step's own
([agent interface](../standards/agent-interface.md#rules) C7, `earlier_step_failed`). What a kit
declares so that its writes plan precisely is in [call context](../platform/kits/call-context.md).

## Headless: steps run as commands

With no editor holding the file, or for a headless draft, `run_steps` (`tools.rs`) runs the call on
the headless kit:

1. `kits.open(Caller::Agent, path)` opens the document (Kit Process Protocol `file.open` on a
   handle; the stored comments part is brought in by `document_data::bring_in`).
2. `context::save` reads the kit's editor state (`context.get`).
3. `receipts::before` reads the version (`model.version`) and the diagnostics (`file.check`).
4. For each step: `Bound::resolve` puts in the ids of named steps; `prepare` sets its selection and
   part (`context.set`, or the kit's `slide.go` or `page.go` when it has no hooks); `kits.execute`
   sends `command.execute` on the agent connection. The kit runs the command as one transaction
   with the agent's origin, one step in the agents' undo scope.
5. `context::restore_noted` tries to put the editor state back (`context.restore`) before the
   save, so a kit that writes view state into its file saves the person's, not the run's; what it
   could not put back is said in the answer.
6. When the call did not say `save: false` and the document has unsaved edits, `kits.save` sends
   `file.save`; then the receipt.

Steps run in order and the call is a list, not a program ([commands](../standards/commands.md#values-and-order)
R1). When some step declares `as`, a later step's exact `"$name"` is the id the named step answered,
the one id of its `ids`, or the one top-level object it created, read from `model.changes`
(`named_created`; V4, R3); in a call without `as`, `"$name"` is plain text.

## Live: the Kit AI bridge

When `tools::live` finds the file open in an editor of the same kit attached to the gateway, and
the call is not a headless draft, the call runs in that editor instead. `Bridge::find`
(`bridge.rs`) asks each attached page for `kit/documents` and skips a page that does not answer.
`Bridge::call` sends `kit/call` `{ path, kit, tool: "run", arguments }` over the page's event
stream (`GET /api/v1/kits/bridge`); the gateway page (`packages/gateway-page/src/page/bridge.ts`)
answers through `POST /api/v1/kits/bridge?session=` after it runs `ai/run` on the editor over the
Kit UI protocol. The edit lands in the editor's undo history in the agents' scope, one undo step
per changed command; the person sees it at once, the editor saves through its host
(`host/write`), and the answer carries `live: true`. In Motion, native media steps run headless on
the file before the editor's steps, wherever they stand in the call (`run_in_editor`); the answer's
`note` says when one ran ahead, and as they are never rolled back, a failure lists them as `completed`.

What the server can check depends on the editor's capabilities, which the page reports in
`kit/documents`: with `context` the run's call context uses the headless planner (`live_steps`);
with `changes` the server follows the editor's KDM state (`ai/version`, `ai/changes`) for the
receipt and the journal; with `premises` it guards premises through `ai/premise`. An editor without
`changes` has no journal: a call that passes `basis` there runs unchecked and its answer says
`guardUnavailable`. An editor without the `step-names` capability, or a Motion run with a native
media step, refuses `as` before anything runs (`refuse_names_in_editor`, S6). A read-only editor
refuses a saving run (`read-only`). The bridge is specified in
[`KitAgent` 8.3](../platform/sets/agent.md#83-kit-ai-bridge).

## When a step fails

The first failing step stops the call and the call is rolled back
([commands](../standards/commands.md#values-and-order) R2; [`KitAgent` Recover](../platform/sets/agent.md#6-recover)).

- **Headless.** `rolled_back` calls `restore`. It undoes each step that changed the document with
  `edit.undo` in the agents' scope, so earlier calls keep their undo history. A document that had
  no unsaved edits before the call and is not clean afterwards (undo failed, or there is none, as
  for a host's system write) is closed without saving and opened again from its file. On success
  the error names the step (`index`) and its cause (`step 2 (`x`) failed: ...`), lists the steps
  as `rolledBack` with `completed` empty, and says nothing was saved. A document that had unsaved
  edits is never reopened: undo alone puts it back, checked through `model.changes` where the kit
  has an object model. With no undo made, every step stays as `completed`; undone in part, or not
  back as before, the error lists neither and says which steps stay is not known. A failed save
  rolls back the same way; a save whose file was written but whose following read failed is not
  rolled back, and reports `saved: true`.
- **Live.** `live_run_failure` reads the editor's own `completed`, `rolledBack` and
  `editedMeanwhile`. A step refused for another session's lease keeps the steps before it; an
  editor that reports neither list leaves them unknown, and the message tells the agent to inspect.
- **Draft.** A failed draft run reloads the draft as stored before the call; when that fails, the
  completed steps stay and are stored in the draft.

A step that names an unknown command on the headless path gets the nearest command ids appended to
its message (`nearest_commands`); a command a kit keeps for a person is refused earlier, naming
the call to make instead. Errors reach the client as an MCP tool result with `isError: true` and
`structuredContent.error` `{ code, message, index?, retryable? }` (`mcp::tool_result`); a refusal
names the member, the value received and the one form
([agent interface](../standards/agent-interface.md#rules) R11).

## The receipt

An accepted run answers `completed` (each step's command, `changed: false` for a step that changed
nothing, and its result when it has one, cut to 8,000 characters with `truncated`), `saved` (as
the call asked), `document` (summary, `dirty`, `canUndo`, `canRedo`, and `warnings` when the save
could not keep a part), `note` when edits stay unsaved, and the receipt from `tools/receipts.rs`:

- `changes`: the whole call's change set, from `model.changes` since the version read before the
  first step, objects named by the ids the reads use; `changes: "summary"` by default (left out
  by default for some Motion and Photo runs), `"all"` or `"none"` on request;
- `changesUnavailable` instead of an empty set when there is none to give (no object model, a
  document replaced during the call, an editor without `changes`);
- `diagnostics: { new, resolved }`: `file.check` before and after, unless `check: false`, when
  both checks answered;
- `revision`: the journal head after the call, when the document has a journal;
- `others`, when the call passed `basis` and others changed the document.

A run whose last step closed the document answers that. `preview: true` adds the kit's rendered
after-picture as an MCP image; a render that fails adds `previewError`, and a screenshot fallback
that fails leaves the image out ([what a write changed](../sdk/agent.md#what-a-write-changed)).

## Drafts

`draft: true`, or `--drafts` unless the call says `draft: false`, sends the edits to the draft of
the file (`run_on_draft`). The workspace keeps one headless draft per file, shared by every agent
connection. On `kition mcp` and `kition gateway` the draft is headless even when an editor has the
file open (`kits.headless_drafts()`). `drafts.rs` keeps it in the file's document data,
`.kition/data/<fileId>/drafts/`: a fork of the file's KDM state (`model.export`, `model.open`) in
`kdmState` mode, or a copy of the file in `file` mode when the fork fails. Draft edits run like a
headless run on that document and are stored in the draft after each run that completed steps,
never in the file. The agent calls `<prefix>_draft_ready`; merging and discarding are the
person's, through `kition mcp drafts` or the gateway's `/api/v1/kits/drafts` routes, never a tool.
A merge onto a file that changed since the fork is refused as `stale` unless the person asks to
overwrite ([drafts](../sdk/agent.md#drafts); [document data](../standards/document-data.md) D11).

## The save

`KitManager::save` sends `file.save`; the kit writes the file from its object table through the
host's `storage.write` on its handle. Then `document_data::keep` writes the comments part
(`comments.json`) of `.kition/data/<fileId>/` under the store's writer lock, with the kit's own
KDM state (`model.state`) when none is stored. A part not kept (another application holding the
writer lock included) comes back as `document.warnings`; a kit without `comment.list` keeps none, as
[document data](../sdk/document-data.md#on-a-workspace-folder) states. `save: false` leaves the
edits unsaved in the open document and the answer says the next saving call writes them. How the
file and its data are written in general is in [a document from open to save](document-lifecycle.md).

## Why it is built this way

**Check what can be checked before the first step.** The shape of the call, its premises and its
files are checked before anything runs, so most refusals leave nothing to clean up and the agent
fixes one call instead of reading the document again. What depends on an earlier step's result is
checked as the steps run, and a failure there is rolled back as far as the path allows.

**The kit runs the commands, on its own agent connection.** The server plans and checks, but the
kit applies its own gate and stamps the agent's origin, so no host bug turns an agent's call into
a person's edit or opens a command the kit closed.

**One journal per document, shared by all agents.** A `basis` lets an agent write without reading
again, and the guard turns another writer's change into a precise `conflict`, not a silent
overwrite; without a journal the answer says so.

**The open editor runs the call when there is one.** The person sees the agent's edit where they
work, in their editor's undo history, and no second copy drifts from the one on screen.

**Rollback by undo, then by reopening.** Undoing in the agents' scope keeps earlier calls' undo
history; reopening a document that had no unsaved edits is the fallback that never loses the file.

**Drafts live with the file's data, and only a person merges.** A draft survives the server and
any editor tab, and the person stays the one who decides what reaches the file.
