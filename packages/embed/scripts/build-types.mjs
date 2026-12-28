#!/usr/bin/env node
// Emits the package's declarations, and those of the workspace packages they name, into
// dist/types, then points those packages' names at their emitted files, so dist needs nothing
// from the workspace. dist/index.d.ts is the entry. tsc is told where the sources of those packages
// are (`paths`), so it emits them rather than treating them as libraries.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const dist = path.join(root, 'dist')
const types = path.join(dist, 'types')
fs.rmSync(types, { recursive: true, force: true })
const { devDependencies } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const paths = Object.fromEntries(Object.keys(devDependencies).flatMap((name) => {
  const folder = fs.realpathSync(path.join(root, 'node_modules', name))
  const { exports } = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'))
  const sources = Object.entries(exports).filter(([, source]) => typeof source === 'string' && source.endsWith('.ts'))
  return sources.map(([key, source]) => [path.posix.join(name, key), [path.join(folder, source)]])
}))
const config = path.join(dist, 'tsconfig.json')
fs.mkdirSync(dist, { recursive: true })
fs.writeFileSync(config, JSON.stringify({ extends: '../tsconfig.build.json', compilerOptions: { paths } }))
const tsc = createRequire(path.join(root, 'package.json')).resolve('typescript/bin/tsc')
execFileSync(process.execPath, [tsc, '-p', config], { stdio: 'inherit' })
fs.rmSync(config)

/** The folders of the packages, in the repository and in dist/types: the SDK's, and Kition Base's (the submodule). */
const PARTS = ['packages', 'base/packages']

/** `@kition/<package>` and `@kition/<package>/<module>` → the emitted file, relative to `file`. */
const workspaceImport = /(from |import\()'@kition\/([a-z-]+)(?:\/([A-Za-z]+))?'/g
function rewrite(file) {
  const text = fs.readFileSync(file, 'utf8')
  const next = text.replace(workspaceImport, (_, lead, name, module) => {
    const target = PARTS.map((part) => path.join(types, part, name, 'src', module ?? 'index')).find((file) => fs.existsSync(`${file}.d.ts`))
    if (!target) throw new Error(`${path.relative(root, file)} names @kition/${name}${module ? `/${module}` : ''}, which was not emitted`)
    let relative = path.relative(path.dirname(file), target).split(path.sep).join('/')
    if (!relative.startsWith('.')) relative = `./${relative}`
    return `${lead}'${relative}'`
  })
  if (next !== text) fs.writeFileSync(file, next)
}
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]))
const declarations = walk(types).filter((name) => name.endsWith('.d.ts'))
for (const file of declarations) rewrite(file)

fs.writeFileSync(path.join(dist, 'index.d.ts'), "export * from './types/packages/embed/src/index'\n")
console.log('wrote dist/index.d.ts and dist/types')
