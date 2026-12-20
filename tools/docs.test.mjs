import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { expandRules, globToRegExp, headings, loadPages, parseHeader, ruleRows, slug } from './docs-lib.mjs'
import { findPages, forPath, mapLines, ruleLines, sectionLines } from './docs.mjs'

const tool = path.join(path.dirname(fileURLToPath(import.meta.url)), 'docs.mjs')
const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kition-docs-'))
  dirs.push(dir)
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  return dir
}

const header = (fields) => `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n')}\n---\n`

const dataPage = `${header({
  layer: 'standard',
  summary: "Where a document's data lives: its file, one folder per fileId.",
  'read-when': 'You store anything that is not in the file.',
  rules: 'D1-D3',
  'checked-by': 'tools/store.mjs',
})}
# Document data

## Rules

| Id | Rule | Checked by |
|---|---|---|
| D1 | The file wins. | tools/store.mjs |
| **D2** | One folder per fileId. | review |
| D3 | Attachments are shared. | |

## Why

The reasons.

### The state is working state

Never a home.

## Changes

- 2026-12-20: first.
`

const fixture = () =>
  repo({
    'docs/standards/document-data.md': dataPage,
    'docs/architecture/README.md': `${header({ layer: 'map', summary: 'The layers of the system.', 'read-when': 'You change a repository for the first time.' })}\n# Map\n\n## Layers\n\nText.\n`,
    'docs/platform/reference/ui-protocol.md': `${header({ layer: 'reference', summary: 'The Kit UI protocol messages.', 'read-when': 'You send a message between a kit and its host.' })}\n# UI protocol\n\n## host/kdmStateWrite\n\nWrites the state.\n\n## host/kdmStateRead\n\nReads it.\n`,
    'docs/sdk/old.md': '# Old page\n\n## Storing data\n\nNo header yet.\n',
    'docs/sdk/skill/SKILL.md': '---\nname: kits\ndescription: A skill.\n---\n\n# Skill\n',
    'docs/routes.json': JSON.stringify({
      routes: [
        { match: 'crates/kition-kdm/**', read: ['standards/document-data.md', 'architecture/README.md'], why: 'the model' },
        { match: 'kition-*/crates/**/cmd/**', read: ['platform/reference/ui-protocol.md'], why: 'commands' },
        { match: '**/*.rs', read: ['architecture/README.md', 'sdk/old.md'], why: 'any Rust' },
      ],
    }),
  })

describe('the page header', () => {
  it('reads flat key: value lines and their line numbers', () => {
    const parsed = parseHeader(dataPage)
    expect(parsed.fields.layer).toBe('standard')
    expect(parsed.fields.summary).toBe("Where a document's data lives: its file, one folder per fileId.")
    expect(parsed.lines.rules).toBe(5)
    expect(parsed.end).toBe(7)
    expect(parsed.foreign).toBe(false)
  })

  it('drops a trailing comment and knows a foreign header', () => {
    expect(parseHeader('---\nlayer: standard   # map | guide\n---\n').fields.layer).toBe('standard')
    expect(parseHeader('---\nname: kits\ndescription: x\n---\n').foreign).toBe(true)
    expect(parseHeader('# No header\n')).toBe(null)
  })

  it('expands rule ranges by number with the same prefix', () => {
    expect(expandRules('D1-D3, K11-K12,X1')).toEqual(['D1', 'D2', 'D3', 'K11', 'K12', 'X1'])
  })
})

describe('headings and rules', () => {
  it('makes GitHub anchors, numbering repeats, ignoring code blocks', () => {
    expect(slug('host/kdmStateWrite')).toBe('hostkdmstatewrite')
    expect(slug('The `state.bin` part (D5), and more!')).toBe('the-statebin-part-d5-and-more')
    expect(slug('[Link](x.md) **bold**')).toBe('link-bold')
    const list = headings('# A\n\n```\n# not a heading\n```\n\n## B\n\n## B\n')
    expect(list.map((h) => [h.level, h.text, h.line, h.anchor])).toEqual([
      [1, 'A', 1, 'a'],
      [2, 'B', 7, 'b'],
      [2, 'B', 9, 'b-1'],
    ])
  })

  it('finds rule rows with their Checked by cell', () => {
    const rows = ruleRows(dataPage)
    expect(rows.map((row) => [row.id, row.line, row.checkedBy])).toEqual([
      ['D1', 15, 'tools/store.mjs'],
      ['D2', 16, 'review'],
      ['D3', 17, ''],
    ])
    expect(ruleRows('| # | Rule |\n|---|---|\n| R1 | a |\n| R2 | b |\n').map((row) => [row.id, row.checkedBy])).toEqual([
      ['R1', null],
      ['R2', null],
    ])
  })

  it('counts a table only under a rule header with two ids of one prefix', () => {
    const table = (head, ...ids) => `| ${head} | Text |\n|---|---|\n${ids.map((id) => `| ${id} | t |\n`).join('')}`
    expect(ruleRows(table('Key', 'F1', 'F2'))).toEqual([])
    expect(ruleRows(table('Rule', 'M29'))).toEqual([])
    expect(ruleRows(table('Rule', 'D1', 'K1'))).toEqual([])
    expect(ruleRows(table('Rule', 'D1', 'nope', 'D2', 'K1')).map((row) => row.id)).toEqual(['D1', 'D2', 'K1'])
    for (const head of ['#', 'rule', 'Id', 'ID', '**Rule**', '']) expect(ruleRows(table(head, 'A1', 'A2'))).toHaveLength(2)
  })

  it('matches globs with * and **', () => {
    expect(globToRegExp('kition-*/crates/**/cmd/**').test('kition-doc/crates/engine/src/cmd/x.rs')).toBe(true)
    expect(globToRegExp('kition-*/web/**').test('kition-doc/crates/web/x')).toBe(false)
    expect(globToRegExp('**/*.rs').test('a.rs')).toBe(true)
    expect(globToRegExp('crates/kition-kdm/**').test('crates/kition-kdm/src/batch.rs')).toBe(true)
  })
})

describe('docs.mjs', () => {
  it('--map lists headed pages by layer and counts the rest', () => {
    const lines = mapLines(loadPages(fixture()))
    const text = lines.join('\n')
    expect(text.indexOf('architecture/README.md')).toBeLessThan(text.indexOf('standards/document-data.md'))
    expect(text.indexOf('standards/document-data.md')).toBeLessThan(text.indexOf('platform/reference/ui-protocol.md'))
    expect(lines).toContain("  standards/document-data.md  Where a document's data lives: its file, one folder per fileId.  [read when: You store anything that is not in the file.]")
    expect(text).not.toContain('sdk/old.md')
    expect(text).not.toContain('SKILL.md')
    expect(lines.at(-1)).toBe('1 pages have no header yet')
  })

  it('--find matches header fields and headings', () => {
    const lines = findPages(loadPages(fixture()), 'STATE')
    expect(lines).toContain('platform/reference/ui-protocol.md:9  ## host/kdmStateWrite')
    expect(lines).toContain('standards/document-data.md:23  ### The state is working state')
    expect(findPages(loadPages(fixture()), 'store anything')).toEqual(['standards/document-data.md:4  read-when: You store anything that is not in the file.'])
  })

  it('--find stops at 40 lines', () => {
    const many = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`docs/p${i}.md`, `# Topic ${i}\n`]))
    const lines = findPages(loadPages(repo(many)), 'topic')
    expect(lines).toHaveLength(41)
    expect(lines.at(-1)).toBe('… 5 more')
  })

  it('--rule prints the row, where it is and its Checked by', () => {
    const { lines, code } = ruleLines(loadPages(fixture()), 'D2')
    expect(code).toBe(0)
    expect(lines).toEqual(['D2 | One folder per fileId. | review', '  standards/document-data.md:16', '  checked by: review'])
    expect(ruleLines(loadPages(fixture()), 'D9')).toEqual({ lines: ['no rule D9'], code: 1 })
  })

  it('--rule prints every page that defines the id, and <page>:<id> picks one', () => {
    const rules = (text) => `| # | Rule |\n|---|---|\n| D1 | ${text} |\n| D2 | other |\n`
    const dir = repo({ 'docs/a.md': rules('a'), 'docs/x/b.md': rules('b'), 'docs/x/c.md': rules('c'), 'docs/y/c.md': rules('c2') })
    const pages = loadPages(dir)
    const all = ruleLines(pages, 'D1')
    expect(all.code).toBe(0)
    expect(all.lines).toEqual([
      'D1 | a', '  a.md:3', '  checked by: (the table has no Checked by column)', '',
      'D1 | b', '  x/b.md:3', '  checked by: (the table has no Checked by column)', '',
      'D1 | c', '  x/c.md:3', '  checked by: (the table has no Checked by column)', '',
      'D1 | c2', '  y/c.md:3', '  checked by: (the table has no Checked by column)',
    ])
    for (const spec of ['b:D1', 'x/b:D1', 'x/b.md:D1', 'x/c:D1']) {
      const one = ruleLines(pages, spec)
      expect(one.code).toBe(0)
      expect(one.lines).toHaveLength(3)
    }
    expect(ruleLines(pages, 'b:D1').lines[1]).toBe('  x/b.md:3')
    expect(ruleLines(pages, 'c:D1')).toEqual({ lines: ['c names more than one page: x/c.md, y/c.md'], code: 1 })
    expect(ruleLines(pages, 'z:D1')).toEqual({ lines: ['no page z'], code: 1 })
    expect(ruleLines(pages, 'a:D9')).toEqual({ lines: ['no rule D9 in a.md'], code: 1 })
  })

  it('--section prints one section, to the next heading of its level', () => {
    const { lines, code } = sectionLines(loadPages(fixture()), 'standards/document-data.md#why')
    expect(code).toBe(0)
    expect(lines).toEqual(['## Why', '', 'The reasons.', '', '### The state is working state', '', 'Never a home.', ''])
    expect(sectionLines(loadPages(fixture()), 'standards/document-data.md#nope').code).toBe(1)
    expect(sectionLines(loadPages(fixture()), 'nope.md#why').code).toBe(1)
  })

  it('--section without an anchor prints the header and the headings', () => {
    const { lines } = sectionLines(loadPages(fixture()), 'standards/document-data.md')
    expect(lines).toContain('layer: standard')
    expect(lines).toContain('  11  ## Rules  (#rules)')
    expect(lines).toContain('  23    ### The state is working state  (#the-state-is-working-state)')
    expect(lines.join('\n')).not.toContain('The reasons.')
  })

  it('--for prints the pages of every matching route once, with summaries', () => {
    const dir = fixture()
    const { lines, code } = forPath(dir, loadPages(dir), 'crates/kition-kdm/src/batch.rs')
    expect(code).toBe(0)
    expect(lines).toEqual([
      "standards/document-data.md  Where a document's data lives: its file, one folder per fileId.",
      'architecture/README.md  The layers of the system.',
      'sdk/old.md  (no header yet)',
    ])
    expect(forPath(dir, loadPages(dir), 'kition-doc/crates/engine/src/cmd/x.rs').lines[0]).toBe('platform/reference/ui-protocol.md  The Kit UI protocol messages.')
    expect(forPath(dir, loadPages(dir), 'README.md')).toEqual({ lines: ['no route for README.md'], code: 1 })
  })

  it('runs as a command line', () => {
    const dir = fixture()
    const run = spawnSync(process.execPath, [tool, '--root', dir, '--rule', 'D1'], { encoding: 'utf8' })
    expect(run.status).toBe(0)
    expect(run.stdout).toContain('D1 | The file wins. | tools/store.mjs')
    const bad = spawnSync(process.execPath, [tool, '--root', dir, '--bogus'], { encoding: 'utf8' })
    expect(bad.status).toBe(2)
  })
})
