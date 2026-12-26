#!/usr/bin/env node
// Checks the SDK's kit registry against the kit packages: each bundled kit module
// (packages/script/kits/<kit>.ts, written by packages/script/scripts/sync-kits.mjs) registers its
// kit with a KDM schema, and that schema must be the kit package's own model/schema.json, byte for
// byte as JSON. @kition/sdk@0.1.0 shipped schemas older than the kits' 0.1.0 packages; this check
// keeps that from happening again (ci.yml, and release.yml before anything is published).
//
//   node tools/check-kit-registry.mjs                      each module against the package its third
//                                                          line names (`// Kit package: <name>@<version>
//                                                          (commit <sha>).`), downloaded from npm
//   node tools/check-kit-registry.mjs --lock <kits.lock.json>
//                                                          also: each module names the version and
//                                                          commit the lock pins, and the packages are
//                                                          the pinned ones (the lock's scope and
//                                                          integrity), as a release bundles them
//   ... --kits <dir>                                       read the packages from <dir>/<kit>-ui/
//                                                          (Kition's public/kits) instead of npm
//   ... --modules <dir>                                    the kit modules (default packages/script/kits)
//
// Exits 1 naming every kit whose module differs; regenerate with
// `node packages/script/scripts/sync-kits.mjs --lock <kits.lock.json> --kits <dir>`.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { lockPin, readLock } from './kit-lock.mjs'
import { fetchPackage, registries, tarballPath } from './kit-npm.mjs'
import { PUBLISHED_KITS } from './published-kits.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const SOURCE = /^\/\/ Kit package: (@[a-z0-9-]+\/[a-z0-9-]+)@(\S+) \(commit ([0-9a-f]{40})\)\.$/m
const REGISTER = /^export const \w+: KitDescriptor = registerKit\(\{ id: ("[^"]+"), schema: (.*) \}\)$/m

/** A kit module's package (`{ name, version, commit }`, or null when it names none) and its embedded schema text. */
export function parseModule(text) {
  const source = SOURCE.exec(text)
  const register = REGISTER.exec(text)
  if (!register) throw new Error('no registerKit({ id, schema }) line')
  return {
    source: source ? { name: source[1], version: source[2], commit: source[3] } : null,
    id: JSON.parse(register[1]),
    schema: register[2],
  }
}

/** The files of a .tgz (npm's tarball): `Map<path, Buffer>`. */
export function readTarball(bytes) {
  const tar = zlib.gunzipSync(bytes)
  const files = new Map()
  const field = (at, length) => tar.subarray(at, at + length).toString('utf8').replace(/\0.*$/s, '')
  let at = 0
  let longName = null
  while (at + 512 <= tar.length && tar[at] !== 0) {
    const size = parseInt(field(at + 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(tar[at + 156] || 48)
    const prefix = field(at + 345, 155)
    const name = longName ?? (prefix ? `${prefix}/${field(at, 100)}` : field(at, 100))
    const body = tar.subarray(at + 512, at + 512 + size)
    longName = null
    if (type === 'x') {
      const pathRecord = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))
      if (pathRecord) longName = pathRecord[1]
    } else if (type === '0') {
      files.set(name, Buffer.from(body))
    }
    at += 512 + Math.ceil(size / 512) * 512
  }
  return files
}

/** The editor package's `<kit>-ui/` files the check reads, from a tarball's files. */
export function packageFiles(kit, files) {
  const read = (name) => files.get(`package/${kit}-ui/${name}`)?.toString('utf8') ?? null
  return { schema: read('model/schema.json'), kitUi: read('kit-ui.json') }
}

/**
 * Why `kit`'s module does not register the package's schema, as a list: the module (`parseModule`),
 * the package's `schema` text and `kitUi` text (kit-ui.json), and the lock's `pin` when there is one.
 */
export function kitProblems(kit, module, { schema, kitUi }, pin = null) {
  const problems = []
  if (!module.source) problems.push(`its module names no kit package (regenerate it with sync-kits.mjs)`)
  if (pin && module.source && (module.source.version !== pin.version || module.source.commit !== pin.commit)) {
    problems.push(`its module was generated from ${module.source.version} (${module.source.commit.slice(0, 12)}), the lock pins ${pin.version} (${pin.commit.slice(0, 12)})`)
  }
  const want = pin ?? module.source
  if (kitUi === null) problems.push('the package has no kit-ui.json')
  else if (want) {
    const shipped = JSON.parse(kitUi)
    if (shipped.version !== want.version || shipped.commit !== want.commit) problems.push(`the package is ${shipped.version} (${String(shipped.commit).slice(0, 12)}), not ${want.version} (${want.commit.slice(0, 12)})`)
  }
  if (schema === null) problems.push('the package has no model/schema.json')
  else {
    const expected = JSON.parse(schema)
    const found = JSON.parse(module.schema)
    if (module.id !== `kit.${kit}`) problems.push(`its module registers ${module.id}, not kit.${kit}`)
    if (JSON.stringify(expected) !== module.schema) {
      problems.push(`its registered schema (${found.kit} schema version ${found.schemaVersion}) is not the package's model/schema.json (${expected.kit} schema version ${expected.schemaVersion})`)
    }
  }
  return problems
}

/** The tarball of `name@version` from the first registry that serves it, checked against `integrity` (npm's own when not given). */
export async function download(name, version, integrity, fetchImpl = globalThis.fetch) {
  const list = registries()
  if (!integrity) {
    for (const registry of list) {
      try {
        const response = await fetchImpl(`${registry}${name.replace('/', '%2f')}/${version}`)
        if (!response.ok) continue
        integrity = (await response.json()).dist?.integrity
        if (integrity) break
      } catch {
        // the next registry
      }
    }
    if (!integrity) throw new Error(`no registry of ${list.join(', ')} serves ${name}@${version} (${tarballPath(name, version)})`)
  }
  return fetchPackage(list, name, version, integrity, fetchImpl)
}

async function main() {
  const { values: args } = parseArgs({ options: { lock: { type: 'string' }, kits: { type: 'string' }, modules: { type: 'string' } } })
  const modulesDir = path.resolve(args.modules ?? path.join(root, 'packages/script/kits'))
  const lock = args.lock ? readLock(path.resolve(args.lock)) : null
  const failed = []
  for (const kit of PUBLISHED_KITS) {
    let problems
    let what = kit
    try {
      const module = parseModule(fs.readFileSync(path.join(modulesDir, `${kit}.ts`), 'utf8'))
      const pin = lock ? lockPin(kit, lock[kit]) : null
      const name = pin?.editor.package ?? module.source?.name
      const version = pin?.version ?? module.source?.version
      if (!name) {
        problems = kitProblems(kit, module, { schema: null, kitUi: null })
      } else {
        what = `${name}@${version}`
        const files = args.kits
          ? {
              schema: fs.existsSync(path.join(args.kits, `${kit}-ui/model/schema.json`)) ? fs.readFileSync(path.join(args.kits, `${kit}-ui/model/schema.json`), 'utf8') : null,
              kitUi: fs.existsSync(path.join(args.kits, `${kit}-ui/kit-ui.json`)) ? fs.readFileSync(path.join(args.kits, `${kit}-ui/kit-ui.json`), 'utf8') : null,
            }
          : packageFiles(kit, readTarball(await download(name, version, pin?.editor.integrity)))
        problems = kitProblems(kit, module, files, pin)
      }
    } catch (error) {
      problems = [error.message]
    }
    if (problems.length) failed.push(`${what}: ${problems.join('; ')}`)
    else console.log(`${what}: the registered schema is the package's`)
  }
  if (failed.length) {
    console.error(`check-kit-registry: ${failed.length} kit module(s) of packages/script/kits do not register their kit package's schema:`)
    for (const line of failed) console.error(`  ${line}`)
    console.error('Regenerate them: node packages/script/scripts/sync-kits.mjs --lock <kits.lock.json> --kits <folder of the pinned <kit>-ui packages>')
    process.exit(1)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
