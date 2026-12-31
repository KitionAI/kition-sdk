---
layer: architecture
summary: The Kit Harness Protocol explained: the three layers, what KHP defines and guarantees, a session, how Kition implements it, and why each main part is built so.
read-when: You need how an agent talks to a kit (tools, all-or-none steps, checks, drafts) or why KHP is shaped this way, before you implement or use it.
deeper: kca.md, kdm.md, agent.md
---

# KHP: how an agent talks to a kit

This page explains the Kit Harness Protocol (KHP), the top of Kition's three layers: the open
protocol by which an AI agent uses a kit. It says what the protocol defines, what it promises an
agent and the person who started it, how Kition's kits and the `kition` command line implement it,
how it sits on the other two layers ([KCA](kca.md) and [KDM](kdm.md)), and why each main part is
built the way it is.

## Three layers, one picture

Kition separates three questions, and each has its own layer:

| Layer | Answers | Defined in |
| --- | --- | --- |
| **KHP**, Kit Harness Protocol | How does an agent talk to a kit? The tools, their arguments and results, errors, checks, drafts and the safety rules | The open [KHP specification](https://github.com/kitharness/kitharness/blob/main/spec/index.md) |
| **KCA**, Kit Control API | What can an agent read and change? Each kit's commands and object types, and the names, shapes and units of their values | Each kit's command catalogue and schema, and the shared vocabulary ([kca.md](kca.md)) |
| **KDM**, Kit Data Model | How is a document stored? Objects, transactions, changes, undo, drafts, the file | The Kit Data Model ([kdm.md](kdm.md)) |

![Kition's three layers: agents reach a kit through KHP, people and programs through Kition's host protocols; all of them use the kit's commands and objects (KCA), which the engine writes as transactions of the Kit Data Model (KDM), saved to the file and the host's store](images/three-layers.svg)

KHP is only the agent's way in. A person works in the kit's editor, and your page or program talks
to a kit through Kition's own host protocols: the [Kit UI protocol](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/ui-protocol.md)
for an editor in an iframe, and the [Kit Process Protocol](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/reference/kit-process-protocol.md)
for a kit's executable started by `kition` ([architecture.md](architecture.md#the-pieces)). Those
are not part of KHP. All of these ways in end at the same commands, so what an agent does is what a
person could have done.

## What KHP is

A **kit** is the harness for one kind of file: it lets an agent look at the file, change it, let
the kit's own engine compute the result, check what it made, and hand the result to a person.
KHP says how, and nothing more: **a kit is an MCP server that follows KHP's tool conventions.** It
defines the tools, their arguments and results, the error codes, the rules every kit and harness
keeps, a small manifest (`kit.json`), three tiers and the conformance checker (`khp check`). How a
kit is built inside, its engine, data model, editor or storage, is its own.

| Capability | For code | For a file, through a kit |
| --- | --- | --- |
| **Observe** | Read the source | `<prefix>_inspect`: the document as JSON, and a rendered preview on request; `<prefix>_query` for objects by id |
| **Act** | Edit, run a shell | `<prefix>_commands` to find commands; `<prefix>_run` for 1 to 50 command steps; `<prefix>_batch` for object edits |
| **Execute** | Compiler, runtime | The kit's own engine recalculates, lays out and renders |
| **Verify** | Tests, type checks | `<prefix>_check`: diagnostics with stable codes |
| **Recover** | Branches, revert | Drafts the agent marks ready, which only a person merges or discards |

`<prefix>` is the kit's `agent.prefix` (`note`, `slide`, `sheet`). Every kit has the same tools
with the same arguments and result shapes, whatever its commands are. The
[specification's tool table](https://github.com/kitharness/kitharness/blob/main/spec/agent.md#1-tools)
lists them all, with `<prefix>_create`, `<prefix>_export` and the draft tools.

A kit names in its manifest the protocol version it follows and the tier it claims:
`"khp": "202612"` and `"level"`. A version is the month of the specification (`YYYYMM`). The tiers
add up: **basic** (the four core tools, a schema for every command, structured errors, the safety
rules), **Agent-ready** (works with no editor open, real previews and checks, create and export,
`_query` and `_batch` for a kit with an object model, no network) and **Agent-ready complete**.

## A session

An agent adds a section to a note, then asks the kit to check the file. These are the calls the
SDK's `examples/agent-mcp/run.mjs` makes against the Note kit:

```js
await call('note_inspect', { path: 'Notes.md', preview: false })
await call('note_run', {
  path: 'Notes.md',
  steps: [{ command: 'section.insert', params: { markdown: '## Agent review 2\n\n- [ ] Check the numbers' } }],
})
await call('note_check', { path: 'Notes.md' })   // 0 diagnostics, 0 errors
```

`note_inspect` reads the document, `note_run` runs the step through the Note kit's engine and saves
the file, and `note_check` answers `{ diagnostics }`, each `{ code, severity, target, message, fix? }`.
`kition mcp` adds to every accepted write what it changed (`changes`) and the diagnostics it made
or resolved ([agent.md](agent.md#what-a-write-changed)), so the agent need not read the document
again to see its own edit.

A failed call answers `isError`, with the error in `structuredContent.error`:
`{ code, message, index?, retryable? }`. `code` is one of a fixed list (`invalid-params`, `not-found`, `read-only`,
`unknown-command`, `not-allowed`, `unavailable`, ...; [errors.md](errors.md) has them all, with what
to do on each), `index` is the step that failed, and the message says what was wrong and what to
call next. When a step of a run fails, the steps before it are rolled back; when that does not work,
the answer says so, and the agent inspects the document before it goes on.

## What KHP guarantees

Each guarantee is a numbered requirement of the specification (A1 to A58, K1 to K21); `khp check`
tests them against the kit's running MCP server, and names the ones it cannot observe.

- **The same tools on every kit.** Learned on one kit, the loop inspect, commands, run, check works
  on the next.
- **Addresses are absolute** (A46, A47). An id, page, slide, sheet or cell that one call answers
  means the same thing in every later call. Nothing depends on a "current" slide or the selection,
  and a document has one id space at the tool interface.
- **A run is atomic** (A53). `<prefix>_run` applies all its steps or none.
- **An accepted edit is saved** (A50). A kit that cannot write a value to its file refuses the edit
  instead of dropping it on save.
- **Errors are structured and actionable** (A18, A48). The `code` is for the program, the message
  says where a right value comes from.
- **Command search never answers nothing** (A49). A query that matches no command answers the
  nearest ones, marked `closest`.
- **Checks do not change the document** (A21, A22). Diagnostics have stable codes
  (`slide.text-overflow`); agents and tests match on the code, never on the message. A `fix` is a
  hint the agent may run, never run for it.
- **Only a person merges** (A12 to A15). The agent may mark its draft ready or reopen it; merge and
  discard are never offered to a model.
- **Edits are attributed** (A11). An agent's edits are recorded as made by the agent for the person
  who started it, or kept apart in a draft.
- **The workspace is the boundary** (A29). Every path is relative to the workspace; a path outside
  it, through a link, or into a hidden folder is refused, the same way whether it exists or not.
  An export never replaces a file.
- **Changes made outside are noticed** (A56). When the file changed between two of the agent's
  calls, the next inspect says so, and the next run is refused once, so the agent reads again
  before it edits by ids it read earlier.
- **Calls go where the person is** (A7). When the file is open in the kit's editor, the call
  applies to the open document, joins its undo history and shows at once, or is refused; it never
  writes the file under unsaved edits.

## How Kition implements it

Kition's 16 kits are KHP kits. One MCP server serves all of them: `kition mcp --workspace <folder>`
([agent.md](agent.md)). Behind it, each kit's native executable runs the same engine as its editor.
The same tools are also reached through `kition gateway`, which edits files open in editors live
([gateway-page.md](gateway-page.md)), through Kition Desktop's loopback endpoint, and through an
embedded editor's `editor.agentPort()`, where an agent edits no more than the person may
([embed.md](embed.md)).

KHP asks nothing of a kit's inside. Kition's kits add what their platform gives: an object model
for `_query` and `_batch` (the [KCA](kca.md)), receipts and conflict checks read from the
[KDM](kdm.md)'s changes, and drafts that are forks of the document's KDM state, merged as one undo
step. A kit of another vendor can conform at the basic tier by wrapping an existing file library;
the specification's repository has a small Python kit for `.docx` files as its example.

## Why it is built this way

### A kit is an MCP server

**Why.** Every agent harness that speaks MCP can use every kit, with no adapter on either side. MCP
already says how to list and call tools; it does not say which tools a server for a spreadsheet
should have, what a failed edit does, or who approves a change. KHP is only that missing part.

### The same few tools on every kit, not one tool per command

**Why.** A kit has hundreds of commands, and 16 kits have thousands. A handful of tools, of which
`<prefix>_run` runs any command by its id, keeps the agent's tool list short, and what the agent
learned on one kit is the same call on the next. `<prefix>_commands` finds a command by its words
when the agent needs it, with its schema.

### Every command has a schema, and every result has one

**Why.** The kit checks a step's parameters before anything runs, so a wrong call fails with a
clear message instead of doing something else. A command without a schema is not offered to an
agent at all (A6).

### Absolute addresses, no hidden state

**Why.** A model cannot see an editor's current slide or selection, and it does not remember it
reliably. When every call names what it acts on, the same call means the same thing every time,
and an id read once can be used in every later step.

### All steps or none

**Why.** A run that stops half-way leaves a document nobody meant. Rolled back, the file is as it
was, the error names the failing step, and the agent fixes that step and runs again.

### The kit checks its own output

**Why.** An agent that changed a file cannot tell from the command's answer whether the result is
right: text may overflow, a formula may fail. `<prefix>_check` lets the kit's engine say so, with
codes a program can match, so the agent fixes what it finds instead of trusting that it worked.

### Drafts, and only a person merges

**Why.** A model's output must not approve itself. Large or risky work goes to a draft the person
compares with the file and merges as one step, or discards. A merge that would overwrite what the
person changed meanwhile is refused.

### The protocol says nothing about the inside

**Why.** A protocol that required Kition's data model or editor would be one vendor's API. Keeping
KHP to the tools and their rules lets any file library become a kit, and lets Kition's kits add
what their own platform offers without changing the contract an agent relies on.
