// Where tools/sdk-bundle.mjs puts a bundle, and the archive of it: made whole beside the place they go to,
// which they then take. The place is the caller's (--out), so only an earlier bundle gives way, and only one
// that is as it was made: SHA256SUMS lists every file in it, with the sum that the file has. A bundle that
// fails changes nothing, and what it took the place of is deleted last, and only when it is still that.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** The sums of a bundle's files, at its top: a line `<sha256>  <path>` for each but itself. */
export const SUMS = 'SHA256SUMS'

export const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

/** What an archive's `<archive>.sha256` says: the sum of `file`, by the name that `archive` has. */
export const archiveSum = (file, archive) => `${sha256(file)}  ${path.basename(archive)}\n`

/** What is at `file`: a link itself, not what it leads to; undefined for nothing. */
const at = (file) => fs.lstatSync(file, { throwIfNoEntry: false })

const ELSEWHERE = 'move it elsewhere, or give --out another name'

/** Whether `text` is the manifest of a bundle. */
function ofBundle(text) {
  try {
    return JSON.parse(text).name === 'kition-sdk'
  } catch {
    return false
  }
}

/** Throws unless a bundle may take the place of `target`; `folder` is where that is now, when it was moved. */
function checkFolder(target, folder) {
  const there = at(folder)
  if (!there) return
  if (!there.isDirectory()) throw new Error(`${target} is ${there.isSymbolicLink() ? 'a link' : 'a file'}, not a folder: give --out another name`)
  const files = fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  if (!files.length) return
  const read = (file) => (at(path.join(folder, file))?.isFile() ? fs.readFileSync(path.join(folder, file), 'utf8') : '')
  const lines = read(SUMS).split('\n').map((line) => /^([0-9a-f]{64})  (.+)$/.exec(line)).filter(Boolean)
  const sums = new Map(lines.map(([, sum, file]) => [file, sum]))
  if (!sums.has('manifest.json') || !ofBundle(read('manifest.json'))) throw new Error(`${target} has files in it and is no earlier SDK bundle: give --out another folder, or empty this one`)
  for (const file of files.filter((file) => file !== SUMS)) {
    if (!sums.has(file)) throw new Error(`${path.join(target, file)} is not of the SDK bundle that is there: ${ELSEWHERE}`)
    if (!at(path.join(folder, file)).isFile() || sha256(path.join(folder, file)) !== sums.get(file)) throw new Error(`${path.join(target, file)} was changed since the SDK bundle that is there was made: ${ELSEWHERE}`)
  }
}

/** Throws unless an archive and its sum may take the place of `target` and `<target>.sha256`; `file` is where the first is now. */
function checkArchive(target, file) {
  const [archive, sum] = [at(file), at(`${file}.sha256`)]
  for (const [there, name] of [[archive, target], [sum, `${target}.sha256`]]) {
    if (there && !there.isFile()) throw new Error(`${name} is ${there.isDirectory() ? 'a folder' : 'no file'}, and the archive goes there: ${ELSEWHERE}`)
  }
  const said = sum ? fs.readFileSync(`${file}.sha256`, 'utf8') : ''
  // The sum may be there alone, for the archive is what people take.
  if (archive && said !== archiveSum(file, target)) throw new Error(`${target} is not an archive with its sum in ${path.basename(target)}.sha256: ${ELSEWHERE}`)
  if (sum && !(/^[0-9a-f]{64}$/.test(said.slice(0, 64)) && said.slice(64) === `  ${path.basename(target)}\n`)) throw new Error(`${target}.sha256 is not the sum of an archive: ${ELSEWHERE}`)
}

/** Moves `from` to `to`, where nothing is: what came there meanwhile is not written over, and that is an error. */
function move(from, to) {
  // The system puts no folder in the place of one that has something in it, and a file in the place of any other.
  if (!at(from).isDirectory() && at(to)) throw new Error(`${to} is there`)
  fs.renameSync(from, to)
}

/**
 * Makes a bundle with `make(folder)` in a new folder named as `target` is, and puts it in the place of `target` once
 * `make` is done; answers what `make` does. With `archive`, `make` writes `<folder>.tar.gz` and
 * `<folder>.tar.gz.sha256` too, and they go beside `target`. When it throws, all of them are as they were; one that
 * could not be put back is not deleted, and the error says where it is.
 */
export async function inPlaceOf(target, make, { archive = false } = {}) {
  const [parent, name] = [path.dirname(target), path.basename(target)]
  // The folder is last: once it is in its place, nothing else can fail.
  const outputs = [...(archive ? [`${name}.tar.gz`, `${name}.tar.gz.sha256`] : []), name]
  const check = (folder) => {
    checkFolder(target, path.join(folder, name))
    if (archive) checkArchive(`${target}.tar.gz`, path.join(folder, `${name}.tar.gz`))
  }
  check(parent)
  fs.mkdirSync(parent, { recursive: true })
  const work = fs.mkdtempSync(path.join(parent, '.kition-sdk-bundle-'))
  try {
    fs.mkdirSync(path.join(work, name))
    const made = await make(path.join(work, name))
    // It took minutes: somebody may have put something there meanwhile.
    check(parent)
    const earlier = fs.mkdtempSync(path.join(parent, '.kition-sdk-earlier-'))
    const [moved, placed] = [[], []]
    try {
      for (const output of outputs.filter((output) => at(path.join(parent, output)))) {
        move(path.join(parent, output), path.join(earlier, output))
        moved.push(output)
      }
      // Where nobody looks for it any more: what is in it now is what would go.
      check(earlier)
      for (const output of outputs) {
        move(path.join(work, output), path.join(parent, output))
        placed.push(output)
      }
    } catch (error) {
      for (const output of placed) {
        try {
          fs.renameSync(path.join(parent, output), path.join(work, output))
        } catch {
          // The new one stays there, so the earlier one is among those kept.
        }
      }
      const left = moved.filter((output) => {
        try {
          move(path.join(earlier, output), path.join(parent, output))
          return false
        } catch {
          return true
        }
      })
      if (left.length) throw new Error(`${error.message}\nWhat was in ${parent} could not be put back and is kept: ${left.map((output) => path.join(earlier, output)).join(', ')}`, { cause: error })
      fs.rmdirSync(earlier)
      throw error
    }
    try {
      check(earlier)
      fs.rmSync(earlier, { recursive: true })
    } catch (error) {
      console.error(`The earlier bundle is kept in ${earlier}: ${error.message}`)
    }
    return made
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}
