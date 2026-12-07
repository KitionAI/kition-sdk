#!/usr/bin/env node
// One reference page per kit (what it stores and the commands that change it) and one page that sets
// the 16 kits side by side against the unified vocabulary, so that an agent can learn a kit from one
// file and a reviewer can check that the kits use one name, unit and value spelling per concept.
// It reads what `tools/vocabulary.mjs` reads (each kit's `model/schema.json`, the shared types and the
// freshest command catalogues), with that tool's loaders and findings, and writes Markdown only:
//
//   <out>/<kit>.md      header (kit, schema version, sources with commits and dates), storage (every
//                       object type and the kit's own value shapes, one row per field or member),
//                       commands (by namespace, one row per command and per parameter, the stored
//                       field a parameter sets when the names match) and the kit's vocabulary findings
//   <out>/concepts.md   per concept of the vocabulary, the spelling and unit each kit uses in storage,
//                       parameters and read outputs; the units each kit uses; abbreviated enum values
//   <out>/README.md     what the files are, how to make them again, the data's dates and the limits
//
//   node tools/kit-reference.mjs --out <dir> [--root <workspace>] [--sdk <kition-sdk checkout>]
//        [--kits a,b] [--catalogue <dir> [--id-map <dir>] [--catalogue-date <date>]]
//
// On a machine whose `git` is not the system one, set GIT (`GIT=/usr/bin/git`). It writes no date of
// its own, so the same inputs give the same pages.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { typeLink } from './format-page.mjs'
import {
  KITS, aliasVerdict, analyze, buildModel, camel, describedValues, distinctKey, loadConcepts, unitCategory,
} from './vocabulary.mjs'

const SDK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/** The day the kits' stored values were normalized (KitModel M28/M29, vocabulary); older command data predates it. */
export const NORMALIZED = '2026-12-05'
const SHARED_DOC = 'https://github.com/KitionAI/kition-sdk/blob/main/docs/platform/shared-types.md'
const VOCABULARY = 'the unified vocabulary'

// ---------------------------------------------------------------------------------------------------
// Small text helpers

/** A table cell: no pipes or line breaks. */
export const cell = (text) => String(text ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim()
const code = (s) => `\`${s}\``
const day = (date) => (date ? date.slice(0, 10) : 'unknown')
const short = (commit) => (commit ? commit.slice(0, 7) : 'none')

/** The first sentence of a description, at most `max` characters. */
export function firstSentence(text, max = 140) {
  if (!text) return ''
  const flat = String(text).replace(/\s+/g, ' ').trim()
  const m = /^(.+?[.!?])(?=\s+[A-Z(`"]|$)/.exec(flat)
  const one = m ? m[1] : flat
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one
}

/** A list of words as code, at most `limit` shown. */
function wordList(values, limit = 14) {
  const shown = values.slice(0, limit).map((v) => code(v === '' ? '""' : typeof v === 'string' ? v : JSON.stringify(v)))
  return values.length > limit ? `${shown.join(' ')} +${values.length - limit}` : shown.join(' ')
}

const isShared = (name) => /^(office|kdm)\./.test(name ?? '')
/** The anchor of a heading `Type \`Name\`` / `Definition \`Name\`` on a kit page. */
const typeAnchor = (name) => `type-${name.toLowerCase().replace(/[^a-z0-9_-]/g, '')}`
const defAnchor = (name) => `definition-${name.toLowerCase().replace(/[^a-z0-9_-]/g, '')}`

// ---------------------------------------------------------------------------------------------------
// Storage: one row per field, member, item shape, variant and mark

/** A link maker for one schema: its object types and definitions on this page, shared types on the SDK page. */
function linker(schema, used = new Set()) {
  const defs = schema.definitions ?? {}
  const types = schema.types ?? {}
  const link = (name) => {
    if (!name) return ''
    if (Object.hasOwn(types, name)) return `[${code(name)}](#${typeAnchor(name)})`
    if (Object.hasOwn(defs, name)) return `[${code(name)}](#${defAnchor(name)})`
    // A shared type is a reference link, its target written once at the end of the section.
    if (isShared(name)) { used.add(name); return `[${code(name)}][${name}]` }
    return code(name)
  }
  link.used = used
  return link
}

/** The reference-link targets of the shared types a section named. */
const sharedTargets = (used) => [...used].sort().map((name) => `[${name}]: ${typeLink(name, SHARED_DOC).replace(/^\[[^\]]*\]\((.*)\)$/, '$1')}`)

/** The value of one schema node in a few words: its type, the type it names, or its shape. */
export function storedValue(node, link) {
  if (!node || typeof node !== 'object') return ''
  const kind = node.kind
  const parts = []
  if (['list', 'ref', 'tree'].includes(kind) && node.of) parts.push(`${kind === 'ref' ? '→ ' : `${kind} of `}${link(node.of)}`)
  else if (kind === 'map' && (node.type || node.of)) parts.push(`map of ${link(node.type ?? node.of)}`)
  else if (kind === 'blob') parts.push(link('kdm.AssetRef'))
  else if (kind === 'text') parts.push(node.marks && Object.keys(node.marks).length ? 'rich text' : 'plain text')
  else if (node.type) parts.push(link(node.type))
  else if (node.display?.kind === 'time' || node.perSecond) parts.push('time')
  else if (node.values) parts.push('enum')
  else if (node.const !== undefined) parts.push(code(JSON.stringify(node.const)))
  else if (node.variants && Object.keys(node.variants).length) parts.push(node.tag ? `tagged by ${code(node.tag)}` : 'one of variants')
  else if (node.items) parts.push(`array of ${storedValue(node.items, link) || 'any'}`)
  else if (Array.isArray(node.tuple)) parts.push(`[${node.tuple.map((t) => storedValue(t, link) || 'any').join(', ')}]`)
  else if (Array.isArray(node.oneOf)) parts.push(node.oneOf.map((t) => storedValue(t, link) || 'any').join(' or '))
  else if (node.members && Object.keys(node.members).length) parts.push(Object.keys(node.members).length === 1 && node.members['*'] ? `map of ${storedValue(node.members['*'], link) || 'any'}` : 'object')
  else if (node.entries || node.prefixes || node.entriesType) parts.push(node.entriesType ? `entries of ${link(node.entriesType)}` : 'map')
  else if (node.valueKind) parts.push(node.valueKind)
  else if (node.format) parts.push(`string (${node.format})`)
  else if (kind && kind !== 'json') parts.push(kind)
  else if (kind === 'json') parts.push('json')
  else if (node.unit || node.minimum !== undefined || node.maximum !== undefined) parts.push('number')
  if (node.type && node.members && Object.keys(node.members).length && !['list', 'ref', 'tree'].includes(kind)) parts.push('+ members')
  return parts.join(' ')
}

/** The unit of a schema node (`tick` for a time shown in ticks). */
export function storedUnit(node) {
  if (!node || typeof node !== 'object') return ''
  if (node.display?.kind === 'time' || (node.kind === 'time' && node.perSecond)) return 'tick'
  return typeof node.unit === 'string' ? node.unit : ''
}

/** The values a node allows: its enum, constant, range, format and default. */
export function allowed(node) {
  if (!node || typeof node !== 'object') return ''
  const out = []
  if (Array.isArray(node.values)) out.push(wordList(node.values))
  if (node.minimum !== undefined || node.maximum !== undefined) out.push(`${node.minimum ?? ''}..${node.maximum ?? ''}`)
  if (node.multipleOf !== undefined) out.push(`step ${node.multipleOf}`)
  if (node.format && node.type) out.push(node.format)
  if (node.minLength !== undefined || node.maxLength !== undefined) out.push(`${node.minLength ?? 0}..${node.maxLength ?? ''} chars`)
  if (node.default !== undefined) out.push(`default ${code(JSON.stringify(node.default))}`)
  return out.join('; ')
}

const flagsOf = (node, extra = []) =>
  [...extra, (node.optional || node.default !== undefined) && 'opt', node.readOnly && 'ro', node.owns && 'owns', node.position && 'position', node.bookkeeping && 'bookkeeping'].filter(Boolean).join(' ')

/**
 * The rows of one node and of what it holds inline (members, entries, prefixes, item shapes,
 * variants, tuple items, alternatives, marks). A named type is linked, not expanded.
 */
export function storedRows(pathName, node, link, depth = 0, extraFlags = []) {
  if (!node || typeof node !== 'object') return []
  const value = storedValue(node, link)
  const rows = [{ path: pathName, kind: node.kind ?? '', value: value === node.kind ? '' : value, unit: storedUnit(node), allowed: allowed(node), flags: flagsOf(node, extraFlags), description: firstSentence(node.description) }]
  if (depth >= 5) return rows
  const sub = (p, n) => rows.push(...storedRows(p, n, link, depth + 1))
  for (const [name, n] of Object.entries(node.members ?? {})) sub(`${pathName}.${name}`, n)
  for (const [name, n] of Object.entries(node.entries ?? {})) sub(`${pathName}.${name}`, n)
  for (const [name, n] of Object.entries(node.prefixes ?? {})) sub(`${pathName}.${name}…`, n)
  const items = node.items
  if (items && typeof items === 'object' && !items.type && (items.members || items.variants || items.items || items.tuple || items.oneOf)) {
    // A plain object item says nothing its members do not: only the members are rows.
    const itemRows = storedRows(`${pathName}[]`, items, link, depth + 1)
    const plain = itemRows[0].value === 'object' && !itemRows[0].description && !itemRows[0].allowed && !itemRows[0].unit
    rows.push(...(plain ? itemRows.slice(1) : itemRows))
  }
  if (Array.isArray(node.tuple)) node.tuple.forEach((t, i) => { if (t && (t.members || t.variants || t.values || t.unit)) sub(`${pathName}[${i}]`, t) })
  if (Array.isArray(node.oneOf)) node.oneOf.forEach((t, i) => { if (t && (t.members || t.variants)) sub(`${pathName}|${i}`, t) })
  for (const [name, v] of Object.entries(node.variants ?? {})) {
    if (!v || typeof v !== 'object') continue
    const label = name === '*' ? '*' : name
    const hasMembers = Object.keys(v.members ?? {}).length > 0
    rows.push({ path: `${pathName}<${label}>`, kind: 'variant', value: storedValue(v, link) || (hasMembers ? 'object' : ''), unit: storedUnit(v), allowed: allowed(v), flags: '', description: firstSentence(v.description) })
    for (const [m, n] of Object.entries(v.members ?? {})) sub(`${pathName}<${label}>.${m}`, n)
    if (v.items && (v.items.members || v.items.variants)) for (const r of storedRows(`${pathName}<${label}>[]`, v.items, link, depth + 1)) rows.push(r)
  }
  for (const [name, mark] of Object.entries(node.marks ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const { expand, ...value } = mark ?? {}
    rows.push({ path: `${pathName}#${name}`, kind: 'mark', value: storedValue(value, link) || 'flag', unit: storedUnit(value), allowed: allowed(value), flags: expand ? `grows ${expand}` : '', description: firstSentence(value.description) })
  }
  return rows
}

const STORAGE_HEAD = ['| Field | Kind | Value | Unit | Allowed | Flags | Description |', '| --- | --- | --- | --- | --- | --- | --- |']
const storageRow = (r) => `| ${code(r.path)} | ${cell(r.kind)} | ${cell(r.value)} | ${cell(r.unit)} | ${cell(r.allowed)} | ${cell(r.flags)} | ${cell(r.description)} |`

/** Every shared type a schema names, at any depth. */
function sharedNames(schema) {
  const out = new Set()
  const walk = (n) => {
    if (Array.isArray(n)) return n.forEach(walk)
    if (!n || typeof n !== 'object') return
    for (const key of ['type', 'of', 'entriesType']) if (typeof n[key] === 'string' && isShared(n[key])) out.add(n[key])
    if (n.kind === 'blob') out.add('kdm.AssetRef')
    for (const [k, v] of Object.entries(n)) if (k !== 'default' && k !== 'sample') walk(v)
  }
  walk(schema.types)
  walk(schema.definitions)
  return [...out].sort()
}

/** The storage part of a kit page. */
export function storageSection(schema) {
  const link = linker(schema)
  const lines = ['## Storage', '']
  lines.push(`The root type is ${link(schema.root)}. One row per field, and below it one row per member (\`a.b\`), item shape (\`a[]\`), variant (\`a<v>\`) and text mark (\`a#mark\`) the schema writes inline; a named type is linked, not expanded (the kit's own at [Definitions](#definitions), the shared ones on the [shared types page](${SHARED_DOC})). Flags: \`opt\` optional (left out means empty or the default), \`ro\` read-only, \`derived\` computed, never stored. Kinds are KitModel's field kinds.`, '')
  const types = [schema.root, ...Object.keys(schema.types ?? {}).filter((t) => t !== schema.root).sort()].filter((t) => schema.types?.[t])
  for (const name of types) {
    const t = schema.types[name]
    lines.push(`### Type \`${name}\``, '')
    const notes = [t.readOnly && 'read-only (kept as read)', t.projected && 'computed by the kit, never stored', t.toolId && `tool id \`${t.toolId.prefix ?? ''}\` + \`${t.toolId.field}\``, t.label && `labelled by \`${t.label}\``].filter(Boolean)
    if (notes.length) lines.push(`${notes.join('; ')}.`, '')
    const rows = []
    for (const field of Object.keys(t.fields ?? {}).sort()) rows.push(...storedRows(field, t.fields[field], link))
    for (const field of Object.keys(t.derived ?? {}).sort()) rows.push(...storedRows(field, t.derived[field], link, 0, ['derived']))
    if (!rows.length) { lines.push('No fields.', ''); continue }
    lines.push(...STORAGE_HEAD, ...rows.map(storageRow), '')
  }
  const defs = schema.definitions ?? {}
  lines.push('### Definitions', '')
  if (!Object.keys(defs).length) lines.push('The schema defines no value shape of its own.', '')
  else {
    lines.push('The value shapes the kit defines once and names by `type`.', '')
    for (const name of Object.keys(defs).sort()) {
      lines.push(`#### Definition \`${name}\``, '')
      const rows = storedRows(name, defs[name], link)
      lines.push(...STORAGE_HEAD, ...rows.map(storageRow), '')
    }
  }
  const units = schema.units ?? {}
  if (Object.keys(units).length) {
    lines.push('### Domain units', '', '| Unit | What it is |', '| --- | --- |')
    for (const u of Object.keys(units).sort()) lines.push(`| ${code(u)} | ${cell(units[u]?.description)} |`)
    lines.push('')
  }
  const shared = sharedNames(schema)
  lines.push('### Shared types referenced', '')
  lines.push(shared.length ? shared.map((n) => link(n)).join(', ') : 'None.', '')
  lines.push(...sharedTargets(link.used), '')
  return lines
}

// ---------------------------------------------------------------------------------------------------
// Commands: one row per command and per parameter

/** The type of a JSON-schema-like node (an engine's schema or the TypeScript catalogue's) in a few words. */
export function paramType(node, depth = 0) {
  if (!node || typeof node !== 'object') return 'any'
  if (node.const !== undefined) return code(JSON.stringify(node.const))
  if (Array.isArray(node.enum)) return 'enum'
  const alts = node.anyOf ?? node.oneOf
  if (Array.isArray(alts)) return alts.map((a) => paramType(a, depth + 1)).join(' \\| ')
  const t = Array.isArray(node.type) ? node.type.filter((x) => x !== 'null').join(' \\| ') : node.type
  if (t === 'array' || node.items || node.prefixItems) {
    if (Array.isArray(node.prefixItems)) return `[${node.prefixItems.map((p) => paramType(p, depth + 1)).join(', ')}]`
    return `list of ${paramType(node.items, depth + 1)}`
  }
  if (node.properties && Object.keys(node.properties).length) {
    const names = Object.keys(node.properties)
    return depth > 1 ? 'object' : `{${names.slice(0, 8).join(', ')}${names.length > 8 ? `, +${names.length - 8}` : ''}}`
  }
  if (node.additionalProperties && typeof node.additionalProperties === 'object') return `map of ${paramType(node.additionalProperties, depth + 1)}`
  if (t === 'other' && node.ref) return code(node.ref)
  if (node.ref || node.$ref) return code(node.ref ?? node.$ref)
  return t ?? 'any'
}

/** A parameter's unit: declared (`pt`), or read from its description (`~pt`). */
function paramUnit(node, entry) {
  if (node?.unit) return String(node.unit)
  if (entry?.hints?.length) return entry.hints.map((h) => `~${h}`).join(' ')
  return ''
}

/** A parameter's values: its enum, or the `a|b|c` its description lists (`~`), and its range. */
function paramValues(node) {
  const out = []
  if (Array.isArray(node?.enum)) out.push(wordList(node.enum.filter((v) => v !== null)))
  else if (node?.description) {
    const listed = describedValues(node.description)
    if (listed) out.push(`~${listed.join('|')}`)
  }
  if (node?.minimum !== undefined || node?.maximum !== undefined) out.push(`${node.minimum ?? ''}..${node.maximum ?? ''}`)
  if (node?.default !== undefined) out.push(`default ${code(JSON.stringify(node.default))}`)
  return out.join('; ')
}

/** Whether a parameter is required: `yes`, `no`, or `?` when the source does not say. */
function required(node, fromTypeScript) {
  if (node?.required === true) return 'yes'
  if (node?.optional === true) return 'no'
  return fromTypeScript ? 'yes' : '?'
}

/** What a command's output holds, in a few words, or '' when its source does not say. */
export function answers(output) {
  if (!output || typeof output !== 'object') return ''
  const props = output.properties ? Object.keys(output.properties) : []
  if (props.length) return `{${props.slice(0, 10).join(', ')}${props.length > 10 ? `, +${props.length - 10}` : ''}}`
  if (output.items) return `list of ${paramType(output.items)}`
  if (output.type && output.type !== 'json' && output.type !== 'object') return paramType(output)
  return ''
}

/** Names too generic to say which stored field a parameter sets. */
const GENERIC = new Set(['id', 'ids', 'path', 'data', 'index', 'format', 'value', 'values', 'mode', 'target', 'count', 'name', 'kind', 'type', 'key', 'at', 'to', 'from', 'scope', 'options', 'dry', 'dryRun', 'all'])

/** For one kit: stored name -> [{path, typeName, unit}] (fields and members, not derived). */
function storedByName(model, kit) {
  const out = new Map()
  for (const part of model.parts.filter((p) => p.kit === kit && p.side === 'storage')) {
    for (const e of part.entries) {
      if (!e.name || e.where === 'derived' || e.where === 'definition') continue
      if (!out.has(e.name)) out.set(e.name, [])
      out.get(e.name).push({ path: e.path, typeName: e.typeName, unit: e.unit })
    }
  }
  return out
}

/** The stored field(s) a parameter may set, matched by name only: preferring the type the namespace names. */
export function setsField(name, namespace, stored) {
  if (!name || GENERIC.has(name)) return null
  const hits = stored.get(name)
  if (!hits?.length) return null
  const ns = namespace.toLowerCase()
  const own = hits.filter((h) => (h.typeName ?? '').toLowerCase() === ns)
  const list = own.length ? own : hits
  return { paths: [...new Set(list.map((h) => h.path))], units: [...new Set(list.map((h) => h.unit).filter(Boolean))] }
}

/** The commands part of a kit page. */
export function commandsSection(model, kit) {
  const k = model.loaded.find((x) => x.kit === kit)
  const lines = ['## Commands', '']
  if (!k || !k.commands.size) { lines.push('No command catalogue was found for this kit.', ''); return lines }
  const stored = storedByName(model, kit)
  const entriesByPath = new Map()
  for (const part of model.parts.filter((p) => p.kit === kit && p.side === 'param')) for (const e of part.entries) entriesByPath.set(e.path, e)
  const ids = [...k.commands.keys()].sort()
  const byNs = new Map()
  for (const id of ids) {
    const ns = id.includes('.') ? id.slice(0, id.indexOf('.')) : id
    if (!byNs.has(ns)) byNs.set(ns, [])
    byNs.get(ns).push(id)
  }
  const withOutput = ids.filter((id) => answers(k.commands.get(id).output)).length
  lines.push(`${ids.length} commands in ${byNs.size} namespaces; ${withOutput} say what they answer. One row per command (its description, and \`→ {…}\` the members of its answer where a catalogue declares it) and one row per parameter below it. **Unit**: declared (\`pt\`) or read from the parameter's description (\`~pt\`). **Values**: the enum, or \`~a|b\` listed in the description. **Req**: \`?\` where the source does not say. **Sets (by name)**: the stored field with the parameter's name, preferring the type the namespace names; a best-effort match by name only, not a mapping the kit declares; ✘ marks a unit that differs from the stored one.`, '')
  lines.push(`Namespaces: ${[...byNs.keys()].map((ns) => `[${ns}](#ns-${ns.toLowerCase()})`).join(' · ')}`, '')
  for (const [ns, list] of byNs) {
    lines.push(`### <a id="ns-${ns.toLowerCase()}"></a>\`${ns}\``, '')
    lines.push('| Command | Parameter | Type | Unit | Values | Req | Sets (by name) | Description |', '| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const id of list) {
      const c = k.commands.get(id)
      const fromTs = (c.paramsFrom ?? '').endsWith('.ts')
      const said = answers(c.output)
      const desc = [firstSentence(c.description, 160), said && `→ ${said}`].filter(Boolean).join(' ')
      lines.push(`| ${code(id)} |  |  |  |  |  |  | ${cell(desc)} |`)
      for (const [name, node] of Object.entries(c.params ?? {})) {
        const entry = entriesByPath.get(`${id} ${name}`)
        const unit = paramUnit(node, entry)
        const sets = setsField(name, ns, stored)
        let setsText = ''
        if (sets) {
          const shown = sets.paths.slice(0, 2).map(code).join(', ') + (sets.paths.length > 2 ? ` +${sets.paths.length - 2}` : '')
          const pu = unit.replace(/^~/, '').split(' ')[0]
          const clash = pu && sets.units.length && !sets.units.includes(pu) && sets.units.some((s) => unitCategory(s) === unitCategory(pu))
          setsText = `${shown}${sets.units.length ? ` (${sets.units.join('/')})` : ''}${clash ? ' ✘' : ''}`
        }
        lines.push(`|  | ${code(name)} | ${cell(paramType(node))} | ${cell(unit)} | ${cell(paramValues(node))} | ${required(node, fromTs)} | ${cell(setsText)} | ${cell(firstSentence(node?.description, 120))} |`)
      }
    }
    lines.push('')
  }
  return lines
}

// ---------------------------------------------------------------------------------------------------
// Vocabulary findings of one kit

const SIDE = { storage: 'storage', shared: 'shared', param: 'param', output: 'read' }

/** The findings part of a kit page: by rule, one row per distinct name or value, with how often it repeats. */
export function findingsSection(findings, kit) {
  const mine = findings.filter((f) => f.kit === kit)
  const lines = ['## Vocabulary check', '']
  if (!mine.length) { lines.push(`\`tools/vocabulary.mjs\` finds nothing in this kit against ${VOCABULARY}.`, ''); return lines }
  const groups = new Map()
  for (const f of mine) {
    const key = distinctKey(f)
    if (!groups.has(key)) groups.set(key, { first: f, count: 0, commands: new Set() })
    const g = groups.get(key)
    g.count++
    if (f.command) g.commands.add(f.command)
  }
  const byRule = new Map()
  for (const g of groups.values()) {
    if (!byRule.has(g.first.rule)) byRule.set(g.first.rule, [])
    byRule.get(g.first.rule).push(g)
  }
  const v = mine.filter((f) => f.severity === 'violation').length
  lines.push(`From \`tools/vocabulary.mjs\` (measure only): ${v} violations and ${mine.length - v} to review, ${groups.size} distinct. A name or value repeated in many commands is one row, with the count and the first commands. Rules: S storage, C commands, X read against write, W a vocabulary rule the lock does not name yet (see the vocabulary lock, section 3.2).`, '')
  for (const [rule, list] of [...byRule].sort(([a], [b]) => a.localeCompare(b))) {
    const viol = list.filter((g) => g.first.severity === 'violation').length
    lines.push(`### ${rule}${list[0].first.lockGap ? ` (${list[0].first.lockGap})` : ''}: ${viol} violation${viol === 1 ? '' : 's'}, ${list.length - viol} to review`, '')
    lines.push('| Side | Path | Check | Current → target | Severity | Note |', '| --- | --- | --- | --- | --- | --- |')
    list.sort((a, b) => (a.first.severity === b.first.severity ? 0 : a.first.severity === 'violation' ? -1 : 1) || a.first.path.localeCompare(b.first.path))
    for (const g of list) {
      const f = g.first
      const where = g.commands.size > 1 ? ` (${g.count}×; ${[...g.commands].slice(0, 3).join(', ')}${g.commands.size > 3 ? ', …' : ''})` : ''
      const arrow = `${f.current != null ? code(f.current) : '?'} → ${f.target != null ? code(f.target) : '(review)'}`
      lines.push(`| ${SIDE[f.side] ?? f.side} | ${code(f.path)}${where} | ${f.check} | ${cell(arrow)} | ${f.severity} | ${cell(firstSentence(f.note, 160))} |`)
    }
    lines.push('')
  }
  return lines
}

// ---------------------------------------------------------------------------------------------------
// Sources and their dates

/** One kit's sources: schema and command catalogues, with dates and whether they predate the normalization. */
export function kitSources(model, kit) {
  const k = model.loaded.find((x) => x.kit === kit)
  const schema = k?.schemaFile ? { file: path.relative(k.repo, k.schemaFile), commit: k.schemaGit?.commit ?? null, date: k.schemaGit?.date ?? null, modified: Boolean(k.schemaGit?.modified) } : null
  const commands = (k?.sources ?? []).map((s) => ({
    source: s.source, kind: s.kind, package: s.package ?? null, commit: s.commit ?? null, date: s.date ?? null, commands: s.commands, partial: Boolean(s.partial),
    predates: Boolean(s.date && s.date.slice(0, 10) < NORMALIZED), olderThanSchema: Boolean(s.olderThanSchema),
  }))
  const complete = commands.filter((s) => !s.partial)
  const freshestComplete = complete.map((s) => s.date).filter(Boolean).sort().pop() ?? null
  return { schema, commands, freshestComplete, allPredate: commands.length > 0 && commands.every((s) => s.predates) }
}

function headerLines(model, kit) {
  const k = model.loaded.find((x) => x.kit === kit)
  const s = kitSources(model, kit)
  const schema = k?.schema
  const lines = [`# Kit reference: ${kit}`, '']
  lines.push(`Generated by kition-sdk \`tools/kit-reference.mjs\` from the kit's schema and command catalogues; do not edit. It shows what the kit stores and the commands that change it, checked against ${VOCABULARY} (\`tools/vocabulary-concepts.json\`).`, '')
  lines.push('| | |', '| --- | --- |')
  lines.push(`| Kit id | ${schema?.kit ? code(schema.kit) : 'unknown'} |`)
  lines.push(`| Schema version | ${schema?.schemaVersion ?? 'unknown'} (KDM ${schema?.kdm ?? '?'}) |`)
  lines.push(`| Root type | ${schema?.root ? code(schema.root) : 'unknown'} |`)
  lines.push(`| Schema | ${s.schema ? `kition-${kit} ${code(s.schema.file)}, commit ${code(short(s.schema.commit))} of ${day(s.schema.date)}${s.schema.modified ? ', **with uncommitted changes** (this page shows the working tree)' : ''}` : 'not found'} |`)
  lines.push(`| Shared types | kition-sdk \`schemas/shared-types.json\`, commit ${code(short(model.sharedGit?.commit))} of ${day(model.sharedGit?.date)} |`)
  const units = model.concepts?.kitUnits?.[kit]
  if (units) lines.push(`| Units (vocabulary 3.1) | length ${units.length ?? 'none'}, font size ${units.fontSize ?? 'none'}, time ${units.time}; standard format ${units.format} |`)
  lines.push('')
  lines.push('Command sources, freshest first (a command takes its parameters and its answer from the first source that has them):', '')
  lines.push('| Source | Commit | Date | Commands | Note |', '| --- | --- | --- | --- | --- |')
  for (const c of s.commands) {
    const note = [c.package && `package ${c.package}`, c.partial ? 'part of the commands' : 'every command', c.predates && `**predates the ${NORMALIZED}/06 storage normalization**`, !c.predates && c.olderThanSchema && 'older than the schema'].filter(Boolean).join('; ')
    lines.push(`| ${cell(c.source)} | ${code(short(c.commit))} | ${day(c.date)} | ${c.commands} | ${cell(note)} |`)
  }
  if (!s.commands.length) lines.push('| none | | | | |')
  lines.push('')
  if (s.allPredate) lines.push(`> **The command data predates the ${NORMALIZED}/06 storage normalization.** Storage is current; parameter names, units and enum values below may still be the old ones where the storage changed. The kit must export its full catalogue again (see the README of this folder).`, '')
  else if (s.commands.some((c) => c.predates)) lines.push(`> Part of the command data predates the ${NORMALIZED}/06 storage normalization: only the sources without that mark are current, and they cover part of the commands.`, '')
  return lines
}

/** The whole page of one kit. */
export function kitPage(model, findings, kit) {
  const k = model.loaded.find((x) => x.kit === kit)
  const lines = headerLines(model, kit)
  lines.push('Contents: [Storage](#storage) · [Commands](#commands) · [Vocabulary check](#vocabulary-check)', '')
  if (k?.schema) lines.push(...storageSection(k.schema))
  else lines.push('## Storage', '', 'No `model/schema.json` was found.', '')
  lines.push(...commandsSection(model, kit))
  lines.push(...findingsSection(findings, kit))
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`
}

// ---------------------------------------------------------------------------------------------------
// Concepts across kits

const UNIT_SUFFIX = /^([a-z][A-Za-z0-9]*?)(Ms|Pt|Px|Deg|Rad|Pct|Percent|Emu|Twips?|Seconds|Secs?)$/

/** The unit a concept wants in one kit, or null. */
export function conceptUnit(concept, kitUnits) {
  if (!kitUnits) return null
  if (['frame', 'width', 'height'].includes(concept.name)) return kitUnits.length ?? null
  switch (concept.unit) {
    case 'angle': return 'deg'
    case 'ratio': return 'ratio'
    case 'fontSize': return kitUnits.fontSize ?? null
    case 'time': return kitUnits.time ?? null
    default: return null
  }
}

/** The units an entry and the numbers directly inside it declare or describe. */
function entryUnits(e, byParent) {
  const own = e.unitDeclared ? [e.unit] : (['number', 'integer', 'time', 'list', 'tuple', null].includes(e.kind) ? e.hints : [])
  if (own.length) return { units: own, declared: e.unitDeclared }
  const kids = (byParent.get(e.path) ?? []).filter((c) => ['x', 'y', 'width', 'height', 'w', 'h'].includes(c.name) && c.unit)
  if (kids.length) return { units: [...new Set(kids.map((c) => c.unit))], declared: true }
  return { units: [], declared: false }
}

/** Whether an entry with a time concept's name holds a time (not a connector's start point). */
const timeish = (e) => ['number', 'integer', 'time'].includes(e.kind) || (e.unit && unitCategory(e.unit) === 'time') || /Tick/.test(e.ref ?? '') || e.hints.some((h) => unitCategory(h) === 'time')

/**
 * Which concept an entry spells and how: `{concept, spelling, ok, review, unitIssue}` or null.
 * The vocabulary's alias verdict first, then a name with the unit in it or another case, then the name.
 */
export function classify(e, concepts, kitUnits, byParent) {
  if (!e.name || e.where === 'derived' || e.where === 'variant') return null
  let concept = null
  let ok = true
  let review = false
  const verdict = aliasVerdict(e, concepts)
  if (verdict) { concept = concepts.byName[verdict.target]; ok = false; review = verdict.severity === 'review' }
  else if (concepts.byName[e.name]) concept = concepts.byName[e.name]
  else if (e.name === 'ids') concept = concepts.byName.id
  else {
    const m = UNIT_SUFFIX.exec(e.name)
    if (m && concepts.byName[m[1]]) { concept = concepts.byName[m[1]]; ok = false }
    else if (camel(e.name) !== e.name && concepts.byName[camel(e.name)]) { concept = concepts.byName[camel(e.name)]; ok = false }
  }
  if (!concept) return null
  if (concept.unit === 'time' && ['start', 'end', 'delay'].includes(concept.name) && e.name === concept.name && !timeish(e)) return null
  const want = conceptUnit(concept, kitUnits)
  const { units, declared } = entryUnits(e, byParent)
  let unitIssue = null
  let otherUnit = false
  if (want && units.length) {
    const wantCat = unitCategory(want)
    const bad = units.filter((u) => u !== want && unitCategory(u) === wantCat)
    if (bad.length) unitIssue = `${bad.map((u) => (declared ? u : `~${u}`)).join('/')}≠${want}`
    // A unit of another quantity (a width as a ratio of the page) is not wrong by itself: to review.
    else otherUnit = units.some((u) => unitCategory(u) !== wantCat)
  }
  let valueIssue = null
  if (concept.name === 'color' && e.name === 'color' && e.side === 'storage') {
    const use = concepts.units.color.use
    if (e.ref && e.ref !== use) valueIssue = `→ ${e.ref}`
    else if (!e.ref && e.kind === 'string') valueIssue = 'string'
    else if (!e.ref && e.tuple) valueIssue = 'tuple'
  }
  return { concept: concept.name, spelling: e.name, ok: ok && !unitIssue && !valueIssue && !otherUnit, review: (review || (ok && otherUnit)) && !unitIssue && !valueIssue, unitIssue, valueIssue, units, declared, ref: e.ref }
}

/** Per concept, per kit, per side: the spellings with marks and counts. */
export function conceptMatrix(model, concepts) {
  const matrix = {} // concept -> kit -> side -> Map(key -> {mark, text, count})
  for (const kit of model.kits) {
    const kitUnits = concepts.kitUnits[kit]
    for (const part of model.parts.filter((p) => p.kit === kit && ['storage', 'param', 'output'].includes(p.side))) {
      const byParent = new Map()
      for (const e of part.entries) {
        const parent = e.path.replace(/\.[^.]*$/, '')
        if (parent === e.path) continue
        if (!byParent.has(parent)) byParent.set(parent, [])
        byParent.get(parent).push(e)
      }
      const counted = new Map() // key -> Set(command or path)
      for (const e of part.entries) {
        const c = classify(e, concepts, kitUnits, byParent)
        if (!c) continue
        const mark = c.ok ? '✔' : c.review ? '?' : '✘'
        const unitText = c.unitIssue ? ` [${c.unitIssue}]` : c.units.length ? ` [${c.units.map((u) => (c.declared ? u : `~${u}`)).join('/')}]` : ''
        const text = `${c.spelling}${c.valueIssue ? ` (${c.valueIssue})` : ''}${unitText}`
        const key = `${c.concept}|${mark}|${text}`
        const slot = ((matrix[c.concept] ??= {})[kit] ??= {})[part.side] ??= new Map()
        if (!slot.has(key)) slot.set(key, { mark, text, count: 0 })
        if (!counted.has(key)) counted.set(key, new Set())
        const unit = part.side === 'storage' ? e.path : e.command
        if (!counted.get(key).has(unit)) { counted.get(key).add(unit); slot.get(key).count++ }
      }
    }
  }
  return matrix
}

const ORDER = { '✘': 0, '?': 1, '✔': 2 }
function matrixCell(slot, max = 4) {
  if (!slot || !slot.size) return '—'
  const list = [...slot.values()].sort((a, b) => ORDER[a.mark] - ORDER[b.mark] || b.count - a.count || a.text.localeCompare(b.text))
  const shown = list.slice(0, max).map((x) => `${x.mark} ${code(x.text)} ×${x.count}`)
  return cell(shown.join(' · ') + (list.length > max ? ` · +${list.length - max}` : ''))
}

/** Units each kit declares or describes, by quantity and side. */
export function unitTable(model, concepts) {
  const out = {}
  for (const kit of model.kits) {
    const row = (out[kit] = {})
    for (const part of model.parts.filter((p) => p.kit === kit && ['storage', 'param', 'output'].includes(p.side))) {
      for (const e of part.entries) {
        const units = e.unitDeclared ? [e.unit] : (['number', 'integer', 'time', null, 'list', 'tuple'].includes(e.kind) ? e.hints : [])
        for (const u of units) {
          let cat = unitCategory(u)
          if (!cat) continue
          if (cat === 'length' && /font.?size|^textSize$/i.test(e.owner ?? '')) cat = 'fontSize'
          const key = e.unitDeclared ? u : `~${u}`
          const bucket = ((row[cat] ??= {})[part.side === 'storage' ? 'storage' : 'commands'] ??= {})
          bucket[key] = (bucket[key] ?? 0) + 1
        }
      }
    }
  }
  return out
}

function unitCell(bucket, good) {
  if (!bucket) return '—'
  return Object.entries(bucket).sort((a, b) => b[1] - a[1]).map(([u, n]) => {
    const bare = u.replace(/^~/, '')
    const mark = good === null ? '' : good(bare) ? '✔' : '✘'
    return `${mark}${code(u)} ${n}`
  }).join(' ')
}

/** The cross-kit page. */
export function conceptsPage(model, concepts, findings) {
  const lines = ['# Concepts across the kits', '']
  lines.push(`Generated by kition-sdk \`tools/kit-reference.mjs\`; do not edit. For each concept of ${VOCABULARY}'s concept table (section 4, \`tools/vocabulary-concepts.json\`), the spellings each kit uses, in storage (its \`model/schema.json\`), in command parameters and in read outputs (where a catalogue declares them).`, '')
  lines.push('A cell lists spellings, worst first: `✔` the vocabulary\'s name with the right unit, `✘` a banned alias, a unit in the name, another case, a wrong unit (`[rad≠deg]`) or a colour that is not the shared colour type, `?` an alias only in some contexts, or a unit of another quantity (a width as a ratio), to review. `[pt]` is the unit declared, `[~pt]` one read from a description. `×n` counts stored paths, or commands on the command sides. `—`: the kit does not use the concept there. Command data is older than storage in most kits: see the [README](README.md).', '')
  const matrix = conceptMatrix(model, concepts)
  lines.push('Contents: ' + concepts.concepts.map((c) => `[${c.name}](#concept-${c.name.toLowerCase()})`).join(' · ') + ' · [Units](#units) · [Enum values](#enum-values)', '')
  for (const c of concepts.concepts) {
    const banned = [...(c.banned ?? []), ...(c.review ?? []).map((r) => `${r}?`)]
    lines.push(`## <a id="concept-${c.name.toLowerCase()}"></a>${c.concept}: \`${c.name}\``, '')
    const facts = [c.value && `value ${code(c.value)}`, c.values && `values ${wordList(c.values)}`, c.unit && `unit: ${c.unit === 'angle' ? 'degrees' : c.unit === 'ratio' ? 'ratio 0–1' : c.unit === 'time' ? 'ms (film, motion: tick)' : c.unit === 'fontSize' ? "the kit's font-size unit" : c.unit}`, ['frame', 'width', 'height'].includes(c.name) && "unit: the kit's length unit", banned.length && `not: ${banned.map(code).join(', ')}`, c.context && firstSentence(c.context, 200)].filter(Boolean)
    lines.push(facts.join('; ') + '.', '')
    lines.push('| Kit | Storage | Parameters | Read outputs |', '| --- | --- | --- | --- |')
    for (const kit of model.kits) {
      const m = matrix[c.name]?.[kit] ?? {}
      lines.push(`| ${kit} | ${matrixCell(m.storage)} | ${matrixCell(m.param)} | ${matrixCell(m.output)} |`)
    }
    lines.push('')
  }
  // Units
  const units = unitTable(model, concepts)
  lines.push('## Units', '')
  lines.push(`Units each kit declares (\`pt\`) or describes (\`~pt\`), with the number of values, against ${VOCABULARY} 3.1 (length and font size by the kit's standard format) and 3.2 (degrees, ratio 0–1, integer ms; film and motion ticks). \`✘\` marks a unit other than the target. A pixel size of a picture or render is not a length (3.1) but is counted here as one, so a \`px\` in a point kit may be fine. "Commands" is parameters and read outputs together.`, '')
  lines.push('| Kit | Format | Length target | Length: storage | Length: commands | Font size target | Font size found | Angle | Ratio | Time target | Time: storage | Time: commands |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const kit of model.kits) {
    const t = concepts.kitUnits[kit] ?? {}
    const u = units[kit] ?? {}
    const len = t.length ? (x) => x === t.length : null
    const fs_ = t.fontSize ? (x) => x === t.fontSize : null
    const merge = (cat) => { const m = {}; for (const side of ['storage', 'commands']) for (const [k, n] of Object.entries(u[cat]?.[side] ?? {})) m[k] = (m[k] ?? 0) + n; return Object.keys(m).length ? m : null }
    lines.push(`| ${kit} | ${cell(t.format)} | ${t.length ?? '—'} | ${unitCell(u.length?.storage, len)} | ${unitCell(u.length?.commands, len)} | ${t.fontSize ?? '—'} | ${unitCell(merge('fontSize'), fs_)} | ${unitCell(merge('angle'), (x) => x === 'deg')} | ${unitCell(merge('ratio'), (x) => x === 'ratio')} | ${t.time} | ${unitCell(u.time?.storage, (x) => x === t.time)} | ${unitCell(u.time?.commands, (x) => x === t.time)} |`)
  }
  lines.push('')
  // Enums
  lines.push('## Enum values', '')
  lines.push(`Enum values that are not plain lower-camelCase words (${VOCABULARY} W4, section 5), from the vocabulary findings S4 (storage) and C3 (commands): abbreviations (\`ctr\` → \`center\`) and other spellings (capitals, underscores, hyphens, labels). Distinct values; violations first. A value listed only in a description is a review.`, '')
  lines.push('| Kit | Storage: abbreviated | Storage: other spelling | Commands: abbreviated | Commands: other spelling |', '| --- | --- | --- | --- | --- |')
  for (const kit of model.kits) {
    const cellFor = (rule, abbreviated) => {
      const seen = new Map()
      for (const f of findings) {
        if (f.kit !== kit || f.rule !== rule) continue
        if ((f.check === 'abbreviation') !== abbreviated) continue
        const key = `${f.current}→${f.target ?? '?'}`
        if (!seen.has(key)) seen.set(key, f.severity)
        else if (f.severity === 'violation') seen.set(key, 'violation')
      }
      if (!seen.size) return '—'
      const list = [...seen].sort((a, b) => (a[1] === b[1] ? a[0].localeCompare(b[0]) : a[1] === 'violation' ? -1 : 1))
      const shown = list.slice(0, 8).map(([k, sev]) => {
        const [from, to] = k.split('→')
        return `${sev === 'violation' ? '' : '?'}${code(to === '?' || to === from ? from : `${from}→${to}`)}`
      })
      return cell(`${seen.size}: ${shown.join(' ')}${list.length > 8 ? ' …' : ''}`)
    }
    lines.push(`| ${kit} | ${cellFor('S4', true)} | ${cellFor('S4', false)} | ${cellFor('C3', true)} | ${cellFor('C3', false)} |`)
  }
  lines.push('')
  return `${lines.join('\n').trimEnd()}\n`
}

// ---------------------------------------------------------------------------------------------------
// The folder's index

export function readmePage(model, concepts, findings, options = {}) {
  const lines = ['# Kit reference', '']
  lines.push('One reference page per kit, for an agent that has to learn a kit and for a reviewer who checks that the 16 kits stay one family: what each kit stores, the commands that change it, and where both differ from the unified vocabulary. Generated; do not edit.', '')
  lines.push('## Files', '', '| File | What it holds |', '| --- | --- |')
  lines.push('| `README.md` | This index: the files, how to make them again, the data\'s dates and the limits |')
  lines.push('| `concepts.md` | Each concept of the vocabulary\'s concept table (frame, width, rotation, fill, stroke, opacity, text, kind, fontSize, fontFamily, align, verticalAlign, duration, color, asset, …): per kit, the spellings and units in storage, parameters and read outputs, ✔ or ✘; then the units each kit uses against its targets, and the abbreviated or non-camelCase enum values per kit |')
  for (const kit of model.kits) {
    const k = model.loaded.find((x) => x.kit === kit)
    const types = Object.keys(k?.schema?.types ?? {}).length
    const defs = Object.keys(k?.schema?.definitions ?? {}).length
    const v = findings.filter((f) => f.kit === kit && f.severity === 'violation').length
    lines.push(`| [\`${kit}.md\`](${kit}.md) | ${k?.schema?.kit ? code(k.schema.kit) : kit}: ${types} object types, ${defs} definitions, ${k?.commands.size ?? 0} commands; ${v} vocabulary violations |`)
  }
  lines.push('')
  lines.push('Each kit page has a header (kit id, schema version, the schema\'s commit and date, the shared types\' commit, the command sources with their dates), **Storage** (the root type, every object type, the kit\'s own value shapes; one row per field or member with kind, value, unit, allowed values, flags and a short description; shared types linked to kition-sdk `docs/platform/shared-types.md`), **Commands** (by namespace; one row per command and per parameter with type, unit, values, whether it is required, the stored field it sets when the names match, and what the command answers where known) and **Vocabulary check** (the kit\'s findings by rule: path, current → target).', '')
  lines.push('## Make it again', '')
  lines.push('From the kition-sdk checkout (the workspace holds `kition-<kit>` beside it):', '', '```sh', 'GIT=/usr/bin/git node tools/kit-reference.mjs --out <dir>', '```', '')
  if (options.catalogues?.length) {
    lines.push('This copy also read an older engine export (`--catalogue`), for the commands\' answers that the kits\' own sources lack:', '', '```sh', `GIT=/usr/bin/git node tools/kit-reference.mjs --out <dir> ${options.catalogues.map((c) => `--catalogue ${options.relative?.(c) ?? c}`).join(' ')}${options.idMap ? ` --id-map ${options.relative?.(options.idMap) ?? options.idMap}` : ''}${options.catalogueDate ? ` --catalogue-date ${options.catalogueDate}` : ''}`, '```', '')
  }
  lines.push('`GIT` is needed only where `git` on the path is not the system one. `--kits a,b` limits the kits; `--root` and `--sdk` name another workspace or checkout. The pages hold no date of their own: the same inputs give the same files.', '')
  lines.push('## Data and dates', '')
  lines.push(`Storage is each kit's \`model/schema.json\`; shared types are kition-sdk \`schemas/shared-types.json\` (commit ${code(short(model.sharedGit?.commit))} of ${day(model.sharedGit?.date)}). Commands come from the freshest catalogue first: JSON the kit's repository holds for its engine (current, but part of the commands), then kition-sdk's generated \`packages/script/kits/<kit>.ts\` (every command, but from the published kit package, with TypeScript types: no units, no answers)${options.catalogues?.length ? ', then the export given with `--catalogue` (answers only)' : ''}. The stored values were normalized on ${NORMALIZED}/06; command data older than that may still use the old names, units and values.`, '')
  lines.push('| Kit | Schema commit | Schema date | Command sources (date, commands) | Every command from | Predates normalization |', '| --- | --- | --- | --- | --- | --- |')
  for (const kit of model.kits) {
    const s = kitSources(model, kit)
    const cmd = s.commands.map((c) => `${c.source.replace(/^kition-\S+ /, '').replace(/^kition-sdk /, 'sdk ')} ${day(c.date)} (${c.commands}${c.partial ? ', part' : ''})`).join('; ')
    const predates = s.allPredate ? '**yes, all**' : s.commands.some((c) => c.predates) ? 'partly' : 'no'
    lines.push(`| ${kit} | ${code(short(s.schema?.commit))}${s.schema?.modified ? ' (uncommitted changes)' : ''} | ${day(s.schema?.date)} | ${cell(cmd)} | ${day(s.freshestComplete)} | ${predates} |`)
  }
  lines.push('')
  const v = findings.filter((f) => f.severity === 'violation').length
  lines.push(`Vocabulary findings over all kits: ${v} violations, ${findings.length - v} to review (with the shared types' own: kit \`sdk\`, not on a kit page).`, '')
  lines.push('## Limits', '')
  lines.push(
    '- **Commands are older than storage.** No kit commits its full command catalogue yet. The only source with every command is kition-sdk\'s `packages/script/kits/<kit>.ts`, taken from the published kit packages (0.1.1/0.1.2 of 2026-12-04): before the storage normalization, with TypeScript types that drop `unit`, ranges and the answers. The engines\' JSON in some kits is newer but covers part of the commands.',
    '- **Units of parameters** are mostly read from descriptions (`~pt`), not declared; a description that names no unit gives none.',
    '- **Answers** (`→ {…}`) show only the top-level members of an output schema where a catalogue declares one; the inspect tool\'s own answer is not machine-readable and is not shown.',
    '- **Sets (by name)** matches a parameter to a stored field by name only. It misses a parameter that sets a field under another name (the X1/W2 cases the vocabulary forbids) and can name a field of the same name on an unrelated type.',
    '- **Required** is `?` where an engine\'s JSON schema has no `required` list; the TypeScript catalogue\'s optional mark is used where it is the source.',
    '- **Concepts** are matched by name with the vocabulary\'s own alias rules (`tools/vocabulary.mjs`): a concept stored under an unrelated name is not found, and a context-dependent alias is `?`. Font sizes are told from lengths by the name `fontSize` only.',
    '- **Storage** expands what a schema writes inline down to five levels; a named type is linked, not expanded. A schema with uncommitted changes is shown as it is in the working tree (marked in the header).',
    '',
  )
  return `${lines.join('\n').trimEnd()}\n`
}

// ---------------------------------------------------------------------------------------------------
// Running

/** Every page, as `{file name: text}`. */
export function buildReference(model, concepts, findings = analyze(model, concepts), options = {}) {
  model.concepts = concepts
  const files = {}
  for (const kit of model.kits) files[`${kit}.md`] = kitPage(model, findings, kit)
  files['concepts.md'] = conceptsPage(model, concepts, findings)
  files['README.md'] = readmePage(model, concepts, findings, options)
  return files
}

function parseArgs(argv) {
  const o = { out: null, root: path.resolve(SDK, '..'), sdk: SDK, kits: null, catalogues: [], idMap: null, catalogueDate: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value`); return v }
    if (a === '--out') o.out = path.resolve(next())
    else if (a === '--root') o.root = path.resolve(next())
    else if (a === '--sdk') o.sdk = path.resolve(next())
    else if (a === '--kits') o.kits = next().split(',').filter(Boolean)
    else if (a === '--catalogue') o.catalogues.push(path.resolve(next()))
    else if (a === '--id-map') o.idMap = path.resolve(next())
    else if (a === '--catalogue-date') o.catalogueDate = next()
    else if (a === '-h' || a === '--help') o.help = true
    else throw new Error(`unknown argument ${a}`)
  }
  if (!o.help && !o.out) throw new Error('--out <dir> is required')
  return o
}

export function main(argv = process.argv.slice(2)) {
  let o
  try { o = parseArgs(argv) } catch (error) { console.error(`kit-reference: ${error.message}`); return 2 }
  if (o.help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 20).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); return 0 }
  const concepts = loadConcepts()
  const model = buildModel({ root: o.root, sdk: o.sdk, kits: o.kits ?? KITS, catalogues: o.catalogues, idMap: o.idMap, catalogueDate: o.catalogueDate })
  const findings = analyze(model, concepts)
  const relative = (p) => path.relative(o.sdk, p)
  const files = buildReference(model, concepts, findings, { catalogues: o.catalogues, idMap: o.idMap, catalogueDate: o.catalogueDate, relative })
  fs.mkdirSync(o.out, { recursive: true })
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(o.out, name), text)
  console.log(`kit-reference: wrote ${Object.keys(files).length} files to ${o.out}`)
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main()
