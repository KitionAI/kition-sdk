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

/** What an operating system writes into a folder that somebody looks at, and a person may write too: no change to a bundle. */
const OF_THE_SYSTEM = new Set(['.ds_store', 'thumbs.db', 'desktop.ini'])

const ELSEWHERE = 'move it elsewhere, or give --out another name'

/** Whether `text` is the manifest of a bundle. */
function ofBundle(text) {
  try {
    return JSON.parse(text).name === 'kition-sdk'
  } catch {
    return false
  }
}

/** Whether `file` is what a bundle's SHA256SUMS calls a file of it: one name for each, from its top. */
const isName = (file) => !file.includes('\\') && file.split('/').every((part) => !['', '.', '..'].includes(part))

/**
 * Throws unless a bundle may take the place of `target`; `folder` is where that is now, when it was moved. Answers
 * the files in it that are not of its bundle and do not stand in the way (`OF_THE_SYSTEM`): they are to be kept.
 */
function checkFolder(target, folder) {
  const there = at(folder)
  if (!there) return []
  if (!there.isDirectory()) throw new Error(`${target} is ${there.isSymbolicLink() ? 'a link' : 'a file'}, not a folder: give --out another name`)
  const files = fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  if (!files.length) return []
  const read = (file) => (at(path.join(folder, file))?.isFile() ? fs.readFileSync(path.join(folder, file), 'utf8') : '')
  const lines = read(SUMS).replace(/\n$/, '').split('\n')
  const sums = new Map()
  let malformed
  for (const line of lines) {
    const [, sum, file] = /^([0-9a-f]{64})  (.+)$/.exec(line) ?? []
    if (!file || !isName(file) || sums.has(file)) malformed ??= line
    else sums.set(file, sum)
  }
  if (!sums.has('manifest.json') || !ofBundle(read('manifest.json'))) throw new Error(`${target} has files in it and is no earlier SDK bundle: give --out another folder, or empty this one`)
  if (malformed !== undefined) throw new Error(`${path.join(target, SUMS)} has a line that is no sum of a file, or of one that it has already: ${JSON.stringify(malformed.slice(0, 200))}: ${ELSEWHERE}`)
  return files.filter((file) => {
    const isFile = at(path.join(folder, file)).isFile()
    if (file === SUMS || (isFile && sums.get(file) === sha256(path.join(folder, file)))) return false
    if (isFile && OF_THE_SYSTEM.has(path.basename(file).toLowerCase())) return true
    throw new Error(sums.has(file)
      ? `${path.join(target, file)} was changed since the SDK bundle that is there was made: ${ELSEWHERE}`
      : `${path.join(target, file)} is not of the SDK bundle that is there: ${ELSEWHERE}`)
  })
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

/** Whether `file` is a file with this sum; one that cannot be read is not known to be. */
function holds(file, sum) {
  try {
    return at(file)?.isFile() === true && sha256(file) === sum
  } catch {
    return false
  }
}

/** Whether `act` did not throw. */
function done(act) {
  try {
    act()
    return true
  } catch {
    return false
  }
}

/**
 * Undoes what a bundle that failed did beside `target`, and answers a line for each thing that is not as it was.
 * `placed` has the sum of each file that this run put there: only what still has it is taken away and deleted, for
 * anything else is somebody's. An archive and its sum (`files`) are of use together: both go back from `earlier`, or
 * both stay in it.
 */
function undo({ target, earlier, placed, files }) {
  const parent = path.dirname(target)
  const said = []
  const say = (what, there) => there.length && said.push(`${what}: ${there.join(', ')}`)
  const others = []
  let ours = [...placed]
  while (ours.length) {
    const [output, sum] = ours[0]
    const [place, out] = [path.join(parent, output), path.join(earlier, `${output}.new`)]
    if (holds(place, sum)) {
      // What cannot be taken away stays with its sum, when that is there too.
      if (!done(() => fs.renameSync(place, out))) break
      // Looked at again where nobody else puts anything: only this is deleted.
      if (!holds(out, sum)) others.push(out)
      else if (!done(() => fs.rmSync(out))) say('What was made could not be deleted', [out])
    } else if (at(place)) others.push(place)
    ours = ours.slice(1)
  }
  say('What was made is still there and could not be taken away', ours.map(([output]) => path.join(parent, output)))
  say('What is not known to be of this run is kept', others)
  /** Puts back what `earlier` has of `outputs`; all of it stays there when one cannot go, or `check` refuses them. */
  const back = (outputs, check = () => {}) => {
    const gone = []
    const put = done(() => {
      for (const output of outputs.filter((output) => at(path.join(earlier, output)))) {
        move(path.join(earlier, output), path.join(parent, output))
        gone.push(output)
      }
      check()
    })
    if (!put) for (const output of gone) done(() => move(path.join(parent, output), path.join(earlier, output)))
  }
  back(files, () => checkArchive(`${target}.tar.gz`, `${target}.tar.gz`))
  back([path.basename(target)])
  say(`What was in ${parent} could not be put back and is kept`, [...files, path.basename(target)].map((output) => path.join(earlier, output)).filter((file) => at(file)))
  return said
}

/**
 * Makes a bundle with `make(folder)` in a new folder named as `target` is, and puts it in the place of `target` once
 * `make` is done; answers what `make` does. With `archive`, `make` writes `<folder>.tar.gz` and
 * `<folder>.tar.gz.sha256` too, and they go beside `target`. When it throws, all of them are as they were; what
 * could not be put back, or is not of this run, is not deleted, and the error says where it is.
 */
export async function inPlaceOf(target, make, { archive = false } = {}) {
  const [parent, name] = [path.dirname(target), path.basename(target)]
  const files = archive ? [`${name}.tar.gz`, `${name}.tar.gz.sha256`] : []
  // The folder is last: once it is in its place, nothing else can fail.
  const outputs = [...files, name]
  const check = (folder) => {
    const kept = checkFolder(target, path.join(folder, name))
    if (archive) checkArchive(`${target}.tar.gz`, path.join(folder, `${name}.tar.gz`))
    return kept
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
    /** The sum of each file that was put in its place. */
    const placed = new Map()
    try {
      const sums = new Map(files.map((file) => [file, sha256(path.join(work, file))]))
      for (const output of outputs.filter((output) => at(path.join(parent, output)))) move(path.join(parent, output), path.join(earlier, output))
      // Where nobody looks for it any more: what is in it now is what would go.
      check(earlier)
      for (const output of outputs) {
        move(path.join(work, output), path.join(parent, output))
        if (sums.has(output)) placed.set(output, sums.get(output))
      }
    } catch (error) {
      const said = undo({ target, earlier, placed, files })
      // It is empty, or the lines say what is in it.
      done(() => fs.rmdirSync(earlier))
      throw said.length ? new Error([error.message, ...said].join('\n'), { cause: error }) : error
    }
    try {
      // Before the earlier bundle goes: what is not of it goes on being where it was.
      for (const file of check(earlier)) {
        fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true })
        move(path.join(earlier, name, file), path.join(target, file))
      }
      fs.rmSync(earlier, { recursive: true })
    } catch (error) {
      console.error(`The earlier bundle is kept in ${earlier}: ${error.message}`)
    }
    return made
  } finally {
    // Not an error of its own: it would hide the one that says where something is kept.
    if (!done(() => fs.rmSync(work, { recursive: true, force: true }))) console.error(`${work} could not be deleted, and nothing needs it`)
  }
}
