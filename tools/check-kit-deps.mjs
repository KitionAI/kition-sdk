#!/usr/bin/env node
// Checks that a kit depends on no other kit, and kition-sdk on none (docs/architecture/README.md,
// invariant 8). A type two kits need is defined in kition-sdk; a kit's crate or package in another
// kit's build ties the two repositories' releases and SDK revisions together.
//
//   node tools/check-kit-deps.mjs [--repo <dir>]...     default: this repository
//
// Reads every tracked manifest and lock of the repository:
//   Cargo.toml       the dependency tables (normal, dev, build, of a target, of the workspace),
//                    [patch] and [replace]: a dependency's name, `package`, `git` and `path`
//   Cargo.lock       every resolved package's name and source, so what comes in transitively too
//   package.json     the dependency fields and the overrides: names, npm aliases, git and local specs
//   pnpm-lock.yaml   the packages' keys and the local and git specs
// The kits are published-kits.json's. The repository's own kit is its kit.json's id; one without a
// kit.json (kition-sdk) may use no kit at all.
//
// Exits 1 naming each file, dependency and kit; 2 when a folder has no Cargo.toml or a manifest
// cannot be read. Needs Node and git only (no install): Kition's kit CI runs it from a sparse checkout.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { PUBLISHED_KITS } from './published-kits.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FILES = new Set(['Cargo.toml', 'Cargo.lock', 'package.json', 'pnpm-lock.yaml'])
const SKIPPED = new Set(['node_modules', 'target', '.git'])
const DEPENDENCY_TABLES = new Set(['dependencies', 'dev-dependencies', 'build-dependencies'])
const NPM_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides', 'resolutions']

// ---------------------------------------------------------------------------------------------
// Which kit a name or a location belongs to
// ---------------------------------------------------------------------------------------------

const KIT = `(${PUBLISHED_KITS.join('|')})`
const CRATE = new RegExp(`^kition-${KIT}(?:-|$)`)
const PACKAGE = new RegExp(`^(?:@kition/|kition-)${KIT}(?:-|$)`)
// A repository or a checkout: `/kition-film`, `/kition-film.git`, `../kition-film/crates/x`.
const LOCATION = new RegExp(`(?:^|[/:])kition-${KIT}(?=$|[/#?@]|\\.git)`)

const crateKit = (name) => CRATE.exec(name.replaceAll('_', '-'))?.[1]
const packageKit = (name) => PACKAGE.exec(name)?.[1]
const locationKit = (text) => LOCATION.exec(text)?.[1]

// ---------------------------------------------------------------------------------------------
// TOML, as Cargo manifests and locks use it
// ---------------------------------------------------------------------------------------------

/** Tables, arrays and strings; any other value (number, boolean, date) is its text. */
export function parseToml(text) {
  let at = 0
  const fail = (what) => {
    throw new Error(`line ${text.slice(0, at).split('\n').length}: ${what}`)
  }
  const skip = (newlines) => {
    for (;;) {
      if (text[at] === ' ' || text[at] === '\t' || (newlines && (text[at] === '\n' || text[at] === '\r'))) at++
      else if (text[at] === '#') while (at < text.length && text[at] !== '\n') at++
      else return
    }
  }
  const escapes = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\' }
  const string = () => {
    const quote = text[at]
    const long = text.startsWith(quote.repeat(3), at)
    const end = long ? quote.repeat(3) : quote
    at += end.length
    if (long) at += /^\r?\n/.exec(text.slice(at, at + 2))?.[0].length ?? 0
    let out = ''
    while (!text.startsWith(end, at)) {
      if (at >= text.length || (!long && text[at] === '\n')) fail('unterminated string')
      if (quote === '"' && text[at] === '\\') {
        const code = /^\\(?:u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|x([0-9a-fA-F]{2}))/.exec(text.slice(at, at + 10))
        const folded = long && /^\\[ \t]*\r?\n\s*/.exec(text.slice(at))
        if (code) {
          out += String.fromCodePoint(parseInt(code[1] ?? code[2] ?? code[3], 16))
          at += code[0].length
        } else if (folded) at += folded[0].length
        else {
          out += escapes[text[at + 1]] ?? fail('unknown escape')
          at += 2
        }
      } else out += text[at++]
    }
    at += end.length
    // Up to two more quotes belong to a long string's text.
    while (long && text[at] === quote) out += text[at++]
    return out
  }
  const key = () => {
    const parts = []
    for (;;) {
      skip(false)
      if (text[at] === '"' || text[at] === "'") parts.push(string())
      else {
        const bare = /^[A-Za-z0-9_-]+/.exec(text.slice(at, at + 200))?.[0] ?? fail('expected a key')
        parts.push(bare)
        at += bare.length
      }
      skip(false)
      if (text[at] !== '.') return parts
      at++
    }
  }
  const table = () => Object.create(null)
  /** The table at `parts` under `from`; the last of an array of tables stands for it. */
  const enter = (from, parts) => {
    let here = from
    for (const part of parts) {
      here[part] ??= table()
      here = Array.isArray(here[part]) ? here[part].at(-1) : here[part]
      if (typeof here !== 'object' || here === null) fail(`${part} is not a table`)
    }
    return here
  }
  const pair = (into) => {
    const parts = key()
    if (text[at++] !== '=') fail('expected =')
    skip(false)
    enter(into, parts.slice(0, -1))[parts.at(-1)] = value()
  }
  const value = () => {
    const c = text[at]
    if (c === '"' || c === "'") return string()
    if (c === '[' || c === '{') {
      const close = c === '[' ? ']' : '}'
      const out = c === '[' ? [] : table()
      at++
      for (;;) {
        skip(true)
        if (text[at] === close) break
        if (at >= text.length) fail(`expected ${close}`)
        if (c === '[') out.push(value())
        else pair(out)
        skip(true)
        if (text[at] === ',') at++
        else if (text[at] !== close) fail(`expected , or ${close}`)
      }
      at++
      return out
    }
    const bare = /^[^\s,\]}#]+/.exec(text.slice(at, at + 200))?.[0] ?? fail('expected a value')
    at += bare.length
    return bare
  }

  const top = table()
  let current = top
  for (;;) {
    skip(true)
    if (at >= text.length) return top
    if (text[at] === '[') {
      const list = text[at + 1] === '['
      at += list ? 2 : 1
      const parts = key()
      if (!text.startsWith(list ? ']]' : ']', at)) fail('expected ]')
      at += list ? 2 : 1
      if (list) {
        const parent = enter(top, parts.slice(0, -1))
        current = table()
        ;(parent[parts.at(-1)] ??= []).push(current)
      } else current = enter(top, parts)
    } else pair(current)
    skip(false)
    if (at < text.length && text[at] !== '\n' && text[at] !== '\r') fail('expected the end of the line')
  }
}

// ---------------------------------------------------------------------------------------------
// The dependencies each kind of file names: `{ what, kit }`, the kit undefined when it is none
// ---------------------------------------------------------------------------------------------

const isTable = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

function* cargoTable(deps) {
  for (const [name, spec] of Object.entries(deps ?? {})) {
    const from = isTable(spec) ? [spec.git, spec.path].filter((s) => typeof s === 'string') : []
    const crate = (isTable(spec) && typeof spec.package === 'string' && spec.package) || name
    // A name in [replace] is `crate:version`.
    const kit = crateKit(crate) ?? from.map(locationKit).find(Boolean)
    yield { what: [name, crate !== name && `package ${crate}`, ...from].filter(Boolean).join(', '), kit }
  }
}

function* cargoManifest(manifest) {
  const scopes = [manifest, manifest.workspace, ...Object.values(manifest.target ?? {})].filter(isTable)
  for (const scope of scopes) {
    for (const [name, deps] of Object.entries(scope)) if (DEPENDENCY_TABLES.has(name.replaceAll('_', '-'))) yield* cargoTable(deps)
  }
  yield* cargoTable(manifest.replace)
  for (const [source, deps] of Object.entries(manifest.patch ?? {})) {
    yield { what: `patch of ${source}`, kit: locationKit(source) }
    yield* cargoTable(deps)
  }
}

function* cargoLock(lock) {
  for (const { name, source } of lock.package ?? []) {
    yield { what: source ? `${name}, ${source}` : name, kit: crateKit(name) ?? (source && locationKit(source)) }
  }
}

function* npmTable(deps) {
  for (const [name, spec] of Object.entries(deps ?? {})) {
    // An override may be nested: `{ "a": { "b": "1" } }`; its key may be `a>b` or `a@1`.
    const names = name.split('>').map((n) => n.replace(/(?<=.)@.*$/, ''))
    const kit = names.map(packageKit).find(Boolean)
    if (isTable(spec)) {
      if (kit) yield { what: name, kit }
      yield* npmTable(spec)
      continue
    }
    const alias = /^npm:(@?[^@]+)/.exec(spec)?.[1]
    yield { what: `${name}, ${spec}`, kit: kit ?? (alias && packageKit(alias)) ?? locationKit(spec) }
  }
}

function* npmManifest(manifest) {
  for (const scope of [manifest, manifest.pnpm]) for (const field of NPM_FIELDS) if (scope?.[field]) yield* npmTable(scope[field])
}

/** A pnpm lock's keys and local or git specs, by line: its keys are one a line, and the check needs no more of its YAML. */
function* pnpmLock(text) {
  for (const line of text.split('\n')) {
    const [, whole, key] = /^\s+'?((@?[A-Za-z0-9_./-]+)(?:@[^:]*)?)'?:/.exec(line) ?? []
    const from = /(?:link:|file:|https?:|git\+|git@|github:)\S+/.exec(line)?.[0]
    if (key && packageKit(key)) yield { what: whole.replace(/'$/, ''), kit: packageKit(key) }
    else if (from && locationKit(from)) yield { what: from, kit: locationKit(from) }
  }
}

const READERS = {
  'Cargo.toml': (text) => cargoManifest(parseToml(text)),
  'Cargo.lock': (text) => cargoLock(parseToml(text)),
  'package.json': (text) => npmManifest(JSON.parse(text)),
  'pnpm-lock.yaml': pnpmLock,
}

// ---------------------------------------------------------------------------------------------
// A repository
// ---------------------------------------------------------------------------------------------

/** The manifests and locks: the tracked ones, or, outside git, those on disk. */
function manifests(dir) {
  if (fs.existsSync(path.join(dir, '.git'))) {
    const git = process.env.GIT || 'git'
    const tracked = execFileSync(git, ['-C', dir, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 })
    return tracked.split('\0').filter((file) => FILES.has(path.posix.basename(file)))
  }
  return fs
    .readdirSync(dir, { recursive: true })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => FILES.has(path.posix.basename(file)) && !file.split('/').some((part) => SKIPPED.has(part)))
}

/** `{ kit, files, findings: [{ file, what, kit }] }`: `kit` the repository's own (or null), each finding another kit. */
export function checkRepository(dir) {
  const manifest = path.join(dir, 'kit.json')
  const id = fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')).id : null
  const own = id === null ? null : /^kit\.([a-z]+)$/.exec(id)?.[1]
  if (own !== null && !PUBLISHED_KITS.includes(own)) throw new Error(`${manifest}: ${JSON.stringify(id)} is no kit of published-kits.json`)
  const files = manifests(dir).sort()
  if (!files.includes('Cargo.toml')) throw new Error(`${dir}: no Cargo.toml at its root`)
  const findings = []
  for (const file of files) {
    try {
      const seen = new Set()
      for (const { what, kit } of READERS[path.posix.basename(file)](fs.readFileSync(path.join(dir, file), 'utf8'))) {
        if (!kit || kit === own || seen.has(what)) continue
        seen.add(what)
        findings.push({ file, what, kit })
      }
    } catch (error) {
      throw new Error(`${path.join(dir, file)}: ${error.message}`)
    }
  }
  return { kit: own, files: files.length, findings }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { repo: { type: 'string', multiple: true } } })
  let failed = 0
  for (const repo of values.repo ?? [root]) {
    try {
      const { kit, files, findings } = checkRepository(path.resolve(repo))
      const who = kit ? `the ${kit} kit` : 'a repository that is no kit'
      for (const f of findings) console.error(`FAIL ${path.join(repo, f.file)}: ${f.what} is of kition-${f.kit}`)
      if (findings.length) {
        console.error(`${repo}: ${who} depends on another kit. Move what they share into kition-sdk (docs/architecture/README.md, invariant 8).`)
        failed = Math.max(failed, 1)
      } else console.log(`PASS ${repo}: ${who} depends on no other kit (${files} manifests and locks)`)
    } catch (error) {
      console.error(`FAIL ${error.message}`)
      failed = 2
    }
  }
  process.exitCode = failed
}
