import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  aliasVerdict, analyze, angleDirection, buildLock, buildModel, camel, controlPointsTuple, describedValues, effectiveHints, enumVerdicts, loadConcepts,
  main, parseTsCatalogue, parseTsType, pointTuple, registeredCode, registeredColourType, registeredCopy, registeredKind, registeredName, registeredUnit,
  coversAllKits, KITS, sameNameKind, SETTLED, sharedForm, staleKnown, stringifyLock, unitHints, unitVerdicts, walkStorage,
} from './vocabulary.mjs'

const concepts = loadConcepts()
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vocabulary-'))
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }))

/** An entry as the walkers make it, with the given fields. */
const entry = (fields) => ({
  kit: 'slide', side: 'storage', path: 'Shape.x', name: 'x', owner: fields.name ?? 'x', where: 'field', typeName: 'Shape', siblings: [],
  kind: 'number', unit: null, unitDeclared: false, hints: [], direction: null, values: null, ref: null, description: null,
  members: null, tuple: null, itemKind: null, inner: [], ...fields,
})

describe('sharedForm', () => {
  it("names the shared types' form of a gradient stop's place, a manual kerning and a stroke's cap", () => {
    expect(sharedForm({ name: 'offset', path: 'GradientStop.offset' }, concepts)).toMatchObject({ current: 'offset', target: 'position' })
    expect(sharedForm({ name: 'offset', path: 'Adjustment<gradientMap>.stops[].offset' }, concepts)).toMatchObject({ target: 'position' })
    expect(sharedForm({ name: 'value', path: 'Kerning<manual>.value' }, concepts)).toMatchObject({ target: 'amount' })
    expect(sharedForm({ name: 'cap', path: 'SwatchStroke.cap' }, concepts, 'projecting')).toMatchObject({ target: 'square' })
    expect(sharedForm({ name: 'strokeCap', path: 'CharAttrs.strokeCap' }, concepts, 'butt')).toMatchObject({ target: 'flat' })
  })

  it('leaves an offset of something else, a plot style and the shared words alone', () => {
    expect(sharedForm({ name: 'offset', path: 'LayerGradient.offset' }, concepts)).toBeNull()
    expect(sharedForm({ name: 'offset', path: 'EffectValue<dropShadow>.offset' }, concepts)).toBeNull()
    expect(sharedForm({ name: 'end', path: 'PlotStyle.end' }, concepts, 'butt')).toBeNull()
    expect(sharedForm({ name: 'cap', path: 'StrokeLayer.cap' }, concepts, 'round')).toBeNull()
  })
})

describe('parseTsType', () => {
  it('reads an object type with doc comments, optional members, literal unions and arrays', () => {
    const node = parseTsType('{ /** [x, y, w, h] in pt */ rect?: Array<number>; kind: "shape" | "textBox"; tags: string[]; map?: Record<string, number>; pair: [number, string] }')
    expect(node.type).toBe('object')
    expect(node.properties.rect).toEqual({ type: 'array', items: { type: 'number' }, description: '[x, y, w, h] in pt', optional: true })
    expect(node.properties.kind).toEqual({ enum: ['shape', 'textBox'] })
    expect(node.properties.tags).toEqual({ type: 'array', items: { type: 'string' } })
    expect(node.properties.map).toEqual({ type: 'object', additionalProperties: { type: 'number' }, optional: true })
    expect(node.properties.pair.prefixItems).toHaveLength(2)
  })

  it('keeps a literal union with another type as anyOf', () => {
    expect(parseTsType('"auto" | number')).toEqual({ anyOf: [{ enum: ['auto'] }, { type: 'number' }] })
  })

  it('says that a type is unfinished', () => {
    for (const text of ['[number, string', 'Array<number', '{ [key: string', '{ x: number']) expect(() => parseTsType(text), text).toThrow(/^(no|unterminated|expected) /)
  })
})

describe('parseTsCatalogue', () => {
  it('says that the interface does not end', () => {
    const head = 'export interface DemoCommands extends CommandMap {\n  "shape.insert": { width: number }'
    for (const rest of ['', ' /** cut', ' "cut']) expect(() => parseTsCatalogue(head + rest), rest).toThrow('does not end')
  })

  it('reads every command of the interface with its parameters', () => {
    const text = `// Kit package: @kition/demo@0.1.1 (commit abcdef0).
export interface DemoCommands extends CommandMap {
  /** Insert. */
  "shape.insert": { /** in points; a } inside */ width?: number; frame?: { x?: number; w?: number } }
  "view.refresh": Record<string, never>
}
export type X = 1`
    const commands = parseTsCatalogue(text)
    expect(commands.map((c) => c.id)).toEqual(['shape.insert', 'view.refresh'])
    expect(commands[0].description).toBe('Insert.')
    expect(commands[0].params.width).toEqual({ type: 'number', description: 'in points; a } inside', optional: true })
    expect(Object.keys(commands[0].params.frame.properties)).toEqual(['x', 'w'])
    expect(commands[1].params).toEqual({})
  })
})

describe('units from descriptions', () => {
  it('reads units and leaves look-alike words alone', () => {
    expect(unitHints('The bleed, in points.')).toEqual(['pt'])
    expect(unitHints('The number of points of the star.')).toEqual([])
    expect(unitHints('Opacity, 0–100.')).toEqual(['percent'])
    expect(unitHints('Opacity 0?1 (ASCII catalogue)')).toEqual(['ratio'])
    expect(unitHints('The bit rate, in bits per second.')).toEqual([])
    expect(unitHints('The fade length in seconds.')).toEqual(['s'])
    expect(angleDirection('Degrees, counter-clockwise.')).toBe('counterClockwise')
    expect(angleDirection('Degrees, clockwise.')).toBe('clockwise')
  })

  it('checks a length against the kit of the value', () => {
    expect(unitVerdicts(entry({ unit: 'pt', unitDeclared: true }), concepts.kitUnits.vector)).toEqual([{ current: 'pt', target: 'px', severity: 'violation', check: 'length', note: 'declared' }])
    expect(unitVerdicts(entry({ unit: 'pt', unitDeclared: true }), concepts.kitUnits.slide)).toEqual([])
    // photo: font sizes in points, lengths in pixels
    expect(unitVerdicts(entry({ name: 'fontSize', owner: 'fontSize', unit: 'pt', unitDeclared: true }), concepts.kitUnits.photo)).toEqual([])
    expect(unitVerdicts(entry({ unit: 'rad', unitDeclared: true }), concepts.kitUnits.scene)[0]).toMatchObject({ current: 'rad', target: 'deg' })
    expect(unitVerdicts(entry({ name: 'duration', owner: 'duration', unit: 'ms', unitDeclared: true }), concepts.kitUnits.film)[0]).toMatchObject({ current: 'ms', target: 'tick' })
    // From a description: only a review, and only on a value that holds a quantity
    expect(unitVerdicts(entry({ hints: ['percent'] }), concepts.kitUnits.vector)[0]).toMatchObject({ current: 'percent', severity: 'review' })
    expect(unitVerdicts(entry({ kind: 'boolean', hints: ['pt'] }), concepts.kitUnits.vector)).toEqual([])
  })

  it('takes a position in music in beats, in every kit, and reports quarter notes and bars', () => {
    const start = (unit) => unitVerdicts(entry({ kit: 'film', name: 'start', owner: 'start', kind: 'integer', unit, unitDeclared: true }), concepts.kitUnits.film)
    expect(concepts.units.music).toMatchObject({ use: 'beat', type: 'kdm.Beat', agent: 'quarter' })
    expect(start('beat')).toEqual([])
    for (const unit of ['quarter', 'bar']) expect(start(unit)[0]).toMatchObject({ current: unit, target: 'beat', severity: 'violation', check: 'music' })
  })

  // How long a recording sounds does not follow the tempo: Music stores it as clock time, in ticks.
  it('takes the stored length of a recording in music in ticks, and every other length and position in beats', () => {
    const stored = (typeName, name, unit, kit = 'music') => unitVerdicts(entry({ kit, side: 'storage', typeName, path: `${typeName}.${name}`, name, owner: name, kind: 'integer', unit, unitDeclared: true }), concepts.kitUnits[kit])
    expect(stored('Recording', 'duration', 'tick')).toEqual([])
    expect(stored('Recording', 'duration', 'beat')[0]).toMatchObject({ current: 'beat', target: 'tick', severity: 'violation', check: 'time' })
    expect(stored('Recording', 'duration', 'ms')[0]).toMatchObject({ current: 'ms', target: 'tick', severity: 'violation', check: 'time' })
    expect(stored('Recording', 'start', 'tick')[0]).toMatchObject({ current: 'tick', target: 'beat', severity: 'violation', check: 'time' })
    for (const type of ['Note', 'Clip']) {
      expect(stored(type, 'duration', 'beat')).toEqual([])
      expect(stored(type, 'duration', 'tick')[0]).toMatchObject({ current: 'tick', target: 'beat', severity: 'violation', check: 'time' })
      expect(stored(type, 'duration', 'ms')[0]).toMatchObject({ current: 'ms', target: 'beat', severity: 'violation', check: 'time' })
      expect(stored(type, 'start', 'tick')[0]).toMatchObject({ current: 'tick', target: 'beat', severity: 'violation', check: 'time' })
    }
    // Only in a kit whose time follows the tempo.
    expect(stored('Recording', 'duration', 'ms', 'film')[0]).toMatchObject({ current: 'ms', target: 'tick', severity: 'violation' })
    expect(stored('Recording', 'duration', 'beat', 'film')).toEqual([])
  })

  // An agent's time is one JSON number of seconds (2026-12-11): a film or motion command declares
  // ticks, Kition converts at the agent boundary, and a {seconds} form is not an agent's.
  it('takes a film or motion command time in ticks and reports a {seconds} form without offering it', () => {
    const param = (fields) => entry({ kit: 'motion', side: 'param', path: 'comp.new displayStart', owner: 'displayStart', ...fields })
    expect(concepts.units.time.agentFilmMotion).toBe('s')
    expect(unitVerdicts(param({ name: 'displayStart', kind: 'integer', unit: 'tick', unitDeclared: true }), concepts.kitUnits.motion)).toEqual([])
    const seconds = unitVerdicts(param({ name: 'seconds', owner: 'seconds', unit: 's', unitDeclared: true }), concepts.kitUnits.motion)
    expect(seconds).toHaveLength(1)
    expect(seconds[0]).toMatchObject({ current: 's', target: 'tick', severity: 'violation', check: 'time' })
    expect(seconds[0].note).toContain('one JSON number of seconds')
    expect(seconds[0].note).not.toContain('may also take')
    const read = unitVerdicts(entry({ kit: 'film', side: 'output', name: 'seconds', owner: 'seconds', unit: 's', unitDeclared: true }), concepts.kitUnits.film)
    expect(read[0]).toMatchObject({ current: 's', target: 'tick', severity: 'violation' })
    expect(read[0].note).not.toContain('may also take')
    for (const kit of ['motion', 'film', 'slide']) {
      expect(aliasVerdict(entry({ kit, side: 'param', name: 'seconds', owner: 'seconds', kind: 'number' }), concepts)).toMatchObject({ target: 'duration', severity: 'violation' })
    }
  })
})

describe('enumVerdicts', () => {
  const verdicts = (values) => Object.fromEntries(enumVerdicts(values, concepts, 'values').map((v) => [v.value, [v.target, v.severity]]))

  it('replaces the file format abbreviations of section 5', () => {
    expect(verdicts(['t', 'ctr', 'b', 'outEnd'])).toEqual({ t: ['top', 'violation'], ctr: ['center', 'violation'], b: ['bottom', 'violation'], outEnd: ['outsideEnd', 'violation'] })
    expect(verdicts(['solid', 'lgDash', 'sysDot'])).toEqual({ lgDash: ['longDash', 'violation'], sysDot: ['shortDot', 'violation'] })
    expect(verdicts(['single', 'dbl', 'wavyDbl'])).toEqual({ dbl: ['double', 'violation'], wavyDbl: ['wavyDouble', 'violation'] })
    expect(verdicts(['ctr', 'in'])).toEqual({ ctr: ['center', 'violation'], in: ['inside', 'violation'] })
  })

  it('asks for lower camelCase', () => {
    expect(verdicts(['MoveAndSize', 'move_and_size', 'arrow-left'])).toEqual({ MoveAndSize: ['moveAndSize', 'violation'], move_and_size: ['moveAndSize', 'violation'], 'arrow-left': ['arrowLeft', 'violation'] })
  })

  it('leaves plain words alone, line among them, and in/out outside a pen alignment', () => {
    expect(verdicts(['line', 'shape', 'group', 'connector'])).toEqual({})
    expect(verdicts(['in', 'out'])).toEqual({})
    expect(verdicts(['pt', 'px', 'mm'])).toEqual({})
  })

  it('reports middle as center only where the enum is a vertical alignment', () => {
    expect(verdicts(['top', 'middle', 'bottom'])).toEqual({ middle: ['center', 'violation'] })
    expect(verdicts(['left', 'center', 'right', 'top', 'middle', 'bottom']).middle[1]).toBe('review')
  })

  // ISO 216 paper sizes (A0-A10, B0-B10, C0-C10) are the names of the sizes, written as words.
  it('takes ISO paper size names as words, not as abbreviations', () => {
    expect(verdicts(['a3', 'a4', 'a5', 'b4', 'b5', 'letter', 'legal'])).toEqual({})
    expect(verdicts(['a0', 'a10', 'c5'])).toEqual({})
    expect(verdicts(['a4', 'q4', 'pp'])).toEqual({ q4: [null, 'review'], pp: [null, 'review'] })
    expect(verdicts(['a11', 'd4'])).toEqual({ d4: [null, 'review'] })
  })

  // The notes of music are named by one letter; a letter among other words is still an abbreviation.
  it('takes the seven note names as names where all of them are there', () => {
    expect(verdicts(['c', 'cSharp', 'dFlat', 'd', 'eFlat', 'e', 'f', 'fSharp', 'g', 'aFlat', 'a', 'bFlat', 'b'])).toEqual({})
    expect(verdicts(['a', 'c', 'major'])).toEqual({ a: [null, 'review'], c: [null, 'review'] })
    expect(verdicts(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])).toEqual({ h: [null, 'review'] })
  })

  // A proper name registered in vocabulary-concepts.json (exceptions.properNames) is not read for
  // abbreviations; the rest of the value still is.
  it('takes a registered proper name as a name, not as an abbreviation', () => {
    expect(concepts.exceptions.properNames.find((p) => p.name === 'proresLt')?.note).toMatch(/ProRes/)
    expect(verdicts(['proresLtHalf', 'proresProxyHalf', 'proresLt'])).toEqual({})
    expect(verdicts(['ltHalf', 'proresDkHalf', 'halfLt'])).toEqual({ ltHalf: [null, 'review'], proresDkHalf: [null, 'review'], halfLt: [null, 'review'] })
    expect(verdicts(['proresLtBtm'])).toEqual({ proresLtBtm: [null, 'review'] })
  })

  // `is` (a filter's operator) and `ai` (table's field kind) are whole words; other two-letter
  // values are still read as abbreviations.
  it('takes is and ai as whole words, not as abbreviations', () => {
    expect(verdicts(['is', 'isNot', 'contains'])).toEqual({})
    expect(verdicts(['text', 'number', 'ai'])).toEqual({})
    expect(verdicts(['is', 'pp'])).toEqual({ pp: [null, 'review'] })
  })

  // An operation's name in a command id's form (commands.md I1, I2) is a name, not an enum word;
  // other values with dots are still literals.
  it('takes an operation name in command id form as a name', () => {
    expect(verdicts(['cells.set', 'records.create', 'records.delete', 'records.move', 'fields.move'])).toEqual({})
    expect(verdicts(['layer.mask.add'])).toEqual({})
    expect(verdicts(['Cells.set', 'cells.set.all.now', 'v1.2', 'cells_set.x'])).toEqual({
      'Cells.set': [null, 'review'],
      'cells.set.all.now': [null, 'review'],
      'v1.2': [null, 'review'],
      'cells_set.x': [null, 'review'],
    })
  })

  it('makes every verdict from a description a review', () => {
    expect(enumVerdicts(['h', 'v', 'Hv'], concepts, 'description').every((v) => v.severity === 'review')).toBe(true)
    expect(describedValues('h|v|hv')).toEqual(['h', 'v', 'hv'])
    expect(describedValues('A width; see the page.')).toBeNull()
  })

  it('writes camelCase targets', () => {
    expect(camel('move_and_size')).toBe('moveAndSize')
    expect(camel('SFX')).toBe('sfx')
  })
})

describe('aliasVerdict', () => {
  const verdict = (fields) => aliasVerdict(entry(fields), concepts)

  it('reports the banned names of the concept table', () => {
    expect(verdict({ name: 'xfrm', kind: 'json' })).toMatchObject({ target: 'frame', severity: 'violation' })
    expect(verdict({ name: 'w', siblings: ['x', 'y', 'w', 'h'] })).toMatchObject({ target: 'width' })
    expect(verdict({ name: 'rot' })).toMatchObject({ target: 'rotation' })
    expect(verdict({ name: 'strike', kind: 'enum' })).toMatchObject({ target: 'strikethrough' })
    expect(verdict({ name: 'anchor', kind: 'enum', values: ['t', 'ctr', 'b'] })).toMatchObject({ target: 'verticalAlign' })
  })

  it('leaves the valid uses alone', () => {
    // line as a number (a line of text), size as {width, height}, alpha inside a colour, a hue's h, a quaternion's w
    expect(verdict({ name: 'line', kind: 'integer' })).toBeNull()
    expect(verdict({ name: 'size', kind: 'object', members: ['width', 'height'], typeName: 'Page' })).toBeNull()
    expect(verdict({ name: 'alpha', siblings: ['rgb', 'alpha'], typeName: 'kdm.Color' })).toBeNull()
    expect(verdict({ name: 'h', siblings: ['h', 's', 'l'] })).toBeNull()
    expect(verdict({ name: 'w', siblings: ['x', 'y', 'z', 'w'] })).toBeNull()
    // anchor as a comment's place, or a nine-point resize anchor
    expect(verdict({ name: 'anchor', kind: 'ref', ref: 'kdm.CommentAnchor' })).toBeNull()
    expect(verdict({ name: 'anchor', kind: 'enum', values: ['topLeft', 'top', 'center', 'bottom', 'left'] })).toBeNull()
  })

  it('reports line as the outline only when it holds a line', () => {
    expect(verdict({ name: 'line', kind: 'ref', ref: 'office.Stroke' })).toMatchObject({ target: 'stroke', severity: 'violation' })
    expect(verdict({ name: 'line', kind: 'ref', ref: 'GuideLine' })).toBeNull()
  })

  it('reports size only when it is a font size', () => {
    expect(verdict({ name: 'size', kind: 'number', typeName: 'RunProps' })).toMatchObject({ target: 'fontSize' })
    expect(verdict({ name: 'size', kind: 'number', typeName: 'AssetRef' })).toBeNull()
  })
})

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
    // The one colour type is told apart by its variants, each a base with its opacity; film and
    // motion's time is the shared tick type.
    types: {
      'kdm.Tick': { kind: 'integer', unit: 'tick' },
      'office.Effect': { members: { delay: { kind: 'number', unit: 'tick' } } },
      'kdm.Color': {
        variants: {
          rgb: { members: { rgb: { kind: 'string' }, alpha: { kind: 'number', unit: 'ratio' } } },
          theme: { members: { theme: { kind: 'string' }, alpha: { kind: 'number', unit: 'ratio' } } },
        },
      },
    },
  }))
  fs.writeFileSync(path.join(kit, 'crates/kdm/kdm-model/model/schema.json'), JSON.stringify({
    kdm: 1, kit: 'kit.slide', schemaVersion: 1, root: 'File',
    types: {
      Shape: {
        fields: {
          kind: { kind: 'enum', values: ['shape', 'line', 'group'] },
          xfrm: { kind: 'json', members: { x: { kind: 'number', unit: 'pt' }, y: { kind: 'number', unit: 'pt' }, w: { kind: 'number', unit: 'pt' }, h: { kind: 'number', unit: 'pt' } } },
          anchor: { values: ['t', 'ctr', 'b'] },
          opacity: { kind: 'number', unit: 'percent' },
          fill: { kind: 'json', tag: 'type', variants: { solid: { members: { color: { type: 'kdm.Color' } } }, none: {} } },
          lineColor: { kind: 'json', tuple: [{ kind: 'integer' }, { kind: 'integer' }, { kind: 'integer' }] },
          textColor: { kind: 'string' },
          glowColor: { type: 'GlowColor' },
          crop: { kind: 'json', tuple: [{ kind: 'number' }, { kind: 'number' }, { kind: 'number' }, { kind: 'number' }] },
          points: { kind: 'json', items: { tuple: [{ kind: 'number' }, { kind: 'number' }] } },
          underline: { kind: 'boolean' },
          underlineStyle: { values: ['double', 'wavy'] },
          firstCol: { kind: 'boolean' },
          headerRow: { kind: 'boolean' },
          firstRow: { kind: 'boolean' },
        },
      },
    },
    definitions: {
      Color: { members: { rgb: { kind: 'string' }, theme: { kind: 'string' }, alpha: { kind: 'number' } } },
      GlowColor: { members: { hex: { kind: 'string' } } },
    },
  }))
  fs.writeFileSync(path.join(sdk, 'packages/script/kits/slide.ts'), `// Generated.
// Kit package: @kition/slide@0.1.1 (commit 0000000).
export interface SlideCommands extends CommandMap {
  /** Rotate. */
  "shape.rotate": { /** in degrees, counter-clockwise */ angle?: number; /** [x, y, w, h] in pt */ rect?: Array<number>; mode?: "Fast" | "slow"; type?: "a" | "b" }
  "shape.insert": { frame?: { x?: number; width?: number } }
}
`)
  fs.writeFileSync(path.join(kit, 'bindings/wasm/src/commands.json'), JSON.stringify({
    'shape.inspect': { output: { type: 'object', properties: { box: { type: 'array', items: { type: 'number' } }, frame: { type: 'object' } } } },
  }))
  return { root, sdk }
}

describe('analyze', () => {
  const { root, sdk } = workspace()
  const model = buildModel({ root, sdk, kits: ['slide'] })
  const findings = analyze(model, concepts)
  const has = (rule, check, current) => findings.some((f) => f.rule === rule && f.check === check && f.current === current)

  it('finds the storage findings: aliases, tags, abbreviations, units, copies', () => {
    expect(has('W1', 'alias', 'xfrm')).toBe(true)
    expect(has('W1', 'alias', 'w')).toBe(true)
    expect(has('W1', 'alias', 'anchor')).toBe(true)
    expect(has('W6', 'tag', 'type')).toBe(true)
    expect(has('S4', 'abbreviation', 'ctr')).toBe(true)
    expect(has('S3', 'ratio', 'percent')).toBe(true)
    expect(findings.find((f) => f.rule === 'S2' && f.check === 'copy')).toMatchObject({ current: 'Color', target: 'kdm.Color', severity: 'violation' })
  })

  it('finds the stored forms one way per thing removes: positional tuples, abbreviations, one concept stored two ways', () => {
    expect(findings.find((f) => f.rule === 'S5' && f.path.endsWith('.crop'))).toMatchObject({ current: '[number, number, number, number]', severity: 'violation' })
    expect(findings.some((f) => f.rule === 'S5' && f.path.includes('.points'))).toBe(false)
    expect(findings.find((f) => f.rule === 'S6' && f.current === 'firstCol')).toMatchObject({ target: 'col -> column', severity: 'violation' })
    expect(findings.find((f) => f.rule === 'S7' && f.current === 'underlineStyle')).toMatchObject({ check: 'secondMember', target: 'underline' })
    expect(findings.find((f) => f.rule === 'S7' && f.current === 'firstRow')).toMatchObject({ check: 'twoNames', target: 'headerRow', severity: 'violation' })
    expect(findings.some((f) => f.rule === 'S7' && f.current === 'headerRow')).toBe(false)
  })

  it('points every colour that is not the shared colour type at kdm.Color', () => {
    const colours = findings.filter((f) => f.rule === 'S2' && f.check === 'color')
    expect(colours.find((f) => f.path.endsWith('lineColor'))).toMatchObject({ current: '[n, n, n] tuple', target: 'kdm.Color', severity: 'violation' })
    expect(colours.find((f) => f.path.endsWith('textColor'))).toMatchObject({ current: 'string', target: 'kdm.Color', severity: 'review' })
    expect(colours.find((f) => f.current === 'GlowColor')).toMatchObject({ target: 'kdm.Color', severity: 'review' })
    expect(colours.some((f) => f.current === 'kdm.Color' || f.path.includes('fill'))).toBe(false)
    expect(findings.some((f) => f.target === 'office.Color')).toBe(false)
  })

  it('takes ticks as the time of the shared tick type alone', () => {
    expect(findings.some((f) => f.kit === 'sdk' && f.path === 'kdm.Tick')).toBe(false)
    expect(findings.find((f) => f.kit === 'sdk' && f.path === 'office.Effect.delay')).toMatchObject({ rule: 'S3', check: 'time', current: 'tick', target: 'ms' })
  })

  it('finds the command findings: aliases, enums, directions, read names', () => {
    expect(has('C2', 'alias', 'rect')).toBe(true)
    expect(has('C2', 'alias', 'type')).toBe(true)
    expect(has('C3', 'case', 'Fast')).toBe(true)
    expect(has('C1', 'angleDirection', 'counterClockwise')).toBe(true)
    expect(has('C2', 'alias', 'box')).toBe(true)
    expect(findings.some((f) => f.rule === 'X1' && f.current === 'box' && f.target === 'frame')).toBe(true)
  })

  it('leaves valid words alone: the line kind, a rotate command, JSON-schema type metadata', () => {
    expect(findings.some((f) => f.current === 'line')).toBe(false)
    expect(findings.some((f) => f.current === 'rotate' || f.path.startsWith('shape.rotate ') && f.name === 'rotate')).toBe(false)
    expect(findings.some((f) => f.side === 'output' && f.current === 'type')).toBe(false)
    expect(findings.some((f) => f.current === 'alpha')).toBe(false)
  })

  it('gives every finding a stable id, a rule, a severity and where it is', () => {
    for (const f of findings) {
      expect(f.id.startsWith(`${f.rule}|${f.kit}|`)).toBe(true)
      expect(['violation', 'review']).toContain(f.severity)
      expect(f.path).toBeTruthy()
    }
    expect(new Set(findings.map((f) => f.id)).size).toBe(findings.length)
    expect(analyze(buildModel({ root, sdk, kits: ['slide'] }), concepts)).toEqual(findings)
  })

  it('writes a lock with one line per value, the same on every run', () => {
    const lock = buildLock(model, concepts)
    expect(lock.storage.slide['Shape.xfrm.w']).toBe('number pt')
    expect(lock.storage.slide['Shape.anchor']).toBe('enum {t|ctr|b}')
    expect(lock.commands.slide['shape.rotate rect']).toBe('list')
    expect(lock.outputs.slide['shape.inspect ->.box']).toBe('list')
    expect(lock.sources.kits.slide.commands.map((s) => s.source)).toEqual(['kition-slide bindings/wasm/src/commands.json', 'kition-sdk packages/script/kits/slide.ts'])
    const text = stringifyLock(lock)
    expect(text).toBe(stringifyLock(buildLock(buildModel({ root, sdk, kits: ['slide'] }), concepts)))
    expect(text).toContain('\n      "Shape.xfrm.w": "number pt",\n')
  })

  it('exits 0 when measuring, and with --check 1 until every finding is known and the lock is current', () => {
    const known = path.join(temp, 'known.json')
    const lock = path.join(temp, 'lock.json')
    const args = ['--root', root, '--sdk', sdk, '--kits', 'slide']
    const quiet = (fn) => { const log = console.log; const error = console.error; console.log = () => {}; console.error = () => {}; try { return fn() } finally { console.log = log; console.error = error } }
    expect(quiet(() => main(args))).toBe(0)
    expect(quiet(() => main([...args, '--check', '--known', known]))).toBe(1)
    expect(quiet(() => main([...args, '--write-known', known, '--write-lock', lock]))).toBe(0)
    expect(quiet(() => main([...args, '--check', '--known', known, '--lock', lock]))).toBe(0)
    fs.writeFileSync(lock, '{}\n')
    expect(quiet(() => main([...args, '--check', '--known', known, '--lock', lock]))).toBe(1)
  })
})

// The known list only gets shorter: a known id that no longer occurs is stale. Only a run that
// sees what the id is about can say so.
describe('stale known findings', () => {
  const id = (kit, check = 'alias') => `W1|${kit}|storage|Shape.gone|${check}|gone`
  const found = [{ id: id('slide', 'still') }]
  const all = ['slide', 'vector', 'film']

  it('reports every known id that no longer occurs when the run covers all kits', () => {
    const known = [id('slide'), id('vector'), id('sdk'), id('film', 'crossKitUnit'), found[0].id]
    expect(staleKnown(known, found, { kits: all, all, present: all })).toEqual([id('film', 'crossKitUnit'), id('sdk'), id('slide'), id('vector')].sort())
  })

  it('in a run over some kits, reports only ids of those kits that the kit alone decides', () => {
    const known = [id('slide'), id('vector'), id('sdk'), id('slide', 'crossKitUnit'), id('slide', 'crossKitKind'), found[0].id]
    expect(staleKnown(known, found, { kits: ['slide'], all, present: all })).toEqual([id('slide')])
  })

  it('treats a run over all kits with a kit missing from the workspace as a run over the others', () => {
    const known = [id('slide'), id('vector')]
    expect(staleKnown(known, [], { kits: all, all, present: ['slide', 'film'] })).toEqual([id('slide')])
  })

  it('counts a run as covering all kits only when it ran every kit and every repository is there', () => {
    expect(coversAllKits({ kits: all, all, present: all })).toBe(true)
    expect(coversAllKits({ kits: ['slide'], all, present: all })).toBe(false)
    expect(coversAllKits({ kits: all, all, present: ['slide', 'film'] })).toBe(false)
  })

  it('in a run over some kits, notes a stale id of a kit it ran and keeps its exit code', () => {
    const { root, sdk } = workspace()
    const known = path.join(temp, 'stale-known.json')
    const args = ['--root', root, '--sdk', sdk, '--kits', 'slide', '--known', known]
    const run = (extra) => {
      const lines = []
      const log = console.log; const error = console.error
      console.log = (...line) => lines.push(line.join(' ')); console.error = (...line) => lines.push(line.join(' '))
      try { return { code: main([...args, ...extra]), output: lines.join('\n') } } finally { console.log = log; console.error = error }
    }
    expect(run(['--write-known', known]).code).toBe(0)
    const ids = JSON.parse(fs.readFileSync(known, 'utf8')).findings
    const gone = 'W1|slide|storage|Shape.gone|alias|gone'
    const other = 'W1|vector|storage|Shape.gone|alias|gone'
    fs.writeFileSync(known, JSON.stringify({ format: 1, findings: [...ids, gone, other] }))
    const partial = run(['--check'])
    expect(partial.code).toBe(0)
    expect(partial.output).toContain(`note: known finding no longer occurs: ${gone} (delete it from tools/vocabulary-known.json)`)
    expect(partial.output).not.toContain(other)
    expect(partial.output).not.toContain('stale known finding')
  })

  it('leaves a twoNames finding to a run over all kits: whether a name is the kept one depends on the other kits', () => {
    const twoNames = 'S7|slide|storage|Item.alt|twoNames|alt'
    expect(staleKnown([twoNames], [], { kits: ['slide'], all, present: all })).toEqual([])
    expect(staleKnown([twoNames], [], { kits: all, all, present: all })).toEqual([twoNames])
  })

  /** A workspace where every kit has a minimal storage schema, and the kits in `bare` only an empty folder. */
  const everyKit = (bare = []) => {
    const { root, sdk } = workspace()
    for (const kit of KITS) {
      if (kit === 'slide') continue
      const dir = path.join(root, `kition-${kit}`)
      fs.rmSync(dir, { recursive: true, force: true })
      if (bare.includes(kit)) { fs.mkdirSync(dir, { recursive: true }); continue }
      fs.mkdirSync(path.join(dir, 'crates/kdm/kdm-model/model'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'crates/kdm/kdm-model/model/schema.json'), JSON.stringify({ kdm: 1, kit: `kit.${kit}`, schemaVersion: 1, root: 'File', types: { File: { fields: { title: { kind: 'string' } } } } }))
    }
    return { root, sdk }
  }

  it('in a run over all kits, fails --check on a stale id and names it', () => {
    const { root, sdk } = everyKit()
    const known = path.join(temp, 'stale-known-all.json')
    const args = ['--root', root, '--sdk', sdk, '--known', known]
    const run = (extra) => {
      const lines = []
      const log = console.log; const error = console.error
      console.log = () => {}; console.error = (...line) => lines.push(line.join(' '))
      try { return { code: main([...args, ...extra]), output: lines.join('\n') } } finally { console.log = log; console.error = error }
    }
    expect(run(['--write-known', known]).code).toBe(0)
    expect(run(['--check']).code).toBe(0)
    const ids = JSON.parse(fs.readFileSync(known, 'utf8')).findings
    const gone = 'W1|vector|storage|Shape.gone|alias|gone'
    fs.writeFileSync(known, JSON.stringify({ format: 1, findings: [...ids, gone] }))
    const stale = run(['--check'])
    expect(stale.code).toBe(1)
    expect(stale.output).toContain(`stale known finding: ${gone}`)
  })

  it('does not count a kit whose storage schema did not load as covered: its known ids are not stale', () => {
    const { root, sdk } = everyKit(['vector'])
    const known = path.join(temp, 'stale-known-bare.json')
    const run = (extra) => {
      const lines = []
      const log = console.log; const error = console.error
      console.log = () => {}; console.error = (...line) => lines.push(line.join(' '))
      try { return { code: main(['--root', root, '--sdk', sdk, '--known', known, ...extra]), output: lines.join('\n') } } finally { console.log = log; console.error = error }
    }
    expect(run(['--write-known', known]).code).toBe(0)
    const ids = JSON.parse(fs.readFileSync(known, 'utf8')).findings
    const gone = 'W1|vector|storage|Shape.gone|alias|gone'
    fs.writeFileSync(known, JSON.stringify({ format: 1, findings: [...ids, gone] }))
    const checked = run(['--check'])
    expect(checked.code).toBe(0)
    expect(checked.output).not.toContain(gone)
    expect(checked.output).not.toContain('stale known finding')
  })
})

// The false positives the kits found when they cleared their findings (2026-12-15), each checked
// against the vocabulary before the rule changed.
describe('what the vocabulary allows', () => {
  /** The storage entry of one stored value: a field, or a definition when `field` is null. */
  const stored = (node, { kit = 'photo', type = 'Layer', field = 'value' } = {}) => {
    const schema = field === null ? { definitions: { [type]: node } } : { types: { [type]: { fields: { [field]: node } } } }
    return walkStorage(kit, schema, 'schema.json').entries[0]
  }
  const xy = (unit) => [{ kind: 'number', unit }, { kind: 'number', unit }]

  // S5 (a point and a colour's components may be tuples): a point or a vector says it is one, by its
  // name, its definition's or variant's name, or its schema text; a pair of other things does not.
  it('takes a tuple that declares itself a point or a vector as one, and no other tuple', () => {
    expect(pointTuple(stored({ tuple: xy('px') }, { kit: 'board', type: 'Point', field: null }))).toBe(true)
    expect(pointTuple(stored({ tuple: [{ kind: 'number' }, { kind: 'number' }, { kind: 'number' }] }, { kit: 'scene', type: 'Vector', field: null }))).toBe(true)
    expect(pointTuple(stored({ tuple: [{ unit: 'px', description: 'x' }, { unit: 'px', description: 'y' }] }, { kit: 'vector', type: 'XY', field: null }))).toBe(true)
    expect(pointTuple(stored({ tuple: xy('px'), description: 'The pattern\'s origin offset `[x, y]` in pixels.' }, { field: 'phase' }))).toBe(true)
    expect(pointTuple(stored({ tuple: xy('ratio'), description: 'The point on the target\'s box, `[ax, ay]`.' }, { kit: 'board', type: 'Binding', field: 'anchor' }))).toBe(true)
    expect(pointTuple(stored({ kind: 'json', tuple: [{ kind: 'number' }, { kind: 'number' }], description: 'Where the node sits, x and y in the editor\'s units.' }, { kit: 'scene', type: 'Node', field: 'location' }))).toBe(true)
    expect(pointTuple(stored({ tuple: [{ kind: 'number' }, { kind: 'number' }, { kind: 'number' }] }, { kit: 'motion', type: 'Keyframe', field: 'inTangent' }))).toBe(true)
    const tangents = walkStorage('motion', { types: { ShapePath: { fields: { outTangents: { items: { tuple: xy('px') } } } } } }, 'schema.json').entries.find((e) => e.path === 'ShapePath.outTangents[]')
    expect(pointTuple(tangents)).toBe(true)
    const vec2 = walkStorage('motion', { definitions: { PropValue: { tag: 'kind', variants: { vec2: { members: { value: { tuple: [{ kind: 'number' }, { kind: 'number' }] } } } } } } }, 'schema.json').entries.find((e) => e.path === 'PropValue<vec2>.value')
    expect(pointTuple(vec2)).toBe(true)
    expect(pointTuple(stored({ tuple: [{ unit: 'px' }, { unit: 'px' }], description: 'Where the planes meet at ground level.' }, { kit: 'vector', type: 'PerspectiveGrid', field: 'origin' }))).toBe(true)
    // Still tuples whose order is a convention: a scale pair, two ends, a size, a range of ranks, four sides.
    expect(pointTuple(stored({ tuple: [{ kind: 'number', description: 'Artboard.' }, { kind: 'number', description: 'Real world.' }] }, { kit: 'vector', type: 'PerspectiveGrid', field: 'scale' }))).toBe(false)
    expect(pointTuple(stored({ tuple: [{ unit: 'ratio', description: 'Start.' }, { unit: 'ratio', description: 'End.' }], description: 'The arrowheads\' scale.' }, { kit: 'vector', type: 'StrokeLayer', field: 'arrowScale' }))).toBe(false)
    expect(pointTuple(stored({ tuple: [{ unit: 'px', description: 'Width.' }, { unit: 'px', description: 'Height.' }] }, { kit: 'vector', type: 'KitData', field: 'symbolSize' }))).toBe(false)
    expect(pointTuple(stored({ tuple: [{ kind: 'integer' }, { kind: 'integer' }], description: 'The order of the start and end among comment anchors.' }, { kit: 'doc', type: 'AnchorProps', field: 'ranks' }))).toBe(false)
    expect(pointTuple(stored({ tuple: [{ kind: 'number' }, { kind: 'number' }, { kind: 'number' }, { kind: 'number' }], description: 'A point per corner.' }, { field: 'corners' }))).toBe(false)
    expect(pointTuple(stored({ tuple: [{ kind: 'string' }, { kind: 'string' }], description: 'A point `[x, y]`.' }))).toBe(false)
  })

  // 3.1: photo's text measures other than the font size (leading, indents, paragraph spacing,
  // baseline shift) are points, like its font size; its lengths are pixels.
  it('takes photo\'s text measures in points and still asks for pixels elsewhere', () => {
    const indent = stored({ kind: 'number', unit: 'pt' }, { type: 'ParaAttrs', field: 'startIndent' })
    expect(unitVerdicts(indent, concepts.kitUnits.photo)).toEqual([])
    expect(unitVerdicts(stored({ kind: 'number', unit: 'pt' }, { type: 'Layer', field: 'offset' }), concepts.kitUnits.photo)[0]).toMatchObject({ current: 'pt', target: 'px', severity: 'violation' })
    expect(unitVerdicts({ ...indent, kit: 'design' }, concepts.kitUnits.design)[0]).toMatchObject({ current: 'pt', target: 'px', severity: 'violation' })
  })

  // 7.1-80: a wall-clock setting (an auto-save interval) is integer milliseconds in every kit; film
  // and motion declare it ms in a command's read or parameter, and their timeline times tick.
  it('takes a film or motion time declared in milliseconds as a wall-clock time', () => {
    const interval = entry({ kit: 'motion', side: 'output', name: 'interval', owner: 'interval', kind: 'integer', unit: 'ms', unitDeclared: true })
    expect(concepts.units.time.wallClock).toBe('ms')
    expect(unitVerdicts(interval, concepts.kitUnits.motion)).toEqual([])
    expect(unitVerdicts({ ...interval, kit: 'film' }, concepts.kitUnits.film)).toEqual([])
    // The stored document and the timeline's names are ticks; a time only a description gives in ms
    // is not declared a wall-clock time; seconds stay a finding.
    expect(unitVerdicts({ ...interval, side: 'storage' }, concepts.kitUnits.motion)[0]).toMatchObject({ current: 'ms', target: 'tick', severity: 'violation' })
    expect(unitVerdicts({ ...interval, side: 'param', name: 'duration', owner: 'duration' }, concepts.kitUnits.film)[0]).toMatchObject({ current: 'ms', target: 'tick', severity: 'violation' })
    expect(unitVerdicts({ ...interval, unit: null, unitDeclared: false, hints: ['ms'] }, concepts.kitUnits.motion)[0]).toMatchObject({ current: 'ms', target: 'tick', severity: 'review' })
    expect(unitVerdicts({ ...interval, unit: 's' }, concepts.kitUnits.film)[0]).toMatchObject({ current: 's', target: 'tick', severity: 'violation' })
  })

  // A placeholder of a template (a file-name pattern such as "row-{index}") is not an enum value.
  it('leaves a template placeholder alone and asks for its word in lower camelCase', () => {
    const verdicts = (values) => Object.fromEntries(enumVerdicts(values, concepts, 'enum').map((v) => [v.value, [v.target, v.severity]]))
    expect(verdicts(['{name}', '{index}', '{document}'])).toEqual({})
    expect(verdicts(['{Document_Name}', '{index}'])).toEqual({ '{Document_Name}': ['{documentName}', 'violation'] })
  })

  // 4.4 bans target, object, handle and item as the name of an id; a cell range, a world point or a
  // link's HTML target is no id.
  it('reports target as an id name only when it can be an id', () => {
    const param = (fields) => aliasVerdict(entry({ side: 'param', where: 'param', name: 'target', owner: 'target', ...fields }), concepts)
    expect(param({ kit: 'sheet', kind: 'string', description: 'like A1:A10' })).toBeNull()
    expect(param({ kit: 'scene', kind: 'list', itemKind: 'number', description: 'The point to look at, in metres [x, y, z]' })).toBeNull()
    expect(param({ kit: 'vector', kind: 'string', description: 'The link\'s HTML target attribute, such as "_blank"; not an object.' })).toBeNull()
    expect(param({ kit: 'scene', kind: 'json', description: 'What the lights point at; or a point [x, y, z] in metres: an object id' })).toMatchObject({ target: 'id', severity: 'review' })
    expect(param({ kit: 'doc', kind: 'string', description: 'text / name / number' })).toMatchObject({ target: 'id', severity: 'violation' })
    expect(param({ kit: 'vector', kind: 'string' })).toMatchObject({ target: 'id', severity: 'violation' })
  })

  // P2 (owner, 2026-12-15): film names its object type "project item" `item`. A command acting on a
  // project item takes `id`; one acting on a clip, a sequence or a monitor keeps `item` for the
  // project item it refers to. The schema does not say which, so it is a review, not a violation.
  it('takes item as the name of film\'s object type, and as an id name in a kit without that type', () => {
    expect(concepts.objectTypes.film.item.name).toBe('project item')
    const item = (kit) => aliasVerdict(entry({ kit, side: 'param', where: 'param', name: 'item', owner: 'item', kind: 'integer' }), concepts)
    expect(item('film')).toMatchObject({ target: 'id', severity: 'review' })
    expect(item('film').note).toContain('commands.md P2')
    expect(item('motion')).toMatchObject({ target: 'id', severity: 'violation' })
    expect(aliasVerdict(entry({ kit: 'film', side: 'param', where: 'param', name: 'target', owner: 'target', kind: 'string' }), concepts)).toMatchObject({ target: 'id', severity: 'violation' })
  })

  // 7.1-77's class (owner, 2026-12-15): motion's camera focal length is a lens's physical length, in
  // millimetres beside the film size; it is registered, and no other millimetres are.
  it('takes motion\'s registered focal length in millimetres and still reports other millimetres', () => {
    const focal = entry({ kit: 'motion', side: 'param', where: 'param', path: 'layer.cameraSettings focalLength', command: 'layer.cameraSettings', name: 'focalLength', owner: 'focalLength', unit: 'mm', unitDeclared: true })
    const zoom = { ...focal, path: 'layer.cameraSettings zoom', name: 'zoom', owner: 'zoom' }
    const model = { root: null, kits: ['motion'], shared: { types: {} }, sharedShapes: new Map(), parts: [{ kit: 'motion', side: 'param', file: 'param_types.json', entries: [focal, zoom], tags: [], enums: [] }] }
    const units = analyze(model, concepts).filter((f) => f.check === 'length')
    expect(units.map((f) => f.path)).toEqual(['layer.cameraSettings zoom'])
    expect(units[0]).toMatchObject({ current: 'mm', target: 'px', severity: 'violation' })
    expect(registeredUnit(focal, 'mm', concepts)).toMatchObject({ kit: 'motion', name: 'focalLength', unit: 'mm' })
    expect(registeredUnit({ ...focal, kit: 'film' }, 'mm', concepts)).toBeUndefined()
    expect(registeredUnit(focal, 'cm', concepts)).toBeUndefined()
  })

  // S5 (owner, 2026-12-15): kdm.Easing's `[x1, y1, x2, y2]` is a cubic Bezier's two control points,
  // two points one after the other, the same class as a point; four numbers in another order are not.
  it('takes a cubic Bezier\'s two control points x1, y1, x2, y2 as a tuple, and no other four numbers', () => {
    const tuple = (names) => stored({ tuple: names.map((n) => ({ kind: 'number', description: `${n}: a handle` })) }, { kit: 'motion', type: 'Easing', field: null })
    expect(controlPointsTuple(tuple(['x1', 'y1', 'x2', 'y2']))).toBe(true)
    expect(controlPointsTuple(tuple(['x1', 'x2', 'y1', 'y2']))).toBe(false)
    expect(controlPointsTuple(tuple(['top', 'left', 'bottom', 'right']))).toBe(false)
    expect(controlPointsTuple(stored({ tuple: [{ kind: 'number' }, { kind: 'number' }, { kind: 'number' }, { kind: 'number' }], description: 'A cubic bezier.' }, { kit: 'motion', type: 'Easing', field: null }))).toBe(false)
    const easing = walkStorage('motion', { definitions: { Easing: { oneOf: [{ values: ['hold'] }, { tuple: ['x1', 'y1', 'x2', 'y2'].map((n) => ({ kind: 'number', description: `${n}: a handle` })) }] } } }, 'schema.json')
    const model = { root: null, kits: ['motion'], shared: { types: {} }, sharedShapes: new Map(), parts: [{ kit: 'motion', side: 'storage', file: 'schema.json', ...easing }] }
    expect(analyze(model, concepts).filter((f) => f.rule === 'S5')).toEqual([])
  })

  // 4.4 bans `target` only as an id's name. doc's crossReference.insert `target` is a heading's text,
  // a bookmark's name or a caption's number: once its description says it is not an object, it is no
  // finding; its present description ("text / name / number") does not say so and stays reported.
  it('takes a target whose description says it is a text, a name or a number and not an object', () => {
    const param = (description) => aliasVerdict(entry({ kit: 'doc', side: 'param', where: 'param', name: 'target', owner: 'target', kind: 'string', description }), concepts)
    expect(param("a heading's text, a bookmark's name or a caption's number; not an object")).toBeNull()
    expect(param('text / name / number')).toMatchObject({ target: 'id', severity: 'violation' })
  })

  // A lattice's resolution {u, v, w} names its three axes as a set, like x, y, z: its w is no width.
  it('takes w beside u and v as the third axis, and reports a w beside x and y', () => {
    const w = (siblings) => aliasVerdict(entry({ kit: 'scene', name: 'w', owner: 'w', kind: 'integer', siblings }), concepts)
    expect(w(['u', 'v', 'w'])).toBeNull()
    expect(w(['u', 'w'])).toMatchObject({ target: 'width', severity: 'violation' })
    expect(w(['x', 'y', 'w', 'h'])).toMatchObject({ target: 'width', severity: 'violation' })
  })

  // A registered exception (coordinator for the owner, 2026-12-15): film's pixel aspect ratio
  // {num, den} has kdm.FrameRate's members but is another concept. Only that definition is excepted.
  it('takes film\'s registered AspectRatio as no copy of kdm.FrameRate and still reports another copy', () => {
    const rate = { members: { num: { kind: 'integer' }, den: { kind: 'integer' } } }
    const model = (kit, def) => ({
      root: null, kits: [kit], shared: { types: { 'kdm.FrameRate': rate } }, sharedShapes: new Map([['kdm.FrameRate', { keys: ['num', 'den'], members: rate.members }]]),
      parts: [{ kit, side: 'storage', file: 'schema.json', schema: { definitions: { [def]: rate } }, entries: [], tags: [], enums: [] }],
    })
    const copies = (kit, def) => analyze(model(kit, def), concepts).filter((f) => f.rule === 'S2' && f.check === 'copy')
    expect(registeredCopy('film', 'AspectRatio', 'kdm.FrameRate', concepts)).toMatchObject({ kit: 'film', definition: 'AspectRatio' })
    expect(copies('film', 'AspectRatio')).toEqual([])
    expect(copies('film', 'Rate')).toMatchObject([{ current: 'Rate', target: 'kdm.FrameRate', severity: 'violation' }])
    expect(copies('motion', 'AspectRatio')).toMatchObject([{ current: 'AspectRatio', target: 'kdm.FrameRate', severity: 'violation' }])
  })

  // S2 compares every value definition of a kit (the schema's definitions) with every top-level shared
  // type (kdm.X, office.X) by name. An enum whose words are all the shared enum's is the same concept
  // copied (refer to the shared type, declare the subset in kit.json agent.values); other content
  // under the same name wants another name. A definition that is exactly the shared one, a kit's
  // object type (the schema's types) and a kit's own frame box are not reported.
  it('reports a kit value definition named like any top-level shared type, telling a copied concept from other content', () => {
    const shared = {
      'kdm.BlendMode': { values: ['normal', 'multiply', 'screen', 'plusDarker'] },
      'kdm.ColorSpace': { values: ['srgb', 'displayP3'] },
      'kdm.Easing': { values: ['linear', 'easeIn'] },
      'office.Frame': { members: { x: { kind: 'number', unit: 'pt' }, y: { kind: 'number', unit: 'pt' }, width: { kind: 'number', unit: 'pt' }, height: { kind: 'number', unit: 'pt' }, rotation: { kind: 'number', optional: true }, flipH: { kind: 'boolean', optional: true }, flipV: { kind: 'boolean', optional: true } } },
      'office.Table': { members: { rows: { kind: 'json' }, columns: { kind: 'json' } } },
      'office.Chart.Text': { members: { size: { kind: 'number' } } },
    }
    const px = { kind: 'number', unit: 'px' }
    const model = (kit, schema) => ({
      root: null, kits: [kit], shared: { types: shared },
      sharedShapes: new Map(Object.entries(shared).filter(([, t]) => t.members).map(([name, t]) => [name, { keys: Object.keys(t.members), members: t.members }])),
      parts: [{ kit, side: 'storage', file: 'schema.json', schema, entries: [], tags: [], enums: [] }],
    })
    const s2 = (kit, schema) => analyze(model(kit, schema), concepts).filter((f) => f.rule === 'S2' && f.check === 'copy')
    // The same concept copied: every word is the shared enum's.
    const blend = s2('photo', { definitions: { BlendMode: { values: ['normal', 'multiply'] } } })
    expect(blend).toMatchObject([{ kit: 'photo', current: 'BlendMode', target: 'kdm.BlendMode', severity: 'review' }])
    expect(blend[0].note).toMatch(/same concept copied/)
    expect(blend[0].note).toMatch(/agent\.values/)
    expect(s2('motion', { definitions: { ColorSpace: { values: ['srgb'] } } })).toMatchObject([{ current: 'ColorSpace', target: 'kdm.ColorSpace' }])
    // The same name, other content: a word the shared enum lacks, or another shape.
    for (const definition of [{ values: ['normal', 'weird'] }, { members: { mode: { kind: 'string' }, amount: { kind: 'number' } } }]) {
      const found = s2('design', { definitions: { BlendMode: definition } })
      expect(found).toMatchObject([{ current: 'BlendMode', severity: 'review' }])
      expect(found[0].note).toMatch(/same name, other content/)
      expect(found[0].target).toMatch(/another name/)
    }
    expect(s2('design', { definitions: { Easing: { members: { name: { kind: 'string' }, points: { kind: 'json' } } } } })[0].note).toMatch(/same name, other content/)
    // Exactly the shared definition, an object type, a nested shared type's last name: nothing.
    expect(s2('vector', { definitions: { BlendMode: shared['kdm.BlendMode'] } })).toEqual([])
    expect(s2('doc', { types: { Table: { fields: { rows: { kind: 'json' }, columns: { kind: 'json' } } } } })).toEqual([])
    expect(s2('doc', { definitions: { Text: { members: { size: { kind: 'number' } , font: { kind: 'string' } } } } })).toEqual([])
    // The kit's own frame: a box {x, y, width, height} in the kit's length unit, or a box with a
    // transform; a box of other names is still reported.
    expect(s2('photo', { definitions: { Frame: { members: { x: px, y: px, width: px, height: px } } } })).toEqual([])
    const int = { kind: 'integer', unit: 'px' }
    expect(s2('vector', { definitions: { Frame: { members: { x: int, y: int, width: int, height: int } } } })).toEqual([])
    expect(s2('design', { definitions: { Frame: { members: { transform: { kind: 'json' }, width: px, height: px } } } })).toEqual([])
    expect(s2('board', { definitions: { Frame: { members: { left: px, top: px, right: px, bottom: px } } } })).toMatchObject([{ current: 'Frame', target: expect.stringMatching(/another name/) }])
    expect(s2('board', { definitions: { Frame: { members: { x: px, y: px, width: px, height: px, border: { kind: 'string' } } } } })).toMatchObject([{ current: 'Frame' }])
  })

  // 7.1-92 (owner, 2026-12-17): the body of a comment and of a note is called body. It is the
  // vocabulary's name in a comment (the shared kdm.Comment and each kit's stored Comment), in the
  // parameters and readouts of the comment.* commands, and in note's Note and Section; text stays
  // the name of the text of a shape, a cell or a paragraph.
  it('takes body as the name of a comment\'s or a note\'s body, and still reports body elsewhere', () => {
    const verdict = (fields) => aliasVerdict(entry({ name: 'body', kind: 'string', ...fields }), concepts)
    expect(concepts.byName.body).toMatchObject({ name: 'body', banned: [] })
    for (const kit of ['board', 'pdf', 'vector']) expect(verdict({ kit, path: 'Comment.body', typeName: 'Comment' })).toBeNull()
    expect(verdict({ kit: 'board', where: 'member', path: 'Comment.body', typeName: 'Comment' })).toBeNull()
    expect(verdict({ kit: 'sdk', side: 'shared', where: 'member', path: 'kdm.Comment.body', typeName: 'kdm.Comment' })).toBeNull()
    expect(verdict({ kit: 'note', path: 'Note.body', typeName: 'Note' })).toBeNull()
    expect(verdict({ kit: 'note', path: 'Section.body', typeName: 'Section' })).toBeNull()
    for (const command of ['comment.add', 'comment.edit', 'comment.reply', 'comment.addNote']) {
      expect(verdict({ kit: 'sheet', side: 'param', where: 'param', command, typeName: command, path: `${command} body` })).toBeNull()
    }
    expect(verdict({ kit: 'table', side: 'output', where: 'property', command: 'comment.list', typeName: 'comment.list', path: 'comment.list ->.threads[].comments[].body' })).toBeNull()
    // Not a comment's or a note's body: a member of another type, a type nested in a comment, a
    // Section of another kit, another command's parameter, the text of a shape.
    expect(verdict({ kit: 'doc', path: 'Document.body', typeName: 'Document' })).toMatchObject({ target: 'text', severity: 'review' })
    expect(verdict({ kit: 'doc', path: 'Section.body', typeName: 'Section' })).toMatchObject({ target: 'text', severity: 'review' })
    expect(verdict({ kit: 'board', where: 'member', path: 'Comment.anchor.body', typeName: 'Comment' })).toMatchObject({ target: 'text' })
    expect(verdict({ kit: 'slide', side: 'param', where: 'param', command: 'slide.new', typeName: 'slide.new', path: 'slide.new body' })).toMatchObject({ target: 'text', severity: 'review' })
    expect(verdict({ kit: 'slide', side: 'param', where: 'param', command: 'theme.comment', typeName: 'theme.comment', path: 'theme.comment body' })).toMatchObject({ target: 'text' })
    expect(verdict({ path: 'Shape.body', typeName: 'Shape', kind: 'ref', ref: 'office.TextBody' })).toMatchObject({ target: 'text', severity: 'violation' })
    expect(verdict({ kit: 'note', path: 'Shape.body', typeName: 'Shape' })).toMatchObject({ target: 'text', severity: 'violation' })
  })

  // Decision (coordinator for the owner, 2026-12-18): pdf's Annotation is a PDF annotation, the
  // comment of a PDF (its replies, author and review state; comment.add writes it), and its body is
  // the annotation's text (/Contents): a comment's body under 7.1-92.
  it('takes pdf\'s Annotation.body as a comment\'s body, and still reports Annotation.body in another kit', () => {
    const verdict = (fields) => aliasVerdict(entry({ name: 'body', kind: 'string', ...fields }), concepts)
    expect(verdict({ kit: 'pdf', path: 'Annotation.body', typeName: 'Annotation' })).toBeNull()
    expect(verdict({ kit: 'doc', path: 'Annotation.body', typeName: 'Annotation' })).toMatchObject({ target: 'text', severity: 'review' })
    expect(verdict({ kit: 'pdf', path: 'Page.body', typeName: 'Page' })).toMatchObject({ target: 'text', severity: 'review' })
  })

  // The concept table keeps the placeholder role body (slide's title, body and other placeholders):
  // an object keyed by those roles, such as a master's list styles, names a member body for the role.
  it('takes body as a placeholder role among the roles, and still reports body beside other members', () => {
    const verdict = (fields) => aliasVerdict(entry({ name: 'body', kind: 'ref', ref: 'office.TextBody.ListStyle', ...fields }), concepts)
    expect(verdict({ where: 'field', path: 'Master.listStyles.body', typeName: 'Master', siblings: ['title', 'body', 'other'] })).toBeNull()
    expect(verdict({ where: 'member', path: 'WholeMaster.listStyles.body', typeName: 'WholeMaster', siblings: ['title', 'body'] })).toBeNull()
    expect(verdict({ side: 'param', where: 'param', command: 'slide.new', path: 'slide.new body', kind: 'string', ref: null, siblings: ['at', 'body', 'layout', 'page', 'title'] })).toMatchObject({ target: 'text' })
    expect(verdict({ path: 'Placeholder.body', typeName: 'Placeholder', siblings: ['body'] })).toMatchObject({ target: 'text' })
  })

  // S2 points a kit's own colour type at kdm.Color when it holds a colour: components (numbers, a
  // tuple, a string such as #RRGGBB) or a tagged union of colour models. A definition of named choices
  // and flags only (film's ColorInfo: matrix, transfer, primaries, range) describes a colour space.
  it('takes a description of a colour space as no colour, and still reports a kit\'s own colour value', () => {
    const ratio = { kind: 'number', unit: 'ratio' }
    const schema = {
      types: {
        VideoStream: { fields: { color: { type: 'ColorInfo' } } },
        SequenceSettings: { fields: { color: { type: 'ColorPipeline' } } },
        Swatch: { fields: { color: { type: 'InkColor' } } },
        Tag: { fields: { color: { type: 'ScreenColor' } } },
        Label: { fields: { color: { type: 'LabelColor' } } },
      },
      definitions: {
        ColorInfo: { members: { matrix: { values: ['bt601', 'bt709'] }, transfer: { values: ['bt709', 'pq'] }, primaries: { values: ['bt709', 'bt2020'] }, range: { values: ['limited', 'full'] } } },
        ColorPipeline: { members: { working: { values: ['rec709', 'rec2100Pq'] }, wideGamut: { kind: 'boolean' }, autoToneMap: { kind: 'boolean' } } },
        InkColor: { tag: 'kind', variants: { rgb: { members: { r: ratio, g: ratio, b: ratio } }, gray: { members: { k: ratio } } } },
        ScreenColor: { format: 'rgb' },
        LabelColor: { members: { model: { values: ['rgb', 'gray'] }, value: { kind: 'string' } } },
      },
    }
    const walked = walkStorage('film', schema, 'schema.json')
    const model = { root: null, kits: ['film'], shared: { types: {} }, sharedShapes: new Map(), parts: [{ kit: 'film', side: 'storage', file: 'schema.json', schema, ...walked }] }
    const own = analyze(model, concepts).filter((f) => f.rule === 'S2' && f.check === 'color').map((f) => f.current).sort()
    expect(own).toEqual(['InkColor', 'LabelColor', 'ScreenColor'])
  })

  // Owner, 2026-12-17: layout's InkColor (a print ink value: rgb, cmyk or gray components, gray as
  // black ink) is the kit's own type, registered in `exceptions.colorTypes`; the same definition in
  // another kit, and layout's DisplayColor, are still reported.
  it('takes layout\'s registered InkColor as the kit\'s own colour type and still reports another', () => {
    const ratio = { kind: 'number', unit: 'ratio' }
    const ink = { tag: 'kind', variants: { rgb: { members: { r: ratio, g: ratio, b: ratio } }, cmyk: { members: { c: ratio, m: ratio, y: ratio, k: ratio } }, gray: { members: { k: ratio } } } }
    const own = (kit) => {
      const schema = {
        types: { Swatch: { fields: { color: { type: 'InkColor' } } }, Layer: { fields: { color: { type: 'DisplayColor' } } } },
        definitions: { InkColor: ink, DisplayColor: { format: 'rgb' } },
      }
      const model = { root: null, kits: [kit], shared: { types: {} }, sharedShapes: new Map(), parts: [{ kit, side: 'storage', file: 'schema.json', schema, ...walkStorage(kit, schema, 'schema.json') }] }
      return analyze(model, concepts).filter((f) => f.rule === 'S2' && f.check === 'color').map((f) => f.current).sort()
    }
    expect(registeredColourType('layout', 'InkColor', concepts)).toMatchObject({ kit: 'layout', definition: 'InkColor' })
    expect(own('layout')).toEqual(['DisplayColor'])
    expect(own('photo')).toEqual(['DisplayColor', 'InkColor'])
  })
})

/** A workspace of five kits whose stored names, shapes and times the vocabulary allows. */
function allowedWorkspace() {
  const root = path.join(temp, 'allowed')
  const sdk = path.join(root, 'kition-sdk')
  fs.mkdirSync(path.join(sdk, 'schemas'), { recursive: true })
  fs.mkdirSync(path.join(sdk, 'packages/script/kits'), { recursive: true })
  const ratio = { kind: 'number', unit: 'ratio' }
  fs.writeFileSync(path.join(sdk, 'schemas/shared-types.json'), JSON.stringify({
    format: 1,
    types: {
      'kdm.Tick': { kind: 'integer', unit: 'tick' },
      'office.Crop': { members: { top: ratio, left: ratio, bottom: ratio, right: ratio } },
    },
  }))
  const kit = (name, schema) => {
    const dir = path.join(root, `kition-${name}`, 'crates/kdm/kdm-model/model')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'schema.json'), JSON.stringify({ kdm: 1, kit: `kit.${name}`, schemaVersion: 1, root: 'File', ...schema }))
  }
  const sides = (node) => ({ members: { top: node, left: node, bottom: node, right: node } })
  kit('slide', { types: { Picture: { fields: { altText: { kind: 'string' }, columnSpan: { kind: 'integer' }, duration: { kind: 'integer', unit: 'ms' } } } } })
  kit('film', { types: { Clip: { fields: { duration: { kind: 'integer', unit: 'tick' } } } } })
  kit('motion', { types: { TextDocument: { fields: { verticalPosition: { values: ['baseline', 'superscript', 'subscript'] } } } } })
  kit('cad', { types: { DimStyleRecord: { fields: { alt: { kind: 'boolean', description: 'Whether alternate units are shown.' } } } } })
  kit('layout', {
    types: { Cell: { fields: { span: { kind: 'json', type: 'CellSpan' }, strokes: { type: 'Sides' }, overrides: { type: 'SideFlags' }, priorities: { type: 'SidePriorities' } } } },
    definitions: {
      CellSpan: { members: { rowSpan: { kind: 'integer' }, columnSpan: { kind: 'integer' } } },
      CellStroke: { members: { width: { kind: 'number', unit: 'pt' } } },
      Sides: sides({ type: 'CellStroke', optional: true }),
      SideFlags: sides({ kind: 'boolean', optional: true }),
      SidePriorities: sides({ kind: 'integer', optional: true }),
      Crop: sides(ratio),
    },
  })
  return { root, sdk, kits: ['slide', 'film', 'motion', 'cad', 'layout'] }
}

describe('analyze: what the vocabulary allows across kits', () => {
  const { root, sdk, kits } = allowedWorkspace()
  const findings = analyze(buildModel({ root, sdk, kits }), concepts)

  // 3.2: times are ms, and ticks in film and motion; one name in both units is no finding.
  it('takes a time in ms in one kit and in ticks in film or motion as each kit\'s own unit', () => {
    expect(findings.filter((f) => f.check === 'crossKitUnit')).toEqual([])
  })

  // 7.1-32: superscript and subscript are verticalPosition; office's baseline is another thing.
  it('keeps verticalPosition, the name of 7.1-32', () => {
    expect(findings.some((f) => f.current === 'verticalPosition')).toBe(false)
  })

  // One concept stored two ways needs the same kind of value: cad's boolean alt (alternate units) is
  // not alt text, and layout's span of rowSpan and columnSpan is not a columnSpan.
  it('takes a name holding another kind of value than the kept name as another concept', () => {
    expect(findings.some((f) => f.rule === 'S7' && f.check === 'twoNames')).toBe(false)
    // The same for a kit checked alone (its Stop hook), where no other kit stores the kept name.
    expect(analyze(buildModel({ root, sdk, kits: ['cad'] }), concepts).some((f) => f.rule === 'S7' && f.check === 'twoNames')).toBe(false)
  })

  // S2: a copy of a shared type has its members with the same kind of value; four strokes, flags or
  // whole-number priorities by side are not office.Crop, a kit's four ratios by side are.
  it('reports a copy of a shared type only when its members hold the same kind of value', () => {
    const copies = findings.filter((f) => f.rule === 'S2' && f.check === 'copy')
    expect(copies.find((f) => f.current === 'Crop' && f.severity === 'violation')).toMatchObject({ target: 'office.Crop' })
    expect(copies.every((f) => f.current === 'Crop')).toBe(true)
    expect(copies.some((f) => ['Sides', 'SideFlags', 'SidePriorities'].includes(f.current))).toBe(false)
  })
})

// The vocabulary triage of 2026-12-17 (19 rules the check learns, T1-T19, and the exceptions of
// vocabulary.md 7.1-93 to 7.1-98): each rule reads what a declaration says, and still reports the
// same name or unit where the declaration says something else.
// Seven findings on Scene and Motion that were the check's misreading (vocabulary-units-1223).
describe('units a description does not give its value', () => {
  const hints = (fields) => {
    const e = entry({ side: 'param', where: 'param', kind: 'number', ...fields })
    return effectiveHints({ ...e, hints: unitHints(e.description) }, concepts)
  }

  it('reads how many ticks a second holds as no seconds', () => {
    expect(hints({ name: 'time', description: 'Comp time (kdm.Tick: ticks from the start of the comp, 254016000000 a second)' })).toEqual(['tick'])
    expect(hints({ name: 'time', description: 'Ticks, 254,016,000,000 a second' })).toEqual(['tick'])
    expect(hints({ name: 'time', description: 'How long it shows, in seconds' })).toEqual(['s'])
  })

  it('takes the times of a preview in seconds, as the inspect tools do, and no other command\'s', () => {
    const time = (path, command = 'file.render') => hints({ command, path, name: path.split('.').at(-1), description: 'Seconds from the first frame.' })
    expect(time('file.render target.time')).toEqual([])
    expect(time('file.render target.range.start')).toEqual([])
    expect(time('file.render target.range.duration')).toEqual([])
    expect(time('file.render delay')).toEqual(['s'])
    expect(time('camera.handheld target.time', 'camera.handheld')).toEqual(['s'])
  })

  it('takes a unit from the description of numbers, not of a list of objects', () => {
    const verdicts = (itemKind) => unitVerdicts(entry({ side: 'param', kind: 'list', itemKind, name: 'variables', description: 'One reads an angle in radians', hints: ['rad'] }), concepts.kitUnits.scene, concepts)
    expect(verdicts('object')).toEqual([])
    expect(verdicts('number').map((v) => v.target)).toEqual(['deg'])
  })
})

describe('the triage of 2026-12-17: what the check learns', () => {
  const param = (fields) => entry({ side: 'param', where: 'param', ...fields })
  const alias = (fields, context) => aliasVerdict(entry({ owner: fields.name, ...fields }), concepts, context)
  const hints = (fields) => {
    const e = entry({ kind: 'number', ...fields })
    return effectiveHints({ ...e, hints: unitHints(e.description) }, concepts)
  }
  const storage = (kit, schema) => ({ kit, side: 'storage', file: 'schema.json', schema, ...walkStorage(kit, schema, 'schema.json') })
  const run = (kit, parts) => analyze({ root: null, kits: [kit], shared: { types: {} }, sharedShapes: new Map(), parts }, concepts)

  it('T1: takes a target that lists where pixels go, or beside a url, as no id', () => {
    const target = (fields) => alias(param({ kit: 'photo', name: 'target', command: 'edit.fill', path: 'edit.fill target', ...fields }))
    expect(target({ kind: 'json', description: 'Where the pixels go: "pixels" (the layer, by default), "mask", "quickMask", or {"channel": i}.' })).toBeNull()
    expect(target({ kind: 'json', description: '"pixels"|{"channel":i}|"quickMask"?' })).toBeNull()
    expect(target({ kind: 'string', command: 'slice.new', siblings: ['url', 'target', 'altText'] })).toBeNull()
    expect(target({ kind: 'json', description: 'The layer to fill' })).toMatchObject({ target: 'id', severity: 'review' })
    expect(target({ kind: 'string' })).toMatchObject({ target: 'id', severity: 'violation' })
  })

  it('T2, 7.1-87: takes an object type\'s word as its name in another namespace, and asks for id in its own', () => {
    expect(concepts.objectTypes.scene.object).toMatchObject({ name: 'scene object', namespace: 'object' })
    const object = (command) => alias(param({ kit: 'scene', name: 'object', kind: 'json', command, path: `${command} object` }))
    for (const command of ['constraint.add', 'nla.pushDown', 'mode.set', 'modifier.setImage', 'shapeKey.add', 'multires.applyBase']) expect(object(command)).toBeNull()
    expect(object('object.rename')).toMatchObject({ target: 'id', severity: 'violation' })
    expect(object('object.order')).toMatchObject({ target: 'id', severity: 'violation' })
    const item = (command) => alias(param({ kit: 'film', name: 'item', kind: 'integer', command, path: `${command} item` }))
    expect(item('clip.replaceFromBin')).toBeNull()
    expect(item('item.rename')).toMatchObject({ target: 'id', severity: 'violation' })
    // A kit without the type still reports the word as an id's name.
    expect(alias(param({ kit: 'cad', name: 'object', kind: 'string', command: 'constraint.add' }))).toMatchObject({ target: 'id', severity: 'violation' })
  })

  it('T3: takes a target aimed at, stored under the same name, or a moved end\'s destination as no id', () => {
    const scene = { storedTypes: (name) => (name === 'target' ? ['ConstraintData', 'KeyingPath'] : []) }
    const film = { storedTypes: (name) => (name === 'target' ? ['AudioMixing', 'TrackSend'] : []) }
    const target = (fields, context) => alias(param({ name: 'target', kind: 'json', ...fields }), context)
    expect(target({ kit: 'scene', command: 'light.studio', description: 'What the lights point at; or a point [x, y, z] in metres: an object id, "object:<n>"' }, scene)).toBeNull()
    expect(target({ kit: 'scene', command: 'constraint.add', description: 'The target: an object (its id or name), or `{object, bone?}` as inspect reads it' }, scene)).toBeNull()
    expect(target({ kit: 'film', command: 'audioMixing.autoMatch', description: 'lufs?' }, film)).toBeNull()
    expect(target({ kit: 'design', command: 'board.reattach', commandDescription: 'Moves one end of a connector to another layer or a free page point.' })).toBeNull()
    // Without the stored member, or naming another object (a submix), or an id: still reported.
    expect(target({ kit: 'scene', command: 'light.studio', description: 'What the lights point at; or a point [x, y, z] in metres: an object id' })).toMatchObject({ target: 'id' })
    expect(target({ kit: 'film', command: 'mixer.addSend', description: 'destination submix id, S1 ordinal or case-insensitive name' }, film)).toMatchObject({ target: 'id' })
    expect(target({ kit: 'design', command: 'widget.click', commandDescription: 'Clicks a target of a widget so its plugin redraws it.', description: 'an id (a number, or its digits as text)' })).toMatchObject({ target: 'id' })
    expect(target({ kit: 'design', command: 'arrange.reorder', commandDescription: 'Moves one selected layer into another\'s visual slot.', description: 'an id' })).toMatchObject({ target: 'id' })
  })

  it('T4, T7: takes KHP\'s preview sizes, a raster scale and a rate per pixel or per point as no length', () => {
    expect(hints({ kit: 'doc', side: 'param', command: 'file.render', name: 'maxSize', description: 'The longer side at most, in pixels.' })).toEqual([])
    expect(hints({ kit: 'layout', side: 'output', command: 'file.render', name: 'width', description: 'the image\'s width in pixels' })).toEqual([])
    expect(hints({ kit: 'cad', side: 'param', command: 'file.export', name: 'scale', description: 'Raster scale: at 1 the space\'s extents are 1200 x 800 pixels.' })).toEqual([])
    expect(hints({ kit: 'doc', side: 'param', command: 'file.export', name: 'scale', description: 'Formats: png. Pixels per point, from 0.1 to 8.' })).toEqual([])
    expect(hints({ kit: 'scene', side: 'param', command: 'render.image', name: 'samples', description: 'Samples per pixel side, 1 to 4 (2)' })).toEqual([])
    expect(hints({ kit: 'scene', side: 'param', command: 'object.addText', name: 'resolution', description: 'Points per curved segment of each letter (12)' })).toEqual([])
    // A size in pixels of another command, or a length in points, is still read.
    expect(hints({ kit: 'doc', side: 'param', command: 'image.resize', name: 'maxSize', description: 'The longer side at most, in pixels.' })).toEqual(['px'])
    expect(hints({ kit: 'scene', side: 'param', command: 'text.add', name: 'size', description: 'The size in points' })).toEqual(['pt'])
  })

  it('T5: takes a picture\'s own pixels (7.1-2) as no second length unit', () => {
    const declared = (fields) => unitVerdicts(entry({ kind: 'integer', unit: 'px', unitDeclared: true, ...fields }), concepts.kitUnits.slide, concepts)
    expect(declared({ name: 'pixelWidth', owner: 'pixelWidth', path: 'MediaClip.pixelWidth' })).toEqual([])
    expect(declared({ kit: 'layout', name: 'width', owner: 'width', path: 'Asset.pixels.width' })).toEqual([])
    expect(hints({ kit: 'cad', kind: 'list', description: 'The clip boundary in pixels from the image\'s top left corner, y down.' })).toEqual([])
    expect(declared({ kit: 'scene', name: 'width', owner: 'width', path: 'RenderSettings.width' })).toHaveLength(1)
  })

  it('T6: takes a pixel of the viewport or the screen as no document length', () => {
    expect(concepts.units.screen.namespaces).toContain('view')
    const screen = (command, description, name = 'radius') => hints({ kit: 'scene', side: 'param', command, name, description })
    expect(screen('paint.brush', 'Radius in pixels (50)')).toEqual([])
    expect(screen('view.resize', 'Pixels', 'width')).toEqual([])
    expect(screen('compositor.preview', 'The longer side of the preview in pixels, 16 to 2048 (480)', 'size')).toEqual([])
    expect(screen('render.set', 'Freestyle lines\' width in pixels at the render size, 0 to 64 (1)', 'lineThickness')).toEqual([])
    expect(screen('camera.move', 'A viewport pixel [x, y]', 'at')).toEqual([])
    // The render's own size in pixels is a picture's size (pixelWidth, 7.1-2), still reported.
    expect(screen('render.set', 'Pixels', 'width')).toEqual(['px'])
  })

  it('T8: takes a ratio that says how it reads as a percentage, and a quoted or named percent, as a ratio', () => {
    for (const description of ['1 = 100%', 'image size, 1 = 100%', '-1 to 1; a ratio, 1 is +100%', 'of the type size, 1.2 = 120%', '1 shows a composition pixel as a screen pixel; 0.5 is 50%',
      '0.01 to 10; of the text size, 1 for 100%', 'How many cells; with `percent`, their share as a ratio, 0 to 1.', 'a partial Style, such as {numberFormat: "0.0%"}',
      'A conditional format\'s threshold: the lowest or highest value, a number, a percent, a percentile, or a formula.', 'The decimals shown in percent.']) {
      expect(hints({ description }).filter((h) => h === 'percent' || h === 'ratio')).toEqual([])
    }
    expect(hints({ description: '0 to 200; a color distance, not a share; tones: 0..100 %=20' })).toEqual(['percent'])
    expect(hints({ description: 'Horizontal percent.' })).toEqual(['percent'])
    expect(hints({ description: 'Opacity, 0-100 %' })).toEqual(['percent'])
  })

  it('T9: takes note\'s document pixel as its length unit', () => {
    expect(concepts.kitUnits.note.length).toBe('px')
    const note = (unit) => unitVerdicts(entry({ kit: 'note', side: 'param', name: 'width', owner: 'width', unit, unitDeclared: true }), concepts.kitUnits.note, concepts)
    expect(note('px')).toEqual([])
    expect(note('pt')[0]).toMatchObject({ current: 'pt', target: 'px', severity: 'violation' })
  })

  it('T10, T11: takes registered codes and acronyms, MIME types, placeholders, paths and user names as values, not words', () => {
    expect(registeredCode('motion', 'hq', concepts)).toMatchObject({ decision: '7.1-16' })
    expect(registeredCode('sheet', '3Arrows', concepts)).toMatchObject({ decision: '7.1-22' })
    expect(registeredCode('sheet', '1904', concepts)).toMatchObject({ decision: '7.1-22' })
    expect(registeredCode('pdf', 'aes-256', concepts)).toMatchObject({ decision: '7.1-72' })
    expect(registeredCode('table', '1024x1024', concepts)).toMatchObject({ decision: '7.1-72' })
    expect(registeredCode('scene', 'uv', concepts)).toBeTruthy()
    expect(registeredCode('film', '2x2', concepts)).toBeTruthy()
    // Only in the kit that registered it, and only the registered spelling.
    expect(registeredCode('photo', 'hq', concepts)).toBeUndefined()
    expect(registeredCode('photo', '16', concepts)).toBeUndefined()
    expect(registeredCode('film', 'DV', concepts)).toBeUndefined()
    const verdicts = (values, origin = 'enum') => enumVerdicts(values, concepts, origin).map((v) => v.value)
    expect(verdicts(['image/png', 'image/svg+xml', '<path name>', 'lib:<id>', 'builtin:<id>', '/path/to/profile.icc'])).toEqual([])
    expect(verdicts(['n', 'auto'], 'description')).toEqual([])
    expect(verdicts(['n', 'auto'])).toEqual(['n'])
    const enums = (kit, name, values) => run(kit, [{ kit, side: 'param', file: null, entries: [], tags: [], enums: [{ kit, side: 'param', command: 'x.y', path: `x.y ${name}`, values, origin: 'enum', name, siblings: [] }] }])
    expect(enums('scene', 'kind', ['ik', 'copyLocation'])).toEqual([])
    expect(enums('layout', 'parent', ['A'])).toEqual([])
    expect(enums('photo', 'mode', ['8', '16', '32']).map((f) => [f.current, f.severity]).sort()).toEqual([['16', 'violation'], ['32', 'violation'], ['8', 'violation']])
    expect(enums('layout', 'role', ['A']).map((f) => f.current)).toEqual(['A'])
  })

  it('T12: reports a suffix only where it restates the stem\'s value', () => {
    const second = (members) => run('cad', [storage('cad', { types: { T: { fields: members } } })]).filter((f) => f.rule === 'S7').map((f) => f.current)
    expect(second({ plot: { kind: 'boolean' }, plotStyle: { kind: 'string' } })).toEqual([])
    expect(second({ pattern: { kind: 'string' }, patternLines: { kind: 'list', items: { kind: 'json' } } })).toEqual([])
    expect(second({ warichu: { kind: 'boolean' }, warichuLines: { kind: 'integer' } })).toEqual([])
    expect(second({ underline: { kind: 'boolean' }, underlineStyle: { values: ['double', 'wavy'] } })).toEqual(['underlineStyle'])
    expect(second({ spaceBefore: { kind: 'number', unit: 'pt' }, spaceBeforeLines: { kind: 'number' } })).toEqual(['spaceBeforeLines'])
    expect(second({ align: { values: ['left', 'auto'] }, alignAuto: { kind: 'boolean' } })).toEqual(['alignAuto'])
  })

  it('T13: takes a font effect, an outline level, a Font object, a hue range and an OS family as no alias', () => {
    expect(alias({ kit: 'sheet', name: 'outline', kind: 'boolean', siblings: ['outline', 'shadow'] })).toBeNull()
    expect(alias({ kit: 'sheet', name: 'outline', kind: null, where: 'derived', description: 'Normalized row outline level' })).toBeNull()
    expect(alias({ kit: 'sheet', name: 'outline', kind: 'json' })).toMatchObject({ target: 'stroke' })
    expect(alias({ kit: 'sheet', side: 'output', name: 'font', kind: 'object', members: ['bold', 'fontFamily', 'fontSize'] })).toBeNull()
    expect(alias({ kit: 'sheet', name: 'font', kind: 'ref', ref: 'Font' }, { definition: (ref) => (ref === 'Font' ? { members: { fontFamily: { kind: 'string' } } } : undefined) })).toBeNull()
    expect(alias({ kit: 'sheet', name: 'font', kind: 'boolean', path: 'Style.excludes.font' })).toBeNull()
    expect(alias({ kit: 'sheet', name: 'font', kind: 'ref', ref: 'Other', typeName: 'Run' }, { definition: () => ({ members: { name: { kind: 'string' } } }) })).toMatchObject({ target: 'fontFamily' })
    expect(alias({ kit: 'photo', name: 'bounds', kind: 'object', members: ['start', 'fullStart', 'fullEnd', 'end'] })).toBeNull()
    expect(alias({ kit: 'scene', name: 'bounds', kind: 'list', where: 'derived' })).toMatchObject({ target: 'frame' })
    expect(alias({ kit: 'photo', name: 'bounds', kind: 'object', members: ['x', 'y', 'width', 'height'] })).toMatchObject({ target: 'frame' })
    expect(alias({ kit: 'film', side: 'output', name: 'family', kind: 'string', siblings: ['os', 'arch', 'family'] })).toBeNull()
    expect(alias({ kit: 'film', side: 'output', name: 'family', kind: 'string', siblings: ['name'] })).toMatchObject({ target: 'fontFamily' })
  })

  it('T14: takes body as a region beside header, footer or heading, a placeholder\'s role and a component\'s role', () => {
    const body = (fields) => alias({ name: 'body', kind: 'string', ...fields })
    expect(body({ kit: 'layout', side: 'param', where: 'param', command: 'style.table.add', siblings: ['header', 'body', 'footer'] })).toBeNull()
    expect(body({ kit: 'doc', side: 'param', where: 'param', command: 'theme.fonts', siblings: ['body', 'heading'] })).toBeNull()
    expect(body({ kit: 'slide', side: 'param', where: 'param', command: 'slide.new', description: 'the text of the layout\'s first other placeholder, the body role', siblings: ['at', 'body', 'layout', 'page', 'title'] })).toBeNull()
    expect(body({ kit: 'slide', side: 'param', where: 'property', command: 'slide.new', siblings: ['action', 'body', 'component', 'title'] })).toBeNull()
    expect(body({ kit: 'slide', side: 'param', where: 'param', command: 'slide.new', siblings: ['at', 'body', 'layout', 'page', 'title'] })).toMatchObject({ target: 'text' })
  })

  it('T15: takes a type that is a MIME type or an option\'s data type as no kind tag', () => {
    const type = (fields) => alias({ name: 'type', kind: 'string', side: 'param', where: 'property', ...fields })
    expect(type({ kit: 'board', parentDescription: 'A edit.copy payload (application/x-kition-board+json)', siblings: ['elements', 'type', 'version'] })).toBeNull()
    expect(type({ kit: 'vector', side: 'output', siblings: ['default', 'description', 'type', 'value'] })).toBeNull()
    expect(type({ kit: 'layout', side: 'output', siblings: ['name', 'type', 'value'] })).toMatchObject({ target: 'kind' })
  })

  it('T16: compares a quantity\'s kind across kits only where the value is the quantity', () => {
    const kind = (fields) => sameNameKind(entry({ side: 'param', ...fields }), concepts.kitUnits[fields.kit ?? 'slide'], concepts)
    expect(kind({ kit: 'film', name: 'duration', kind: 'boolean', command: 'media.relink', path: 'media.relink match.duration' })).toBeNull()
    expect(kind({ kit: 'scene', name: 'rotation', kind: 'boolean', command: 'object.applyTransform' })).toBeNull()
    expect(kind({ kit: 'film', name: 'fontSize', kind: 'enum', values: ['small', 'large'], command: 'project.view.set' })).toBeNull()
    expect(kind({ kit: 'vector', side: 'storage', name: 'rotation', kind: 'object', members: ['min', 'max'] })).toBe('number')
    expect(kind({ kit: 'pdf', name: 'rotation', kind: 'enum', values: [0, 90, 180, 270] })).toBe('number')
    expect(kind({ kit: 'scene', name: 'rotation', kind: 'list', description: 'Rotation in degrees, XYZ Euler [x, y, z]' })).toBe('number')
    // A lock flag named opacity and an orientation named rotation are other things: still compared.
    expect(kind({ kit: 'photo', name: 'opacity', kind: 'boolean', command: 'layer.lockLayers' })).toBe('boolean')
    expect(kind({ kit: 'design', side: 'storage', name: 'rotation', kind: 'enum', values: ['portrait', 'landscape'] })).toBe('enum')
    expect(kind({ kit: 'slide', name: 'rotation', kind: 'list', description: 'Rotation in degrees, XYZ Euler [x, y, z]' })).toBe('list')
    expect(alias(param({ kit: 'cad', name: 'rotate', kind: 'boolean', command: 'object.array' }))).toBeNull()
    expect(alias(param({ kit: 'cad', name: 'rotate', kind: 'boolean', command: 'object.move' }))).toMatchObject({ target: 'rotation', severity: 'review' })
  })

  it('T17: takes a compound physical unit as no time or angle', () => {
    expect(hints({ kit: 'scene', description: 'An impulse in newton seconds.' })).toEqual([])
    expect(hints({ kit: 'scene', kind: 'list', description: 'Per axis a stiffness in newton metres per radian (the physics works in radians)' })).toEqual([])
    expect(hints({ kit: 'scene', description: 'A delay in seconds.' })).toEqual(['s'])
  })

  it('T18: takes the keys of a map by number as keys, not member names', () => {
    const keys = (members) => run('sdk', [{ kit: 'sdk', side: 'shared', file: 'shared-types.json', ...walkStorage('sdk', { types: { 'office.ListStyle': { members: { levels: { members } } } } }, 'shared-types.json', 'shared') }])
      .filter((f) => f.check === 'keyCase').map((f) => [f.current, f.severity])
    expect(keys({ 1: { kind: 'json' }, 2: { kind: 'json' }, 9: { kind: 'json' } })).toEqual([])
    expect(keys({ 'kept.tz': { kind: 'json' }, value: { kind: 'json' } })).toEqual([['kept.tz', 'violation']])
  })

  it('T19: takes pixels and points that are things, a share of another quantity and a text size in the kit\'s length as no unit', () => {
    expect(hints({ kit: 'cad', kind: 'list', description: '`clipped` applies the clip boundary, `transparent` lets transparent pixels show what is behind.' })).toEqual([])
    expect(hints({ kit: 'doc', description: '0 to 1; the picture\'s pixels\' opacity is multiplied by it; 0.5 by default' })).toEqual([])
    expect(hints({ kit: 'photo', kind: 'list', description: 'reconstructAll; lassoMask: 1 freezes the polygon in points, 0 thaws it' })).toEqual([])
    expect(hints({ kit: 'cad', description: 'Pick reach in drawing units; default 0.5% of the space extents.' })).toEqual([])
    const size = entry({ kit: 'scene', name: 'fontSize', owner: 'fontSize', unit: 'm', unitDeclared: true })
    expect(unitVerdicts(size, concepts.kitUnits.scene, concepts)).toEqual([])
    expect(unitVerdicts({ ...size, unit: 'pt' }, concepts.kitUnits.scene, concepts)).toHaveLength(1)
  })

  it('7.1-93 to 7.1-96: takes the registered kept values, arrow size classes, cad\'s opacity and doc\'s Document.body', () => {
    expect(registeredName(entry({ kit: 'doc', name: 'colorKept' }), concepts)).toMatchObject({ decision: '7.1-93' })
    expect(registeredName(entry({ kit: 'sheet', name: 'textKept' }), concepts)).toMatchObject({ decision: '7.1-93' })
    expect(registeredName(entry({ kit: 'vector', name: 'colorKept' }), concepts)).toBeUndefined()
    const kept = (kit) => run(kit, [storage(kit, { types: { CharProps: { fields: { color: { type: 'kdm.Color' }, colorKept: { kind: 'string' } } } } })]).filter((f) => f.rule === 'S7').map((f) => f.current)
    expect(kept('doc')).toEqual([])
    expect(kept('slide')).toEqual(['colorKept'])
    expect(registeredKind(entry({ kit: 'sdk', side: 'shared', name: 'width', path: 'office.Stroke.End.width', typeName: 'office.Stroke.End' }), 'enum', concepts)).toMatchObject({ decision: '7.1-94' })
    expect(registeredKind(entry({ kit: 'sdk', side: 'shared', name: 'width', path: 'office.Line.width', typeName: 'office.Line' }), 'enum', concepts)).toBeUndefined()
    expect(sameNameKind(entry({ kit: 'cad', side: 'param', name: 'opacity', kind: 'object', members: ['amount', 'kind'] }), concepts.kitUnits.cad, concepts)).toBeNull()
    expect(sameNameKind(entry({ kit: 'board', side: 'param', name: 'opacity', kind: 'object', members: ['amount', 'kind'] }), concepts.kitUnits.board, concepts)).toBe('object')
    const body = (kit, type) => run(kit, [storage(kit, { types: { [type]: { fields: { body: { kind: 'list', items: { kind: 'json' } } } } } })]).filter((f) => f.rule === 'W1').map((f) => f.path)
    expect(body('doc', 'Document')).toEqual([])
    expect(body('doc', 'Section')).toEqual(['Section.body'])
  })

  it('7.1-97, 7.1-98: takes a paper size in millimetres in every kit, and sheet\'s legacy note anchor', () => {
    expect(concepts.units.paper.use).toBe('mm')
    const cad = (fields) => unitVerdicts(entry({ kit: 'cad', unit: 'mm', unitDeclared: true, ...fields }), concepts.kitUnits.cad, concepts)
    expect(cad({ name: 'width', owner: 'width', path: 'LayoutRecord.page.width', description: 'The paper\'s width, portrait.' })).toEqual([])
    expect(cad({ name: 'bottom', owner: 'bottom', path: 'LayoutRecord.page.margins.bottom' })).toEqual([])
    expect(cad({ side: 'param', name: 'height', owner: 'height', path: 'plot.pageSetup height', command: 'plot.pageSetup' })).toEqual([])
    expect(cad({ name: 'width', owner: 'width', path: 'Insert.width' })[0]).toMatchObject({ current: 'mm', target: 'drawing' })
    // photo's paper in points is a finding to fix: a violation, to millimetres.
    const paper = entry({ kit: 'photo', side: 'param', where: 'param', name: 'paper', owner: 'paper', kind: 'json', path: 'file.print paper', command: 'file.print', hints: ['pt'], description: '"letter|a4"|[w,h] pt' })
    expect(unitVerdicts(paper, concepts.kitUnits.photo, concepts)[0]).toMatchObject({ current: 'pt', target: 'mm', severity: 'violation' })
    expect(unitVerdicts({ ...paper, hints: ['mm'] }, concepts.kitUnits.photo, concepts)).toEqual([])
    const anchor = entry({ kit: 'sheet', name: 'anchor', owner: 'anchor', path: 'CommentThread.shape.anchor', kind: 'list', hints: ['px'] })
    expect(registeredUnit(anchor, 'px', concepts)).toMatchObject({ decision: '7.1-98' })
    expect(registeredUnit({ ...anchor, path: 'Shape.anchor' }, 'px', concepts)).toBeUndefined()
  })

  it('makes a settled check\'s finding a violation, and keeps the comparisons with shared types a review', () => {
    expect(SETTLED.has('S6 abbreviation')).toBe(true)
    expect([...SETTLED].some((x) => x.startsWith('S2 '))).toBe(false)
    const found = run('photo', [storage('photo', { types: { Layer: { fields: { colIndex: { kind: 'integer' } } } } })])
    expect(found.find((f) => f.rule === 'S6')).toMatchObject({ current: 'colIndex', severity: 'violation' })
  })
})
