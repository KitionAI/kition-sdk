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
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { lockPin, readLock } from '../base/tools/kit-lock.mjs'
import { download, parseModule, readTarball } from '../base/tools/kit-package-files.mjs'
import { PUBLISHED_KITS } from '../base/tools/published-kits.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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
