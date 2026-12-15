import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  aliasVerdict, analyze, angleDirection, buildLock, buildModel, camel, describedValues, enumVerdicts, loadConcepts,
  main, parseTsCatalogue, parseTsType, stringifyLock, unitHints, unitVerdicts,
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
})

describe('parseTsCatalogue', () => {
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
    expect(findings.find((f) => f.rule === 'S6' && f.current === 'firstCol')).toMatchObject({ target: 'col -> column', severity: 'review' })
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
