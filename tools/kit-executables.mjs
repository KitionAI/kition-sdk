#!/usr/bin/env node
// The kits' headless executables a release takes from npm instead of building them
// (.github/workflows/release.yml, input `kit_executables: published`): for each published kit,
// its package `<scope>/<kit>-<platform>` at the version Kition's lock pins (base/tools/kit-lock.mjs),
// downloaded with the lock's integrity and size (base/tools/kit-npm.mjs fetchPackage, as the SDK
// bundle downloads the editor packages), and checked: the package is that kit's headless package
// for that platform at that version, built from the commit the lock pins (`kition.build.commit`);
// its kit.json is the kit's kit.json at that commit (the checkout beside this repository, line
// ends aside: Git on Windows checks files out with CRLF); its executable is one of the platform
// (Mach-O, ELF or PE, for its CPU). The executable is written where the release's build puts it,
// `<kits-root>/kition-<kit>/target/<rust target>/release/kition-<kit>` (.exe on Windows), so every
// later step (glibc floor, kit.initialize, `kition kit add`, the bundles) runs on it unchanged.
//
//   node tools/kit-executables.mjs --lock <kits.lock.json> --scope <scope> --platform <platform>
//     --target <rust target> --kits-root <folder of the kition-<kit>/ checkouts> --record <file>
//
// --record writes, by executable file name, the package each one came from (package, version,
// integrity, commit) and its SHA-256: tools/sdk-bundle.mjs --bin reads it (kit-packages.json in
// the --bin folder) to say in the bundle's manifest, and so in the release's, that the executable
// is that published package and not built by the release. Exits 1 naming every kit that is
// missing or fails a check; nothing is built instead.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { lockPin, readLock } from '../base/tools/kit-lock.mjs'
import { fetchPackage, PLATFORM_TARGETS, registries } from '../base/tools/kit-npm.mjs'
import { readTarball } from '../base/tools/kit-package-files.mjs'
import { PUBLISHED_KITS } from '../base/tools/published-kits.mjs'

/** The file in the bin folder that names the package of each kit executable (tools/sdk-bundle.mjs --bin). */
export const KIT_PACKAGES = 'kit-packages.json'

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const MACHO_CPU = { 0x01000007: 'x64', 0x0100000c: 'arm64' }
const ELF_CPU = { 0x3e: 'x64', 0xb7: 'arm64' }
const PE_CPU = { 0x8664: 'x64', 0xaa64: 'arm64' }
const FORMAT = { darwin: 'Mach-O', linux: 'ELF', win32: 'PE' }

/** An executable's format and CPU from its header: `{ format: 'Mach-O' | 'ELF' | 'PE', cpu: 'x64' | 'arm64' | <number> }`, or null. */
export function executableKind(bytes) {
  if (bytes.length >= 8 && bytes.readUInt32LE(0) === 0xfeedfacf) {
    const cpu = bytes.readUInt32LE(4)
    return { format: 'Mach-O', cpu: MACHO_CPU[cpu] ?? cpu }
  }
  if (bytes.length >= 20 && bytes.readUInt32BE(0) === 0x7f454c46 && bytes[5] === 1) {
    const cpu = bytes.readUInt16LE(18)
    return { format: 'ELF', cpu: ELF_CPU[cpu] ?? cpu }
  }
  if (bytes.length >= 0x40 && bytes.toString('latin1', 0, 2) === 'MZ') {
    const at = bytes.readUInt32LE(0x3c)
    if (at + 6 <= bytes.length && bytes.readUInt32BE(at) === 0x50450000) {
      const cpu = bytes.readUInt16LE(at + 4)
      return { format: 'PE', cpu: PE_CPU[cpu] ?? cpu }
    }
  }
  return null
}

/**
 * Why the files of `kit`'s headless package (`files`: `Map<path, Buffer>`, as readTarball gives
 * them) are not what the lock's `pin` names for `platform`, as a list; `kitJson` is the kit's
 * kit.json at the pinned commit (text). Answers `{ problems, name, executable }`: the executable's
 * file name and bytes.
 */
export function packageProblems(kit, pin, platform, files, kitJson) {
  const problems = []
  const target = PLATFORM_TARGETS[platform]
  const name = `kition-${kit}${target?.os === 'win32' ? '.exe' : ''}`
  const want = pin.platforms[platform]
  let manifest = null
  try {
    manifest = JSON.parse(files.get('package/package.json')?.toString('utf8') ?? 'null')
  } catch (error) {
    problems.push(`its package.json is not JSON: ${error.message}`)
  }
  if (!manifest) problems.push('it has no package.json')
  else {
    if (manifest.name !== want.package || manifest.version !== pin.version) problems.push(`it is ${manifest.name}@${manifest.version}, not ${want.package}@${pin.version}`)
    const kition = manifest.kition ?? {}
    if (kition.kit !== kit || kition.role !== 'headless' || kition.platform !== platform) problems.push(`its kition field is ${kition.kit} ${kition.role} ${kition.platform}, not ${kit} headless ${platform}`)
    if (kition.version !== pin.version) problems.push(`its kition.version is ${kition.version}, not ${pin.version}`)
    if (kition.build?.commit !== pin.commit) problems.push(`it was built from ${kition.build?.commit ?? 'no commit'} (kition.build.commit), the lock pins ${pin.commit}`)
  }
  const packed = files.get('package/kit.json')
  if (!packed) problems.push('it has no kit.json')
  else if (kitJson === null) problems.push(`no kit.json of ${kit} at ${pin.commit} to compare its own with`)
  else if (packed.toString('utf8').replace(/\r\n/g, '\n') !== kitJson.replace(/\r\n/g, '\n')) problems.push(`its kit.json is not ${kit}'s kit.json at ${pin.commit}`)
  const executable = files.get(`package/${name}`) ?? null
  if (!executable) problems.push(`it has no ${name}`)
  else if (target) {
    const kind = executableKind(executable)
    if (!kind || kind.format !== FORMAT[target.os] || kind.cpu !== target.cpu) problems.push(`${name} is ${kind ? `${kind.format} ${kind.cpu}` : 'no executable this checks (Mach-O, ELF, PE)'}, not ${FORMAT[target.os]} ${target.cpu}`)
  }
  return { problems, name, executable }
}

/**
 * Downloads, checks and writes every published kit's executable for `platform` (see the top of
 * this file); answers the record `{ <file name>: { package, version, integrity, commit, sha256 } }`.
 * Throws naming every kit that failed; then nothing is recorded, though checked files may be written.
 */
export async function takePublished({ lock, scope, platform, target, kitsRoot, kits = PUBLISHED_KITS, fetchImpl = globalThis.fetch, registryList = registries() }) {
  if (!PLATFORM_TARGETS[platform]) throw new Error(`no platform ${platform} (${Object.keys(PLATFORM_TARGETS).join(', ')})`)
  if (PLATFORM_TARGETS[platform].rustTarget !== target) throw new Error(`${platform}'s Rust target is ${PLATFORM_TARGETS[platform].rustTarget}, not ${target}`)
  const entries = readLock(lock)
  const record = {}
  const failed = []
  for (const kit of kits) {
    let what = null
    try {
      const pin = lockPin(kit, entries[kit], { scope })
      const want = pin.platforms[platform]
      if (!want) throw new Error(`the lock pins no ${platform} package of ${kit} ${pin.version}`)
      what = `${want.package}@${pin.version}`
      const bytes = await fetchPackage(registryList, want.package, pin.version, want.integrity, fetchImpl)
      if (bytes.length !== want.size) throw new Error(`${bytes.length} bytes; the lock pins ${want.size}`)
      const kitJsonFile = path.join(kitsRoot, `kition-${kit}`, 'kit.json')
      const kitJson = fs.existsSync(kitJsonFile) ? fs.readFileSync(kitJsonFile, 'utf8') : null
      const { problems, name, executable } = packageProblems(kit, pin, platform, readTarball(bytes), kitJson)
      if (problems.length) throw new Error(problems.join('; '))
      const out = path.join(kitsRoot, `kition-${kit}`, 'target', target, 'release', name)
      fs.mkdirSync(path.dirname(out), { recursive: true })
      fs.writeFileSync(out, executable)
      fs.chmodSync(out, 0o755)
      record[name] = { package: want.package, version: pin.version, integrity: want.integrity, commit: pin.commit, sha256: sha256(executable) }
      console.log(`${what}: ${name} (sha256 ${record[name].sha256}), built from ${pin.commit}`)
    } catch (error) {
      failed.push(what ? `${what}: ${error.message}` : error.message)
    }
  }
  if (failed.length) throw new Error(`${failed.length} kit executable(s) cannot be taken from npm for ${platform} (run the release with kit_executables=build to build them):\n  ${failed.join('\n  ')}`)
  return record
}

async function main() {
  const { values: args } = parseArgs({ options: { lock: { type: 'string' }, scope: { type: 'string' }, platform: { type: 'string' }, target: { type: 'string' }, 'kits-root': { type: 'string' }, record: { type: 'string' } } })
  for (const name of ['lock', 'scope', 'platform', 'target', 'kits-root', 'record']) {
    if (!args[name]) {
      console.error('usage: node tools/kit-executables.mjs --lock <kits.lock.json> --scope <scope> --platform <platform> --target <rust target> --kits-root <dir> --record <file>')
      process.exit(2)
    }
  }
  try {
    const record = await takePublished({ lock: path.resolve(args.lock), scope: args.scope, platform: args.platform, target: args.target, kitsRoot: path.resolve(args['kits-root']) })
    fs.mkdirSync(path.dirname(path.resolve(args.record)), { recursive: true })
    fs.writeFileSync(path.resolve(args.record), `${JSON.stringify(record, null, 2)}\n`)
  } catch (error) {
    console.error(`kit-executables: ${error.message}`)
    process.exit(1)
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
