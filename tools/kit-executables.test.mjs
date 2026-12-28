// tools/kit-executables.mjs: the kits' headless executables a release takes from their published
// packages (release.yml, kit_executables: published), each checked against Kition's lock.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { executableKind, packageProblems, takePublished } from './kit-executables.mjs'
import { integrityOf } from '../base/tools/kit-npm.mjs'

const scratch = []
afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const temp = (name) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)))
  scratch.push(dir)
  return dir
}

/** The first bytes of an executable of `format` for `cpu`, as a linker writes them. */
function header(format, cpu) {
  if (format === 'Mach-O') {
    const bytes = Buffer.alloc(64)
    bytes.writeUInt32LE(0xfeedfacf, 0)
    bytes.writeUInt32LE(cpu === 'arm64' ? 0x0100000c : 0x01000007, 4)
    return bytes
  }
  if (format === 'ELF') {
    const bytes = Buffer.alloc(64)
    bytes.writeUInt32BE(0x7f454c46, 0)
    bytes[4] = 2
    bytes[5] = 1
    bytes.writeUInt16LE(cpu === 'arm64' ? 0xb7 : 0x3e, 18)
    return bytes
  }
  const bytes = Buffer.alloc(0x100)
  bytes.write('MZ', 0, 'latin1')
  bytes.writeUInt32LE(0x80, 0x3c)
  bytes.writeUInt32BE(0x50450000, 0x80)
  bytes.writeUInt16LE(cpu === 'arm64' ? 0xaa64 : 0x8664, 0x84)
  return bytes
}

const commit = 'a'.repeat(40)
const kitJson = '{\n  "id": "kit.note",\n  "version": "0.1.1"\n}\n'

/** A headless package `@kition/note-<platform>@0.1.1` as kit-package.yml publishes it, packed by tar; `change` edits its files first. */
function headlessPackage(platform, change = (files) => files) {
  const exe = platform.startsWith('win32') ? '.exe' : ''
  const [format, cpu] = { 'darwin-arm64': ['Mach-O', 'arm64'], 'darwin-x64': ['Mach-O', 'x64'], 'linux-x64': ['ELF', 'x64'], 'linux-arm64': ['ELF', 'arm64'], 'win32-x64': ['PE', 'x64'] }[platform]
  const files = change({
    'package.json': JSON.stringify({ name: `@kition/note-${platform}`, version: '0.1.1', kition: { kit: 'note', id: 'kit.note', version: '0.1.1', role: 'headless', platform, build: { commit } } }),
    'kit.json': kitJson,
    [`kition-note${exe}`]: header(format, cpu),
  })
  const dir = temp('kit-exec-pkg-')
  fs.mkdirSync(path.join(dir, 'package'))
  for (const [file, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'package', file), body, { mode: 0o755 })
  execFileSync('tar', ['-czf', path.join(dir, 'p.tgz'), '-C', dir, 'package'])
  return fs.readFileSync(path.join(dir, 'p.tgz'))
}

/** A lock pinning note 0.1.1 in @kition with `bytes` as its `platform` package, and the kit's checkout beside it. */
function setUp(platform, bytes) {
  const dir = temp('kit-exec-')
  const pin = (text) => ({ integrity: integrityOf(Buffer.from(text)), size: 10 })
  const lock = {
    $comment: 'test',
    note: {
      scope: '@kition',
      version: '0.1.1',
      commit,
      sdkCommit: 'b'.repeat(40),
      tesseraCommit: 'c'.repeat(40),
      fontsCommit: 'd'.repeat(40),
      editor: pin('editor'),
      platforms: { [platform]: { integrity: integrityOf(bytes), size: bytes.length } },
    },
  }
  fs.writeFileSync(path.join(dir, 'kits.lock.json'), JSON.stringify(lock))
  fs.mkdirSync(path.join(dir, 'root', 'kition-note'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'root', 'kition-note', 'kit.json'), kitJson)
  return { lock: path.join(dir, 'kits.lock.json'), kitsRoot: path.join(dir, 'root') }
}

/** A registry serving `bytes` at every tarball address. */
const serving = (bytes) => async () => new Response(bytes)

describe('kit-executables: the published kit executables a release takes', () => {
  it('reads the format and CPU of a Mach-O, ELF and PE executable', () => {
    expect(executableKind(header('Mach-O', 'arm64'))).toEqual({ format: 'Mach-O', cpu: 'arm64' })
    expect(executableKind(header('Mach-O', 'x64'))).toEqual({ format: 'Mach-O', cpu: 'x64' })
    expect(executableKind(header('ELF', 'arm64'))).toEqual({ format: 'ELF', cpu: 'arm64' })
    expect(executableKind(header('PE', 'x64'))).toEqual({ format: 'PE', cpu: 'x64' })
    expect(executableKind(Buffer.from('#!/bin/sh\necho hi\n'))).toBeNull()
  })

  it('writes each executable where the build writes it, executable, and records its package, for every platform', async () => {
    for (const [platform, target] of [['darwin-arm64', 'aarch64-apple-darwin'], ['darwin-x64', 'x86_64-apple-darwin'], ['linux-x64', 'x86_64-unknown-linux-gnu'], ['linux-arm64', 'aarch64-unknown-linux-gnu'], ['win32-x64', 'x86_64-pc-windows-msvc']]) {
      const bytes = headlessPackage(platform)
      const { lock, kitsRoot } = setUp(platform, bytes)
      const record = await takePublished({ lock, scope: '@kition', platform, target, kitsRoot, kits: ['note'], fetchImpl: serving(bytes), registryList: ['https://registry.example/'] })
      const exe = platform.startsWith('win32') ? '.exe' : ''
      const written = path.join(kitsRoot, 'kition-note', 'target', target, 'release', `kition-note${exe}`)
      expect(fs.readFileSync(written).equals(headerOf(platform)), platform).toBe(true)
      if (process.platform !== 'win32') expect(fs.statSync(written).mode & 0o777, platform).toBe(0o755)
      expect(record, platform).toEqual({ [`kition-note${exe}`]: { package: `@kition/note-${platform}`, version: '0.1.1', integrity: integrityOf(bytes), commit, sha256: crypto.createHash('sha256').update(headerOf(platform)).digest('hex') } })
    }
  })

  it('takes a kit.json checked out with CRLF line ends as the same', () => {
    const files = new Map([['package/package.json', Buffer.from(JSON.stringify({ name: '@kition/note-win32-x64', version: '0.1.1', kition: { kit: 'note', role: 'headless', platform: 'win32-x64', version: '0.1.1', build: { commit } } }))], ['package/kit.json', Buffer.from(kitJson.replace(/\n/g, '\r\n'))], ['package/kition-note.exe', header('PE', 'x64')]])
    const pin = { version: '0.1.1', commit, platforms: { 'win32-x64': { package: '@kition/note-win32-x64' } } }
    expect(packageProblems('note', pin, 'win32-x64', files, kitJson).problems).toEqual([])
  })

  it('refuses a package that is not the pinned one, and names every problem; nothing is recorded', async () => {
    const platform = 'darwin-x64'
    const target = 'x86_64-apple-darwin'
    const run = async (bytes, served = bytes, options = {}) => {
      const { lock, kitsRoot } = setUp(platform, bytes)
      return takePublished({ lock, scope: '@kition', platform, target, kitsRoot, kits: ['note'], fetchImpl: serving(served), registryList: ['https://registry.example/'], ...options })
    }
    // Other bytes than the lock's integrity.
    const good = headlessPackage(platform)
    await expect(run(good, headlessPackage(platform, (files) => ({ ...files, 'README.md': 'x' })))).rejects.toThrow('could not be downloaded')
    // Built from another commit, another platform's executable, another kit.json.
    const wrong = headlessPackage(platform, (files) => {
      const manifest = JSON.parse(files['package.json'])
      manifest.kition.build.commit = 'f'.repeat(40)
      return { ...files, 'package.json': JSON.stringify(manifest), 'kit.json': '{}\n', 'kition-note': header('Mach-O', 'arm64') }
    })
    const refused = run(wrong)
    await expect(refused).rejects.toThrow(`built from ${'f'.repeat(40)} (kition.build.commit), the lock pins ${commit}`)
    await expect(run(wrong)).rejects.toThrow("its kit.json is not note's kit.json")
    await expect(run(wrong)).rejects.toThrow('kition-note is Mach-O arm64, not Mach-O x64')
    // Another package's name, no executable.
    const renamed = headlessPackage(platform, (files) => {
      const { 'kition-note': _executable, ...rest } = files
      return { ...rest, 'package.json': files['package.json'].replace('@kition/note-darwin-x64', '@kition/note-darwin-arm64') }
    })
    await expect(run(renamed)).rejects.toThrow('it is @kition/note-darwin-arm64@0.1.1, not @kition/note-darwin-x64@0.1.1')
    await expect(run(renamed)).rejects.toThrow('it has no kition-note')
    // Another scope than the release's, a platform the lock does not pin, a Rust target not the platform's.
    await expect(run(good, good, { scope: '@kitionstage' })).rejects.toThrow("scope @kition is not the release's @kitionstage")
    await expect(run(good, good, { platform: 'linux-x64', target: 'x86_64-unknown-linux-gnu' })).rejects.toThrow('the lock pins no linux-x64 package of note 0.1.1')
    await expect(run(good, good, { target: 'aarch64-apple-darwin' })).rejects.toThrow("darwin-x64's Rust target is x86_64-apple-darwin, not aarch64-apple-darwin")
    await expect(run(good)).resolves.toMatchObject({ 'kition-note': { package: '@kition/note-darwin-x64' } })
  })
})

function headerOf(platform) {
  return { 'darwin-arm64': header('Mach-O', 'arm64'), 'darwin-x64': header('Mach-O', 'x64'), 'linux-x64': header('ELF', 'x64'), 'linux-arm64': header('ELF', 'arm64'), 'win32-x64': header('PE', 'x64') }[platform]
}
