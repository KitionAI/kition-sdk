// The npm package `kition`: what is packed, and that its command starts @kition/cli's launcher.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { nameManifest, packName } from './npm-name.mjs'

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'npm-name-'))
afterAll(() => fs.rmSync(work, { recursive: true, force: true }))
const VERSION = '0.2.2026122901'

describe('the npm package kition', () => {
  it('is packed at the version of the @kition/cli it depends on, with its files and nothing else', () => {
    const packed = packName({ version: VERSION, out: path.join(work, 'packed') })
    expect(packed).toMatchObject({ name: 'kition', version: VERSION, integrity: expect.stringMatching(/^sha512-/) })
    const files = execFileSync('tar', ['-tzf', path.basename(packed.tarball)], { cwd: path.dirname(packed.tarball), encoding: 'utf8' }).trim().split('\n').sort()
    expect(files).toEqual(['package/LICENSE', 'package/README.md', 'package/cli.mjs', 'package/package.json'])
    const manifest = JSON.parse(fs.readFileSync(path.join(work, 'packed/package/package.json'), 'utf8'))
    expect(manifest.version).toBe(VERSION)
    expect(manifest.dependencies).toEqual({ '@kition/cli': VERSION })
    expect(manifest.bin).toEqual({ kition: 'cli.mjs' })
  })

  it('follows released versions only, and depends on @kition/cli alone', () => {
    const manifest = { name: 'kition', version: '0.0.0', dependencies: { '@kition/cli': '0.0.0' } }
    expect(() => nameManifest(manifest, '0.2.1-stage.4')).toThrow(/prerelease/)
    expect(() => nameManifest(manifest, 'latest')).toThrow(/not a semantic version/)
    expect(() => nameManifest({ ...manifest, dependencies: { ...manifest.dependencies, other: '1.0.0' } }, VERSION)).toThrow(/@kition\/cli alone/)
    expect(() => packName({ version: VERSION, out: new URL('../install/npm/out', import.meta.url).pathname })).toThrow(/outside it/)
  })

  it('starts the launcher with the arguments, standard input and output, and ends with its status', () => {
    const modules = path.join(work, 'node_modules')
    const launcher = path.join(modules, '@kition/cli')
    fs.mkdirSync(path.join(launcher, 'dist'), { recursive: true })
    // The layout and the exports @kition/cli is published with (packages/kition/package.json publishConfig).
    const { publishConfig } = JSON.parse(fs.readFileSync(new URL('../packages/kition/package.json', import.meta.url), 'utf8'))
    fs.writeFileSync(path.join(launcher, 'package.json'), JSON.stringify({ name: '@kition/cli', version: VERSION, type: 'module', exports: publishConfig.exports }))
    fs.writeFileSync(path.join(launcher, 'dist/index.js'), "throw new Error('the library, not the launcher')\n")
    fs.writeFileSync(path.join(launcher, 'dist/cli.js'), "import fs from 'node:fs'\nprocess.stdout.write(JSON.stringify([process.argv.slice(2), fs.readFileSync(0, 'utf8')]))\nprocess.exit(7)\n")
    fs.cpSync(new URL('../install/npm', import.meta.url).pathname, path.join(modules, 'kition'), { recursive: true })
    const run = spawnSync(process.execPath, [path.join(modules, 'kition/cli.mjs'), 'mcp', '--workspace', 'a b'], { input: 'hello', encoding: 'utf8' })
    expect(run.stderr).toBe('')
    expect(JSON.parse(run.stdout)).toEqual([['mcp', '--workspace', 'a b'], 'hello'])
    expect(run.status).toBe(7)
  })
})
