// Where tools/sdk-bundle.mjs puts a bundle: made whole beside the folder it goes to, which it then
// takes the place of. The folder is the caller's (--out), so only an empty one or an earlier bundle
// gives way, and a bundle that fails changes nothing.
import fs from 'node:fs'
import path from 'node:path'

/** What a bundle's top holds: its manifest, which names it, and the sums of its files. */
const isBundle = (folder) => {
  try {
    return fs.existsSync(path.join(folder, 'SHA256SUMS')) && JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8')).name === 'kition-sdk'
  } catch {
    return false
  }
}

/** Throws unless a bundle may take the place of `target`: nothing there, an empty folder, or an earlier bundle. */
export function checkBundleFolder(target) {
  const there = fs.lstatSync(target, { throwIfNoEntry: false })
  if (!there) return
  if (!there.isDirectory()) throw new Error(`${target} is ${there.isSymbolicLink() ? 'a link' : 'a file'}, not a folder: give --out another name`)
  if (fs.readdirSync(target).length && !isBundle(target)) throw new Error(`${target} has files in it and is no earlier SDK bundle: give --out another folder, or empty this one`)
}

/**
 * Makes a bundle with `make(folder)` in a new folder beside `target`, named as `target` is, and puts it in the
 * place of `target` once `make` is done; answers what `make` does. When it throws, `target` is as it was.
 */
export async function inPlaceOf(target, make) {
  checkBundleFolder(target)
  const parent = path.dirname(target)
  fs.mkdirSync(parent, { recursive: true })
  const work = fs.mkdtempSync(path.join(parent, '.kition-sdk-bundle-'))
  try {
    const folder = path.join(work, path.basename(target))
    fs.mkdirSync(folder)
    const made = await make(folder)
    // It took minutes: somebody may have put something there meanwhile.
    checkBundleFolder(target)
    const before = path.join(work, 'before')
    if (fs.existsSync(target)) fs.renameSync(target, before)
    try {
      fs.renameSync(folder, target)
    } catch (error) {
      if (fs.existsSync(before)) fs.renameSync(before, target)
      throw error
    }
    return made
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}
