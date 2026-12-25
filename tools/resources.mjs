#!/usr/bin/env node
// The files a kit brings that are not in its engine: its fonts, the recordings of its instruments
// (docs/standards/kit-resources.md). A kit's `kit.json` names them by their groups:
//
//   "resources": { "kit": ["fonts/inter"], "use": ["fonts/ma-shan-zheng"] }
//
// `kit`: installed with the kit; `use`: once a document uses one. A group is a folder of files of one
// kind with their licence texts and a `resource.json` ({ "version", "license": { "id", "text" } }): the kit's own
// `assets/<kind>/<group>/`, or `<kind>/<group>/` of a kition-fonts checkout (`KITION_FONTS_DIR`, or
// the one beside the repository), or of a catalogue in it that only some kits may use (`photo/`).
//
//   node tools/resources.mjs lock --kit <repo> [--check]
//       Writes the kit's resources.lock.json, beside its kit.json: every file of its groups by its
//       SHA-256. With --check it writes nothing and fails when the lock is not what it would write.
//   node tools/resources.mjs folder --kit <repo> --out <dir>
//       Writes <dir>/resources.lock.json and <dir>/resources/<kind>/<sha256>.<extension>, every file of
//       the lock: what a page and a program read when no host keeps the files for them.
//   node tools/resources.mjs packages --kit <repo> [--kit <repo> ...] --out <dir>
//       Writes the npm package of each group those kits name, as the folder it is packed from:
//       <dir>/resource-<kind>-<group>/ with package.json and the files at their paths. Kits that each
//       have a group of one name in their own repository must have the same files in it.
//   node tools/resources.mjs fetch --lock <resources.lock.json> [--lock ...] --out <dir>
//       Writes <dir>/<kind>/<sha256>.<extension>, every file those locks list, from the npm packages they
//       name (KITION_NPM_REGISTRY, npm's registry setting, registry.npmjs.org, registry.npmmirror.com):
//       for kit packages put together without a kit's repository.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_SCOPE, SCOPE_VARIABLE, checkScope, registries, tarballPath } from './kit-npm.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/** The kinds of files there are, by their folder's name. */
export const KINDS = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(path.join(root, 'tools/resource-kinds.json'), 'utf8'))).filter(([name]) => !name.startsWith('$')))
export const LOCK_FILE = 'resources.lock.json'
const FORMAT = 1
const GROUP = /^[a-z][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/
const VERSION = /^\d+\.\d+\.\d+$/
/** The texts of a licence that go with a group's files; one without an extension is named `.txt`. */
const LICENCE = /^(LICEN[CS]E|NOTICE|OFL|COPYING)(\.txt)?$/

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
/** A file's name in a folder of resources: its kind, then its content (`fonts/29160a80….ttf`). */
export const nameOf = (file) => `${file.path.slice(0, file.path.indexOf('/'))}/${file.sha256}.${file.path.slice(file.path.lastIndexOf('.') + 1)}`

/** Writes `bytes` as `name` ({@link nameOf}) into the folder of resources `folder`. */
function put(folder, name, bytes) {
  fs.mkdirSync(path.join(folder, path.dirname(name)), { recursive: true })
  fs.writeFileSync(path.join(folder, name), bytes)
}

/** Where the groups that are no kit's own come from. */
export function fontsRoot(repo) {
  return process.env.KITION_FONTS_DIR ? path.resolve(process.env.KITION_FONTS_DIR) : path.resolve(repo, '../kition-fonts')
}

/** The npm package `group` is published as. */
export const packageOf = (group, scope = DEFAULT_SCOPE) => `${scope}/resource-${group.replace('/', '-')}`

/**
 * The group `<kind>/<name>`: its folder, what its `resource.json` says, and its files, each by its path
 * and its bytes: those of its kind, then its licence.
 */
export function readGroup(group, { repo, fonts = fontsRoot(repo) }) {
  if (!GROUP.test(group)) throw new Error(`${JSON.stringify(group)} is no group <kind>/<name> of lower-case words`)
  const kind = KINDS[group.split('/')[0]]
  if (!kind) throw new Error(`${group}: there is no kind of files ${group.split('/')[0]} (tools/resource-kinds.json)`)
  const catalogues = fs.existsSync(fonts) ? fs.readdirSync(fonts, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(fonts, entry.name, group)) : []
  const folder = [path.join(repo, 'assets', group), path.join(fonts, group), ...catalogues].find((dir) => fs.existsSync(path.join(dir, 'resource.json')))
  if (!folder) throw new Error(`${group}: no folder with a resource.json in ${path.join(repo, 'assets')} or ${fonts}`)
  const { version, license } = readJson(path.join(folder, 'resource.json'))
  if (!VERSION.test(String(version))) throw new Error(`${group}: resource.json's version ${JSON.stringify(version)} is not <major>.<minor>.<patch>`)
  if (!kind.licenses.includes(license?.id)) throw new Error(`${group}: its licence is ${JSON.stringify(license?.id)}, and files of its kind have ${kind.licenses.join(', ')}`)
  const extension = (name) => name.slice(name.lastIndexOf('.') + 1)
  const names = fs.readdirSync(folder).filter((name) => kind.extensions.includes(extension(name)) && name !== 'resource.json').sort()
  if (!names.length) throw new Error(`${group}: no ${kind.extensions.join(', ')} file in ${folder}`)
  const read = (name, as = name) => ({ path: `${group}/${as}`, bytes: fs.readFileSync(path.join(folder, name)) })
  const texts = fs.readdirSync(folder).filter((name) => LICENCE.test(name)).sort().map((name) => read(name, name.endsWith('.txt') ? name : `${name}.txt`))
  const text = `${group}/${license.text}`
  if (!texts.some((file) => file.path === text)) throw new Error(`${group}: its licence's text ${JSON.stringify(license.text)} is not among ${texts.map((file) => path.posix.basename(file.path)).join(', ') || 'its files'}`)
  return { group, folder, version, license: { id: license.id, text }, files: [...names.map((name) => read(name)), ...texts] }
}

/** The groups a kit's `kit.json` names, each with when it is installed. */
export function groupsOf(kitJson) {
  const { kit = [], use = [] } = kitJson.resources ?? {}
  const groups = [...kit.map((group) => ({ group, install: 'kit' })), ...use.map((group) => ({ group, install: 'use' }))]
  const twice = groups.find(({ group }, at) => groups.findIndex((other) => other.group === group) !== at)
  if (twice) throw new Error(`kit.json names ${twice.group} twice in resources`)
  return groups
}

/** The lock of the kit in `repo`. */
export function lockOf(repo, { scope = DEFAULT_SCOPE, fonts } = {}) {
  const files = groupsOf(readJson(path.join(repo, 'kit.json'))).flatMap(({ group, install }) => {
    const { version, license, files } = readGroup(group, { repo, ...(fonts ? { fonts } : {}) })
    return files.map(({ path, bytes }) => ({ path, sha256: sha256(bytes), size: bytes.length, install, from: `${packageOf(group, scope)}@${version}`, ...(path.endsWith('.txt') ? {} : { license }) }))
  })
  return { format: FORMAT, files }
}

export const textOf = (lock) => `${JSON.stringify(lock, null, 2)}\n`

/** Writes the lock of the kit in `repo` and all its files, by their content, into `out`. */
export function writeFolder(repo, out, options = {}) {
  const lock = readJson(path.join(repo, LOCK_FILE))
  const from = new Map(groupsOf(readJson(path.join(repo, 'kit.json'))).flatMap(({ group }) => readGroup(group, { repo, ...options }).files.map((file) => [file.path, file.bytes])))
  const folder = path.join(out, 'resources')
  fs.rmSync(folder, { recursive: true, force: true })
  fs.mkdirSync(folder, { recursive: true })
  for (const file of lock.files) {
    const bytes = from.get(file.path)
    if (!bytes || sha256(bytes) !== file.sha256) throw new Error(`${file.path} is not the file ${LOCK_FILE} lists: write the lock again`)
    put(folder, nameOf(file), bytes)
  }
  fs.writeFileSync(path.join(out, LOCK_FILE), textOf(lock))
  return lock.files.length
}

/** Every group the kits in `repos` name, once each; refused when two of them have different files by one name. */
export function groupsOfKits(repos, options = {}) {
  const groups = new Map()
  for (const repo of repos) {
    for (const { group } of groupsOf(readJson(path.join(repo, 'kit.json')))) {
      const read = readGroup(group, { repo, ...options })
      const same = ({ version, license, files }) => JSON.stringify([version, license, files.map((file) => [file.path, sha256(file.bytes)])])
      const first = groups.get(group)
      if (first && same(first) !== same(read)) throw new Error(`${group} is not the same in ${first.folder} and ${read.folder}: one package cannot be both`)
      if (!first) groups.set(group, read)
    }
  }
  return [...groups.values()]
}

/** Writes the npm package of `group` as a folder in `out`; answers its name and version. */
export function writePackage(read, out, scope = DEFAULT_SCOPE) {
  const { group, version, license, files } = read
  const name = packageOf(group, scope)
  const folder = path.join(out, name.slice(name.indexOf('/') + 1))
  fs.rmSync(folder, { recursive: true, force: true })
  for (const file of files) {
    fs.mkdirSync(path.join(folder, path.dirname(file.path)), { recursive: true })
    fs.writeFileSync(path.join(folder, file.path), file.bytes)
  }
  const manifest = {
    name,
    version,
    description: `${KINDS[group.split('/')[0]].title} of Kition's kits: ${group.split('/')[1]}. kition installs it for the kits that use it.`,
    license: license.id,
    repository: { type: 'git', url: 'git+https://github.com/KitionAI/kition-fonts.git' },
    files: [group.split('/')[0]],
  }
  fs.writeFileSync(path.join(folder, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return { name, version, folder }
}

/** The files of the package `<name>@<version>` that `files` lists, by their names in a folder of resources; null when one is not what the lock says. */
function filesOfPackage(tarball, files) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kition-resources-'))
  try {
    fs.writeFileSync(path.join(scratch, 'package.tgz'), tarball)
    execFileSync('tar', ['-xzf', 'package.tgz'], { cwd: scratch, stdio: ['ignore', 'ignore', 'pipe'] })
    const read = files.map((file) => {
      const at = path.join(scratch, 'package', file.path)
      return { name: nameOf(file), bytes: fs.existsSync(at) ? fs.readFileSync(at) : null, sha256: file.sha256 }
    })
    return read.every(({ bytes, sha256: listed }) => bytes && sha256(bytes) === listed) ? read : null
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Writes every file `locks` list into `out`, once each; those there already stay, and one that only
 * comes with its kit is in that kit's package. Answers how many there are.
 */
export async function fetchResources(locks, out, { from = registries(), fetchImpl = globalThis.fetch } = {}) {
  const files = [...new Map(locks.flatMap((lock) => lock.files).filter((file) => file.from).map((file) => [nameOf(file), file])).values()]
  const packages = Map.groupBy(files.filter((file) => !fs.existsSync(path.join(out, nameOf(file)))), (file) => file.from)
  fs.mkdirSync(out, { recursive: true })
  for (const [name, wanted] of packages) {
    const at = name.lastIndexOf('@')
    const tried = []
    let read = null
    for (const registry of from) {
      try {
        const response = await fetchImpl(`${registry}${tarballPath(name.slice(0, at), name.slice(at + 1))}`)
        read = response.ok ? filesOfPackage(Buffer.from(await response.arrayBuffer()), wanted) : null
        if (read) break
        tried.push(`${registry}: ${response.ok ? 'other files than the lock lists' : `HTTP ${response.status}`}`)
      } catch (error) {
        tried.push(`${registry}: ${error.message}`)
      }
    }
    if (!read) throw new Error(`${name} could not be had (tried ${tried.join('; ')})`)
    for (const file of read) put(out, file.name, file.bytes)
  }
  return files.length
}

async function main(args) {
  const [command, ...rest] = args
  const options = { kit: [], lock: [], check: false, out: null }
  for (let at = 0; at < rest.length; at++) {
    if (rest[at] === '--kit' && rest[at + 1]) options.kit.push(path.resolve(rest[++at]))
    else if (rest[at] === '--lock' && rest[at + 1]) options.lock.push(readJson(path.resolve(rest[++at])))
    else if (rest[at] === '--out' && rest[at + 1]) options.out = path.resolve(rest[++at])
    else if (rest[at] === '--check') options.check = true
    else throw new Error(`unknown argument ${rest[at]}`)
  }
  const scope = checkScope(process.env[SCOPE_VARIABLE] || DEFAULT_SCOPE, SCOPE_VARIABLE)
  if (command === 'fetch' && options.lock.length && options.out) {
    console.log(`${await fetchResources(options.lock, options.out)} files in ${options.out}`)
  } else if (!options.kit.length) throw new Error('--kit <repo> is missing')
  else if (command === 'lock') {
    for (const repo of options.kit) {
      const file = path.join(repo, LOCK_FILE)
      const lock = lockOf(repo, { scope })
      const size = lock.files.reduce((sum, { size }) => sum + size, 0)
      if (!options.check) fs.writeFileSync(file, textOf(lock))
      else if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== textOf(lock)) throw new Error(`${file} is not what the kit's groups are now: run node tools/resources.mjs lock --kit ${repo}`)
      console.log(`${path.basename(repo)}: ${lock.files.length} files, ${(size / 1e6).toFixed(1)} MB`)
    }
  } else if (command === 'folder' && options.out) {
    for (const repo of options.kit) console.log(`${path.basename(repo)}: ${writeFolder(repo, options.out)} files in ${path.join(options.out, 'resources')}`)
  } else if (command === 'packages' && options.out) {
    for (const read of groupsOfKits(options.kit)) {
      const { name, version } = writePackage(read, options.out, scope)
      console.log(`${name}@${version}`)
    }
  } else throw new Error('node tools/resources.mjs lock|folder|packages --kit <repo> [--out <dir>] [--check], or fetch --lock <file> --out <dir>')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error(`resources: ${error.message}`)
    process.exit(1)
  }
}
