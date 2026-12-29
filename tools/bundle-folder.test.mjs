// tools/bundle-folder.mjs, and tools/sdk-bundle.mjs with it: what is in the folder --out names is not
// lost to a bundle that is refused, fails, or takes its place.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { inPlaceOf } from './bundle-folder.mjs'

const tool = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sdk-bundle.mjs')
const scratch = []
afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const temp = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kition-bundle-folder-')))
  scratch.push(dir)
  return dir
}
/** Every file under `dir` with its text. */
const files = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
  const file = path.join(entry.parentPath, entry.name)
  return [path.relative(dir, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')]
}))
const write = (dir, contents) => {
  for (const [name, text] of Object.entries(contents)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
}
const bundle = (version) => ({ 'manifest.json': JSON.stringify({ name: 'kition-sdk', version }), SHA256SUMS: '', 'npm/sdk.tgz': version })

describe('the folder an SDK bundle is put in', () => {
  it('sdk-bundle --out refuses a folder that has something else in it, and touches nothing', () => {
    const dir = temp()
    const mine = { 'out/notes/mine.txt': 'mine', 'out/manifest.json': '{"name":"my-app"}', 'out/SHA256SUMS': '' }
    write(dir, mine)
    const khp = temp()
    write(khp, { 'spec/index.md': '' })
    const ran = spawnSync(process.execPath, [tool, '--out', path.join(dir, 'out'), '--no-kits', '--standard', khp], { encoding: 'utf8' })
    expect(ran.status).not.toBe(0)
    expect(ran.stderr).toContain('has files in it and is no earlier SDK bundle')
    expect(files(dir)).toEqual(mine)
    expect(fs.readdirSync(dir)).toEqual(['out'])
  })

  it('keeps an earlier bundle when the inputs of a new one are not there, or it fails halfway', async () => {
    const dir = temp()
    write(path.join(dir, 'out'), bundle('0.1.0'))
    const ran = spawnSync(process.execPath, [tool, '--out', path.join(dir, 'out'), '--lock', path.join(dir, 'no.lock.json')], { encoding: 'utf8' })
    expect(ran.status).not.toBe(0)
    expect(ran.stderr).toContain('no kit lock at')
    const halfway = inPlaceOf(path.join(dir, 'out'), (folder) => {
      write(folder, { 'npm/sdk.tgz': '0.2.0' })
      throw new Error('a build failed')
    })
    await expect(halfway).rejects.toThrow('a build failed')
    expect(files(path.join(dir, 'out'))).toEqual(bundle('0.1.0'))
    expect(fs.readdirSync(dir)).toEqual(['out'])
  })

  it('puts a finished bundle in place of an earlier one, an empty folder or none, whole and under its name', async () => {
    const dir = temp()
    write(path.join(dir, 'earlier'), { ...bundle('0.1.0'), 'npm/old.tgz': 'old' })
    fs.mkdirSync(path.join(dir, 'empty'))
    for (const name of ['earlier', 'empty', 'new/folder']) {
      const target = path.join(dir, name)
      const made = await inPlaceOf(target, (folder) => {
        expect(path.basename(folder)).toBe(path.basename(target))
        expect(fs.existsSync(path.join(target, 'npm/old.tgz'))).toBe(name === 'earlier')
        write(folder, bundle('0.2.0'))
        return name
      })
      expect(made).toBe(name)
      expect(files(target)).toEqual(bundle('0.2.0'))
      expect(fs.readdirSync(path.dirname(target)).filter((entry) => entry.startsWith('.'))).toEqual([])
    }
  })

  it('refuses a file, a link, and what somebody put there while the bundle was made', async () => {
    const dir = temp()
    write(dir, { file: 'mine', 'kept/mine.txt': 'mine' })
    const make = (folder) => write(folder, bundle('0.2.0'))
    await expect(inPlaceOf(path.join(dir, 'file'), make)).rejects.toThrow('is a file, not a folder')
    if (process.platform !== 'win32') {
      fs.symlinkSync(path.join(dir, 'kept'), path.join(dir, 'link'))
      await expect(inPlaceOf(path.join(dir, 'link'), make)).rejects.toThrow('is a link, not a folder')
      fs.unlinkSync(path.join(dir, 'link'))
    }
    const target = path.join(dir, 'out')
    await expect(inPlaceOf(target, (folder) => (make(folder), write(target, { 'mine.txt': 'mine' })))).rejects.toThrow('has files in it')
    expect(files(dir)).toEqual({ file: 'mine', 'kept/mine.txt': 'mine', 'out/mine.txt': 'mine' })
  })
})
