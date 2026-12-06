import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BEGIN, END, SHARED_PAGE, SHARED_TYPES, generate, replaceGenerated, sharedTypesPage, summary, undescribed } from './format-page.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tool = path.join(root, 'tools', 'format-page.mjs')

const schema = {
  kdm: 1,
  kit: 'kit.sample',
  schemaVersion: 3,
  root: 'Deck',
  types: {
    Deck: { fields: { title: { kind: 'string' }, slides: { kind: 'list', of: 'Slide' }, raw: { kind: 'json' } } },
    Slide: {
      fields: {
        look: { kind: 'map', entries: { fill: { type: 'office.Fill', optional: true }, kind: { values: ['shape', 'textBox'], default: 'shape' } } },
        frame: { kind: 'json', type: 'office.Xfrm' },
        text: { kind: 'text', marks: { size: { expand: 'after', unit: 'pt' }, bold: { expand: 'after' }, link: { expand: 'none', type: 'office.Hyperlink' } } },
      },
    },
  },
}

describe('format page', () => {
  it('writes the object types, their described values, marks, shared types and what is undescribed', () => {
    const page = generate(schema)
    expect(page.startsWith(BEGIN) && page.endsWith(END)).toBe(true)
    expect(page).toContain('### `Deck`')
    expect(page.indexOf('### `Deck`')).toBeLessThan(page.indexOf('### `Slide`'))
    expect(page).toContain('| `slides` | list | `Slide` |  |')
    expect(page).toContain('| `fill` | [`office.Fill`](https://github.com/KitionAI/kition-sdk/blob/main/docs/platform/shared-types.md#officefill) |  |  |  |')
    expect(page).toContain('| `kind` | one of `shape`, `textBox` |  | `"shape"` |  |')
    expect(page).toContain('| `size` | after | number | points |')
    expect(page).toContain('| `bold` | after | **not described** |  |')
    expect(page).toContain('- [`office.Hyperlink`]')
    expect(undescribed(schema)).toEqual(['Deck.raw', 'Slide.text mark bold'])
    expect(page).toContain('- `Deck.raw`')
  })

  it('says what a description holds in one line', () => {
    expect(summary({ unit: 'pt', minimum: 0 })).toBe('number (≥ 0)')
    expect(summary({ items: { kind: 'number', nullable: true } })).toBe('array of number or `null`')
    expect(summary({ tag: 'kind', variants: { a: {}, b: {} } })).toBe('object tagged by `kind`: `a`, `b`')
    expect(summary({ oneOf: [{ kind: 'string' }, { members: { ref: { kind: 'string' } } }] })).toBe('string, or object: `ref`')
  })

  it('keeps the hand-written sections and changes nothing when run again', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'format-page-'))
    fs.mkdirSync(path.join(dir, 'model'))
    fs.writeFileSync(path.join(dir, 'model', 'schema.json'), JSON.stringify(schema))
    execFileSync('node', [tool, dir])
    const file = path.join(dir, 'docs', 'format.md')
    const first = fs.readFileSync(file, 'utf8')
    expect(first).toContain('## The file and its entries')
    fs.writeFileSync(file, first.replace('## Units\n', '## Units\n\nLengths are points.\n'))
    execFileSync('node', [tool, dir, '--check'])
    schema.types.Deck.fields.title.optional = true
    fs.writeFileSync(path.join(dir, 'model', 'schema.json'), JSON.stringify(schema))
    expect(() => execFileSync('node', [tool, dir, '--check'], { stdio: 'pipe' })).toThrow()
    execFileSync('node', [tool, dir])
    const again = fs.readFileSync(file, 'utf8')
    expect(again).toContain('Lengths are points.')
    expect(again).toContain('| `title` | string |  | optional |')
    expect(replaceGenerated(again, generate(schema))).toBe(again)
  })

  it('renders whole values, prefixes, entry types and the schema\'s own definitions (M31)', () => {
    const own = {
      kdm: 1,
      kit: 'kit.sample',
      schemaVersion: 1,
      root: 'Deck',
      definitions: {
        Group: { description: 'A group of shapes.', members: { name: { kind: 'string' }, children: { items: { type: 'Group' }, optional: true } } },
        KeptPart: { members: { path: { kind: 'string' }, bytes: { type: 'kdm.AssetRef' } } },
      },
      types: {
        Deck: {
          fields: {
            parts: { kind: 'json', items: { type: 'KeptPart' }, description: 'Kept package parts.' },
            background: { kind: 'json', tag: 'kind', variants: { fill: { members: { fill: { type: 'office.Fill' } } }, ref: { members: { idx: { kind: 'integer' } } } } },
            tree: { kind: 'json', type: 'Group' },
            ink: { kind: 'map', prefixes: { 'stroke:': { members: { n: { kind: 'integer' }, stroke: { type: 'office.InkStroke' } } } } },
            chart: { kind: 'map', entriesType: 'office.Chart' },
          },
        },
      },
    }
    const page = generate(own)
    expect(page).toContain('| `parts` | json | array of [`KeptPart`](#keptpart) | Kept package parts. |')
    expect(page).toContain('| `background` | json | object tagged by `kind`: `fill`, `ref` |  |')
    expect(page).toContain('Told apart by `kind`:\n- `fill`: `fill`: [`office.Fill`]')
    expect(page).toContain('| `ink` | map | entries `stroke:…` |  |')
    expect(page).toContain('| `stroke:…` | object: `n`, `stroke` |')
    expect(page).toContain('| `chart` | map | entries are the members of [`office.Chart`]')
    expect(page).toContain('## Definitions')
    expect(page).toContain('### `Group`\n\nA group of shapes.')
    expect(page).toContain('| `children` | array of [`Group`](#group) |')
    expect(page.indexOf('## Definitions')).toBeLessThan(page.indexOf('## Shared types'))
    expect(page).toContain('- [`kdm.AssetRef`]')
    expect(page).toContain('- [`office.InkStroke`]')
    expect(page).not.toContain('- [`Group`]')
    expect(page).toContain('The schema describes every value.')
    expect(undescribed({ ...own, types: { Deck: { fields: { raw: { kind: 'json', description: 'x' }, words: { kind: 'json', values: ['a'] } } } } })).toEqual(['Deck.raw'])
  })

  it('keeps the shared types page up to date with schemas/shared-types.json', () => {
    const page = sharedTypesPage(JSON.parse(fs.readFileSync(SHARED_TYPES, 'utf8')))
    expect(fs.readFileSync(path.join(root, SHARED_PAGE), 'utf8')).toBe(page)
    expect(page).toContain('## office.Color')
  })
})
