import { describe, expect, it } from 'vitest'
import { agentCatalogue, guideExamples, quartersOfBeats, secondsOfTicks, writingFormat } from './writing-format.mjs'

const manifest = { id: 'kit.demo', name: 'Demo', version: '1.2.3', agent: { prefix: 'demo' } }
const commands = [
  {
    id: 'page.rotate',
    title: 'Rotate pages',
    description: 'Rotates pages by a multiple of 90 degrees.',
    menu: ['Pages'],
    schema: {
      degrees: { type: 'integer', required: true },
      subset: { type: 'string', enum: ['all', 'even', 'odd'], default: 'all' },
    },
    mutates: true,
  },
  { id: 'page.list', title: 'List pages', description: 'Answers the pages.', menu: ['Pages'], schema: {}, mutates: false },
  {
    id: 'theme.apply',
    title: 'Apply theme',
    description: 'Applies a theme.',
    menu: [],
    schema: { theme: { type: 'string', enum: ['light', 'dark'] }, subset: { type: 'string', enum: ['all', 'even', 'odd'] } },
    mutates: true,
  },
]
const guide = [
  '# Demo kit: a guide for models',
  '',
  '## Workflow',
  '',
  'Inspect first.',
  '',
  '## Example 1: rotate a page',
  '',
  '```json',
  'demo_run { "path": "a.demo", "steps": [{ "command": "page.rotate", "params": { "degrees": 90 } }] }',
  '```',
  '',
  '## Pitfalls',
  '',
  'None.',
  '',
].join('\n')

describe('writingFormat', () => {
  const text = writingFormat({ manifest, commands, guide, engineVersion: '1.2.0' })

  it('names the kit, the engine version it was made from, and the run syntax with the prefix', () => {
    expect(text).toMatch(/^# Demo writing format\n/)
    expect(text).toContain('engine 1.2.0')
    expect(text).toContain('`demo_run`')
    expect(text).toContain('"steps": [{ "command": "<command id>", "params": { … } }]')
  })

  it('says that an undo takes back one command, not a run (crates/kition-kits/tests/headless_runs.rs)', () => {
    expect(text).toContain('Each step is one undoable command: an undo takes back the last command, not the whole run.')
    expect(text).not.toContain('A run is one step')
  })

  it('lists every command under its menu, with required parameters, defaults and value lists', () => {
    expect(text).toContain('### Pages')
    expect(text).toContain('- `page.rotate` (writes): Rotates pages by a multiple of 90 degrees.')
    expect(text).toContain('`degrees` integer, required')
    expect(text).toContain('`subset` string, default `"all"`, one of `all` | `even` | `odd`')
    expect(text).toContain('- `page.list` (reads): Answers the pages. No parameters.')
    expect(text).toContain('### (no menu)')
    expect(text).toContain('3 commands')
  })

  it('collects each value list once, with the commands that take it', () => {
    expect(text).toContain('| `subset` | `all`, `even`, `odd` | `page.rotate`, `theme.apply` |')
    expect(text).toContain('| `theme` | `light`, `dark` | `theme.apply` |')
  })

  it('keeps the units of a preview clock that advances in milliseconds', () => {
    const preview = { id: 'preview.advance', schema: { duration: { type: 'integer', description: 'Milliseconds to advance' } }, mutates: false }
    const reference = writingFormat({ manifest, commands: [preview] })
    expect(reference).toContain('Milliseconds to advance')
    expect(reference).not.toMatch(/seconds\b.*ticks|every time and duration/i)
  })

  it('distinguishes a conditional settings write from read-only file properties', () => {
    const properties = { id: 'file.properties', mutates: false, schema: {} }
    const reference = (command) => writingFormat({ manifest, commands: [command] })
    expect(reference(properties)).toContain('`file.properties` (reads)')
    for (const mutates of [false, true]) {
      const writable = { ...properties, mutates, schema: { set: { type: 'object' } } }
      expect(reference(writable)).toContain('`file.properties` (reads, writes with `set`)')
    }
  })

  it('lists the parameters that state a default', () => {
    expect(text).toContain('| `page.rotate` | `subset` | `"all"` |')
  })

  it("copies the guide's examples and nothing else from it", () => {
    expect(text).toContain('### Example 1: rotate a page')
    expect(text).toContain('"degrees": 90')
    expect(text).not.toContain('Inspect first.')
    expect(text).not.toContain('## Pitfalls')
  })
})

describe('guideExamples', () => {
  it('answers an empty list for a guide without examples', () => {
    expect(guideExamples('# Guide\n\n## Workflow\n\nText.\n')).toEqual([])
  })
})

describe('agentCatalogue', () => {
  const editor = [
    { id: 'cell.set', title: 'Set cell', menu: ['Edit'], schema: { cell: { type: 'string' }, input: { type: 'string' } }, mutates: true },
    { id: 'range.setValues', title: 'Set values', menu: ['Edit'], schema: { range: { type: 'string' }, values: { type: 'array' }, select: { type: 'boolean' } }, mutates: true },
    { id: 'ink.pen', title: 'Pen', menu: ['Draw'], schema: {}, mutates: false },
    { id: 'ink.state', title: 'Ink state', menu: ['Draw'], schema: {}, mutates: false },
    { id: 'inkwell.list', title: 'Inkwells', menu: ['Draw'], schema: {}, mutates: false },
    { id: 'file.inspect', title: 'Inspect', menu: [], schema: {}, mutates: false },
    { id: 'file.export', title: 'Export', menu: [], schema: {}, mutates: false },
    { id: 'comment.add', title: 'Comment', menu: [], schema: { body: { type: 'string' }, author: { type: 'string' }, created: { type: 'string' } }, mutates: true },
  ]
  const manifest = {
    id: 'kit.demo',
    name: 'Demo',
    agent: {
      prefix: 'demo',
      editorOnly: { 'cell.set': 'range.setValues {range, values}', 'ink.*': 'nothing: ink is drawn by hand', 'range.setValues#select': 'select.set', 'range.setValues#*': 'range.setValues {range, values}', 'file.export': false },
    },
  }
  const listed = agentCatalogue(editor, manifest)

  it("leaves out the commands kit.json agent.editorOnly keeps for a person's editor, by exact key and by family", () => {
    expect(listed.map((command) => command.id)).toEqual(['range.setValues', 'inkwell.list', 'file.export', 'comment.add'])
  })

  it('leaves out the parameters it keeps for a person, and the ones Kition closes in every kit', () => {
    expect(Object.keys(listed[0].schema)).toEqual(['range', 'values'])
    expect(Object.keys(listed.find((command) => command.id === 'comment.add').schema)).toEqual(['body'])
  })

  it("closes Kition's reads in every kit unless the kit opens one with false", () => {
    expect(listed.some((command) => command.id === 'file.inspect')).toBe(false)
    expect(listed.some((command) => command.id === 'file.export')).toBe(true)
  })

  it('leaves out who a comment is by whatever the manifest says', () => {
    const schema = { id: { type: 'string' }, author: { type: 'string' }, name: { type: 'string' }, created: { type: 'string' } }
    const commands = ['comment.add', 'comment.resolve', 'comment.setReviewState'].map((id) => ({ id, title: id, menu: [], schema, mutates: true }))
    const open = Object.fromEntries(commands.flatMap(({ id }) => ['author', 'name'].map((param) => [`${id}#${param}`, false])))
    const opened = agentCatalogue(commands, { agent: { editorOnly: { ...open, 'comment.add#created': false } } })
    expect(opened.map((command) => Object.keys(command.schema))).toEqual([['id', 'created'], ['id', 'created'], ['id', 'created']])
  })

  it("is what the writing format documents, and its header says it is the agent's catalogue", () => {
    const text = writingFormat({ manifest, commands: listed, engineVersion: '1.0.0' })
    expect(text).not.toContain('`cell.set`')
    expect(text).not.toContain('`ink.pen`')
    expect(text).not.toContain('`select`')
    expect(text).toContain('`range.setValues` (writes)')
    expect(text).toContain("agent's command catalogue of the Demo engine 1.0.0")
    expect(text).toContain('agent.editorOnly')
  })
})

describe('times in the writing format', () => {
  const SECOND = 254_016_000_000
  const commands = [
    {
      id: 'marker.add',
      title: 'Add marker',
      description: 'Adds a marker.',
      menu: ['Marker'],
      schema: { start: { type: 'integer', required: true, unit: 'tick' }, length: { type: 'integer', default: SECOND / 2 }, range: { type: 'object' }, name: { type: 'string' } },
      paramsSchema: { type: 'object', properties: { length: { type: 'integer', unit: 'tick' }, range: { type: 'object', 'x-khp-type': 'kdm.TimeRange' } } },
      mutates: true,
    },
  ]
  const text = writingFormat({ manifest: { id: 'kit.demo', name: 'Demo', agent: { prefix: 'demo' } }, commands, engineVersion: '1.0.0' })

  it('writes a `unit: tick` parameter as the agent writes it: a number of seconds, its default in seconds', () => {
    expect(text).toContain('For parameters marked seconds')
    expect(text).toContain('`start` number, seconds, required')
    expect(text).toContain('`length` number, seconds, default `0.5`')
    expect(text).toContain('| `marker.add` | `length` | `0.5` |')
    expect(text).not.toContain(String(SECOND / 2))
  })

  it('says where a parameter holds times inside it, and leaves the others as they are', () => {
    expect(text).toContain('`range` object, its times in seconds')
    expect(text).toContain('`name` string')
    expect(secondsOfTicks(8_475_667_200)).toBe(0.033366666667)
    expect(secondsOfTicks(-2 * SECOND)).toBe(-2)
  })

  it('writes positions in music in quarter notes, beside times in seconds', () => {
    const command = {
      id: 'note.add',
      schema: {
        start: { type: 'integer', unit: 'beat', required: true },
        length: { type: 'integer', 'x-khp-type': 'kdm.Beat', default: 3360 },
        map: { type: 'object', 'x-khp-type': 'kdm.MusicMap' },
      },
    }
    const text = writingFormat({ manifest, commands: [command] })
    expect(text).toContain('`start` number, quarter notes, required')
    expect(text).toContain('`length` number, quarter notes, default `0.3333`')
    expect(text).toContain('`map` object, its positions in quarter notes')
    expect(text).toContain('| `note.add` | `length` | `0.3333` |')
    expect(text).toContain('For parameters marked quarter notes')
    expect(text).not.toContain('For parameters marked seconds')
    expect(quartersOfBeats(15_120)).toBe(1.5)
  })
})
