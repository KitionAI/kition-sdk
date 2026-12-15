#!/usr/bin/env node
// Writes the quality rules from templates/quality/ into one repository. Running it again
// changes nothing; when a template changes, running it again updates every generated part.
//
//   node tools/sync-quality.mjs <repo> [--verify] [--owner <@user-or-@org/team>] [--name <title>]
//        [--command <check command>]
//
// Every value comes from the data, by the repository's directory name (tools/quality-repositories.mjs
// reads it), so a repository in templates/quality/repositories.json needs no flag:
//   node ../kition-sdk/tools/sync-quality.mjs .
//
//   --verify   write nothing; exit 1 when a file is missing or differs from the templates, or a
//              file is left at an old location
//   --owner    overrides the CODEOWNERS owner of expected results and the rule files (default: the
//              table's owner)
//   --name     overrides the title of docs/quality.md (default: the product name, from
//              templates/community/repositories.json or the table; else the directory name)
//   --command  the local pre-finish check, for a repository not in the table (default
//              cargo xtask ci); a --command that disagrees with the table's check is refused
//
// The table also says where the repository's full checks run (fullChecks: the kit's CI run on
// GitHub, the repository's CI run, or the check itself, locally), whether it has a `cargo xtask`
// (xtask), and what its cases are (cases: the kit case format, cases that name existing tests, or
// none; layers: the layers it uses); the templates say so in their own sentences, so no sentence
// about the full checks names the pre-finish check, none names a `cargo xtask` command the
// repository lacks, and none describes a layer, an expected-results folder or a case field that
// the repository does not have.
//
// Warnings (never a failure, on every run): a line of docs/development.md or
// .github/CONTRIBUTING.md outside a generated block that contradicts the quality rules
// (CONTRADICTIONS: a kit's own text that still requires the full checks on this machine before a
// commit or the end of a task, forbids CI where the full checks run on GitHub, or advises git
// worktrees to parallel agents) is printed as "warning: <file>:<line>: ...", for a person or the
// next agent to fix by hand.
//
// What it writes, relative to <repo>:
//   docs/quality.md               the quality reference (a generated block)
//   .github/CODEOWNERS            owner lines for expected results and rule files (a block)
//   .claude/hooks/quality-gate.sh the Claude Code Stop hook (the whole file); in a kit's repository
//                                 it also runs tools/vocabulary.mjs --kits <kit> --check from
//                                 ../kition-sdk after the check (skipped without that checkout)
//   .claude/settings.json         the Stop hook entry, added once; other settings are kept
//
// A generated block sits between "kition-quality:begin" and "kition-quality:end" markers.
// Text outside the block is the repository's own and is never changed.
//
// Old locations (MOVED): a QUALITY.md or kit-waivers.yaml at the repository root is a finding.
// Old files (REMOVED): an AGENTS.md, .claude/CLAUDE.md or CLAUDE.md is a finding too; the rules
// live in docs/quality.md, docs/development.md and .github/CONTRIBUTING.md. The tool never moves
// or deletes a file: with one present it writes nothing, names the `git mv` or `git rm` to run,
// and exits 1 (with or without --verify).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { caseValues, fullCheckValues, qualityRepository, validCommand } from './quality-repositories.mjs'
import { fill } from './sync-community.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const templates = path.join(root, 'templates', 'quality')
const HOOK_COMMAND = '"$CLAUDE_PROJECT_DIR"/.claude/hooks/quality-gate.sh'
const KITS = JSON.parse(fs.readFileSync(path.join(root, 'published-kits.json'), 'utf8'))

/** Files that moved out of the repository root (the layout standard): old path, new path. */
const MOVED = [
  ['QUALITY.md', 'docs/quality.md'],
  ['kit-waivers.yaml', 'cases/waivers.yaml'],
]

/** Files that no repository keeps any more: the rules are in docs/ and .github/CONTRIBUTING.md. */
export const REMOVED = ['AGENTS.md', '.claude/CLAUDE.md', 'CLAUDE.md']

/** The repository's own files whose lines are checked against the quality rules. */
export const CHECKED = ['docs/development.md', '.github/CONTRIBUTING.md']

function usage(message) {
  if (message) console.error(`sync-quality: ${message}`)
  console.error('usage: sync-quality.mjs <repo> [--verify] [--owner <@owner>] [--name <title>] [--command <cmd>]')
  process.exit(2)
}

/** A command that runs the full checks of a kit, which its CI run runs. */
const FULL_COMMAND = /cargo xtask ci\b|cargo test --workspace\b/
/**
 * Words that require running a command on this machine, before a commit or before a task ends.
 * "Quality gates" alone is not one: a line may name its checks so and say they run in CI.
 */
const REQUIRES_LOCAL =
  /\bbefore (every|each|a|any|you|your) (commit|push)|\bbefore (committing|pushing|you (change|finish|end|stop|push|commit))\b|\bbefore (finishing|ending) (a|the|any) task\b|\bmust (pass|be run|run) (locally|on (this|your) machine)\b|\b(run|rerun) (it |them )?(locally|on (this|your) machine) before\b/i
/** Words that say the command runs in CI, not here. */
const IN_CI = /\bCI\b|\bon GitHub\b|\bGitHub Actions\b/
/** The sentences of a line: split after `.`, `;`, `!` or `?` followed by a space. */
const sentences = (line) => line.split(/(?<=[.;!?])\s+/)
/** A line that advises git worktrees (a separate one per agent, for parallel work), not one that forbids them. */
const WORKTREE_ADVICE = /\bworktrees?\b/i
const WORKTREE_FOR_AGENTS = /\b(parallel|separate|each|per|own|one)\b/i
const WORKTREE_FORBIDDEN = /\b(no|never|not|don't|do not|without|avoid)\b[^.;]*\bworktrees?\b/i

/**
 * Lines outside the generated blocks that contradict them, in one place. Each rule applies where
 * the repository's full checks run as `fullChecks` lists; `test(line, heading)` decides, where
 * `heading` is the heading right above the line's paragraph ("" when none).
 */
export const CONTRADICTIONS = [
  {
    // The full command in a sentence that requires it before a commit or task end (a line under
    // a heading that requires it counts too, unless the line says the command runs in CI).
    fullChecks: ['kit-ci'],
    test: (line, heading) =>
      sentences(line).some((sentence) => FULL_COMMAND.test(sentence) && REQUIRES_LOCAL.test(sentence)) ||
      (FULL_COMMAND.test(line) && REQUIRES_LOCAL.test(heading) && !IN_CI.test(line)),
    say: "asks for the full checks on this machine before a commit or a task; they run in the kit's CI run",
  },
  {
    fullChecks: ['kit-ci', 'ci'],
    test: (line) => /\b(no|never|do not|don't)\b[^.]*?\b(CI|GitHub Actions)\b/i.test(line),
    say: 'forbids CI; the full checks run on GitHub',
  },
  {
    fullChecks: ['kit-ci', 'ci', 'check'],
    test: (line) => WORKTREE_ADVICE.test(line) && WORKTREE_FOR_AGENTS.test(line) && !WORKTREE_FORBIDDEN.test(line),
    say: "advises git worktrees; agents commit on `main` in the repository's main checkout, one agent per repository at a time",
  },
]

/** Generated blocks blanked out (their lines kept, so line numbers stay true). */
const outsideBlocks = (text) => text.replace(new RegExp(BLOCK.source, 'gm'), (block) => block.replace(/[^\n]/g, ''))

/** "warning: <file>:<line>: ..." for each CONTRADICTIONS line of the CHECKED files. */
export function contradictions(repo, fullChecks) {
  const rules = CONTRADICTIONS.filter((rule) => rule.fullChecks.includes(fullChecks))
  const found = []
  for (const file of CHECKED) {
    const text = read(path.join(repo, file))
    if (text === null) continue
    const lines = outsideBlocks(text).split('\n')
    let heading = ''
    lines.forEach((line, index) => {
      for (const rule of rules) {
        if (rule.test(line, heading)) {
          found.push(`warning: ${file}:${index + 1}: ${rule.say}: ${line.trim()}`)
        }
      }
      if (line.trim()) heading = /^#{1,6} /.test(line) ? line : ''
    })
  }
  return found
}

function parseArgs(argv) {
  const options = { verify: false }
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--verify') options.verify = true
    else if (arg === '--owner' || arg === '--name' || arg === '--command') {
      const value = argv[++i]
      if (value === undefined) usage(`${arg} needs a value`)
      options[arg.slice(2)] = value
    } else if (arg.startsWith('--')) usage(`unknown option ${arg}`)
    else rest.push(arg)
  }
  if (rest.length !== 1) usage('give exactly one repository directory')
  options.repo = path.resolve(rest[0])
  if (!fs.existsSync(options.repo) || !fs.statSync(options.repo).isDirectory()) usage(`${rest[0]} is not a directory`)
  const dir = path.basename(options.repo)
  let data
  try {
    data = qualityRepository(dir)
  } catch (error) {
    usage(error.message)
  }
  if (data.listed && options.command !== undefined && options.command !== data.check) {
    usage(`templates/quality/repositories.json gives ${dir} the check ${data.check}; change it there, not with --command`)
  }
  options.owner ??= data.owner
  if (!/^@[A-Za-z0-9-]+(\/[A-Za-z0-9._-]+)?$/.test(options.owner)) usage('--owner must look like @user or @org/team')
  options.command ??= data.check
  if (!validCommand(options.command)) usage('--command must be one line without backticks')
  options.name ??= data.name ?? dir
  options.fullChecks = data.fullChecks
  options.xtask = data.xtask
  options.cases = data.cases
  options.layers = data.layers
  // A kit's repository (kition-<kit>, a kit of published-kits.json): its Stop hook also runs the
  // vocabulary check on the kit (tools/vocabulary.mjs --kits <kit> --check).
  const kit = dir.replace(/^kition-/, '')
  options.vocabularyKit = dir !== kit && KITS.includes(kit) ? kit : ''
  return options
}

/** Quotes a string for bash, single quotes and all. */
const shellQuote = (value) => `'${value.replaceAll("'", `'\\''`)}'`

/** Fills a template: {{name}} values, {{#flag}}…{{/flag}} and {{^flag}}…{{/flag}} sections (sync-community's syntax). */
const render = (file, values) => fill(fs.readFileSync(path.join(templates, file), 'utf8'), values, `templates/quality/${file}`)

/** Wraps generated text in markers; `comment` turns a marker line into a comment. */
function block(body, comment) {
  const begin = comment('kition-quality:begin (generated by kition-sdk tools/sync-quality.mjs; edit the template there)')
  const end = comment('kition-quality:end')
  return `${begin}\n${body.trimEnd()}\n${end}\n`
}
const markdownComment = (text) => `<!-- ${text} -->`
const hashComment = (text) => `# ${text}`

const BLOCK = /^[^\n]*kition-quality:begin[^\n]*\n[\s\S]*?^[^\n]*kition-quality:end[^\n]*\n?/m

/** Puts a generated block into existing text: replaces the old block, or puts it first. */
function placeBlock(existing, generated, { create }) {
  if (existing === null) return create(generated)
  if (BLOCK.test(existing)) return existing.replace(BLOCK, generated)
  return `${generated}\n${existing}`
}

/** Adds the Stop hook to Claude Code settings unless an entry already runs it. */
function mergeSettings(existing) {
  const hook = JSON.parse(fs.readFileSync(path.join(templates, 'claude', 'settings.json'), 'utf8'))
  if (existing === null) return `${JSON.stringify(hook, null, 2)}\n`
  let settings
  try {
    settings = JSON.parse(existing)
  } catch (error) {
    throw new Error(`.claude/settings.json is not valid JSON: ${error.message}`)
  }
  const stop = settings.hooks?.Stop ?? []
  const present = stop.some((entry) => (entry.hooks ?? []).some((h) => h.command === HOOK_COMMAND))
  if (present) return existing
  settings.hooks = { ...settings.hooks, Stop: [...stop, ...hook.hooks.Stop] }
  return `${JSON.stringify(settings, null, 2)}\n`
}

function read(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
}

/** True when something (a file, a folder, a link, even a broken one) is at `file`. */
function present(file) {
  try {
    fs.lstatSync(file)
    return true
  } catch {
    return false
  }
}

/** One line for each file left at an old location (MOVED) or no longer kept (REMOVED), saying what to run. */
function oldLocations(repo) {
  const moved = MOVED.filter(([from]) => present(path.join(repo, from))).map(([from, to]) =>
    present(path.join(repo, to))
      ? `old location: ${from} (${to} exists: keep the repository's own text in ${to}, then git rm ${from})`
      : `old location: ${from} (move it: mkdir -p ${path.posix.dirname(to)} && git mv ${from} ${to})`,
  )
  const removed = REMOVED.filter((file) => present(path.join(repo, file))).map(
    (file) => `old file: ${file} (git rm it; move its own rules to docs/ first)`,
  )
  return [...moved, ...removed]
}

function plan(options) {
  const values = {
    name: options.name,
    check: options.command,
    check_shell: shellQuote(options.command),
    owner: options.owner,
    xtask: options.xtask,
    vocabularyKit: options.vocabularyKit,
    ...fullCheckValues(options.fullChecks, options.command),
    ...caseValues(options.cases, options.layers),
  }
  const at = (relative) => path.join(options.repo, relative)
  const files = [
    {
      path: 'docs/quality.md',
      next: (old) => placeBlock(old, block(render('quality.md', values), markdownComment), { create: (b) => b }),
    },
    {
      path: '.github/CODEOWNERS',
      next: (old) => placeBlock(old, block(render('CODEOWNERS', values), hashComment), { create: (b) => b }),
    },
    { path: '.claude/hooks/quality-gate.sh', mode: 0o755, next: () => render('claude/quality-gate.sh', values) },
    { path: '.claude/settings.json', next: mergeSettings },
  ]
  return files.map((file) => {
    const full = at(file.path)
    const old = read(full)
    const next = file.next(old)
    const modeWrong = file.mode !== undefined && old !== null && (fs.statSync(full).mode & 0o777) !== file.mode
    return { ...file, full, old, next, changed: old !== next || modeWrong }
  })
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  let files
  try {
    files = plan(options)
  } catch (error) {
    console.error(`sync-quality: ${error.message}`)
    process.exit(2)
  }
  const moved = oldLocations(options.repo)
  for (const line of moved) console.log(line)
  if (moved.length > 0 && !options.verify) {
    console.log('sync-quality: wrote nothing; move the files above, then run it again')
    process.exit(1)
  }
  const changed = files.filter((file) => file.changed)
  for (const file of changed) {
    const verb = file.old === null ? 'create' : 'update'
    if (options.verify) {
      console.log(`${verb === 'create' ? 'missing' : 'differs'}: ${file.path}`)
      continue
    }
    fs.mkdirSync(path.dirname(file.full), { recursive: true })
    fs.writeFileSync(file.full, file.next)
    if (file.mode !== undefined) fs.chmodSync(file.full, file.mode)
    console.log(`${verb}: ${file.path}`)
  }
  // After the writes, so that the line numbers are those of the files as they are now.
  for (const line of contradictions(options.repo, options.fullChecks)) console.log(line)
  if (changed.length === 0 && moved.length === 0) console.log('sync-quality: up to date')
  process.exit(options.verify && changed.length + moved.length > 0 ? 1 : 0)
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main()
