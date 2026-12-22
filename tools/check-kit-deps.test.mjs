// tools/check-kit-deps.mjs: no kit depends on another kit, and the SDK on none (map invariant 8).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { checkRepository, parseToml } from './check-kit-deps.mjs'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const tool = path.join(root, 'tools/check-kit-deps.mjs')
const SDK = 'https://github.com/KitionAI/kition-sdk'
const REV = 'a'.repeat(40)

const made = []
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/** A repository on disk: the Motion kit (or, with `kit: null`, one that is no kit) and `files`. */
function repository(files, kit = 'motion') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-deps-'))
  made.push(dir)
  const all = {
    ...(kit ? { 'kit.json': JSON.stringify({ id: `kit.${kit}` }) } : {}),
    'Cargo.toml': `[workspace]\nmembers = ["crates/*"]\n\n[workspace.dependencies]\nkition-kit = { git = "${SDK}", rev = "${REV}" }\n`,
    ...files,
  }
  for (const [file, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  return dir
}
const crate = (deps) => `[package]\nname = "kition-motion-interchange"\n\n${deps}\n`
const findings = (files, kit) => checkRepository(repository(files, kit)).findings

describe('check-kit-deps', () => {
  it('passes a kit that depends on kition-sdk, on its own crates and on other packages', () => {
    const files = {
      'crates/interchange/Cargo.toml': crate(
        '[dependencies]\nkition-motion-project = { path = "../project" }\nkition-kit = { workspace = true }\nserde = "1"\nkition-document-store = "1"',
      ),
      'Cargo.lock': `version = 4\n\n[[package]]\nname = "kition-motion-project"\nversion = "0.2.7"\n\n[[package]]\nname = "kition-kit"\nversion = "0.2.11"\nsource = "git+${SDK}?rev=${REV}#${REV}"\n`,
      'web/package.json': JSON.stringify({ name: 'kition-motion-ui', dependencies: { '@kition/sdk': '0.2.11', '@kition/tessera': '0.2.6' } }),
      'web/pnpm-lock.yaml': "importers:\n\n  .:\n    dependencies:\n      '@kition/sdk':\n        specifier: 0.2.11\n\npackages:\n\n  '@kition/sdk@0.2.11':\n",
    }
    expect(findings(files)).toEqual([])
  })

  it('fails a kit whose workspace takes a crate of another kit from git', () => {
    const found = findings({
      'Cargo.toml': `[workspace.dependencies]\nkition-film-project = { git = "https://github.com/KitionAI/kition-film", rev = "${REV}" }\n`,
    })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ file: 'Cargo.toml', kit: 'film' })
    expect(found[0].what).toContain('kition-film-project')
  })

  it.each([
    ['dev-dependencies', '[dev-dependencies]\nkition-film-geom = "1"'],
    ['build-dependencies', '[build-dependencies]\nkition-film-geom = "1"'],
    ['a target table', `[target.'cfg(target_os = "macos")'.dependencies]\nkition-film-geom = "1"`],
    ['a table of its own', '[dependencies.kition-film-geom]\nversion = "1"'],
    ['a renamed package', '[dependencies]\ngeom = { version = "1", package = "kition-film-geom" }'],
    ['a dotted key', '[dependencies]\ngeom.git = "ssh://git@github.com/KitionAI/kition-film.git"'],
    ['an unrelated name from its repository', '[dependencies]\ngeom = { git = "https://github.com/KitionAI/kition-film.git" }'],
    ['a path into its checkout', '[dependencies]\ngeom = { path = "../../../kition-film/crates/support/geom" }'],
    ['an inline table over several lines', '[dependencies]\ngeom = { version = "1", features = [\n  "a", # one\n  "b",\n], package = "kition-film-geom" }'],
    ['a patch', '[patch.crates-io]\ngeom = { git = "https://github.com/KitionAI/kition-film" }'],
  ])('fails on another kit in %s', (_, deps) => {
    const found = findings({ 'crates/interchange/Cargo.toml': crate(deps) })
    expect(found.map((f) => [f.file, f.kit])).toEqual([['crates/interchange/Cargo.toml', 'film']])
  })

  it('fails on a crate of another kit that only the lock names', () => {
    const lock = `[[package]]\nname = "kition-film-cfb"\nversion = "0.2.6"\nsource = "git+https://github.com/KitionAI/kition-film?rev=${REV}#${REV}"\n`
    expect(findings({ 'Cargo.lock': lock }).map((f) => [f.file, f.kit])).toEqual([['Cargo.lock', 'film']])
  })

  it.each([
    ['a dependency', { dependencies: { '@kition/film': '0.2.6' } }],
    ['a platform package', { optionalDependencies: { '@kition/film-darwin-arm64': '0.2.6' } }],
    ['an npm alias', { devDependencies: { timeline: 'npm:@kition/film@0.2.6' } }],
    ['a linked checkout', { dependencies: { timeline: 'link:../../kition-film/web' } }],
    ['an override', { pnpm: { overrides: { '@kition/film': '0.2.6' } } }],
  ])('fails on another kit in package.json: %s', (_, manifest) => {
    const found = findings({ 'web/package.json': JSON.stringify({ name: 'kition-motion-ui', ...manifest }) })
    expect(found.map((f) => [f.file, f.kit])).toEqual([['web/package.json', 'film']])
  })

  it('fails on a kit package that only the pnpm lock names', () => {
    const lock = "packages:\n\n  '@kition/film@0.2.6':\n    resolution: {integrity: sha512-x}\n\nsnapshots:\n\n  '@kition/film@0.2.6': {}\n"
    expect(findings({ 'web/pnpm-lock.yaml': lock }).map((f) => [f.file, f.kit])).toEqual([['web/pnpm-lock.yaml', 'film']])
  })

  it('does not read a comment or a string of another table as a dependency', () => {
    const text = '[package]\nname = "x"\ndescription = "not kition-film" # kition-film = "1"\n\n[package.metadata]\nkition-film = "1"\n'
    expect(findings({ 'crates/x/Cargo.toml': text })).toEqual([])
  })

  it('lets no kit into a repository that is no kit (kition-sdk)', () => {
    const files = { 'crates/x/Cargo.toml': '[dependencies]\nkition-motion-project = "1"\n' }
    expect(findings(files, null).map((f) => f.kit)).toEqual(['motion'])
  })

  it('checks a kit that is not published yet, and refuses an id that is no kit\'s', () => {
    expect(findings({ 'crates/x/Cargo.toml': '[dependencies]\nkition-newkit-model = "1"\n' }, 'newkit')).toEqual([])
    expect(findings({ 'crates/x/Cargo.toml': '[dependencies]\nkition-film-geom = "1"\n' }, 'newkit').map((f) => f.kit)).toEqual(['film'])
    expect(() => findings({}, 'New Kit')).toThrow(/no kit's id/)
  })

  it('refuses a folder without a manifest, and a manifest it cannot read, instead of passing them', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-deps-'))
    made.push(empty)
    expect(() => checkRepository(empty)).toThrow(/no Cargo.toml/)
    expect(() => findings({ 'crates/x/Cargo.toml': '[dependencies]\nserde = {' })).toThrow(/crates\/x\/Cargo.toml/)
  })

  it('exits 1 naming the file and the kit, and 0 when there is nothing to report', () => {
    const run = (dir) => {
      try {
        return { code: 0, out: execFileSync('node', [tool, '--repo', dir], { encoding: 'utf8', stdio: 'pipe' }) }
      } catch (e) {
        return { code: e.status, out: e.stdout + e.stderr }
      }
    }
    expect(run(repository({}))).toMatchObject({ code: 0 })
    const bad = run(repository({ 'crates/x/Cargo.toml': '[dependencies]\nkition-film-geom = "1"\n' }))
    expect(bad.code).toBe(1)
    expect(bad.out).toContain('crates/x/Cargo.toml')
    expect(bad.out).toContain('kition-film')
  })
})

describe('parseToml', () => {
  it('reads the forms Cargo manifests use', () => {
    const text = [
      'a = "x\\"y" # comment',
      "b = 'c:\\d'",
      'n = 1_000',
      'list = [1, "two", { k = true }, ]',
      '[t.u."v.w"]',
      'x.y = "z"',
      'm = """',
      'line # not a comment',
      '"""',
      '[[p]]',
      'name = "one"',
      '[[p]]',
      'name = "two"',
      '[p.sub]',
      'k = false',
    ].join('\r\n')
    expect(parseToml(text)).toEqual({
      a: 'x"y',
      b: 'c:\\d',
      n: '1_000',
      list: ['1', 'two', { k: 'true' }],
      t: { u: { 'v.w': { x: { y: 'z' }, m: 'line # not a comment\r\n' } } },
      p: [{ name: 'one' }, { name: 'two', sub: { k: 'false' } }],
    })
  })
})
