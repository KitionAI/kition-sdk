import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TIMED_SHARED_TYPES, diagnosticsOut, holdsTime, paramsInTicks, secondsFromTicks, secondsOut, ticksFromSeconds } from './agentTimes'

const SECOND = 254_016_000_000

describe('times at the open editor’s agent boundary (as kition-kits tools::time)', () => {
  it('reads seconds as the nearest tick, as kition_kdm::tick reads them', () => {
    expect(ticksFromSeconds(1.5, 't')).toBe(381_024_000_000)
    expect(ticksFromSeconds(-1.5, 't')).toBe(-381_024_000_000)
    expect(ticksFromSeconds(0, 't')).toBe(0)
    expect(ticksFromSeconds(1e-3, 't')).toBe(254_016_000)
    expect(ticksFromSeconds(20, 't')).toBe(5_080_320_000_000)
    expect(ticksFromSeconds(0.00000000000196837, 't')).toBe(0)
    expect(ticksFromSeconds(0.00000000000196838, 't')).toBe(1)
    expect(ticksFromSeconds(0.0000000078125, 't')).toBe(1985)
    expect(ticksFromSeconds(-0.0000000078125, 't')).toBe(-1985)
    expect(ticksFromSeconds(35000, 't')).toBe(35000 * SECOND)
    expect(() => ticksFromSeconds('2', 'params.start')).toThrow('`params.start` is a time: a time is a JSON number of seconds')
    expect(() => ticksFromSeconds({ seconds: 2 }, 'params.start')).toThrow('`params.start` is a time')
    expect(() => ticksFromSeconds(1e6, 'params.start')).toThrow('at most')
  })

  it('writes ticks as the shortest seconds that read back as the same tick', () => {
    expect(secondsFromTicks(381_024_000_000)).toBe(1.5)
    expect(secondsFromTicks(-2 * SECOND)).toBe(-2)
    expect(secondsFromTicks(8_475_667_200)).toBe(0.033366666667)
    expect(secondsFromTicks(1)).toBe(0.000000000004)
    for (const ticks of [0, 1, 1985, 8_475_667_200, 123_456_789_012_345, -987_654_321]) expect(ticksFromSeconds(secondsFromTicks(ticks), 't')).toBe(ticks)
    expect(secondsFromTicks('x')).toBe('x')
  })

  it('converts the times a command schema marks (unit tick, kdm.Tick, kdm.TimeRange, kdm.Keys), and nothing else', () => {
    const schema = {
      type: 'object',
      properties: {
        start: { type: 'integer', unit: 'tick' },
        name: { type: 'string' },
        range: { type: 'object', 'x-khp-type': 'kdm.TimeRange' },
        keys: { type: 'array', 'x-khp-type': 'kdm.Keys' },
        at: { 'x-khp-type': 'kdm.Tick' },
      },
    }
    expect(holdsTime(schema)).toBe(true)
    expect(holdsTime({ type: 'object', properties: { name: { type: 'string' } } })).toBe(false)
    expect(paramsInTicks(schema, { start: 2, name: 'a', range: { start: 1, duration: 0.5 }, keys: [{ time: 1, value: 3 }], at: '$marker' })).toEqual({
      start: 2 * SECOND,
      name: 'a',
      range: { start: SECOND, duration: SECOND / 2 },
      keys: [{ time: SECOND, value: 3 }],
      at: '$marker',
    })
    expect(() => paramsInTicks(schema, { start: '2' })).toThrow('`params.start` is a time')
    expect(secondsOut({ type: 'object', properties: { playhead: { unit: 'tick' }, layers: { type: 'array' } } }, { playhead: 3 * SECOND, layers: [1] })).toEqual({ playhead: 3, layers: [1] })
  })

  it('writes a diagnostic’s time and its fix’s parameters in seconds', () => {
    const fix = { type: 'object', properties: { start: { unit: 'tick' } } }
    expect(diagnosticsOut([{ code: 'gap', severity: 'warning', target: { id: 'clip:1', time: 2 * SECOND }, fix: { command: 'clip.move', params: { start: SECOND } } }], (command) => (command === 'clip.move' ? fix : null))).toEqual([
      { code: 'gap', severity: 'warning', target: { id: 'clip:1', time: 2 }, fix: { command: 'clip.move', params: { start: 1 } } },
    ])
  })

  it('reads a comment anchor\'s time from seconds and leaves its other members', () => {
    const schema = { type: 'object', properties: { anchor: { 'x-khp-type': 'kdm.CommentAnchor' } } }
    expect(paramsInTicks(schema, { anchor: { page: 'c1', point: { x: 1.5, y: 2 }, time: 1.5 } })).toEqual({ anchor: { page: 'c1', point: { x: 1.5, y: 2 }, time: 381024000000 } })
  })

  it('knows the shared time types as schemas/shared-types.json describes them', () => {
    const shared = JSON.parse(readFileSync(join(__dirname, '../../../schemas/shared-types.json'), 'utf8')).types as Record<string, { unit?: string; members?: Record<string, { type?: string }>; items?: { members?: Record<string, { type?: string }> } }>
    expect(shared['kdm.Tick'].unit).toBe(TIMED_SHARED_TYPES['kdm.Tick'].unit)
    expect(Object.keys(shared['kdm.TimeRange'].members ?? {}).sort()).toEqual(Object.keys(TIMED_SHARED_TYPES['kdm.TimeRange'].members as object).sort())
    expect(shared['kdm.TimeRange'].members?.start.type).toBe('kdm.Tick')
    expect(shared['kdm.Keys'].items?.members?.time.type).toBe('kdm.Tick')
    expect(shared['kdm.CommentAnchor'].members?.time.type).toBe('kdm.Tick')
    // Every shared type that holds a time is one this module converts.
    const timed = Object.entries(shared).filter(([, def]) => JSON.stringify(def).includes('"kdm.Tick"') || def.unit === 'tick').map(([name]) => name)
    expect(timed.sort()).toEqual(Object.keys(TIMED_SHARED_TYPES).sort())
  })
})
