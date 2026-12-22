/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { canonicalText, formatNumber } from '../src/canonical'
import { KdmError } from '../src/errors'
import { COMPACT_ID_LENGTH, newDocId, newObjectId, objectIdFromValue, objectIdValue, uuidFromBytes, uuidToBytes, uuidV7 } from '../src/ids'
import { checkObjectId } from '../src/content'
import { agent, decodeOrigin, encodeOrigin, person, system, type OriginKind } from '../src/origin'
import { checkValue, impliedKind, isSharedTypeName, parseSchema, undescribed } from '../src/schema'

const testSchema = () =>
  parseSchema(readFileSync(fileURLToPath(new URL('../../../crates/kition-kdm/tests/fixtures/test-schema.json', import.meta.url)), 'utf8'))

const reason = (run: () => unknown): string | undefined => {
  try {
    run()
  } catch (error) {
    if (error instanceof KdmError) return error.reason
    throw error
  }
  return undefined
}

const withField = (def: string) => `{"kdm":1,"kit":"k","schemaVersion":1,"root":"A","types":{"A":{"fields":{"f":${def}}}}}`

describe('schema', () => {
  it('describes json, map and mark values without changing their validity (M31)', () => {
    const schema = (fields: object) => ({ kdm: 1, kit: 'kit.t', schemaVersion: 1, root: 'A', types: { A: { fields } } })
    const described = parseSchema(
      schema({
        xfrm: { kind: 'json', type: 'office.Frame' },
        look: { kind: 'map', entries: { fill: { type: 'office.Fill' }, dash: { values: ['solid', 'dash'], optional: true, default: 'solid' } } },
        margin: { kind: 'json', members: { left: { unit: 'pt', minimum: 0, description: 'The left margin.' }, kind: { values: ['a', 'b'] } } },
        body: { kind: 'text', marks: { link: { expand: 'none', type: 'kdm.Link' } } },
        raw: { kind: 'json' },
        cells: { kind: 'map' },
        plain: { kind: 'text', marks: { bold: { expand: 'after' } } },
      }),
    )
    expect(undescribed(described)).toEqual(['A.cells', 'A.plain mark bold', 'A.raw'])
    expect(described.types.A?.fields.look?.entries?.dash).toEqual({ values: ['solid', 'dash'], optional: true, default: 'solid' })
    // A described member that is a word is not a number; a limited one still is.
    expect(() => checkValue(described, 'A', 'margin', { left: 2, kind: 'a' })).not.toThrow()
    expect(() => checkValue(described, 'A', 'margin', { left: -1 })).toThrow(KdmError)
    expect(() => checkValue(described, 'A', 'xfrm', { anything: true })).not.toThrow()
    for (const bad of [
      { x: { kind: 'json', type: 'office.Nope' } },
      { x: { kind: 'string', type: 'kdm.Color' } },
      { x: { kind: 'json', entries: { a: { type: 'office.Fill' } } } },
      { x: { kind: 'map', entries: { a: { minimum: 0 } } } },
      { x: { kind: 'json', members: { a: { unit: 'emu' } } } },
      { x: { kind: 'text', marks: { m: { expand: 'none', type: 'Color' } } } },
    ]) {
      expect(() => parseSchema(schema(bad)), JSON.stringify(bad)).toThrow(KdmError)
    }
  })

  it('reads bookkeeping fields, which only fields holding a value take (M4d)', () => {
    const schema = (fields: object) => ({ kdm: 1, kit: 'k', schemaVersion: 1, root: 'A', types: { A: { fields } } })
    const read = parseSchema(schema({ updatedAt: { kind: 'string', bookkeeping: true, optional: true }, n: { kind: 'number', bookkeeping: false }, look: { kind: 'json', bookkeeping: true } }))
    expect(read.types.A.fields.updatedAt?.bookkeeping).toBe(true)
    expect(read.types.A.fields.look?.bookkeeping).toBe(true)
    expect(read.types.A.fields.n?.bookkeeping).toBeUndefined()
    for (const bad of [
      { f: { kind: 'string', bookkeeping: 'yes' } },
      { f: { kind: 'list', of: 'A', bookkeeping: true } },
      { f: { kind: 'tree', of: 'A', bookkeeping: true } },
      { f: { kind: 'ref', of: 'A', owns: true, bookkeeping: true } },
    ]) {
      expect(reason(() => parseSchema(schema(bad))), JSON.stringify(bad)).toBe('schema')
    }
  })

  it('requires position paths for move consequences', () => {
    for (const [path, valid] of [['address.container',true],['address',true],['name',false],['missing',false],['address.',false]]) {
      const value = {kdm:1,kit:'k',schemaVersion:1,root:'A',types:{A:{fields:{address:{kind:'json',position:true},name:{kind:'string'}},moveConsequences:[path]}}}
      if (valid) expect(parseSchema(value).types.A.moveConsequences).toEqual([path])
      else expect(reason(() => parseSchema(value))).toBe('schema')
    }
  })
  it('requires privacy for on-demand derived facts', () => {
    for (const premiseOnly of [false,true]) {
      const value={kdm:1,kit:'k',schemaVersion:1,root:'A',types:{A:{fields:{},derived:{fact:{onDemand:true,premiseOnly}}}}}
      if(premiseOnly) expect(parseSchema(value).types.A.derived?.fact.onDemand).toBe(true)
      else expect(reason(()=>parseSchema(value))).toBe('schema')
    }
  })
  it('retains the opt-in for independent raw field writes', () => {
    const schema = parseSchema({ kdm: 1, kit: 'k', schemaVersion: 1, root: 'A', types: { A: { fields: {}, batchIndependent: true } } })
    expect(schema.types.A.batchIndependent).toBe(true)
    expect(reason(() => parseSchema({ kdm: 1, kit: 'k', schemaVersion: 1, root: 'A', types: { A: { fields: {}, batchIndependent: 'yes' } } }))).toBe('schema')
  })
  it('retains declared JSON text members', () => {
    const schema = parseSchema({ kdm: 1, kit: 'k', schemaVersion: 1, root: 'A', types: { A: { fields: {kind:{kind:'json'}}, text:'kind.words' } } })
    expect(schema.types.A.text).toBe('kind.words')
  })
  it('retains premise-only derived declarations', () => {
    const schema = parseSchema(JSON.stringify({ kdm: 1, kit: 'k', schemaVersion: 1, root: 'A', types: {
      A: { fields: {}, derived: { history: { premiseOnly: true }, visible: { description: 'public' } } },
    } }))
    expect(schema.types.A.derived).toEqual({ history: { premiseOnly: true }, visible: { description: 'public' } })
  })

  it('parses the test schema', () => {
    const schema = testSchema()
    expect(schema.root).toBe('Page')
    expect(Object.keys(schema.types)).toHaveLength(3)
  })

  it('rejects an unknown kdm version', () => {
    expect(() => parseSchema('{"kdm":2,"kit":"k","schemaVersion":1,"root":"A","types":{"A":{"fields":{}}}}')).toThrow(/kdm 2/)
  })

  it('rejects an undeclared root and dangling types', () => {
    expect(reason(() => parseSchema('{"kdm":1,"kit":"k","schemaVersion":1,"root":"B","types":{"A":{"fields":{}}}}'))).toBe('schema')
    expect(() => parseSchema(withField('{"kind":"ref","of":"Z"}'))).toThrow(/undeclared/)
  })

  it('rejects reserved names and empty enums', () => {
    expect(() => parseSchema('{"kdm":1,"kit":"k","schemaVersion":1,"root":"A","types":{"A":{"fields":{"$type":{"kind":"string"}}}}}')).toThrow(/reserved/)
    expect(() => parseSchema('{"kdm":1,"kit":"k","schemaVersion":1,"root":"A","types":{"A":{"fields":{}},"$B":{"fields":{}}}}')).toThrow(/reserved/)
    expect(() => parseSchema(withField('{"kind":"enum"}'))).toThrow(/values/)
    expect(() => parseSchema(withField('{"kind":"enum","values":[]}'))).toThrow(/values/)
  })

  it('needs `of` on ref, list, and tree fields', () => {
    for (const kind of ['ref', 'list', 'tree']) expect(() => parseSchema(withField(`{"kind":"${kind}"}`))).toThrow(/needs `of`/)
  })

  it('rejects `of` and `values` on kinds that do not take them', () => {
    expect(() => parseSchema(withField('{"kind":"ref","of":"A"}'))).not.toThrow()
    expect(() => parseSchema(withField('{"kind":"enum","values":["x"]}'))).not.toThrow()
    for (const bad of [
      '{"kind":"string","of":"A"}',
      '{"kind":"map","of":"A"}',
      '{"kind":"text","of":"A"}',
      '{"kind":"string","values":["x"]}',
      '{"kind":"ref","of":"A","values":["x"]}',
    ]) {
      expect(reason(() => parseSchema(withField(bad))), bad).toBe('schema')
    }
  })

  it('rejects what the Rust deserializer rejects', () => {
    for (const bad of [
      'not json',
      '[]',
      '{"kit":"k","schemaVersion":1,"root":"A","types":{"A":{"fields":{}}}}',
      '{"kdm":1,"kit":"k","schemaVersion":-1,"root":"A","types":{"A":{"fields":{}}}}',
      '{"kdm":1,"kit":"k","schemaVersion":1.5,"root":"A","types":{"A":{"fields":{}}}}',
      '{"kdm":1,"kit":"k","schemaVersion":1,"root":"A","types":{"A":{}}}',
      '{"kdm":1,"kit":"k","schemaVersion":1,"root":"A","extra":true,"types":{"A":{"fields":{}}}}',
      withField('{"kind":"string","extra":true}'),
      withField('{"kind":"colour"}'),
      withField('{"kind":"string","optional":"yes"}'),
    ]) {
      expect(reason(() => parseSchema(bad)), bad).toBe('schema')
    }
  })

  // The same text as kition-kdm's `an_enum_refusal_lists_the_values` (KHP A48).
  it('lists an enum field\'s values when it refuses one', () => {
    const schema = testSchema()
    const message = (run: () => unknown): string => {
      try {
        run()
      } catch (error) {
        return (error as Error).message
      }
      return ''
    }
    expect(message(() => checkValue(schema, 'Shape', 'kind', 3))).toBe('field `kind` of `Shape` takes one of `rect`, `ellipse`, not a number')
    const many = Array.from({ length: 23 }, (_, n) => `v${n + 1}`)
    const big = parseSchema(withField(JSON.stringify({ kind: 'enum', values: many })))
    const first = many.slice(0, 20).map((value) => `\`${value}\``).join(', ')
    expect(message(() => checkValue(big, 'A', 'f', 'v0'))).toBe(`field \`f\` of \`A\` takes one of ${first}, and 3 more (\`describe\` lists them all), not \`v0\``)
    const kinds = parseSchema('{"kdm":1,"kit":"k","schemaVersion":1,"root":"A","types":{"A":{"fields":{"i":{"kind":"integer"},"n":{"kind":"number"}}}}}')
    expect(message(() => checkValue(kinds, 'A', 'i', 'x'))).toBe('field `i` of `A` expects an integer value')
    expect(message(() => checkValue(kinds, 'A', 'n', 'x'))).toBe('field `n` of `A` expects a number value')
  })

  it('checks register values', () => {
    const schema = testSchema()
    expect(() => checkValue(schema, 'Shape', 'x', 1.5)).not.toThrow()
    expect(() => checkValue(schema, 'Shape', 'x', '1')).toThrow(KdmError)
    expect(() => checkValue(schema, 'Shape', 'x', Number.NaN)).toThrow(KdmError)
    expect(() => checkValue(schema, 'Shape', 'kind', 'ellipse')).not.toThrow()
    expect(() => checkValue(schema, 'Shape', 'kind', 'star')).toThrow('field `kind` of `Shape` takes one of `rect`, `ellipse`, not `star`')
    expect(() => checkValue(schema, 'Shape', 'fill', null)).not.toThrow()
    expect(() => checkValue(schema, 'Shape', 'x', null)).toThrow(/is required/)
    expect(() => checkValue(schema, 'Shape', 'image', { asset: 'kition-asset:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', mime: 'image/png', size: 3 })).not.toThrow()
    expect(() => checkValue(schema, 'Shape', 'image', { asset: 'kition-asset:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08' })).toThrow(KdmError)
    expect(() => checkValue(schema, 'Shape', 'image', { asset: 'kition-asset:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', mime: 'image/png', size: -1 })).toThrow(KdmError)
    // M30: the `blob` kind holds an asset reference; the hash is 64 lower-case hexadecimal characters.
    expect(() => checkValue(schema, 'Shape', 'image', { asset: 'kition-asset:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', mime: 'image/png' })).not.toThrow()
    expect(() => checkValue(schema, 'Shape', 'image', { hash: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', mime: 'image/png', size: 3 })).toThrow(KdmError)
    expect(() => checkValue(schema, 'Shape', 'image', { asset: 'kition-asset:9F86D081884C7D659A2FEAA0C55AD015A3BF4F1B2B0B822CD15D6C15B0F00A08', mime: 'image/png' })).toThrow(KdmError)
    expect(() => checkValue(schema, 'Shape', 'label', 'text')).toThrow(/container/)
    expect(reason(() => checkValue(schema, 'Shape', 'nope', 1))).toBe('unknown-field')
    expect(reason(() => checkValue(schema, 'Nope', 'x', 1))).toBe('unknown-type')
  })

  it('keeps integers exact in every implementation', () => {
    const schema = parseSchema(withField('{"kind":"integer"}'))
    const safe = 2 ** 53
    for (const ok of [0, safe, -safe, -1]) expect(() => checkValue(schema, 'A', 'f', ok), String(ok)).not.toThrow()
    for (const bad of [safe + 2, -safe - 2, Number.MAX_VALUE, 1.5, '1']) {
      expect(reason(() => checkValue(schema, 'A', 'f', bad)), String(bad)).toBe('invalid-value')
    }
  })
})

/** The 128-bit value of a UUID (any form `uuidToBytes` reads). */
const uuidValue = (text: string): bigint => BigInt(`0x${Array.from(uuidToBytes(text), (byte) => byte.toString(16).padStart(2, '0')).join('')}`)

describe('ids', () => {
  it('makes unique UUID v7 object ids, in the compact form', () => {
    const ids = new Set(Array.from({ length: 1000 }, newObjectId))
    expect(ids.size).toBe(1000)
    for (const id of ids) {
      expect(id).toMatch(/^[0-9A-Za-z]{22}$/)
      const value = objectIdValue(id) ?? -1n
      expect((value >> 76n) & 0xfn).toBe(7n)
      expect((value >> 62n) & 0b11n).toBe(0b10n)
    }
  })

  it('writes an id later minted so that it sorts later by its bytes', () => {
    const earlier = uuidValue(uuidV7(1_794_182_400_000))
    const later = uuidValue(uuidV7(1_794_182_400_001))
    const [a, b] = [new TextEncoder().encode(objectIdFromValue(earlier)), new TextEncoder().encode(objectIdFromValue(later))]
    const at = a.findIndex((byte, index) => byte !== b[index])
    expect(at).toBeGreaterThanOrEqual(0)
    expect(a[at]).toBeLessThan(b[at])
  })

  it('round-trips a 128-bit value through the compact form, and reads no value from the hyphenated UUID form', () => {
    const max = (1n << 128n) - 1n
    expect(objectIdFromValue(0n)).toBe('0000000000000000000000')
    expect(objectIdFromValue(max)).toBe('7n42DGM5Tflk9n8mt7Fhc7')
    expect(objectIdFromValue(0x0193a5c40000700080000000000000a1n)).toBe('02ySyoOnP98hlh7rXjzBar')
    for (const value of [0n, 1n, 61n, 62n, max, max - 1n, ...Array.from({ length: 200 }, () => uuidValue(uuidV7()))]) {
      const id = objectIdFromValue(value)
      expect(id).toHaveLength(COMPACT_ID_LENGTH)
      expect(objectIdValue(id)).toBe(value)
      expect(objectIdValue(uuidFromBytes(uuidToBytes(value.toString(16).padStart(32, '0'))))).toBeNull()
    }
    for (const other of ['zzzzzzzzzzzzzzzzzzzzzz', '7n42DGM5Tflk9n8mt7Fhc8', 'page:1', '', '0193A5C4-0000-7000-8000-0000000000A1', '000000000000000000000-']) {
      expect(objectIdValue(other)).toBeNull()
    }
    expect(() => objectIdFromValue(max + 1n)).toThrow()
  })

  it('takes object ids in the compact and the hyphenated UUID form side by side in content', () => {
    for (const id of ['02ySyoOnP98hlh7rXjzBar', '0193a5c4-0000-7000-8000-0000000000a1', 'page:1']) expect(checkObjectId(id, 'an id')).toBe(id)
    expect(() => checkObjectId('0193A5C4-0000-7000-8000-0000000000A1', 'an id')).toThrow()
  })

  it('round-trips document ids through their bytes, in the forms Rust parses', () => {
    const id = newDocId()
    expect(uuidFromBytes(uuidToBytes(id))).toBe(id)
    const plain = id.replaceAll('-', '')
    for (const form of [id.toUpperCase(), `{${id}}`, `urn:uuid:${id}`, plain]) expect(uuidFromBytes(uuidToBytes(form))).toBe(id)
    expect(reason(() => uuidToBytes('not a uuid'))).toBe('encoding')
  })
})

describe('origins', () => {
  it('encode like the Rust crate and round-trip', () => {
    const origin = agent('user:42', 'slide.duplicate')
    expect(encodeOrigin(origin)).toBe('["agent","user:42","slide.duplicate"]')
    expect(decodeOrigin(encodeOrigin(origin))).toEqual(origin)
    expect(encodeOrigin(person('user:1'))).toBe('["person","user:1",null]')
    expect(encodeOrigin(system('create'))).toBe('["system","kdm","create"]')
    expect(decodeOrigin('not json')).toBeNull()
    expect(decodeOrigin('["robot","x",null]')).toBeNull()
    for (const kind of ['person', 'agent', 'extension', 'import', 'system'] as OriginKind[]) {
      expect(decodeOrigin(encodeOrigin({ kind, principal: 'p' }))?.kind).toBe(kind)
    }
  })
})

describe('canonical text', () => {
  it('sorts keys by code point and writes numbers as serde_json does', () => {
    expect(canonicalText({ b: 1, a: [true, null, 'x'], '😀': 0, '￿': 0 })).toBe('{"a":[true,null,"x"],"b":1,"￿":0,"😀":0}')
    // The texts `serde_json` 1.0.151 writes for these doubles.
    const cases: Array<[number, string]> = [
      [1e16, '1e+16'],
      [9.1e15, '9100000000000000.0'],
      [18014398509481984, '1.8014398509481984e+16'],
      [1e21, '1e+21'],
      [1.5e300, '1.5e+300'],
      [1e-7, '1e-7'],
      [0.000001, '1e-6'],
      [0.00001, '0.00001'],
      [1.5e-10, '1.5e-10'],
      [123456.789, '123456.789'],
      [-1e16, '-1e+16'],
      [5e-324, '5e-324'],
      [1.7976931348623157e308, '1.7976931348623157e+308'],
      [0.1 + 0.2, '0.30000000000000004'],
      [1e20, '1e+20'],
      [123e18, '1.23e+20'],
      [1.25e-5, '0.0000125'],
      [12.5, '12.5'],
      [-0, '0'],
      [2 ** 53, '9007199254740992'],
      [-(2 ** 53), '-9007199254740992'],
    ]
    for (const [value, text] of cases) expect(formatNumber(value), String(value)).toBe(text)
  })
})

describe('mark descriptions', () => {
  it('describe a mark value as a member is described (M4c, M31)', () => {
    const schema = (marks: object) => ({ kdm: 1, kit: 'kit.t', schemaVersion: 1, root: 'A', types: { A: { fields: { body: { kind: 'text', marks } } } } })
    const described = parseSchema(
      schema({
        size: { expand: 'after', unit: 'pt', minimum: 1, description: 'The size.' },
        strike: { expand: 'after', values: ['none', 'single', 'double'], default: 'none' },
        color: { expand: 'after', type: 'kdm.Color' },
        bold: { expand: 'after' },
      }),
    )
    expect(undescribed(described)).toEqual(['A.body mark bold'])
    const marks = described.types.A?.fields.body?.marks ?? {}
    expect(marks.size).toEqual({ expand: 'after', unit: 'pt', minimum: 1, description: 'The size.' })
    expect(marks.strike).toEqual({ expand: 'after', values: ['none', 'single', 'double'], default: 'none' })
    expect(marks.bold).toEqual({ expand: 'after' })
    for (const bad of [
      { size: { expand: 'after', unit: 'emu' } },
      { strike: { expand: 'after', values: ['none', ''] } },
      { size: { expand: 'after', unit: 'pt', optional: true } },
      { size: { unit: 'pt' } },
      { size: { expand: 'after', colour: 'red' } },
      { size: { expand: 'after', minimum: 2, maximum: 1 } },
    ]) {
      expect(() => parseSchema(schema(bad)), JSON.stringify(bad)).toThrow(KdmError)
    }
  })
})

describe('the description language', () => {
  const schema = (member: object) => ({ kdm: 1, kit: 'kit.t', schemaVersion: 1, root: 'A', types: { A: { fields: { v: { kind: 'json', members: { m: member } } } } } })
  it('reads kinds, constants, forms, nested members, items, tuples, alternatives and variants (M31)', () => {
    const member = {
      kind: 'object',
      tag: 'kind',
      members: { width: { unit: 'pt', optional: true }, '*': { kind: 'any' } },
      variants: { '*': {}, dash: { members: { pattern: { items: { kind: 'number', nullable: true } } } }, pair: { members: { at: { tuple: [{ const: 'x' }, { format: 'char' }] } } } },
    }
    const parsed = parseSchema(schema(member))
    expect(parsed.types.A?.fields.v?.members?.m).toEqual(member)
    expect(undescribed(parsed)).toEqual([])
    expect(() => checkValue(parsed, 'A', 'v', { m: { kind: 'dash', pattern: [1, null] } })).not.toThrow()
    expect(isSharedTypeName('office.Chart.Series')).toBe(true)
    expect(isSharedTypeName('office.Chart.series')).toBe(false)
    expect(() => parseSchema(schema({ type: 'office.Chart.Series' }))).not.toThrow()
  })
  it('refuses descriptions that contradict themselves, as kition-kdm does', () => {
    for (const bad of [
      { kind: 'string', members: { a: {} } },
      { items: {}, tuple: [{}] },
      { tag: 'kind' },
      { oneOf: [{ kind: 'string' }] },
      { oneOf: [{ kind: 'string' }, { values: ['a'] }] },
      { kind: 'text' },
      { format: 'email' },
      { members: { a: { type: 'office.Nope' } } },
      { variants: { a: { unit: 'emu' } } },
    ]) {
      expect(() => parseSchema(schema(bad)), JSON.stringify(bad)).toThrow(KdmError)
    }
  })
})

describe('whole values, prefixes, entry types and definitions (M31)', () => {
  const schema = (fields: object, definitions: object = {}) => ({ kdm: 1, kit: 'kit.t', schemaVersion: 1, root: 'A', types: { A: { fields } }, definitions })
  it('reads them as kition-kdm does, and undescribed no longer lists such fields', () => {
    const parsed = parseSchema(
      schema(
        {
          fonts: { kind: 'json', items: { members: { name: { kind: 'string' }, font: { type: 'kdm.AssetRef' } } }, description: 'The embedded fonts.' },
          parts: { kind: 'json', items: { type: 'KeptPart' } },
          background: { kind: 'json', tag: 'kind', variants: { fill: { members: { fill: { type: 'office.Fill' } } }, ref: { members: { idx: { kind: 'integer' } } } } },
          word: { kind: 'json', values: ['a', 'b'] },
          tree: { kind: 'json', type: 'Group' },
          ink: { kind: 'map', prefixes: { 'stroke:': { members: { n: { kind: 'integer' }, stroke: { type: 'office.InkStroke' } } } } },
          chart: { kind: 'map', entriesType: 'office.Chart' },
          raw: { kind: 'json', description: 'Anything.' },
        },
        {
          KeptPart: { members: { path: { kind: 'string' }, bytes: { type: 'kdm.AssetRef' } } },
          Group: { members: { name: { kind: 'string' }, children: { items: { type: 'Group' }, optional: true } } },
          'kit.t.Mark': { kind: 'boolean' },
        },
      ),
    )
    expect(undescribed(parsed)).toEqual(['A.raw'])
    expect(Object.keys(parsed.definitions ?? {})).toEqual(['Group', 'KeptPart', 'kit.t.Mark'])
    expect(parsed.types.A?.fields.background?.tag).toBe('kind')
    expect(parsed.types.A?.fields.chart?.entriesType).toBe('office.Chart')
    expect(parsed.types.A?.fields.fonts?.description).toBe('The embedded fonts.')
    expect(() => checkValue(parsed, 'A', 'word', 'c')).not.toThrow()
    expect(() => parseSchema(schema({ v: { kind: 'json', valueKind: 'array', items: {} } }))).not.toThrow()
  })
  it('refuses what kition-kdm refuses', () => {
    for (const [fields, definitions] of [
      [{ x: { kind: 'json', type: 'Nope' } }, {}],
      [{ x: { kind: 'string', items: {} } }, {}],
      [{ x: { kind: 'map', tag: 'kind', variants: { a: {} } } }, {}],
      [{ x: { kind: 'json', entriesType: 'office.Chart' } }, {}],
      [{ x: { kind: 'map', entriesType: 'office.Nope' } }, {}],
      [{ x: { kind: 'text', prefixes: { a: {} } } }, {}],
      [{ x: { kind: 'map', prefixes: { '': {} } } }, {}],
      [{ x: { kind: 'map', prefixes: { 'a:': { minimum: 0 } } } }, {}],
      [{ x: { kind: 'json', items: {}, tuple: [{}] } }, {}],
      [{ x: { kind: 'json', valueKind: 'array', members: { a: {} } } }, {}],
      [{ x: { kind: 'string', values: ['a'] } }, {}],
      [{ x: { kind: 'json' } }, { 'office.Mine': {} }],
      [{ x: { kind: 'json' } }, { 'Other.Mine': {} }],
      [{ x: { kind: 'json' } }, { A: {} }],
      [{ x: { kind: 'json' } }, { B: { type: 'Nope' } }],
    ] as const) {
      expect(() => parseSchema(schema(fields, definitions)), JSON.stringify([fields, definitions])).toThrow(KdmError)
    }
  })
})

describe('domain units, scalar units, empty words, hex and dates (M29, M31)', () => {
  const schema = (fields: object, units: object = {}, definitions: object = {}) => ({ kdm: 1, kit: 'kit.t', schemaVersion: 1, root: 'A', types: { A: { fields } }, units, definitions })
  it('reads them as kition-kdm does, and write checks are unchanged', () => {
    const parsed = parseSchema(
      schema(
        {
          start: { kind: 'integer', unit: 'pulse' },
          turn: { kind: 'number', unit: 'deg', description: 'The rotation, clockwise.' },
          at: { kind: 'json', type: 'Vector', unit: 'm' },
          fingerprint: { kind: 'json', format: 'hex', minLength: 8, maxLength: 8 },
          part: { kind: 'json', members: { from: { values: ['package', 'presentation', ''] }, digest: { format: 'hex', minLength: 16, maxLength: 16 }, made: { format: 'date' }, pos: { type: 'Vector', unit: 'du' } } },
          word: { kind: 'json', values: ['a', ''] },
          side: { kind: 'enum', values: ['', 'b'] },
        },
        { pulse: { description: 'a pulse of the machine' }, du: {} },
        { Vector: { items: { kind: 'number' } } },
      ),
    )
    expect(parsed.units).toEqual({ pulse: { description: 'a pulse of the machine' }, du: {} })
    expect(parsed.types.A?.fields.turn).toEqual({ kind: 'number', unit: 'deg', description: 'The rotation, clockwise.' })
    expect(parsed.types.A?.fields.at).toEqual({ kind: 'json', type: 'Vector', unit: 'm' })
    expect(parsed.types.A?.fields.fingerprint).toEqual({ kind: 'json', format: 'hex', minLength: 8, maxLength: 8 })
    expect(parsed.types.A?.fields.part?.members?.from?.values).toEqual(['package', 'presentation', ''])
    expect(undescribed(parsed)).toEqual([])
    expect(impliedKind({ type: 'Vector', unit: 'm' })).toBeUndefined()
    expect(impliedKind({ unit: 'm' })).toBe('number')
    expect(impliedKind({ format: 'hex', maxLength: 4 })).toBe('string')
    expect(() => checkValue(parsed, 'A', 'at', 'anything')).not.toThrow()
    expect(() => checkValue(parsed, 'A', 'fingerprint', 'xyz')).not.toThrow()
    expect(() => parseSchema(schema({ m: { kind: 'text', marks: { m: { expand: 'after', unit: 'pulse' } } } }, { pulse: {} }))).not.toThrow()
  })
  it('refuses what kition-kdm refuses', () => {
    for (const [fields, units] of [
      [{ x: { kind: 'number', unit: 'pulse' } }, {}],
      [{ x: { kind: 'json', members: { a: { unit: 'pulse' } } } }, { pulses: {} }],
      [{ x: { kind: 'string', unit: 'pt' } }, {}],
      [{ x: { kind: 'map', unit: 'pt' } }, {}],
      [{ x: { kind: 'json', unit: 'pt', members: { a: {} } } }, {}],
      [{ x: { kind: 'number' } }, { pt: {} }],
      [{ x: { kind: 'number' } }, { tick: {} }],
      [{ x: { kind: 'number' } }, { '1/s': {} }],
      [{ x: { kind: 'number' } }, { pulse: { size: 1 } }],
      [{ x: { kind: 'json', members: { a: { minLength: 3, maxLength: 2 } } } }, {}],
      [{ x: { kind: 'json', members: { a: { kind: 'number', maxLength: 2 } } } }, {}],
      [{ x: { kind: 'json', members: { a: { format: 'hex', members: { b: {} } } } } }, {}],
      [{ x: { kind: 'json', members: { a: { format: 'uuid' } } } }, {}],
      [{ x: { kind: 'string', minLength: 1 } }, {}],
      [{ x: { kind: 'text', marks: { m: { expand: 'after', values: ['a', ''] } } } }, {}],
    ] as const) {
      expect(() => parseSchema(schema(fields, units)), JSON.stringify([fields, units])).toThrow(KdmError)
    }
  })
})
