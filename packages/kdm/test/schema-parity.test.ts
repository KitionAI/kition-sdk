/// <reference types="node" />
/**
 * The TypeScript and Rust schema parsers give one verdict (SDK round 7): every case of
 * `crates/kition-kdm/tests/fixtures/schema-parity.json`, and every kit's committed schema checked
 * out beside kition-sdk, is judged here as `crates/kition-kdm/tests/schema_parity.rs` judges it.
 * A kit editor parses its schema with this parser when its module loads.
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { KdmError, parseSchema, SHARED_TYPES, UNITS } from '../src/index'

interface Case {
  name: string
  schema: { types?: Record<string, unknown>; definitions?: Record<string, unknown> }
  verdict: 'ok' | 'refused'
  message?: string
}

const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../../../crates/kition-kdm/tests/fixtures/schema-parity.json', import.meta.url)), 'utf8')) as {
  sharedTypes: string[]
  units: string[]
  base: Record<string, unknown> & { types: Record<string, unknown> }
  cases: Case[]
}

/** `base` with the case's `types` entries replaced and its `definitions` added, as the Rust test builds it. */
const caseSchema = (one: Case) => ({
  ...structuredClone(fixture.base),
  types: { ...structuredClone(fixture.base.types), ...structuredClone(one.schema.types ?? {}) },
  ...(one.schema.definitions !== undefined ? { definitions: structuredClone(one.schema.definitions) } : {}),
})

/** The verdict of the TypeScript parser: ok, or the refusal after `schema: `. */
function verdict(schema: unknown): { verdict: 'ok' } | { verdict: 'refused'; message: string } {
  try {
    parseSchema(schema as object)
    return { verdict: 'ok' }
  } catch (error) {
    if (!(error instanceof KdmError) || error.reason !== 'schema') throw error
    return { verdict: 'refused', message: error.message.replace(/^schema: /, '') }
  }
}

const KITS = ['board', 'cad', 'design', 'doc', 'film', 'html', 'layout', 'motion', 'note', 'pdf', 'photo', 'scene', 'sheet', 'slide', 'table', 'vector']

/** The committed schema of a kit checked out beside kition-sdk, where the kit keeps one (as the Rust test finds it). */
function kitSchema(kit: string): string | undefined {
  const repo = fileURLToPath(new URL(`../../../../kition-${kit}/`, import.meta.url))
  return [`${repo}crates/kdm/kdm-model/model/schema.json`, `${repo}crates/kition-${kit}-kit/model/schema.json`, `${repo}model/schema.json`].find((path) => existsSync(path))
}

describe('the schema parsers agree', () => {
  it('on the shared types and units', () => {
    expect([...SHARED_TYPES]).toEqual(fixture.sharedTypes)
    expect([...UNITS]).toEqual(fixture.units)
  })

  it('on every case of the parity fixture', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(30)
    for (const one of fixture.cases) {
      const got = verdict(caseSchema(one))
      expect(got.verdict, one.name).toBe(one.verdict)
      if (got.verdict === 'refused' && one.message !== undefined) expect(got.message, one.name).toBe(one.message)
    }
  })

  it('on every kit schema beside the SDK: each parses, as the Rust parser parses it', () => {
    for (const kit of KITS) {
      const path = kitSchema(kit)
      if (path === undefined) continue
      expect(verdict(JSON.parse(readFileSync(path, 'utf8'))), `kit ${kit} (${path})`).toEqual({ verdict: 'ok' })
    }
  })
})
