/// <reference types="node" />
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const GENERATOR = fileURLToPath(new URL('../scripts/generate-kit.mjs', import.meta.url))
const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

/** The type the generator writes for a parameter `value` whose schema node is `node`. */
function typeOf(node: object): string {
  const dir = mkdtempSync(join(tmpdir(), 'kition-sdk-generate-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'engine'))
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  const catalogue = JSON.stringify([{ id: 'thing.set', title: 'Set', mutates: true, schema: { value: node } }])
  writeFileSync(join(dir, 'engine', 'engine.js'), `export default async () => undefined\nexport class Doc { static create() { return new Doc() } commands() { return ${JSON.stringify(catalogue)} } }\n`)
  writeFileSync(join(dir, 'schema.json'), JSON.stringify({ kdm: 1, kit: 'kit.sample', schemaVersion: 1, root: 'Sample', types: { Sample: { fields: {} } } }))
  const module = execFileSync(process.execPath, [GENERATOR, '--schema', join(dir, 'schema.json'), '--package', dir, '--name', 'Sample'], { encoding: 'utf8' })
  const line = module.split('\n').find((text) => text.startsWith('  "thing.set":'))
  return /value\??: (.*) }$/.exec(line ?? '')?.[1] ?? `no parameter in: ${line}`
}

describe('the command parameter types a kit module declares', () => {
  it('keep every form of a oneOf, null included', () => {
    expect(typeOf({ oneOf: [{ type: 'string' }, { type: 'integer' }, { type: 'null' }] })).toBe('string | number | null')
    expect(typeOf({ type: 'array', items: { oneOf: [{ type: 'number' }, { type: 'null' }] } })).toBe('Array<number | null>')
    // Two forms of one TypeScript type are that type; a form that is any value makes the whole one.
    expect(typeOf({ oneOf: [{ type: 'number' }, { type: 'integer' }] })).toBe('number')
    expect(typeOf({ oneOf: [{ type: 'number' }, { type: 'json' }] })).toBe('Json')
    expect(typeOf({ type: 'null' })).toBe('null')
  })

  it('type a file parameter as the name it takes', () => {
    expect(typeOf({ type: 'file', access: 'read', accept: ['png'] })).toBe('string')
    expect(typeOf({ type: 'array', items: { type: 'file', access: 'read' } })).toBe('Array<string>')
  })

  it('keep a constant, and an object its other members and required ones', () => {
    expect(typeOf({ type: 'object', properties: { kind: { type: 'string', const: 'move', required: true } }, additionalProperties: false })).toBe('{ kind: "move" }')
    expect(typeOf({ type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' } }, required: ['value'], additionalProperties: false })).toBe('{ value: string; label?: string }')
    expect(typeOf({ type: 'object', properties: { x: { type: 'number' } }, additionalProperties: true })).toBe('{ x?: number; [key: string]: unknown }')
    expect(typeOf({ type: 'object', additionalProperties: { type: 'number' } })).toBe('{ [key: string]: number }')
    // Members shared by every form stay with each of them.
    expect(typeOf({ type: 'object', properties: { x: { type: 'number' } }, additionalProperties: true, oneOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }] })).toBe('{ x?: number; [key: string]: unknown } | null')
  })

  it('keep what a nested member says of itself', () => {
    expect(typeOf({ type: 'object', properties: { x: { type: 'number', description: 'From the left, in points.' } }, additionalProperties: false })).toBe('{ /** From the left, in points. */ x?: number }')
  })
})
