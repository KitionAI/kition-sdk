import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { it as test } from 'vitest'
import { anchors } from '../base/tools/docs-lib.mjs'
import { FAMILY_BEGIN, generated } from '../base/tools/kition-family.mjs'

const root = new URL('../', import.meta.url)
const read = (file) => JSON.parse(readFileSync(new URL(file, root), 'utf8'))
const sdk = read('sdk.json')

// The packages for npm are @kition/cli (packages/kition) and @kition/sdk (packages/sdk); the libraries
// @kition/sdk carries are private workspace packages, never published on their own. (@kition/base is
// Kition Base's, with its own version and release.)
const PUBLISHED = ['kition', 'sdk']
const directories = readdirSync(new URL('packages/', root))

test('only @kition/cli and @kition/sdk are for npm; every other package is private, and all are at the SDK version', () => {
  for (const directory of directories) {
    const manifest = read(`packages/${directory}/package.json`)
    assert.equal(manifest.version, sdk.version, directory)
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/, directory)
    if (PUBLISHED.includes(directory)) assert.equal(manifest.private, undefined, directory)
    else {
      assert.equal(manifest.private, true, directory)
      assert.equal(manifest.publishConfig?.access, undefined, directory)
    }
  }
  assert.deepEqual(PUBLISHED.filter((directory) => !directories.includes(directory)), [])
})

for (const directory of PUBLISHED) {
  test(`${directory} publishes built modules and portable dependencies`, () => {
    const manifest = read(`packages/${directory}/package.json`)
    assert.equal(manifest.private, undefined)
    assert.equal(manifest.license, 'Apache-2.0')
    assert.equal(manifest.version, sdk.version)
    assert.equal(manifest.publishConfig.access, 'public')
    assert.equal(manifest.repository.directory, `packages/${directory}`)
    assert.deepEqual(manifest.files, ['dist'])
    assert.ok(manifest.scripts.build)
    // A package without a root module (@kition/sdk: import a subpath) has no top-level types.
    if (Object.hasOwn(manifest.exports, '.')) assert.ok(manifest.types.startsWith('./dist/'))
    else assert.equal(manifest.types, undefined)
    const exports = manifest.publishConfig.exports ?? manifest.exports
    for (const target of Object.values(exports)) {
      for (const file of typeof target === 'string' ? [target] : Object.values(target)) assert.ok(file.startsWith('./dist/'), file)
    }
    for (const version of Object.values(manifest.dependencies ?? {})) assert.doesNotMatch(version, /^(?:link:|file:)/)
  })

  test(`${directory} introduces itself on npm: README, description, repository, homepage, bugs, keywords`, () => {
    const manifest = read(`packages/${directory}/package.json`)
    assert.ok(typeof manifest.description === 'string' && manifest.description.length > 20, 'description')
    assert.deepEqual(manifest.repository, { type: 'git', url: 'git+https://github.com/KitionAI/kition-sdk.git', directory: `packages/${directory}` })
    assert.equal(manifest.homepage, `https://github.com/KitionAI/kition-sdk/tree/main/packages/${directory}#readme`)
    assert.deepEqual(manifest.bugs, { url: 'https://github.com/KitionAI/kition-sdk/issues' })
    assert.ok(Array.isArray(manifest.keywords) && manifest.keywords.includes('kition') && manifest.keywords.length >= 4, 'keywords')
    const file = new URL(`packages/${directory}/README.md`, root)
    assert.ok(existsSync(file), 'README.md')
    const readme = readFileSync(file, 'utf8')
    assert.ok(readme.startsWith(`# ${manifest.name}\n\n`), 'the README starts with the package name, then what it is')
    assert.ok(readme.includes(`\n${FAMILY_BEGIN}\n## Part of the Kition SDK\n`), 'the README ends with the generated tail')
    // npm shows the README away from GitHub: every link is absolute.
    for (const [, target] of readme.matchAll(/\]\(([^)\s]+)\)/g)) assert.match(target, /^(?:https:\/\/|#)/, target)
    for (const [, target] of readme.matchAll(/\s(?:src|href)="([^"]+)"/g)) assert.match(target, /^https:\/\//, target)
    assert.doesNotMatch(readme, /licence/i)
  })
}

test('the packages\' READMEs install only what is on npm, and send a reader to pages that are there', () => {
  // Where a link to GitHub goes in this checkout.
  const checkouts = { 'KitionAI/kition-sdk': root, 'KitionPkg/kition-base': new URL('base/', root) }
  const unpublished = directories.map((directory) => read(`packages/${directory}/package.json`)).filter((manifest) => manifest.private).map((manifest) => manifest.name)
  for (const directory of directories) {
    const file = new URL(`packages/${directory}/README.md`, root)
    if (!existsSync(file)) continue
    const readme = readFileSync(file, 'utf8')
    const installed = [...readme.matchAll(/^npm (?:i|install) (.*)$/gm)].flatMap(([, names]) => names.split(/\s+/))
    assert.deepEqual(installed.filter((name) => unpublished.includes(name)), [], `${directory} installs a package that is not on npm`)
    for (const [link, repository, path, anchor] of readme.matchAll(/https:\/\/github\.com\/(\w+\/[\w-]+)\/(?:blob|tree)\/main\/([^\s)#]+)(?:#([^\s)]+))?/g)) {
      if (!checkouts[repository]) continue
      const page = new URL(path, checkouts[repository])
      assert.ok(existsSync(page), `${directory}: ${link}`)
      if (anchor) assert.ok(anchors(readFileSync(page, 'utf8')).has(anchor), `${directory}: ${link}`)
    }
  }
})

test('the packages\' READMEs are as base/tools/kition-family.mjs generates them (node base/tools/kition-family.mjs --repo .)', () => {
  for (const file of generated(fileURLToPath(root))) {
    assert.notEqual(file.text, null, `${file.path}: ${file.missing}`)
    assert.equal(readFileSync(new URL(file.path, root), 'utf8'), file.text, `${file.path} differs; run node base/tools/kition-family.mjs --repo .`)
  }
})
