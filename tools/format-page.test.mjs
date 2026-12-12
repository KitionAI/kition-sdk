import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BEGIN, END, SHARED_PAGE, SHARED_TYPES, findSchema, generate, replaceGenerated, sharedTypesPage, summary, toolIdLine, undescribed } from './format-page.mjs'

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
        frame: { kind: 'json', type: 'office.Frame' },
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

  it('links a variant given by a type, shows one more level of members, the schema\'s units, hex, dates and lengths (M29, M31)', () => {
    const own = {
      kdm: 1,
      kit: 'kit.sample',
      schemaVersion: 1,
      root: 'Item',
      units: { tick: { description: '1/254016000000 s' } },
      definitions: {
        Footage: { members: { file: { type: 'kdm.Link' }, frames: { items: { members: { at: { kind: 'integer', unit: 'tick' }, digest: { format: 'hex', minLength: 16, maxLength: 16 } } } } } },
        Vector: { items: { kind: 'number' } },
      },
      types: {
        Item: {
          fields: {
            data: { kind: 'json', variants: { footage: { type: 'Footage' }, solid: { members: { color: { format: 'rgb' } } }, gap: {} } },
            start: { kind: 'integer', unit: 'tick', description: 'Where it starts.' },
            turn: { kind: 'number', unit: 'deg' },
            at: { kind: 'json', type: 'Vector', unit: 'm' },
            made: { kind: 'json', format: 'date' },
            style: { kind: 'json', members: { font: { members: { name: { kind: 'string' }, size: { unit: 'pt' } } }, from: { values: ['package', ''] } } },
            parts: { kind: 'json', items: { members: { path: { kind: 'string' }, bytes: { type: 'kdm.AssetRef' } } } },
          },
        },
      },
    }
    const page = generate(own)
    expect(page).toContain('Told apart by the one member it holds:\n- `footage`: [`Footage`](#footage)\n- `solid`: `color`: `#RRGGBB`\n- `gap`: no further members')
    expect(page).toContain('| `start` | integer | [`tick`](#domain-units) | Where it starts. |')
    expect(page).toContain('| `turn` | number | degrees |  |')
    expect(page).toContain('| `at` | json | [`Vector`](#vector); in metres |  |')
    expect(page).toContain('| `made` | json | ISO 8601 UTC date |  |')
    expect(page).toContain('| `from` | one of `package`, `""` |')
    expect(page).toContain('`Item.style.font` members:\n\n| Member | Value | Unit | Default | Meaning |\n| --- | --- | --- | --- | --- |\n| `name` | string |  | required |  |\n| `size` | number | points | required |  |')
    expect(page).toContain('`Item.parts[]` members:')
    expect(page).toContain('| `bytes` | [`kdm.AssetRef`]')
    expect(page).toContain('`Footage.frames[]` members:')
    expect(page).toContain('| `at` | integer | [`tick`](#domain-units) | required |  |')
    expect(page).toContain('| `digest` | hexadecimal digits (16 characters) |  | required |  |')
    expect(page).toContain('## Domain units\n\nThe units of the kit\'s domain the schema declares (`units`), beside KitModel M29\'s; a `unit` names one of them:\n\n| Unit | What it is |\n| --- | --- |\n| `tick` | 1/254016000000 s |')
    expect(page.indexOf('## Domain units')).toBeLessThan(page.indexOf('## Shared types'))
    expect(page).toContain('The schema describes every value.')
    expect(summary({ format: 'hex', minLength: 6, maxLength: 8 })).toBe('hexadecimal digits (≥ 6 characters, ≤ 8 characters)')
    expect(summary({ type: 'Vector', unit: 'm' }, (name) => name)).toBe('Vector')
    expect(undescribed({ ...own, types: { A: { fields: { u: { kind: 'json', unit: 'pt' } } } } })).toEqual([])
  })

  it('finds the one model/schema.json a repository holds, and a --schema path from the repository', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'format-page-'))
    expect(findSchema(dir)).toBeUndefined()
    fs.mkdirSync(path.join(dir, 'crates', 'kit', 'model'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'node_modules', 'x', 'model'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'crates', 'kit', 'model', 'schema.json'), JSON.stringify(schema))
    fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'model', 'schema.json'), '{}')
    expect(findSchema(dir)).toBe(path.join(dir, 'crates', 'kit', 'model', 'schema.json'))
    execFileSync('node', [tool, dir])
    execFileSync('node', [tool, dir, '--check', '--schema', 'crates/kit/model/schema.json'])
    fs.mkdirSync(path.join(dir, 'crates', 'other', 'model'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'crates', 'other', 'model', 'schema.json'), JSON.stringify(schema))
    expect(findSchema(dir)).toBeUndefined()
    expect(() => execFileSync('node', [tool, dir, '--check'], { stdio: 'pipe' })).toThrow()
  })

  it('keeps the shared types page up to date with schemas/shared-types.json', () => {
    const page = sharedTypesPage(JSON.parse(fs.readFileSync(SHARED_TYPES, 'utf8')))
    expect(fs.readFileSync(path.join(root, SHARED_PAGE), 'utf8')).toBe(page)
    expect(page).toContain('## kdm.Color')
  })
})

describe('a tool id with a second prefix (toolId.prefixBy)', () => {
  it("prints each prefix a word gives, beside the type's own", () => {
    const schema = {
      kdm: 1,
      kit: 'kit.demo',
      schemaVersion: 1,
      root: 'Doc',
      types: {
        Doc: { fields: { nodes: { kind: 'list', of: 'Node' } } },
        Node: {
          fields: { id: { kind: 'integer', readOnly: true }, data: { kind: 'json' } },
          toolId: { field: 'id', prefix: 'shape:', prefixBy: { member: 'data.kind', prefixes: { layer: 'layer:' } } },
        },
      },
    }
    expect(generate(schema)).toContain('tool id `shape:` + `id`; `layer:` where `data.kind` is `layer`.')
    expect(toolIdLine({ field: 'id', prefix: 'item:', prefixBy: { member: 'kind', prefixes: { comp: 'comp:', sequence: 'sequence:' } } })).toBe(
      'tool id `item:` + `id`; `comp:` where `kind` is `comp`; `sequence:` where `kind` is `sequence`',
    )
    expect(toolIdLine({ field: 'key', prefix: 'style:' })).toBe('tool id `style:` + `key`')
  })
})
