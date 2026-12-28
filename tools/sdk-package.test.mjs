// @kition/sdk: the mapping from the ten library packages to its subpaths (base/tools/sdk-package.mjs)
// and its package.json.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BINS, MERGED, PARTS, TESSERA, editorWorkerProblems, isTessera, manifestOf, mapping, oldNamesIn, renameOldNames, sdkBin, sdkExports, sdkSideEffects, sdkSpecifier, standaloneKitModules, subpaths } from '../base/tools/sdk-package.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
const sdk = read('packages/sdk/package.json')

describe('@kition/sdk: one package for the ten library packages', () => {
  it('maps each of the ten packages to one subpath, and mirrors every export and executable they have', () => {
    expect(PARTS.map((part) => part.name).sort()).toEqual([
      '@kition/embed', '@kition/embed-server', '@kition/extensions', '@kition/kdm', '@kition/kit-dev-host',
      '@kition/kit-editor', '@kition/kit-host', '@kition/kit-ui-protocol', '@kition/script', '@kition/sync',
    ])
    for (const part of PARTS) expect(manifestOf(part).name).toBe(part.name)
    const list = subpaths()
    for (const part of PARTS) {
      const manifest = manifestOf(part)
      const keys = Object.keys(manifest.publishConfig.exports)
      expect(list.filter((entry) => entry.part === part && !entry.sdkOnly).map(({ from }) => from)).toEqual(keys.map((key) => `${part.name}${key === '.' ? '' : key.slice(1)}`))
      for (const name of Object.keys(manifest.bin ?? {})) expect(Object.keys(BINS)).toContain(name)
    }
    const keys = list.map(({ key }) => key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).not.toContain('.')
  })

  it('names each old specifier as a subpath of @kition/sdk', () => {
    expect(sdkSpecifier('@kition/embed')).toBe('@kition/sdk/embed')
    expect(sdkSpecifier('@kition/embed-server')).toBe('@kition/sdk/embed/server')
    expect(sdkSpecifier('@kition/embed-server/callbacks')).toBe('@kition/sdk/embed/server/callbacks')
    expect(sdkSpecifier('@kition/script/kits/note')).toBe('@kition/sdk/script/kits/note')
    expect(sdkSpecifier('@kition/kit-editor/styles.css')).toBe('@kition/sdk/editor/styles.css')
    expect(sdkSpecifier('@kition/kit-ui-protocol')).toBe('@kition/sdk/protocol')
    expect(sdkSpecifier('@kition/kit-dev-host/check-ui-ids')).toBe('@kition/sdk/dev-host/check-ui-ids')
    for (const other of ['@kition/sdk/embed', '@kition/cli', '@kition/gateway-page', '@kition/tessera/ui', '@kition/note', '@kition/embedded', 'react']) expect(sdkSpecifier(other)).toBeNull()
  })

  it('has package.json as the mapping writes it: exports with no root module, the Node-only server behind its condition, bin and sideEffects', () => {
    expect(sdk.exports).toEqual(sdkExports())
    expect(sdk.bin).toEqual(sdkBin())
    expect(sdk.sideEffects).toEqual(sdkSideEffects())
    expect(sdk.main).toBeUndefined()
    expect(sdk.types).toBeUndefined()
    expect(sdk.exports['./embed/server']).toEqual({ types: './dist/types/embed-server/src/index.d.ts', node: './dist/lib/embed-server/index.js', default: './dist/lib/node-only/embed-server.js' })
    expect(sdk.exports['./editor/styles.css']).toBe('./dist/lib/kit-editor/styles.css')
    expect(sdk.exports['./embed']).toEqual({ types: './dist/types/embed/src/index.d.ts', import: './dist/standalone/index.js' })
    expect(sdk.sideEffects).toContain('*.css')
    // The object model and the extension host are library builds, sharing the KDM with /kdm; the self-contained object model is /script/standalone, beside /embed.
    expect(sdk.exports['./script']).toEqual({ types: './dist/types/script/src/index.d.ts', import: './dist/lib/script/index.js' })
    expect(sdk.exports['./script/kits/note']).toEqual({ types: './dist/types/script/kits/note.d.ts', import: './dist/lib/script/kits/note.js' })
    expect(sdk.exports['./extensions']).toEqual({ types: './dist/types/extensions/src/index.d.ts', import: './dist/lib/extensions/index.js' })
    expect(sdk.exports['./script/standalone']).toEqual({ types: './dist/types/script/src/standalone.d.ts', import: './dist/standalone/script/index.js' })
    expect(Object.entries(sdk.exports).filter(([, target]) => JSON.stringify(target).includes('/dist/standalone/')).map(([key]) => key)).toEqual(['./embed', './script/standalone'])
    expect(sdk.sideEffects).toEqual(['*.css', './dist/lib/script/kits/*.js', './dist/standalone/script/index.js', './dist/standalone/script/kits/*.js', './dist/lib/embed-server/cli.js'])
    expect(Object.keys(standaloneKitModules())).toHaveLength(16)
    expect(standaloneKitModules()['script/kits/note']).toBe('./kits/note.ts')
    expect(spawnSync(process.execPath, [path.join(root, 'base/tools/sdk-package.mjs'), '--check'], { encoding: 'utf8' }).status).toBe(0)
  })

  it('depends on no package: React and @kition/tessera optional peers', () => {
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const name of Object.keys(sdk[section] ?? {})) expect(name.startsWith('@kition/') && name !== TESSERA, `${section}: ${name}`).toBe(false)
    }
    expect(sdk.dependencies).toBeUndefined()
    expect(Object.keys(sdk.peerDependencies).sort()).toEqual([TESSERA, 'react', 'react-dom'])
    for (const name of Object.keys(sdk.peerDependencies)) expect(sdk.peerDependenciesMeta[name], name).toEqual({ optional: true })
    // The editor's Tessera is @kition/sdk's one peer, at the same range.
    const editor = read('base/packages/kit-editor/package.json')
    expect(Object.keys(editor.dependencies).filter((name) => name.startsWith('@kition/tessera'))).toEqual([TESSERA])
    expect(sdk.peerDependencies[TESSERA]).toBe(editor.dependencies[TESSERA])
    for (const name of ['react', 'react-dom']) expect(sdk.peerDependencies[name]).toBe(editor.peerDependencies[name])
    expect(sdk.version).toBe(read('sdk.json').version)
  })

  it('gives @kition/base the libraries of the base, under the subpaths @kition/sdk has them', () => {
    const base = read('base/packages/base/package.json')
    const library = mapping(path.join(root, 'base'))
    expect(library.parts.map((part) => part.name).sort()).toEqual(['@kition/kdm', '@kition/kit-dev-host', '@kition/kit-editor', '@kition/kit-host', '@kition/kit-ui-protocol'])
    expect(base.exports).toEqual(sdkExports(library))
    expect(base.sideEffects).toEqual(['*.css'])
    expect(base.bin).toBeUndefined()
    // A kit moves from one to the other by the name alone. The version is the base's own.
    for (const [key, target] of Object.entries(base.exports)) expect(sdk.exports[key], key).toEqual(target)
    for (const field of ['peerDependencies', 'peerDependenciesMeta']) expect(base[field], field).toEqual(sdk[field])
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) expect(base[field], field).toBeUndefined()
    // A library it does not hold is named as @kition/sdk has it.
    expect(renameOldNames('@kition/kit-editor/styles.css and @kition/embed', library)).toBe('@kition/base/editor/styles.css and @kition/sdk/embed')
  })

  it('leaves Tessera, the one package @kition/tessera and its subpaths, to the consumer', () => {
    expect(TESSERA).toBe('@kition/tessera')
    for (const tessera of ['@kition/tessera', '@kition/tessera/ui', '@kition/tessera/ui/styles.css', '@kition/tessera/icons/react']) expect(isTessera(tessera), tessera).toBe(true)
    for (const other of ['@kition/kit-editor', '@kition/tesserae', '@kition/tesserax/ui', 'react']) expect(isTessera(other), other).toBe(false)
  })

  it('renames the old package names in what it ships (comments, messages, declarations) by the same mapping', () => {
    expect(renameOldNames("//   import { runModeSmoke } from '@kition/kit-dev-host/mode-smoke'")).toBe("//   import { runModeSmoke } from '@kition/sdk/dev-host/mode-smoke'")
    expect(renameOldNames('throw new Error("@kition/embed is not installed next to @kition/embed-server: install it")')).toBe('throw new Error("@kition/sdk/embed is not installed next to @kition/sdk/embed/server: install it")')
    expect(renameOldNames(" * Import `@kition/kit-editor/styles.css` once; Tessera (`@kition/tessera/ui`), `@kition/script/kits/<kit>`, @kition/kdm's changesSince")).toBe(" * Import `@kition/sdk/editor/styles.css` once; Tessera (`@kition/tessera/ui`), `@kition/sdk/script/kits/<kit>`, @kition/sdk/kdm's changesSince")
    for (const other of ['@kition/embedded', '@kition/sdk/embed', '@kition/tessera/ui', '@kition/cli', '@kition/kit-note-ui']) expect(renameOldNames(other)).toBe(other)
    // A client's { name, version } too: what a server sees is the @kition/sdk subpath.
    expect(renameOldNames('{ name: "@kition/sync", version: 1 }')).toBe('{ name: "@kition/sdk/sync", version: 1 }')
    expect(oldNamesIn('a\n// @kition/kit-host\nconst name = "@kition/script"')).toEqual([{ name: '@kition/kit-host', line: 2 }, { name: '@kition/script', line: 3 }])
    expect(oldNamesIn(renameOldNames('@kition/embed-server @kition/tessera/icons/react @kition/kit-ui-protocol'))).toEqual([])
  })

  it("ships the editor's worker as one file, started as a bundler finds it, with nothing large inlined", () => {
    const worker = 'dist/lib/assets/kitEngine.worker-AbC_1-x.js'
    const editor = 'dist/lib/kit-editor/index.js'
    const good = {
      [worker]: 'self.onmessage = () => undefined\n',
      [editor]: 'const w = new Worker(new URL("../assets/kitEngine.worker-AbC_1-x.js", import.meta.url), { type: "module" })\nconst v = new Worker(new URL(\'../assets/kitEngine.worker-AbC_1-x.js\', import.meta.url), { type: "module" })\n',
    }
    const problems = (files) => editorWorkerProblems(Object.keys(files), (file) => files[file])
    expect(problems(good)).toEqual([])
    // Library mode's inlining: a WebAssembly module as base64 in the worker.
    expect(problems({ ...good, [worker]: `init(new URL("data:application/wasm;base64,${'A'.repeat(70000)}", import.meta.url))\n` })).toEqual([expect.stringMatching(/inlines a large data: URL/)])
    expect(problems({ ...good, [worker]: `const x = "data:font/woff2;base64,${'B'.repeat(70000)}"\n${good[worker]}` })).toEqual([expect.stringMatching(/inlines a large data: URL/)])
    // Library mode's worker URL, which a bundler copies as an opaque file.
    const ignored = 'new Worker(new URL(/* @vite-ignore */ "" + new URL("../assets/kitEngine.worker-AbC_1-x.js", import.meta.url).href, import.meta.url), { type: "module" })'
    expect(problems({ ...good, [editor]: `${good[editor]}${ignored}\n` })).toEqual([expect.stringMatching(/names .* 3 times, 2 of them as new Worker/)])
    expect(problems({ ...good, [editor]: 'nothing' })).toEqual([expect.stringMatching(/no chunk of @kition\/sdk starts/)])
    expect(problems({ ...good, [worker.replace('AbC', 'Two')]: good[worker] })).toEqual([expect.stringMatching(/2 editor workers/)])
    // The built package, when it is there, is as the check wants it.
    const built = path.join(root, 'packages/sdk')
    if (fs.existsSync(path.join(built, 'dist/lib/assets'))) {
      const files = fs.readdirSync(path.join(built, 'dist'), { recursive: true }).map((file) => `dist/${file.split(path.sep).join('/')}`).filter((file) => /\.(?:js|wasm)$/.test(file))
      expect(editorWorkerProblems(files, (file) => fs.readFileSync(path.join(built, file), 'utf8'))).toEqual([])
    }
  })
})

it(`${MERGED.name} is in the kit naming rules' list of the scope's other packages`, () => {
  // A kit's packages are <scope>/<kit>: no kit may be named sdk.
  expect(fs.readFileSync(path.join(root, 'base/tools/kit-npm.mjs'), 'utf8')).toMatch(/NOT_KIT_NAMES = \[[^\]]*'sdk'/)
})
