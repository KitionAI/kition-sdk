#!/usr/bin/env node
// Writes a kit's writing-format reference (kit-requirements W1, `docs/writing-format.md`) from its
// built engine's agent catalogue and the examples in its `agent/guide.md`: the run syntax, every
// command an agent is offered with the parameters it may give, the value lists (themes, layouts and
// every other enum), the stated defaults, and the examples. `agent/guide.md` (AX12) stays the short
// guide a model reads first.
//
// The catalogue is the agent's, never the editor's: the engine's `agentCommands()` (its agent face,
// as its headless executable lists commands to Kition's agent) when it has one, else `commands()`;
// either way less what Kition's tools close to an agent: the commands and parameters `kit.json`
// `agent.editorOnly` keeps for a person (an exact key, a family `<namespace>.*`, a parameter
// `<command>#<parameter>`) and those Kition closes in every kit (`AGENT_CLOSED`) unless the kit opens
// one with `false`. A command or parameter only the editor runs is not the agent's writing format.
//
//   node tools/writing-format.mjs <kit repo> <engine dir> <module> <class> [--check]
//
// <engine dir> holds <module>.js and <module>_bg.wasm (a kit package's `engine/`, which names its
// version in the package's kit.json one level up). --check writes nothing and exits 1 when the file
// differs from what the engine would give.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const code = (value) => `\`${value}\``

/**
 * The commands and parameters Kition closes to agents in every kit (`kition_kit::schema::AGENT_CLOSED`):
 * the reads its tools already do, a comment's author, name and time, the undo scope. A kit opens one
 * for its agents with `false` in `agent.editorOnly`, but for a comment's author and name
 * ({@link staysClosed}).
 */
export const AGENT_CLOSED = ['file.inspect', 'file.render', 'file.export', 'comment.add#author', 'comment.add#created', 'comment.add#name', 'comment.reply#author', 'comment.reply#created', 'comment.reply#name', 'comment.edit#author', 'comment.resolve#author', 'comment.resolve#name', 'comment.move#author', 'comment.delete#author', 'comment.mark#author', 'comment.mark#name', 'comment.setReviewState#author', 'comment.setReviewState#name', 'edit.undo#scope', 'edit.redo#scope']

/** Who a comment is by: closed to agents whatever a kit's manifest says (`kition_kit::schema::stays_closed`). */
export const staysClosed = (key) => AGENT_CLOSED.includes(key) && /^comment\.[^#]+#(author|name)$/.test(key)

/** `agent.editorOnly` with Kition's closures added (the kit's own key wins), as `[key, closed]` pairs. */
function closures(manifest) {
  const declared = manifest.agent?.editorOnly ?? {}
  const entries = Object.entries(declared).map(([key, instead]) => [key, instead !== false || staysClosed(key)])
  for (const key of AGENT_CLOSED) if (!Object.hasOwn(declared, key)) entries.push([key, true])
  return entries
}

/** The `<namespace>` of a family key `<namespace>.*`, or null (`kition_kit::schema::family_namespace`). */
const familyOf = (key) => (key.endsWith('.*') && key.length > 2 && !/[#*]/.test(key.slice(0, -2)) ? key.slice(0, -2) : null)

/** Whether `id` is closed to an agent: its exact key, else the longest family that begins it (`editor_only_text`). */
function closedCommand(entries, id) {
  const exact = entries.find(([key]) => key === id)
  if (exact) return exact[1]
  let found = null
  for (const [key, closed] of entries) {
    const namespace = familyOf(key)
    if (namespace && closed && id.startsWith(`${namespace}.`) && id.length > namespace.length + 1 && (!found || namespace.length > found.length)) found = namespace
  }
  return found !== null
}

/**
 * The agent's catalogue of `commands` under `manifest`: the commands `agent.editorOnly` (and
 * Kition, in every kit) keeps for a person left out, and the parameters it keeps for a person
 * (`<command>#<parameter>`) left out of the others' schemas.
 */
export function agentCatalogue(commands, manifest) {
  const entries = closures(manifest)
  return commands
    .filter((command) => !closedCommand(entries, command.id))
    .map((command) => {
      const kept = entries.filter(([key, closed]) => closed && key.startsWith(`${command.id}#`) && key !== `${command.id}#*`).map(([key]) => key.slice(command.id.length + 1))
      if (!kept.length || !command.schema) return command
      return { ...command, schema: Object.fromEntries(Object.entries(command.schema).filter(([name]) => !kept.includes(name))) }
    })
}
const article = (name) => (/^([AEIOU]|HTML)/.test(name) ? 'an' : 'a')

/** The guide's `## Example …` sections, as `{ title, body }`. */
export function guideExamples(guide) {
  const examples = []
  let current = null
  for (const line of guide.split('\n')) {
    const heading = /^##\s+(.*)$/.exec(line)
    if (heading) {
      if (current) examples.push(current)
      current = /^example\b/i.test(heading[1]) ? { title: heading[1].trim(), body: [] } : null
    } else if (current) current.body.push(line)
  }
  if (current) examples.push(current)
  return examples.map(({ title, body }) => ({ title, body: body.join('\n').trim() }))
}

function typeOf(node) {
  if (node.type === 'array' && node.items?.type) return `${node.items.type}[]`
  if (node.type) return node.type
  if (Array.isArray(node.oneOf)) return node.oneOf.map((option) => option.type ?? 'object').join(' or ')
  return 'value'
}

/** Ticks in a second (`kition_kdm::tick::TICKS_PER_SECOND`). */
const TICKS_PER_SECOND = 254_016_000_000n

/** Beat units in a quarter note (`kition_kdm::beat::BEATS_PER_QUARTER`). */
const BEATS_PER_QUARTER = 10_080n

const isOne = (unit, type) => (node) => node?.unit === unit || node?.['x-khp-type'] === type || node?.type === type

/** Whether a parameter is one time (`unit: tick`, `x-khp-type: kdm.Tick`): an agent writes it in seconds. */
export const isTime = isOne('tick', 'kdm.Tick')

/** Whether a parameter is one position or length in music (`unit: beat`, `kdm.Beat`): an agent writes it in quarter notes. */
export const isBeat = isOne('beat', 'kdm.Beat')

/** Whether a parameter is, or holds inside it, a value of one of these kinds. */
const holds = (is, types) => {
  const within = (node) => {
    if (!node || typeof node !== 'object') return false
    if (is(node) || types.includes(node['x-khp-type'])) return true
    return Object.entries(node).some(([key, inner]) => key !== 'description' && within(inner))
  }
  return within
}
/** Whether a parameter holds times inside it (`kdm.TimeRange`, `kdm.Keys`, a member marked as a time). */
const holdsTime = holds(isTime, ['kdm.TimeRange', 'kdm.Keys'])
/** Whether a parameter holds positions in music inside it (`kdm.MusicMap`, a member marked as one). */
const holdsBeat = holds(isBeat, ['kdm.MusicMap'])

/** The seconds an agent reads for `ticks`: the shortest decimal (at most 12 places) that is the same tick, as kition_kdm::tick writes it. */
export const secondsOfTicks = (ticks) => shortestDecimal(ticks, TICKS_PER_SECOND, 12)

/** The quarter notes an agent reads for beat units, as kition_kdm::beat writes them (at most 5 places). */
export const quartersOfBeats = (units) => shortestDecimal(units, BEATS_PER_QUARTER, 5)

/** The shortest decimal (at most `most` places) that is the same number of units, at `perOne` units to 1. */
function shortestDecimal(value, perOne, most) {
  if (!Number.isSafeInteger(value)) return value
  const t = BigInt(value)
  const nearest = (number) => {
    const [, sign, whole, fraction = ''] = /^(-?)(\d+)(?:\.(\d+))?$/.exec(number) ?? []
    const twice = (2n * BigInt(`${whole}${fraction}`) * perOne) / 10n ** BigInt(fraction.length)
    const magnitude = (twice + 1n) / 2n
    return sign === '-' ? -magnitude : magnitude
  }
  for (let places = 0; places <= most; places += 1) {
    const scaled = t * 10n ** BigInt(places)
    let units = scaled / perOne
    const remainder = scaled % perOne
    if (2n * (remainder < 0n ? -remainder : remainder) >= perOne) units += scaled < 0n ? -1n : 1n
    const negative = units < 0n
    const digits = (negative ? -units : units).toString().padStart(places + 1, '0')
    const whole = places ? digits.slice(0, -places) : digits
    const fraction = places ? digits.slice(-places).replace(/0+$/, '') : ''
    const text = `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`
    if (nearest(text) === t) return Number(text)
  }
  return Number(t) / Number(perOne)
}

/**
 * A command's parameters as `[name, node]`, each with the time marks its JSON Schema
 * (`paramsSchema`) gives it (`unit`, `x-khp-type`) where the catalogue's own entry has none.
 */
function paramsOf(command) {
  const properties = command.paramsSchema?.properties ?? {}
  return Object.entries(command.schema ?? {})
    .filter(([, node]) => node)
    .map(([name, node]) => {
      const full = properties[name] ?? {}
      const marks = Object.fromEntries(['unit', 'x-khp-type'].filter((key) => full[key] !== undefined && node[key] === undefined).map((key) => [key, full[key]]))
      return [name, { ...node, ...marks }]
    })
}

/** A parameter's default as the agent writes it. */
const agentDefault = (node) => (isTime(node) ? secondsOfTicks(node.default) : isBeat(node) ? quartersOfBeats(node.default) : node.default)

function describeParam(name, node) {
  // A time is written as the agent writes it: a number of seconds, or of quarter notes in music
  // (Kition converts it to ticks or beat units).
  if (isTime(node) || isBeat(node)) {
    const parts = [`${code(name)} number, ${isTime(node) ? 'seconds' : 'quarter notes'}`]
    if (node.required) parts.push('required')
    if ('default' in node) parts.push(`default ${code(JSON.stringify(agentDefault(node)))}`)
    if (node.description) parts.push(node.description.replace(/\s+/g, ' ').trim())
    return parts.join(', ')
  }
  const parts = [`${code(name)} ${typeOf(node)}`]
  if (holdsTime(node)) parts.push('its times in seconds')
  if (holdsBeat(node)) parts.push('its positions in quarter notes')
  if (node.required) parts.push('required')
  if ('default' in node) parts.push(`default ${code(JSON.stringify(node.default))}`)
  if (Array.isArray(node.enum)) parts.push(`one of ${node.enum.map((value) => code(value)).join(' | ')}`)
  if (node.description) parts.push(node.description.replace(/\s+/g, ' ').trim())
  return parts.join(', ')
}

const cell = (text) => String(text).replaceAll('|', '\\|')

/** The reference as Markdown. */
export function writingFormat({ manifest, commands, guide = '', engineVersion }) {
  const prefix = manifest.agent?.prefix ?? manifest.id.replace(/^kit\./, '')
  const usesTicks = commands.some((command) => paramsOf(command).some(([, node]) => holdsTime(node)))
  const usesBeats = commands.some((command) => paramsOf(command).some(([, node]) => holdsBeat(node)))
  const lines = [
    `# ${manifest.name} writing format`,
    '',
    `<!-- Generated by kition-sdk tools/writing-format.mjs from the agent catalogue of the ${manifest.name} engine ${engineVersion} (agentCommands, less kit.json agent.editorOnly) and agent/guide.md. Regenerate it; do not edit it by hand. -->`,
    '',
    `What a model or a script writes to make or change ${article(manifest.name)} ${manifest.name} document: the run syntax, every`,
    `command an agent is offered and its parameters, the value lists and the defaults the engine states,`,
    `and worked examples. It is made from the agent's command catalogue of the ${manifest.name} engine ${engineVersion}`,
    "(its agent face, less the commands and parameters `kit.json` `agent.editorOnly` keeps for a person's",
    "editor): what Kition's agent tools offer, not the editor's own commands. Read",
    '[`agent/guide.md`](../agent/guide.md) first: it says how to address things, the workflow, and the',
    'pitfalls.',
    '',
    '## Syntax',
    '',
    `Changes are steps of ${code(`${prefix}_run`)}; each step is one command with its parameters as JSON:`,
    '',
    '```json',
    `${prefix}_run { "path": "<file>", "steps": [{ "command": "<command id>", "params": { … } }] }`,
    '```',
    '',
    'Each step is one undoable command: an undo takes back the last command, not the whole run. A run',
    `with a step that fails is taken back whole. ${code(`${prefix}_commands`)} finds commands by words; the`,
    'lists below are the whole catalogue. A parameter marked required must be given; a parameter left out',
    "takes the engine's default (listed where the engine states one). Commands marked (reads) answer",
    'without changing the document.',
    ...(usesTicks ? ['For parameters marked seconds, enter a number such as `1.5`. Kition converts it to ticks.'] : []),
    ...(usesBeats ? ['For parameters marked quarter notes, enter a number such as `1.5`, and a third as `0.3333`. Kition converts it to beat units.'] : []),
    '',
  ]

  const enums = new Map()
  const defaults = []
  for (const command of commands) {
    for (const [name, node] of paramsOf(command)) {
      if (!node) continue
      if (Array.isArray(node.enum)) {
        const key = `${name}\u0000${JSON.stringify(node.enum)}`
        const entry = enums.get(key) ?? { name, values: node.enum, commands: [] }
        entry.commands.push(command.id)
        enums.set(key, entry)
      }
      if ('default' in node) defaults.push({ command: command.id, name, value: agentDefault(node) })
    }
  }

  lines.push('## Value lists', '')
  if (enums.size) {
    lines.push('Themes, layouts and every other parameter that takes one of a fixed list of values.', '')
    lines.push('| Parameter | Values | Commands |', '|---|---|---|')
    const sorted = [...enums.values()].sort((a, b) => a.name.localeCompare(b.name) || a.commands[0].localeCompare(b.commands[0]))
    for (const entry of sorted) {
      lines.push(`| ${code(entry.name)} | ${cell(entry.values.map((value) => code(value)).join(', '))} | ${entry.commands.map((id) => code(id)).join(', ')} |`)
    }
  } else lines.push('No command takes a fixed list of values.')
  lines.push('')

  lines.push('## Defaults', '')
  if (defaults.length) {
    lines.push('Defaults the engine states in its schemas (other defaults are named in the parameter descriptions).', '')
    lines.push('| Command | Parameter | Default |', '|---|---|---|')
    for (const entry of defaults) lines.push(`| ${code(entry.command)} | ${code(entry.name)} | ${cell(code(JSON.stringify(entry.value)))} |`)
  } else lines.push('No schema states a default; the parameter descriptions name the defaults that exist.')
  lines.push('')

  lines.push('## Commands', '', `${commands.length} commands, by menu.`, '')
  const menus = new Map()
  for (const command of commands) {
    const key = command.menu?.length ? command.menu.join(' > ') : '(no menu)'
    menus.set(key, [...(menus.get(key) ?? []), command])
  }
  for (const [menu, list] of menus) {
    lines.push(`### ${menu}`, '')
    for (const command of list) {
      const params = paramsOf(command)
      // file.properties defaults to a read in some catalogues. Only an agent offered
      // the set parameter can change settings through that command.
      const withSet = command.id === 'file.properties' && params.some(([name]) => name === 'set')
      const kind = withSet ? 'reads, writes with `set`' : command.mutates === false ? 'reads' : 'writes'
      const description = (command.description ?? command.title ?? '').replace(/\s+/g, ' ').trim()
      lines.push(`- ${code(command.id)} (${kind}): ${description}${params.length ? '' : ' No parameters.'}`)
      for (const [name, node] of params) lines.push(`  - ${describeParam(name, node)}`)
    }
    lines.push('')
  }

  lines.push('## Examples', '')
  const examples = guideExamples(guide)
  if (examples.length) {
    lines.push('From [`agent/guide.md`](../agent/guide.md).', '')
    for (const example of examples) lines.push(`### ${example.title}`, '', example.body, '')
  } else lines.push('`agent/guide.md` has no examples yet.', '')
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`
}

async function main(argv) {
  const [repo, engineDir, module, cls, flag] = argv
  if (!repo || !engineDir || !module || !cls) {
    console.error('usage: writing-format.mjs <kit repo> <engine dir> <module> <class> [--check]')
    return 2
  }
  const manifest = JSON.parse(readFileSync(path.join(repo, 'kit.json'), 'utf8'))
  const packageManifest = path.join(engineDir, '..', 'kit.json')
  const engineVersion = existsSync(packageManifest) ? JSON.parse(readFileSync(packageManifest, 'utf8')).version : 'build'
  const guidePath = path.join(repo, 'agent', 'guide.md')
  const guide = existsSync(guidePath) ? readFileSync(guidePath, 'utf8') : ''
  const sdk = await import(pathToFileURL(path.resolve(engineDir, `${module}.js`)).href)
  sdk.initSync({ module: readFileSync(path.resolve(engineDir, `${module}_bg.wasm`)) })
  const doc = sdk[cls].create('Untitled', 612, 792)
  // The agent's catalogue (the engine's agent face when it has one), never the editor's.
  const listed = JSON.parse(typeof doc.agentCommands === 'function' ? doc.agentCommands() : doc.commands())
  const text = writingFormat({ manifest, commands: agentCatalogue(listed, manifest), guide, engineVersion })
  const out = path.join(repo, 'docs', 'writing-format.md')
  if (flag === '--check') {
    const same = existsSync(out) && readFileSync(out, 'utf8') === text
    if (!same) console.error(`${out} differs from the engine's agent catalogue; run tools/writing-format.mjs`)
    return same ? 0 : 1
  }
  writeFileSync(out, text)
  console.log(`wrote ${out} (${text.length} bytes)`)
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
