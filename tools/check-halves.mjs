#!/usr/bin/env node
// Checks the two halves of this repository (docs/architecture/layers.md, "The base and the SDK"):
// the base, which a kit is built on and tested with, and the SDK, which a product uses to show and
// drive kits. tools/base-and-sdk.json puts every crate, package and example in one of them.
//
//   node tools/check-halves.mjs
//
// - The base uses nothing of the SDK: no dependency of any kind (dev and build ones included), no
//   import and no file.
// - The SDK uses the base as a dependency only: it reads none of its files by their place in the
//   repository and runs none of its programs from the shared target folder.
//
// What breaks a rule today is in the "known" list of tools/base-and-sdk.json. A finding that is not
// there fails, and so does an entry that no longer holds, so the list only gets shorter.
//
// It reads the tracked manifests and sources; a place put together from single folder names
// (`join("..").join("kition-kits")`) is not seen, and a
// program is seen where a test asks `workspace_binary` for it. Exits 1 naming each finding, 2 when a file cannot
// be read. Needs Node and git only.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseToml } from './check-kit-deps.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const LIST = 'tools/base-and-sdk.json'
/** The folders whose every folder is one part. */
const PARENTS = ['crates', 'packages', 'examples']
const CARGO_TABLE = /^(?:(?:dev|build)-)?dependencies$/
const NPM_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
const SOURCE = /\.(?:rs|tsx?|mts|mjs|cjs|js)$/
const isTable = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The tracked files, or, outside git, those on disk. */
function trackedFiles(dir) {
  if (!fs.existsSync(path.join(dir, '.git'))) {
    return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  }
  const out = execFileSync(process.env.GIT || 'git', ['-C', dir, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 })
  return out.split('\0').filter((file) => file && fs.existsSync(path.join(dir, file)))
}

// ---------------------------------------------------------------------------------------------
// What a source names
// ---------------------------------------------------------------------------------------------

const RUST = /\/\/[^\n]*|\/\*[^]*?\*\/|r(#*)"([^]*?)"\1|"((?:[^"\\]|\\[^])*)"|'(?:[^'\\\n]|\\[^'\n]+|\\')'/g
const SCRIPT = /\/\/[^\n]*|\/\*[^]*?\*\/|"((?:[^"\\\n]|\\[^])*)"|'((?:[^'\\\n]|\\[^])*)'|`((?:[^`\\]|\\[^])*)`/g

/** The string literals of a source, its comments left out: `{ value, before }`, `before` the code in front of it on its line. */
export function* strings(text, rust) {
  for (const match of text.matchAll(rust ? RUST : SCRIPT)) {
    const value = rust ? (match[2] ?? match[3]) : (match[1] ?? match[2] ?? match[3])
    if (value !== undefined) yield { value, before: text.slice(text.lastIndexOf('\n', match.index) + 1, match.index) }
  }
}

/** The places in the repository a string may mean: from the file's folder, from its package's, or from the root when it names a parent folder. */
export function places(value, folders) {
  const found = new Set()
  for (const word of value.split(/\s+/)) {
    if (word.includes('://')) continue
    // What follows a placeholder (`{kit}`, `${kit}`) is not known.
    const known = word.replace(/\$?\{.*$/s, '')
    const up = known.indexOf('../')
    if (up >= 0) for (const folder of folders) found.add(path.posix.normalize(path.posix.join(folder, known.slice(up))))
    const named = /(?:^|\/)((?:crates|packages|examples)\/[\w-].*|(?:schemas|plugins)\/[\w-].*)$/.exec(known)
    if (named && up < 0) found.add(path.posix.normalize(named[1]))
  }
  return [...found].map((place) => place.replace(/\/$/, ''))
}

// ---------------------------------------------------------------------------------------------
// The repository
// ---------------------------------------------------------------------------------------------

/** `{ findings, problems, parts }`: a finding is `rule|from|to`; a problem is a part in no half, in both, or gone. */
export function checkHalves(dir, list) {
  const halves = new Map([...list.base.map((part) => [part, 'base']), ...list.sdk.map((part) => [part, 'sdk'])])
  const files = trackedFiles(dir)
  const problems = []
  for (const part of list.base) if (list.sdk.includes(part)) problems.push(`${part} is in both halves`)
  for (const part of halves.keys()) if (!files.some((file) => file.startsWith(`${part}/`))) problems.push(`${part} is in ${LIST} and not in the repository`)
  const partOf = (file) => {
    const names = file.split('/')
    return [names.slice(0, 2).join('/'), names[0]].find((part) => halves.has(part))
  }
  const folders = new Set(files.filter((file) => PARENTS.includes(file.split('/')[0]) && file.split('/').length > 2).map((file) => file.split('/').slice(0, 2).join('/')))
  for (const folder of folders) if (!halves.has(folder)) problems.push(`${folder} is in neither half: add it to "base" or "sdk" in ${LIST}`)

  // The crates and packages by name, and the programs the base builds.
  const owners = new Map()
  const programs = new Map()
  const manifests = new Map()
  for (const file of files) {
    const base = path.posix.basename(file)
    if (!partOf(file) || (base !== 'Cargo.toml' && base !== 'package.json')) continue
    const text = fs.readFileSync(path.join(dir, file), 'utf8')
    let manifest
    try {
      manifest = base === 'Cargo.toml' ? parseToml(text) : JSON.parse(text)
    } catch (error) {
      throw new Error(`${file}: ${error.message}`)
    }
    manifests.set(file, manifest)
    const name = base === 'Cargo.toml' ? manifest.package?.name : manifest.name
    if (name) owners.set(name, partOf(file))
    if (base === 'Cargo.toml' && halves.get(partOf(file)) === 'base') {
      const folder = path.posix.dirname(file)
      const bins = (manifest.bin ?? []).map((bin) => bin.name)
      if (files.includes(`${folder}/src/main.rs`) && !bins.length) bins.push(name)
      for (const bin of bins) programs.set(bin, partOf(file))
    }
  }

  const findings = new Set()
  for (const [file, manifest] of manifests) {
    if (halves.get(partOf(file)) !== 'base') continue
    const uses = (kind, name) => {
      if (halves.get(owners.get(name)) === 'sdk') findings.add(`base-dependency|${file}|${name} (${kind})`)
    }
    if (path.posix.basename(file) === 'package.json') {
      for (const field of NPM_FIELDS) for (const name of Object.keys(manifest[field] ?? {})) uses(field, name)
      continue
    }
    for (const scope of [manifest, ...Object.values(manifest.target ?? {})].filter(isTable)) {
      for (const [table, deps] of Object.entries(scope)) {
        if (!CARGO_TABLE.test(table)) continue
        for (const [name, spec] of Object.entries(deps)) uses(table, (isTable(spec) && spec.package) || name)
      }
    }
  }

  const roots = [...manifests.keys()].map((file) => path.posix.dirname(file)).sort((a, b) => b.length - a.length)
  for (const file of files) {
    const part = partOf(file)
    const config = /^(?:tsconfig.*|package)\.json$/.test(path.posix.basename(file))
    if (!part || !(SOURCE.test(file) || config)) continue
    const half = halves.get(part)
    const text = fs.readFileSync(path.join(dir, file), 'utf8')
    const from = [path.posix.dirname(file), roots.find((folder) => file.startsWith(`${folder}/`)) ?? part]
    for (const { value, before } of strings(text, file.endsWith('.rs'))) {
      for (const place of places(value, from)) {
        const other = partOf(place)
        if (other && halves.get(other) !== half) findings.add(`${half}-file|${file}|${place}`)
      }
      if (half === 'base' && /(?:\bfrom|\bimport|\bimport\(|\brequire\()\s*$/.test(before)) {
        const name = value.split('/').slice(0, 2).join('/')
        if (halves.get(owners.get(name)) === 'sdk') findings.add(`base-import|${file}|${value}`)
      }
      if (half === 'sdk' && programs.has(value) && /\bworkspace_binary\(\s*$/.test(before)) findings.add(`sdk-program|${file}|${value}`)
    }
  }
  return { findings: [...findings].sort(), problems, parts: halves.size }
}

const FIX = {
  'base-dependency': 'the base depends on the SDK',
  'base-import': 'the base imports the SDK',
  'base-file': 'the base reads a file of the SDK',
  'sdk-file': "the SDK reads a file of the base by its place: take it from the crate or package, or keep the SDK's own",
  'sdk-program': 'the SDK looks for a program of the base in the shared target folder',
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(root, LIST), 'utf8'))
    const { findings, problems, parts } = checkHalves(root, list)
    const fresh = findings.filter((finding) => !list.known.includes(finding))
    const gone = list.known.filter((finding) => !findings.includes(finding))
    for (const problem of problems) console.error(`FAIL ${problem}`)
    for (const finding of fresh) {
      const [rule, from, to] = finding.split('|')
      console.error(`FAIL ${from}: ${to}: ${FIX[rule]} (${rule})`)
    }
    for (const finding of gone) console.error(`FAIL ${finding} no longer holds: remove it from "known" in ${LIST}`)
    if (problems.length + fresh.length + gone.length) process.exitCode = 1
    else console.log(`PASS the base uses nothing of the SDK but what is listed (${parts} parts, ${findings.length} known findings)`)
  } catch (error) {
    console.error(`FAIL ${error.message}`)
    process.exitCode = 2
  }
}
