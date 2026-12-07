import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { analyze, buildModel, loadConcepts } from './vocabulary.mjs'
import {
  answers, buildReference, classify, conceptUnit, firstSentence, kitPage, kitSources, main, paramType, setsField, storedRows,
} from './kit-reference.mjs'

const concepts = loadConcepts()
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-reference-'))
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }))

/** A workspace with one kit (`slide`) and an SDK checkout, both small. */
function workspace() {
  const root = path.join(temp, 'ws')
  const sdk = path.join(root, 'kition-sdk')
  const kit = path.join(root, 'kition-slide')
  fs.mkdirSync(path.join(sdk, 'schemas'), { recursive: true })
  fs.mkdirSync(path.join(sdk, 'packages/script/kits'), { recursive: true })
  fs.mkdirSync(path.join(kit, 'crates/kdm/kdm-model/model'), { recursive: true })
  fs.mkdirSync(path.join(kit, 'bindings/wasm/src'), { recursive: true })
  fs.writeFileSync(path.join(sdk, 'schemas/shared-types.json'), JSON.stringify({
    format: 1,
    types: { 'office.Fill': { members: { color: { type: 'kdm.Color' } } }, 'kdm.Color': { members: { rgb: { kind: 'string' } } } },
  }))
  fs.writeFileSync(path.join(kit, 'crates/kdm/kdm-model/model/schema.json'), JSON.stringify({
    kdm: 1, kit: 'kit.slide', schemaVersion: 3, root: 'File',
    types: {
      File: { fields: { slides: { kind: 'list', of: 'Shape' } } },
      Shape: {
        fields: {
          kind: { kind: 'enum', values: ['shape', 'line'] },
          xfrm: { kind: 'json', optional: true, members: { x: { kind: 'number', unit: 'pt' }, w: { kind: 'number', unit: 'pt', minimum: 0 } } },
          rotation: { kind: 'number', unit: 'rad', description: 'The turn. More words here.' },
          fill: { kind: 'json', type: 'office.Fill', optional: true },
          look: { kind: 'json', tag: 'kind', variants: { solid: { members: { opacity: { kind: 'number', unit: 'ratio' } } }, none: {} } },
          text: { kind: 'text', marks: { bold: { expand: 'after' } } },
          glow: { kind: 'json', type: 'Glow' },
        },
        derived: { bounds: { description: 'Painted bounds' } },
      },
    },
    definitions: { Glow: { members: { radius: { kind: 'number', unit: 'pt' } } } },
  }))
  fs.writeFileSync(path.join(sdk, 'packages/script/kits/slide.ts'), `// Generated.
// Kit package: @kition/slide@0.1.1 (commit 0000000).
export interface SlideCommands extends CommandMap {
  /** Turns a shape. */
  "shape.rotate": { id: string; /** in degrees */ rotation?: number; /** [x, y, w, h] in pt */ rect?: Array<number>; mode?: "fast" | "slow" }
  /** Inspects a shape. */
  "shape.inspect": { id: string }
}
`)
  fs.writeFileSync(path.join(kit, 'bindings/wasm/src/commands.json'), JSON.stringify({
    'shape.inspect': { output: { type: 'object', properties: { frame: { type: 'object' }, fill: { type: 'object' } } } },
  }))
  return { root, sdk }
}

describe('helpers', () => {
  it('keeps the first sentence, cut to a length', () => {
    expect(firstSentence('The turn. More words here.')).toBe('The turn.')
    expect(firstSentence('a'.repeat(200), 10)).toBe(`${'a'.repeat(9)}…`)
    expect(firstSentence(null)).toBe('')
  })

  it('says a parameter type and an answer in a few words', () => {
    expect(paramType({ type: 'array', items: { type: 'number' } })).toBe('list of number')
    expect(paramType({ type: 'object', properties: { x: {}, y: {} } })).toBe('{x, y}')
    expect(paramType({ anyOf: [{ enum: ['auto'] }, { type: 'number' }] })).toBe('enum \\| number')
    expect(answers({ type: 'object', properties: { frame: {}, fill: {} } })).toBe('{frame, fill}')
    expect(answers({ type: 'json', description: "The command's answer" })).toBe('')
  })

  it('writes one row per member, variant and mark, and links a named type', () => {
    const link = (n) => `<${n}>`
    const rows = storedRows('look', { kind: 'json', tag: 'kind', variants: { solid: { members: { opacity: { kind: 'number', unit: 'ratio', minimum: 0, maximum: 1 } } } } }, link)
    expect(rows.map((r) => r.path)).toEqual(['look', 'look<solid>', 'look<solid>.opacity'])
    expect(rows[2]).toMatchObject({ unit: 'ratio', allowed: '0..1' })
    expect(storedRows('fill', { kind: 'json', type: 'office.Fill' }, link)[0].value).toBe('<office.Fill>')
    expect(storedRows('t', { kind: 'text', marks: { bold: { expand: 'after' } } }, link).map((r) => r.path)).toEqual(['t', 't#bold'])
  })

  it('matches a parameter to a stored field by name, preferring the namespace type', () => {
    const stored = new Map([['rotation', [{ path: 'Shape.rotation', typeName: 'Shape', unit: 'rad' }, { path: 'Page.rotation', typeName: 'Page', unit: 'deg' }]]])
    expect(setsField('rotation', 'shape', stored)).toEqual({ paths: ['Shape.rotation'], units: ['rad'] })
    expect(setsField('id', 'shape', stored)).toBeNull()
    expect(setsField('other', 'shape', stored)).toBeNull()
  })

  it('takes the concept unit from the kit', () => {
    expect(conceptUnit(concepts.byName.width, concepts.kitUnits.vector)).toBe('px')
    expect(conceptUnit(concepts.byName.rotation, concepts.kitUnits.slide)).toBe('deg')
    expect(conceptUnit(concepts.byName.duration, concepts.kitUnits.film)).toBe('tick')
  })
})

describe('the pages', () => {
  const { root, sdk } = workspace()
  const model = buildModel({ root, sdk, kits: ['slide'] })
  const findings = analyze(model, concepts)
  const files = buildReference(model, concepts, findings)

  it('writes one page per kit, the concepts page and the index', () => {
    expect(Object.keys(files).sort()).toEqual(['README.md', 'concepts.md', 'slide.md'])
  })

  it('heads a kit page with its id, schema version and sources', () => {
    const page = files['slide.md']
    expect(page).toContain('| Kit id | `kit.slide` |')
    expect(page).toContain('| Schema version | 3 (KDM 1) |')
    expect(page).toContain('kition-sdk packages/script/kits/slide.ts')
  })

  it('says plainly when the command data predates the storage normalization', () => {
    for (const s of model.loaded[0].sources) s.date = '2026-12-04T10:00:00Z'
    expect(kitSources(model, 'slide').allPredate).toBe(true)
    expect(kitPage(model, findings, 'slide')).toContain('**The command data predates the 2026-12-05/06 storage normalization.**')
    for (const s of model.loaded[0].sources) s.date = null
  })

  it('lists every stored field and member with kind, unit and flags, and links shared types once', () => {
    const page = files['slide.md']
    expect(page).toContain('### Type `Shape`')
    expect(page).toMatch(/\| `xfrm\.w` \| number \|  \| pt \| 0\.\. \|/)
    expect(page).toMatch(/\| `rotation` \| number \|  \| rad \|  \|  \| The turn\. \|/)
    expect(page).toMatch(/\| `bounds` \|.*\| derived \|/)
    expect(page).toContain('[`office.Fill`][office.Fill]')
    expect(page).toMatch(/^\[office\.Fill\]: https:\/\/github\.com\/KitionAI\/kition-sdk\/blob\/main\/docs\/platform\/shared-types\.md#officefill$/m)
    expect(page).toContain('#### Definition `Glow`')
    expect(page).toContain('[`Glow`](#definition-glow)')
  })

  it('lists commands by namespace, a row per parameter, with what they answer and set', () => {
    const page = files['slide.md']
    expect(page).toContain('### <a id="ns-shape"></a>`shape`')
    expect(page).toMatch(/\| `shape\.inspect` \|.*Inspects a shape\. → \{frame, fill\} \|/)
    expect(page).toMatch(/\|  \| `rotation` \| number \| ~deg \|  \| no \| `Shape\.rotation` \(rad\) ✘ \|/)
    expect(page).toMatch(/\|  \| `id` \| string \|  \|  \| yes \|  \|/)
    expect(page).toMatch(/\|  \| `mode` \| enum \|  \| `fast` `slow` \| no \|/)
  })

  it("lists the kit's vocabulary findings by rule, current → target", () => {
    const page = files['slide.md']
    expect(page).toMatch(/### W1 .*\n[\s\S]*\| storage \| `Shape\.xfrm` \| alias \| `xfrm` → `frame` \| violation \|/)
    expect(page).toMatch(/\| param \| `shape\.rotate rect` \| alias \| `rect` → `frame` \| violation \|/)
  })

  it('sets the kits side by side per concept, with ✔ and ✘ and the unit', () => {
    const page = files['concepts.md']
    expect(page).toMatch(/concept-frame[\s\S]*?\| slide \| ✘ `xfrm \[pt\]` ×1 \| ✘ `rect \[~pt\]` ×1 \| ✔ `frame` ×1 \|/)
    expect(page).toMatch(/concept-rotation[\s\S]*?\| slide \| ✘ `rotation \[rad≠deg\]` ×1 \| ✔ `rotation \[~deg\]` ×1 \| — \|/)
    expect(page).toContain('## Units')
    expect(page).toContain('## Enum values')
  })

  it('classifies a name with its unit in it, and leaves a connector start alone', () => {
    const e = { name: 'durationMs', where: 'field', kind: 'integer', unit: 'ms', unitDeclared: true, hints: [], path: 'A.durationMs', siblings: [], side: 'storage' }
    expect(classify(e, concepts, concepts.kitUnits.slide, new Map())).toMatchObject({ concept: 'duration', ok: false })
    const start = { name: 'start', where: 'field', kind: 'json', unit: null, unitDeclared: false, hints: [], path: 'A.start', siblings: [], side: 'storage' }
    expect(classify(start, concepts, concepts.kitUnits.slide, new Map())).toBeNull()
  })

  it('writes the same files on every run, and the index says how to make them', () => {
    expect(buildReference(buildModel({ root, sdk, kits: ['slide'] }), concepts)).toEqual(files)
    expect(files['README.md']).toContain('node tools/kit-reference.mjs --out <dir>')
    const out = path.join(temp, 'out')
    expect(main(['--root', root, '--sdk', sdk, '--kits', 'slide', '--out', out])).toBe(0)
    expect(fs.readdirSync(out).sort()).toEqual(['README.md', 'concepts.md', 'slide.md'])
    expect(main(['--kits', 'slide'])).toBe(2)
  })
})
