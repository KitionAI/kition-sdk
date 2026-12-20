import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { XTASK_ALIAS, checkLayout, placeBlock } from './sync-kit.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const tool = path.join(here, 'sync-kit.mjs')
const templates = path.join(here, '..', 'templates', 'kit')
const layout = JSON.parse(fs.readFileSync(path.join(templates, 'layout.json'), 'utf8'))
const dirs = []
/** The top-level files of the layout; the rest are folders. sync-kit writes the MANAGED ones. */
const FILES = ['.clippy.toml', '.gitignore', '.nvmrc', '.rustfmt.toml', 'CHANGELOG.md', 'Cargo.lock', 'Cargo.toml', 'LICENSE', 'NOTICE', 'README.md', 'features.yaml', 'kit.json']
const MANAGED = ['.clippy.toml', '.gitignore', '.nvmrc', '.rustfmt.toml']
const synced = { '.clippy.toml': '', '.gitignore': '', '.nvmrc': '', '.rustfmt.toml': '' }

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/** A kit repository (not a git checkout) in a folder named `name`, with every standard entry unless `files` overrides it. */
function kitRepo(name, files = {}, { standard = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-kit-'))
  dirs.push(base)
  const dir = path.join(base, name)
  const all = { 'kit.json': '{}\n', ...files }
  if (standard) {
    for (const entry of layout.top) {
      if (MANAGED.includes(entry) || Object.keys(all).some((file) => file === entry || file.startsWith(`${entry}/`))) continue
      all[FILES.includes(entry) ? entry : `${entry}/.keep`] = ''
    }
    const add = (file, text) => {
      if (!Object.hasOwn(all, file)) all[file] = text
    }
    for (const doc of layout.docs) add(doc.endsWith('.md') ? `docs/${doc}` : `docs/${doc}/.keep`, '')
    add('.cargo/config.toml', `[alias]\n${XTASK_ALIAS}\n`)
    add('tools/xtask/Cargo.toml', '')
  }
  for (const [file, text] of Object.entries(all)) {
    if (text === null) continue
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  return dir
}

const run = (dir, ...args) => {
  const result = spawnSync(process.execPath, [tool, dir, ...args], { encoding: 'utf8', env: { ...process.env, GIT: 'git-not-installed' } })
  return { code: result.status, out: result.stdout, err: result.stderr }
}
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8')
const toolchain = { rust: '1.95', web: { packageManager: 'pnpm@10.34.9', vite: '^6.0.0' } }

describe('sync-kit', () => {
  it('writes the shared files, keeps the kit lines below each block, and a second run changes nothing', () => {
    const dir = kitRepo('kition-example', {
      '.gitignore': '*~\n/target\n/dist\n\n# The kit plan\nplan/\n',
      '.clippy.toml': '# Tests may unwrap.\nallow-unwrap-in-tests = true\nallow-expect-in-tests = true\n\n# Kit extra\ntoo-many-arguments-threshold = 10\n',
      '.rustfmt.toml': 'max_width = 160\n',
      'web/.gitignore': 'node_modules/\nsample/\n',
    })
    const first = run(dir)
    expect(first.code).toBe(0)
    expect(read(dir, '.rustfmt.toml')).toBe(fs.readFileSync(path.join(templates, 'rustfmt.toml'), 'utf8'))
    expect(read(dir, '.rustfmt.toml')).toContain('max_width = 150')
    expect(read(dir, '.nvmrc')).toBe('24.22.1\n')
    const gitignore = read(dir, '.gitignore')
    expect(gitignore.startsWith('# kition-kit:begin')).toBe(true)
    expect(gitignore).toContain('.claude/settings.local.json\n.claude/worktrees/\n# kition-kit:end\n\n# The kit plan\nplan/\n')
    expect(gitignore.match(/target/g)).toHaveLength(2) // /target/ and /target-*/ in the block only
    const clippy = read(dir, '.clippy.toml')
    expect(clippy.endsWith('# kition-kit:end\n\n# Kit extra\ntoo-many-arguments-threshold = 10\n')).toBe(true)
    expect(clippy.match(/allow-unwrap-in-tests/g)).toHaveLength(1)
    expect(clippy).not.toContain('# Tests may unwrap.\n')
    expect(read(dir, 'web/.gitignore')).toContain('playwright-report/\n# kition-kit:end\n\nsample/\n')

    const again = run(dir)
    expect(again).toMatchObject({ code: 0, out: 'sync-kit: up to date\n' })
    expect(run(dir, '--check')).toMatchObject({ code: 0, out: 'sync-kit: up to date\n' })
  })

  it('check lists missing and differing files and writes nothing', () => {
    const dir = kitRepo('kition-example', { '.rustfmt.toml': 'max_width = 160\n' })
    const check = run(dir, '--check')
    expect(check.code).toBe(1)
    expect(check.out).toContain('differs: .rustfmt.toml\nmissing: .nvmrc\nmissing: .clippy.toml\nmissing: .gitignore\nmissing: web/.gitignore\n')
    expect(read(dir, '.rustfmt.toml')).toBe('max_width = 160\n')
    expect(fs.existsSync(path.join(dir, '.nvmrc'))).toBe(false)
  })

  it('replaces an old block and leaves the kit lines alone', () => {
    const old = '# kition-kit:begin (old)\n/target\n# kition-kit:end\n\n/target\nown/\n'
    expect(placeBlock(old, 'a/\n')).toBe(
      '# kition-kit:begin (generated by kition-sdk tools/sync-kit.mjs; edit the template there)\na/\n# kition-kit:end\n\n/target\nown/\n',
    )
  })

  it('finds top-level entries outside the standard, missing ones, the docs names and the xtask alias', () => {
    const dir = kitRepo('kition-example', {
      ...synced,
      'scripts/fetch.sh': '',
      'AGENTS.md': '# Rules\n',
      'docs/design.md': '# Design\n',
      'docs/architecture.md': null,
      '.cargo/config.toml': '[alias]\nxtask = "run -q -p xtask --"\n',
      'examples/a.rs': '',
    })
    fs.rmSync(path.join(dir, 'bindings'), { recursive: true })
    const { findings } = checkLayout(dir, { layout, toolchain })
    expect(findings).toEqual([
      'layout: bindings is missing (every kit has it)',
      'layout: AGENTS.md is not a standard top-level entry (move it, or give the reason in templates/kit/layout.json)',
      'layout: scripts is not a standard top-level entry (move it, or give the reason in templates/kit/layout.json)',
      'docs: docs/architecture.md is missing',
      "docs: docs/design.md (the kit's design goes in docs/architecture.md)",
      `xtask: .cargo/config.toml needs the alias ${XTASK_ALIAS}`,
    ])
    const check = run(dir, '--check')
    expect(check.code).toBe(1)
    expect(check.out).toContain('layout: scripts is not a standard top-level entry')
  })

  it("takes a kit's extra and absent entries from the data, and needs no alias without tools/xtask", () => {
    const dir = kitRepo('kition-html', { ...synced, 'apps/kition-html/Cargo.toml': '', 'package.json': '{}', 'pnpm-lock.yaml': '', 'tools/xtask/Cargo.toml': null, 'tools/build-wasm.sh': '', '.cargo/config.toml': '' })
    fs.rmSync(path.join(dir, 'bindings'), { recursive: true })
    fs.rmSync(path.join(dir, 'tools', 'xtask'), { recursive: true, force: true })
    expect(checkLayout(dir, { layout, toolchain }).findings).toEqual([])
  })

  it('warns about rust-version and web tool versions, and never fails for them', () => {
    const dir = kitRepo('kition-example', {
      'Cargo.toml': '[workspace.package]\nrust-version = "1.90"\n',
      'web/package.json': JSON.stringify({ devDependencies: { vite: '^8.1.5' } }),
    })
    expect(checkLayout(dir, { layout, toolchain }).warnings).toEqual([
      'warning: Cargo.toml: rust-version 1.90; the kits use 1.95',
      'warning: web/package.json: packageManager not set; the kits use pnpm@10.34.9',
      'warning: web/package.json: vite ^8.1.5; the kits use ^6.0.0',
    ])
    expect(run(dir).code).toBe(0)
  })

  it('refuses a directory that is not a kit', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-kit-'))
    dirs.push(base)
    const result = run(base)
    expect(result.code).toBe(2)
    expect(result.err).toContain('has no kit.json')
  })
})

describe('sync-kit platform rules block in docs/development.md', () => {
  const rules = fs.readFileSync(path.join(templates, 'development-rules.md'), 'utf8')
  const MD_BEGIN = '<!-- kition-kit:begin (generated by kition-sdk tools/sync-kit.mjs; edit the template there) -->'
  const MD_END = '<!-- kition-kit:end -->'
  const intro = '# Development\n\nHow to build Kition Slide from source.\n\n'
  const rest = '## Repository layout\n\n```text\n## not a heading\n```\n\nText  with  odd   spacing\t\n\n## Build\n\nLast line without newline'
  const expectedBlock = `${MD_BEGIN}\n${rules.replaceAll('<kit>', 'slide').trimEnd()}\n${MD_END}\n`

  it('puts the block after the introduction, before the first ## heading, with the kit id, and a second run changes nothing', () => {
    const dir = kitRepo('kition-slide', { 'docs/development.md': intro + rest })
    expect(run(dir).code).toBe(0)
    const page = read(dir, 'docs/development.md')
    expect(page).toBe(`${intro}${expectedBlock}\n${rest}`)
    expect(page).toContain('--kits slide`')
    expect(page).toContain('--for kition-slide/<path>`')
    expect(page).not.toContain('<kit>')
    expect(run(dir)).toMatchObject({ code: 0, out: 'sync-kit: up to date\n' })
    expect(run(dir, '--check')).toMatchObject({ code: 0, out: 'sync-kit: up to date\n' })
    expect(read(dir, 'docs/development.md')).toBe(page)
  })

  it('puts the block right after the title of a page with no introduction', () => {
    const dir = kitRepo('kition-cad', { 'docs/development.md': '# Development\n\n## Repository layout\n\nText\n' })
    expect(run(dir).code).toBe(0)
    expect(read(dir, 'docs/development.md')).toBe(`# Development\n\n${expectedBlock.replaceAll('slide', 'cad')}\n## Repository layout\n\nText\n`)
  })

  it('check reports a hand edit inside the block and writes nothing; a run repairs it and keeps every other byte', () => {
    const dir = kitRepo('kition-slide', { 'docs/development.md': intro + rest })
    run(dir)
    const synced = read(dir, 'docs/development.md')
    const edited = synced.replace('| Change this kit for the first time |', '| Change this kit for the first time (edited) |') + '\n\nA line the kit added.\n'
    fs.writeFileSync(path.join(dir, 'docs', 'development.md'), edited)
    const check = run(dir, '--check')
    expect(check).toMatchObject({ code: 1, out: 'differs: docs/development.md\n' })
    expect(read(dir, 'docs/development.md')).toBe(edited)
    expect(run(dir)).toMatchObject({ code: 0, out: 'update: docs/development.md\n' })
    expect(read(dir, 'docs/development.md')).toBe(`${synced}\n\nA line the kit added.\n`)
  })

  it('reports a kit without docs/development.md as a finding and writes none', () => {
    const dir = kitRepo('kition-slide', { 'docs/development.md': null })
    const result = run(dir)
    expect(result.code).toBe(1)
    expect(result.out).toContain('docs: docs/development.md is missing')
    expect(fs.existsSync(path.join(dir, 'docs', 'development.md'))).toBe(false)
    expect(run(dir, '--check').code).toBe(1)
  })

  it('links only pages that exist in this repository', () => {
    const links = [...rules.matchAll(/\]\((https:[^)]+)\)/g)].map((match) => match[1])
    expect(links.length).toBeGreaterThan(5)
    for (const link of links) {
      if (link === 'https://github.com/KitionAI/kition-sdk') continue
      const page = /^https:\/\/github\.com\/KitionAI\/kition-sdk\/blob\/main\/(docs\/[^#]+)$/.exec(link)
      expect(page, link).not.toBeNull()
      expect(fs.existsSync(path.join(here, '..', page[1])), link).toBe(true)
    }
  })
})

it('requires a Cargo alias in Table only when it has an xtask', () => {
  const dir = kitRepo('kition-table', { ...synced, 'apps/kition-table/Cargo.toml': '', 'model/schema.json': '{}', 'tools/fetch.sh': '' })
  fs.rmSync(path.join(dir, '.cargo'), { recursive: true })
  expect(checkLayout(dir, { layout, toolchain }).findings).toContain(`xtask: .cargo/config.toml needs the alias ${XTASK_ALIAS}`)
  fs.rmSync(path.join(dir, 'tools', 'xtask'), { recursive: true })
  expect(checkLayout(dir, { layout, toolchain }).findings).toEqual([])
})
