#!/usr/bin/env node
/**
 * Fetches the kit packages the viewer example opens (Doc, Sheet, Slide, PDF, Note) from npm into
 * KITION_KITS_DIR (or the folder given), as `<kit>-ui/` folders, for a machine without the sibling
 * Kition checkout (CI). Each kit's editor package `@kition/<kit>` holds its `<kit>-ui/` folder; the
 * fonts the kits share come into `resources/` beside them (`base/tools/resources.mjs fetch`).
 *
 *   node examples/viewer-chat/fetch-kits.mjs [folder]
 *
 * KITION_KITS_SCOPE (default @kition) and KITION_KITS_VERSION (default 0.2.0) name the packages.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { LOCK_FILE, fetchResources } from '../../base/tools/resources.mjs'

const KITS = ['doc', 'sheet', 'slide', 'pdf', 'note']
const folder = path.resolve(process.argv[2] || process.env.KITION_KITS_DIR || 'kits')
const scope = process.env.KITION_KITS_SCOPE || '@kition'
const version = process.env.KITION_KITS_VERSION || '0.2.0'

mkdirSync(folder, { recursive: true })
for (const kit of KITS) {
  const target = path.join(folder, `${kit}-ui`)
  if (existsSync(path.join(target, 'kit.json'))) {
    console.log(`${kit}-ui: already in ${folder}`)
    continue
  }
  const scratch = mkdtempSync(path.join(tmpdir(), `kition-${kit}-`))
  try {
    const archive = execFileSync('npm', ['pack', `${scope}/${kit}@${version}`, '--ignore-scripts', '--silent'], { cwd: scratch, encoding: 'utf8' }).trim().split('\n').at(-1)
    execFileSync('tar', ['-xzf', archive, `package/${kit}-ui`], { cwd: scratch })
    rmSync(target, { recursive: true, force: true })
    renameSync(path.join(scratch, 'package', `${kit}-ui`), target)
    console.log(`${kit}-ui: ${scope}/${kit}@${version}`)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
const locks = KITS.map((kit) => path.join(folder, `${kit}-ui`, LOCK_FILE)).filter(existsSync)
if (locks.length) console.log(`resources: ${await fetchResources(locks.map((file) => JSON.parse(readFileSync(file, 'utf8'))), path.join(folder, 'resources'))} files`)
