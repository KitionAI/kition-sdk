import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MUSIC_SHARED_TYPES, TIMED_SHARED_TYPES, asSeconds, beatsFromQuarters, diagnosticsOut, holdsTime, objectsOut, opInTicks, paramsInTicks, quartersFromBeats, secondsFromTicks, secondsOut, ticksFromSeconds, timedFields, typesSet } from './agentTimes'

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

  it('reads the unit of a list as that of its numbers', () => {
    const schema = {
      type: 'object',
      properties: {
        beats: { type: 'array', unit: 'tick', items: { type: 'number' } },
        ranges: { type: 'array', unit: 'tick', items: { type: 'array', items: { type: 'integer' } } },
        size: { type: 'array', unit: 'px', items: { type: 'integer' } },
      },
    }
    expect([holdsTime(schema), holdsTime(schema.properties.size)]).toEqual([true, false])
    const seconds = { beats: [0.5, 1], ranges: [[0, 2]], size: [640, 360] }
    const ticks = { beats: [SECOND / 2, SECOND], ranges: [[0, 2 * SECOND]], size: [640, 360] }
    expect(paramsInTicks(schema, seconds)).toEqual(ticks)
    expect(secondsOut(schema, ticks)).toEqual(seconds)
    expect(() => paramsInTicks(schema, { beats: ['1'] })).toThrow('`params.beats[0]` is a time')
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

  it('reads and writes positions in music as kition_kdm::beat does (fixtures/beats.json)', () => {
    const { read, refused } = JSON.parse(readFileSync(join(__dirname, '../../../crates/kition-kdm/tests/fixtures/beats.json'), 'utf8')) as { read: [number, number, number][]; refused: unknown[] }
    for (const [quarters, units, back] of read) {
      expect(beatsFromQuarters(quarters, 't'), String(quarters)).toBe(units)
      expect(quartersFromBeats(units), String(units)).toBe(back)
    }
    for (const value of refused) expect(() => beatsFromQuarters(value, 'params.start'), JSON.stringify(value)).toThrow('`params.start` is a position in music')
    for (let units = -500; units < 21_000; units += 1) expect(beatsFromQuarters(quartersFromBeats(units), 't')).toBe(units)
  })

  it('converts positions in music beside times, each by its own clock', () => {
    const schema = {
      type: 'object',
      properties: {
        notes: { type: 'array', items: { type: 'object', properties: { start: { type: 'integer', unit: 'beat' }, pitch: { type: 'integer' } } } },
        length: { 'x-khp-type': 'kdm.Beat' },
        duration: { type: 'integer', unit: 'tick' },
        map: { 'x-khp-type': 'kdm.MusicMap' },
      },
    }
    const agent = { notes: [{ start: 0.3333, pitch: 60 }], length: 4, duration: 1.5, map: { tempos: [{ start: 0, bpm: 120 }, { start: 16, bpm: 90 }], sections: [{ name: 'A', start: 0, duration: 16 }] } }
    const stored = { notes: [{ start: 3360, pitch: 60 }], length: 40_320, duration: 381_024_000_000, map: { tempos: [{ start: 0, bpm: 120 }, { start: 161_280, bpm: 90 }], sections: [{ name: 'A', start: 0, duration: 161_280 }] } }
    expect(paramsInTicks(schema, agent)).toEqual(stored)
    expect(secondsOut(schema, stored)).toEqual(agent)
  })

  it('knows the shared music types as schemas/shared-types.json describes them', () => {
    const shared = JSON.parse(readFileSync(join(__dirname, '../../../schemas/shared-types.json'), 'utf8')).types as Record<string, unknown>
    const beats = (value: unknown, at = ''): string[] => {
      if (value === null || typeof value !== 'object') return []
      const node = value as Record<string, unknown>
      return node.type === 'kdm.Beat' || node.unit === 'beat' ? [at] : Object.entries(node).flatMap(([key, inner]) => beats(inner, `${at}/${key}`))
    }
    const musical = Object.keys(shared).filter((name) => beats(shared[name]).length > 0)
    expect(musical.sort()).toEqual(Object.keys(MUSIC_SHARED_TYPES).sort())
    for (const name of musical) expect(beats(MUSIC_SHARED_TYPES[name]).sort(), name).toEqual(beats(shared[name]).sort())
  })

  it('shows a command schema in seconds and quarter notes, as the agent tools show it', () => {
    const shown = asSeconds({ type: 'object', properties: {
      time: { type: 'integer', unit: 'tick', minimum: -9_007_199_254_740_992, description: 'Where.' },
      beats: { type: 'array', unit: 'tick', items: { type: 'integer' } },
      start: { 'x-khp-type': 'kdm.Beat' },
      size: { type: 'array', unit: 'px', items: { type: 'integer' } },
    } }) as { properties: Record<string, unknown> }
    expect(shown.properties.time).toEqual({ type: 'number', unit: 's', description: "Where. In seconds, on the composition's or sequence's time (a JSON number, `1.5`)." })
    expect(shown.properties.beats).toMatchObject({ type: 'array', items: { type: 'number', unit: 's' } })
    expect(shown.properties.beats).not.toHaveProperty('unit')
    expect(shown.properties.start).toMatchObject({ type: 'number', unit: 'quarter' })
    expect(shown.properties.size).toEqual({ type: 'array', unit: 'px', items: { type: 'integer' } })
    expect(asSeconds(null)).toBeNull()
  })

  it("converts the object model's operations and objects by its description", () => {
    const fields = timedFields({
      types: {
        Clip: { fields: { start: { kind: 'integer', unit: 'tick' }, range: { kind: 'json', type: 'kdm.TimeRange' }, props: { kind: 'json', type: 'ClipProps' }, name: { kind: 'string' } } },
        Track: { fields: { name: { kind: 'string' } } },
      },
      definitions: { ClipProps: { members: { name: { kind: 'string' }, frameHold: { type: 'kdm.Tick', optional: true } } } },
    })
    expect([...fields.keys()]).toEqual(['Clip'])
    expect([...fields.get('Clip')!.keys()]).toEqual(['start', 'range', 'props'])
    const schema = (command: string) => (command === 'clip.trim' ? { type: 'object', properties: { duration: { type: 'integer', unit: 'tick' } } } : null)
    const ticks = (op: Record<string, unknown>) => opInTicks(op, fields, schema)
    expect(ticks({ op: 'create', type: 'Clip', fields: { start: 1.5, name: 'A', range: { start: 0, duration: 2 }, props: { frameHold: 0.25 } } }))
      .toEqual({ op: 'create', type: 'Clip', fields: { start: 1.5 * SECOND, name: 'A', range: { start: 0, duration: 2 * SECOND }, props: { frameHold: SECOND / 4 } } })
    expect(ticks({ op: 'set', target: 'clip:1', field: 'start', value: 2 })).toEqual({ op: 'set', target: 'clip:1', field: 'start', value: 2 * SECOND })
    expect(ticks({ op: 'command', id: 'clip.trim', params: { duration: 3 } })).toEqual({ op: 'command', id: 'clip.trim', params: { duration: 3 * SECOND } })
    for (const same of [{ op: 'set', target: 'clip:1', field: 'name', value: '2' }, { op: 'create', type: 'Track', fields: { name: '1' } }, { op: 'delete', target: 'clip:1' }, { op: 'command', id: 'clip.cut' }]) expect(ticks(same)).toEqual(same)
    expect(() => ticks({ op: 'set', target: 'clip:1', field: 'start', value: '2' })).toThrow('`start` is a time')
    expect(objectsOut([{ id: 'clip:1', type: 'Clip', fields: { start: 1.5 * SECOND, name: 'A', props: { frameHold: SECOND } } }, { id: 'track:1', type: 'Track', fields: { name: 'V1' } }], fields))
      .toEqual([{ id: 'clip:1', type: 'Clip', fields: { start: 1.5, name: 'A', props: { frameHold: 1 } } }, { id: 'track:1', type: 'Track', fields: { name: 'V1' } }])
  })

  it('converts a set through a path and an entry of a map', () => {
    const fields = timedFields({
      types: {
        Clip: { fields: { range: { kind: 'json', type: 'kdm.TimeRange' }, cues: { kind: 'map', entries: { '*': { kind: 'integer', unit: 'tick' } } }, scale: { kind: 'json', members: { x: { kind: 'number' } } } } },
        Sequence: { fields: { clips: { kind: 'list', of: 'Clip' }, main: { kind: 'ref', of: 'Clip' }, scale: { kind: 'json' } } },
        Word: { fields: { range: { kind: 'json' } } },
      },
    })
    const value = (op: Record<string, unknown>, type?: string) => opInTicks(op, fields, () => null, type).value
    expect(value({ op: 'set', target: 'clip:1', field: 'range.duration', value: 2 }, 'Clip')).toBe(2 * SECOND)
    expect(value({ op: 'set', target: 'word:1', field: 'range.duration', value: 2 }, 'Word')).toBe(2)
    expect(value({ op: 'set', target: 'sequence:1', field: 'clips/0/range/start', value: 0.5 }, 'Sequence')).toBe(SECOND / 2)
    expect(value({ op: 'set', target: 'sequence:1', field: 'main.range.start', value: 1 }, 'Sequence')).toBe(SECOND)
    expect(value({ op: 'map.set', target: 'clip:1', field: 'cues', key: 'in.out', value: 1.5 })).toBe(1.5 * SECOND)
    expect(value({ op: 'set', target: 'clip:1', field: 'cues.end', value: 3 })).toBe(3 * SECOND)
    expect(value({ op: 'set', target: 'clip:1', field: 'cues.intro/outro', value: 3 })).toBe(3 * SECOND)
    expect(value({ op: 'set', target: 'clip:1', field: 'scale.x', value: 2 }, 'Clip')).toBe(2)
    expect(() => value({ op: 'set', target: 'gone:1', field: 'range.duration', value: 2 })).toThrow('is not known here')
  })

  it('converts a time that is one of several kinds of a value, told by its tag or by its member', () => {
    const fields = timedFields({
      types: { Node: { fields: { keys: { kind: 'json', items: { type: 'Key' } }, span: { kind: 'json', type: 'Span' }, data: { kind: 'json', type: 'Data' } } } },
      definitions: {
        Key: { members: { time: { type: 'kdm.Tick' }, value: { type: 'PropValue' } } },
        PropValue: { tag: 'kind', variants: { scalar: { members: { value: { kind: 'number' } } }, time: { members: { value: { type: 'kdm.Tick' } } } } },
        Span: { tag: 'kind', variants: { workArea: {}, custom: { members: { start: { type: 'kdm.Tick' }, end: { type: 'kdm.Tick' } } } } },
        Data: { members: { common: { kind: 'string' } }, variants: { range: { members: { range: { type: 'kdm.TimeRange' } } }, '*': { members: { length: { type: 'kdm.Tick' } } } } },
      },
    })
    const agent = {
      keys: [{ time: 0, value: { kind: 'time', value: 1.5 } }, { time: 2, value: { kind: 'scalar', value: 1.5 } }],
      span: { kind: 'custom', start: 1, end: 2 },
      data: { common: 'A', range: { start: 1, duration: 0.5 } },
    }
    const stored = {
      keys: [{ time: 0, value: { kind: 'time', value: SECOND * 1.5 } }, { time: 2 * SECOND, value: { kind: 'scalar', value: 1.5 } }],
      span: { kind: 'custom', start: SECOND, end: 2 * SECOND },
      data: { common: 'A', range: { start: SECOND, duration: SECOND / 2 } },
    }
    expect(objectsOut([{ type: 'Node', fields: stored }], fields)[0].fields).toEqual(agent)
    expect(opInTicks({ op: 'create', type: 'Node', fields: agent }, fields, () => null).fields).toEqual(stored)
    expect(objectsOut([{ type: 'Node', fields: { span: { kind: 'workArea' }, data: { length: SECOND } } }], fields)[0].fields).toEqual({ span: { kind: 'workArea' }, data: { length: 1 } })
  })

  it('converts a set by the type of the object it writes to, where types differ in what a field of that name holds', async () => {
    const start = { kind: 'integer', unit: 'tick' }
    const fields = timedFields({ types: { Clip: { fields: { start, end: { ...start, description: 'Out.' } } }, Marker: { fields: { end: start } }, Paragraph: { fields: { start: { kind: 'integer' } } } } })
    expect([...fields.alike]).toEqual(['end'])
    const set = (target: string, field = 'start') => ({ op: 'set', target, field, value: 2 })
    const ops = [set('clip:1'), set('paragraph:1'), { op: 'create', type: 'Paragraph', ref: '$made', fields: { start: 2 } }, set('$made'), { op: 'create', type: 'Clip', id: 'clip:9' }, set('clip:9'), set('none'), set('none', 'end'), set('none', 'name')]
    const asked: string[] = []
    const types = await typesSet(ops, fields, async (target) => {
      asked.push(target)
      return { 'clip:1': 'Clip', 'paragraph:1': 'Paragraph' }[target]
    })
    expect(asked, 'only where the field does not say it, and no operation before made the object').toEqual(['clip:1', 'paragraph:1', 'none'])
    const ticks = (index: number) => opInTicks(ops[index], fields, () => null, types[index])
    expect([0, 1, 3, 5, 7, 8].map((index) => ticks(index).value)).toEqual([2 * SECOND, 2, 2, 2 * SECOND, 2 * SECOND, 2])
    expect(ticks(2)).toEqual(ops[2])
    expect(() => ticks(6)).toThrow('the type of `none` is not known')
  })
})
