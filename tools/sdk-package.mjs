#!/usr/bin/env node
// The two npm packages merged from the ten TypeScript library packages, each library a subpath:
// @kition/sdk (packages/sdk) holds all ten, @kition/base (packages/base) the five a kit is built on,
// those tools/base-and-sdk.json puts in the base. This module is the one mapping from the ten names to
// the subpaths; tools/build-sdk.mjs builds both packages by it, and tools/sdk-package.test.mjs checks
// their package.json against it.
//
//   node tools/sdk-package.mjs            print the mappings (old specifier -> new specifier)
//   node tools/sdk-package.mjs --write    write both packages' exports, bin and sideEffects
//   node tools/sdk-package.mjs --check    exit 1 when a package.json differs from them
//
// The ten packages are private workspace packages, never published on their own; each subpath
// mirrors one of their exports (their publishConfig.exports).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

/** The SDK's package, and the package a kit is built on. */
export const SDK = '@kition/sdk'
export const BASE = '@kition/base'

/**
 * Each library package: its npm name, its folder under packages/, the subpath it becomes, and its
 * build group. `standalone` packages are built self-contained, so a page needs no bundler setup
 * (as @kition/embed does); they are built together. `lib` packages share their chunks, so a page
 * or a host app that imports @kition/sdk/kdm, /sync, /script and /extensions holds one KDM.
 * `node` marks a package for Node only. `sdkOnly` gives subpaths @kition/sdk has beyond the old
 * package's exports, each with its source and group: @kition/sdk/script/standalone is the object
 * model built self-contained (every generated kit registered) for a page without a bundler.
 */
export const PARTS = [
  // @kition/embed's workspace exports name its dist (its declarations are built by its own script):
  // its source is its Vite entry.
  { name: '@kition/embed', dir: 'embed', subpath: 'embed', group: 'standalone', sources: { '.': './src/index.ts' } },
  { name: '@kition/embed-server', dir: 'embed-server', subpath: 'embed/server', group: 'lib', node: true },
  { name: '@kition/sync', dir: 'sync', subpath: 'sync', group: 'lib' },
  { name: '@kition/script', dir: 'script', subpath: 'script', group: 'lib', sdkOnly: { './standalone': { source: './src/standalone.ts', group: 'standalone', file: './dist/index.js' } } },
  { name: '@kition/extensions', dir: 'extensions', subpath: 'extensions', group: 'lib' },
  { name: '@kition/kdm', dir: 'kdm', subpath: 'kdm', group: 'lib' },
  { name: '@kition/kit-editor', dir: 'kit-editor', subpath: 'editor', group: 'lib' },
  { name: '@kition/kit-host', dir: 'kit-host', subpath: 'host', group: 'lib' },
  { name: '@kition/kit-dev-host', dir: 'kit-dev-host', subpath: 'dev-host', group: 'lib' },
  { name: '@kition/kit-ui-protocol', dir: 'kit-ui-protocol', subpath: 'protocol', group: 'lib' },
]

const inBase = new Set(readJson(path.join(root, 'tools/base-and-sdk.json')).base)

/**
 * The merged packages: the name, the folder under packages/ and the parts of each. The functions below
 * that take one are for @kition/sdk unless told otherwise.
 */
export const SDK_PACKAGE = { name: SDK, dir: 'sdk', parts: PARTS }
export const BASE_PACKAGE = { name: BASE, dir: 'base', parts: PARTS.filter(({ dir }) => inBase.has(`packages/${dir}`)) }
export const MERGED = [SDK_PACKAGE, BASE_PACKAGE]

/** The merged package a tool is asked for by its folder (`sdk`, `base`); throws for another. */
export function mergedPackage(dir) {
  const merged = MERGED.find((candidate) => candidate.dir === dir)
  if (!merged) throw new Error(`no merged package ${dir}: ${MERGED.map((candidate) => candidate.dir).join(' or ')}`)
  return merged
}

/** Executables a package carries (its package.json `bin`), with the source each is built from. */
export const BINS = { 'kition-embed-server': { dir: 'embed-server', source: 'src/cli.ts' } }

/** The Tessera package the editor imports, an optional peer of both. */
export const TESSERA = '@kition/tessera'

/** Whether `specifier` names @kition/tessera or one of its subpaths, which both leave to the consumer's Tessera. */
export const isTessera = (specifier) => specifier === TESSERA || specifier.startsWith(`${TESSERA}/`)

/** The package a bare specifier names: `@scope/name` or `name`. */
export const packageOf = (specifier) => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/')

/** The part an old package name is, or undefined. */
export const partOf = (name) => PARTS.find((part) => part.name === name)

/**
 * `specifier` as `merged` names it (`@kition/kit-editor/styles.css` -> `@kition/sdk/editor/styles.css`,
 * a library it does not hold as @kition/sdk does), or null when it names none of the ten packages.
 */
export function sdkSpecifier(specifier, merged = SDK_PACKAGE) {
  if (typeof specifier !== 'string' || !specifier.startsWith('@kition/')) return null
  const part = partOf(packageOf(specifier))
  if (!part) return null
  return `${merged.parts.includes(part) ? merged.name : SDK}/${part.subpath}${specifier.slice(part.name.length)}`
}

/** The ten packages' names, longest first. */
const OLD_NAMES = PARTS.map((part) => part.name).sort((a, b) => b.length - a.length)

/** A library package's name anywhere in text (a comment, a message, a usage line); a subpath after it stays. */
const OLD_NAME = new RegExp(`@kition/(?:${OLD_NAMES.map((name) => name.slice('@kition/'.length)).join('|')})(?![\\w-])`, 'g')

/**
 * `text` with every library package's name as `merged` names it (`@kition/kit-dev-host/mode-smoke`
 * -> `@kition/sdk/dev-host/mode-smoke`): what the build does to the comments, messages and
 * declarations it emits, by the same mapping as its specifiers (sdkSpecifier).
 */
export function renameOldNames(text, merged = SDK_PACKAGE) {
  return text.replace(OLD_NAME, (name) => sdkSpecifier(name, merged))
}

/** The old package names left in `text`: [{ name, line }]. */
export function oldNamesIn(text) {
  const found = []
  for (const match of text.matchAll(OLD_NAME)) {
    found.push({ name: match[0], line: text.slice(0, match.index).split('\n').length })
  }
  return found
}

export const manifestOf = (part) => readJson(path.join(root, 'packages', part.dir, 'package.json'))

/** Where a part's built JavaScript of `group` (default its own) goes, relative to the merged package's dist. */
export function jsBase(part, group = part.group) {
  if (group !== 'standalone') return `lib/${part.dir}`
  // The embed module is the top of standalone/, which the embed server serves as /assets/embed/.
  return part.dir === 'embed' ? 'standalone' : `standalone/${part.dir}`
}

/** A source file (relative to its package) -> its declaration file under dist/types/<dir>/. */
export function declarationOf(part, source) {
  const file = source.replace(/^\.\//, '')
  const declaration = file.replace(/\.tsx?$/, '.d.ts').replace(/\.mts$/, '.d.mts').replace(/\.mjs$/, '.d.mts').replace(/\.js$/, '.d.ts')
  return `./dist/types/${part.dir}/${declaration}`
}

/** Whether an export serves only the tests of this workspace's packages (`./testing/typing-kit`): no package publishes it. */
export const forTests = (key) => key.startsWith('./testing/')

/**
 * Every subpath of `merged`: [{ part, from, key, source, group, js, types, sdkOnly }] where
 * `from` is the old specifier (for an `sdkOnly` subpath, the one it would have been), `key` the
 * export key (`./editor/styles.css`), `source` the file in the old package's workspace exports,
 * `group` its build group, `js` the built file (relative to the package) and `types` its
 * declarations (null for CSS and HTML).
 */
export function subpaths(merged = SDK_PACKAGE) {
  const list = []
  const add = (part, key, source, file, group, sdkOnly) => {
    if (!file.startsWith('./dist/')) throw new Error(`${part.name}: export ${key} is published as ${file}, not under ./dist/`)
    const sub = key === '.' ? '' : key.slice(1)
    const js = `./dist/${jsBase(part, group)}/${file.slice('./dist/'.length)}`
    const code = /\.(?:[cm]?[jt]sx?)$/.test(source)
    list.push({ part, from: `${part.name}${sub}`, key: `./${part.subpath}${sub}`, source, group, js, types: code ? declarationOf(part, source) : null, sdkOnly })
  }
  for (const part of merged.parts) {
    const manifest = manifestOf(part)
    const published = manifest.publishConfig?.exports ?? manifest.exports
    for (const [key, exported] of Object.entries(manifest.exports)) {
      if (forTests(key)) continue
      const source = part.sources?.[key] ?? exported
      if (typeof source !== 'string' || !source.startsWith('./') || source.startsWith('./dist/')) throw new Error(`${part.name}: export ${key} names no source file in the workspace (give it in PARTS sources)`)
      const target = published[key]
      add(part, key, source, typeof target === 'string' ? target : target.import, part.group, false)
    }
    for (const [key, { source, group, file }] of Object.entries(part.sdkOnly ?? {})) {
      if (key in manifest.exports) throw new Error(`${part.name}: ${key} is an export of its own; it is no sdkOnly subpath`)
      add(part, key, source, file, group, true)
    }
  }
  return list
}

/** A browser stub for a Node-only subpath: importing it outside Node fails, naming why. */
export const nodeOnlyStub = (key) => `./dist/lib/node-only/${key.slice(2).replaceAll('/', '-')}.js`

/** The package.json `exports` of `merged`, in the mapping's order. No `.`: import a subpath. */
export function sdkExports(merged = SDK_PACKAGE) {
  const exports = {}
  for (const { part, key, js, types } of subpaths(merged)) {
    if (!types) exports[key] = js
    else if (part.node) exports[key] = { types, node: js, default: nodeOnlyStub(key) }
    else exports[key] = { types, import: js }
  }
  return exports
}

/** The package.json `bin` of `merged`: the executables of its parts. */
export function sdkBin(merged = SDK_PACKAGE) {
  const own = Object.entries(BINS).filter(([, { dir }]) => merged.parts.some((part) => part.dir === dir))
  return Object.fromEntries(own.map(([name, { dir, source }]) => [name, `./dist/${jsBase(PARTS.find((part) => part.dir === dir))}/${path.basename(source).replace(/\.ts$/, '.js')}`]))
}

/**
 * The files with side effects on import, so a bundler keeps them when nothing they export is used:
 * the editor's styles, the kit registrations of @kition/sdk/script/kits (each kit module registers
 * its schema when it loads; tools/smoke-sdk-package.mjs checks no other file does), the standalone
 * object model (@kition/sdk/script/standalone registers every kit), and the embed server's command.
 * Everything else is free of side effects, so a bundler drops what a page does not use.
 */
export function sdkSideEffects(merged = SDK_PACKAGE) {
  const script = merged.parts.find((part) => part.dir === 'script')
  if (!script) return ['*.css', ...Object.values(sdkBin(merged))]
  const standalone = subpaths().filter((entry) => entry.part === script && entry.sdkOnly).map(({ js }) => js)
  return ['*.css', `./dist/${jsBase(script)}/kits/*.js`, ...standalone, `./dist/${jsBase(script, 'standalone')}/kits/*.js`, ...Object.values(sdkBin())]
}

/**
 * The kit modules of the standalone build (no subpaths of their own): `{ <file under
 * dist/standalone, without .js>: <source under packages/script> }`. @kition/sdk/script/standalone
 * and /embed (which loads a kit's schema on demand) import them; each registers its kit when it
 * loads, so tools/build-sdk.mjs builds each as a file of its own (dist/standalone/script/kits/
 * <kit>.js, in sideEffects), never merged into a shared chunk.
 */
export function standaloneKitModules() {
  const script = PARTS.find((part) => part.dir === 'script')
  const base = `./dist/${jsBase(script)}/`
  return Object.fromEntries(
    subpaths()
      .filter((entry) => entry.part === script && entry.source.startsWith('./kits/') && entry.source !== './kits/index.ts')
      .map(({ js, source }) => [`${jsBase(script, 'standalone').slice('standalone/'.length)}/${js.slice(base.length).replace(/\.js$/, '')}`, source]),
  )
}

/** The editor's worker in a merged package (a path under the package), a bundle of its own. */
export const EDITOR_WORKER = /^dist\/lib\/assets\/kitEngine\.worker-[\w-]+\.js$/
/** A data: URL of 64 kB or more: an inlined WebAssembly module, font or image. */
const LARGE_DATA_URL = /data:[\w./+-]*;base64,[A-Za-z0-9+/]{65536}/

/**
 * What is wrong with the editor's worker among the `files` of `merged` (paths under the package;
 * `read(file)` gives a file's text): there is one worker in dist/lib/assets, nothing is inlined in
 * it as a large data: URL (as Vite's library mode inlines a WebAssembly module as base64), and
 * every chunk that starts it names it as a bundler recognizes a worker. [] when all is right.
 * tools/build-sdk.mjs, the pack check and tools/smoke-sdk-package.mjs ask it.
 */
export function editorWorkerProblems(files, read, { name } = SDK_PACKAGE) {
  const workers = files.filter((file) => EDITOR_WORKER.test(file))
  if (workers.length !== 1) return [`${name} has ${workers.length} editor workers (dist/lib/assets/kitEngine.worker-*.js), not one`]
  const problems = []
  const worker = read(workers[0])
  if (/data:application\/wasm/.test(worker) || LARGE_DATA_URL.test(worker)) problems.push(`${workers[0]} inlines a large data: URL (a WebAssembly module as base64)`)
  // Every chunk that starts it names it as a bundler recognizes a worker (and bundles it).
  const workerName = path.posix.basename(workers[0]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const starters = files.filter((file) => /^dist\/lib\/.*\.js$/.test(file) && file !== workers[0]).map((file) => ({ file, text: read(file) })).filter(({ text }) => text.includes(path.posix.basename(workers[0])))
  if (!starters.length) problems.push(`no chunk of ${name} starts ${workers[0]}`)
  for (const { file, text } of starters) {
    const named = text.split(path.posix.basename(workers[0])).length - 1
    const plain = text.match(new RegExp(`new Worker\\(new URL\\((["'\`])\\.{1,2}/(?:[\\w-]+/)*${workerName}\\1,\\s*import\\.meta\\.url\\)`, 'g'))?.length ?? 0
    if (plain !== named) problems.push(`${file} names ${workers[0]} ${named} times, ${plain} of them as new Worker(new URL('<relative path>', import.meta.url)): a bundler copies the others as opaque files`)
  }
  return problems
}

function main(argv) {
  for (const merged of MERGED) {
    if (!argv.includes('--write') && !argv.includes('--check')) {
      for (const { from, key } of subpaths(merged)) console.log(`${from} -> ${merged.name}${key.slice(1)}`)
      continue
    }
    const named = `packages/${merged.dir}/package.json`
    const file = path.join(root, named)
    const bin = sdkBin(merged)
    const next = { ...readJson(file), ...(Object.keys(bin).length ? { bin } : {}), exports: sdkExports(merged), sideEffects: sdkSideEffects(merged) }
    const text = `${JSON.stringify(next, null, 2)}\n`
    if (argv.includes('--write')) {
      fs.writeFileSync(file, text)
      console.log(`wrote ${named}`)
    } else if (fs.readFileSync(file, 'utf8') === text) {
      console.log(`${named} is up to date`)
    } else {
      console.error(`${named}: exports, bin or sideEffects differ from tools/sdk-package.mjs; run node tools/sdk-package.mjs --write`)
      process.exitCode = 1
    }
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
