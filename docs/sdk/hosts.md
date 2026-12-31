---
layer: guide
summary: Driving the kits from any language through kition serve: starting it, JSON-line requests by path, errors, hosts that serve files themselves, a desktop app.
read-when: You write a host in Python, Go or another language that opens a workspace's files in kits through kition serve and its JSON lines.
deeper: headless.md
---

# Hosts in any language

A host is a program that opens a person's files in Kition's kits: a desktop app, a server, a
script. It does not matter what language it is written in. Every host uses the kits the same way:
it starts one program, `kition serve`, and talks to it in JSON, one line at a
time, on that program's standard input and output. Files are named by their path in a workspace
folder.

`kition serve` does the rest of what the [Kit Process Protocol](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/kit-process-protocol.md)
asks of a host, so no host has to implement it:

- it starts each kit's headless executable when a file of its kind is first opened, and stops it
  when the host goes away;
- it gives the kit a file handle for each file instead of a path, and answers the kit's `storage.*`
  requests from the workspace, never outside it, never a hidden file (`.git/`, `.kition/`);
- a save is written to a temporary file and moved into place in one step, and only while the
  file is still the version the kit read: if someone changed it meanwhile, the save fails with
  `file_conflict` and their change is kept;
- a new document never replaces a file.

The examples in [`base/examples/hosts/`](https://github.com/KitionPkg/kition-base/tree/main/examples/hosts) are complete hosts in Python, Node and
Go, each in one file with nothing but its standard library. The tests of Kition Base run all three.

## Start it

```sh
npm install -g @kition/cli          # or install.sh / install.ps1 (cli.md)
kition kit install note table       # the kits your host opens; --all for every kit
kition serve --workspace <folder>
```

With neither `--kit` nor `--kits-dir`, `kition serve` runs the version in use of each kit
installed in the kit store, `~/.kition/kits` ([cli.md](cli.md#the-store)); it installs no kit
itself, so install the kits your host needs first. `--kit <executable>` names a kit built
elsewhere (its `kit.json` is the nearest one above it) and `--kits-dir <folder>` a folder with one
folder per kit holding its `kit.json`; with either, the store is not used.

The process ends when its standard input closes, after the calls that run have ended and its kits, which
save what they hold, are shut down. It does not wait for a host that reads no answers any more.

Both this program and `kition mcp` offer `--sandbox`, `--no-system-fonts`, `--call-timeout-secs` (120),
`--idle-timeout-secs` (600), and optional `--memory-limit-mib`. Calls to one document are FIFO;
different documents have independent workers. Idle reclaim saves dirty state first. See
[process controls](process-control.md) for platform enforcement, recovery and MCP control gaps.

## Talk to it

Each line you write is one JSON-RPC 2.0 request; each line it writes is one answer, with the
request's `id`. Answers come as requests finish, not necessarily in order: a host that sends one
request at a time can simply read the next line.

```text
→ {"jsonrpc":"2.0","id":1,"method":"kits.initialize","params":{"client":{"name":"my-app","version":"1.0"}}}
← {"jsonrpc":"2.0","id":1,"result":{"serviceVersion":1,"protocolVersion":1,"workspace":true,"kits":[{"id":"kit.note","name":"Note","extensions":["md","markdown"],"creates":["md"],"installed":true}]}}
→ {"jsonrpc":"2.0","id":2,"method":"documents.open","params":{"path":"Plan.md"}}
← {"jsonrpc":"2.0","id":2,"result":{"kitId":"kit.note","documentId":"82aab04c…:1","path":"Plan.md","format":"markdown","readOnly":false,"dirty":false,"canUndo":false,"canRedo":false,"conflict":false,"details":{…},…}}
→ {"jsonrpc":"2.0","id":3,"method":"command.execute","params":{"kit":"kit.note","documentId":"82aab04c…:1","command":"block.append","params":{"markdown":"- [ ] Ship the plan"},"origin":"system"}}
→ {"jsonrpc":"2.0","id":4,"method":"documents.save","params":{"kit":"kit.note","documentId":"82aab04c…:1"}}
```

The methods, their parameters and their answers are in
[`base/schemas/kits-service.schema.json`](https://github.com/KitionPkg/kition-base/blob/main/schemas/kits-service.schema.json); generate types from
it if your language likes them.

| Method | Parameters | Answer |
| --- | --- | --- |
| `kits.initialize` | `client: { name, version }` | `serviceVersion` (1), `protocolVersion` (the kits', 1), `workspace`, `kits` |
| `kits.list` | none | `kits`: each kit's `id`, `name`, `extensions`, `creates`, `installed` |
| `kits.ping` | none | `{}` |
| `documents.open` | `path` | a document |
| `documents.create` | `path`, optional `options` (for example `width`, `height`) | a new document, saved so the file exists; when `path` exists the next free name is used (`Untitled 2.md`), so read the answer's `path` |
| `documents.get` | `kit`, `documentId` | the document |
| `documents.save` | `kit`, `documentId` | the document |
| `documents.saveAs` | `kit`, `documentId`, `path`, optional `format` | the document, which now lives in `path` |
| `documents.reload` | `kit`, `documentId` | the document read from its file again, its unsaved edits dropped |
| `documents.changedOnDisk` | `path` | `{}`; tell the kits a file changed outside them: a clean document is read again, one with unsaved edits gets `conflict: true` |
| `documents.close` | `kit`, `documentId`, optional `discardChanges` | `{}` |
| `documents.preview` | `kit`, `documentId`, optional `maxSize` | `{ mimeType, data }`, a base64 PNG |
| `documents.check` | `kit`, `documentId` | `{ diagnostics }`, every one the kit found |
| `command.list` | `kit`, optional `documentId`, optional `query` | `{ commands }` |
| `command.execute` | `kit`, `documentId`, `command`, `params`, `origin` (`user`, `agent` or `system`), optional `originLabel` | `{ changed, result, document }` |
| `model.describe`, `model.batch` | `kit`, `documentId`, and the batch | as in the [object model](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/object-model.md) |
| `tools.list`, `tools.call` | as MCP's `tools/list` and `tools/call` | the kits' agent tools, for a host's own agent |

`origin` says who made a change: `user` is the person, `agent` an agent acting for them (a
separate connection to the kit, with the agent's limits), and `system` the host itself acting on
the person's behalf, for example importing mail into a table. A `system` change is no undo step:
neither the person's undo nor an agent's takes it back. `originLabel` names the host feature
(`emailsync`) in the document's history. A kit that cannot keep a change out of undo refuses
`system` with `command_disabled`.

## Errors

An error has a `code` and a stable `data.reason`; `data.detail` is a message for logs. Match on the
reason: [errors.md](errors.md) says why, and how a kit's reasons read in an agent's call.

| Reason | Code | Meaning |
| --- | --- | --- |
| `file_conflict` | -32015 | The file changed since the kit read it; nothing was written, and the document's `conflict` is `true`. `documents.reload` takes the file, `documents.saveAs` keeps the edits elsewhere |
| `file_not_allowed` | -32018 | The path is outside the workspace or hidden |
| `invalid_path` | -32602 | No kit opens this kind of file, or the file does not exist |
| `unknown_kit` | -32602 | No kit has this id |
| `kit_unavailable` | -32050 | The kit is not installed, could not start, or stopped; a retry starts it again |
| `call_timeout` | -32051 | A request exceeded its deadline; the worker was stopped and its next use reopens the saved file |
| `memory_limit` | -32052 | The resident monitor stopped the worker for exceeding its memory ceiling |
| `document_not_found` | -32010 | No such open document |
| `command_not_found`, `command_disabled`, `invalid_params` | -32020, -32021, -32022 | The command is unknown, not enabled now, or its parameters are wrong |
| `unsupported_format` | -32012 | The kit cannot open, save or export this format, or the file is damaged |
| `password_required` | -32024 | The file is encrypted: ask the person for its password and send `documents.open` again with `password` |
| `password_incorrect` | -32025 | The password does not open the file |

## Encrypted files

Give the password of a file as `password` in `documents.open`, once the service answered
`password_required`: `{ "path": "Plan.docx", "password": "…" }`. The request goes over standard input,
so the password is in no command line. The service keeps it in memory for as long as it runs, to open
the file again when a kit's process starts again, and writes it nowhere; no answer or error holds it.
`KITION_DOCUMENT_PASSWORD` in the service's environment is used for the encrypted files you give no
password for. The document's `encrypted` is then `true`, and nothing that holds its content is kept in
the workspace's `.kition/` folder: no version history, no comments beside the file, no agent's draft
([document data](document-data.md#opening-a-document), D21).

## Hosts that serve files themselves

A host that keeps files somewhere other than a local folder (a cloud store, a database, a page's
storage) can speak the Kit Process Protocol to each kit directly instead, and serve `storage.*` from its
storage: the [protocol](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/kit-process-protocol.md), its
[schema](https://github.com/KitionPkg/kition-base/blob/main/schemas/kit-process-protocol.schema.json), and [files beyond the open document](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/files.md)
say everything it must do. The published kits are its test: the `regressions/issue-2` case in
the SDK drives a kit that way, with nothing but a socket and JSON.

## A desktop app on the gateway

`kition serve` suits a host that edits files itself and shows no kit editor. A desktop app that
shows kit editors and also writes (an agent's tools, its own mail sync or import) uses
`kition gateway` instead: the gateway is the one process that holds the workspace's kits, so an
editor open on a file sees every write to it at once. Use one or the other for a workspace,
never both.

1. Install the kits once: `kition kit install table note --progress json` (each download's
   progress as JSON lines on stderr, to show in the app).
2. Start one gateway per open workspace, with a host token of your own:

   ```sh
   KITION_GATEWAY_HOST_TOKEN=<32 to 256 random characters> \
     kition gateway --workspace <folder> --stdin-lifetime
   ```

   Read the ready line on stdout and the launch token from the lockfile it names
   ([cli.md](cli.md#the-gateway)). The gateway stops, saves and removes its lockfile when its
   stdin closes, so it never outlives the app.
3. Show the editor page ([gateway-page.md](gateway-page.md)) in the app's web view, through a
   same-origin proxy that adds `Kition-Token` and drops `Origin`, `Cookie` and `Referer`.
4. Write through `POST /api/v1/mcp/kits`, the same tools an agent has, on a connection of your
   own (`Kition-Mcp-Connection`). For the app's own writes, mark them as the app's:

   ```sh
   curl -s "$URL/api/v1/mcp/kits" -H "Kition-Token: $TOKEN" -H "Kition-Host-Token: $HOST_TOKEN" \
     -H 'Content-Type: application/json' -H 'Kition-Mcp-Connection: myapp-host-0123456789' \
     -H 'Kition-Mcp-Options: {"origin":"system","originLabel":"emailsync"}' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"table_run","arguments":{"path":"contacts.ktable","steps":[{"command":"record.add","params":{"table":"table:1","records":[{"values":{"name":"Ada Lovelace"}}]}}]}}}'
   ```

   Such a run is the app's change: the open editor says "Edited by the app (emailsync)", it is
   no step in the person's or an agent's undo history, and a change made to the file outside
   the app does not refuse it (the answer says so in `changedOutside`, once; the agents are
   still told, and refused once, for themselves). Its steps are written as `table_commands` lists
   them and take the same parameters whether the file is open in an editor or not. It takes no draft, no
   `edit.undo`/`edit.redo` step and no `table_batch`. Without the host token the gateway answers
   `403`; an agent's `kition mcp`, which relays with the lockfile's token, never can.

An agent's connection keeps the defaults: its writes are the agent's, in the agents' undo scope,
and the first write after a change made outside is refused once (`failed`, with `changedOutside`
in the error's output), so the agent reads
again before it edits by ids it read earlier. A host connection that writes as an agent and wants
no such refusal sends `{"guard":"off"}` in `Kition-Mcp-Options`.

`<kit>_inspect` and `<kit>_run` answer an open file in the same shape as a closed one but for the
document's place: with `live: true` the editor answered, and what `<kit>_inspect` gives at the top
for a closed file (`summary`, `dirty`, `canUndo`, `details`) is under `document` (`document.details`).

`<kit>_create` makes the missing folders of its path inside the workspace (`mail/x.ktable` with no
`mail/` yet); a path through a link out of the workspace is still refused.
