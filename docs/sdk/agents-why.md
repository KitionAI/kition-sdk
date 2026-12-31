---
layer: architecture
summary: Why an agent edits documents more reliably through kits than by screenshots or by rewriting file bytes: nine principles, each with its mechanism and an example.
read-when: You judge whether to give an agent kits instead of screen control or file rewriting, or design an agent surface and need the reasons behind it.
deeper: khp.md, kca.md, agent.md
---

# Why agents work well with Kition: the principles

This page explains why an AI agent can create, edit and check documents through Kition's kits more
reliably than by clicking through an editor or rewriting a file's bytes. It states each principle
with the problem it solves, what Kition does instead, the mechanism behind it, and a real example.

## Where agents struggle with documents

Without a kit, an agent has three ways to change a document, and each one makes it guess:

- **Drive the editor's screen.** The agent reads screenshots and sends clicks and keys. It has to
  find a button by its looks, it cannot tell what a click did except by taking another screenshot,
  and the result depends on the window size, the open panel and the current selection.
- **Rewrite the file format.** The agent unzips the file and edits its XML or binary records. It
  has to know the format's internal words, keep cross-references consistent by hand, and nothing
  lays out, recalculates or tells it that the result no longer opens.
- **Call a programming library made for developers.** The agent writes code against an API with
  thousands of members, several ways to do the same thing, and errors written for a person who can
  read the source.

Kition gives the agent a fourth way: the kit for that kind of file, reached through the
[Kit Harness Protocol](khp.md) (KHP). The principles below are why it works.

![The loop an agent runs on every kit: inspect the document, find a command, run it in the kit's engine, check the result; risky work goes to a draft that only a person merges](images/agent-loop.svg)

## 1. The same few tools on every kit

**The problem.** A tool per editor action means hundreds of tools per kind of file, a tool list
too long for a model, and a new set to learn for each kind of file.

**What Kition does.** Every kit offers the same handful of tools: `<prefix>_inspect` to read,
`<prefix>_commands` to find a command, `<prefix>_run` to run command steps, `<prefix>_query` and
`<prefix>_batch` for objects, `<prefix>_check` to verify, `<prefix>_create`, `<prefix>_export` and
the draft tools. `<prefix>` is the kit's prefix (`note`, `slide`, `sheet`).

**The mechanism.** A kit is an MCP server that follows KHP's tool conventions
([khp.md](khp.md#what-khp-is)). `<prefix>_run` runs any command by its id, so the commands are data
the agent looks up, not tools it must be given in advance. The arguments and result shapes are the
same in all 16 kits, so the loop learned on one kit (inspect, commands, run, check) is the same
call on the next. `kition mcp --unified` goes further: one `kit_<action>` set serves every kit, and
the file's extension selects the kit ([agent.md](agent.md#connect-your-agent)). Within one
`<prefix>_run`, a step that creates an object may be named (`as: "card"`), and a later step writes
`"$card"` for its id, so one call can create an object and format it.

**Example.** The calls `examples/agent-mcp/run.mjs` in kition-sdk makes against the Note kit:

```js
await call('note_inspect', { path: 'Notes.md', preview: false })
await call('note_run', {
  path: 'Notes.md',
  steps: [{ command: 'section.insert', params: { markdown: '## Agent review 2\n\n- [ ] Check the numbers' } }],
})
await call('note_check', { path: 'Notes.md' })   // 0 diagnostics, 0 errors
```

## 2. The agent reads the document's model, not pixels

**The problem.** A screenshot shows how a document looks, not what it is: which text is one
paragraph, which shape is in which group, which cell holds a formula. A raw file shows what it is
in the format's own words, spread over several parts.

**What Kition does.** `<prefix>_inspect` answers the document as JSON (with a rendered preview when
asked), and `<prefix>_query` reads typed objects with ids and fields. Every id the agent reads is
the one it writes with, and every value comes back in the form a write takes.

**The mechanism.** A kit's document is one table of objects with ids, types and fields, declared by
the kit's schema ([kdm.md](kdm.md#one-table-of-objects)); `describe` answers the schema to the
agent. Addresses are absolute: an id, page, slide or cell that one call answers means the same in
every later call, and no call depends on a "current" slide or on the selection
([khp.md](khp.md#what-khp-guarantees)). **What is read is what is written**
([kca.md](kca.md#objects)): a text a receipt reports is the string `set` takes. Every accepted
write answers what it changed, in the same ids and field names
([agent.md](agent.md#what-a-write-changed)), so the agent does not read the whole document again
to see its own edit.

**Example.** `<prefix>_query` follows fields from the root (`follow: "slides.0.shapes"`), and one
key of a map field in a write's `changes` reads `{ field: "attrs.stretch", before: 100, after: 200 }`:
the same path and value a `set` would take.

## 3. One name and one form for each value

**The problem.** When a library accepts a value several ways, or two parts of a product call one
concept by two names, a model copies whichever form it saw last, and a different form in the next
call means a different result or an error.

**What Kition does.** A concept has one name, one shape and one unit wherever it appears: in a
command's parameter, in what `<prefix>_inspect`, `describe` and `<prefix>_query` read, in a
receipt, and in the stored field, the same in all 16 kits ([kca.md](kca.md#one-vocabulary-in-16-kits)).
A command id is `namespace.action`, where the namespace is the object (`layer`, `page`, `comment`),
not a menu or a toolbar tab, and a shared action has one id in every kit (`file.export`,
`comment.add`). There are no aliases: a command has one id, and a renamed id is gone.

**The mechanism.** Rules are kept by checks, not by memory ([kca.md](kca.md#what-keeps-the-names-stable)):
`base/tools/vocabulary.mjs` checks every kit's stored model and command catalogue against the
vocabulary and fails the kit's CI on a new finding, and `base/tools/check-common.mjs` checks that a kit
answers each shared action by its one id. Values that differ in storage are converted at the agent
boundary rather than offered in two forms: a time stored in ticks is read and written by the agent
as one number of seconds.

**Example.** From the vocabulary rules in [kca.md](kca.md#one-vocabulary-in-16-kits): position and
size is `frame`, `{x, y, width, height, rotation?, flipH?, flipV?}`, never `[x, y, w, h]`; a colour
is `{"rgb":"#2E6FD8"}` in every kit, never a bare `"#RRGGBB"`; a preview of one frame of a
composition is `{ "id": "comp:3", "time": 1.5 }`.

## 4. Every call is checked first, and every error says what to do

**The problem.** A call with a wrong parameter that half-works is worse than one that fails: the
document changes in a way nobody asked for. An error written as prose for a developer leaves the
model to guess the fix.

**What Kition does.** Every command an agent may run has a JSON schema, and `<prefix>_run` checks
every step against it before anything runs. A failed call answers a structured error,
`{ code, message, index?, retryable? }`: `code` from [one list for all kits](errors.md) (`invalid-params`, `not-found`,
`read-only`, `unknown-command`, `conflict`, ...), `index` the failing step, and a message that names
the right form.

**The mechanism.** A command without a schema is not offered to an agent at all (KHP A6). A
parameter the command does not take is refused with the members the command does take and the one
written form ([agent.md](agent.md#the-server)). A command search that matches nothing answers the
nearest commands, marked `closest`, instead of an empty list (KHP A49). `<prefix>_commands` shows
each command's parameters in one line, with `?` after an optional one and an enum's values joined
by `|`, so the agent writes the call from what it was shown, not from a guess.

**Example.** A step that gives `task.set` a parameter it does not take is refused with:
`` `task.set` has no parameter `done` (it takes `id`, `checked`); write it as task.set {id, checked} ``
([kca.md](kca.md#what-keeps-the-names-stable)). A command's parameters in a search answer read
`{text: string, align?: left|center|right}`.

## 5. The kit computes the result and checks it

**The problem.** An agent that rewrote a file cannot see whether text now overflows its box,
whether a formula fails, or whether a link points nowhere. A command's answer only says that the
command ran.

**What Kition does.** The kit's own engine computes every result: it recalculates, lays out and
renders, the same engine that runs in the kit's editor. `<prefix>_check` then answers what the kit
finds wrong with the file as diagnostics, `{ code, severity, target, message, fix? }`, and every
accepted write also reports the diagnostics it made or resolved.

**The mechanism.** A diagnostic's `code` is stable across the kit's versions (`slide.text-overflow`,
`sheet.formula-error`), so agents and tests match on the code, never on the message. `target`
names the object, page, slide or cell it is about, in the ids the agent already uses. A check never
changes the document, and a `fix` is a command hint the agent may run, never run for it
([platform: Verify](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/sets/agent.md#5-verify)). Each kit publishes its catalogue of codes
(`agent/checks.json`), which the server lists as a resource
([agent.md](agent.md#instructions-and-kit-resources)).

**Example.** An entry of the Note kit's check catalogue (`agent/checks.json` in kition-note):

```json
{
  "code": "note.broken-link",
  "severity": "error",
  "summary": "A wikilink or Markdown link names a file that does not exist, or has no target.",
  "fixture": "check-broken-link.md"
}
```

## 6. Edits are transactions a person can review and take back

**The problem.** A sequence of clicks or file writes that stops half-way leaves a document nobody
meant. An agent's edits mixed into the person's undo history are hard to tell apart and to take
back.

**What Kition does.** A `<prefix>_run` applies all its steps or none: when one step fails, the steps
before it are taken back, and the error says only what was verified: taken back, still there
unsaved, or not known, for the agent to inspect. Every edit is recorded as the agent's, for the person who
started it. The agent's undo takes back only the agent's steps, and the person's undo only the
person's. Large or risky work can go to a **draft**: the agent marks it ready, and only a person
merges or discards it. A call leaves no state behind: the kit's selection and current part are put
back after it.

**The mechanism.** Every command becomes one transaction of the Kit Data Model, applied only when
all its operations pass, and each applied transaction is a change with an **origin** (`person`,
`agent`, `extension`, `import` or `system`, with who) ([kdm.md](kdm.md#every-change-is-a-transaction)).
Undo applies a step's inverse as a new change, so it takes back that step and keeps what others did
since ([kdm.md](kdm.md#undo-per-author)). A draft is a fork of the document's KDM state; merging it is
one change and one undo step, refused, naming each collision, only when both sides changed the same
thing ([kdm.md](kdm.md#drafts)). Merge and discard are never tools: a model's output cannot approve
itself ([agent.md](agent.md#drafts)).

**Example.** A page that embeds a kit reviews the agent's draft with the person's click
([embed.md](embed.md#the-agents-draft-reviewed-in-your-page)):

```ts
editor.on('draft', async ({ state }) => {
  if (state !== 'ready') return hideReview()
  const { summary, before, after } = await editor.draft.compare({ maxSize: 640 })
  showReview(summary, before, after) // created / changed / deleted objects, and PNGs of both sides
})
mergeButton.onclick = () => editor.draft.merge()     // one undo step of the person's, with the agent as its author
discardButton.onclick = () => editor.draft.discard() // the document stays as it is
```

## 7. A person and an agent work on the same open document

**The problem.** An agent that writes a file while a person has it open either overwrites the
person's unsaved work or is overwritten by it, and neither knows what the other changed.

**What Kition does.** When the file is open in the kit's editor, the agent's call applies to the
open document, joins its undo history as the agent's step and shows at once, or is refused; it
never writes the file under unsaved edits ([khp.md](khp.md#what-khp-guarantees)). A page that
embeds an editor gives its own agent the same tools on the open document with `editor.agentPort()`,
and the agent edits no more than the person may ([embed.md](embed.md#your-agent-in-the-open-editor-editoragentport)).
Each answer tells the agent what others changed since its last read.

**The mechanism.** Every read and write answers `revision`, a short token for the document's state.
A write that passes it back as `basis` gets `others`, what people, other agents and other programs
changed since, as one change set; when they changed or moved an object the write acts on, the
write is refused as `conflict` before anything runs, with where the object is now and the revision
to pass next ([agent.md](agent.md#what-others-changed)). When the file changed outside between two
calls, the next read says so and the next write is refused once, so the agent reads again before it
edits by ids it read earlier (KHP A56).

**Several agents on one file.** Kition on one machine locks no file and merges no versions of it. When
what a write acts on was changed after its `basis`, nothing runs and the agent reads again; a change
elsewhere is kept beside its own. Who made the change does not matter, so a main agent and its
sub-agents on one connection are checked against each other too. Give each its own sheet, slide or page
and name objects by id. Locks and co-editing in real time are part of Kition One ([collab.md](collab.md)).

**Example.** The page side of an agent in the open editor, from [embed.md](embed.md#your-agent-in-the-open-editor-editoragentport):

```ts
import { relayAgentPort } from '@kition/sdk/embed'
const port = editor.agentPort({ principal: 'agent:assistant', label: 'Assistant' })
void relayAgentPort(port, {
  next: async () => { const r = await fetch('/agent/next'); return r.status === 204 ? null : r.json() },
  reply: async (message) => { await fetch('/agent/reply', { method: 'POST', body: JSON.stringify(message) }) },
})
```

## 8. The agent sees a small surface, not the whole editor

**The problem.** An editor has many commands that only make sense for a person: printing, dragging
a comment, setting a comment's author, the variants a toolbar offers for one action. Offering them
all to a model gives it more ways to choose wrong.

**What Kition does.** A kit lists the commands that are for a person only in its manifest's
`agent.editorOnly`, each with what an agent uses instead. `<prefix>_commands` does not list them,
and a step that names one is refused with that text before anything runs
([agent.md](agent.md#the-server)). A search that finds nothing else says that the editor has them.

**The mechanism.** The closing is enforced by the server and the kit's own gate, not by the
agent's instructions. Some reads are closed in every kit because a tool already does them:
`file.inspect` (use `<prefix>_inspect`), `file.render` (`<prefix>_inspect` with `preview: true`)
and `file.export` (`<prefix>_export`). A comment an agent writes is its caller's: `author`,
`name` and `created` of `comment.add` are closed to agents.

**Example.** An entry of the Slide kit's `agent.editorOnly` (`kit.json` in kition-slide): the
person's `shape.insert` points the agent at the one form that creates every kind of drawing.

```json
"shape.insert": "drawing.insert {kind: \"shape\", geometry: {preset}, frame, fill, stroke, text}"
```

## 9. What the agent is told comes from the kits themselves

**The problem.** Instructions written apart from the product drift from it: a guide names a
command that was renamed, a skill shows a parameter that no longer exists.

**What Kition does.** The server's `initialize` instructions include each kit's own guide for
models, `agent/guide.md`, the start section that an agent must know before it plans
([agent.md](agent.md#instructions-and-kit-resources)). The kit's manifest, guide and check
catalogue are MCP resources. `<prefix>_commands` reads the running kit's catalogue, so a search
never answers a command the kit does not have.

**The mechanism.** The kit's guide is the only source: the per-kit skills of Kition's agent plugins
are generated from each kit's `agent/guide.md` and `kit.json` by `tools/agent-plugin-skills.mjs` in
kition-sdk, whose `--check` fails when a skill differs from its guide. `tools/docs-gen/build.mjs`
writes a reference of every command for agents, `llms.txt` and `commands.jsonl`, from the same
committed catalogues as the SDK's command types ([integration-reference.md](integration-reference.md)).
The general skill, [skill/SKILL.md](skill/SKILL.md), is the same loop as principle 1.

**Example.** In the server's instructions, each kit's start section comes under a heading that
names the kit and its tools: ``## Slide kit (`slide_*` tools)``. The text is the part of the kit's
guide between `<!-- agent-start -->` and `<!-- /agent-start -->`.

## What this means for you

- **Fewer tokens.** The agent reads a short tool list, a compact JSON model instead of screenshots,
  and the change set of its own write instead of the whole document again.
- **Fewer failed calls.** It writes each value in the one form it was shown, a wrong call is refused
  before it runs with the form that works, and a command search never comes back empty.
- **Safer edits.** A failed run changes nothing, a person reviews drafts and keeps their own undo,
  and an edit on an object someone else just changed is refused instead of applied blindly.
- **Checked results.** The kit's own engine computes and checks what the agent made, with codes a
  program can match.
- **One integration.** What the agent learned on one kit works on the other 15, in any agent
  harness that speaks MCP, headless on a file or live in the editor a person has open.

To connect an agent, see [agent.md](agent.md); for the protocol, [khp.md](khp.md) and the
[KHP specification](https://github.com/kitharness/kitharness/blob/main/spec/agent.md); for the
names an agent writes, [kca.md](kca.md); for how changes are stored, [kdm.md](kdm.md).
