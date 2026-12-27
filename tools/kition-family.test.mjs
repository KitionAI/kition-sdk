// The Kition family (tools/kition-family.mjs): one source, the family of
// templates/community/repositories.json, rendered for READMEs, npm and the organization profile.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { FAMILY_BEGIN, FAMILY_END, ORG_PROFILE, familyBlock, findBlocks, kitFormats, kitOf, readData, readFamily, renderFamily, renderOrgProfile, shortLine, withTail, withoutFamily } from './kition-family.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const data = readData()
const family = readFamily(data)
const ORDER = ['note', 'table', 'board', 'doc', 'sheet', 'slide', 'pdf', 'html', 'photo', 'vector', 'layout', 'design', 'film', 'motion', 'cad', 'scene']
const PRODUCTS = ['Kition Desktop', 'Kition Showcase', 'Kition SDK', '`kition` command line', 'Kition One', 'Kit Harness Protocol (KHP)', 'Kition Tessera', 'Kition Universe', 'Kition Resources']
/** Names that are private or frozen, and never in the family. */
const PRIVATE = [/\bkiv\b/i, /khp-bench/i, /Kition Cloud/i, /sponsor/i, /Kition Kits/]

describe('the family data', () => {
  it('lists the products and the 16 kits by product line, in the fixed order', () => {
    expect(family.products.map((product) => product.name)).toEqual(PRODUCTS)
    expect(family.lines.map((line) => [line.name, line.kits.length])).toEqual([['Office', 8], ['Design', 4], ['Media', 2], ['Engineering', 2]])
    expect(family.kits.map((info) => info.kit)).toEqual(ORDER)
    expect(family.kits.some((info) => 'preview' in info)).toBe(false)
    for (const product of family.products) for (const [, url] of product.links) expect(url).toMatch(/^https:\/\//)
  })

  it('takes each kit from its repository entry, the short line from its description', () => {
    expect(kitOf('note')).toEqual({
      kit: 'note',
      title: 'Kition Note',
      name: 'Note',
      github: 'KitionAI/kition-note',
      url: 'https://github.com/KitionAI/kition-note',
      description: 'Kition Note: a Markdown editor that never rewrites your file, for people and AI agents',
      short: 'A Markdown editor that never rewrites your file',
    })
    expect(kitOf('pdf').short).toBe('Read and edit PDF files')
    expect(shortLine({ title: 'Kition X', description: 'Kition X: an editor, for people and AI agents' })).toBe('An editor')
    expect(() => kitOf('nope')).toThrow('"nope" is not a kit of templates/community/repositories.json (no kit entry kition-nope)')
  })

  it('leaves out a kit whose entry is not of the family yet, and lists every other', () => {
    const later = structuredClone(data)
    later.repositories['kition-later'] = { ...later.repositories['kition-motion'], title: 'Kition Later', family: false }
    expect(readFamily(later)).toEqual(family)
    const kits = Object.entries(data.repositories).filter(([, entry]) => entry.profile === 'kit' && entry.family !== false)
    expect(family.kits.map((info) => `kition-${info.kit}`).sort()).toEqual(kits.map(([name]) => name).sort())
  })

  it('has Kition Music in both registries, and in no product line before its entry is of the family', () => {
    expect(data.repositories['kition-music']).toMatchObject({ profile: 'kit', title: 'Kition Music', github: 'KitionAI/kition-music', family: false })
    expect(data.repositories['kition-music'].build).toContain('cd web && pnpm install && pnpm engine && pnpm test:open')
    const quality = JSON.parse(fs.readFileSync(path.join(root, 'templates/quality/repositories.json'), 'utf8'))
    expect(quality.repositories['kition-music']).toEqual({ check: 'cargo fmt --all -- --check', fullChecks: 'kit-ci' })
    const early = structuredClone(data)
    early.family.lines[2].kits.push('music')
    expect(() => readFamily(early)).toThrow('kit music is in the product line Media, and its entry says it is not of the family yet')
    delete early.repositories['kition-music'].family
    expect(readFamily(early).kits.map((info) => info.kit)).toContain('music')
  })

  it('refuses a kit entry in no product line, a kit twice, a relative link', () => {
    const copy = () => JSON.parse(JSON.stringify(data))
    const dropped = copy()
    dropped.family.lines[2].kits = ['film']
    expect(() => readFamily(dropped)).toThrow('kit entry kition-motion is in no product line')
    const twice = copy()
    twice.family.lines[3].kits.push('note')
    expect(() => readFamily(twice)).toThrow('kit note in two product lines')
    const relative = copy()
    relative.family.products[0].links[0][1] = 'docs/x.md'
    expect(() => readFamily(relative)).toThrow('desktop: a link is [label, https URL]')
  })
})

describe('the family section', () => {
  it('bolds a kit README\'s own kit, not linked, and links every other kit, with no maturity labels', () => {
    const text = renderFamily(family, { kit: 'note' })
    expect(text.startsWith('## The Kition family\n\n')).toBe(true)
    expect(text).toContain('| Office | **Note** · [Table](https://github.com/KitionAI/kition-table) · ')
    expect(text).not.toContain('[Note](')
    expect(text).toContain('[HTML](https://github.com/KitionAI/kition-html) |')
    expect(text).toContain('[Design](https://github.com/KitionAI/kition-design) |')
    expect(text).toContain('| Engineering | [CAD](https://github.com/KitionAI/kition-cad) · [Scene](https://github.com/KitionAI/kition-scene) |')
    expect(renderFamily(family, { kit: 'scene' })).toContain('**Scene** |')
    expect(text).not.toContain('Preview')
    // The kits in their fixed order.
    const order = [...text.matchAll(/(?:\[|\*\*)(\w+)(?:\]|\*\*)(?:\(https:\/\/github\.com\/KitionAI\/kition-\w+\))?/g)].map((match) => match[1].toLowerCase())
    expect(order.filter((name) => ORDER.includes(name))).toEqual(ORDER)
  })

  it('lists the products in order, bolds the README\'s own product, and has no private product', () => {
    const text = renderFamily(family, { product: 'sdk' })
    const rows = text.split('\n').filter((line) => line.startsWith('| ') && line.split(' | ').length === 3)
    expect(rows.slice(2).map((row) => row.slice(2).split(' | ')[0])).toEqual(PRODUCTS.map((name) => (name === 'Kition SDK' ? '**Kition SDK**' : name)))
    expect(renderFamily(family)).not.toContain('**')
    for (const text of [renderFamily(family), renderOrgProfile(family)]) {
      for (const name of PRIVATE) expect(text).not.toMatch(name)
      // Every link is absolute (npm shows it away from GitHub).
      for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) expect(target).toMatch(/^https:\/\//)
    }
  })

  it('sits between markers, which find and strip it', () => {
    const block = familyBlock(family, { kit: 'film' })
    expect(block.startsWith(`${FAMILY_BEGIN}\n## The Kition family\n`)).toBe(true)
    expect(block.endsWith(`${FAMILY_END}\n`)).toBe(true)
    const readme = `# X\n\nText.\n\n${block}\n## License\n\nApache-2.0.\n`
    expect(findBlocks(readme)).toEqual({ blocks: [{ start: readme.indexOf(FAMILY_BEGIN), end: readme.indexOf('\n## License') }], broken: false })
    expect(withoutFamily(readme)).toBe('# X\n\nText.\n\n\n## License\n\nApache-2.0.\n')
    expect(findBlocks(`a\n${FAMILY_BEGIN}\nb\n`).broken).toBe(true)
    expect(findBlocks(`a\n${FAMILY_END}\n`).broken).toBe(true)
  })
})

describe('the generated files', () => {
  it('writes the org profile: the tagline, where to start, the products and the kits with their short lines', () => {
    const text = renderOrgProfile(family)
    expect(text.split('\n').filter((line) => line.startsWith('# '))).toEqual(['# Kition: the open pro suite for AI.'])
    expect(text).toContain('- **Use it:** [kition.ai](https://kition.ai)\n- **Build with it:** [developer.kition.ai](https://developer.kition.ai)\n- **Give it to your agent:** `npx @kition/cli`')
    expect(text).toContain('| Office | [Note](https://github.com/KitionAI/kition-note) | A Markdown editor that never rewrites your file |\n|  | [Table](https://github.com/KitionAI/kition-table) | Tables, views and dashboards in one file |')
    expect(text).toContain('| Engineering | [CAD](https://github.com/KitionAI/kition-cad) | A 2D CAD editor for .dxf drawings |\n|  | [Scene](https://github.com/KitionAI/kition-scene) | A 3D scene editor |')
    expect(fs.readFileSync(path.join(root, ORG_PROFILE), 'utf8')).toBe(text)
  })

  it('shows every kit in the org profile: a card each, in the family\'s order, and the number of kits from the data', () => {
    const text = renderOrgProfile(family)
    const cards = [...text.matchAll(/<a href="https:\/\/github\.com\/KitionAI\/kition-([a-z]+)"><img src="[^"]*\/docs\/readme\/kits\/([a-z]+)\.webp"/g)]
    expect(cards.map((card) => card[1])).toEqual(ORDER)
    expect(cards.map((card) => card[2])).toEqual(ORDER)
    for (const [, kit] of text.matchAll(/\/kition-([a-z]+)\/main\/assets\/readme\/hero\.png/g)) expect(ORDER).toContain(kit)
    // A number of kits, editors or professional editors in the text is the family's.
    const counts = [...text.matchAll(/\b(\d+) (?:same )?(?:professional )?(?:kits|editors)\b/g)].map((match) => Number(match[1]))
    expect(counts.length).toBeGreaterThan(4)
    expect(new Set(counts.filter((count) => count !== 16))).toEqual(new Set())
    const seventeen = renderOrgProfile({ ...family, kits: [...family.kits, family.kits[0]] })
    expect(seventeen).toContain('is an open-source suite of 17 professional editors')
  })

  it('says coming soon in the org profile of the products the data marks so, in the table and in the text', () => {
    const text = renderOrgProfile(family)
    expect(family.products.filter((product) => product.soon).map((product) => product.name)).toEqual(['Kition One'])
    expect(text).toContain('\n## Kition One: coming soon\n')
    expect(text).toContain('\n| Kition One (coming soon) | ')
    expect(text.match(/coming soon/gi)).toHaveLength(3) // where to start, the section's title and the table
    expect(renderFamily(family)).not.toMatch(/coming soon/i)
  })

  it('writes the org profile\'s pictures and HTML links with absolute addresses, each picture with an alt', () => {
    const text = renderOrgProfile(family)
    const targets = [...text.matchAll(/(?:href|src)="([^"]*)"/g)].map((match) => match[1])
    expect(targets.length).toBeGreaterThan(40)
    for (const target of targets) expect(target).toMatch(/^https:\/\/[^\s]+$/)
    for (const [tag] of text.matchAll(/<img [^>]*>/g)) expect(tag).toMatch(/ alt="[^"]{10,}"/)
    expect(() => renderOrgProfile(family, 'A {{typo}}.\n')).toThrow(/unknown placeholder typo/)
  })

  it('writes and checks the profile of a KitionAI/.github checkout', () => {
    const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'org-profile-'))
    const run = (...args) => spawnSync(process.execPath, [path.join(root, 'tools', 'kition-family.mjs'), ...args], { encoding: 'utf8' })
    try {
      expect(run('--check', '--org-profile', checkout).status).toBe(2) // not a git checkout
      fs.mkdirSync(path.join(checkout, '.git'))
      const file = path.join(checkout, 'profile', 'README.md')
      expect(run('--check', '--org-profile', checkout)).toMatchObject({ status: 1, stdout: `missing: ${file}\n` })
      expect(fs.existsSync(path.dirname(file))).toBe(false)
      expect(run('--org-profile', checkout)).toMatchObject({ status: 0, stdout: `create: ${file}\n` })
      expect(fs.readFileSync(file, 'utf8')).toBe(renderOrgProfile(family))
      expect(run('--check', '--org-profile', checkout).status).toBe(0)
      fs.appendFileSync(file, 'edited\n')
      expect(run('--check', '--org-profile', checkout)).toMatchObject({ status: 1, stdout: `differs: ${file}\n` })
    } finally {
      fs.rmSync(checkout, { recursive: true, force: true })
    }
  })

  it('keeps a package README\'s own text and replaces or appends its tail', () => {
    expect(withTail('# @kition/x\n\nWhat it is.\n\nLicense: Apache-2.0\n', 'TAIL\n')).toBe('# @kition/x\n\nWhat it is.\n\nLicense: Apache-2.0\n\nTAIL\n')
    const once = withTail('# @kition/x\n\nWhat it is.\n', `${FAMILY_BEGIN}\nold\n${FAMILY_END}\n`)
    expect(withTail(once, `${FAMILY_BEGIN}\nnew\n${FAMILY_END}\n`)).toBe(`# @kition/x\n\nWhat it is.\n\n${FAMILY_BEGIN}\nnew\n${FAMILY_END}\n`)
  })

  it('reads a kit.json\'s formats for the tables', () => {
    expect(kitFormats({ formats: [{ extensions: ['md', '.markdown'] }, { extensions: ['md'] }], creates: [{ extension: 'md' }], exports: [] })).toEqual({ opens: '`.md`, `.markdown`', creates: '`.md`', exports: '—' })
    expect(kitFormats(null)).toEqual({ opens: '—', creates: '—', exports: '—' })
  })
})
