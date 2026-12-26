#!/usr/bin/env node
// Checks that every case step names something that exists, without running anything: a case whose
// step names a missing test passes without testing what it says.
//
//   node tools/check-steps.mjs [--repo <dir>] [--json]
//
// A repository runs it from its root: `node ../kition-sdk/tools/check-steps.mjs` (or with
// `--repo <dir>` from anywhere). It reads features.yaml and cases/**/case.yaml, the repository's
// files (`git ls-files`: tracked, and untracked ones git does not ignore; the folder's files when it
// is not a git checkout; GIT names the git executable), the Cargo manifests and the Rust,
// JavaScript and package.json files the steps name.
//
// What it checks (a reference that does not resolve is a finding):
//   features.yaml   every `cases` entry is a case (cases/<id>/case.yaml); every `paths` glob
//                   matches a file (`**` crosses folders)
//   case.yaml       `id` is the case's path under cases/; `feature` is in features.yaml; a `gate`
//                   or `unit` case has a step that runs a test
//   cargo-test      { package, test?, filter? }: the package is in the workspace (not under target/,
//                   vendor/ or node_modules/); the test target is tests/<test>.rs, tests/<test>/main.rs
//                   or a [[test]] path that is a file; the filter is a substring of a test's full path, collected
//                   through `mod x;`, #[path], include! and test-making macros (#[test],
//                   #[tokio::test], #[rstest], #[test_case], #[wasm_bindgen_test]); without a test
//                   target, of a unit test under src/ or a test of any integration target. A filter
//                   that matches only #[ignore] tests is a finding, and so is the string form
//                   `cargo-test: <name>` (the step needs a package).
//   exec            `cargo test` (as cargo-test, with -p, --test, --lib and the filters before and
//                   after `--`); `pnpm [--dir D] [run] <script>` (a script of D/package.json);
//                   `pnpm exec`/`npx` vitest, playwright, node or tsc; `node <file> [browsers]
//                   <segments> [N]` (each segment is named in the file or a file it imports: a
//                   quoted key, `async name() {`, `name: async`, `scenario('name'`); `node --test`,
//                   `vitest run` and `playwright test` files and their -t/-g/--test-name-pattern;
//                   `sh -c "cd X && a && b"`, each command from X.
//   flow            { spec, scenario }: the spec file exists and names the scenario.
// Warnings (never a finding): a web/tests/*.mjs file that no package.json script, no case step and
// no other test file runs or imports. A file that runs also runs those it names in quotes (a kit's
// web/tests/ci.mjs starts one harness of its table).
//
// A repository without a feature catalogue passes: one with neither features.yaml nor cases/, or one
// whose entry in templates/quality/repositories.json says `cases: none` (then a features.yaml or
// cases/ that it still has is a finding). It prints "no catalogue".
//
// Output: one line per finding ("<file>: <message>"), the warnings, then "resolved N, not resolved M".
// --json prints { catalogue, resolved, notResolved, findings: [{ file, message }], warnings } instead.
// Exit codes: 0 every reference resolves (or no catalogue), 1 findings, 2 usage errors or a cases/
// folder without features.yaml.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'
import { qualityRepository } from './quality-repositories.mjs'

const BROWSERS = /^(all|chromium|webkit|firefox)(,(chromium|webkit|firefox))*$/
/** Commands that run tests or checks: a gate case needs one of them. */
const TEST_STEPS = new Set(['cargo-test', 'flow'])

function usage(message) {
  if (message) console.error(`check-steps: ${message}`)
  console.error('usage: check-steps.mjs [--repo <dir>] [--json]')
  process.exit(2)
}

// ---------------------------------------------------------------------------------------------
// Files

/** The repository's files as git lists them, without the ignored ones; null without git. */
function gitFiles(repo) {
  const git = spawnSync(process.env.GIT ?? 'git', ['-C', repo, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8',
    maxBuffer: 1 << 30,
  })
  return git.status === 0 && git.stdout ? git.stdout.split('\0').filter(Boolean) : null
}

/** The repository's files: git's, else every file but build output. */
export function listFiles(repo) {
  const listed = gitFiles(repo)
  if (listed) return listed
  const skip = new Set(['.git', 'node_modules', 'target', 'dist'])
  const out = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(repo, dir), { withFileTypes: true })) {
      if (skip.has(entry.name)) continue
      const rel = dir ? `${dir}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(rel)
      else out.push(rel)
    }
  }
  walk('')
  return out
}

/** A glob as a regular expression: `**` crosses folders, `*` and `?` do not, `{a,b}` is either. */
export function globToRegExp(glob) {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      i++
      if (glob[i + 1] === '/') {
        i++
        re += '(?:.*/)?'
      } else re += '.*'
    } else if (c === '*') re += '[^/]*'
    else if (c === '?') re += '[^/]'
    else if (c === '{') {
      const end = glob.indexOf('}', i)
      re += `(?:${glob
        .slice(i + 1, end)
        .split(',')
        .map((part) => part.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'))
        .join('|')})`
      i = end
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`)
}

class Repo {
  constructor(dir) {
    this.dir = dir
    const listed = gitFiles(dir)
    // With git's list a file that git ignores resolves nothing: a clean checkout does not have it.
    this.listed = listed !== null
    this.files = listed ?? listFiles(dir)
    this.fileSet = new Set(this.files)
    this.texts = new Map()
  }

  /** A path relative to the repository, normalised; null when it leaves the repository. */
  rel(...parts) {
    const joined = path.posix.normalize(path.posix.join(...parts.filter(Boolean)))
    return joined.startsWith('..') ? null : joined.replace(/^\.\//, '').replace(/\/$/, '')
  }

  exists(rel) {
    if (rel === null) return false
    if (rel === '' || rel === '.') return true
    if (this.fileSet.has(rel)) return true
    const prefix = `${rel}/`
    if (this.files.some((file) => file.startsWith(prefix))) return true
    return !this.listed && fs.existsSync(path.join(this.dir, rel))
  }

  isFile(rel) {
    if (rel === null) return false
    if (this.fileSet.has(rel)) return true
    if (this.listed) return false
    try {
      return fs.statSync(path.join(this.dir, rel)).isFile()
    } catch {
      return false
    }
  }

  /** A file's text; null when the repository does not have it (see `listed`) or it cannot be read. */
  text(rel) {
    if (!this.texts.has(rel)) {
      let text = null
      try {
        if (this.isFile(rel)) text = fs.readFileSync(path.join(this.dir, rel), 'utf8')
      } catch {
        text = null
      }
      this.texts.set(rel, text)
    }
    return this.texts.get(rel)
  }

  /** Whether a glob (or a plain path, a file or a folder) matches a file. */
  matches(glob) {
    if (!/[*?{]/.test(glob)) return this.exists(this.rel(glob))
    const re = globToRegExp(glob.replace(/^\.\//, ''))
    return this.files.some((file) => re.test(file))
  }

  json(rel) {
    const text = this.text(rel)
    if (text === null) return null
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Rust

/**
 * The source with comments blanked and the braces, brackets and semicolons inside string and
 * character literals replaced by spaces; line breaks stay, so line numbers and string contents
 * (paths of #[path], names in #[test_case]) are kept.
 */
export function cleanRust(text) {
  const out = []
  const n = text.length
  let i = 0
  const neutral = (c) => (c === '{' || c === '}' || c === ';' || c === '(' || c === ')' ? ' ' : c)
  while (i < n) {
    const c = text[i]
    const next = text[i + 1]
    if (c === '/' && next === '/') {
      while (i < n && text[i] !== '\n') i++
      continue
    }
    if (c === '/' && next === '*') {
      let depth = 1
      i += 2
      while (i < n && depth > 0) {
        if (text[i] === '/' && text[i + 1] === '*') {
          depth++
          i += 2
        } else if (text[i] === '*' && text[i + 1] === '/') {
          depth--
          i += 2
        } else {
          if (text[i] === '\n') out.push('\n')
          i++
        }
      }
      continue
    }
    const raw = /^b?r(#*)"/.exec(text.slice(i, i + 40))
    if (raw && (i === 0 || !/[A-Za-z0-9_]/.test(text[i - 1]))) {
      const close = `"${raw[1]}`
      const start = i + raw[0].length
      const end = text.indexOf(close, start)
      const stop = end < 0 ? n : end
      out.push(raw[0])
      for (let j = start; j < stop; j++) out.push(neutral(text[j]))
      out.push(close)
      i = stop + close.length
      continue
    }
    if (c === '"') {
      out.push('"')
      i++
      while (i < n && text[i] !== '"') {
        if (text[i] === '\\') {
          out.push(' ', text[i + 1] === '\n' ? '\n' : ' ')
          i += 2
          continue
        }
        out.push(neutral(text[i]))
        i++
      }
      out.push('"')
      i++
      continue
    }
    if (c === "'") {
      if (next === '\\') {
        const end = text.indexOf("'", i + 2)
        if (end > 0 && end - i < 12) {
          out.push("' '")
          i = end + 1
          continue
        }
      } else if (text[i + 2] === "'" && next !== undefined) {
        out.push("' '")
        i += 3
        continue
      }
    }
    out.push(c)
    i++
  }
  return out.join('')
}

const TEST_ATTR = /#\[\s*(?:(?:tokio|async_std|actix_rt|actix_web|futures_test|wasm_bindgen_test)::test|test|rstest|test_case|test_log::test|wasm_bindgen_test|quickcheck|proptest)\b/
const CASE_ATTR = /#\[\s*(?:rstest|test_case|case)\b/
const IGNORE_ATTR = /#\[\s*ignore\b/
const FN = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+([A-Za-z0-9_]+)/
const MOD_OPEN = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z0-9_]+)\s*\{/
const MOD_DECL = /^\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z0-9_]+)\s*;/
const PATH_ATTR = /#\[\s*path\s*=\s*"([^"]+)"\s*\]/
const INCLUDE = /\binclude!\s*\(\s*"([^"]+)"\s*\)/
const MACRO_DEF = /macro_rules!\s*([A-Za-z0-9_]+)/g

/**
 * The tests a crate's files define: `tests` (full paths) and `ignored` (the ones with #[ignore]),
 * and `prefixes` (paths of #[rstest]/#[test_case] functions, whose cases are below them).
 */
class RustTests {
  constructor(repo) {
    this.repo = repo
    this.cleaned = new Map()
    this.cache = new Map()
  }

  clean(rel) {
    if (!this.cleaned.has(rel)) {
      const text = this.repo.text(rel)
      this.cleaned.set(rel, text === null ? null : cleanRust(text))
    }
    return this.cleaned.get(rel)
  }

  /** Names of the macros in `files` whose body makes a test function. */
  testMacros(files) {
    const names = new Set()
    for (const rel of files) {
      const text = this.clean(rel)
      if (!text || !text.includes('macro_rules!')) continue
      for (const match of text.matchAll(MACRO_DEF)) {
        const body = text.slice(match.index, match.index + 4000)
        if (TEST_ATTR.test(body)) names.add(match[1])
      }
    }
    return names
  }

  /** Adds the tests of `rel` (and the module files it declares) to `into`, under `prefix`. */
  collect(rel, prefix, into, seen) {
    if (rel === null || seen.has(rel)) return
    const text = this.clean(rel)
    if (text === null) return
    seen.add(rel)
    const base = path.posix.dirname(rel)
    const stem = path.posix.basename(rel, '.rs')
    const sub = ['main', 'lib', 'mod'].includes(stem) ? base : `${base}/${stem}`
    const lines = text.split('\n')
    const stack = []
    let depth = 0
    let pendingTest = false
    let pendingCase = false
    let pendingIgnore = false
    let pathAttr = null
    for (const line of lines) {
      const here = [...prefix, ...stack.map((entry) => entry.name)]
      // A test made by a macro: `name!(ident, ...)` or `name! { ident ... }`.
      const call = /^\s*([A-Za-z0-9_]+)!\s*[({[]\s*([A-Za-z0-9_]+)/.exec(line)
      if (call && into.macros.has(call[1])) {
        into.tests.push([...here, call[2]].join('::'))
      }
      if (TEST_ATTR.test(line)) pendingTest = true
      if (CASE_ATTR.test(line)) pendingCase = true
      if (IGNORE_ATTR.test(line)) pendingIgnore = true
      const pathMatch = PATH_ATTR.exec(line)
      if (pathMatch) pathAttr = pathMatch[1]
      const include = INCLUDE.exec(line)
      if (include) this.collect(this.repo.rel(base, include[1]), here, into, seen)
      const decl = MOD_DECL.exec(line)
      if (decl) {
        const name = decl[1]
        const dir = [sub, ...stack.map((entry) => entry.name)].join('/')
        const candidates = pathAttr ? [this.repo.rel(stack.length ? dir : base, pathAttr)] : [`${dir}/${name}.rs`, `${dir}/${name}/mod.rs`]
        for (const candidate of candidates) if (this.repo.isFile(candidate)) this.collect(candidate, [...here, name], into, seen)
        pathAttr = null
      }
      const open = MOD_OPEN.exec(line)
      if (open) {
        stack.push({ name: open[1], depth })
        pathAttr = null
      }
      const fn = FN.exec(line)
      if (fn) {
        if (pendingTest || pendingCase) {
          const full = [...here, fn[1]].join('::')
          into.tests.push(full)
          if (pendingIgnore) into.ignored.add(full)
          if (pendingCase) into.prefixes.push(`${full}::`)
        }
        pendingTest = pendingCase = pendingIgnore = false
        pathAttr = null
      } else if (/^\s*(?:pub\s+)?(?:struct|enum|impl|const|static|use|type|trait)\b/.test(line)) {
        pendingTest = pendingCase = pendingIgnore = false
      }
      for (const char of line) {
        if (char === '{') depth++
        else if (char === '}') {
          depth--
          while (stack.length && depth <= stack.at(-1).depth) stack.pop()
        }
      }
    }
  }

  /** The tests of the given root files (each with its module prefix). */
  of(key, roots, crateFiles) {
    if (this.cache.has(key)) return this.cache.get(key)
    const into = { tests: [], ignored: new Set(), prefixes: [], macros: this.testMacros(crateFiles) }
    const seen = new Set()
    for (const [rel, prefix] of roots) this.collect(rel, prefix, into, seen)
    this.cache.set(key, into)
    return into
  }
}

/** The workspace's packages: name -> { dir, toml, targets: test name -> file }. */
function cargoPackages(repo) {
  const packages = new Map()
  for (const file of repo.files) {
    if (!file.endsWith('Cargo.toml')) continue
    if (/(^|\/)(target|vendor|node_modules)\//.test(file)) continue
    const toml = repo.text(file)
    if (!toml) continue
    const name = /^\[package\][^[]*?^name\s*=\s*"([^"]+)"/ms.exec(toml)?.[1]
    if (!name) continue
    const dir = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file)
    const inDir = (rel) => (dir ? `${dir}/${rel}` : rel)
    const targets = new Map()
    const testsPrefix = `${inDir('tests')}/`
    for (const candidate of repo.files) {
      if (!candidate.startsWith(testsPrefix)) continue
      const rest = candidate.slice(testsPrefix.length)
      const flat = /^([^/]+)\.rs$/.exec(rest)
      if (flat) targets.set(flat[1], candidate)
      const nested = /^([^/]+)\/main\.rs$/.exec(rest)
      if (nested) targets.set(nested[1], candidate)
    }
    for (const block of toml.matchAll(/^\[\[test\]\]([\s\S]*?)(?=^\[|(?![\s\S]))/gm)) {
      const testName = /name\s*=\s*"([^"]+)"/.exec(block[1])?.[1]
      const testPath = /path\s*=\s*"([^"]+)"/.exec(block[1])?.[1]
      if (!testName) continue
      // A declared target counts when its file is there; without a path cargo looks in the two usual places.
      const places = testPath ? [repo.rel(dir, testPath)] : [inDir(`tests/${testName}.rs`), inDir(`tests/${testName}/main.rs`)]
      const place = places.find((candidate) => repo.isFile(candidate))
      if (place) targets.set(testName, place)
      else targets.delete(testName)
    }
    const srcPrefix = `${inDir('src')}/`
    const src = repo.files.filter((candidate) => candidate.startsWith(srcPrefix) && candidate.endsWith('.rs'))
    packages.set(name, { name, dir, toml, targets, src, crateFiles: repo.files.filter((f) => f.endsWith('.rs') && (dir === '' ? !/^(target|vendor)\//.test(f) : f.startsWith(`${dir}/`))) })
  }
  return packages
}

/** The roots whose tests a `cargo test` run selects. */
function testRoots(pkg, { test, lib }) {
  if (test) return [[pkg.targets.get(test), []]]
  const roots = []
  const inDir = (rel) => (pkg.dir ? `${pkg.dir}/${rel}` : rel)
  for (const root of ['src/lib.rs', 'src/main.rs']) roots.push([inDir(root), []])
  // Unit tests in files no root reaches (a module named by a macro or a cfg'd path).
  for (const file of pkg.src) {
    const rel = file.slice(inDir('src/').length, -3).split('/')
    if (rel.at(-1) === 'mod') rel.pop()
    if (rel[0] === 'bin') roots.push([file, []])
    else if (!(rel.length === 1 && ['lib', 'main'].includes(rel[0]))) roots.push([file, rel])
  }
  if (!lib) for (const file of pkg.targets.values()) roots.push([file, []])
  return roots
}

// ---------------------------------------------------------------------------------------------
// JavaScript

/** The string literals of a piece of JavaScript source. */
function literals(text) {
  const out = []
  for (const match of text.matchAll(/'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`((?:\\.|[^`\\])*)`/g)) {
    out.push((match[1] ?? match[2] ?? match[3]).replace(/\\(.)/g, '$1'))
  }
  return out
}

/** The test titles of a test file: the literals given to describe/it/test/suite, alone and nested. */
function titles(text) {
  const out = []
  for (const match of text.matchAll(/\b(?:describe|it|test|suite|bench)(?:\.\w+)*\s*\(\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`)/g)) {
    out.push((match[1] ?? match[2] ?? match[3]).replace(/\\(.)/g, '$1'))
  }
  return out
}

/** A test name pattern (a regular expression, as vitest, node --test and playwright read it) matches a title. */
function patternMatches(pattern, texts) {
  let re
  try {
    re = new RegExp(pattern)
  } catch {
    re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  }
  const names = texts.flatMap((text) => {
    const all = titles(text)
    // Nested titles, as runners join them: "describe test" (vitest, node) and "describe › test".
    const joined = []
    for (const a of all) for (const b of all) if (a !== b) joined.push(`${a} ${b}`, `${a} > ${b}`, `${a} › ${b}`)
    // Playwright's --grep reads the tags too: `{ tag: ['@a', `@kit-${id}`] }`.
    const tags = [...text.matchAll(/\btag:\s*(\[[^\]]*\]|'[^']*'|"[^"]*"|`[^`]*`)/g)].flatMap((match) => literals(match[1]))
    return [...all, ...joined, ...tags]
  })
  // A title written as a template literal (`${id}: ...`, a tag `@kit-${id}`) stands for every
  // value: the pattern matches when the title's fixed parts can make it.
  const template = (name) => new RegExp(name.split(/\$\{[^}]*\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*'))
  return names.some((name) => re.test(name) || (name.includes('${') && template(name).test(pattern)))
}

/** The relative imports of a JavaScript file, resolved (to follow segments into helpers). */
function imports(repo, rel) {
  const text = repo.text(rel) ?? ''
  const out = []
  for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const target = repo.rel(path.posix.dirname(rel), match[1])
    if (target && repo.isFile(target)) out.push(target)
  }
  return out
}

/** The file and every file it imports, transitively, within the repository. */
function withImports(repo, rel) {
  const seen = new Set()
  const queue = [rel]
  while (queue.length) {
    const next = queue.pop()
    if (seen.has(next)) continue
    seen.add(next)
    queue.push(...imports(repo, next))
  }
  return [...seen]
}

/** Whether a segment (a part a hand-written test script runs by name) is named in `text`. */
function namesSegment(text, segment) {
  const escaped = segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    text.includes(`'${segment}'`) ||
    text.includes(`"${segment}"`) ||
    text.includes(`\`${segment}\``) ||
    new RegExp(`(^|[\\s,{])${escaped}\\s*:`, 'm').test(text) ||
    new RegExp(`(^|\\s)(async\\s+)?${escaped}\\s*\\(`, 'm').test(text)
  )
}

/** Splits a shell command line into words (quotes kept together, without the quotes). */
export function shellWords(line) {
  const words = []
  let word = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === "'" || c === '"') {
      const end = line.indexOf(c, i + 1)
      word = (word ?? '') + line.slice(i + 1, end < 0 ? undefined : end)
      i = end < 0 ? line.length : end
    } else if (/\s/.test(c)) {
      if (word !== null) words.push(word)
      word = null
    } else word = (word ?? '') + c
  }
  if (word !== null) words.push(word)
  return words
}

/** The tests a `cargo test -p <name> [--test <test>] [--lib]` run selects in `dir`: { tests, ignored, prefixes }. */
export function rustTests(dir, name, { test = null, lib = false } = {}) {
  const repo = new Repo(dir)
  const pkg = cargoPackages(repo).get(name)
  if (!pkg) return null
  return new RustTests(repo).of('', testRoots(pkg, { test, lib }), pkg.crateFiles)
}

// ---------------------------------------------------------------------------------------------
// The checker

/** What templates/quality/repositories.json says the repository's cases are (by its directory name); null when it does not list it. */
function casesOf(dir) {
  try {
    const entry = qualityRepository(path.basename(path.resolve(dir)))
    return entry.listed ? entry.cases : null
  } catch {
    return null
  }
}

/**
 * Checks the repository in `dir`. `cases` is what its cases are ("kit", "tests" or "none"; default:
 * the quality table's entry for the directory name). Without a catalogue the result has
 * `catalogue: false` and nothing to resolve.
 */
export function checkSteps(dir, { cases = casesOf(dir) } = {}) {
  const repo = new Repo(dir)
  const findings = []
  const warnings = []
  let resolved = 0
  const ok = () => resolved++
  const bad = (file, message) => findings.push({ file, message })

  const featuresText = repo.text('features.yaml')
  const hasCases = repo.files.some((file) => file.startsWith('cases/'))
  if (cases === 'none') {
    if (featuresText !== null) bad('features.yaml', 'the quality table says cases: none, but the repository has features.yaml')
    if (hasCases) bad('cases', 'the quality table says cases: none, but the repository has cases/')
    return { catalogue: false, resolved, notResolved: findings.length, findings, warnings }
  }
  if (featuresText === null) {
    if (hasCases) throw new Error('cases/ without features.yaml')
    return { catalogue: false, resolved, notResolved: 0, findings, warnings }
  }
  const catalogue = YAML.parse(featuresText) ?? {}
  const features = catalogue.features ?? []
  const ids = new Set(features.map((feature) => feature.id))
  for (const feature of features) {
    for (const glob of feature.paths ?? []) {
      if (repo.matches(String(glob))) ok()
      else bad('features.yaml', `feature ${feature.id}: path ${glob} matches no file`)
    }
    for (const id of feature.cases ?? []) {
      if (repo.isFile(`cases/${id}/case.yaml`)) ok()
      else bad('features.yaml', `feature ${feature.id}: case ${id} has no cases/${id}/case.yaml`)
    }
  }

  const packages = cargoPackages(repo)
  const rust = new RustTests(repo)
  const scriptsOf = (folder) => repo.json(repo.rel(folder, 'package.json') ?? 'package.json')?.scripts ?? null
  /** Files named by steps (relative to the repository), for the web/tests warning. */
  const stepFiles = new Set()

  /** Checks a `cargo test` selection; returns true when it resolves. */
  function cargoTest(file, { packages: names, test, lib, filters, exact, ignoredToo, all }) {
    const selected = all && !names.length ? [...packages.values()] : []
    for (const name of names) {
      const pkg = packages.get(name)
      if (!pkg) {
        bad(file, `cargo test: package ${name} is not in the workspace`)
        return false
      }
      selected.push(pkg)
    }
    if (test) {
      const owners = selected.filter((pkg) => pkg.targets.has(test))
      if (!owners.length) {
        bad(file, `cargo test: no test target ${test} in ${names.join(', ') || 'the workspace'} (tests/${test}.rs, tests/${test}/main.rs or a [[test]])`)
        return false
      }
      selected.splice(0, selected.length, ...owners)
    }
    if (!filters.length) return true
    const found = selected.map((pkg) => rust.of(`${pkg.name}|${test ?? ''}|${lib ? 'lib' : ''}`, testRoots(pkg, { test, lib }), pkg.crateFiles))
    for (const filter of filters) {
      const match = (name) => (exact ? name === filter : name.includes(filter))
      const hits = found.flatMap((into) => into.tests.filter(match))
      const caseHit = found.some((into) => into.prefixes.some((prefix) => filter.startsWith(prefix)))
      if (!hits.length && !caseHit) {
        bad(file, `cargo test: filter ${JSON.stringify(filter)} matches no test in ${selected.map((pkg) => pkg.name).join(', ')}${test ? ` --test ${test}` : ''}${lib ? ' --lib' : ''}`)
        return false
      }
      if (hits.length && !caseHit && !ignoredToo && hits.every((name) => found.some((into) => into.ignored.has(name)))) {
        bad(file, `cargo test: filter ${JSON.stringify(filter)} matches only #[ignore] tests in ${selected.map((pkg) => pkg.name).join(', ')}, which a plain run skips`)
        return false
      }
    }
    return true
  }

  /** Parses `cargo test ...` words (after `cargo test`). */
  function parseCargoTest(words) {
    const sel = { packages: [], test: null, lib: false, filters: [], exact: false, ignoredToo: false, all: false }
    const libtest = words.indexOf('--')
    const own = libtest < 0 ? words : words.slice(0, libtest)
    const after = libtest < 0 ? [] : words.slice(libtest + 1)
    const valued = new Set(['--features', '-F', '--target', '--target-dir', '--manifest-path', '--profile', '-j', '--jobs', '--color', '--message-format', '--bench', '--example', '--bin', '--exclude', '--config'])
    for (let i = 0; i < own.length; i++) {
      const word = own[i]
      if (word === '-p' || word === '--package') sel.packages.push(own[++i])
      else if (word.startsWith('--package=')) sel.packages.push(word.slice(10))
      else if (word === '--test') sel.test = own[++i]
      else if (word.startsWith('--test=')) sel.test = word.slice(7)
      else if (word === '--lib') sel.lib = true
      else if (word === '--workspace' || word === '--all') sel.all = true
      else if (valued.has(word)) i++
      else if (word.startsWith('-')) continue
      else sel.filters.push(word)
    }
    for (let i = 0; i < after.length; i++) {
      const word = after[i]
      if (word === '--exact') sel.exact = true
      else if (word === '--ignored' || word === '--include-ignored') sel.ignoredToo = true
      else if (['--skip', '--test-threads', '--format', '--logfile', '--color', '-Z', '--shuffle-seed', '--report-time'].includes(word)) i++
      else if (word.startsWith('-')) continue
      else sel.filters.push(word)
    }
    if (!sel.packages.length) sel.all = true
    return sel
  }

  /** Checks one command (words) run from `cwd`; returns { ok, runs } (runs: it runs a test or a check). */
  function command(file, words, cwd) {
    if (!words.length) return { ok: true, runs: false }
    const [head, ...rest] = words
    if (head === 'cargo') {
      const sub = rest.find((word) => !word.startsWith('+') && !word.startsWith('-'))
      const args = rest.slice(rest.indexOf(sub) + 1)
      if (sub === 'test' || sub === 'nextest') {
        const words2 = sub === 'nextest' ? args.slice(args[0] === 'run' ? 1 : 0) : args
        return { ok: cargoTest(file, parseCargoTest(words2)), runs: true }
      }
      if (['build', 'check', 'clippy', 'run', 'bench', 'doc', 'xtask', 'fmt', 'deny'].includes(sub)) {
        for (let i = 0; i < args.length; i++) {
          if ((args[i] === '-p' || args[i] === '--package') && !packages.has(args[i + 1])) {
            bad(file, `cargo ${sub}: package ${args[i + 1]} is not in the workspace`)
            return { ok: false, runs: true }
          }
        }
        return { ok: true, runs: sub !== 'build' }
      }
      return { ok: true, runs: true }
    }
    if (head === 'pnpm' || head === 'npm' || head === 'yarn') {
      let folder = cwd
      let i = 0
      while (i < rest.length && rest[i].startsWith('-')) {
        if (rest[i] === '--dir' || rest[i] === '-C' || rest[i] === '--prefix' || rest[i] === '--filter') {
          if (rest[i] !== '--filter') folder = repo.rel(cwd, rest[i + 1])
          i += 2
        } else i++
      }
      const sub = rest[i]
      if (sub === 'exec' || sub === 'dlx' || (head === 'npm' && sub === 'x')) return command(file, rest.slice(i + 1), folder)
      if (sub === 'install' || sub === 'i' || sub === 'ci' || sub === 'build' && !scriptsOf(folder)?.build) return { ok: true, runs: false }
      const script = sub === 'run' || sub === 'run-script' ? rest[i + 1] : sub
      if (!script) return { ok: true, runs: false }
      const scripts = scriptsOf(folder)
      if (!scripts || !Object.hasOwn(scripts, script)) {
        // pnpm runs a binary of node_modules/.bin when no script has the name.
        if (head === 'pnpm' && sub !== 'run' && ['vitest', 'playwright', 'tsc', 'node', 'eslint'].includes(script)) return command(file, rest.slice(i), folder)
        bad(file, `${head} ${script}: no script ${script} in ${repo.rel(folder, 'package.json')}`)
        return { ok: false, runs: true }
      }
      // A script is itself a command line; check the files it names, from its folder.
      const line = scripts[script]
      for (const part of line.split(/&&|\|\||;/)) {
        const inner = shellWords(part.trim())
        if (inner[0] === 'node' && inner[1] && !inner[1].startsWith('-') && /\.(m?[jt]sx?|cjs)$/.test(inner[1])) stepFiles.add(repo.rel(folder, inner[1]))
      }
      return { ok: true, runs: true }
    }
    if (head === 'npx') return command(file, rest[0] === '--yes' || rest[0] === '-y' ? rest.slice(1) : rest, cwd)
    if (head === 'node') return node(file, rest, cwd)
    if (head === 'vitest') return vitest(file, rest, cwd)
    if (head === 'playwright') return playwright(file, rest, cwd)
    if (head === 'tsc') {
      const project = rest[rest.indexOf('-p') + 1] ?? rest[rest.indexOf('--project') + 1]
      if ((rest.includes('-p') || rest.includes('--project')) && !repo.exists(repo.rel(cwd, project))) {
        bad(file, `tsc: project ${project} does not exist`)
        return { ok: false, runs: true }
      }
      return { ok: true, runs: true }
    }
    if (head === 'sh' || head === 'bash') {
      const script = rest[rest.indexOf('-c') + 1]
      if (rest.includes('-c') && script !== undefined) return shell(file, script, cwd)
      const target = rest.find((word) => !word.startsWith('-'))
      if (target && !repo.isFile(repo.rel(cwd, target))) {
        bad(file, `${head}: script ${target} does not exist`)
        return { ok: false, runs: true }
      }
      return { ok: true, runs: true }
    }
    if (/\.(sh|py|mjs|js)$/.test(head) || head.includes('/')) {
      if (!repo.isFile(repo.rel(cwd, head))) {
        bad(file, `exec: ${head} does not exist`)
        return { ok: false, runs: true }
      }
      return { ok: true, runs: true }
    }
    if (head === 'cd') return { ok: true, runs: false }
    // Another tool (a repository's own executable, python, ...): nothing to look up statically.
    return { ok: true, runs: true }
  }

  /** `sh -c "cd X && a && b"`: each command from the folder the cd's leave. */
  function shell(file, script, cwd) {
    let folder = cwd
    let all = true
    let runs = false
    for (const part of script.split(/&&|\|\||;/)) {
      const words = shellWords(part.trim())
      if (words[0] === 'cd') {
        folder = repo.rel(folder, words[1] ?? '.')
        continue
      }
      while (words.length && /^[A-Z_][A-Z0-9_]*=/.test(words[0])) words.shift()
      const result = command(file, words, folder)
      all &&= result.ok
      runs ||= result.runs
    }
    return { ok: all, runs }
  }

  function node(file, words, cwd) {
    if (words[0] === '-e' || words[0] === '--eval' || words[0] === '-p') return { ok: true, runs: true }
    if (words.includes('--test')) {
      const patterns = []
      const files = []
      for (let i = 0; i < words.length; i++) {
        const word = words[i]
        if (word === '--test-name-pattern') patterns.push(words[++i])
        else if (word.startsWith('--test-name-pattern=')) patterns.push(word.slice(20))
        else if (word.startsWith('-')) continue
        else files.push(word)
      }
      return testFiles(file, 'node --test', files, patterns, cwd)
    }
    const script = words.find((word) => !word.startsWith('-'))
    if (!script) return { ok: true, runs: true }
    const rel = repo.rel(cwd, script)
    if (!repo.isFile(rel)) {
      bad(file, `node: ${repo.rel(cwd, script)} does not exist`)
      return { ok: false, runs: true }
    }
    stepFiles.add(rel)
    // Only a test script takes segments (the parts it runs by name); another script's arguments
    // are its own (package folders, options).
    if (!/(^|\/)(tests?|browser|e2e)\//.test(rel)) return { ok: true, runs: true }
    let args = words.slice(words.indexOf(script) + 1)
    if (args.length && BROWSERS.test(args[0])) args = args.slice(1)
    const texts = withImports(repo, rel).map((each) => repo.text(each) ?? '')
    for (const arg of args) {
      if (arg.startsWith('-') || /^\d+$/.test(arg) || BROWSERS.test(arg) || arg.includes('=') || arg.includes('/')) continue
      if (!texts.some((text) => namesSegment(text, arg))) {
        bad(file, `node ${script}: segment ${arg} is not named in ${rel}`)
        return { ok: false, runs: true }
      }
    }
    return { ok: true, runs: true }
  }

  /** Test files (paths, or path filters the runner matches against file paths) and name patterns. */
  function testFiles(file, runner, files, patterns, cwd, { root = cwd, suffix = /\.(test|spec|e2e)\.[cm]?[jt]sx?$/ } = {}) {
    const chosen = []
    for (const given of files) {
      const rel = repo.rel(cwd, given)
      if (/[*?{]/.test(given)) {
        const re = globToRegExp(rel)
        const hits = repo.files.filter((candidate) => re.test(candidate))
        if (!hits.length) {
          bad(file, `${runner}: ${given} matches no file`)
          return { ok: false, runs: true }
        }
        chosen.push(...hits)
      } else if (repo.isFile(rel)) chosen.push(rel)
      else if (repo.exists(rel)) chosen.push(...repo.files.filter((candidate) => candidate.startsWith(`${rel}/`) && suffix.test(candidate)))
      else {
        // vitest and playwright read a file argument as a filter on test file paths.
        const under = root ? `${root}/` : ''
        const hits = repo.files.filter((candidate) => candidate.startsWith(under) && suffix.test(candidate) && candidate.includes(given.replace(/^\.\//, '')))
        if (!hits.length || runner === 'node --test') {
          bad(file, `${runner}: ${given} does not exist`)
          return { ok: false, runs: true }
        }
        chosen.push(...hits)
      }
    }
    for (const chosenFile of chosen) stepFiles.add(chosenFile)
    if (patterns.length) {
      const pool = chosen.length ? chosen : repo.files.filter((candidate) => (root ? candidate.startsWith(`${root}/`) : true) && suffix.test(candidate))
      const texts = pool.map((each) => repo.text(each) ?? '')
      for (const pattern of patterns) {
        if (!patternMatches(pattern, texts)) {
          bad(file, `${runner}: test name pattern ${JSON.stringify(pattern)} matches no test in ${chosen.length ? chosen.join(', ') : root || 'the repository'}`)
          return { ok: false, runs: true }
        }
      }
    }
    return { ok: true, runs: true }
  }

  function vitest(file, words, cwd) {
    const files = []
    const patterns = []
    let config = null
    let root = cwd
    const valued = new Set(['--pool', '--reporter', '--project', '--environment', '--maxWorkers', '--minWorkers', '--testTimeout', '--dir'])
    const args = words[0] === 'run' || words[0] === 'watch' || words[0] === 'related' ? words.slice(1) : words
    for (let i = 0; i < args.length; i++) {
      const word = args[i]
      if (word === '-t' || word === '--testNamePattern' || word === '--test-name-pattern') patterns.push(args[++i])
      else if (/^--test-?[nN]ame-?[pP]attern=/.test(word)) patterns.push(word.slice(word.indexOf('=') + 1))
      else if (word === '--config' || word === '-c') config = args[++i]
      else if (word.startsWith('--config=')) config = word.slice(9)
      else if (word === '--root' || word === '-r') root = repo.rel(cwd, args[++i])
      else if (valued.has(word)) i++
      else if (word.startsWith('-')) continue
      else files.push(word)
    }
    if (config && !repo.isFile(repo.rel(cwd, config))) {
      bad(file, `vitest: config ${config} does not exist`)
      return { ok: false, runs: true }
    }
    return testFiles(file, 'vitest', files, patterns, cwd, { root })
  }

  function playwright(file, words, cwd) {
    const args = words[0] === 'test' ? words.slice(1) : words
    const files = []
    const patterns = []
    let root = cwd
    const valued = new Set(['--project', '--workers', '-j', '--reporter', '--output', '--retries', '--timeout', '--repeat-each', '--shard', '--max-failures'])
    for (let i = 0; i < args.length; i++) {
      const word = args[i]
      if (word === '-g' || word === '--grep') patterns.push(args[++i])
      else if (word.startsWith('--grep=')) patterns.push(word.slice(7))
      else if (word === '-c' || word === '--config') {
        const config = args[++i]
        if (!repo.isFile(repo.rel(cwd, config))) {
          bad(file, `playwright: config ${config} does not exist`)
          return { ok: false, runs: true }
        }
        root = repo.rel(path.posix.dirname(repo.rel(cwd, config)))
      } else if (valued.has(word)) i++
      else if (word.startsWith('-')) continue
      else files.push(word)
    }
    return testFiles(file, 'playwright', files, patterns, cwd, { root })
  }

  // Cases.
  const caseFiles = repo.files.filter((file) => /^cases\/.+\/case\.yaml$/.test(file) && !file.includes('/expected/'))
  for (const caseFile of caseFiles.sort()) {
    let data
    try {
      data = YAML.parse(repo.text(caseFile) ?? '')
    } catch (error) {
      bad(caseFile, `not valid YAML: ${error.message.split('\n')[0]}`)
      continue
    }
    if (!data || typeof data !== 'object') continue
    const id = caseFile.slice('cases/'.length, -'/case.yaml'.length)
    if (data.id === id) ok()
    else bad(caseFile, `id ${data.id} is not the case's path (${id})`)
    if (ids.has(data.feature)) ok()
    else bad(caseFile, `feature ${data.feature} is not in features.yaml`)
    let runs = false
    for (const step of data.steps ?? []) {
      if (!step || typeof step !== 'object') continue
      if (Object.hasOwn(step, 'cargo-test')) {
        const spec = step['cargo-test']
        runs = true
        if (typeof spec === 'string') {
          bad(caseFile, `cargo-test: ${spec} is the string form; a cargo-test step is { package, test?, filter? }`)
          continue
        }
        const sel = { packages: [spec?.package].filter(Boolean), test: spec?.test ?? null, lib: false, filters: spec?.filter ? [String(spec.filter)] : [], exact: false, ignoredToo: false, all: !spec?.package }
        if (cargoTest(caseFile, sel)) ok()
        continue
      }
      if (Object.hasOwn(step, 'exec')) {
        const cmd = (step.exec?.cmd ?? []).map(String)
        const cwd = step.exec?.cwd ? repo.rel(step.exec.cwd) : ''
        while (cmd.length && /^[A-Z_][A-Z0-9_]*=/.test(cmd[0])) cmd.shift()
        const result = command(caseFile, cmd, cwd)
        runs ||= result.runs
        if (result.ok) ok()
        continue
      }
      if (Object.hasOwn(step, 'flow')) {
        runs = true
        const flow = step.flow ?? {}
        const spec = flow.spec ? [repo.rel(flow.spec), repo.rel('web', flow.spec)].find((candidate) => repo.isFile(candidate)) : null
        if (!spec) {
          bad(caseFile, `flow: spec ${flow.spec} does not exist`)
          continue
        }
        stepFiles.add(spec)
        if (flow.scenario && !withImports(repo, spec).some((each) => namesSegment(repo.text(each) ?? '', String(flow.scenario)))) {
          bad(caseFile, `flow: scenario ${flow.scenario} is not named in ${spec}`)
          continue
        }
        ok()
      }
    }
    if (['gate', 'unit'].includes(data.layer)) {
      if (runs) ok()
      else bad(caseFile, `a ${data.layer} case with no step that runs a test (cargo-test, exec or flow)`)
    }
  }

  // web/tests/*.mjs that nothing runs.
  const scriptLines = []
  for (const folder of ['', 'web']) for (const line of Object.values(scriptsOf(folder) ?? {})) scriptLines.push({ folder, line })
  const testsFolder = repo.files.filter((file) => /^web\/tests\/[^/]+\.mjs$/.test(file))
  const imported = new Set(testsFolder.flatMap((file) => imports(repo, file)))
  const named = (file) => scriptLines.some(({ folder, line }) => line.includes(path.posix.relative(folder, file)) || line.includes(path.posix.basename(file)))
  const running = new Set(testsFolder.filter((file) => stepFiles.has(file) || named(file)))
  // The set grows while it is walked, so what a started file starts is followed too.
  for (const file of running) {
    for (const part of withImports(repo, file)) {
      for (const literal of literals(repo.text(part) ?? '')) {
        if (!literal.endsWith('.mjs')) continue
        for (const from of [path.posix.dirname(part), 'web', '']) {
          const started = repo.rel(from, literal)
          if (testsFolder.includes(started)) running.add(started)
        }
      }
    }
  }
  for (const file of testsFolder) {
    if (!running.has(file) && !imported.has(file)) warnings.push(`warning: ${file}: no package.json script, case step or test file runs it`)
  }

  return { catalogue: true, resolved, notResolved: findings.length, findings, warnings }
}

function main() {
  const args = process.argv.slice(2)
  let repo = process.cwd()
  let json = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--repo') {
      if (args[i + 1] === undefined) usage('--repo needs a directory')
      repo = path.resolve(args[++i])
    } else if (args[i] === '--json') json = true
    else usage(`unknown argument ${args[i]}`)
  }
  if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) usage(`${repo} is not a directory`)
  let result
  try {
    result = checkSteps(repo)
  } catch (error) {
    usage(`${path.basename(repo)}: ${error.message}`)
  }
  if (json) console.log(JSON.stringify(result, null, 2))
  else {
    for (const { file, message } of result.findings) console.log(`${file}: ${message}`)
    for (const line of result.warnings) console.log(line)
    if (!result.catalogue && !result.notResolved) console.log('no catalogue')
    else console.log(`resolved ${result.resolved}, not resolved ${result.notResolved}`)
  }
  process.exit(result.notResolved ? 1 : 0)
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main()
