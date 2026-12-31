---
layer: guide
summary: One list of error codes for every kit: the shape of an error, each code with what to do next, and the codes of kition serve, the embed and your services.
read-when: You handle a failed kit call in an agent, a host program or a page, or decide which code a new failure answers.
deeper: agent.md, hosts.md, embed.md
---

# Errors: one list of codes for every kit

This page lists the error codes of the Kition SDK and says what to do on each. The 16 kits have no
codes of their own for a failed call: a spreadsheet, a slide deck and a video project fail with the
same words, so the code that handles one kit handles all of them. It also gives the codes at the
other ways in (`kition serve`, an embedded editor, the services you implement) and why errors are
built this way.

## The rules

1. **Match on the word, never on the message.** The word is `error.code` in an agent's tool call and
   `data.reason` in the JSON-RPC protocols. The message is written for the model or the person who
   reads it and may change in any release. A JSON-RPC number may have another meaning in another
   protocol ([below](#why-the-word-and-not-the-number)); use it only for an error that has no word.
2. **The code says which kind of failure it is; the message says more.** For a wrong parameter the
   message usually names the member that was wrong and the form the command takes.
3. **`retryable: true` means that the call may succeed later.** It does not mean that nothing
   happened. Read again once; before you repeat a write, inspect the document. Without the flag, do
   not send the same call again: change it, or stop.
4. **An error says only what is known.** When a run fails at a later step, the answer says which
   steps were taken back or which stay. When neither is known, it says that, and you inspect the
   document.
5. **An unknown code is a plain failure.** A later version may add a code. Treat one you do not know
   as `failed`.

## The shape of an error

An agent's call fails with `isError: true`, and the error is in `structuredContent.error`:

| Member | Type | Meaning |
| --- | --- | --- |
| `code` | string | One of the [nineteen codes](#the-codes-of-an-agents-call) |
| `message` | string | What was wrong and, where something can be done, what |
| `index` | integer, optional | The step (`<prefix>_run`) or operation (`<prefix>_batch`) that failed, counted from 0 |
| `retryable` | `true`, optional | The call may succeed later |

This is what `kition mcp` answers, shortened, when an agent gives the Note kit's `task.set` a
parameter that it does not have:

```json
{
  "isError": true,
  "structuredContent": {
    "error": {
      "code": "invalid-params",
      "index": 0,
      "message": "step 0 (`task.set`) has invalid parameters: `task.set` has no parameter `done` (it takes `checked`, `id`); write it as task.set {checked, id}."
    },
    "rolledBack": []
  }
}
```

The agent does not have to look the command up again: the message has the parameters it takes.

The answer can also have members beside `error`. For a run that failed at a later step, `rolledBack`
lists the steps that were taken back and `completed` the ones that stay, where that is known
([agent.md](agent.md#the-server), "When a run fails").

## The codes of an agent's call

Every kit tool answers one of these, through `kition mcp`, `kition gateway` and Kition Desktop
alike. An editor's `editor.agentPort()` answers the same words, without `retryable` and without the
five codes that are about a kit's process or an encrypted file (`timeout`, `memory-limit`,
`cancelled`, `password-required`, `password-incorrect`).

`unavailable`, `timeout` and `conflict` are the codes that are `retryable` as a rule. The answer
decides, not this list: the flag may be left out when repeating a write could make it twice, and
another code can have it. Even with the flag, inspect the document before you repeat a write.

### The call is wrong: change it

| Code | When | What to do |
| --- | --- | --- |
| `invalid-params` | An argument, a step or a parameter is missing, unknown or has a wrong value; no kit opens the file, or the document to open does not exist | Write the call again as the message says |
| `unknown-command` | No command has this id, or a kit keeps it for a person | Take the command the message names, or search with `<prefix>_commands` |
| `invalid-op` | An operation of a batch is malformed | Correct it. `index` says which, when it is one operation |
| `invalid-value` | The document's schema does not take this value, field or position | Write the value in the form the schema has; `<prefix>_query` with `describe` lists the types |
| `not-found` | What the call names is not there: an object or a type of the document, or, for an export in the file's own format, the file | Read the document again for the ids it has now |
| `not-allowed` | The path is outside the workspace or hidden, the file is of a kind this parameter does not take, or the agent may not do this | Name a file inside the workspace, or tell the person which permission the message asks for. A path that is not allowed gets the same answer whether a file is there or not |
| `unsupported` | This kit, this format or this way of working does not have what the call asks for, such as drafts in a kit that has none | Use the way the message names, if it names one; do not send the same call again |

### The document is not ready for it

| Code | When | What to do |
| --- | --- | --- |
| `read-only` | The document is open for reading only, or a batch writes an object or a field that a batch cannot write | For a document, tell the person. For a field, leave it out and look for a command that changes it |
| `not-open` | The call works only on a file that is open in its editor, or names another file than the one this editor has | Ask the person to open it, or do what the message says |
| `draft-required` | The call needs the agent's draft and there is none, or this page takes edits as a draft only | Make a draft first (edit with `draft: true`), or leave `draft` out, as the message says |
| `command-failed` | The command exists and was refused or failed: its object is gone, locked or of another kind, or it did not take what it was given | Read the whole message, which has the command's own reason. Inspect, then choose again |
| `password-required`, `password-incorrect` | The file is encrypted, and the program was given no password for it, or one that does not open it | Ask the person to do what the message says. Never ask for the password itself: no call takes one |

### Conflicts and process failures

| Code | When | What to do |
| --- | --- | --- |
| `conflict` | Others changed what a write with `basis` or a draft acts on, or an undo would take back another agent's step | When the target changed, inspect again, decide again, and write with the `revision` of that inspection as `basis`. For a draft, an undo or anything else, do what the message says |
| `unavailable` | The kit is not installed, could not start, stopped, or did not answer | Read again once. Before you repeat a write, inspect: it may have run. When it fails again, tell the person what the message says |
| `timeout` | The call ran longer than it may | Inspect before you repeat a write: it may have been saved just before, or still be running in an open editor |
| `memory-limit` | The kit's process went over the memory it was given | Do not repeat it on your own. Work on a smaller part, or ask the person to raise the limit |
| `cancelled` | The call was cancelled | Nothing. An MCP request that is cancelled in time answers the JSON-RPC error `-32800` instead; when the cancellation comes too late, the result comes as usual |
| `failed` | Anything else, a fault inside a kit too. With `changedOutside` beside it: the file was changed outside, and the write was refused once so that the agent looks again | Read the message. With `changedOutside`, inspect and decide again before you write |

A conflict, as `kition mcp` answers it when an agent ticks a task on the basis of a state that is no
longer the current one:

```json
{
  "error": {
    "code": "conflict",
    "message": "What this write acts on changed after your `basis`, by an earlier call on this same connection: ... Nothing was run. Read it again with note_inspect ...",
    "retryable": true
  },
  "conflicts": [{ "id": "note", "reason": "changed", "place": { "id": "task:1", "under": ["note"] } }],
  "revision": "cke1"
}
```

This conflict was found before anything ran, and the message says so. How `basis`, `others` and
`conflicts` work is in [agent.md](agent.md#what-others-changed).

What is wrong with the request and not with a kit's call is an ordinary JSON-RPC error of MCP, such
as `-32602` for a tool that does not exist or `-32601` for a method that does not. A resource that
cannot be read answers `-32002`, with one of the words above in `data.error.code`.

### Handling them in code

When a write fails, look first at what ran. If steps stay (`completed`), or if it is not known,
inspect the document before you correct the call, and send only what is still missing: the whole run
again would make the earlier edits twice.

Five answers then cover the nineteen codes in an agent's loop:

```ts
type KitError = { code: string; message: string; index?: number; retryable?: boolean }

/** What to do next; `read`: the call changes nothing (an inspection, a query, a check). */
function next(error: KitError, read: boolean): 'fix-call' | 'look-again' | 'try-again' | 'ask-person' | 'stop' {
  switch (error.code) {
    case 'invalid-params':
    case 'invalid-op':
    case 'invalid-value':
    case 'unknown-command':
    case 'unsupported':
    case 'draft-required':
      return 'fix-call'
    case 'not-found':
    case 'command-failed':
    case 'conflict':
      return 'look-again' // inspect, decide, then write
    case 'unavailable':
    case 'timeout':
      return read && error.retryable ? 'try-again' : 'look-again' // once; a write may have run
    case 'read-only': // a single field: another command may change it
    case 'not-open':
    case 'not-allowed':
    case 'password-required':
    case 'password-incorrect':
      return 'ask-person'
    case 'memory-limit':
    case 'cancelled':
      return 'stop'
    default: // `failed`, and a code of a later version
      return error.retryable ? 'look-again' : 'stop'
  }
}
```

Give the model the whole `message`, unshortened: what can be done about the failure is there.

## What a check finds is not an error

`<prefix>_check` answers diagnostics, `{ code, severity, target, message, fix? }`. The call worked;
the diagnostics are about the document: a formula that fails, a text that overflows its box. Their
codes do belong to a kit, because what can be wrong with a workbook is not what can be wrong with a
film:

- The form is one for all kits: `<kit>.<name>`, such as `sheet.formula-error`, `slide.text-overflow`
  or `note.broken-link`. A code keeps its meaning across the kit's versions.
- One code is the same in every kit: `<kit>.invalid-value`, a stored value that the kit's schema
  does not allow. The SDK finds it by itself.
- A kit's list of its codes is `agent/checks.json`; `kition mcp` offers it as a resource when the
  kit has it ([agent.md](agent.md#instructions-and-kit-resources)).

## The codes of `kition serve`

`kition serve` answers JSON-RPC errors. A failure of a kit or a document has the word in
`data.reason`, written with underscores here, and may have a message for logs in `data.detail`; an
error of the protocol itself, such as an unknown method, may have only its number.
[hosts.md](hosts.md#errors) lists the reasons a host program meets.

Behind an agent's call is the same kind of kit process. This is what the reasons of a kit become in
an agent's call, as a rule:

| `data.reason` of a kit | Code of the agent's call |
| --- | --- |
| `command_not_found` | `unknown-command` |
| `command_disabled` | `command-failed` |
| `invalid_params` | `invalid-params`; for a step that names no wrong parameter, `command-failed` |
| `document_not_found` | `not-open` |
| `file_not_allowed`, `file_not_granted`, `role_forbidden` | `not-allowed` |
| `unsupported_format`, `template_unsupported` | `unsupported` |
| `template_invalid` | `invalid-params` |
| `password_required`, `password_incorrect` | `password-required`, `password-incorrect` |
| `request_cancelled` | `unavailable` |
| any other | `failed` |

Two things come before the table. A refusal by the document's object model has its own code
(`data.model.code`), and that code is passed on. And a step of a run answers `command-failed` for
every reason that is not about its id, its parameters, a permission or a kit that is not there.

### Why the word and not the number

JSON-RPC wants a number for each error, and every protocol numbers its own. `-32050` is
`template_unsupported` when a kit answers it and `kit_unavailable` when `kition serve` does;
`-32051` is `template_invalid` in one and `call_timeout` in the other (`kition serve` answers the
two template reasons as `-32053` and `-32054`). The word means the same in both.

## The codes in your page

`KitionEmbed.mount`, `KitionViewer.mount` and the methods of an editor can reject with an
`EmbedError`. Its `code` is one of:

| Code | When |
| --- | --- |
| `conflict` | The file, or its document data, changed since the editor read it, and the write was refused. This is `EmbedConflictError`, with `fileId` and `currentVersion` (`null` when it is not known): your storage throws it, and your page hears it as the event `conflict` |
| `read-only` | The person may not do this, or the editor is a viewer |
| `no-draft` | There is no draft to merge or discard |
| `unsupported` | The kit does not offer it, such as drafts |
| `unsupported-file` | No kit in the list of kits you gave opens the file |
| `not-found`, `template-unsupported`, `template-invalid` | `mount` with `template`: your templates do not have it, the kit does not make documents from this format, or the template cannot be read |

Any other failure is another `Error`: a `TypeError` for a wrong option, or what the editor itself
answered.

```ts
import { EmbedError } from '@kition/sdk/embed'

editor.on('conflict', (error) => offerReload(error.currentVersion))

async function mergeDraft() {
  try {
    await editor.draft.merge()
  } catch (error) {
    if (!(error instanceof EmbedError) || error.code !== 'no-draft') throw error
    hideReview()
  }
}
```

Listen to `conflict` for a write that your storage refused: the person's own Save, which your code
did not call, is heard there too. Handle a rejection of `editor.save()` as well, since the editor
can refuse to save before it asks your storage ([embed reference](../platform/reference/embed.md)).

## The codes your services answer

What the editor asks of your page (`people.mention`, `people.notify`, ...) you refuse by throwing an
error with a `reason`. There are five:

| `reason` | Use it when |
| --- | --- |
| `not-allowed` | The person may not do this, or does it too often |
| `no-gesture` | The request did not come from something the person did |
| `cancelled` | The person cancelled in your own dialog |
| `not-found` | What you were asked about does not exist |
| `failed` | Anything else, and any error without one of these reasons |

An example is in [comments.md](comments.md#errors). A server that embeds by signed link answers with
HTTP statuses instead: `404` when the file to open or read does not exist, `409` for a write that
conflicts, with the current version when it is known ([url.md](url.md)).

## Why it is built this way

### One list, not one per kit

**Why.** An agent that works on a workbook, a deck and a note in one task would otherwise learn
three lists of failures, and a host would write its error handling 16 times. What differs between
kits is what is wrong with the call, and that is in the message.

### Few codes, one for each thing to do next

**Why.** A code is worth having when the caller does something else because of it. "The sheet does
not exist" and "the shape does not exist" lead to the same next step, so they are one code,
`not-found`. "Others changed the sheet" leads to another step, so `conflict` is a code of its own.

### The message teaches the form

**Why.** A model corrects itself from the text it gets back. "Invalid parameter" alone sends it
searching for the command again, or guessing. A message that names the wrong member and lists what
the command takes gives it what the next call needs.

### Refused before, or taken back after

**Why.** An error is safe to act on only when it is clear what state it left. So what can be checked
is checked before the first step runs, and when a step fails, the server takes the earlier ones
back. That can fail too. The answer then says which steps stay, or that it is not known, and never
guesses. The same holds for a save that may or may not have reached the file (`saved: null`).

### Existence is not told

**Why.** A path the workspace does not allow is refused with the same words whether a file is there
or not. Otherwise an agent, or a document that tells an agent what to do, could find out what is on
the disk by reading errors.

## Departures today

- The words of the tools have hyphens (`invalid-params`) and those of the process protocols have
  underscores (`invalid_params`). `kition` reads both; a program that uses both ways in has to match
  both.
- A command that refuses with a reason of its own (`not-found: the note has no task:3 now`) answers
  the code `command-failed`, with that reason in the message.
- Opening a document that does not exist is `invalid-params` with the message `` `Missing.md` does
  not exist ``; exporting one in its own format is `not-found`.
