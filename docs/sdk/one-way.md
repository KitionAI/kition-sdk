---
layer: architecture
summary: The ideas behind Kition's architecture: one engine, one set of commands, one name per concept, one list of errors, one writer; why, and what checks each.
read-when: You want to know why Kition is built as it is, or design a kit, a host or an agent surface of your own and look for the reasons behind it.
deeper: errors.md, kca.md, kdm.md, architecture.md
---

# One way for each thing: the ideas behind Kition's architecture

This page explains the ideas that Kition's architecture is made of. They are one idea applied many
times: **a thing that every kit needs exists once, and tools, tests and reviews check that it stays
so.** For each it says what would go wrong without it, what Kition does and what it costs. The pages
it links to have the details, and the exceptions there are today.

## The problem: 16 editors, three kinds of user

Kition is 16 editors, called kits: documents, spreadsheets, presentations, PDF, images, video,
music, CAD and more. Each is used by a person, by an AI agent and by programs. Built one by one,
they would have 16 ways to name a colour, 16 lists of errors, 16 forms of undo, and an API for
agents that slowly stops doing what the editor does.

A person copes with that: they learn one editor at a time and see what it does. A program copes, at
a price: an adapter for each kit. For a model it is harder. It may take a parameter's name or a
value's form from one kit into the next and make a call that is refused, or one that does something
else.

So the work goes into removing the differences that mean nothing. A slide and a sheet stay as
different as they are; how you name a colour in them, change them, undo the change and hear that it
failed should be the same.

![Kition's three layers: agents reach a kit through KHP, people and programs through Kition's host protocols; all of them use the kit's commands and objects (KCA), which the engine writes as transactions of the Kit Data Model (KDM), saved to the file and the host's store](images/three-layers.svg)

## The ideas at a glance

| One | Instead of | What keeps it so |
| --- | --- | --- |
| [Engine](#one-engine-everywhere) for the browser and the server | an editor and a separate file library | one code base, built twice |
| [Set of commands](#one-set-of-commands-for-every-user) for people, agents and programs | an API beside the editor | the engine has no other door: its commands, and batches of its objects |
| [Kind of change](#one-kind-of-change), a transaction with an author | edits, imports, undo and drafts that each work their own way | the data model has no other way to change |
| [Name for each concept](#one-name-for-each-concept) in 16 kits | each file format's own words | `tools/vocabulary.mjs` of Kition Base |
| [List of errors](#one-list-of-errors) | failures worded kit by kit | one type in the shared code; the tools' schema |
| [Way to say what changed](#one-way-to-say-what-changed) | reading the whole document again | one code in the tools writes the answer for all kits |
| [Writer at a time](#one-writer-and-versions-instead-of-merges) | merging two versions of a file | a save over a newer version is refused |
| [Owner of files and people](#one-owner-for-files-and-people-the-host) | a store and accounts of Kition's | a kit reaches a file only through its host |
| [Place for shared code](#one-place-for-what-kits-share) | copies in 16 repositories | `tools/check-kit-deps.mjs` of Kition Base |

## One engine everywhere

**Without it.** The editor lays a document out one way, and the library on the server another. The
agent works on the second, and the person sees the first.

**What Kition does.** A kit's engine is one Rust code base. It is compiled to WebAssembly for the
editor and to a native program for servers and agents. A page that an agent renders on a server is
drawn by the code that draws it on the person's screen.

**What it costs.** An engine cannot use what only a browser has. It gets fonts, files and time from
whoever runs it ([the engine
contract](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/engine.md)).

## One set of commands for every user

**Without it.** An API for agents is written once and then falls behind the editor, and what an
agent did is something no person could have done or undone.

**What Kition does.** A kit has one catalogue of commands. A menu, a shortcut, a script, `kition
serve` and an agent's tool call run commands of that catalogue, and each command an agent may run
has a schema. A command is named for the object it acts on (`comment.add`, `page.insertBlank`), not
for the menu it sits in, because menus move and objects do not.

**What it costs.** A command that an agent may run must be able to get all it needs from the call:
the object, the place, the values, never a dialog or a mouse. What only makes sense by hand is
marked as the editor's, with the command an agent uses instead where there is one
([KCA](kca.md#commands)).

## One kind of change

**Without it.** Undo is one mechanism, tracked changes another, an import a third, and an agent's
draft a copy of the file that somebody has to compare by eye.

**What Kition does.** A document is one table of objects, and it changes only by transactions. Each
has an author: a person, an agent, an extension, an import or the host. Four things are built on
that:

- *Undo by author.* The person and the agents each have a history of their own. The person's Undo
  leaves an agent's steps, and an agent that would have to undo another agent's step is refused.
- *All or nothing.* A transaction is applied whole or not at all. When a step of a run fails, the
  tools take the steps before it back, and say so when that did not work.
- *Drafts.* An editor's own draft is a fork of the document's state, and merging it is one more
  transaction, which the person can undo. A draft that is made without an editor is merged by
  replacing the file, if the file has not changed meanwhile.
- *What changed.* The changed objects come from the data model. What a kit computes from them, it
  compares.

**What it costs.** An engine keeps its working view in step with the table, object by object, rather
than building it again ([KDM](kdm.md#every-change-is-a-transaction)).

## One name for each concept

**Without it.** Position and size is `xfrm` in one file format, `rect` in a second and `box` in a
third; a duration is seconds here and milliseconds there. Each is right in its own kit, and wrong as
soon as an agent uses two.

**What Kition does.** For an agent, a concept has one name, one shape and one unit in every kit:
position and size is `frame`, `{x, y, width, height}`, in a command's parameter, in what a tool
reads and in the answer about a change. What can be written is written in the form it is read, so a
value goes back as it came. The rule is that there are no aliases: a second form would be a second
thing to read, to test and to get wrong. A kit may store the value otherwise (a time as whole ticks,
where an agent reads seconds): the tools convert it, and a script that works on the stored objects
uses the stored form.

**What it costs.** A rename ends the old name on the day it is made: no alias keeps an older script
working.

**What keeps it so.** `tools/vocabulary.mjs` reads the stored model and the commands of the kits. A
kit's CI fails on a new departure from the vocabulary, and a check every night compares the kits
with each other. The differences known today are in a list that is meant only to get shorter ([the
vocabulary](https://github.com/KitionPkg/kition-base/blob/main/docs/standards/vocabulary.md)).

## One list of errors

**Without it.** Each kit says in its own words that a parameter was wrong, and a program that wants
to react has to read English sentences.

**What Kition does.** A failed call in any kit answers one of nineteen codes, and each helps to
decide what to do next: correct the call, read the document again, ask the person, stop. The code is
for the program. The message is for the model, and it is written to teach: for a parameter that the
command does not have, it names the parameter and lists the ones it takes.

**What it costs.** A kit cannot add a code for a case of its own. What is particular to it goes into
the message, or, when it is about the document and not about the call, into the kit's check
catalogue (`sheet.formula-error`).

The codes, with what to do on each, are in [errors.md](errors.md).

## One way to say what changed

**Without it.** After each write the agent reads the whole document again to see what it did, and
when two of them work on one file, neither knows what the other changed.

**What Kition does.** An inspection and a write normally answer a `revision`, and an accepted write
can also report what it changed, by the same ids and field names the agent writes with. A write may
name the revision it was decided on. When others changed what it acts on since, nothing runs, and
the answer is `conflict` with what changed. The same mechanism serves a person beside an agent, two
agents, and a file that another program rewrote. Where an editor cannot tell, the answer says that
the check was not made ([what others changed](agent.md#what-others-changed)).

**What it costs.** An agent that ignores revisions gets less protection. One case is caught without
them, unless the guard is turned off: when a file that the agent has worked on was changed outside,
its next write is refused once.

## One writer, and versions instead of merges

**Without it.** Two programs save the same file and the later one wins, silently. Or the files carry
the data that merging needs, and stop being plain files.

**What Kition does.** An editor and the tools save a file through its host, and name the version
they read. The host refuses a save over a newer version; it does not merge the two. The model stays
a plain table, the file stays a plain file of its format, and a clash is told to somebody instead of
being resolved by a rule nobody saw. When you are the host, that check is yours to make: your
storage gets the expected version with each write.

**What it costs.** The SDK does not let several people type in one document at once. That is a
product of its own, [Kition One](collab.md).

## One owner for files and people: the host

**Without it.** Each kit opens paths, keeps settings and asks for a login, and each product that
embeds one has to find out where.

**What Kition does.** The program that shows or runs a kit, its host, owns files, storage and
identity. A kit opens nothing by itself: it asks its host for bytes and hands bytes back, and the
host decides what it may reach. What a file's format cannot hold, such as the comments of a Markdown
file, the host can keep beside it under the file's id. So the same kit runs in a page, in a desktop
app and on a server, and the SDK has no file store and no accounts of its own.

**What it costs.** A feature exists only where the host serves it: comments of a Markdown file last
only when your storage keeps them, and `@` finds the people you give it
([architecture.md](architecture.md#you-implement-the-host-services-kition-keeps-no-files-and-no-accounts)).

## One place for what kits share

**Without it.** A comment panel, a colour type or a reader for encrypted files is copied into the
next kit, and a fault is then mended in one copy.

**What Kition does.** What two kits need is written once, in [Kition
Base](https://github.com/KitionPkg/kition-base), and every kit is built on it. Dependencies go one
way: a kit depends on the base, on no other kit and not on the SDK. A new concept or shared type
goes into the base first and into a kit afterwards. Fonts are kept once too: kits name the font
files they use, and one copy serves all of them.

**What it costs.** A change that a kit needs in the base waits for the base. Copying would be
quicker that day.

## An idea holds only when something checks it

Sixteen kits are changed all the time, by people and by agents. A rule that is only written down is
followed at first and forgotten later. So each rule of the
[standards](https://github.com/KitionPkg/kition-base/blob/main/docs/standards/README.md) names its
check: a tool, a test, or, where neither can see it, the word `review` with what a person looks at.

Three habits keep that honest:

1. **The rule changes first, then the kits.** A kit is not made an exception by its own code.
2. **Old differences are counted, new ones are refused.** A check that begins with a hundred
   findings lists them; the list may only get shorter, and a finding that is not on it fails.
3. **Where Kition does not follow a rule yet, the page says so,** under "Departures today". The rule
   stands, and nobody has to find the gap by falling into it.

## What this means when you build on it

- **Write the calling code once.** The code that runs commands, reads changes and reacts to errors
  for spreadsheets works for drawings. What differs is the commands themselves, and the kit lists
  them.
- **Pass the message on.** Give errors to the model whole. They are written for it.
- **Keep files where they are.** A kit asks your storage for a file and gives it back there.
- **Take the idea without the product.** If you design tools for agents over something else: one
  form for each value, one code for each next step, a message that shows the form the call takes,
  and a check in CI that keeps it so.

Why this helps an agent in particular, with an example for each point, is in
[agents-why.md](agents-why.md). How the pieces of an integration fit together is in
[architecture.md](architecture.md).
