import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { checkDocs, compareKnown } from './check-docs.mjs'

const tool = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-docs.mjs')
const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kition-check-docs-'))
  dirs.push(dir)
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  return dir
}

const header = (fields) => `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n')}\n---\n`
const ok = (layer, extra = {}) => header({ layer, summary: 'A page.', 'read-when': 'Always.', ...extra })
const ids = (dir) => checkDocs(dir).map((finding) => finding.id)

/** A clean tree: every check passes. */
const clean = {
  'tools/store.mjs': '',
  'docs/README.md': `${ok('map')}\n# Docs\n\nSee [data](standards/data.md#rules) and [the log](../CHANGELOG.md).\n`,
  'CHANGELOG.md': '# Changes\n',
  'docs/standards/data.md': `${ok('standard', { rules: 'D1-D2', 'checked-by': 'tools/store.mjs' })}\n# Data\n\n## Rules\n\n| Id | Rule | Checked by |\n|---|---|---|\n| D1 | One. | \`tools/store.mjs\` |\n| **D2** | Two. | review |\n\n![picture](images/a.svg)\n`,
  'docs/standards/images/a.svg': '<svg/>',
  'docs/sdk/skill/SKILL.md': '---\nname: kits\ndescription: A skill.\n---\n\n# Skill\n',
  'docs/routes.json': JSON.stringify({ routes: [{ match: 'tools/**', read: ['standards/data.md'], why: 'w' }] }),
}

describe('check-docs', () => {
  it('passes a clean tree, skipping a foreign header', () => {
    expect(checkDocs(repo(clean))).toEqual([])
  })

  it('finds a page without a header and a bad header', () => {
    const dir = repo({
      ...clean,
      'docs/sdk/old.md': '# Old\n',
      'docs/sdk/bad.md': header({ layer: 'chapter', summary: 'x'.repeat(161) }),
    })
    const found = checkDocs(dir)
    expect(found.find((f) => f.id === 'no-header:sdk/old.md')).toMatchObject({ path: 'sdk/old.md', line: 1 })
    const bad = found.find((f) => f.id === 'bad-header:sdk/bad.md')
    expect(bad.message).toContain('unknown layer chapter')
    expect(bad.message).toContain('read-when')
    expect(bad.message).toContain('161')
  })

  it('holds each layer to its line budget, and reference sections to 200 lines', () => {
    const long = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n')
    const dir = repo({
      ...clean,
      'docs/README.md': `${ok('map')}\n${long(80)}\n`,
      'docs/a/map.md': `${ok('map')}\n${long(150)}\n`,
      'docs/a/std.md': `${ok('standard')}\n${long(290)}\n`,
      'docs/a/guide.md': `${ok('guide')}\n${long(900)}\n`,
      'docs/a/ref.md': `${ok('reference')}\n# Ref\n\n## Small\n\n${long(10)}\n\n## Big one\n\n${long(201)}\n`,
    })
    const found = ids(dir)
    expect(found).toContain('too-long:README.md')
    expect(found).toContain('too-long:a/map.md')
    expect(found).not.toContain('too-long:a/std.md')
    expect(found).not.toContain('too-long:a/guide.md')
    expect(found).toContain('section-too-long:a/ref.md#big-one')
    expect(found).not.toContain('section-too-long:a/ref.md#small')
  })

  it('checks rules: once in a page, named in the header, checked in a standard', () => {
    const dir = repo({
      ...clean,
      'docs/standards/more.md': `${ok('standard', { rules: 'D1, K1-K3' })}\n| Id | Rule | Checked by |\n|---|---|---|\n| D1 | Again, another page. | review |\n| K1 | Unchecked. | |\n| K2 | Twice. | review |\n| K2 | Twice. | review |\n`,
      'docs/standards/nocol.md': `${ok('standard')}\n| Rule | Text |\n|---|---|\n| R1 | No column. |\n| R2 | No column. |\n`,
      'docs/guide.md': `${ok('guide')}\n| # | Rule |\n|---|---|\n| G1 | A guide need not say. |\n| G2 | Nor here. |\n`,
    })
    const found = ids(dir)
    expect(found.filter((id) => id.startsWith('duplicate-rule'))).toEqual(['duplicate-rule:standards/more.md:K2'])
    expect(found).toContain('missing-rule:K3')
    expect(found).not.toContain('missing-rule:K1')
    expect(found).not.toContain('missing-rule:D1')
    expect(found).toContain('unchecked-rule:K1')
    expect(found).toContain('unchecked-rule:R1')
    expect(found).not.toContain('unchecked-rule:G1')
    expect(found).not.toContain('unchecked-rule:D1')
  })

  it('finds a checker path that does not exist', () => {
    const dir = repo({
      ...clean,
      'docs/standards/data.md': clean['docs/standards/data.md']
        .replace('checked-by: tools/store.mjs', 'checked-by: crates/gone tests; tools/store.mjs')
        .replace('`tools/store.mjs`', '`tools/missing.mjs`; review'),
    })
    const found = ids(dir)
    expect(found).toContain('missing-checker:crates/gone')
    expect(found).toContain('missing-checker:tools/missing.mjs')
    expect(found).not.toContain('missing-checker:tools/store.mjs')
  })

  it('finds broken links and anchors, not in code', () => {
    const dir = repo({
      ...clean,
      'docs/sdk/links.md': `${ok('guide')}\n# Links\n\n## Here\n\n[a](../standards/data.md#rules) [b](../standards/data.md#nope) [c](gone.md) [d](#here) [e](#there)\n[f](../../CHANGELOG.md#anything) [g](../../NOPE.md) [h](https://kition.ai/x.md) \`[i](code.md)\`\n\n\`\`\`\n[j](fenced.md)\n\`\`\`\n`,
    })
    const found = checkDocs(dir).filter((f) => f.id.startsWith('broken-link'))
    expect(found.map((f) => f.id)).toEqual([
      'broken-link:sdk/links.md->../standards/data.md#nope',
      'broken-link:sdk/links.md->gone.md',
      'broken-link:sdk/links.md->#there',
      'broken-link:sdk/links.md->../../NOPE.md',
    ])
    expect(found[0].line).toBe(11)
  })

  it('finds private references and bad routes', () => {
    const plan = ['kition', 'plan'].join('-')
    const dir = repo({
      ...clean,
      'docs/sdk/leak.md': `${ok('guide')}\nSee ${plan}/plans and the KitionCIFirst pool.\n`,
      'docs/routes.json': JSON.stringify({ routes: [{ match: 'x/**', read: ['standards/data.md', 'gone.md#a'], why: 'w' }] }),
    })
    const found = ids(dir)
    expect(found).toContain(`private-reference:sdk/leak.md:${plan}`)
    expect(found).toContain('private-reference:sdk/leak.md:KitionCI')
    expect(found).toContain('bad-route:gone.md#a')
    expect(found).not.toContain('bad-route:standards/data.md')
  })

  it('compares with the known list, which only gets shorter', () => {
    const findings = [{ id: 'a' }, { id: 'b' }]
    expect(compareKnown(findings, ['a', 'c'])).toEqual({ known: 1, fresh: ['b'], stale: ['c'] })
  })

  it('runs as a command line with --check and --write-known', () => {
    const dir = repo({ ...clean, 'docs/sdk/old.md': '# Old\n' })
    const known = path.join(dir, 'tools/docs-known.json')
    let run = spawnSync(process.execPath, [tool, '--root', dir, '--check'], { encoding: 'utf8' })
    expect(run.status).toBe(1)
    expect(run.stdout).toContain('no-header:sdk/old.md  sdk/old.md:1')
    expect(run.stdout.trim().split('\n').at(-1)).toBe('1 findings, 0 known, 1 new')
    run = spawnSync(process.execPath, [tool, '--root', dir, '--write-known'], { encoding: 'utf8' })
    expect(run.status).toBe(0)
    expect(JSON.parse(fs.readFileSync(known, 'utf8'))).toEqual({ format: 1, findings: ['no-header:sdk/old.md'] })
    run = spawnSync(process.execPath, [tool, '--root', dir, '--check'], { encoding: 'utf8' })
    expect(run.status).toBe(0)
    fs.rmSync(path.join(dir, 'docs/sdk/old.md'))
    run = spawnSync(process.execPath, [tool, '--root', dir, '--check'], { encoding: 'utf8' })
    expect(run.status).toBe(1)
    expect(run.stdout).toContain('stale known finding: no-header:sdk/old.md')
  })
})
