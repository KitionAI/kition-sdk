# Changelog

The Kition SDK's versions (`sdk.json`), newest first. The version is that of `kition`
(`@kition/cli`) and `@kition/sdk`.

## Unreleased

## 0.2.2027010117

- `openKitPackage` (`@kition/sdk/script/node`) opens a kit package whose engine comes in packs, as `@kition/doc` does.
- A page arranges the menus of an embedded editor: `ui.layout` lists what a menu, a pop-up menu or the quick access bar
  holds, `ui.menuLabels` names the menus the page adds, a button in `ui.add` may run a command of the kit (`command`,
  `params`) or stand in a pop-up menu, and `editor.places()` answers the places and what they hold. The kit has to list
  `ui-layout`. A person right-clicks a button to add it to the quick access bar or to hide it.
- `ui.customize` and the `customize` event hand the page all that the person chose, `{ hide?, layout?, mode? }`, instead of
  `{ hide }`: store it whole and pass it back as `ui.personal`. **Breaking** for a page that stores `hide` alone: it loses
  the rest.

## 0.2.2027010100

- In a script, a property assignment refused by `sync()` no longer stays on the object as a loaded value.
  A new assignment queued in the meantime stays visible (#80).

- In `kition gateway`'s page, and in the plugin that frames it in another program, the key that closes a file is Cmd+W
  (Ctrl+W) by the letter the keyboard types: on a French keyboard W closes as on a US one. Of the keys that the editor
  leaves to its host, the Z that a French keyboard has where a US one has W, and W with a second modifier key (Cmd+Shift+W,
  Cmd+Ctrl+W), close no file.
- `workspaceDrafts` (`@kition/sdk/script/node`): `merge` and `discard` take the `version` that `list` or `compare` answered,
  and are refused as `stale` when the draft has another one as it is checked. A draft whose content does not read has none
  (`null`), and naming that is refused.
- `workspaceDrafts` with `kits` or `kitsDir` starts the programs it names, by a relative path too.
- The review of a draft in `kition gateway`'s page merges only a draft whose content read as it was compared, and says so
  until it reads. Where the comparison names no version and the list does, the draft is compared again, and Discard is of
  the version that was listed before that, so a draft that the agent stored since is shown first.
- On a card of the plugin that frames `kition gateway`'s page in another program, Merge, Merge and overwrite and Discard
  wait for the comparison and name the version of the draft that it was of. They are refused, and the changes are shown
  again, when the agent edited the draft since, or when the file changed again. Where the comments that are kept beside
  the file changed too, the card says that a merge replaces them, offers no overwrite, and leaves it to the review.
  The card says when a draft was merged and is kept, and why a draft could not be compared, and offers to try again.
- On a file whose format holds no comments, by its kit's `kit.json`, the server for URL embedding writes for a person who
  may only comment the comments part and nothing else of the document's data, once such a part is kept. The stored KDM
  state stays as it is, only that person's own comments are taken from the page, by their account, and one in another
  name, a change of one that has their name and no account, and those of an agent are refused. The server reads `kit.json`
  under `kitsUrl`, in `kitsDir`, or as `kitManifest` answers it. In a page of yours (`@kition/sdk/embed`), the editor in
  `comment` mode commits the comments part of such a file alone; check it on your server.

## 0.2.2026123007

- `<prefix>_inspect` with `preview: true` draws the page its `target` names in a kit that keeps no current page, a PDF for
  one, and a sheet's `range` and `cell` are in its schema. Cells named without their sheet are drawn of the sheet they
  were read of.
- The summary of what a call changed (`changes`) is at most 8,000 bytes, and `truncated` counts what was left out.
- `drawing.insert` names what an object of its `kind` does not take, and a file that is not there is refused with where its
  path starts: the workspace folder.
- The gateway sends an editor's engine, scripts and fonts with gzip to a browser that reads it: 6 to 13 MB for an engine of
  14 to 34 MB, so over 20 Mbit/s the first opening takes about half as long. A proxy in front has to pass `Accept-Encoding`,
  `Content-Encoding` and `Vary` on; one that compressed the answers itself goes on working. The page about hosting the kits on a web
  server of your own says how to compress them there.
- Of what is old in the home's `tmp/`, an install clears only what a stopped `kition` or installer left there, which it
  knows by a file in each such folder, never by a name. A `tmp/` that is a link is refused for every download, by the
  install scripts too. An install deleted everything in it that was older than a day, also when `KITION_HOME` named a
  folder whose `tmp/` was a person's.
- `kition kit remove` moves a folder that is in the place of a version, or of a version's editor, and is not one to
  `kept/`, as an install does. It deleted such a folder with the files in it. A kit's folder that is a link is
  refused by whatever changes a kit: an install, a pin, an upgrade and a removal.
- `tools/sdk-bundle.mjs --out` refuses a folder with files in it that is no earlier bundle, or is one with a file that was
  added or changed since, and replaces an earlier one, with its archive, only when the new one is whole. A `.DS_Store`,
  `Thumbs.db` or `desktop.ini` in the earlier one is no change, and is moved into the new one. It emptied the
  folder first, whatever was in it. When the new one cannot take the place, only files of this run are deleted, and the
  error says where the earlier ones are if they could not go back.
- A document opened with `openKitPackage` has `saveTo(write)`: it counts as saved, and `saved` is heard, once `write` has
  written its bytes, and stays unsaved when `write` fails. `save()` gives a copy and leaves the document unsaved. It
  counted as saved before a script had written anything. `dirty` tells whether it has changes its file does not hold,
  also when it was changed back while another state of it was written; `saved` says only that the write is complete. An
  engine that tells no `revision` cannot be saved so: `saveTo` refuses it and writes nothing.
- `editor.commands.run` with `save: true` answers `saved` beside the command that ran: `false` when the save was refused
  or did not keep the document's data. The page heard nothing of it.
- `openHeadless` and `KitsService` no longer wait for ever: a service that does not answer in a minute of its start is
  stopped (`startTimeoutMs`), a request fails with `call_timeout` after ten minutes (`requestTimeoutMs`), and a line of
  the service that is not its protocol fails the requests that wait, with the line. Such a line was passed over. An
  answer without what the service's schema requires fails its request; `{}` counted as a save. A request over 64 MiB,
  which the service does not read, is refused and not sent. A connection whose stream to the service was ended still
  waits for what it asked before.
- The build context of the container has the schema that Kition Base's crates are compiled with. The image did not build.
- The kit index is published only after the very version it brings of a kit opened with the released `kition` and SDK. A
  version that `kition` cannot run was passed over for an older one, which passed in its place.
- The skill of `kition mcp` offers music and no longer page layouts (`.idml`), which no kit opens.

## 0.2.2026122901

- What the kits and the SDK share is a repository of its own, [Kition Base](https://github.com/KitionPkg/kition-base),
  with its own version: a change made for the kits no longer needs a version of the SDK. This repository has it as the submodule
  `base/`; clone with `--recurse-submodules`. `@kition/sdk` has the same subpaths as before, and a program that takes the
  crates from this repository's address goes on doing so.
- The 16 kits are the new ones. Design (`kit.design`, `.kdesign`, `.svg`) makes posters, covers and social posts; the
  interface editor that had the name is Mockup (`kit.mockup`, `.kmockup`); Music (`kit.music`, `.kmusic`) is new. Layout
  and Vector are not among them: their packages stay on npm, and `@kition/sdk` has no typings of them
  (`@kition/sdk/script/kits/layout` and `/vector` are gone, `/mockup` and `/music` are there).
- The runner of the kits' eval cases is in Kition Base. No kit takes anything of this repository.
- The kit index workflow and the Linux jobs of the release run the tools that moved to Kition Base where they are now.
- `kition-word-count` counts the words of a text for the kits, in one way: an East Asian character or its punctuation is a
  word, and so is each piece of other text between spaces (`你好，世界。` is 6, `a - b` is 3). Doc, Note, Layout and Slide
  each had a count of their own. Their numbers change when they take this SDK.
- A batch refuses to set a whole field when its value has a time in only some types and the object's type is unknown.
- A batch finds the type of an object it makes also when a later operation gives its id as a number, and never takes one called `root` for the document's own object.
- A read that asks the host for a kit's files waits for the answer no longer than its own time. A host that did not answer held it for 30 seconds.
- `kition resources clean` removes nothing when the folder of an installed kit cannot be listed. It took the files of that kit for unused.
- A receipt for several objects keeps the stored number when their types disagree on whether it is a time.
- A batch respects a map key that contains a slash even when splitting the key would lead to a time.
- Undo and Redo follow the history the kit has after reading the same content again.
- Pressing Undo while the first edit waits for a font takes back that edit once it lands.
- Saving a file with a password leaves its view state out of the save.
- The file grant and doctor tests use only the helpers needed on each system.
- `kition kit remove` says that it removes the editors and the version pin with the programs.
- The command check names unreadable entries in nested parameters and checks that brackets match.
- The vocabulary tool says that a kit's command types are cut off. It never ended on some of them.
- The command check also catches stray brackets after the parameters and unreadable keys in repeated array items.
- The command reference generator shows the line, column and reason for each syntax error.
- Read commands keep their short wait for a kit's files even when they need a background file.
- A read or preview waits for all its files under one deadline. A planned read keeps the same short wait.
- Cancelling a group of edits respects a shorter undo limit set during the group.
- The notice of an export says what the file does not hold: the `warnings` of the kit's answer, which only an agent
  was told.
- An agent's edit holds the whole document while it runs when the kit cannot say which place it edits. It ran without a
  lease, also over what another session was editing.
- A batch operation of an agent that writes a time through a path (`range.duration`) or as an entry of a map
  (`map.set`) takes seconds, as a write of the whole field does. The number was stored as it was given. When only some
  types have a time there and the object's type is not known, the write is refused with the reason.
- An agent zooms and reads while another session holds the whole document.
- A kit that starts just as the last one exits gets its private folder also when both are quick.
- A shortcut's letter is the one the keyboard types: Cmd+Z undoes and Cmd+A selects all on a French or German keyboard,
  where they were taken by the key's place on a US one. A layout without Latin letters keeps the place.
- A smart graphic in a frame of another size than its stored drawing is laid out again for the frame, no longer only a
  block list: rows and lists, parts placed by constraints, rings, trees and pyramids (`smartart::items_laid_out` with
  the data model and the layout definition). It is scaled as before when its definition holds something not known, such
  as boxes sized by their text, or does not give the stored drawing. A document whose kit takes this SDK shows it.
- The start of the sound of an MP4 with AAC is played by Apple's decoders too. The file did not say in full how much
  the encoder put before the sound (its `roll` groups were missing), so they skipped about 23 ms more and lost a short
  sound at the very start.

## 0.2.2026122801

- `<prefix>_commands` finds in a document open in its editor what it finds in the closed file: several ids, phrases
  between commas, and the closest by spelling. It found only a command with every word of the query. A host that has no
  `<prefix>_create` is no longer told to use it.
- `kition kit list` says `in Kition Desktop` under EDITOR for a kit of the app, no longer `-` or `missing`.
- A folder in the place of a kit version that is installed, and is not a complete version, moves to `kept/` in the
  Kition home. It was deleted, with whatever a person had put in it.
- `kition agent add claude` loses no registration when it is stopped between taking out the old one and giving the new
  one: run again for the same folder and scope, it goes on with the app and folder that were there. Two `kition agent`
  with different `KITION_HOME` take turns at one agent.
- A comment on more than 500 characters, or with a character that the comments part does not hold, no longer keeps all
  comments of the document from being stored: its `quote` is the beginning of the text, and what else does not fit is
  made to fit (`KitionComments::from_list`, `fitComments` and `fitCommentAnchor` in the page). A kit that finds a
  comment's place by its `quote` takes one of 500 units for the beginning of it.
- A reply or an edit of a comment that is refused, because somebody else has the thread or it is gone, gives its text back
  to the field, with the next `@kition/tessera`. The text was gone.
- While others edit, a reply that was agreed before the only comment of its thread is deleted stays, and so does the
  thread. It went with them.
- The page of a comment's place reads as its tool id in an answer to an agent, also in a kit that chooses the ids of
  its pages itself. It read as the document's own id, which nothing else calls the page by.
- A time in a value of several kinds (`variants` in a kit's schema) is in seconds to an agent, as every other time:
  a keyframe of Time Remap and the stretch a render covers in Kition Motion, the range of a subclip in Kition Film.
  It was the kit's ticks, and one an agent wrote was taken for ticks.
- A draft of a file another program made no longer goes over it, in a kit that says so. `model.open` takes `file`, a
  handle on the file the state is a draft of, when a draft opens and when it is merged; a kit that does not write
  over every file reads it in `KdmStatePort::model_open_draft` and refuses an agent's edit and the save as it does
  in the file. A kit without the member takes the draft for a document of its own, as before: a kit that opens files
  it does not write back (Kition Vector and its `.svg` files) has to implement it when it takes this SDK. When the
  kit refuses to open the draft, the draft is refused; it was made as a copy of the file, and only a kit that has no
  `model.open` gets a copy now. A copy is merged only over a file the kit would write over itself.
- A host that brings no program of its kits compares and merges the drafts an agent left beside files with the program
  the person has: `KitManager::with_review_programs` finds it, for a review alone. Without one a draft's command is
  refused as `not_installed`, no longer as `unavailable`, so the host can say what to download.
- `kition_kit::session::SavedState` says whether a document has unsaved changes, for every kit with a KDM state: what
  the file holds, the bytes of a save under way, one that failed, an undo back to the file, a file read again.
  A save that was not answered stays in question until the next one, also when its file is read again meanwhile, unless
  it is one of what the file holds already. The time of a change (`bookkeeping`) is nothing to save
  (`KdmState::same_content`).
- `KitDocument::save_dropped` (`saveDropped` in the page) tells a kit once that the bytes of its last `save` did not
  reach the document's file: the write failed, or they were for a copy (a template, a draft, `model.save`). It does
  nothing unless the kit has it. `KitEngine.save()` is such a copy; what is written to the file comes from
  `serialize`. A copy made while a save has no answer yet is told nothing of. A kit that keeps what `save` gave
  until it hears of the file (Kition Film and Kition Motion do) has to forget it in `save_dropped`, or its document
  stays unsaved after a failed write and an undo.
- A kit sets how many undo steps are kept, 100 until it does: `KdmState::set_undo_limit`
  (`KitSession::set_undo_limit`). Live editing keeps no more either, where a typing group that the server agreed to
  in part made one step too many.
- Threads of one process that write documents' data to one workspace take turns in the order they came. On a slow
  computer one of them could fail with `DOCUMENT_STORE_BUSY` although no write took long.
- An editor has its command list with the document (`KitEngine.commandList`): the command bar, the menus and the
  shortcuts were empty for a moment after opening. A command that the document does not take is disabled from the
  first picture.
- The export dialog brings a number that is over its limit to the limit (a slider to its last step), one it kept
  from another document too, and exports what it shows; it showed such a number and exported the default.
  `formatDefaults` no longer goes over the person's last values. `quality` and `dpi` keep the limits and the default
  the kit gives them.
- A command's parameter notation with a second object that is no form of the parameters (`{…} + {…}`), or with
  brackets that do not close, is a problem of the command (`testing::check_commands`); the object was dropped and
  nothing said so. A note between two forms (`{…} (bisect) | {…}`) no longer hides the forms after it. Kition
  Photo's release from before this SDK has such notations (its adjustment layers), so its check fails with this SDK
  until they are written as one object, as its next version has them.
- Undoing a mark on text (`tx.text_mark`) leaves the characters that an agent, the person or an import marked with
  the same key since, as undo already left a register and a map key. It put the older value over theirs. A step
  whose marks are all set over is passed over, and the same undo takes back the step before it; an undo that wrote
  nothing leaves no step to redo. In live editing Undo still sets a mark, a register and a map key back over what
  others wrote since (data model L8).
- A file that opens only with a password can be opened, by a kit that reads such files:
  `KitDocument::open_with_password` answers `OpenError::PasswordRequired`, `PasswordIncorrect` or `Unreadable`, and
  `KitDocument::encrypted` says that the next save writes one (engine contract E25; `testing::check_password` checks
  a kit's, and `KitDocument::file_encrypted` says whether a file needs one). The editor asks for the password in a
  dialog and again for a wrong one, and sends the host `document/passwordRequired`, on which a host uncovers the
  frame (`mountKit`'s `handlers.passwordRequired`). Without a window, `file.open` and `documents.open` take
  `password`, `kition mcp`, `kition serve` and `kition gateway` read `KITION_DOCUMENT_PASSWORD`, and the error codes
  are `password_required` and `password_incorrect`. The password stays in the memory of the kit and of the program
  that opened the file; one that is given has to open the file, also when it is open already. Nothing is kept beside
  such a file (document data D21): it has no version history, draft or live editing, no comments its format cannot
  hold, and no copy of the file as it was before the save that protected it. What was kept earlier stays until the
  person deletes it. A draft takes no password. A kit that reads encrypted files implements all three hooks.
- `kition_kit::testing::check_contract` tries bytes that no format takes, so it also holds for a kit whose format
  takes plain text, such as an HTML page. It and `tools/check-sdk.mjs` read both of the document's saves again, not
  the second alone.
- A change that waits for a font keeps its place in the editor: text typed after a file was placed no longer comes
  before the file's text. Drawing, reading and saving go on meanwhile, and a person's work does not wait for an
  agent's. The document is unsaved until the change is made, so a save that left it out does not say that everything
  is saved. A host that does not answer for its fonts holds no change for good, and a change that waited is refused
  when another document is open by then.
- What an undo group does after others deleted all that it had changed is an undo step of its own in live editing.
  One undo took it back together with the step from before the group.
- Rust programs that build these values by hand name the new fields: `DocumentState`, `DocumentInfo` and
  `DocumentView` (`encrypted`), `DocumentOpenParams` (`password`), `FilesWriteParams`, `WriteChunk` and
  `FileWrite::Save` (`protects`). `Commits::replacing` and `Host::write_document` take `protects`: a host that keeps
  the file as it was does not keep it then. `ErrorReason` and the tools' `ErrorCode` have two more variants, for a
  password that is missing or wrong.
- The embed server takes a file write only from a person whose link lets them edit. It also took one from a person who
  may only comment: their editor never sends it, but a request made by hand replaced the file. They save the document
  data, where their comments are, as before.
- The embed server takes a file write only from a person whose link lets them edit. A person who may only comment saves
  the document data, where their comments are.
- `kition agent add` run by a `kition` that Kition Desktop put in the Kition home (`desktop/bin/<version>/`) registers
  the path beside the versions, `desktop/bin/kition`, so the agent still starts `kition` when Kition Desktop brings
  another one.
- The `kition` that Kition Desktop put in a Kition home uses that home whatever `KITION_HOME` says, and says so once when
  the two differ: the apps that start it do not pass Kition Desktop's environment on. It holds its version while it runs
  (`desktop/bin/<version>.use`), so an update of Kition Desktop deletes none that is in use; one that is started while
  Kition Desktop deletes its version waits, and says to start it again when the version is gone. `kition agent add` registers
  nothing when the path that stays is not there or starts no `kition`, and says what to do. `KITION_HOME` may be a relative path.
- `kition agent add --app <name>` says which app a registration is for, and the app then starts `kition mcp --app
  <name>`, which takes the name and serves as without it. When the app calls a tool, `apps/<name>.seen` in the
  Kition home has the time, written once an hour (`kition_cli::app_use`).
- `kition mcp` and `kition gateway` install a kit that is not there at the version Kition Desktop uses, when Kition Desktop has
  left a list of its kits in the Kition home (`kits/host.json`, `kition_cli::host_pins`), also when the kit index
  cannot be read. They took the index's newest, so the two could edit one file with two versions of a kit. An index
  named with `--index` decides alone.
- Beside Kition Desktop, `kition kit list` has every kit of the app, downloaded or available, with the version the app
  wants (`state`, `wanted` and `host` in `--json`); `kition kit install <kit>` installs that version, and `kition kit
  upgrade` leaves these kits to Kition Desktop. A version a person gave stays in use; `kit list`, `kition mcp` and `kition
  doctor` say when Kition Desktop wants another. The doctor also says whether the kition Kition Desktop brings is there and
  which kition a terminal starts, and no longer asks for Kition Desktop's own to be on the PATH.
- The kits that `kition mcp`, `kition gateway` and `kition serve` use stay while they run
  (`locks/<kit>-<version>.use`): an upgrade leaves the version, and the one Kition Desktop wants, and `kition kit remove`
  says to close the program first. On a disk without locks an upgrade deletes no version.
- `kition` waits for no program or file without an end: a pipe in the place of a file it keeps counts as a damaged one
  (`kition_cli::home::read_small`), and a program it asks something, `claude` and `codex` among them, is stopped when it
  does not end in its time. An answer that is cut or not complete by then is an error (`kition_cli::run`, with the
  feature `program`).
- A program that `kition` stops takes what it had started with it: behind an npm launcher the program itself went on.
  Ctrl+C ends the agent's command that `kition agent` waits for too.
  A pipe in the place of a kit's lock, a kit's list of shared files, npm's settings or a local kit index is not waited
  for either (`kition_resources::open_plain`, `read_plain`).
- Two `kition agent` at one agent take turns, and the later one says that it waits; Cursor's file is changed anew when
  another program changed it meanwhile: the later one put back what the first had changed.
- `kition resources clean` and Kition Desktop's clean-up wait for a kit that is being installed; they could remove the
  shared files that had just arrived for it. Deleting a kit on Desktop's page also removes what is left of one that
  has no program (`Shelf::remove`).
- Where a kit is pinned to another version than Kition Desktop wants, the command that `kition` names puts the wanted one
  in use also when a newer one is installed, and when the kit index does not have it or cannot be read; `kit upgrade`
  names it for a newer pinned version too. The command named for an editor that is missing keeps the pinned version in
  use. `kit install <kit>@<version>` says until when the version stays.
- `kition agent add` leaves a server named `kition` that is not one of its own as it is. In Cursor's file it changes the
  command and arguments of its own entry alone: what a person put in it, the order of the keys, the file's permissions
  and a link stay. The commands of Claude Code and Codex write an entry whole, so one that a person put something in (a
  variable, a time limit, another option of `kition mcp`) stays as it is, and what to set by hand is said. The folder and
  the app of an entry stay unless they are named. When Claude Code does not take the new entry, the old one comes back. On
  Windows the folder of `--workspace` is written as it is given, without `\\?\`.
- `kition agent remove` removes the entries of `kition agent add` alone, in each scope, and names one that it leaves.
  `kition agent list` and `kition doctor` read the agents' files, and say what a person set in an entry by its name; they
  passed on what `claude mcp get` said, with the values.
- `kition kit list --index` goes by that index alone, as `kit install --index` does, and `state` is `unavailable` for a kit
  of which no version runs on this machine, in the table too. It was `available`. The table says that a version is pinned also
  when Kition Desktop wants the same.
- `kition kit install` with several kits and no index installs those of Kition Desktop; each of the others fails by itself.
- A kit whose `kit.json` is larger than the store reads (16 MB) is refused when it is installed or added.
- The address of an index or a registry is shown without its password and query, in messages and in `kit list --json`.
- A guarded run can append an object after changing a setting on the same root. In Scene, setting
  the physics frame range and then adding wind in one run used to fail at the wind step.
- A failed `<prefix>_run` tells every later step that is wrong too (`alsoWrong`), so one more call corrects them
  all. A step whose `on` or part the document does not take is named with the kit's own reason; the answer was
  "Premise plan unavailable" with advice to split the call.
- `<prefix>_inspect` passes on the `content` a kit's `file.inspect` answers (every object with its id, the formatting
  in effect, the named fields) in place of `details.blocks` and `details.pages`, cut to 40,000 bytes with how to
  read the rest.
  An open workbook's `content` is the kit's own too, where its inspect lists the sheets; it was the plain values of
  one sheet.
- `<prefix>_inspect` with `target` `page:3` lists the paragraphs of that page alone, where the kit's `content` says
  which each page holds (`pages`). It answered the whole document again with every page.
- `drawing.text` takes `cells`, a list for each row, and writes the words of a whole table in one step
  (`DrawingOp::Cells`). A paragraph without a `level` keeps the one it has: `Paragraph.level` is an `Option<u8>`.
- One query of `<prefix>_commands` asks for several commands: ids are each answered in full, phrases between commas
  are each a search of their own. A file that is not there yet is no error.
- A command id that stops short, such as `table.delete`, is answered with the commands that go on from it
  (`table.deleteRow`, `table.deleteTable`). It named others that are spelled alike and not these.
- The revision `<prefix>_create` answers is the one the next call starts from. The next call said that others had
  changed the document just made.
- A search of `<prefix>_commands` in Chinese or any other script that is not ASCII is answered. One that no command
  matched was never answered, and the agent waited. A call that stops on a fault is answered with an error now.
- The first edit of a document with many pictures keeps them beside it in one go. Each was flushed to the disk on its
  own, about four seconds for a document of 350 small pictures.
- The time fields of a kit's object model are worked out once for a description. Every call worked them out twice,
  about 150 ms of each call on Doc.
- An exported H.264 or MXF movie no longer holds the SDK's version, so a release alone does not change the movie of a
  document. The encoder and the writer name themselves with a number of their own, `OUTPUT_REVISION`, which goes up
  when what they write changes.
- A draft merges after a person changed another field of the same object, where the kit stamps the object's last
  change (`updatedAt`, a field its schema declares `bookkeeping`): the later time stays. The two times refused the
  whole draft. While several people edit, a slow clock or an undo no longer takes such a time back, and a kit that
  stamps with `Tx::stamp` writes none over a later one. An agent's draft can delete a record and take that back: what
  a person wrote to it meanwhile stays, and the draft can be handed in twice. It was refused, or took the record back
  to what it was.
- Undoing a deletion while several people edit gives back the object with what the others wrote to it before the
  deletion was agreed, and does not bring back one that another person deleted first. Undoing the making of an object
  leaves one that another person made under the same id.
- A kit's file that carries its recordings, pictures or meshes itself can be saved again without compressing them
  again while its document is open: `kition-container`'s `Format::write_over` takes the packed bytes of the assets that
  did not change from what the last save wrote. The first save after an open compresses all of them, as every save did
  (over four seconds for a song with 104 MB of recordings). `Format::write` gives the same bytes on Windows as
  elsewhere. An asset that is packed already (a PNG, a JPEG, an MP3, a movie) is stored, not compressed once more, and
  `Written::compressed` says how many entries a save compressed. `Written::take_bytes` moves the file out and keeps only
  what the next save can use, at most as many bytes as it is told, and `Format::write_parts` writes assets it borrows.
- An object that one change puts in a list before it makes the object stays in the list when others change the document
  meanwhile. Its entry was dropped as if they had deleted it, and the object was left where nothing showed it.
- A save refuses what a reader would refuse for how it was packed (`kition-container`): a recording of almost 512 MB that
  does not compress, a `meta.json` that packs too well. It was written and could not be opened again. A damaged file
  that names a place past its end for its entries is reported as damaged on 32-bit targets too.
- The beats of music (Film's beats and remix, the `beats` of `kition media dsp`) are on a soft kick where the notes
  between two beats have more overtones and are as loud; they were half a beat off. A held tone, and most held chords,
  have no beat; they had one of about 70 to 130 beats a minute.
- The tempo of slow and of fast music is its own: of 90 beats a minute 120 or 180 were reported, and of 150 and more
  often half, where sixteenths, triplets or a bass on every eighth repeat as evenly as the beat. Where half or twice the
  tempo fits the music nearly as well, `Beats::confidence` is low; the slower one is taken only when it fits clearly
  better, so a fast piece keeps its tempo when every second beat is softer. When the beats move to the kick, no other
  note between two beats takes them.
- A save reaches the disk before it takes the document's name, keeps the file's permissions and never mixes with
  another; exports made at once to one name each get a file.
- A MIDI file with more pitched tracks than a port has channels for, or with two drum kits set differently, names a port
  for each track (`kition_media_music::midi`). The later track's instrument, volume and pan replaced the earlier one's
  in a player.
- `kition gateway --drafts`, `--guard` and `--require-basis` hold for the agents of the gateway.
- The recorded drum kit lists all six of its toms (`acousticDrums` of `kition-media-synth`); four were heard and not
  listed. Its toms are called as those of the synthesized kit are: `lowTom` is pitch 45 and `highTom` 50, which were 43
  and 48.
- `kition gateway` stops cleanly on a signal sent as soon as it says that it is ready. It ended at once and left its
  lockfile.
- A kit can say the oldest Kition it works with (`Headless::with_oldest_kition`, `KitBackend::oldest_kition`). An older
  one, also one that is out already, is refused when it starts the kit and shows the kit's sentence: which version the
  kit needs, and that updating Kition repairs it.
- A save through a file handle that is refused at its last chunk drops the chunks before it, which count no more toward
  the host's caps, and can be sent again.
- Kits start in a workspace that is the person's home folder on Windows.
- An editor that is busy keeps its document: an agent waits for it, and edits it did not answer are not made twice.
- A person's file is kept as it was before Kition first writes over it, and before it writes over another program's
  change (`originals/` in the document's data; `kition_document_store::Originals`).
- An engine that trapped is asked nothing more: the editor stops saving and offers to open the document again
  (`KitEngine.stopped`, `KitEngine.onStop`).
- A run whose kit stopped before the save is an error, not `saved`.
- A draft is merged or discarded only as it was compared (`version` of `POST /kits/drafts/merge` and
  `/kits/drafts/discard`), is not made of a document whose file changed under unsaved edits, and is never replaced
  because it does not read.
- Messages show a registry's address without a name, password or query.
- A kit tool refuses `draft` or `save` that is not `true` or `false`, and a path with a `.` or `..` part.
- An edit of a chart part writes only what changed: each series keeps its cells, number formats, X values and levels of
  categories. An edit or a workbook (`chart::codec::patch`, `bind_workbook`) that would lose data the description does not
  hold is refused.
- An MP4 or QuickTime file cut by its edit list alone plays as it was cut (`kition_media_isobmff::Track::segments`), and a
  pause between fragments stays.
- AAC with more than two channels comes in WAV order (L R C LFE Ls Rs), 7.1 with all its channels.
- A photo stands as its camera was held (EXIF orientation), alone and in a numbered sequence.
- The embed's agent port refuses an argument whose value its tool's schema does not take (`draft: "true"`), and hands on
  a step with its `on`, `at` and `as` (`editor.agentPort()`).
- Autosave waits for an agent's run to end, two minutes at most, and then writes once at a time. A run on the agent's
  draft in an open editor that fails is taken back whole.
- With an engine that says what changed, a failed run takes back its own steps alone. Where the kit undoes one together
  with an earlier run's, the steps stay and the answer says so. An edit the person makes while a run is taken back is
  not undone with it: with an engine that has no undo of the agent's own, the steps not yet undone stay, and the
  answer names them.
- Document data a save did not keep is unsaved work while a save can still keep it: the editor offers Save, a
  commenter's too, and the page is told (`document/state`, `document/changed`). What the engine did not give for a save
  counts so for three saves, and the person is told the first time.
- The editor of a new document closes after its first save only when nothing is in it alone, and a script's document
  (`editor.document()`) stays the one it was opened for. The saved file opens with a kit that answers slowly too.
- When the page answers after that save that the person may not edit the new file, nothing more of it is written, at
  once, and what is unsaved stays in the editor to be copied. The page's own save after it holds no part of an agent's
  run. Comments and history the store did not take go to the file with a later save.
- A co-editing client whose catch-up broke off asks for it again whole, and hears changes in order. A server that does
  not answer the catch-up holds back no live change for longer than ten seconds. A change that came while nobody
  listened comes again with the next join.
- An open document whose file was moved or deleted says so and saves no more by itself; it made the file again unasked.
  Keep my edits writes the file anew and replaces none that came there meanwhile (`FileChangedError`, the session's
  `fileGone`).
- A command writes over the file a person picked only while it holds what they picked, or what the command itself wrote
  there last, also where the host tells no version of a write. An export whose name was changed makes a new file, and
  one of a range of pages left blank asks for the pages where another choice is the whole document.
- `@kition/kdm` puts a tree's nodes back in their order when an import is refused.
- Agents that share one connection no longer overwrite each other without a word. A write with `basis` is refused as
  `conflict` when an earlier call on the same connection changed, deleted or moved what it acts on after that
  revision; a write elsewhere runs. `basis` stays optional. A check of which a request failed runs nothing.
- `<prefix>_check` lists the first ten diagnostics of each code and counts the others (`truncated`); `code` lists one
  code whole, a page at a time (`cursor`, `next`, `total`). An answer is about 6,000 characters at most: one of each
  code is shortened where more does not fit, codes too many to be named come a page at a time too, and a diagnostic
  longer than an answer in parts (`part`). It listed every one: a template's pictures without descriptions filled
  up to 88,000 characters. `documents.check` still answers the kit's whole list.
- A kit's answer longer than a message of the Kit Process Protocol (64 MiB) arrives, in parts, at a client that asks
  for `answer.parts`, as Kition's host does; an answer is 1 GiB at most, a part 8 MiB. A movie of more than 48 MB
  could not be exported from Scene, Slide, Photo, Html and Design, which answer it in `data`; those kits need only
  this SDK.
- The host's list of fonts has every name a font gives its family: `fonts.list`, `host/listFonts` and
  `setFontFamilies` answer and take `localNames`, a list, in place of `localName`, and `kition_fontbook::Family` has
  `local_names`. A font named in Simplified Chinese was not found in the list when its Traditional Chinese name came
  first.
- A font kept on the machine is read once after a program starts, before it is given out, and got again when its bytes
  are not its own; only its length was looked at. `Fetches::give` hands a host the bytes of a font its program was
  installed with when the machine's folder cannot be written, and `kition gateway` serves them
  (`kition_kits_http::resources::Resource::Bytes`). `Fetches::here` takes a file's own name and no other path. A link
  in the folder is not followed, a file that changed since is looked through again, and what is served is the file
  that was (`kition_resources::Sound`).
- `kition kit upgrade` removes a kit's older version only when the newer program and its editor are both there; if
  either does not come, the version in use stays with both of its parts. A failed download of the editor left the kit
  with none. A kit whose editor is installed does not move to a version without one, and programs that change one kit
  wait for each other, whatever they change (`~/.kition/locks/`, `kition_cli::store::Held`).
- A version of a document is read whole once. Each command read it three times for the history and the check of what
  others changed, two of the 2.4 seconds a command took on a film project of 12,000 objects. A file the kit read
  again is told from the one before at the same version too, and an answer of `model.derived` that leaves a declared
  value out counts as a failed one.
- `kition_headless::agent_ready::check` has a phase `undo`, which every kit runs. A document undone back to its last
  save has no unsaved changes, and each command is an undo step of its own, so after a failed `<prefix>_run` the
  agent's `edit.undo` still takes back the call before it. A kit that compares revisions instead of what it saved
  lost those steps with every failed call and fails the check now.
- The same phase checks that a host's change (origin `system`) is no undo step: the person's Undo and Redo offer what
  they offered before it and take and put back the person's own step, and the host's change stays. Kits that counted
  it as the person's, or whose undo puts back a whole earlier document, fail the check now, and so do an undo that
  takes back nothing after a host's change and one that leaves something of the person's step. The second edit both
  checks need is `edit.json`'s `steps` with another text or number, or its new `other` steps. Where neither can be
  told from the first, the check says `not exercised` and fails. A kit whose person and host write otherwise than its
  agent gives those steps in `edit.json`'s new `editor`.
- The canvas maps a point left of or above the document, or of the canvas, like any other: a layer dragged past the
  picture's left edge is drawn where its frame is, and a zoom about a point there keeps it still.
- `KitCanvasHandle.redraw()` draws a kit's marks again over the pixels the canvas has. A kit had no way to before a
  pointer first came to the canvas.
- In WebKit on Linux the picture stays on the canvas while a person paints. All but the last stroke turned
  transparent until the next whole render.
- A phrase of a kit's catalog keeps its context: `phrase('Black')` is the plain word wherever its line stands, and
  `phrase('Black', 'fontWeight')` the one of that context. The last line of a word stood for all its meanings.
- Save during an autosave (the person's, or the host's `document/save`) waits for it and writes what is left. It
  said that the file had changed on the disk. An edit undone while the file was written is written back, and a
  document whose write failed is saved again.
- A document that is no longer what its file is being given is unsaved: for the host (`document/state`,
  `document/changed`), an agent's run that saves, and as the page goes away. Undone back to what was saved before, it
  read as saved until the write was answered, and closing it left the edit in the file.
- A save that waited for another one asks for the file before it says that nothing is left to write: a file another
  program replaced meanwhile is a changed file. It answered that the document was saved.
- The host's `document/save` always sends a `host/write`, also when an autosave under way leaves nothing to write: a
  host's Save As gives those bytes another place.
- A document opened again while a save of the one before it was out keeps the version it was read at, so the file
  that save wrote is a change it follows or asks about. The next save wrote over it unseen.
- A host that does not answer `host/viewStateWrite` holds a save for five seconds at most. Every later save waited for
  it.
- In a document a person may only comment on, their agent's `comment.add` takes `on`, `part` and the agent's own
  selection. They were dropped, and the comment had no place or the person's.
- What a person types while an agent's step only reads stays theirs: the step answered `changed: true`, and the
  editor said that the agent had made the edit. So does what they do while a run prepares its next step, and all
  they do after a run whose save was refused: every later edit of theirs was the agent's.
- The name (`as`) of a step that only reads stands for the id its result names alone. It could stand for an object the
  person made meanwhile, which a later step then edited.
- An editor opens at a network address without HTTPS, where the browser has no Web Crypto: `sha256Hex` of
  `@kition/sdk/protocol` computes it, for attachments, comments, templates and an embed's blob store alike.
- `ai/commands` with `origin: "system"` (`kit.ai.commands(query, { origin: 'system' })`) lists the person's commands
  with the keys that run each, so a host knows which keys are the kit's when a command cannot run.
- `KitRunOptions.replaces` runs a command in place of the step the last value of a preview or a drag made
  (`KitLiveStep`), in one turn of the engine, and `takeBack` gives the value up; neither leaves anything to Redo.
  With Undo and the command sent one after the other, a scroll between them drew the document without either. The
  engine says which step is the person's last: `KitDocument::undo_step` and `take_back_step` (engine contract E14b),
  answered by `KitSession` and `KdmState` for a kit whose history is its KDM state's, and checked by
  `kition_kit::testing::check_take_back`. With several editors on one document it keeps what another one wrote over
  the step, before or after it, a mark on a part of its characters too (data model L11); Undo is as before (L8).
- The seven comment commands (`comment.list`, `add`, `reply`, `edit`, `resolve`, `move`, `delete`) have one form for an
  agent, parameters and answers (KitCommon CM-C2a, section 11). The kits' packages are brought to it one by one: section
  11.1 says what each still does otherwise. In a kit with the shared commands (`kition_kit::comments::write`), an agent's
  `comment.add` or `comment.move` without `anchor` (left out, `null`, `{}`) is refused: the selection is the person's,
  and the comment went where they had last clicked.
- One person cannot write a comment as another: only the person who runs the page (`person:local`) gives `author`, `name`
  and `created`, which is how a host says who they are. A command whose origin names somebody else writes as that person
  (`kition_kit::comments::Caller::serving`).
- That holds for every caller but the person at the kit's own editor: a host's step with `origin: "system"` and a page's
  `editor.commands.run` are refused too when they leave `anchor` out, or give a comment a `name`, an `author` or a
  `created`. Give the `anchor`, and leave the three out.
- What a kit meets when it moves to this SDK: its tests that give an agent's comment a `name`, or that expect one among
  a command's parameters, now meet `invalid-params`; take the `name` out. `docs/writing-format.md` is to be generated
  again: it lists `name` of `comment.add` and `comment.reply` no more, nor `author` and `name` of `comment.resolve`,
  `comment.mark` and `comment.setReviewState`. `check-common` reports CM-C2a: a warning for a kit that is still on
  `COMMENT_TODO`, a failure for any other, and no exemption covers it.
- An agent gives a comment no `name`: `comment.add#name` and `comment.reply#name` are closed to agents in every kit, as
  `author` and `created` are. A comment carries the agent's own name; with a `name` it could pass for a person's.
  `author` and `name` of `comment.resolve`, `comment.mark` and `comment.setReviewState` are closed too. The shared
  commands (`kition_kit::comments::write`) refuse `name`, `author` and `created` from every caller but a person whatever
  the value, `null` and the caller's own name too.
- No kit opens who a comment is by to its agents: `false` in `agent.editorOnly` for the `author` or the `name` of a
  comment command is an error of the manifest (`kition_kit::schema::stays_closed`, `kit.schema.json`). `created` opens
  as before.
- An agent and the person it acts for are two authors, whatever the host's ids look like
  (`kition_kit::comments::author_of`): a comment by the agent of `u_42` has the author `agent:u_42`. It had `u_42`, the
  person's own id, and the agent could change what the person had written; only an id with `person:` before it was told
  apart. An agent is matched by its id alone (`is_own`): a comment read from a file, its author a name, is a person's who
  has the name, never an agent's that is called so.
- An undo of a comment that opened a thread leaves the thread with what somebody else wrote in it since; it took their
  replies with it. A redo of a deletion the reply came after leaves it too (KitModel M23). A thread that holds no
  comment is in no list (`kition_kdm::comment::threads`, `@kition/sdk/kdm`'s `commentThreads`).
- `comment.delete` of a whole thread holds the comments in it, in every kit (`kition_kit::comments::premise`): with
  `basis`, a reply or an edit the agent has not read refuses the delete as a conflict. It held the thread's `resolved`
  and `anchor` alone, and the reply went with the thread.
- `kition_kit::testing::check_comments` is the contract of the seven commands as a test, from an agent's side, and
  `kition_headless::comments_ready::check` runs it on a kit's headless executable: with an agent's times in seconds,
  something selected, and the document's revision, unsaved changes and undo history compared around every refusal.
- `tools/check-common.mjs` compares the comment commands an agent is offered with their one form (CM-C2a), names, types
  and answers, in a kit's repository and, with `--published`, in the packages kition-sdk registers. In a kit that has
  the form it looks for a test that runs the contract. An engine whose list for an agent does not load is a failure.
- `comment.list` of the shared commands marks its anchors as `kdm.CommentAnchor` in a kit whose anchors hold a `time`:
  an agent reads back the seconds it wrote, not ticks.
- Documentation: the object model of an embedded editor needs no option (there is no `model: true`); a merged draft
  is an undo step of the person who merged it; `kition kit upgrade` leaves pinned kits; the embed server and the
  embed do not co-edit; KHP is how an agent uses a kit.
- The pages on hosting a kit say how to get its fonts: `kition kit export` writes the editor and, beside it, the
  `resources/` the kits share. They told an integrator to unpack the npm package, which has none.
- Comments a save could not keep beside a file (another app held the document data) stay in the document when an
  agent's call, an open or a reload finds the file changed and reads it again, also when the change kept the file's
  length and time. They were dropped, and the next save then deleted the stored ones too. A document whose comments
  cannot be listed is not read again, and says why. When a kit does not take the comments back they are stored beside
  the file, or held until they can be; a host that stops says which are lost. A cancelled call never stops a kit that
  is all that has such comments.
- An agent's `edit.undo` in a run no longer takes back another agent's edit when the steps before it changed nothing:
  it is refused as it is reached, and the run is taken back. For a file open in its editor, give the undo in a call of
  its own. `<prefix>_batch` takes no `edit.undo` or `edit.redo`.
- After another program changed a file that kits like Sheet read again with their undo history, an agent's `edit.undo`
  no longer takes back another agent's edit: whose steps they are is kept with them. When the kit read the file anew,
  without that history, `canUndo` and `canRedo` are false.
- A cancelled call no longer loses the unsaved work of earlier calls: the kit's process was stopped, and every change
  made with `save: false` went with it. The call now ends before its next step or its save, and its own steps, or its
  batch, are taken back; one that had saved already, or could not take all of it back, answers that and not that it
  was cancelled. An HTTP client that goes away before the answer cancels its call the same way. A host that stops
  saves the unsaved changes of a document whose file another program changed as `<name> (unsaved changes)` beside it,
  with its comments, and never over another file; it waits 5 seconds at most for the calls that still run. `kition
  mcp`, `kition gateway` and `kition serve` end as failed when work could be kept nowhere, comments included.
- `tools.call` of `kition serve` answers a call on a document, and runs calls on several documents at once. A call
  waited for ever for its own turn on the document, and the next one was refused with `request id is already in
  flight`.
- A change of a file that keeps its size and its modification time (a tool that puts an older copy back with its time)
  is seen: a kit's save over it is a conflict, a kit reads the file again when it opens it, and an agent's next write
  is refused once. On Windows, whose file times the standard library gives without the time of the last change, it is
  still not seen.
- An agent's write runs on the document it was checked against: when someone else changes the file, or the document in
  its open editor, between the check and the write, the call is checked again on what is there then. It ran unchecked,
  over the change. A change someone else makes while a call that saves nothing runs is told to the agent's next write,
  which is refused once; it was taken for one the agent knew of.
- `kition` trusts the certificates the system trusts for its downloads, so kits install behind a company's proxy that
  signs HTTPS itself; a Linux system that has no store of them still has the ones built in, and one whose store does
  not load gets an error that says so (`regressions/issue-company-certificates`).
- The list of a workspace's drafts reads nothing outside the workspace, whatever links or paths the drafts folder
  holds (`regressions/issue-draft-list-links`). It answered the hash of a file outside. A pipe in the place of one of
  its files no longer holds the list up.
- The limit on what a kit's archive unpacks to counts the bytes that are written (`regressions/issue-unpacked-size`).
  An archive that gave its files' sizes in extended headers passed it.
- Comments, history and drafts are kept for a workspace on a disk without hard links, such as a memory card (exFAT,
  FAT) or some network shares (`regressions/issue-store-without-hard-links`). The store opened read-only there.
- Editors that store their view states on the gateway at the same time each keep their own
  (`regressions/issue-view-states-at-once`). They wrote through one temporary file, so a store could fail or keep
  another document's.
- A page can take its agent's edits as a draft only: `agentPort({ draft: 'only' })` refuses a call that says `draft:
  false` (`regressions/issue-agent-draft-only`). A call could always edit and save the document itself.
- A document open read-only in a page makes no file in the page's storage before the person has done anything there,
  and the names of new files are ones a file may have (`regressions/issue-read-only-new-files`).
- The gateway's editor page asks only its own gateway for its session, whatever its address says
  (`regressions/issue-page-bootstrap-elsewhere`).
- A preview of an open document is at most 4096 pixels on its longer side, whatever size a host asks
  (`regressions/issue-preview-size-limit`). A larger one could use up the page's memory and come back empty.
- The sync client connects again, with a new token, after a server refused its hello and kept the connection open, and
  a call fails when its answer does not read. A connection on which a binary frame got lost is given up too
  (`regressions/issue-sync-refused-hello`). All of it waited for ever, and edits stayed unsent.
- Two chunks a kit sends at once for the same place of a file are not both written, and files written at once do not
  pass the session's cap together (`regressions/issue-write-chunks-at-once`).
- An extension needs `model.read` to run a command that reads the document
  (`regressions/issue-extension-reads-by-command`). `commands.run` alone let it read everything the kit's reading
  commands answer.
- **An embed's agent is told what a failed run left.** The agent port of `@kition/sdk/embed` answers a failed run with
  the failing step (`index`), the steps taken back or left in the document (`rolledBack`, `completed`) and whether the
  file is saved, as Kition's other agent tools do. It answered the message only.
- `model/batch` and `ai/commands` of the Kit UI protocol take `times: "seconds"`, as `ai/run` does: an agent that
  reaches the editor itself reads and writes the object model's times in seconds and is listed its commands' times in
  seconds.
- The agent of a page that embeds an editor (`agentPort`) writes and reads times in seconds, as its tools say and as
  an agent on files does. Its times were the kit's ticks.
- A run that saves a large file no longer reads it whole four or five times for its hash: what a kit read is known
  from the bytes as they pass, and what a save wrote is read once. A hash is kept only for a file that is still in the
  state it was read in, so a change another program makes right after a save, at the same size and with the same time,
  is seen (`regressions/issue-same-size-and-time`).
- Co-editing: after someone else deleted an object another person had just put in a list, that person's later moves in
  the list stay (one could be lost, and an undo could take out another item), and two objects of different types made
  under one id at once no longer stop the second editor.
- A Kition document file's entry whose name ends in a slash is kept with its content when the file is saved. It was
  read as a folder and lost.
- The limit on how far a Kition document file's `meta.json` may be compressed is 100:1 exactly; a file just over it
  passed.
- `kition_headless::agent_ready::check` fails a kit whose `model.derived` leaves out a value its object model
  declares, for any object of the type, and names the value and the objects. A host keeps no read of such a document.
  Answer `null` where an object has none, or declare the value `onDemand`.
- Opening one of the kits' shared files no longer waits for a pipe that another program put in its place at that
  moment.
- `kition kit install`, `upgrade` and `remove` work in a Kition home on a network share without a lock service ("No
  locks available").
- The long answers of one kit connection that have not all arrived are together kept to 1 GiB, the limit of one; each
  had that limit for itself.
- `kition serve` saves unsaved work and ends when its host has closed its input and reads no more answers; so does
  `kition mcp` (`regressions/issue-serve-unread-answers`). An answer that nobody took kept it waiting for ever, and
  the work was lost when it was stopped.
- Following the `more` hints on a long page now stops at the end of that page. A later
  hint used to extend the request to the end of the document.
- `template.instantiate` refuses with `template_unsupported` a new file named as another of the kit's formats than
  the one it is written in, and writes nothing. It wrote the source's bytes under that name: an OpenDocument package
  as `.xlsx`, HTML text as `.docx`. `<prefix>_create` with `from` answers this as `unsupported`, with the `path` and
  the `from` it was given and what to give instead.
- `<prefix>_export` passes on the `warnings` a kit's export command answers, what the file does not hold, in the
  answer and its text: for each file and each page too, the first 20 and how many more there are. Only `note` was
  passed on, so a Lottie export from Kition Motion dropped an expression without a word.
- The Matroska test now compares the final AC-3 block's duration as stored in the file.
  ffprobe 6.1 reported a full frame even when the file specified a shorter block. CI makes the
  Matroska comparisons with ffprobe. Playback and file handling are unchanged.

## 0.2.2026122615

- `kition_cli::shelf`: a program with editors of its own lists, downloads, updates and removes the kits' programs in
  the store `kition` uses, each at its editor's version ([cli.md](docs/sdk/cli.md#the-store-in-another-program)).
  `kition-cli` builds as that library alone without its feature `program`.

## 0.2.2026122601

- The files a kit brings for its engine are read when a document needs them (engine contract E9c). They are in the
  `resources/` folder of its package, a folder for each kind (`resources/fonts/`); the engine names the ones it
  needs (`KitDocument::package_resources`, and `background_resources` for what nothing it draws depends on), and the
  page or kition-headless reads them (`add_package_resource`, `read_package_resources`).
- An engine picks a face as if it had every font of its package and asks for the file of the one it picked.
  `kition-fontbook` does it for a kit and describes the fonts of kition-fonts. A document gets its fonts, its
  host's too, before it is first laid out, so it is laid out once.
- The engine functions `addFont` and `wantsFonts` (engine contract E9, E9a), kit-editor's manifest `fonts` and
  `lazyFonts`, `KitEngine.loadFonts`, `KitEngine.fontsPending` and `KitEngine.onFonts` are gone: every kit reads its
  fonts by E9c, and `KitEngine.onResources` tells that they came.
- `kition-affinity` reads what every Affinity document is made of (archive, object stream, preview), for the kits that
  import one; Photo and Vector each had a copy.
- `kition-hyphenation` has the English hyphenation dictionary, its patterns and the hyphenator that Doc and Layout
  each had a copy of.
- `kition_kdm::list` writes a view's list into a KDM state with as few operations as possible (`sync_list`,
  `sync_set`) and pairs the elements of two versions of a list without ids (`align`, `align_named`), for the seven
  kits that each had it.
- An agent names a file by its path in the workspace whatever folder the document is in (KHP A29). For a document in
  a folder, `assets/a.png` was "no such file" and `../assets/a.png` was refused, so only a file under the document's
  own folder could be placed, by a path from there. The harness gives the kit the file as the document names it,
  headless and in an open editor. A run on the agent's draft in an open editor and a batch check their files too.
  The absolute path of a file in the workspace is taken; it was refused once the file existed.
- `drawing.format` with `picture.description` on an object that is no picture says what the object is and how to find
  the kit's command for its alternative text; it said only that the object is not a picture.
- `kition kit list` shows `-`, not `none`, under `EDITOR` for a kit that is not installed (`--json`:
  `editor.available` is `null`), and with no kit installed it says that Kition Desktop's own kits are not
  listed.
- `kition_kit::clock` is the one place a kit reads now and the local time (platform E24). In a page it takes the
  browser's time zone in whole minutes. Each kit had its own: some gave a fixed date or UTC, and Table's grid did
  not open where the browser counts the seconds of an old local time.
- A kit no longer fails to start with "could not create the kit's private folder" when another kit ends at
  the same moment.
- KitCommon has rules for words: titles in menus are in Title Case (CM-T5), an ellipsis is "…" (CM-T6), and
  undo, delete, select all, arrange and other shared actions have one name (CM-T7) and one Chinese
  translation (CM-T8). `tools/check-common.mjs` reports them as warnings for now. It also names the context
  menus of a kit that never uses `clipboardItems()` (CM-S4), and no longer takes a key of a kit's strings
  (`t('comment.new')`) for a replaced command id.
- KitCommon CM-S9: a kit whose field keeps its outliner or layer list on the right may keep it there, with an
  entry in `commonExempt`.
- A search of `<prefix>_commands` that finds only what a kit keeps for a person (`agent.editorOnly`) says so:
  `editorOnly` lists the commands, each with what an agent uses instead. It answered the closest commands by
  spelling, as if the kit could not do the thing at all. The refusal of a command or parameter that has no such
  call says there is nothing; it read "use nothing yet: ...".
- A damaged sound file is an error of the file and no longer stops the engine. `kition-media-playback` and
  `kition-media-codecs` decode with symphonia 0.6.1, and `kition-media-playback` reads MP4, QuickTime and
  Matroska with the SDK's own readers. Some damaged WAV and M4A files were read for ever, and in a page,
  where nothing catches a panic, others ended the engine with what was not saved.
- `kition-media-playback` also reads ALAC in CAF, samples that are not compressed in Matroska, A-law and
  mu-law in QuickTime, and as much as there is of an MP4 or Matroska file that was cut off.
- `kition-media-sound` is new: the one place that decodes the sound of media files. `kition-media-codecs` and
  `kition-media-playback` had their own, and each refused what the other could do. Both now decode FLAC in MP4,
  surround sound and HE-AAC in AAC, AC-3, Opus in MP4, A-law and mu-law, and MPEG audio of layer I and II in
  Matroska. An export sounds as it did.
- `kition-media-playback` plays the sound an export has where the two were not the same. Of a film with
  several, it is the first that holds anything, also when that one could not be played before. What an encoder
  added before the sound is left out whichever track it is. Stereo in HE-AAC that says so has its whole rate.
- `kition-media-playback` leaves out what an encoder added after the end of Vorbis in Ogg, and tells how long
  AAC in ADTS is to the last packet.
- `kition-media-codecs` looks at what a sound file says of itself before it decodes it, as
  `kition-media-playback` does: a file that cannot be is an error. Where the reader finds the next packet, it
  decodes a damaged file on after the damaged place. `PacketDecoder`, and what reads ADTS, LATM and samples
  that are not compressed, moved from its `audio` to `kition-media-sound`; the `PacketDecoder` of a film's
  track is now made by `Coded::decoder`, and `decode` takes the packet alone. `AudioFileSource::decode` reads
  files of sound alone; `open_bytes` opens M4A, as before.
- `kition-media-isobmff` reads `raw ` in a sound track as samples of eight bits. It took them for a picture.
- `kition-media-synth` has a classical guitar that plays recordings of its own (`guitar`), the eighth such
  instrument.
- The recorded instruments of `kition-media-synth` play less evenly, as a person does. No two strikes or plucks
  are quite alike, and soft ones are darker and slower to rise. The fiddle and the flute carry the noise of the
  bow or the breath (the new parameter `noise`), and no shake of their vibrato is quite like the next.
- `kition-media-audio-dsp` has the effects Tremolo, Vibrato and Bit Crusher, and by type `LongDelay` (up to ten
  seconds), `VoiceChorus` (one to eight voices) and `DynamicsRack::exact` (attacks of 0, a gate that shuts). The
  Dynamics Rack's compressor has a knee and a release of its own, and Surround Reverb has Diffusion and Open
  Highs. With these off, the effects there were sound as they did, to the bit. `AudioEffect::seek` puts an LFO,
  and the samples a bit crusher takes, where they are at any place in the sound; echoes, filters and envelopes
  still have to be fed what comes before it.
- `kition_media_audio_dsp::remix` takes far less memory to find the beat of a long sound.
- `@kition/sdk/editor/sound` is new. `SoundPlayer` plays what an engine renders piece by piece, with the
  sound's clock leading the picture, and `Microphone` records a take that says when it was sung to what
  was heard. The shell has the words for a microphone that cannot be used.
- `session.hold(finish)` is new, for what a person makes that is not in the document yet, such as a
  recording: the host hears of unsaved work, and a save brings it in first.
- `FRAME_ALLOW` of `@kition/sdk/embed` has `microphone`, for a kit that records. The browser asks the
  person first. A page that frames kits itself adds it to the frame's `allow`, as the DeepSeek Harness
  plugin does.
- A host's system run (`origin: "system"`) takes the parameters `<prefix>_commands` lists on a file that is
  open in an editor too. The editor read them in the form of its own calls, so Table refused `record.add
  {table}` there and took it on the closed file. `ai/run` has `form: "published"` for it
  (`@kition/kit-ui-protocol`, `@kition/kit-host`, `@kition/kit-editor`), and an engine's `executeAs` a fourth
  argument, `published`.
- `kition_kit::dispatch::takes_listed_form` says whether a call is in the form `<prefix>_commands` lists: an
  agent's, and a host's step through the tools. Each kit decided for itself.
  `kition_kit::testing::check_host_steps` runs the same steps for both and tells what differs.
  `kition_kit::dispatch::in_page` is for a kit that writes its page's `executeAs` itself: most took three
  arguments and so lost that a step was a host's.
- A page's own change through `editor.commands.run` (`origin: 'system'`) takes the parameters
  `commands.list` gives. The kit read them in the form of its editor's calls.
- A step whose parameters the kit refuses fails with `invalid-params`. It was `command-failed`, as for a command
  that ran and failed. The kit names what it refuses in `data.errors`, now also for a key the command does not
  take; a command that failed names nothing there and stays `command-failed`.
- A host's system call no longer takes the agents' notice of a change made outside (`changedOutside`), nor
  their one refusal: it is told for itself. An agent that never called on a file is not refused for a change
  only the host saw.
- A step's result that is cut to 8,000 characters no longer keeps the page's `next`, `nextOffset`, `to` and
  `returned`: to read on from them skipped the items cut off without a word. The hint says which `limit`
  fits. `kition_kit::paging` sizes a page so that it is not cut.
- `canUndo` and `canRedo` in the tools' answers are the calling agent's: whether its own `edit.undo` takes a
  step back. They were the person's, and kits answered them differently after an agent's edit.
- The summary of a document that is open in an editor is the kit's own line (`KitDocument::summary`), as for a
  closed file. It was the size of the picture (`772 × 236` for a table).
- The host example in `docs/sdk/hosts.md` writes a record as Table's tools list it.
- A kit's answer of more than 64 MiB, which a host skips unread, goes out as an error that says how large it is. The
  request waited for it until its deadline, with nothing to say why: a movie of more than 48 MB in `data` never
  finished exporting.
- A command can say which fonts it needs before it runs (`KitDocument::command_fonts`, engine contract E9b), and
  its host lends them first. A command that writes text in a family the document did not use could only refuse
  the family, since fonts were lent after a command.
- A host lends one face of a font collection as a font file of its own when that is smaller. A kit that needed
  one face of a system collection got the whole file, tens of megabytes more, for as long as it ran.
- A font a host failed to lend is asked for again the next time it is used, three times in all. One failure left
  the document without it until the kit was closed.
- `kition-fontbook` is new: which font draws a family's text, in one place for every kit. It finds a family by any
  of its names, says what the nearest style lacks and whether a file may carry the font, and never draws a
  character of other text with a font the host lent.

## 0.2.12

- `<prefix>_export` takes the times in `options` in seconds, as every other time an agent writes and as
  `<prefix>_commands` lists them. They went to the kit unconverted: `{"time": 1}` exported a motion
  project's first frame, and `1.5` was refused.
- A mix renders faster with effects of many parameters: `set_param` with the value a parameter has does no
  work, and `kition-media-mixer` sets a parameter that does not move once. A parametric equalizer worked
  out all its bands again 41 times for every 64 samples. The sound is the same to the bit.
- `@kition/kit-editor`: Undo and Redo in the menus, and their shortcuts, follow the person's own steps
  (`inspect()`'s `canUndo` and `canRedo`), as the top bar does. After an agent's edit alone the menu
  offered an Undo that did nothing.
- `@kition/kit-editor`: Replace opens with the keyboard in its field at once. The move was put off, so
  on a busy machine it could take the keyboard from the find field while a person typed there.
- `KitDocument::as_agent`: the page answers what an agent's step depends on (`premiseRead`) in the
  kit's agent face. A kit whose tool ids have a prefix answered in its editor's bare ids, so a run with
  `basis` on a document open in an editor was refused as an internal error. A kit with an agent face of
  its own implements it. The refusal of a kit's bare id names every tool id it could be.
- An agent's `edit.undo` or `edit.redo` with `steps` is refused when one of the steps is another
  agent's. Only the last step was looked at, so the ones before it were taken back whoever made them.
- A document an agent creates without a size has its kit's own (`kit.json` `creates[].size`), as one a
  person makes has. Every kit gave 1920 x 1080: a new layout or PDF was a page of 27 x 15 inches.
- What a kit says about a file it exported (the answer's `note`, for example that the one sheet a CSV
  holds is empty) reaches the agent in `<prefix>_export`'s answer. A search of `<prefix>_commands` for
  exporting lists what the tool takes in `options`, which no answer said.
- The answer of a run with `save: false` says that its changes are also written when the session ends
  or an unused kit closes, not only by the next call that saves, and that `edit.undo` drops them.
- A kit's generated `docs/writing-format.md` says that each step of a run is one undoable command. It
  said that a run was one step in the history, so an agent took one undo for the whole run.
- `KdmState::cancel_undo_group` and `KitSession::cancel_undo_group` take the open undo group back as
  if it had never been opened, for an edit of several transactions one of which was refused: an undo
  of the ended group left the half edit on the redo stack, in place of what could be redone before.
  While a group is open the log keeps everything from its start on, so a group of any size is taken back
  whole. A group that began before what the server has agreed to is not taken back: that is an error.
- The steps a failed `<prefix>_run` took back (`rolledBack`) tell their times in seconds, as the
  steps of a run that finished do, also at the agent port of an embedded editor
  (`@kition/kit-editor`), where the steps that stay (`completed`) of a failed run were in ticks too.
- An agent's write on an object that holds many others is no longer let through because the guard
  stopped reading: it read 200 objects for a whole write, to learn whether what others changed is
  inside what the write acts on, and took the rest as untouched, so a colleague's change could be
  written over without a word. It reads every object that may hold the change by the kit's schema
  (up to 100,000 a write), and refuses the write as `unknown` when it could not read them all. A
  command that refers to more than 64 objects holds all of them, no longer the first 64.
- `@kition/kit-editor`: a canvas reports its first view (`onView`, `KitCanvasHandle.view()`) once it
  is placed, as `view()` always said. On a busy machine it could report one before it knew its size:
  a kit that then put back the view the person left had it fitted over, and kept the fitted one.
- A stored value the kit's schema does not allow (a clip whose `speed` is `"fast"`, a comment whose
  `mentions` is no list) is told: `<prefix>_check`, `<prefix>_inspect` and an open editor's check
  list it as the warning `<kit>.invalid-value`, with its object, its path, what is stored and what is
  expected. Such a file opened, and still opens and saves the same bytes, but the kit read the value
  as absent or as its default without a word. A kit changes no code: `KdmState::invalid_values` finds
  them, and a violation of the conformance check says its `ViolationKind`.
- An agent's tool call with an argument the tool does not have is refused (`invalid-params`, naming the
  argument and the ones the tool takes) before anything runs, as a run step with a member steps do not
  have already was, and every tool's `inputSchema` says `additionalProperties: false`. It ran without
  the argument: `drafts: true` edited the file, and `<prefix>_query` with `ids` answered the root
  object. The same holds for the agent port of an embedded editor, whose `<prefix>_inspect` now lists
  `part` and `context`.
- An agent's tool call whose kit did not report ready in time, or stopped while the call read what it
  needs first, fails with that (`unavailable`, retryable): nothing was run, and the same call can be
  made again. The failure was dropped and the kit started a second time, so an inspect answered a
  `revision` with no state behind it: the next write on it was refused as changed "in a way this server
  cannot describe", or a changed editor state or a file changed meanwhile went untold. A run's times could
  reach the kit unconverted.
- `<prefix>_inspect` of a workbook or document open in an editor answers `content`, the rows or
  paragraphs its target names (`range`, `cell`, `paragraphs`), as it does for a closed file: from the
  document in the editor, unsaved edits included, or from the agent's draft there.
- `@kition/kit-editor`: an edit made while the document's changed file is read and opened by itself is no longer
  lost. The document stays, and the person is asked, as for an edit made before. An agent's batch or an
  accepted draft still on its way counts too, and so does a commenter's comment.
- `@kition/kit-editor`: `getAsset` no longer keeps every file it has read for as long as the page is open: six
  recordings of 400 MB took 2.3 GB. It keeps those read last, 32 MiB in all, and calls for one file at
  once still make one request. A kit that needs a large file twice holds on to it itself.
- `@kition/kit-editor`: a key held while the engine answers a click is no longer given to a text field
  that took the focus meanwhile: it goes back to where it was pressed. An Escape pressed on the canvas
  cleared the command typed right after it. A Backspace or Delete given back to the text sink reaches
  the tool also when a composition has begun since.
- `@kition/kit-editor`: a menu opened with the mouse keeps the keyboard until it closes, and typing then goes
  to the document again. The text sink took the keyboard back a frame after the click, so the arrows
  and Enter reached the document behind the open menu.
- `@kition/kit-editor`, `@kition/kit-host`: a large file is no longer copied to be hashed or written, and the
  host lets go of its bytes once the kit has opened them. The bytes given to `KitHost.write` are
  given away: the caller does not read them again.
- `KdmState::load_content` reads the content of a person's file and refuses a host's snapshot in its
  place with an error of its own, `KdmError::HostSnapshot`. A kit calls it wherever it reads a file,
  and answers that file as damaged; `KdmState::load` stays the one for a stored state.
- `motion_media` with `analyze` reads the movie: it gave Motion's `footage.analyze` its source as `file`,
  which that command refuses (it takes `footage`).
- `motion_media` and `kition media` take and answer the times of Motion's operations in seconds, as a run
  does (`duration` was `3810240000000`, and a `trim`'s `start` was read as ticks). A list a command
  declares with `"unit": "tick"` (the beats of a sound) is answered in seconds too.
- `kition_headless::agent_ready::check` reads the fenced examples of a kit's `README.md` and
  `agent/guide.md`: a `"command"` they show that an agent may not run in the kit fails, with its line.
- `kition_headless::agent_ready::check` takes the files an export answers under `outputs`, where it asked
  for `agent.export.data` alone.
- `kition_headless::agent_ready::check` asks that the steps of `edit.json` change the document together,
  as KHP does: a step that changes nothing no longer fails a package.
- A draft's state is `{ state, version }` everywhere: under `draft` in the answer of every agent tool
  that worked on the draft (it was `draft: true`), and beside `path` in what `<prefix>_draft_ready` and
  `<prefix>_draft_reopen` answer. `version` is another string after every change of the draft's
  content and the same one while it stays, so `<prefix>_inspect` with `draft: true` tells whether a
  draft is the one seen before, and changes nothing. An answer about the file has no `draft`
  (`<prefix>_export` answered `false`), and `document` in an answer repeats none. `drafts list` and
  `drafts compare` name the same `version` (the list's was the stored format's number), and the Kit UI
  protocol's `DraftInfo` has it beside `revision`.
- `kdm.Beat` and `kdm.MusicMap`: a position in music that follows the tempo (`"unit": "beat"`, 10,080 a
  quarter note), and the tempos, meters and sections of a piece. An agent reads and writes a beat as
  a number of quarter notes, converted where times in seconds are. `kition_kdm::music_map` gives the
  tick a beat sounds at, the same on every platform. `beat` is now a unit of every schema: a kit
  does not declare it in `units`.
- `kition-media-mixer`, `kition-media-synth`, `kition-media-music`: a stereo mixer with sends, submixes,
  automation and latency compensation, what an instrument is, and a renderer and exporter of a score.
  A score gives the same samples in pieces of any size and on every platform; what that takes is in
  `kition_media_audio_dsp::math`.
  `process_tapped` and `next_tapped` also tell the sound of each strip, so one rendering measures them all.
  An export ends after half a second of silence, and waits for the echo of a delay longer than that and
  for the end of a one shot (`Source::rings`), through a silence in the middle of it too.
- `kition_media_music::Live` plays a score while it is edited: a new `Plan` takes over with no gap and no
  click, notes, voices and effects that are still there go on, and a loop, live keys, the peak of each strip
  and a metronome are part of it. Until something is done to it, it is `Renderer` to the bit. `Plan` is also
  bytes. `kition-media-music-worklet` is the same behind the functions an `AudioWorkletProcessor` calls: a kit
  builds a WebAssembly module of it that imports nothing.
- `kition-media-synth` has these instruments beside the sampler: drums (36 sounds on the pitches of the General MIDI
  percussion map), a bass, a subtractive synthesizer and an electric piano. `instruments()` lists them
  with their parameters, five or six presets each, the pitches they are made for and how many notes sound at
  once; `create_instrument` makes one. Each is a Cargo feature of the crate.
- `kition-media-synth` has seven instruments that play recordings of their own (`InstrumentInfo::recorded`,
  Cargo feature `recorded`): a piano, an electric bass, acoustic drums, a string section, a flute, a
  two-string fiddle and a zither. Their recordings are one `Sound` with `zones`, one for every few pitches and
  for soft and hard notes (`Sound::with_zones`), which the kit that uses them has and gives them as a sampler is
  given its sound; without it they are silent. The flute and the fiddle play one note at a time: one that
  follows within 45 milliseconds goes on in the same breath or bow and sometimes slides there; held notes have a
  vibrato that comes late, and open and close. The worklet takes the zones with `music_sound_zones`.
- Music plays recordings. `kition_media_synth::Sound` is a decoded sound in stereo, and `Sound::of` brings one
  of any channels and sample rate to the rate it is played at. A `Take` in a `Part` is a stretch of one,
  sample for sample; a part without an instrument has only takes. The new instrument `sampler` plays a sound
  at the pitch of its notes (`Instrument::set_sound`, `Part::sound`). `Renderer::with_sounds` and
  `Export::with_sounds` are given the `Sounds` a score names, and `Live::set_sound` takes one, changes it or
  forgets it while the music plays. A `Plan`'s bytes are of format 2. The worklet takes a sound in parts
  (`music_sound_begin`, `_input`, `_write`, `_end`, `_forget`), at most 90 minutes in all. `music_is_replacing`
  tells whether a big plan is still on its way: a live note for a strip only it has waits until it is there.
- `kition_media_music::Live`: a strip that an edit adds comes in where the music is. Its part was played
  from the start of the piece, also while the music stood.
- `kition_media_music::Live`: a stop ends the one shots of samplers within 50 milliseconds, those played by
  hand too, also when the music stands already (`Instrument::end_one_shots`). They played to the end of their
  sound, which can be minutes long.
- `kition_media_playback::audio::decode_within` decodes a sound up to a length and answers
  `MediaError::TooLong` beyond it: hours of silence fit in a file of some kilobytes. `decode` answers it
  too where there is no memory for the sound, in place of ending the program.
- Playing music takes only as much memory as a song needs. A part holds at most 4,096 notes at once
  (`MAX_HELD`, `ScoreError::TooManyNotes`) and the lines of a mix take at most 512 MiB (`MAX_MEMORY`,
  `GraphError::TooMuchMemory`, `Graph::memory` says how much): a plan beyond that is refused where it is
  loaded, and the one before goes on. The sound an edit took out is let go of without another edit.
- `kition_media_music::Live`: a loop keeps its level where a take starts or ends at its edge, and an edit
  sets the parameters of an instrument before it starts the notes that are held there.
- `kition_media_synth::Sound::of` mixes all channels of a sound of 3, 4, 5, 7 and 8 to stereo, as it did
  those of 6. It took the first two.
- `kition_media_playback::audio` refuses a file whose header says what no file has, where the decoder would
  have asked for gigabytes or ended the program. Opus of more than two channels comes out in the order of a WAV
  file, and what an encoder added at the end of Opus in WebM is cut off (`Sample::discard_padding_ns` of
  `kition-media-matroska`). `decode_within` gives numbers of at most 1,000 (`LOUDEST`), as the worklet
  takes them.
- `kition_media_music::midi`: reads and writes Standard MIDI files (notes, tempos, time signatures, key
  and markers), with times in the units of `kdm.Beat`.
- `kition_media_source::music`: a WAV file can carry the tempos, meters and sections of its music
  (a `kmus` chunk, with standard cue points beside it), read back without reading the sound.
- An agent's batch in an open editor holds a lease for the objects its `create`, `set`, `delete` and
  other object operations write, and is refused while another session holds one of them. A kit names
  them with `useKitSession`'s `agentObjectScopes`; otherwise the batch holds the whole document.
- `useKitSession`'s `agentAttachments`: an agent's command that brings an attachment has the host keep
  its bytes and runs with the `kition-asset:` reference, in a run, a batch and a draft. A host
  without `asset.put` and `asset.get` refuses it and says why. Its `params` may answer a promise, for a
  kit that hands the file to its engine first (sound that is decoded there).
- `<prefix>_export` writes a file of any size and several files of one export (a song's stems), headless
  and from an open editor: a command answers its files as `outputs`, and Kition takes their bytes in
  chunks of at most 8 MiB (Kit Process Protocol `file.takeOutput`, a feature a kit lists in
  `headless.features`; Kit UI protocol `ai/takeOutput`, editor capability `outputs`). Several files are
  named from `to` and what tells them apart (`mix - Drums.wav`).
- `kition-document-store`: what a read answers is of one commit while another process commits; a
  commit seen halfway is no longer read as damaged data, or as comments with no generation.
- `<prefix>_create` takes `kind` (the `id` of one of the kit's `creates`) and `from` (a template file).
- An inspect takes a diagnostic's `target` as it is: `objectId`, `path` and `cell` are listed, and the
  `part` of a kit that names parts by id is the part read.
- `@kition/sdk/script`: the kits' parameter types keep alternatives (`oneOf`), `null`, files, constants,
  nested required members and open objects, which were typed `Json` or lost. They are generated
  from the published kit packages again, except Scene's and Motion's.
- `kition-document-store`: an older store is moved by one process at a time, a file renamed or a
  document deleted since the move no longer gets its old data back, and comments stored without a
  state are not replaced by an older state. A short lock whose file was removed before its maker
  locked it is taken again.
- A draft's comments that could not be stored beside its copy are said in `<prefix>_run`'s
  `document.warnings`, stored before the next call when they can be, and no longer dropped when a
  later call fails and is taken back.
- `DocumentStore::assign_new_file_id`: a host gives a file it just made an id of its own. An instance
  of a template has one, so it is never taken for a deleted document with the same content.
- `kition-document-store`: a moved older store's data has a generation, so a writer that read
  nothing no longer replaces it, and headless kits move an older store before they first read it.
  The drafts folder and its lock refuse a link that leads out of the store.
- Two sessions that make a document's first draft at the same time no longer replace each other's:
  the later one is told of the first. A draft whose stored revision does not read is not merged.
- `kition-media-timeline`: `Track::muted` and `Clip::fixed_enabled` (which fixed effects apply),
  carried in OpenTimelineIO's shared metadata; a format without the switch leaves a fixed effect
  that is off out of the file. A keyframe's time is media time, in every format, and in a reversed
  clip's Final Cut Pro X XML it is mirrored. A document of the older OpenTimelineIO layout is named.
- `kition-document-store`: commits of one computer's processes exclude each other
  (`.kition/data/commit.lock`), and a writer that was taken over writes nothing. `delete_entry`
  takes the generation the caller read (`None` deletes whatever is stored). A damaged stored state
  or blob is written again, and a lock's holder is asked of the system by its error number.
- `kition-document-store`: opening the writer lock moves an older Kition's `.kition/docs/` to
  `.kition/data/` (`StoreLock::status` says `moveFailed`), `receive_history` gives a new document
  the checkpoints it came with, a write that names the generation it read is refused when its file
  is another document since, and a short lock is not taken from a process that still runs.
- A failed save after an agent's run in the editor puts the run back when the file changed outside,
  or else names the steps that stay. A receipt of footprints alone says how many objects changed,
  and `motion_media` publishes its output schema.
- `@kition/sdk/script`: a draft merge names the file and data versions it reviewed (`reviewed`).
- A draft that is being read can be replaced on Windows.
- A draft merge or discard waits for the call that holds the document, and comments committed
  while a merge runs refuse it (`stale`) before the file is written.
- An agent's draft that is a copy of a file whose format has no place for comments keeps them
  (`drafts/comments.json`) when its kit stops.
- That draft also keeps its comments when its kit stopped as idle and is started again.
- An older session no longer stores its draft over a newer one: the edit is refused as a conflict
  and the newer draft stays. Discarding a draft no longer hangs while its kit is being stopped.
- A run or batch that fails on a document whose comments the last save could not keep never reopens
  the document from its file, which lost those comments.
- A failed save after an agent's run in an open editor answers `saved: null` with `savedUnknown`
  where the file may have been written (it said `saved: false`), and names no failing step.
- An agent's batch in an open editor runs under the leases its commands need, one at a time with
  the agent's runs, and gives no parameter the kit keeps for a person.
- An agent's `edit.undo` in the open editor of a kit that names `edit.undo#scope` in
  `agent.editorOnly` is no longer refused for the agent's own scope.
- In a commenter's session an agent's comments are the agent's: the person's Undo leaves them, and
  the agent's leaves the person's.
- An agent's call on the draft in an open editor runs in an editor state of its own with each step's
  context, as on the document: what an earlier call selected or copied is gone.
- `<prefix>_create` lists the new file with its `version` (KHP A30), as `<prefix>_export` does.
- `kition-container`: a file with two entries of one name is refused as damaged, and one that would
  not open again (too large, too many entries, a name twice) is not written.
- Stopping the kits saves a file's unsaved document also when the draft beside it cannot be stored.
- A failed run whose steps may still be in the document is not `retryable`, and its rollback never
  undoes more than the run did after an undo whose answer could not be read.

## 0.2.11

- Changes since 0.2.10.

## 0.2.10

- Changes since 0.2.9.

## 0.2.9

- `KitTemplates 1.0`, kit and headless side: a new document from a template.
  - The engine contract member `instantiate_format(bytes, format, params)` (engine rule E23):
    `KitDocument::instantiate_format`, exported by `export_kit_document!` as the static
    `instantiateFormat(bytes, format, params)` (JSON params `{instantiatesAs?, now, properties?,
    comments?}`; answers an `InstantiatedFormat` with `bytes` and the JSON `report` `{format,
    lossy, properties?}`). The default answers the bytes it was given, so a kit without template
    formats needs nothing. Types in `kition_kit::template`.
  - The manifest's format member `instantiatesAs` (K27) in `schemas/kit.schema.json`;
    `tools/check-manifest.mjs` checks that it names another format of the manifest that has none
    itself, that `template.instantiate` is listed only beside `file.identity`, and, with
    `--module`, that the module has `instantiateFormat` (K3b: a failure for a kit with a template
    format or the feature, a warning for the others).
  - The Kit Process Protocol request `template.instantiate` (feature `template.instantiate`;
    errors `-32050 template_unsupported`, `-32051 template_invalid`), answered by
    `kition-kit-server` for every kit that gives `KitBackend::template_formats` and its file
    identity: fork, the kit's format function, attachments, one commit to a `create` handle. A
    new document that carries attachments or a kept comments part is written as a
    `kition-package/2`. `kition-headless` serves it when the manifest lists the feature;
    `kition-kit-host` calls it with `HeadlessKit::instantiate`; the mock kit answers it with
    `KITION_KIT_MOCK_TEMPLATES=1`.
  - The new crate `kition-package` reads and writes `kition-package/1` and `/2` (a document with
    the attachments it refers to) and composes what an instantiation writes.
  - `kition-kit-process-protocol` now depends on `kition-kdm` always (the result lists
    `kdm.AssetRef`s); its `seconds` feature no longer adds it.
  - The template conformance check a kit runs from its own tests:
    `kition_headless::template_ready::check(manifest, templates, probe, backend)` (in process) and
    `check_executable` (through the kit's headless executable). A `Template` is a sample file with
    the comments and past it holds, the losses it reports and the objects of its attachments; a
    `TemplateProbe` counts comments and past in the kit's files (`kdm_comments` for those kept in
    a KDM state). It checks internal ids, formats and losses, no history, comments only with
    `keep`, attachments, byte-standard `.md`, `.html` and `.dxf`, and the refusals.
  - `kition template new <kit> <template> <file> [--author] [--title] [--comments keep|drop]
    [--assets <package>]`: the installed kit makes the new document (or a package of it with its
    attachments) and the result is printed as JSON. The Kits Service API's `template.new`
    (`schemas/kits-service.schema.json`; error reasons `template_unsupported`,
    `template_invalid`) and `KitsService.templateNew(template, path, options)` in
    `@kition/sdk/script/node` do the same by workspace paths.
- `KitTemplates 1.0`, page side (KitEmbed 1.11):
  - Kit UI protocol host services `template.list`, `template.read` and `template.save`
    (`@kition/sdk/protocol`: `KitTemplateEntry`, `parseTemplateList`, `parseTemplate`,
    `isTemplateThumbnail`, the UI-V9 limits; `serviceAllowed` gives `template.save` only with
    download or export). `mountKit` checks the template list and template it hands out.
    `KitDocumentInit.template` hands the kit a template in place of a document; the kit lists the
    capability `template` when it instantiated it.
  - `files/openDocument` takes bytes in one of the kit's own edit formats without `files.create`
    (`KitFilesManifest.edit`, FA19 as amended).
  - `@kition/sdk/editor`: `instantiateTemplate`, `unpackTemplatePackage`, `packTemplate`,
    `openTemplate`, `saveAsTemplate`, `listTemplates`, `newDocumentFlow`; `connectHost` takes the
    kit's `formats` and `engine` and instantiates a handed template before it opens
    (`HostConnection.template`, `templateEngine()`).
  - `@kition/sdk/embed`: `mount(element, { kit, template: { id }, templates, storage, identity })`
    (EM35; errors `not-found`, `template-unsupported`, `template-invalid`); with a `file`,
    `templates` serves the kit's template services.
  - `@kition/sdk/dev-host`: the `templates` and `formats` options (`window.devHost.templates`).
  - TI1 in the page: `KitDocument::fork_file(bytes, format)`, exported by `export_kit_document!` as
    the static `forkFile(bytes, format)`, and `instantiateTemplate` runs it before
    `instantiateFormat` (`KitTemplateEngine` has both; `connectHost` takes an engine only with
    both). The default answers the bytes unchanged; a kit whose files embed a KDM state answers it
    with `kition_kit::session::fork_embedded(file, schema, find, replace)` and the container
    functions of its `EmbeddedKdmState`. Page and headless fork with one function,
    `kition_kdm::file_fork::fork_file`, which `FileIdentity::fork` now calls.
  - The shared template gallery in `@kition/sdk/editor`'s editor frame (`useTemplates`): File ▸
    New… for a host that lists `template.list` and not `file.new` (TH4, UI-V8; the host's
    `file.new` wins), the templates grouped by category with plain-text names and `data:`
    thumbnails only, a chosen one opened as a new, unsaved document; File ▸ Save as Template…
    (`template.save`, packed when the document refers to attachments); the notice that comments and
    history are kept once the document is saved (TH8), also for a template the host handed. The
    template services go out only from a person's gesture (TH2): `connectHost`'s `service` refuses
    them with `no-gesture` otherwise, `template.list` also while a New dialog shows
    (`holdNewDialog`, `templateGestureAllowed`). `openTemplate` takes an engine loader and
    `saveAsTemplate` a bytes loader, so the gesture is taken before they wait. A kit gets all of it
    by passing `formats` and `engine` to `connectHost`.
  - The Kits Service answers `template.new`'s refusals under its own codes, `-32053
    template_unsupported` and `-32054 template_invalid` (the Kit Process Protocol's -32050 and
    -32051 are the service's `kit_unavailable` and `call_timeout`); `KITS_SERVICE_TEMPLATE_CODES`
    in `@kition/sdk/script/node`. `KitManager::instantiate` sends `template.instantiate` only to a
    kit that lists the feature (H19), else `template_unsupported`.
  - `instantiateTemplate` asks the storage first (`hasAsset`, `asset.get`): an object it already
    holds is not put again and not listed in `assets.copied` (TA2).
  - `KitDocumentInit.unsaved` marks a new document no file holds yet (TH8, FA19): `connectHost`
    sets it on a handed template's result, the embed sends it with `template`, and the dev host
    sends it for bytes opened with `files/openDocument`, keeps no document data for them and makes
    the workspace file on their first save. The new document's own editor shows the TH8 notice;
    the editor a template was chosen in no longer does.
  - File ▸ New… shows the gallery only when the engine module has both `forkFile` and
    `instantiateFormat`, which the engine worker reports as `KitEngineInfo.templates` from the
    module it loaded (nothing more is loaded to find out). `tools/check-manifest.mjs --module`
    requires `forkFile` beside `instantiateFormat` by the same rule (K3b, TI1).
  - An attachment is held inside a ZIP document only as a top-level `assets/<hash>` entry, in
    `heldAssetHashes` and `kition_package::held_objects` alike.
- Breaking: the document's "replica" is now called its KDM state, in every name, with no aliases.
  Stored bytes are unchanged. Kits re-pin to follow the kit module contract.

  | Before | Now |
  | --- | --- |
  | `Replica`, `ReplicaTarget`, `ReplicaPort`, `NoReplicaPort`, `EmbeddedReplica` (Rust, `@kition/sdk/kdm`) | `KdmState`, `KdmStateTarget`, `KdmStatePort`, `NoKdmStatePort`, `EmbeddedKdmState` |
  | `kition_kdm::replica`, `transact_replica`, `ToolIds::of_replica`, `replica_of`, `from_replica`, `.replica()` | `kition_kdm::kdm_state`, `transact_kdm_state`, `ToolIds::of_kdm_state`, `kdm_state_of`, `from_kdm_state`, `.kdm_state()` |
  | `open_with_replica`, `model_open_replica`, `carry_replica_objects`, `with_replica_port`, `__export_live_replica!` | `open_with_kdm_state`, `model_open_kdm_state`, `carry_kdm_state_objects`, `with_kdm_state_port`, `__export_live_kdm_state!` |
  | Kit module members `openWithReplica`, `hasReplica` | `openWithKdmState`, `hasKdmState` |
  | `StoredReplica`, `WrittenReplica`, `ReplicaStore`, `KitConnection.replica`, `editor.replicaVersion()` | `StoredKdmState`, `WrittenKdmState`, `KdmStateStore`, `KitConnection.kdmState`, `editor.kdmStateVersion()` (the embed option `storage.replica` became `storage.documentData`, below) |
  | Kit UI protocol `host/replicaRead`, `host/replicaWrite`, `replica/*`; host handlers `replicaRead`, `replicaWrite`, `replicaChanged` | `host/kdmStateRead`, `host/kdmStateWrite`, `kdmState/*`; `kdmStateRead`, `kdmStateWrite`, `kdmStateChanged` |
  | Capability and Kit Process Protocol host service `replica`; `replica.read`, `replica.write` | `kdm-state`; `kdmState.read`, `kdmState.write` |
  | `KITION_KIT_MOCK_REPLICA`, `KITION_KIT_MOCK_FILE_REPLICA` | `KITION_KIT_MOCK_KDM_STATE`, `KITION_KIT_MOCK_FILE_KDM_STATE` |

  The unused `indexedDbReplicaStore` is removed.
- Breaking: a workspace's document data is one store, `.kition/data/<fileId>/`, in the new crate
  `kition-document-store` (Kition Desktop's store, its formats unchanged), keyed by the fileId the
  workspace's index (`.kition/data/index.json`) gives a file. `kition gateway` keeps its editors'
  KDM states there through `GET`/`PUT /api/v1/kits/kdm-state?path=&kit=` (was `/kits/replicas`,
  `.kition/replicas/`); a write names its version in `Kition-Kdm-State-Version`; a state that does
  not read answers `500 unreadable` instead of "none", and a store another Kition writes answers
  `409 read-only`. Headless drafts are kept in `.kition/data/<fileId>/drafts/` (was
  `.kition/drafts/<path hash>/`), beside Kition Desktop: drafts and the index take short locks of
  their own, not the store's writer lock. `kition mcp` and `kition gateway` delete
  `.kition/replicas/` and `.kition/drafts/` when they start (not moved: unmerged drafts and the
  gateway's KDM states are dropped once).
- Breaking: the embed's `storage.replica` is replaced by `storage.documentData`, with no alias:
  `{ read(fileId, parts) → { kdmState?, comments?, version }, commit(fileId, parts, { fileVersion,
  expected }) → { version } }`, parts `kdmState` (opaque `{ snapshot, blobs, fileStamp }`) and
  `comments` (the comments part, `KitionComments`). A commit writes every part it is given or none,
  and throws `EmbedConflictError` when the data's version is not `expected` (the kit then says the
  document's data was not kept, and the page hears `conflict`). `mount` throws a `TypeError` naming
  `storage.documentData` when a page still gives `storage.replica`, so its documents' data is not
  lost unseen. `KdmStateStore` is gone; the embed server's `GET`/`PUT /v1/replica` and callbacks
  `{callbackUrl}/files/{file}/replica` are `/v1/document-data` and `{callbackUrl}/files/{file}/data`
  (one body: the KDM state's length, the KDM state, the comments part's JSON; `X-Kition-Data-Version`,
  a commit guarded by `If-Match` or `If-None-Match: *`, `409` when the data moved on;
  `documentDataBody`, `splitDocumentData`).
- Breaking: the comments part, `comments.json` (`kition-comments/1`, document-data standard section
  5): `{ format, role: "home" | "mirror", file: { sha256 }, threads }`, the threads as
  `comment.list` reads them. `kition_kdm::comments_part` and `@kition/kit-ui-protocol`'s
  `KitionComments` and `parseKitionComments` read and check it (format, ids, anchors as
  `parseCommentAnchor` checks them, mentions against their body, sizes). Kit UI protocol UI-R8:
  `host/kdmStateWrite` carries `comments` (absent or `null`: none, and a stored one is deleted) and
  the host stores it with the KDM state in one commit; `host/kdmStateRead` answers it; a part that
  does not check is refused (`-32602`). `@kition/kit-editor` takes it with every save and every
  commenter write (the engine's `comment.list`, `role` `home` for the extensions of the kit's new
  `kit.json` `collaboration.comments.home`, `KitModuleManifest.commentsHome`, else `mirror`).
  `kition-document-store` keeps it as `.kition/data/<fileId>/comments.json`, committed with
  `state.bin` (staged as `comments.json.next`, named by the manifest's pending write); `kition
  gateway`'s `/kits/kdm-state` carries it at the body's end (`Kition-Comments-Length`).
- On opening, a kit's engine reconciles the stored comments part into the document once, whether or
  not the stored snapshot opened (`reconcileComments`, from `export_kit_session!`;
  `KitSession::reconcile_comments`, `kition_kit::comments::reconciled`): `home` makes the threads
  the part's (missing ones made under their ids, changed ones written, others deleted, one `system`
  change labelled `comments`); `mirror` keeps the file's and only gives back the authors' and
  mentioned people's user ids, by comment id. Kits get it when they re-pin; until then they open as
  before.
- A kit with its own comment commands and ids (film, motion, layout, design, PDF) reconciles a
  `mirror` comments part too: it implements `kition_kit::comments::OwnComments` (`comment_list`, its
  own `comment.list {}` answer; `restore_comments(&[Restoration])`, one `system` change labelled
  `comments`) and its `reconcileComments(part)` member calls `comments::reconcile_own`, which gives
  back the authors' and mentioned people's user ids by the same rule as `reconciled`, matching the
  part's comments to the kit's by id as opaque tokens (`comments::restorations` is the pure step). A
  `home` part is refused there; kits on the shared commands are unchanged.
- `kition_kit::export_comment_members!(<wasm class type> as "<JS class>")` exports `setCommentRole`
  and `reconcileComments` from a document's `kition_kit::comments::CommentMembers`, for a kit that
  `export_kit_session!` does not serve, instead of writing both members by hand; `Role::named`
  refuses a role word in the members' one sentence.
- `comment.list` gives each comment's `mentions` (`kdm.CommentMentions`) when it has any, in its
  answer and its output schema.
- A comment whose author is only a name (read from a file that keeps names, not user ids: the
  author is empty, equals the comment's `name`, or there is no `name`) is the person's own when that
  name is their display name, `document.comments.name` (KitCommon CM-C12, document-data standard
  D4): the comments panel's default `commentRights(me, editsDocument, name)` (`isOwnComment`) and
  the shared `comment.edit`, `comment.delete` and `comment.move` (`kition_kit::comments::is_own`,
  the caller's `name`) agree. An author that is a principal id is still matched by id alone. The
  editor tells the engine the name as the document opens with the new kit module member
  `setCommentName(name)` (from `export_kit_session!` and `export_comment_members!`;
  `KitSession::set_comment_name`, `Caller::with_person_name`). Breaking for kits on
  `export_comment_members!`: `CommentMembers` gains `set_comment_name(&mut self, name: &str)`
  (`self.session_mut().set_comment_name(name)`, or keep it for the kit's own `Caller`).
- Vocabulary lock: board `CardTarget.docId` is `CardTarget.fileId` and board `Comment` keeps
  `mentions`; PDF's `comment.edit`, `comment.delete` and `comment.move` take `author` and `name`.
- Breaking: the embed's `comments` and `commentChanged` events name threads `thread:<id>` and comments
  `comment:<id>` (was the bare KDM object id), the same strings as `comment.list`, the comments part
  and the comment commands' parameters. PDF and Design, whose comment commands are their own, keep
  their own ids in their commands.
- Breaking: a draft's `mode` `"replica"` is `"kdmState"`, and `replicaError` is `kdmStateError`
  (`draft.json`, `drafts list`, `drafts compare`, `@kition/script`'s `WorkspaceDraft`).
- Breaking: the dev host's `replica` option and `?replica=1` are `kdmState` and `?kdm-state=1`.
- The DeepSeek Harness plugin keeps no review records: `.kition/dsh-reviews.json` and
  `GET /kition/api/reviews` are gone (the file is deleted when a workspace's gateway starts), and a
  review card shows a merged or discarded draft as gone.
- Breaking: a link names its target's file by the host's `fileId`, not a `docId` (document-data
  D17, A7): `kdm.Link.target.fileId` (`kition_kdm::link::LinkTarget::file_id`, the shared type and
  the vocabulary lock), the Kit UI protocol's `KitLinkRef.fileId` (`links/*`, `host/open`,
  `host/preview`, the embed's `resolveLink`) and the Kit Process Protocol's `links.resolve`. The
  path decides: a host resolves `path` or `name` first and uses `fileId` only to follow a target
  it renamed or moved itself (KitLinks LR4; a `docId` used to win over a stale path). A stored link
  with `target.docId` reads without a hint (the member is not read; no alias), so the path
  decides. A KDM state's `docId` stays its internal id (the content header, `WrongDocument`), never
  the file's identity and never in a link.
- Breaking: `kition_office_core::docid` (the Kition document id in an OOXML custom XML part) is
  removed with its feature `sdk.office.doc-id`: an interchange file carries no Kition identity.
- Breaking: one comment permission rule by the person's role (KitCommon CM-C12), in the shared
  comment commands: `edit` and `comment` write, reply, resolve and reopen and change only their own
  comments' text; `edit` deletes and moves any comment or thread, `comment` only their own (a thread
  only when every comment in it is theirs); `view` changes nothing (`read-only`). Someone else's
  comment is refused as `invalid-params: … only its author …`. `kition_kit::comments::Role`,
  `Caller::role` and `Caller::with_role` (`edit` by default); `KitSession::set_comment_role`,
  `comment_role` and `comment_caller(origin)`, and the kit module member `setCommentRole(role)` from
  `export_kit_session!`, which `@kition/kit-editor` calls when a document opens (`edit`; `comment`
  or `view` when read-only). `comment.delete` and `comment.move` take `author` like `comment.edit`,
  and like it it is closed to agents in every kit (`AGENT_CLOSED`, `AGENT_CLOSED_PARAMS`,
  `tools/writing-format.mjs`): an agent moves and deletes as its caller. A kit's
  `docs/writing-format.md` loses `author` of both when it is written again.
  The panel's default `canEdit`/`canDelete` follow the same rule (`commentRights`): any comment's
  Delete for one who may edit, their own for a commenter.
- Breaking: `document.comments.othersReadOnly` is removed from the Kit UI protocol (no kit read it;
  the role decides); the embed and the dev host no longer send it.
- `comment.add`, `comment.reply` and `comment.edit` take `mentions` (`kdm.CommentMentions`) and keep
  them (KitCommon CM-C13): refused when outside the body, inside a character, overlapping, or not
  covering `@` and the name; an edit replaces them. A kit keeps them by declaring the field
  `mentions` on `Comment` (`COMMENT_MENTIONS_FIELD_JSON`); without it a comment with mentions is
  refused by name.
- `kition gateway`'s page stores a commenter's KDM state for a read-only document (UI-R7) instead of
  dropping it.

## 0.2.8

- Changes since 0.2.7.

## 0.2.7

- Changes since 0.2.6.

## 0.2.6

- Changes since 0.2.5.

## 0.2.5

- A kit's own Paste command (menu, ribbon, context menu) pastes what Cmd+V pastes:
  `pasteFromMenu` in `@kition/sdk/editor` reads the clipboard and hands it to the kit's paste
  handling as a `paste` event. A host can offer the new optional service `clipboard.read` (Kit UI
  protocol section 7k) so that a file copied in a file manager arrives as the file, not its icon;
  without it the web clipboard API is read. `connectHost` now refuses a file dropped where the kit
  takes none, so a dropped file never replaces the editor.

### Experimental

- `kition_kit::comments::quote`: `comment.add` and `comment.move` can take an anchor named by
  the text it quotes (`quote` with `prefix`, `suffix` or `occurrence`, no `range`). The SDK
  resolves it to the anchor a selection makes, and refuses a quote that matches several places
  (with the candidates) or none (with the document's own text where it is near). A kit opts in
  through `Anchors::segments`. The names and rules may change without an alias.

## 0.2.4

- Changes since 0.2.3.

## 0.2.3

- Headless draft saves replace each replica, media and metadata file atomically so an interrupted write preserves its previous contents.
- Canvas editors can navigate comment threads by id and reveal the latest anchor without changing the document.
- Kit manifests use the six-digit KHP specification month. The common command check accepts the frame’s own comments panel and still checks all three navigation commands.
- The script API uses the model schemas and command types of all 16 pinned editors.
- Selecting a thread in the comments panel takes the editor to its anchor when the editor
  provides navigation. Host-managed threads and detached anchors stay in the panel.
- The kit checks read the KHP specification month and the npm lock file, account for
  language-specific plural forms and recognize Table's workspace layout.

## 0.2.2

- Editors can apply the kit's agent rules to commands, inspection and drafts. Steps can name
  a result with `as` and refer to it later in the run. Agents can use seconds for timeline values.
- The SDK reads model schemas with object IDs, per-writer maps, agent field names, numeric
  precision and shared timeline types. Conflict checks follow the stored fields behind a
  command's parameters so a stale edit cannot silently overwrite another writer's change.
- Creating a Photo document from an image places the source before saving. The gateway
  includes the updated editor page, and both plugins carry the revised kit guides.

## 0.2.1

- Released again as 0.2.1: the tag sdk-v0.2.0 could not be created on GitHub. No change from 0.2.0.

## 0.2.0

- Every package is version 0.2.0 (`sdk.json`, `kition`, `@kition/sdk`, `@kition/dsh-kits`, the
  library packages and the Claude Code plugin): the vocabulary unification is an incompatible
  change. `@kition/sdk` and `@kition/kit-editor` take `@kition/tessera` in `^0.2.0`, and the next
  `@kition/kits` is 0.2.0. Protocol and format versions stay 1.
- An equation run's colour (`office.Math` run `color`) is the shared `kdm.Color`, any base kept as
  written (`{"rgb": "#RRGGBB"}`, not the bare string); layout and the OMML writer use the colour as it
  shows (`display::shown_rgb`). The bare `"#RRGGBB"` is still read while the kits move off it.
- `office.Paragraph.Spacing` (`lineSpacing`, `spaceBefore`, `spaceAfter`) is stored and read as a
  number of lines (`1.25`) or `{"points": n}` for an exact size, in place of `{kind, value}`, and a
  line spacing may also be `{"atLeast": n}`, at least n points (`Spacing::AtLeast`); a space before
  or after a paragraph that is `{"atLeast": n}` is refused. A spacing in another form is refused
  with the forms listed (`stored::SPACING_FORMS`, `GAP_FORMS`). `drawingml::spacing_ooxml` and
  `spacing_from_ooxml` map a spacing to DrawingML's `a:spcPct` / `a:spcPts` and back; DrawingML has
  no least size, so `{"atLeast": n}` is written there as exactly n points.
- A theme's colour scheme (`office.Theme.ColorScheme`: `dark1`, `light1`, `accent1` to `accent6`,
  `hyperlink`…) stores each colour as the shared `kdm.Color`, any base kept as written
  (`{"rgb": "#2E6FD8"}`, not the bare string; CMYK, Lab, opacity and transforms too). A system
  colour is the slot's own colour, `{"system": "windowText", "last": "#000000"}`: `office.Theme`
  has no `systemColors` any more (`Theme::system_colors`, `Theme::system_color` and `SystemColor`
  are gone). `ColorScheme::get` gives the stored colour, `ColorScheme::rgb` the sRGB it shows as,
  `ColorScheme::set` takes a colour; `resolve` paints a slot with no sRGB of its own (automatic, a
  theme slot) in the default scheme's colour.
- Pattern fill presets and automatic numbering styles are stored as plain words
  (`percent50`, `darkDownwardDiagonal`, `upperRomanPeriod`, `lowerLetterParenRight`); the
  DrawingML codes are only read and written by the Office codecs through
  `drawingml::{PATTERN_PRESETS, NUMBERING_STYLES}` and their `*_ooxml` / `*_from_ooxml`
  functions. A code where a word belongs is refused, naming the word and listing every word.
- A drawing object's colour is the shared colour `kdm.Color` (`kition_office_core::model::Color`
  is now `kition_kdm::color::Color`): a drawing stores and describes every base (`rgb`,
  `rgbFloat`, `theme`, `gray`, `cmyk`, `lab`, `preset`, `system`, `spot`, `index`) with its
  `alpha` and `mods` exactly as written; only painting converts to display sRGB
  (`display::base_rgb`). `auto`, `byLayer` and `byBlock` stay out of drawings. The stored and
  described colours are the same, so `stored_colour` and `described_colour` replace the
  `TryFrom` conversions and keep every base (an `rgbFloat` is no longer rounded to 8 bits, a
  preset, system or spot colour no longer replaced).
- A paragraph's alignment (`office.Paragraph.Props`) is three members, as CSS writes it: `align`
  (`auto`, following the paragraph's direction, `left`, `center`, `right`, `justify`), a justified
  paragraph's last line `alignLast` (`left`, `center`, `right`, `justify`) and its means
  `justifyBy` (`space`, the default, `character`, `kashida`). `justifyLow` and `distributed` are
  no longer stored words: `{"align": "justify", "justifyBy": "kashida"}` and `{"align": "justify",
  "alignLast": "justify", "justifyBy": "character"}` say them. The three are inherited together
  (a paragraph that sets `align` inherits neither of the others). Any other word is refused with
  the words listed (`stored::ALIGN_WORDS`, `ALIGN_LAST_WORDS`, `JUSTIFY_BY_WORDS`).
  `Align::ooxml` and `Align::from_ooxml` are gone: `drawingml::paragraph_align_ooxml` writes the
  three members (and `rtl`, for `auto`) as DrawingML's one `algn`, and
  `drawingml::paragraph_align_from_ooxml` reads it (`dist` and `justLow` as above). A drawing's
  description (`drawing.describe`, DR8) gives a paragraph's `align` (`auto` too), `alignLast` and
  `justifyBy` as stored, and `drawing.insert` / `drawing.text` take them, so a description written
  back changes nothing: `model::Align` is the stored `Align` (and `model::AlignLast`,
  `model::JustifyBy` the stored types), and `model::Paragraph` has `align_last` and `justify_by`.
- A path gradient's rectangle is stored and described as `rectangle` (`GradientPath::Rectangle`,
  `model::GRADIENT_PATHS`), not `rect`; `GradientPath::ooxml` and `GradientPath::from_ooxml` map it
  to DrawingML's `rect` and back, and `GradientPath::parse` reads only the stored words. Another
  word is refused with the words listed (`stored::GRADIENT_PATH_WORDS`).
- A date field is `{"kind": "field", "field": "datetime", "format": "MMMM d, yyyy"}`: the run
  kind `field` (`RunKind::Field`) has a `format`, a Unicode date pattern, left out for the short
  date of the run's language. DrawingML's `datetime1`…`datetime13` are no longer field types (a
  code is refused, saying how to write the field), and `format` goes only with `datetime`.
  `drawingml::field_from_ooxml` reads a code by the run's `lang` into a pattern (tables for US
  English and Chinese, `DATE_FORMATS_EN_US`, `DATE_FORMATS_ZH`; another language reads as US
  English) and `drawingml::field_ooxml` writes the code whose pattern is `format` in the language's
  table. A pattern the table does not have is written as the nearest code (the one showing the
  most of the same parts: date, time, seconds, 12-hour clock, weekday, month name, year): the field
  still updates when the file is opened elsewhere, but its pattern may change there, because
  DrawingML stores no pattern of its own.
- `null` written with `set` at a path inside a `json` value takes that member out, as for a map
  entry, so a change set's `null` before or after a member writes back.

- The shared drawing commands (`drawing.insert`, `drawing.format`, `drawing.text`, ink strokes)
  take every colour as the colour object `drawing.describe` gives (`{"rgb": "#RRGGBB"}`,
  `{"theme": "accent1"}`, with `alpha` and `mods`): a colour written as a string is refused,
  naming the object it stands for, and so is a fill written as a string. `drawing.text` refuses a
  top-level `paragraphs` as `drawing.insert` does: the paragraphs go in `text`. The kit editor's
  Draw tab and shape format menus send colour objects, and `ink.state`'s `color` is one
  (`DrawState`, the exported `Color` type).
- A diagnostic's `target.objectId` keeps the type of the kit's ids: an integer for numbered
  objects (`ObjectRef`), a string otherwise.
- A command's parameter and output schemas declare a number's unit (`"unit": "pt"`), which the
  command catalogue carries.
- A batch's `set` on a `json` field takes the objects named inside the value by their tool ids,
  as change sets and replies show them there.
- A batch's `set` writes a text field: it takes the whole text as a string (`null`: no text) and
  replaces the characters the field holds, keeping those the two share at the start and the end
  with their marks; the characters put in take their marks from their neighbours, as
  `text.insert` does. A receipt reports a text field's value before and after as that string at
  a path `set` takes (`body.paragraphs.0.text`), so each value a receipt names is written back by
  `set`. `Schema::check_set_value` checks such a value; a text given anything else is refused
  with what to give.
- `drawing.insert` takes the `effects` `drawing.describe` gives (`{shadow?, glow?}`), and takes
  the paragraphs only in `text`: its `paragraphs` parameter is gone, not kept as another name.
- The reserved `Comment` type's `created` is optional: a comment whose time is not known (one a
  file gives without a date) leaves it out instead of holding `""`. `NewComment::created` and
  `Comment::created` are `Option<String>`; `@kition/kdm`'s `Comment` and `EmbedComment` have
  `created?`.
- `drawing.insert` and `drawing.text` take a shape's text only as `text` (KitDrawing DR29): the
  `body` parameter is gone, not kept as another name. A text object without `paragraphs`
  (`{verticalAlign?, insets?, wrap?, autofit?, warp?}`) lays the text out and, in `drawing.text`,
  keeps the paragraphs.
- In the kit command notation a range is of numbers when an end has a decimal point or both ends
  are within -1 and 1 (`0..1`, `-1..1`, `0.5..2`), and of whole numbers otherwise (`0..100`):
  `-1..1` no longer allows only -1, 0 and 1.
- `kdm.Color` has an `rgbFloat` base, `{"rgbFloat": [r, g, b]}`: floating-point RGB in the
  document's working colour space, not put on an 8-bit grid, for high-dynamic-range colours and
  16 and 32 bits-per-channel documents (`Color::rgb_float`). 1 is nominal white and a component may
  be above 1 or below 0; each must be finite. Where 8 bits are needed (`drawing.describe`, an
  OOXML `a:srgbClr`) it is clamped to 0 to 1 and rounded (`Rgb::from_float`).
- `kdm.Color` has a `gray` base, `{"gray": 0.5}`: a grey level from 0 (black) to 1 (white), as a
  grayscale document or ink stores it (`Color::gray`); it may stand for a spot colour's ink too.
- The shared types and `KitDrawing` follow the unified vocabulary: one name per concept and plain
  words for every value. A frame is `{x, y, width, height, rotation?, flipH?, flipV?}` (not
  `w`, `h`, `rot`); a text body's vertical alignment is `verticalAlign` (`top`, `center`,
  `bottom`), not `anchor`; a run's `fontFamily`, `fontSize`, `strikethrough` and `stroke` (not
  `font`, `size`, `strike`, `outline`); a chart's and a run's outline is `stroke`; enum values are
  words (`shortDot`, `longDash`, `small`, `inside`, `topLeft`, `outsideEnd`, `double`, `thick`,
  `dark1`, `light1`, `background1`, `text1`, `placeholder`), and DrawingML's spellings are
  converted only where an Office file is read and written (each enum's `ooxml`/`from_ooxml`,
  `kition_office_core::drawingml`). Preset shape names keep DrawingML's names. A described
  frame, run or text body refuses a member it does not name. No old name is read.
- One colour for every kit, `kdm.Color` (`kition_kdm::color`), replaces `office.Color`: besides
  RGB, theme, preset, system and automatic colours it holds CMYK, Lab, spot (with a fallback),
  index (ACI), by-layer and by-block colours. A colour is never read from `[r, g, b]`.
- A time in film and motion is `kdm.Tick` (`kition_kdm::tick`): a JSON integer of ticks,
  254,016,000,000 a second, within ±2^53; a command's time also takes `{"seconds": x}`. `tick` is
  a unit of every schema (KitModel M29), no longer one a kit declares.
- A key the plain-key notation writes without a type is no longer typed `text` as a string,
  `frame` as an integer, or `color`, `size` and the times as a string or a number, so a command
  takes every form they have (`drawing.insert` takes the text object `drawing.describe` gives,
  DR29).
- A text body's `autofit` is a value told apart by `kind`: `{"kind": "none"}`,
  `{"kind": "resize"}`, or `{"kind": "shrink", "fontScale"?, "lineSpacingReduction"?}` (ratios,
  0.01 to 1 and 0 to 1), in the stored text body, in `drawing.describe` and in the `text` a
  command takes; a description keeps a shrink's scale and reduction. `Autofit::ooxml` and
  `Autofit::from_ooxml` convert it to and from DrawingML's `a:noAutofit`, `a:spAutoFit` and
  `a:normAutofit`. A stored text body refuses a member it does not name, so `fontScale` and
  `lineReduction` beside `autofit` are refused.
- When a later step of a guarded run or batch cannot be planned because an earlier step fails,
  the call answers that step's own error (`invalid-params` with its index, field and allowed
  values, an invalid operation or value, `unknown-command`) instead of "Premise plan unavailable".
  A step that fails on what it finds in the document (`not-found`, a disabled or failing command)
  stays a premise conflict, since the document may have changed under it. The guard tells them
  apart by the error's code, not its words. The steps of a premise plan now pass the command gate
  as `command.execute` does: a command not listed or not offered to the agent is refused. A kit's premise plan
  (`context.plan`, `ai/premise` `plan`) answers a step's own error as running the step would,
  with `data.step`, the step's index in the request (its `ops`, then its `steps`); an error
  without it is a failure to plan.

- A schema field may be declared `"bookkeeping": true` (KitModel M4d): a field the kit keeps
  for its own records, such as an `updatedAt` time it stamps on every write. It is stored,
  synced, undone and saved like any other field, but every change set leaves it out (write
  receipts and `model.changes`, draft comparisons, merge summaries, two reads compared): a write
  that also stamps it answers the receipt of the write alone, and a write that only stamps
  answers an empty one. `StateDiff::without_bookkeeping` applies it to a `diff_states` result.
- No comparison of two documents reads a bookkeeping field: the schema rebuilt from
  `model.describe` keeps the flag (the guard's `others` and every comparison made with it), reads
  paired by content pair objects without it, and kition-env takes a replayed creation receipt as
  the same document as the original; `Snapshot::content` is the canonical state without it.
- A kit's edit format may also be listed in the manifest's `exports` (KHP K5): its export writes
  a new file in that format that is not the open document and may leave out the editing data
  (Kition Vector's plain SVG beside its editable `.svg`); Save and Save As still write the
  document. `tools/check-manifest.mjs` no longer refuses such a manifest, and the Export dialog
  still offers exactly `exports` (KitCommon CM-F4).

### Migrating a kit to these changes

Kits that use the shared drawing commands or the office drawing model (slide, sheet, doc) and
kits that report diagnostics (board, note) change these, all in their own code and tests:

- Drawing colours in code: `dm::Color::from_value(v)` → `dm::color_from_value(v)` (still takes
  `"#RRGGBB"` and a theme slot's name while kits move off them; commands use
  `dm::color_param`, objects only); `Color::parse` → `dm::parse_color`; `Color::param` →
  `dm::color_param`; `c.is_valid()` → `dm::colour_is_valid(&c)`; `Color::theme("accent1")` →
  `Color::theme(SchemeSlot::Accent1)`; `ColorBase::Rgb { rgb }` → `ColorBase::Rgb(rgb)`,
  `ColorBase::Theme { theme }` → `ColorBase::Theme(slot)` (`slot.name()` for its name), and a
  `match` on the base gains the other bases (paint them with `display::base_rgb`);
  `model::Color::try_from(&stored)` / `Color::try_from(&described)` →
  `stored::described_colour` / `stored::stored_colour`. Files to check: slide
  `cmd/{drawing,ink,design,inspect}.rs`, `engine/model/src/lib.rs`; sheet `cmd/{draw,drawing,ink}.rs`,
  `bindings/wasm/src/objects.rs`, `engine/chart/src/shape.rs`; doc `cmd/{draw,drawing,objects}.rs`,
  `engine/doc/src/drawing.rs`, `bindings/wasm/src/objects.rs`.
- Drawing command parameters in tests and cases: every colour as an object
  (`"fill": "#FF0000"` → `"fill": {"color": {"rgb": "#FF0000"}}`, `"color": "accent2"` →
  `"color": {"theme": "accent2"}`, gradient stops, strokes, shadows, glows, run colours, chart
  series colours, ink strokes), and `drawing.text {id, paragraphs}` → `drawing.text {id, text:
  {paragraphs}}`.
- `ink.state` answers `color` as a colour object and `ink.pen`/`ink.pencil`/`ink.highlighter` take
  one (`DrawState.color` in `@kition/kit-editor`).
- Equation runs (slide, doc): `MRun.color` is `Option<kdm::color::Color>`; build one with
  `Color::rgb(rgb)`, read its display value with `display::shown_rgb`, and regenerate stored files
  and fixtures that hold an equation run's colour as a bare string.
- Stored text and fills (slide, doc, sheet): `Spacing` keeps its variants, but its JSON is now a
  number or `{"points": n}`; the pptx, docx and xlsx codecs map `a:buAutoNum@type` through
  `drawingml::numbering_style_from_ooxml` / `numbering_style_ooxml` and `a:pattFill@prst` through
  `drawingml::pattern_preset_from_ooxml` / `pattern_preset_ooxml` instead of storing the code.
  Then regenerate what holds the stored form: each kit's stored-value tests and fixtures
  (slide `crates/kdm/kdm-model/tests/stored_values.rs`, `crates/engine/engine/tests/readouts_written_back.rs`;
  doc `crates/engine/doc/tests/stored_values.rs`), its `docs/format.md`
  (`node <kition-sdk>/tools/format-page.mjs <kit>`), its vocabulary lock and command catalogue
  export, and any saved document or expected file that holds a paragraph spacing, a pattern fill
  or a numbered bullet. Files that build these values: slide `formats/pptx/src/{read,write}/dml.rs`,
  `read/chart.rs`, `engine/model/src/{style,defaults}.rs`, `cmd/{format,design,components,shape}.rs`,
  `support/text`; doc `formats/docx/src/read/dml.rs`, `engine/doc/src/drawing.rs`; sheet
  `formats/xlsx/src/{dml,drawing}.rs`.
- Theme colours (slide, doc, sheet): `ColorScheme`'s twelve members are `kdm::color::Color`.
  `scheme.get(slot)` gives `Option<&Color>` (`scheme.rgb(slot)` for the `Option<Rgb>` it gave
  before), `scheme.set(slot, Color::rgb(rgb))`, `ColorScheme { accent1: Color::rgb(..), .. }`, and
  `theme.colors.accent1 = theme.colors.accent2.clone()`. A system colour read from `a:sysClr` or
  `w:sysClr` is stored in its slot as `Color::system(name, last)` in place of a `SystemColor` in
  `theme.system_colors`, and the writer writes `a:sysClr` for a slot whose base is
  `ColorBase::System` (it then reads back as written; setting the slot to another colour writes
  that colour). Files to check: slide `formats/pptx/src/read/{theme,chart}.rs`,
  `formats/pptx/src/write/theme.rs`, `support/color/src/lib.rs` (`SchemeExt`, `scheme`,
  `map_scheme`, `resolve`), `engine/model/src/{lib,theme,resolve}.rs`, `render/render/src/chart.rs`,
  and the tests `formats/pptx/tests/roundtrip.rs`, `kdm/kdm-model/tests/kept_props.rs`,
  `bindings/headless/tests/independent{,_rests}_shapes.rs`; doc `formats/docx/src/{read,write}/mod.rs`
  (`theme.system_color(slot)` becomes a match on the slot's `ColorBase::System`),
  `engine/doc/src/{lib,color}.rs`; sheet `engine/model/src/style.rs` (its `theme.colors.set` and
  `get`). design and layout name other `colors` lists and need nothing.
- Line spacing "at least" (slide, sheet, doc): every `match` on `Spacing` gains
  `Spacing::AtLeast { value }`. Slide: the text layout (`support/text/src/lib.rs`, the line height is
  `max(natural, value)`), `cmd/format.rs` (the line spacing command takes `{"atLeast": n}` beside a
  number and `{"points": n}`, and lists the three forms when refused, `stored::SPACING_FORMS`), the
  pptx writer (`write/dml.rs`, through `drawingml::spacing_ooxml`) and reader (`read/dml.rs`,
  `drawingml::spacing_from_ooxml`). Sheet: `formats/xlsx/src/{dml,drawing}.rs` the same way. Doc
  has no `match` on the shared `Spacing`; its own paragraph line spacing (`LineSpacing` in
  `engine/doc/src/props.rs`) already has the three forms and lists them in its errors, and keeps
  them in `paragraph.lineSpacing` and in docx (`w:spacing@w:lineRule`).
- What each kit regenerates after these two changes: slide its stored-value tests and fixtures
  (`crates/kdm/kdm-model/tests/stored_values.rs`, `crates/engine/engine/tests/readouts_written_back.rs`),
  every saved document and expected file that holds a theme (the scheme colours become objects,
  `systemColors` goes), `docs/format.md` (`node <kition-sdk>/tools/format-page.mjs slide`), its
  vocabulary lock and command catalogue export (the line spacing command's parameters); doc
  `crates/engine/doc/tests/stored_values.rs` and saved documents and fixtures with a theme,
  `docs/format.md`, its lock and catalogue export; sheet its stored files with a chart theme override (`colorScheme`)
  or a theme, `docs/format.md`, lock and catalogue export. Kits without the Office drawing model
  (board, cad, design, film, html, layout, motion, note, pdf, photo, scene, table, vector) are not
  affected.
- Paragraph alignment (slide, doc, sheet): `Align::JustifyLow` → `Align::Justify` with
  `justify_by: Some(JustifyBy::Kashida)`; `Align::Distributed` → `Align::Justify` with
  `align_last: Some(AlignLast::Justify)` and `justify_by: Some(JustifyBy::Character)`; a `match` on
  `Align` gains `Align::Auto` (lay it out as `left`, or `right` when the paragraph is right to
  left). Slide: the pptx reader and writer (`formats/pptx/src/read/dml.rs` `"algn"`,
  `formats/pptx/src/write/dml.rs` `align_xml`) call `drawingml::paragraph_align_from_ooxml` /
  `paragraph_align_ooxml` (with the paragraph's `rtl`) and set or read all three members; the text
  layout (`support/text/src/lib.rs`: kashida, character spacing and the last line from
  `justify_by` and `align_last`; `render/render/src/warp_text/follow.rs`); `cmd/format.rs`
  (`format.align` and `format.paragraph` take `align` as one of the five words and `alignLast`,
  `justifyBy`, and refuse another word with `stored::ALIGN_WORDS`); `cmd/drawing.rs` (the
  description and its write-back carry `align`, `align_last` and `justify_by` unchanged; a
  `match` on `dm::Align` gains `Auto`, and a `model::Paragraph { align, runs }` literal gains the two
  members or `..Default::default()`); the tests that pin `JustifyLow` or
  `Distributed` (`formats/pptx/tests/roundtrip.rs`, `support/text/src/tests.rs`,
  `engine/engine/src/tests.rs`, `render/render/src/warp_text/follow/tests.rs`). Doc and sheet hold
  the shared `ParaProps` only in drawing text bodies: a `match` on `Align` or `dm::Align` there
  gains `Auto` (doc `engine/engine/src/cmd/drawing.rs` maps `dm::Align` to its own paragraph
  alignment; `auto` there is the paragraph direction's start), and their describe and insert
  paths keep `alignLast` and `justifyBy` as read. Doc's
  own paragraph alignment (`w:jc`, `kition_doc_doc::props::Align`) and sheet's cell alignment are
  their own types and do not change here.
- Gradient path (slide, doc, sheet): `GradientPath::Rect` → `GradientPath::Rectangle`; the codecs
  read `a:path@path` with `GradientPath::from_ooxml` and write `path.ooxml()` in place of `parse` and
  `name()` (slide `formats/pptx/src/{read,write}/dml.rs`, `render/render/src/paint/path_gradient.rs`
  tests; doc `formats/docx/src/{read,write}/dml.rs`; sheet `formats/xlsx/src/dml.rs`); a command or
  test that takes a gradient path (slide `cmd/shape.rs`, `formats/pptx/tests/roundtrip.rs`) takes
  `rectangle`.
- Date fields (slide, doc, sheet): `RunKind::Field { field }` → `RunKind::Field { field, format }`
  (`format: None` for every field but a date, and a pattern `match` takes `{ field, .. }`); a run that
  held `field: "datetime4"` holds `field: "datetime"` with `format: Some("MMMM d, yyyy")`, and
  `datetime1` is `datetime` without a format. Slide: the pptx reader (`formats/pptx/src/read/dml.rs`,
  `a:fld@type`) calls `drawingml::field_from_ooxml(type, run lang)` and the writer
  (`formats/pptx/src/write/dml.rs`) `drawingml::field_ooxml(field, format, run lang)`; the text layout
  formats a date field's value from its pattern and the run's language (`support/text/src/lib.rs`
  `field_in`, `support/text` `datetime`), the header and footer command (`cmd/design.rs`, `today()`,
  `is_date_field`) and `cmd/text.rs` (the field insert command takes `field: "datetime"` and
  `format`) write the new form, and the tests that pin `datetime1`/`datetime4`
  (`formats/pptx/tests/roundtrip.rs`, `engine/engine/src/tests.rs`, `render/render/src/tests.rs`)
  change with them. Doc: the shared run only in drawing text bodies (`a:fld` in docx drawings, if
  read) maps the same way; doc's own date fields (`w:fldSimple`, `DATE \@ "..."`) already hold a
  pattern and do not change here. Sheet: `formats/xlsx/src/dml.rs` (reader and writer) and
  `kdm/kdm-model/src/shapes.rs` the same way as slide.
- What each kit regenerates after these changes: slide its stored-value tests and fixtures
  (`crates/kdm/kdm-model/tests/stored_values.rs`, `crates/engine/engine/tests/readouts_written_back.rs`)
  and every saved document or expected file that holds a date field `datetimeN`, `"align": "justifyLow"`, `"distributed"` or a
  gradient `"path": "rect"`, `docs/format.md` (`node <kition-sdk>/tools/format-page.mjs slide`), its
  vocabulary lock and command catalogue export (`format.align` and `format.paragraph` parameters,
  the field insert command's `format`, then `packages/script/kits/slide.ts` in kition-sdk); doc and
  sheet their stored files and fixtures with a drawing's paragraph alignment, date field or
  rectangle gradient path, `docs/format.md`, lock and
  catalogue export. Other kits are not affected.
- `Target.object_id` is an `ObjectRef`: `Some(id.to_owned())` → `Some(id.into())` (an integer id
  as `Some(n.into())`), and `object_id.as_deref() == Some(x)` → `object_id == Some(x.into())` or
  `object_id.as_ref().and_then(ObjectRef::as_str)` (board `crates/engine/check`, note
  `crates/engine/check`).

## 0.1.2

- The kit registry (`@kition/sdk/script/kits/<kit>`) registers the schemas of the kit packages
  this release ships with: `@kition/<kit>@0.1.1` for fourteen kits, `@kition/layout@0.1.2` and
  `@kition/photo@0.1.2`.
- The shared Draw controls (`InkGroup`) put the tool in hand down when it is clicked again, and
  Select puts down a pen the engine has no tool for (`ink.select`) in a kit whose only engine
  tool is its select tool.

- Kit editors suggest an editable export name, accept named size presets, and submit the
  selected format's validated fields. The common editor smoke checks the name received by the host.

- Live exports can carry ordered row and column moves alongside their rebased changes. Hosts
  and grid editors share the half-open rectangle rule for moving leases and open edits.

- The default document and session Wasm macros now forward live exports and
  touched-object queries to the kit's replica. Thread lease helpers accept
  `{ permission: 'comment' }` for editors and people with comment access.

- The editor browser gate exercises guarded plans with the built SDK worker and
  Slide WASM. It can also verify the worker and engine in a packaged Slide editor.

- Hosts and kit editors share a 20-color collaborator palette. Presence
  carries text ranges, and leases carry the holder's color. A kit can draw
  remote carets, name flags, selections and held objects by supplying its
  canvas geometry to `CollaborationOverlay`. Parsers preserve the host's color
  data and consumers resolve a display color with `colourOf(principal, sent?)`.
- Replica kits can identify the objects touched by each ordered change batch while
  keeping the open document at its current version. In a read-only preview, the
  `history-authors` capability lets the host show and clear per-author outlines.

- Live co-editors can receive ordered changes while typing, submit the rebased local changes
  and undo or redo their own submissions. Undo of a register, map key or range mark restores
  the values the writer saw when editing, even after another editor overwrites them.
  The `live-editing` Kit UI capability exposes the
  session through the existing kit bindings. Editors can guard an object edit with
  `withObjectLease` and show who holds it.

## 0.1.1

- The kit registry matches the kits' 0.1.0 schemas. `@kition/sdk/script/kits/<kit>` registered
  older schemas than the kit packages `@kition/<kit>@0.1.0` (schema version 2 to 8 where the kits
  declare 1); each module now registers its package's `model/schema.json` and names that package
  on its third line, and `tools/check-kit-registry.mjs` (CI and the release) fails when they differ.
- `@kition/sdk/editor/styles.css`: the ribbon gallery's classes are `.kui-ribbon-gallery` and
  `.kui-ribbon-gallery-item` (were `.kui-gallery` and `.kui-gallery-item`, the class names of
  Tessera's Gallery, which they clipped to 60 px high and 92 px wide). A kit that undid those rules
  for Tessera's Gallery can drop its overrides.
- Kit editors have two display modes, Menus and Classic (`KitDisplayMode` is `'menus' |
  'classic'`); Single line (`line`) and Focus (`focus`, Cmd+\) are gone, with the Focus bar, its
  strings and styles. Without a choice of the person, the host or the kit the editor opens in
  Classic (a read-only document in Menus), and Classic that does not fit steps down to Menus. A
  stored, configured or declared `line` or `focus` is not a mode. `kit.json` `ui.display` is
  `menus` or `classic`. A frame without tabs shows no mode button. Removed from
  `@kition/sdk/editor`: `FrameChrome`, `EditorFrameProps.focusTool`, the `FocusTool` type,
  `LINE_MIN_WIDTH` (now `CLASSIC_MIN_WIDTH`), the `KitDisplay` type (use `DisplayMode`),
  `DisplayModeState`'s `focus`, `toggleFocus` and `exitFocus`, and the Single line row's `primary`
  lists and marks (`CommandTab`, `CommandGroupButtons`, `DrawingInsertGroup`, `ChartInsertMenu`,
  `RibbonMenu` with its `lineLabel`, `MenuTree`, `MenuAction`, `catalogTabs` options). Removed from
  the dev host: `@kition/sdk/dev-host/line-row` and `runModeSmoke`'s `line` option. The gateway's
  editor page shows Menus only below 480 px.

## 0.1.0

- The first public version of the Kition SDK: `kition` (`@kition/cli`), `@kition/sdk`, the Kit
  Process Protocol 1, the Kit UI protocol 1 and the kit index format 1.
