#!/usr/bin/env node
// Checks the packed DeepSeek Harness plugin against the packed kition packages it is published
// with (.github/workflows/release.yml: the release's copies, under @kition or a rehearsal's scope),
// and installs it as a person's DeepSeek Harness does. Nothing is published: the packages are
// served from a local registry in a folder of its own.
//
//   node tools/check-dsh-plugin-package.mjs --plugin <dsh-kits.tgz> --launcher <cli.tgz>
//        --platforms <folder holding this platform's package's archive> [--kition-version <version>]
//
// The scope is the plugin's: <scope>/dsh-kits (@kition/dsh-kits, or a rehearsal's
// @kitionstage/dsh-kits that tools/stage-package.mjs made).
// - <scope>/dsh-kits depends on <scope>/cli at exactly its own version, and on nothing else;
// - <scope>/cli is that version and depends, optionally, on <scope>/cli-<platform> at that version
//   for platforms of packages/kition/src/platforms.json, this platform among them; the archive of
//   this platform's package is in <platforms> (any file name: each archive there is known by its
//   manifest), and so is any other platform's there, each at the version;
// - `npm install <scope>/dsh-kits` from those archives (as `dsh plugin add <scope>/dsh-kits`
//   installs it, with optional dependencies) brings this platform's kition, which the plugin finds
//   (lib/kition.mjs bundledKition) and which answers --version with the kition version (the
//   plugin's own unless --kition-version names another: a rehearsal's packages are
//   <version>-stage.<n>, its kition says <version>) and has the gateway command; the installed
//   plugin starts it with KITION_NPM_SCOPE=<scope> for a scope other than @kition (kitionEnv), and
//   with the environment as it is for @kition. The local registry is the install's only one
//   (test/registry.mjs hermeticInstallEnv: none of the runner's npm settings, cache or store), it
//   must have served the plugin, the launcher and this platform's package, and the kition
//   installed must be byte for byte the one packed: npm's own packages of the same names and
//   version never stand in.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifestOf = (archive) => JSON.parse(execFileSync('tar', ['-xzOf', path.basename(archive), 'package/package.json'], { cwd: path.dirname(archive), encoding: 'utf8' }))
const PLATFORMS = Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'packages/kition/src/platforms.json'), 'utf8'))).filter((key) => !key.startsWith('$'))
const here = `${process.platform}-${process.arch}`

/** The plugin's scope and names, from its archive: { scope, plugin, cli, version }. */
function namesOf(plugin) {
  const { name, version } = manifestOf(plugin)
  const scope = /^(@[a-z0-9][a-z0-9-]*)\/dsh-kits$/.exec(name ?? '')?.[1]
  assert.ok(scope, `the plugin is ${name}, not <scope>/dsh-kits`)
  return { scope, plugin: name, cli: `${scope}/cli`, version }
}

/** The archives in `folder` by their package's name. */
function archivesByName(folder) {
  return Object.fromEntries(fs.readdirSync(folder).filter((file) => file.endsWith('.tgz')).map((file) => [manifestOf(path.join(folder, file)).name, path.join(folder, file)]))
}

/** The checks of the manifests alone; answers the version. */
export function checkManifests({ plugin, launcher, platforms }) {
  const names = namesOf(plugin)
  const { version } = names
  const pluginManifest = manifestOf(plugin)
  const launcherManifest = manifestOf(launcher)
  assert.deepEqual(pluginManifest.dependencies, { [names.cli]: version }, `${names.plugin} depends on ${names.cli} at exactly its own version, and on nothing else`)
  assert.equal(launcherManifest.name, names.cli, `the launcher is ${launcherManifest.name}, not ${names.cli}, which ${names.plugin} depends on`)
  assert.equal(launcherManifest.version, version, `${names.cli} is ${launcherManifest.version}; ${names.plugin} needs ${version}`)
  const optional = Object.entries(launcherManifest.optionalDependencies ?? {})
  for (const [name, at] of optional) {
    assert.ok(name.startsWith(`${names.cli}-`) && PLATFORMS.includes(name.slice(names.cli.length + 1)), `${names.cli} depends on ${name}, not ${names.cli}-<platform>`)
    assert.equal(at, version, `${names.cli} depends on ${name} at ${at}, not at its version ${version}`)
  }
  assert.ok(optional.some(([name]) => name === `${names.cli}-${here}`), `${names.cli} carries no kition for this platform, ${here}`)
  const found = archivesByName(platforms)
  assert.ok(found[`${names.cli}-${here}`], `${platforms}: no archive of ${names.cli}-${here}`)
  for (const [name, archive] of Object.entries(found)) {
    if (!name.startsWith(`${names.cli}-`)) continue
    assert.ok(optional.some(([dependency]) => dependency === name), `${archive} is ${name}, which ${names.cli} does not depend on`)
    assert.equal(manifestOf(archive).version, version, `${archive} is ${name}@${manifestOf(archive).version}, not ${version}`)
  }
  return version
}

/** Installs the plugin by name from the archives, as DeepSeek Harness does, and runs its kition. */
export async function checkInstall({ plugin, launcher, platforms }, version, { kitionVersion = version } = {}) {
  const { assertServed, hermeticInstallEnv, startRegistry } = await import(pathToFileURL(path.join(root, 'plugins/deepseek-harness/kition-kits/test/registry.mjs')).href)
  const names = namesOf(plugin)
  const platformName = `${names.cli}-${here}`
  const platformArchive = archivesByName(platforms)[platformName]
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kition-dsh-package-')))
  try {
    const served = path.join(scratch, 'registry')
    fs.mkdirSync(served)
    fs.copyFileSync(plugin, path.join(served, 'plugin.tgz'))
    fs.copyFileSync(launcher, path.join(served, 'launcher.tgz'))
    fs.copyFileSync(platformArchive, path.join(served, 'platform.tgz'))
    const registry = await startRegistry(served)
    try {
      const project = path.join(scratch, 'profile')
      fs.mkdirSync(project)
      fs.writeFileSync(path.join(project, 'package.json'), '{"private":true}\n')
      // The local registry is the install's only one, and nothing of the runner's npm settings,
      // cache or store is read: packages of the same names and version from another registry
      // must never stand in for these.
      const env = hermeticInstallEnv(scratch, registry.url)
      // Not execFileSync: the registry answers from this process, whose event loop must go on.
      await new Promise((resolve, reject) => {
        const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund', '--no-update-notifier', `${names.plugin}@${version}`], { cwd: project, env, stdio: 'inherit', shell: process.platform === 'win32' })
        child.on('error', reject)
        child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`npm install exited with status ${code}`))))
      })
      const installed = path.join(project, 'node_modules', names.plugin)
      const { bundledKition, CLI_PACKAGE, kitionEnv } = await import(pathToFileURL(path.join(installed, 'lib/kition.mjs')).href)
      assert.equal(CLI_PACKAGE, names.cli, `the installed plugin looks for its kition in ${CLI_PACKAGE}, not ${names.cli}`)
      const found = bundledKition({ from: installed })
      assert.ok(found.file, `the installed plugin finds no kition of its own: ${JSON.stringify(found)}`)
      // The kits its kition installs: its own scope's (none named: @kition's), unless the person names one.
      assert.deepEqual(kitionEnv({}), names.scope === '@kition' ? {} : { KITION_NPM_SCOPE: names.scope }, 'the environment the installed plugin starts its kition with')
      assert.deepEqual(kitionEnv({ KITION_NPM_SCOPE: '@other' }), { KITION_NPM_SCOPE: '@other' })
      // The registry served the plugin, the launcher and this platform's package, and the kition
      // installed is byte for byte the one packed in it.
      assertServed(registry.requests, [names.plugin, names.cli, platformName])
      const packed = execFileSync('tar', ['-xzOf', path.basename(platformArchive), `package/bin/${path.basename(found.file)}`], { cwd: path.dirname(platformArchive), maxBuffer: 1 << 30 })
      assert.ok(packed.equals(fs.readFileSync(found.file)), `${found.file} is not the kition packed in ${platformArchive}`)
      const said = execFileSync(found.file, ['--version'], { encoding: 'utf8' })
      assert.ok(said.startsWith(`kition ${kitionVersion} `), `${found.file} --version: ${said}; expected kition ${kitionVersion}`)
      assert.match(execFileSync(found.file, ['gateway', '--help'], { encoding: 'utf8' }), /kition gateway/)
      return found.file
    } finally {
      await registry.stop()
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flags = {}
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i += 2) flags[argv[i].replace(/^--/, '')] = argv[i + 1]
  try {
    if (!flags.plugin || !flags.launcher || !flags.platforms) throw new Error('usage: check-dsh-plugin-package.mjs --plugin <tgz> --launcher <tgz> --platforms <folder> [--kition-version <version>]')
    const archives = { plugin: path.resolve(flags.plugin), launcher: path.resolve(flags.launcher), platforms: path.resolve(flags.platforms) }
    const version = checkManifests(archives)
    const kitionVersion = flags['kition-version'] ?? version
    const kition = await checkInstall(archives, version, { kitionVersion })
    const { plugin, cli } = namesOf(archives.plugin)
    console.log(`PASS ${plugin} ${version} installs ${cli} ${version} and this platform's kition ${kitionVersion} (${kition}), which has the gateway command`)
  } catch (error) {
    process.stderr.write(`check-dsh-plugin-package: ${error.message}\n`)
    process.exit(1)
  }
}
