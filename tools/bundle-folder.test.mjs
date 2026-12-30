// tools/bundle-folder.mjs, and tools/sdk-bundle.mjs with it: what is in the folder --out names is not
// lost to a bundle that is refused, fails, or takes its place.
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { archiveSum, inPlaceOf } from './bundle-folder.mjs'

const tool = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sdk-bundle.mjs')
const scratch = []
afterEach(() => {
  vi.restoreAllMocks()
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
/** A bundle's files, with `more`: its SHA256SUMS lists them all. */
const bundle = (version, more = {}) => {
  const contents = { 'manifest.json': JSON.stringify({ name: 'kition-sdk', version }), 'npm/sdk.tgz': version, ...more }
  const sum = (text) => crypto.createHash('sha256').update(text).digest('hex')
  return { ...contents, SHA256SUMS: Object.entries(contents).map(([file, text]) => `${sum(text)}  ${file}\n`).join('') }
}
/** Makes a bundle with its archive, whose text is the version. */
const archived = (version) => (folder) => {
  write(folder, bundle(version))
  fs.writeFileSync(`${folder}.tar.gz`, version)
  fs.writeFileSync(`${folder}.tar.gz.sha256`, archiveSum(`${folder}.tar.gz`, `${folder}.tar.gz`))
}
/** Runs `then` right after the nth rename in the folder tool, with what it renamed. */
const afterRename = (nth, then) => {
  const rename = fs.renameSync
  let count = 0
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to)
    if (++count === nth) then(from, to)
  })
}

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
    write(path.join(dir, 'earlier'), bundle('0.1.0', { 'npm/old.tgz': 'old' }))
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

  it('refuses an earlier bundle that a file was added to or changed in, and names the file', async () => {
    const make = vi.fn()
    for (const [change, says] of [
      [{ 'examples/notes.txt': 'mine' }, 'examples/notes.txt is not of the SDK bundle that is there'],
      [{ 'npm/sdk.tgz': 'mine' }, 'npm/sdk.tgz was changed since'],
      [{ SHA256SUMS: '' }, 'is no earlier SDK bundle'],
    ]) {
      const dir = temp()
      const mine = { ...bundle('0.1.0'), ...change }
      write(path.join(dir, 'out'), mine)
      await expect(inPlaceOf(path.join(dir, 'out'), make)).rejects.toThrow(says)
      expect(files(path.join(dir, 'out'))).toEqual(mine)
      expect(fs.readdirSync(dir)).toEqual(['out'])
    }
    expect(make).not.toHaveBeenCalled()
  })

  it('keeps what was added to the earlier bundle, or changed, while the new one was made', async () => {
    for (const change of [{ 'notes.txt': 'mine' }, { 'npm/sdk.tgz': 'mine' }]) {
      const dir = temp()
      const target = path.join(dir, 'out')
      write(target, bundle('0.1.0'))
      await expect(inPlaceOf(target, (folder) => (write(folder, bundle('0.2.0')), write(target, change)))).rejects.toThrow(path.join(target, Object.keys(change)[0]))
      expect(files(target)).toEqual({ ...bundle('0.1.0'), ...change })
      expect(fs.readdirSync(dir)).toEqual(['out'])
    }
  })

  it('looks at the earlier bundle again once it is out of its place, and before it is deleted', async () => {
    const make = (folder) => write(folder, bundle('0.2.0'))
    const dir = temp()
    const target = path.join(dir, 'out')
    write(target, bundle('0.1.0'))
    // Something is written in it as it leaves: it goes back, with that.
    afterRename(1, (_, to) => write(to, { 'notes.txt': 'mine' }))
    await expect(inPlaceOf(target, make)).rejects.toThrow(`${path.join(target, 'notes.txt')} is not of the SDK bundle`)
    expect(files(target)).toEqual({ ...bundle('0.1.0'), 'notes.txt': 'mine' })
    expect(fs.readdirSync(dir)).toEqual(['out'])
    vi.restoreAllMocks()

    // As the new one takes its place: that one stays, and the earlier one is kept.
    fs.rmSync(path.join(target, 'notes.txt'))
    let earlier
    const rename = fs.renameSync
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      rename(from, to)
      if (from === target) earlier = to
      else write(earlier, { 'notes.txt': 'mine' })
    })
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    await inPlaceOf(target, make)
    expect(files(target)).toEqual(bundle('0.2.0'))
    expect(files(earlier)).toEqual({ ...bundle('0.1.0'), 'notes.txt': 'mine' })
    expect(said.mock.calls.flat().join()).toContain(`kept in ${path.dirname(earlier)}`)
  })

  it('never deletes an earlier bundle that could not be put back, and says where it is', async () => {
    const dir = temp()
    const target = path.join(dir, 'out')
    write(target, bundle('0.1.0'))
    // Another program puts something in the place while it is empty.
    let earlier
    afterRename(1, (_, to) => {
      earlier = to
      write(target, { 'theirs.txt': 'theirs' })
    })
    const failed = await inPlaceOf(target, (folder) => write(folder, bundle('0.2.0'))).then(() => null, (error) => error)
    expect(failed?.message).toContain(`could not be put back and is kept: ${earlier}`)
    expect(files(earlier)).toEqual(bundle('0.1.0'))
    expect(files(target)).toEqual({ 'theirs.txt': 'theirs' })
  })

  it('says where the earlier archive is when the new one cannot be taken out of its place again', async () => {
    const dir = temp()
    const target = path.join(dir, 'out')
    await inPlaceOf(target, archived('0.1.0'), { archive: true })
    const rename = fs.renameSync
    let earlier
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      // The new archive goes in place and is held there, and its sum cannot follow it.
      if ((from.includes('.kition-sdk-bundle-') && from.endsWith('.sha256')) || (from === `${target}.tar.gz` && fs.readFileSync(from, 'utf8') === '0.2.0')) throw new Error('EPERM')
      if (from === `${target}.tar.gz`) earlier = to
      rename(from, to)
    })
    const failed = await inPlaceOf(target, archived('0.2.0'), { archive: true }).then(() => null, (error) => error)
    expect(failed?.message).toMatch(/^EPERM\n/)
    expect(failed?.message).toContain(`could not be taken away: ${target}.tar.gz\n`)
    // An archive goes with its sum: the earlier ones are kept together, and no sum is beside another archive.
    expect(failed?.message).toContain(`could not be put back and is kept: ${earlier}, ${earlier}.sha256`)
    expect(fs.readFileSync(earlier, 'utf8')).toBe('0.1.0')
    expect(fs.readFileSync(`${earlier}.sha256`, 'utf8')).toBe(archiveSum(earlier, `${target}.tar.gz`))
    expect(fs.existsSync(`${target}.tar.gz.sha256`)).toBe(false)
    expect(files(target)).toEqual(bundle('0.1.0'))
  })

  it('takes away only what it put there: an archive that somebody put in its place stays, and is named', async () => {
    const dir = temp()
    const target = path.join(dir, 'out')
    await inPlaceOf(target, archived('0.1.0'), { archive: true })
    const rename = fs.renameSync
    let kept
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (from === target) kept = path.dirname(to)
      if (to === target && from.includes('.kition-sdk-bundle-')) {
        // The new archive and its sum are in place. Another program writes an archive of its own, and the folder fails.
        fs.writeFileSync(`${target}.tar.gz`, 'theirs')
        throw new Error('the disk is full')
      }
      rename(from, to)
    })
    const failed = await inPlaceOf(target, archived('0.2.0'), { archive: true }).then(() => null, (error) => error)
    expect(failed?.message).toMatch(/^the disk is full\n/)
    expect(failed?.message).toContain(`not known to be of this run is kept: ${target}.tar.gz\n`)
    expect(failed?.message).toContain(`could not be put back and is kept: ${path.join(kept, 'out.tar.gz')}, ${path.join(kept, 'out.tar.gz.sha256')}`)
    // The sum of the archive that is gone went with it.
    const { [`${path.basename(kept)}/out.tar.gz`]: archive, [`${path.basename(kept)}/out.tar.gz.sha256`]: sum, ...there } = files(dir)
    expect([archive, sum]).toEqual(['0.1.0', archiveSum(path.join(kept, 'out.tar.gz'), `${target}.tar.gz`)])
    expect(there).toEqual({ 'out.tar.gz': 'theirs', ...Object.fromEntries(Object.entries(bundle('0.1.0')).map(([file, text]) => [`out/${file}`, text])) })
  })

  it('never puts the sum of an earlier archive beside one that is not its own', async () => {
    const dir = temp()
    const target = path.join(dir, 'out')
    const was = async () => {
      await inPlaceOf(target, archived('0.1.0'), { archive: true })
      return files(dir)
    }
    const rename = fs.renameSync
    // The earlier sum cannot leave its place: its archive goes back to it.
    const first = await was()
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (from === `${target}.tar.gz.sha256`) throw new Error('EPERM')
      rename(from, to)
    })
    await expect(inPlaceOf(target, archived('0.2.0'), { archive: true })).rejects.toThrow(/^EPERM$/)
    expect(files(dir)).toEqual(first)
    vi.restoreAllMocks()

    // A sum was there alone. The new archive stays, held: the earlier sum does not go beside it.
    fs.rmSync(`${target}.tar.gz`)
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === target && from.includes('.kition-sdk-bundle-')) throw new Error('the disk is full')
      if (from === `${target}.tar.gz`) throw new Error('EPERM')
      rename(from, to)
    })
    const failed = await inPlaceOf(target, archived('0.2.0'), { archive: true }).then(() => null, (error) => error)
    expect(failed?.message).toContain(`could not be taken away: ${target}.tar.gz, ${target}.tar.gz.sha256\n`)
    expect(failed?.message).toMatch(/is kept: .*out\.tar\.gz\.sha256$/)
    expect(fs.readFileSync(`${target}.tar.gz`, 'utf8')).toBe('0.2.0')
    expect(fs.readFileSync(`${target}.tar.gz.sha256`, 'utf8')).toBe(archiveSum(`${target}.tar.gz`, `${target}.tar.gz`))
  })

  it('says what went wrong, and where the earlier bundle is, also when its own folder cannot be deleted', async () => {
    const dir = temp()
    const target = path.join(dir, 'out')
    write(target, bundle('0.1.0'))
    let earlier
    afterRename(1, (_, to) => {
      earlier = to
      write(target, { 'theirs.txt': 'theirs' })
    })
    const rm = fs.rmSync
    const held = vi.spyOn(fs, 'rmSync').mockImplementation((file, options) => {
      if (String(file).includes('.kition-sdk-bundle-')) throw new Error('EBUSY')
      rm(file, options)
    })
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failed = await inPlaceOf(target, (folder) => write(folder, bundle('0.2.0'))).then(() => null, (error) => error)
    expect(held).toHaveBeenCalled()
    expect(failed?.message).toContain(`could not be put back and is kept: ${earlier}`)
    expect(said.mock.calls.flat().join()).toContain('.kition-sdk-bundle-')
    expect(files(earlier)).toEqual(bundle('0.1.0'))
  })

  it('takes the place of an earlier bundle that somebody looked at, and keeps what the system or a person wrote there', async () => {
    const dir = temp()
    const target = path.join(dir, 'out')
    const views = { '.DS_Store': 'view', 'npm/Thumbs.db': 'view', 'npm/desktop.ini': 'mine', 'old/Desktop.ini': 'mine' }
    write(target, { ...bundle('0.1.0', { 'old/kit.json': '{}' }), ...views })
    for (const version of ['0.2.0', '0.3.0']) {
      await inPlaceOf(target, (folder) => write(folder, bundle(version)))
      expect(files(target)).toEqual({ ...bundle(version), ...views })
      expect(fs.readdirSync(dir)).toEqual(['out'])
    }
    // One that the bundle came with is of the bundle, and goes with it.
    const came = path.join(dir, 'came')
    write(came, bundle('0.1.0', { 'npm/Thumbs.db': 'made' }))
    await inPlaceOf(came, (folder) => write(folder, bundle('0.2.0')))
    expect(files(came)).toEqual(bundle('0.2.0'))
    // Where the new bundle has something in its place, the earlier one stays whole, and it is said where.
    const taken = path.join(dir, 'taken')
    write(taken, { ...bundle('0.1.0'), 'npm/desktop.ini': 'mine' })
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    await inPlaceOf(taken, (folder) => write(folder, bundle('0.2.0', { 'npm/desktop.ini': 'made' })))
    expect(files(taken)).toEqual(bundle('0.2.0', { 'npm/desktop.ini': 'made' }))
    const [, earlier] = /kept in (.+?): /.exec(said.mock.calls.flat().join())
    expect(files(path.join(earlier, 'taken'))).toEqual({ ...bundle('0.1.0'), 'npm/desktop.ini': 'mine' })
    // A folder that has only such a file is no bundle.
    write(path.join(dir, 'mine'), { 'desktop.ini': 'mine' })
    await expect(inPlaceOf(path.join(dir, 'mine'), vi.fn())).rejects.toThrow('has files in it and is no earlier SDK bundle')
    expect(files(path.join(dir, 'mine'))).toEqual({ 'desktop.ini': 'mine' })
    // Somebody's folder of that name is somebody's.
    write(came, { '.DS_Store/mine.txt': 'mine' })
    await expect(inPlaceOf(came, vi.fn())).rejects.toThrow('.DS_Store/mine.txt is not of the SDK bundle that is there')
  })

  it('refuses an earlier bundle whose SHA256SUMS has a line that is no sum, and names the line', async () => {
    const good = bundle('0.1.0')
    const first = good.SHA256SUMS.split('\n')[0]
    const [sum] = first.split(' ')
    const spelled = ['./manifest.json', 'npm/../manifest.json', './/manifest.json', 'npm//sdk.tgz', 'npm\\sdk.tgz', '../out/manifest.json', '/manifest.json', 'npm/'].map((file) => `${sum}  ${file}`)
    for (const line of ['mine', first.replace('  ', ' '), first.toUpperCase(), `${first}\r`, first, '', ...spelled]) {
      const dir = temp()
      const mine = { ...good, SHA256SUMS: `${good.SHA256SUMS}${line}\n` }
      write(path.join(dir, 'out'), mine)
      await expect(inPlaceOf(path.join(dir, 'out'), vi.fn())).rejects.toThrow(`SHA256SUMS has a line that is no sum of a file, or of one that it has already: ${JSON.stringify(line)}`)
      expect(files(path.join(dir, 'out'))).toEqual(mine)
    }
  })

  it('takes any name for the folder, and takes its place again and again', async () => {
    const dir = temp()
    for (const name of ['before', 'Before', 'new', 'earlier']) {
      for (const version of ['0.1.0', '0.2.0', '0.3.0']) await inPlaceOf(path.join(dir, name), (folder) => write(folder, bundle(version)))
      expect(files(path.join(dir, name))).toEqual(bundle('0.3.0'))
    }
    expect(fs.readdirSync(dir).filter((entry) => entry.startsWith('.'))).toEqual([])
  })

  it('puts the archive and its sum in place with the folder, all of them or none', async () => {
    const dir = temp()
    const target = path.join(dir, 'out')
    const make = (version) => (folder) => {
      write(folder, bundle(version))
      fs.writeFileSync(`${folder}.tar.gz`, version)
      fs.writeFileSync(`${folder}.tar.gz.sha256`, archiveSum(`${folder}.tar.gz`, `${folder}.tar.gz`))
    }
    await inPlaceOf(target, make('0.1.0'), { archive: true })
    await inPlaceOf(target, make('0.2.0'), { archive: true })
    const second = files(dir)
    expect(second['out.tar.gz']).toBe('0.2.0')
    expect(second['out.tar.gz.sha256']).toMatch(/^[0-9a-f]{64}  out\.tar\.gz\n$/)
    expect(fs.readdirSync(dir).sort()).toEqual(['out', 'out.tar.gz', 'out.tar.gz.sha256'])

    // The archive could not be made, or the folder's place was taken: the three are as they were.
    await expect(inPlaceOf(target, (folder) => write(folder, bundle('0.3.0')), { archive: true })).rejects.toThrow()
    expect(files(dir)).toEqual(second)
    const rename = fs.renameSync
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === target && !fs.readFileSync(path.join(from, 'npm/sdk.tgz'), 'utf8').includes('0.2.0')) throw new Error('the disk is full')
      rename(from, to)
    })
    await expect(inPlaceOf(target, make('0.3.0'), { archive: true })).rejects.toThrow('the disk is full')
    expect(files(dir)).toEqual(second)
    vi.restoreAllMocks()

    // A file that is no archive of a bundle, though it has the name, is a person's.
    const never = vi.fn()
    write(dir, { 'out.tar.gz': 'mine' })
    await expect(inPlaceOf(target, never, { archive: true })).rejects.toThrow('out.tar.gz is not an archive with its sum')
    fs.rmSync(path.join(dir, 'out.tar.gz'))
    write(dir, { 'out.tar.gz.sha256': 'mine' })
    await expect(inPlaceOf(target, never, { archive: true })).rejects.toThrow('out.tar.gz.sha256 is not the sum of an archive')
    expect(never).not.toHaveBeenCalled()
  })

  it('sdk-bundle reads its inputs, and looks at every place it writes to, before it builds', () => {
    const dir = temp()
    write(dir, { 'khp/spec/index.md': '', 'cut.lock.json': '{ "note": {', 'poor.lock.json': '{ "note": {} }' })
    write(path.join(dir, 'out'), bundle('0.1.0'))
    fs.mkdirSync(path.join(dir, 'out.tar.gz'))
    // No program is found: a build could not begin, and would be the error.
    const said = (...args) => {
      const ran = spawnSync(process.execPath, [tool, '--out', path.join(dir, 'out'), '--standard', path.join(dir, 'khp'), ...args], { encoding: 'utf8', env: { ...process.env, PATH: '' } })
      expect(ran.status).not.toBe(0)
      expect(ran.stderr).not.toContain('ENOENT')
      return ran.stderr
    }
    for (const lock of ['cut.lock.json', 'poor.lock.json']) expect(said('--kits', 'note', '--lock', path.join(dir, lock))).toContain(`the kit lock ${path.join(dir, lock)} cannot be taken`)
    expect(said('--no-kits', '--archive')).toContain('out.tar.gz is a folder, and the archive goes there')
    fs.mkdirSync(path.join(dir, 'bin'))
    write(path.join(dir, 'bin'), { 'handshakes.json': '{}' })
    expect(said('--no-kits', '--bin', path.join(dir, 'bin'), '--platform', 'linux-x64')).toContain('has no kition-kits')
    expect(files(path.join(dir, 'out'))).toEqual(bundle('0.1.0'))
  })
})
