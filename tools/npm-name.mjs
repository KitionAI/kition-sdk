#!/usr/bin/env node
// The npm package `kition` (install/npm), the short name of @kition/cli, as
// .github/workflows/npm-name.yml publishes it: at a version of @kition/cli, depending on exactly
// that version. Nothing here publishes.
//
//   node tools/npm-name.mjs --version <version of @kition/cli> --out <empty or new folder outside this checkout>
//       writes <out>/package/ and its archive; prints { tarball, name, version, integrity }
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { integrityOf } from '../base/tools/kit-npm.mjs'
import { CLI, checkVersion } from './stage-package.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'install/npm')

/** The manifest at `version`: the package and the @kition/cli it depends on. */
export function nameManifest(manifest, version) {
  checkVersion(version)
  if (version.includes('-')) throw new Error(`${version} is a prerelease: kition follows the released ${CLI}`)
  if (JSON.stringify(Object.keys(manifest.dependencies ?? {})) !== JSON.stringify([CLI])) throw new Error(`${manifest.name} depends on ${Object.keys(manifest.dependencies ?? {}).join(', ') || 'nothing'}, not on ${CLI} alone`)
  return { ...manifest, version, dependencies: { [CLI]: version } }
}

/** Writes the package at `version` into `<out>/package` and packs it into `out`. */
export function packName({ version, out }) {
  const manifest = nameManifest(JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')), version)
  out = path.resolve(out)
  if (!path.relative(root, out).startsWith('..')) throw new Error(`${out} is in this checkout: write the package outside it`)
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} is not empty`)
  const dir = path.join(out, 'package')
  fs.mkdirSync(dir, { recursive: true })
  for (const file of ['cli.mjs', 'README.md']) fs.copyFileSync(path.join(source, file), path.join(dir, file))
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(dir, 'LICENSE'))
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  // npm is npm.cmd on Windows, which Node starts only through a shell.
  const windows = process.platform === 'win32'
  const [packed] = JSON.parse(execFileSync(windows ? 'npm.cmd' : 'npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', '..'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: windows }))
  const tarball = path.join(out, packed.filename)
  return { tarball, name: manifest.name, version, integrity: integrityOf(fs.readFileSync(tarball)) }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = (name) => {
    const value = process.argv[process.argv.indexOf(name) + 1]
    if (!process.argv.includes(name) || !value) throw new Error(`needs ${name}`)
    return value
  }
  try {
    console.log(JSON.stringify(packName({ version: flag('--version'), out: flag('--out') })))
  } catch (error) {
    console.error(`npm-name: ${error.message}`)
    process.exit(1)
  }
}
