#!/usr/bin/env node
// The vocabulary lock, step 1 (measure only): reads the 16 kits' stored model (`model/schema.json`), the
// SDK's shared types (`schemas/shared-types.json`) and the kits' command catalogues (parameters and,
// where a catalogue declares them, read outputs), and checks them against the unified vocabulary encoded
// in `tools/vocabulary-concepts.json`: one name per concept, banned aliases, units per kit, plain-word
// enum values, `kind` tags. It lists every finding by rule (S1-S4, C1-C4, X1; W1, W3 and W6 where the lock
// has no rule for a vocabulary rule yet; S5-S7, the stored forms the office storage inventory of 2026-12-09
// found: tuples whose order is a convention, abbreviated member names, one concept stored two ways) and kit,
// and can write a draft `schemas/vocabulary.lock.json`.
// It exits 0 whatever it finds unless `--check` is given.
//
//   node tools/vocabulary.mjs [--root <workspace>] [--kits a,b] [--json] [--findings <file>]
//        [--write-lock [<file>]] [--catalogue <dir> [--id-map <dir>]] [--check [--known <file>] [--lock <file>]]
//        [--write-known <file>] [--find <word>] [--sdk <kition-sdk checkout>]
//
// Inputs, per kit (`<root>/kition-<kit>`): the stored model at `crates/kdm/kdm-model/model/schema.json`
// (or the first other `model/schema.json` in the repository); command catalogues, freshest first:
//   1. JSON the kit's repository holds for its engine (`bindings/wasm/agent-commands.json`,
//      `bindings/wasm/src/commands.json`, `bindings/wasm/src/param_types.json` and `outputs.json`,
//      `agent/commands.json`): the kit's HEAD, but usually only part of its commands;
//   2. the SDK's generated catalogue `packages/script/kits/<kit>.ts`: every command of the kit package
//      it names, with TypeScript parameter types (no read outputs);
//   3. with `--catalogue <dir>`: `<dir>/<kit>.json`, an engine's `commands()` output (an array of
//      `{id, schema, outputSchema}`), used only for what 1 and 2 lack. `--id-map <dir>` renames its ids
//      with `<dir>/<kit>.json` (old id -> new id) first, for an export older than a rename.
// The output names each source with its commit date, and marks a catalogue older than the kit's
// schema.
//
// Findings carry a severity: `violation` (the rule is clear and the data says so) or `review` (a
// heuristic: a unit read from a description, a name that is an alias only in some contexts). `--check`
// exits 1 on a finding whose id is not in the known-findings file (default
// `tools/vocabulary-known.json`) and, with `--lock`, on a lock file that differs from the one the code
// gives (X2). The gate (lock section 6, step 3) is `pnpm vocabulary:check`: every finding of the kits
// at the time `tools/vocabulary-known.json` was written is known, so it fails only on a new one. The
// list only gets shorter: when a kit clears a finding, remove its id. A `--check` over all kits fails
// on a known id that no longer occurs (`stale known finding: <id>`); a run over some kits only notes
// the ids of those kits that do not depend on the other kits, and keeps its exit code. The workflow `vocabulary.yml` runs it
// nightly and on changes to these files, with the 16 kits checked out at `main` beside the SDK.

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SDK = path.resolve(here, '..')
export const DEFAULT_CONCEPTS = path.join(here, 'vocabulary-concepts.json')
export const DEFAULT_LOCK = path.join(SDK, 'schemas/vocabulary.lock.json')
export const DEFAULT_KNOWN = path.join(here, 'vocabulary-known.json')
export const KITS = Object.freeze(JSON.parse(fs.readFileSync(path.join(SDK, 'published-kits.json'), 'utf8')))

const KEY = /^[a-z][a-zA-Z0-9]*$/
const RULES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'C1', 'C2', 'C3', 'C4', 'X1', 'W1', 'W3', 'W6']
/** Rules of the vocabulary that the lock's S/C/X rules do not name yet; findings say so. */
const LOCK_GAPS = {
  W1: 'banned alias in storage', W3: 'parameter key not lower camelCase', W6: 'tag other than kind in storage',
  S5: 'stored tuple whose order is a convention', S6: 'abbreviated stored member name', S7: 'one concept stored two ways',
}

// S5: the tuples a stored value may be. A point (`[x, y]`, an ink point `[x, y, pressure]`) and a
// colour's own components (`cmyk`, `lab`, `rgbFloat`) have one order everyone knows; any other tuple
// (four sides, a range, a pair of colours, a size) names its members. A point or a vector (an offset, a
// tangent: the same axes in the same order) is a tuple of two or three numbers that says it is one:
// by its member's name (a point's name, or one ending in Point, Vector or Tangent), by the name of the
// definition or variant it is (`Point`, `UnitPoint`, `Vector`, `Vec2`, `XY`), or by its schema text
// (its elements described as the axes `x`, `y`, `z`; its description writing the axes in order,
// `[x, y]`, `[ax, ay]`, "x, y and z"; or calling it a point, vector or tangent). An element with a unit
// and no kind is a number.
const POINT_OWNERS = /^(?:points?|at|center|centre|origin|wrapPolygon|polygon|path|vertices|tangents?|vector)$|[a-z](?:Points?|Vectors?|Tangents?)$/
const POINT_TYPES = /^(?:Unit)?(?:Point|Vec(?:tor)?|XYZ?)(?:[23]D?)?$/i
const AXES_IN_ORDER = /\[\s*(\w?)x,\s*\1y(?:,\s*\1z)?\s*\]|\(\s*x,\s*y(?:,\s*z)?\s*\)|\bx and y\b|\bx, y,? and z\b/i
const POINT_WORDS = /\b(?:point|vector|tangent)\b/i
/** S5: a stored tuple that declares itself a point or a vector (see above). */
export function pointTuple(e) {
  if (![2, 3].includes(e.tuple)) return false
  const units = e.innerUnits ?? []
  if (!e.inner.every((k, i) => k === 'number' || k === 'integer' || (k === null && ['length', 'ratio', 'angle'].includes(unitCategory(units[i]))))) return false
  if (POINT_OWNERS.test(e.owner ?? '')) return true
  const variant = /<(\w+)>(?:\.\w+)?$/.exec(e.path ?? '')?.[1]
  if ((e.where === 'definition' && e.path === e.typeName && POINT_TYPES.test(e.typeName)) || (variant && POINT_TYPES.test(variant))) return true
  const axes = (e.innerDescriptions ?? []).map((d) => (d ?? '').trim().replace(/\.$/, '').toLowerCase())
  if (axes.length && axes.every((d, i) => d === 'xyz'[i])) return true
  return AXES_IN_ORDER.test(e.description ?? '') || POINT_WORDS.test(e.description ?? '')
}
// A cubic Bezier's two control points (`kdm.Easing`'s `[x1, y1, x2, y2]`) are two points one after the
// other, the same class as a point: four numbers whose elements are described as x1, y1, x2, y2, in
// that order.
const CONTROL_POINTS = ['x1', 'y1', 'x2', 'y2']
/** S5: a stored tuple of a cubic Bezier's two control points, x1, y1, x2, y2 (see above). */
export function controlPointsTuple(e) {
  if (e.tuple !== 4 || !e.inner.every((k) => k === 'number' || k === 'integer')) return false
  const named = (e.innerDescriptions ?? []).map((d) => /^\s*(\w+)/.exec(d ?? '')?.[1]?.toLowerCase())
  return named.length === 4 && named.every((d, i) => d === CONTROL_POINTS[i])
}
const COMPONENT_OWNERS = new Set(['cmyk', 'lab', 'rgbFloat'])
// S6: fragments of a member name that abbreviate a word (a file format's spelling), each with the word.
export const ABBREVIATIONS = {
  col: 'column', cols: 'columns', chr: 'character', pos: 'position', idx: 'index', rel: 'relationship', cs: 'complexScript',
  pct: 'percent', num: 'number', fmt: 'format', val: 'value', txt: 'text', rtl: 'rightToLeft', bidi: 'rightToLeft', lang: 'language',
  kern: 'kerningFrom', attr: 'attribute', sz: 'size', clr: 'color', dist: 'distance', ins: 'inserted', del: 'deleted', rev: 'revision',
  para: 'paragraph', ph: 'placeholder', descr: 'description', func: 'function', cond: 'conditional', hlink: 'hyperlink', jc: 'align',
  vert: 'vertical', horz: 'horizontal', ea: 'eastAsian', instr: 'code', segs: 'segments', obj: 'object',
}
// S7: one concept, several stored names (office storage inventory, section 6); the first is the one kept.
export const ONE_CONCEPT = [
  ['rightToLeft', 'rtl', 'bidi'],
  ['headerRow', 'firstRow'],
  ['totalRow', 'totalsRow', 'lastRow'],
  ['bandedColumns', 'bandedCols'],
  ['firstColumn', 'firstCol'],
  ['lastColumn', 'lastCol'],
  ['altText', 'descr', 'alt'],
  ['verticalPosition', 'vertAlign'],
  ['themeFont', 'fontTheme'],
  ['indentLeft', 'marginLeft'],
  ['indentFirstLine', 'indentFirst'],
  ['wrapDistance', 'dist'],
  ['columnSpan', 'gridSpan', 'span'],
  ['strokeWidth', 'borderWidth'],
]
// S7: the kind of value each kept name holds (valueKind), so that a kit checked alone tells another
// concept of the same name apart as the 16 kits together do.
const ONE_CONCEPT_KIND = {
  rightToLeft: 'boolean', headerRow: 'boolean', totalRow: 'boolean', bandedColumns: 'boolean', firstColumn: 'boolean', lastColumn: 'boolean',
  altText: 'string', verticalPosition: 'string', themeFont: 'string', indentLeft: 'number', indentFirstLine: 'number', columnSpan: 'number', strokeWidth: 'number',
}
// S7: a member beside another of the same stem says the same thing a second way (`underline` and
// `underlineStyle`, `spaceBefore` and `spaceBeforeLines`, `width` and `widthShare`).
const SECOND_WAY = /^(.+?)(Style|Kept|Lines|Auto|Share|Rule|Set|Pct|Percent|Raw)$/

// ---------------------------------------------------------------------------------------------------
// Units

const UNIT_ALIASES = {
  pt: 'pt', points: 'pt', point: 'pt', px: 'px', pixel: 'px', pixels: 'px', m: 'm', meter: 'm', meters: 'm', metre: 'm',
  mm: 'mm', cm: 'cm', in: 'in', inch: 'in', emu: 'emu', twip: 'twip', twips: 'twip', drawing: 'drawing',
  deg: 'deg', degree: 'deg', degrees: 'deg', rad: 'rad', radian: 'rad', radians: 'rad',
  ratio: 'ratio', percent: 'percent', pct: 'percent', '%': 'percent',
  ms: 'ms', millisecond: 'ms', milliseconds: 'ms', s: 's', sec: 's', second: 's', seconds: 's', tick: 'tick', ticks: 'tick',
  beat: 'beat', beats: 'beat', quarter: 'quarter', quarters: 'quarter', bar: 'bar', bars: 'bar',
}
const CATEGORY = {
  pt: 'length', px: 'length', m: 'length', mm: 'length', cm: 'length', in: 'length', emu: 'length', twip: 'length', drawing: 'length',
  deg: 'angle', rad: 'angle', ratio: 'ratio', percent: 'ratio', ms: 'time', s: 'time', tick: 'time',
  beat: 'music', quarter: 'music', bar: 'music',
}
export const unitCategory = (unit) => CATEGORY[unit] ?? null
export const normalizeUnit = (unit) => (typeof unit === 'string' ? (UNIT_ALIASES[unit.toLowerCase()] ?? unit) : null)

// Units a description names. The TypeScript catalogues are ASCII: an en dash or a degree sign reads `?`.
const HINTS = [
  ['pt', /\bpt\b|\bin points\b|\(points\)|^points\b(?!\s+(?:of|on|in|to|at|where|that|which)\b)/i],
  ['px', /\bpx\b|\bpixels?\b/i],
  ['deg', /\bdeg(?:rees?)?\b|°/i],
  ['rad', /\brad(?:ians?)?\b/i],
  ['percent', /\bper ?cent\b|\d\s*%|\b0\s*(?:[-–?]|\.\.)\s*100\b(?!\.?\d)/i],
  ['ratio', /\b0\s*(?:[-–?]|\.\.)\s*1\b(?!\.?\d)/],
  ['ms', /\bms\b|\bmilliseconds?\b/i],
  ['s', /(?<!per\s|\/\s?|minutes,?\s(?:and\s)?)\b(?:seconds?|secs?)\b(?!\s+of\s+arc)/i],
  ['tick', /\bticks?\b/i],
  ['emu', /\bEMUs?\b/],
  ['twip', /\btwips?\b/i],
]
const CCW = /counter-?\s?clockwise|anti-?\s?clockwise/i
const CW = /(?<!counter-?\s?|anti-?\s?)clockwise/i

/** The units a description names (`[]` when none). */
export function unitHints(description) {
  if (!description) return []
  return HINTS.filter(([, rx]) => rx.test(description)).map(([unit]) => unit)
}

/** `clockwise`, `counterClockwise` or null, from a description. */
export function angleDirection(description) {
  if (!description) return null
  if (CCW.test(description)) return 'counterClockwise'
  if (CW.test(description)) return 'clockwise'
  return null
}

// ---------------------------------------------------------------------------------------------------
// Loading

const git = process.env.GIT || 'git'

/** The commit and committer date of the last change to `file` in `repo`, or nulls. */
export function gitInfo(repo, file) {
  const result = spawnSync(git, ['-C', repo, 'log', '-1', '--format=%H %cI', '--', path.relative(repo, file)], { encoding: 'utf8' })
  const [commit, date] = (result.status === 0 ? result.stdout.trim() : '').split(' ')
  const dirty = spawnSync(git, ['-C', repo, 'status', '--porcelain', '--', path.relative(repo, file)], { encoding: 'utf8' })
  return { commit: commit || null, date: date || null, modified: dirty.status === 0 ? dirty.stdout.trim().length > 0 : null }
}

/** The committer date of `commit` in `repo`, or null. */
function commitDate(repo, commit) {
  const result = spawnSync(git, ['-C', repo, 'show', '-s', '--format=%cI', commit], { encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : null
}

/** The kit's stored model file, or null. */
export function findSchema(repo) {
  const usual = path.join(repo, 'crates/kdm/kdm-model/model/schema.json')
  if (fs.existsSync(usual)) return usual
  const found = []
  const walk = (dir, depth) => {
    if (depth > 4) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || ['node_modules', 'target', '.git', 'dist', 'vendor'].includes(entry.name)) continue
      const sub = path.join(dir, entry.name)
      if (entry.name === 'model' && fs.existsSync(path.join(sub, 'schema.json'))) found.push(path.join(sub, 'schema.json'))
      walk(sub, depth + 1)
    }
  }
  if (fs.existsSync(repo)) walk(repo, 0)
  return found.sort()[0] ?? null
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

/** An input schema's properties, each one its `required` list names marked `required: true`. */
const withRequired = (schema) => {
  const required = new Set(Array.isArray(schema?.required) ? schema.required : [])
  return Object.fromEntries(Object.entries(schema?.properties ?? {}).map(([name, node]) => [name, required.has(name) && node && typeof node === 'object' ? { ...node, required: true } : node]))
}

/** The command catalogues a kit's repository holds: `[{file, commands: Map<id, {params?, output?}>}]`. */
export function repoCatalogues(repo) {
  const out = []
  const add = (rel, read) => {
    const file = path.join(repo, rel)
    if (!fs.existsSync(file)) return
    out.push({ file, rel, commands: read(readJson(file)) })
  }
  const byId = (data) =>
    new Map(Object.entries(data).map(([id, entry]) => [id, { params: entry.params ?? entry.schema, output: entry.output ?? entry.outputSchema, description: entry.description }]))
  add('bindings/wasm/agent-commands.json', byId)
  add('bindings/wasm/src/commands.json', byId)
  add('bindings/wasm/src/param_types.json', (data) => new Map(Object.entries(data).map(([id, params]) => [id, { params }])))
  add('bindings/wasm/src/outputs.json', (data) => new Map(Object.entries(data).map(([id, output]) => [id, { output }])))
  add('agent/commands.json', (data) =>
    new Map((data.commands ?? []).map((c) => [c.command ?? c.id, { params: withRequired(c.inputSchema), output: c.outputSchema, description: c.description }])),
  )
  return out
}

// ---- TypeScript catalogue (packages/script/kits/<kit>.ts)

/** A tokenizer over a TypeScript type: punctuation, names, string and number literals, doc comments. */
function tokens(text) {
  const out = []
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (/\s/.test(c)) { i++; continue }
    if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2)
      const body = text.slice(i + 2, end < 0 ? text.length : end).replace(/^\*/, '')
      out.push({ t: 'doc', v: body.split('\n').map((l) => l.replace(/^\s*\*?\s?/, '')).join(' ').trim() })
      i = end < 0 ? text.length : end + 2
      continue
    }
    if (text.startsWith('//', i)) { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end; continue }
    if (c === '"' || c === "'" || c === '`') {
      let v = ''
      i++
      while (i < text.length && text[i] !== c) { if (text[i] === '\\') i++; v += text[i++] }
      i++
      out.push({ t: 'str', v })
      continue
    }
    const num = /^-?\d+(?:\.\d+)?/.exec(text.slice(i))
    if (num && (c === '-' || /\d/.test(c))) { out.push({ t: 'num', v: Number(num[0]) }); i += num[0].length; continue }
    const name = /^[A-Za-z_$][\w$]*/.exec(text.slice(i))
    if (name) { out.push({ t: 'name', v: name[0] }); i += name[0].length; continue }
    out.push({ t: 'p', v: c })
    i++
  }
  return out
}

/** A TypeScript type as a JSON-schema-like node: `{type, properties, items, enum, anyOf, description}`. */
export function parseTsType(text) {
  const toks = tokens(text)
  let k = 0
  const peek = () => toks[k]
  const isP = (v) => toks[k]?.t === 'p' && toks[k].v === v
  /** Whether the list goes on before its closing `v`, which an unfinished type does not have. */
  const before = (v) => { if (k >= toks.length) throw new Error(`no ${v} in ${text.slice(0, 80)}`); return !isP(v) }
  const eat = (v) => { if (!isP(v)) throw new Error(`expected ${v} in ${text.slice(0, 80)}`); k++ }

  function union() {
    const parts = []
    if (isP('|')) k++
    parts.push(postfix())
    while (isP('|')) { k++; parts.push(postfix()) }
    if (parts.length === 1) return parts[0]
    const literals = parts.filter((p) => p.const !== undefined)
    const rest = parts.filter((p) => p.const === undefined && p.type !== 'null')
    const lit = literals.length ? { enum: literals.map((p) => p.const) } : null
    if (!rest.length) return lit ?? { type: 'null' }
    if (!lit && rest.length === 1) return rest[0]
    return { anyOf: [...(lit ? [lit] : []), ...rest] }
  }
  function postfix() {
    let node = primary()
    while (isP('[') && toks[k + 1]?.t === 'p' && toks[k + 1].v === ']') { k += 2; node = { type: 'array', items: node } }
    return node
  }
  function primary() {
    const tok = peek()
    if (!tok) return { type: 'other' }
    if (tok.t === 'str') { k++; return { const: tok.v, type: 'string' } }
    if (tok.t === 'num') { k++; return { const: tok.v, type: 'number' } }
    if (tok.t === 'p' && tok.v === '(') { k++; const node = union(); eat(')'); return node }
    if (tok.t === 'p' && tok.v === '{') return object()
    if (tok.t === 'p' && tok.v === '[') {
      k++
      const items = []
      while (before(']')) { items.push(union()); if (isP(',')) k++ }
      k++
      return { type: 'array', prefixItems: items }
    }
    if (tok.t === 'name') {
      k++
      const name = tok.v
      let args = []
      if (isP('<')) {
        k++
        while (before('>')) { args.push(union()); if (isP(',')) k++ }
        k++
      }
      if (name === 'Array' || name === 'ReadonlyArray') return { type: 'array', items: args[0] ?? { type: 'other' } }
      if (name === 'Record') return { type: 'object', additionalProperties: args[1] ?? { type: 'other' } }
      const simple = { number: 'number', string: 'string', boolean: 'boolean', null: 'null', undefined: 'null', never: 'null', Json: 'json', unknown: 'json', any: 'json', true: 'boolean', false: 'boolean' }
      if (name === 'true' || name === 'false') return { type: 'boolean', const: name === 'true' }
      return simple[name] ? { type: simple[name] } : { type: 'other', ref: name }
    }
    k++
    return { type: 'other' }
  }
  function object() {
    eat('{')
    const properties = {}
    let doc = null
    let additional = null
    while (!isP('}')) {
      const tok = peek()
      if (!tok) throw new Error('unterminated object type')
      if (tok.t === 'doc') { doc = tok.v; k++; continue }
      if (tok.t === 'p' && (tok.v === ';' || tok.v === ',')) { k++; continue }
      if (tok.t === 'p' && tok.v === '[') {
        // index signature `[key: string]: T`
        while (before(']')) k++
        k++
        if (isP('?')) k++
        eat(':')
        additional = union()
        doc = null
        continue
      }
      if (tok.t === 'name' && tok.v === 'readonly' && (toks[k + 1]?.t === 'name' || toks[k + 1]?.t === 'str')) { k++; continue }
      const name = tok.v
      k++
      const optional = isP('?')
      if (optional) k++
      eat(':')
      const node = union()
      if (doc) node.description = doc
      if (optional) node.optional = true
      properties[name] = node
      doc = null
    }
    k++
    const node = { type: 'object', properties }
    if (additional && additional.type !== 'null') node.additionalProperties = additional
    return node
  }
  const node = union()
  return node
}

/** The commands of a generated TypeScript catalogue: `[{id, description, params: {name: node}}]`. */
export function parseTsCatalogue(text) {
  const head = /export\s+interface\s+\w+Commands\s+extends\s+CommandMap\s*\{/.exec(text)
  if (!head) throw new Error('no `<Kit>Commands extends CommandMap` interface')
  // The interface body: balance braces from the head, stepping over strings and comments.
  let i = head.index + head[0].length
  let depth = 1
  const start = i
  while (i < text.length && depth > 0) {
    const c = text[i]
    if (text.startsWith('/*', i)) { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 2; continue }
    if (c === '"' || c === "'") { i++; while (i < text.length && text[i] !== c) { if (text[i] === '\\') i++; i++ } i++; continue }
    if (c === '{') depth++
    if (c === '}') depth--
    i++
  }
  if (depth > 0) throw new Error('the commands interface does not end')
  const body = parseTsType(`{${text.slice(start, i - 1)}}`)
  return Object.entries(body.properties).map(([id, node]) => ({
    id,
    description: node.description ?? '',
    params: node.type === 'object' ? (node.properties ?? {}) : {},
  }))
}

/** The kit package and commit a generated catalogue names on its third line. */
export function tsCatalogueOrigin(text) {
  const m = /Kit package: (\S+) \(commit ([0-9a-f]{7,40})\)/.exec(text.split('\n').slice(0, 5).join('\n'))
  return m ? { package: m[1], commit: m[2] } : { package: null, commit: null }
}

/**
 * Everything the checks read for one kit: the schema and the merged command catalogue, with where
 * each part came from.
 */
export function loadKit(root, kit, options = {}) {
  const repo = path.join(root, `kition-${kit}`)
  const schemaFile = findSchema(repo)
  const schema = schemaFile ? readJson(schemaFile) : null
  const schemaGit = schemaFile ? gitInfo(repo, schemaFile) : null
  const sources = []
  const commands = new Map() // id -> {params, paramsFrom, output, outputFrom}
  const fill = (id, entry, label, { create }) => {
    if (!commands.has(id)) {
      if (!create) return
      commands.set(id, { params: null, paramsFrom: null, output: null, outputFrom: null, description: null })
    }
    const c = commands.get(id)
    if (c.params == null && entry.params && typeof entry.params === 'object') { c.params = entry.params; c.paramsFrom = label }
    if (!c.description && typeof entry.description === 'string' && entry.description) c.description = entry.description
    if (c.output == null && entry.output && typeof entry.output === 'object') { c.output = entry.output; c.outputFrom = label }
  }
  // 1. the kit's own JSON
  for (const cat of fs.existsSync(repo) ? repoCatalogues(repo) : []) {
    const info = gitInfo(repo, cat.file)
    const label = `kition-${kit} ${cat.rel}`
    sources.push({ source: label, kind: 'repo', date: info.date, commit: info.commit, modified: info.modified, commands: cat.commands.size, partial: true })
    for (const [id, entry] of cat.commands) fill(id, entry, label, { create: true })
  }
  // 2. the SDK's generated catalogue
  const tsFile = path.join(options.sdk ?? SDK, 'packages/script/kits', `${kit}.ts`)
  if (fs.existsSync(tsFile)) {
    const text = fs.readFileSync(tsFile, 'utf8')
    const origin = tsCatalogueOrigin(text)
    const date = origin.commit && fs.existsSync(repo) ? commitDate(repo, origin.commit) : null
    const label = `kition-sdk packages/script/kits/${kit}.ts`
    const list = parseTsCatalogue(text)
    sources.push({ source: label, kind: 'sdk-typescript', package: origin.package, commit: origin.commit, date, commands: list.length, partial: false })
    for (const c of list) fill(c.id, { params: c.params, description: c.description }, label, { create: true })
  }
  // 3. an engine export given on the command line
  for (const dir of options.catalogues ?? []) {
    const file = path.join(dir, `${kit}.json`)
    if (!fs.existsSync(file)) continue
    const data = readJson(file)
    const map = options.idMap && fs.existsSync(path.join(options.idMap, `${kit}.json`)) ? readJson(path.join(options.idMap, `${kit}.json`)) : {}
    const label = `export ${path.basename(dir)}/${kit}.json`
    const stat = fs.statSync(file)
    let renamed = 0
    const create = commands.size === 0
    for (const c of Array.isArray(data) ? data : []) {
      const id = map[c.id] ?? c.id
      if (id !== c.id) renamed++
      fill(id, { params: c.schema ?? c.params, output: c.outputSchema ?? c.output, description: c.description }, label, { create })
    }
    sources.push({ source: label, kind: 'export', date: options.catalogueDate ?? stat.mtime.toISOString(), commands: Array.isArray(data) ? data.length : 0, renamedIds: renamed, partial: !create, note: 'used only for what the sources above lack' })
  }
  for (const s of sources) s.olderThanSchema = Boolean(s.date && schemaGit?.date && s.date < schemaGit.date)
  return { kit, repo, schemaFile, schema, schemaGit, sources, commands }
}

// ---------------------------------------------------------------------------------------------------
// Walking: every named value in storage, parameters and outputs, as one kind of entry

/**
 * An entry: `{kit, side, file, path, name, owner, where, typeName, siblings, kind, unit, unitDeclared,
 * hints, values, ref, description, minimum, maximum, items}`; enums: `{kit, side, file, path, values,
 * origin, name, siblings}`; tags: `{kit, side, file, path, tag}`.
 */
function collector() {
  return { entries: [], enums: [], tags: [] }
}

/** The stored model's entries (description language of KitModel M31). */
export function walkStorage(kit, schema, file, side = 'storage') {
  const out = collector()
  const visit = (node, at, name, ctx) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return
    const kind = typeof node.kind === 'string' ? node.kind : node.values ? 'enum' : node.type ? 'ref' : node.tuple ? 'tuple' : node.items ? 'list' : node.members ? 'object' : node.variants ? 'union' : node.entries ? 'map' : node.oneOf ? 'union' : null
    const timeDisplay = node.display?.kind === 'time' || (node.kind === 'time' && node.perSecond)
    const unit = timeDisplay ? 'tick' : normalizeUnit(node.unit)
    const entry = {
      kit, side, file, path: at, name, owner: name ?? ctx.owner, where: ctx.where, typeName: ctx.typeName, siblings: ctx.siblings ?? [], parentDescription: ctx.parentDescription ?? null,
      kind, unit, unitDeclared: Boolean(unit), hints: unit ? [] : unitHints(node.description), direction: angleDirection(node.description),
      values: node.values ?? null, ref: typeof node.type === 'string' ? node.type : null, description: node.description ?? null,
      minimum: node.minimum ?? null, maximum: node.maximum ?? null, defaultNull: Object.hasOwn(node, 'default') && node.default === null, format: node.format ?? null,
      members: node.members ? Object.keys(node.members) : null, tuple: Array.isArray(node.tuple) ? node.tuple.length : null,
      itemKind: node.items?.kind ?? null, inner: (node.tuple ?? []).map((t) => t?.kind ?? null),
      innerUnits: (node.tuple ?? []).map((t) => normalizeUnit(t?.unit)), innerDescriptions: (node.tuple ?? []).map((t) => t?.description ?? null),
      tickString: Boolean(timeDisplay && node.kind === 'string'),
      twoSpellings: Array.isArray(node.oneOf) && /tick/i.test(node.description ?? '') && ['integer', 'string'].every((k) => node.oneOf.some((o) => o?.kind === k)),
    }
    out.entries.push(entry)
    if (Array.isArray(node.values)) out.enums.push({ kit, side, file, path: at, values: node.values, origin: 'values', name: entry.owner, siblings: entry.siblings })
    if (node.tag !== undefined) out.tags.push({ kit, side, file, path: at, tag: node.tag })
    const child = (sub, subAt, subName, where, siblings) =>
      visit(sub, subAt, subName, { ...ctx, owner: subName ?? entry.owner, where, siblings, parentPath: at, parentDescription: node.description ?? null })
    for (const [key, where] of [['members', 'member'], ['marks', 'mark']]) {
      if (node[key] && typeof node[key] === 'object') {
        const names = Object.keys(node[key])
        for (const [n, v] of Object.entries(node[key])) child(v, `${at}.${n}`, n === '*' ? null : n, where, names)
      }
    }
    if (node.entries && typeof node.entries === 'object') {
      const names = Object.keys(node.entries)
      for (const [n, v] of Object.entries(node.entries)) child(v, `${at}.${n}`, n === '*' ? null : n, 'entry', names)
    }
    if (node.items && typeof node.items === 'object') child(node.items, `${at}[]`, null, 'item', [])
    if (Array.isArray(node.tuple)) node.tuple.forEach((t, i) => child(t, `${at}[${i}]`, null, 'item', []))
    if (Array.isArray(node.oneOf)) node.oneOf.forEach((t, i) => child(t, `${at}|${i}`, null, 'item', []))
    if (node.variants && typeof node.variants === 'object') {
      const names = Object.keys(node.variants).filter((n) => n !== '*')
      if (names.length) out.enums.push({ kit, side, file, path: `${at}<>`, values: names, origin: 'variants', name: node.tag ?? entry.owner, siblings: [] })
      for (const [n, v] of Object.entries(node.variants)) child(v, `${at}<${n}>`, null, 'variant', [])
    }
  }
  for (const [typeName, type] of Object.entries(schema.types ?? {})) {
    if (side === 'shared') { visit(type, typeName, null, { typeName, where: 'definition' }); continue }
    const fields = type.fields ?? {}
    const names = Object.keys(fields)
    for (const [field, node] of Object.entries(fields)) visit(node, `${typeName}.${field}`, field, { typeName, where: 'field', siblings: names })
    for (const [name, node] of Object.entries(type.derived ?? {})) visit(node, `${typeName}.derived.${name}`, name, { typeName, where: 'derived', siblings: names })
  }
  for (const [def, node] of Object.entries(schema.definitions ?? {})) visit(node, def, null, { typeName: def, where: 'definition' })
  return out
}

const jsonKind = (node) => {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node.enum)) return 'enum'
  const t = Array.isArray(node.type) ? node.type.find((x) => x !== 'null') : node.type
  if (t === 'array') return 'list'
  if (t === 'object') return node.properties ? 'object' : 'map'
  if (t) return t
  if (node.oneOf || node.anyOf) return 'union'
  if (node.properties) return 'object'
  return null
}

/** A command's parameters or output (JSON schema, or the TypeScript catalogue's nodes) as entries. */
export function walkJson(kit, side, file, command, root, rootIsProperties) {
  const out = collector()
  const visit = (node, at, name, ctx) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return
    const unit = normalizeUnit(node.unit)
    const entry = {
      kit, side, file, command, path: at, name, owner: name ?? ctx.owner, where: ctx.where, typeName: command, siblings: ctx.siblings ?? [], parentDescription: ctx.parentDescription ?? null,
      kind: jsonKind(node), unit, unitDeclared: Boolean(unit), hints: unit ? [] : unitHints(node.description), direction: angleDirection(node.description),
      values: Array.isArray(node.enum) ? node.enum : null, ref: node.ref ?? (typeof node.$ref === 'string' ? node.$ref : null), description: node.description ?? null,
      minimum: node.minimum ?? null, maximum: node.maximum ?? null, defaultNull: false, format: typeof node.format === 'string' ? node.format : null,
      members: node.properties ? Object.keys(node.properties) : null, tuple: Array.isArray(node.prefixItems) ? node.prefixItems.length : null,
      itemKind: jsonKind(node.items), inner: [],
    }
    if (name !== null || ctx.where !== 'root') out.entries.push(entry)
    if (Array.isArray(node.enum)) {
      const values = node.enum.filter((v) => typeof v === 'string')
      if (values.length) out.enums.push({ kit, side, file, command, path: at, values, origin: 'enum', name: entry.owner, siblings: entry.siblings })
    } else if (node.description && ['string', 'json', 'union', null].includes(entry.kind)) {
      const listed = describedValues(node.description)
      if (listed) out.enums.push({ kit, side, file, command, path: at, values: listed, origin: 'description', name: entry.owner, siblings: entry.siblings })
    }
    const child = (sub, subAt, subName, where, siblings) => visit(sub, subAt, subName, { ...ctx, owner: subName ?? entry.owner, where, siblings, parentDescription: node.description ?? null })
    if (node.properties && typeof node.properties === 'object') {
      const names = Object.keys(node.properties)
      for (const [n, v] of Object.entries(node.properties)) child(v, `${at}.${n}`, n, 'property', names)
    }
    if (node.additionalProperties && typeof node.additionalProperties === 'object') child(node.additionalProperties, `${at}.*`, null, 'item', [])
    if (node.items && typeof node.items === 'object' && !Array.isArray(node.items)) child(node.items, `${at}[]`, null, 'item', [])
    for (const list of [node.prefixItems, Array.isArray(node.items) ? node.items : null, node.oneOf, node.anyOf]) {
      if (Array.isArray(list)) list.forEach((t, i) => child(t, `${at}|${i}`, null, 'item', []))
    }
  }
  if (rootIsProperties) {
    const names = Object.keys(root ?? {})
    for (const [n, v] of Object.entries(root ?? {})) visit(v, `${command} ${n}`, n, { where: 'param', siblings: names })
  } else visit(root, `${command} ->`, null, { where: 'root' })
  return out
}

/** Values a description lists as `a|b|c` (at least two), or null. */
export function describedValues(description) {
  const m = /(?:^|[\s:(`"'])((?:[A-Za-z][\w-]*\|)+[A-Za-z][\w-]*)(?=$|[\s,;.)`"'])/.exec(description)
  if (!m) return null
  const values = m[1].split('|')
  return values.length >= 2 ? values : null
}

// ---------------------------------------------------------------------------------------------------
// Checks

const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s)
/** `move_and_size`, `Move-And-Size`, `MoveAndSize` -> `moveAndSize`. */
export const camel = (s) => /^[A-Z0-9]+$/.test(String(s)) ? String(s).toLowerCase() : lowerFirst(String(s).replace(/[-_\s]+([A-Za-z0-9])/g, (_, c) => c.toUpperCase()).replace(/[-_\s]/g, ''))
const camelTokens = (s) => String(s).match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g)?.map((t) => t.toLowerCase()) ?? []

const TEXT_WORDS = new Set(['run', 'runs', 'text', 'font', 'char', 'chars', 'character', 'paragraph', 'para', 'span', 'glyph', 'caption', 'label', 'title', 'heading', 'typography', 'marks'])
const texty = (s) => camelTokens(s).some((t) => TEXT_WORDS.has(t))
const textContext = (e) => e.where === 'mark' || texty(e.typeName ?? '') || texty(parentOf(e.path).split(/[ .]/).slice(-2).join(' ')) ||
  e.siblings.some((s) => ['bold', 'italic', 'fontFamily', 'font', 'underline', 'fontWeight', 'fontStyle', 'lineHeight'].includes(s))
const parentOf = (p) => p.replace(/[.<|[][^.<|[]*$/, '')
const colorContext = (e) => e.siblings.some((s) => ['rgb', 'r', 'g', 'b', 'hex', 'theme', 'mods', 'colorSpace', 'hsl', 'hsv', 'cmyk', 'spot', 'rgbFloat'].includes(s)) ||
  /colou?r/i.test(parentOf(e.path).split(/[.<|[ ]/).pop() ?? '') || /colou?r/i.test(e.typeName ?? '')
/** The kind of value an entry or a schema node holds, for comparing two names: null when unknown. */
const valueKind = (e) => {
  const k = e?.kind ?? (e?.values ? 'enum' : e?.members ? 'object' : e?.tuple ? 'tuple' : e?.items ? 'list' : null)
  if (['number', 'integer'].includes(k)) return 'number'
  if (['string', 'enum'].includes(k)) return 'string'
  return ['boolean', 'object', 'list', 'tuple', 'map'].includes(k) ? k : null
}
/** Whether two schema nodes hold the same kind of value (the same type, or the same kind, integer or not, and, where both declare one, unit category); unknown matches. */
const sameValueKind = (a, b) => {
  if (!a || !b) return true
  if (a.type || b.type) return a.type === b.type
  const ka = valueKind(a); const kb = valueKind(b)
  if (!ka || !kb) return true
  const ua = unitCategory(normalizeUnit(a.unit)); const ub = unitCategory(normalizeUnit(b.unit))
  // A whole number (a priority, a count) is not a fraction: integer against number differs where both say.
  const whole = (n) => n.kind === 'integer'
  return ka === kb && (!ua || !ub || ua === ub) && !(ka === 'number' && a.kind && b.kind && whole(a) !== whole(b))
}
// The description of a `target`, `object`, `handle` or `item` parameter that is not an object's id.
const NOT_AN_ID = /\bnot an (?:object|id)\b|\bpoint\b|\[x, y|\bA1\b|\b[A-Z]{1,3}\d+:[A-Z]{1,3}\d+\b|\bcell range\b/
const numeric = (e) => ['number', 'integer'].includes(e.kind)
const timeLike = (e) => e.kind === 'time' || (e.unit && unitCategory(e.unit) === 'time') || e.hints.some((h) => unitCategory(h) === 'time')
const lineLike = (e) => /^(?:office\.)?Line$|Stroke|Pen$|Outline|Border/.test(e.ref ?? '') || (e.members ?? []).some((m) => ['width', 'color', 'dash', 'cap', 'join', 'fill', 'compound'].includes(m))

/** Whether an entry holds a font size (for the kit's font-size unit). */
const isFontSize = (e) => /font.?size|^textSize$/i.test(e.owner ?? '') || (/^(size|sz|sizePt|sizePx)$/.test(e.owner ?? '') && textContext(e))

/**
 * Whether an entry is where a concept with `owners` (the concepts file) has its name: a member of one of
 * the owner types (`types` in every kit and the shared types, `kitTypes` in one kit) directly, or a
 * parameter or readout of a command in one of `commandNamespaces`. A concept without owners has its
 * name everywhere.
 */
export function conceptOwns(concept, e) {
  if (!concept) return false
  const owners = concept.owners
  if (!owners) return true
  if (e.side === 'param' || e.side === 'output') {
    return (owners.commandNamespaces ?? []).some((ns) => (e.command ?? '').startsWith(`${ns}.`))
  }
  const type = (e.typeName ?? '').replace(/^(?:kdm|office)\./, '')
  if (!e.typeName || parentOf(e.path ?? '') !== e.typeName) return false
  return (owners.types ?? []).includes(type) || (owners.kitTypes?.[e.kit] ?? []).includes(type)
}

/** Whether an entry is a member of an object keyed by placeholder roles only (`placeholderRoles` of `text`). */
const placeholderRole = (e, concepts) => {
  const roles = concepts.byName.text?.placeholderRoles ?? []
  return e.siblings.length >= 2 && e.siblings.every((s) => roles.includes(s))
}

/** The concept an entry's own name is, where that name is the concept's (its owners), or null. */
const namedConcept = (e, concepts) => {
  const c = concepts.byName[e.name]
  return c && conceptOwns(c, e) ? c : null
}

// The members a frame or a box is made of: a `bounds` with none of them is another thing (a hue range).
const BOX_MEMBERS = new Set(['x', 'y', 'z', 'width', 'height', 'left', 'top', 'right', 'bottom', 'min', 'max', 'minimum', 'maximum'])
// A `body` beside these is a region or a role of the same object: a table style's body (beside its
// header and footer), a theme's body font (beside its heading font).
const BODY_REGIONS = new Set(['header', 'footer', 'heading'])
// A description of a `target` that lists places where pixels go (photo's "pixels", "mask",
// "quickMask", {"channel": i}): a place in the image, not an object's id.
const PIXEL_PLACES = /"(?:pixels|quickMask)"|\{\s*"channel"/
// A `target` that is aimed at (a camera, a light, a constraint looks at it; it may be a point) or a
// level to reach (a loudness in LUFS).
const AIMED_AT = /\b(?:looks? at|points? at|aim(?:s|ed)? at|track(?:s|ed)?)\b|\ba point \[x, y|\{object, bone\?\}|\blufs\b|\bthe target: an object\b/i
/** The value a font holds is a Font object (its members name the family) or the definition it refers to is one. */
const fontObject = (e, context) => {
  const members = e.members ?? Object.keys(context.definition?.(e.ref)?.members ?? {})
  return members.includes('fontFamily')
}
/** A command's namespace (`object` of `object.rename`), or null. */
const namespaceOf = (command) => (typeof command === 'string' && command.includes('.') ? command.split('.')[0] : null)
/** A command's last segment (`array` of `object.array`). */
const actionOf = (command) => (typeof command === 'string' ? command.split('.').pop() : '')

/**
 * A banned-alias verdict for one named entry: `{concept, target, severity, note}` or null.
 * The contexts here are where an alias is a valid word (the notes of the concept table).
 * `context` is what the kit says elsewhere: `storedTypes(name)`, the kit's stored types with a member of
 * that name; `definition(ref)`, the definition a reference names.
 */
export function aliasVerdict(e, concepts, context = {}) {
  const n = e.name
  if (!n) return null
  const v = (target, severity, note) => ({ concept: concepts.byName[target]?.concept ?? target, target, severity, note })
  switch (n) {
    case 'xfrm': case 'rect': case 'box': return v('frame', 'violation')
    case 'bounds': case 'bbox':
      // An object none of whose members is a coordinate or a size (a hue range's start and end) is not a box.
      if (e.members?.length && !e.members.some((m) => BOX_MEMBERS.has(m))) return null
      return v('frame', 'review', 'may be painted bounds, which is not the frame')
    case 'w':
      if (e.siblings.includes('z')) return null // a quaternion or 4-vector
      if (e.siblings.includes('u') && e.siblings.includes('v')) return null // the third of three axes u, v, w (a lattice's), named as a set like x, y, z
      return v('width', 'violation')
    case 'h':
      if (e.siblings.includes('s') && e.siblings.some((s) => ['v', 'l', 'b'].includes(s))) return null // a hue
      return v('height', 'violation')
    case 'rot': return v('rotation', 'violation')
    case 'rotate':
      // A switch of an array or apply command (rotate the copies, apply the rotation) is no angle.
      if (e.kind === 'boolean' && /^(?:array|apply|match)/.test(actionOf(e.command))) return null
      return v('rotation', e.kind === 'boolean' ? 'review' : 'violation', e.kind === 'boolean' ? 'a flag, check what it means' : undefined)
    case 'geom': return v('geometry', 'violation')
    case 'line':
      if (lineLike(e)) return v('stroke', 'violation')
      if (['json', 'any', null].includes(e.kind) && e.siblings.includes('fill')) return v('stroke', 'review', 'next to fill: probably the outline')
      return null
    case 'outline':
      if (lineLike(e)) return v('stroke', 'violation')
      // A boolean outline is a font's hollow effect (beside shadow, condense); an outline level is a
      // row's or a column's grouping depth.
      if (e.kind === 'boolean' || /\boutline level\b/i.test(e.description ?? '')) return null
      if (['json', 'any', 'boolean', null, 'object', 'ref'].includes(e.kind) && !numeric(e)) return v('stroke', 'review', 'outline as a shape or text outline?')
      return null
    case 'transparency': return v('opacity', 'violation')
    case 'alpha':
      if (colorContext(e)) return null
      return v('opacity', 'review', 'alpha outside a colour')
    case 'body':
      // 7.1-92: a comment's or a note's body is the concept body; a placeholder role is no field's text.
      if (conceptOwns(concepts.byName.body, e) || placeholderRole(e, concepts)) return null
      // A region or a role of its object: beside header, footer or heading (a table style's body, a
      // theme's body font); a placeholder's role (described so); a component's text roles (beside
      // title and component).
      if (e.siblings.some((s) => BODY_REGIONS.has(s))) return null
      if (/\bbody role\b|\bplaceholder\b/i.test(e.description ?? '')) return null
      if (e.siblings.includes('title') && e.siblings.includes('component')) return null
      if (/^(?:office\.)?TextBody$/.test(e.ref ?? '') || /shape|element|node|layer|item|object|frame|drawing/i.test(e.typeName ?? '')) return v('text', 'violation')
      return v('text', 'review', 'body outside a comment or a note (7.1-92): the text of something (text), or another thing')
    case 'type':
      if (e.values || e.kind === 'enum') return v('kind', 'violation', 'type used as the kind tag')
      if (/mime|media type|content type/i.test(e.description ?? '')) return null
      // A MIME type, said by the value's own or its object's description (`application/x-...+json`),
      // or an option's data type beside its default and value (a JSON-schema-like readout).
      if (/\b(?:application|image|text|audio|video)\/[\w.+-]+/.test(`${e.description ?? ''} ${e.parentDescription ?? ''}`)) return null
      if (e.siblings.includes('default') && e.siblings.includes('value')) return null
      if (e.kind === 'string' || e.kind === 'json' || e.kind === null) return v('kind', 'review', 'type as a free string: a kind or a media type?')
      return null
    case 'visible': return v('hidden', 'violation', 'the opposite of hidden')
    case 'lock': return v('locked', 'violation')
    case 'size':
      if (numeric(e) && textContext(e)) return v('fontSize', 'violation', 'size meaning the font size')
      return null
    case 'font':
      if (e.kind === 'string') return v('fontFamily', 'violation')
      // A Font object (it names the family in its member fontFamily) or a flag about the font part.
      if (e.kind === 'boolean' || fontObject(e, context)) return null
      if (textContext(e) || e.kind === 'json' || e.kind === null) return v('fontFamily', 'review', 'font as an object or unknown value')
      return null
    case 'typeface': return v('fontFamily', 'violation')
    case 'family':
      // The operating system's family beside the system and the architecture.
      if (e.siblings.includes('os') || e.siblings.includes('arch')) return null
      return textContext(e) ? v('fontFamily', 'violation') : v('fontFamily', 'review', 'family outside a text context')
    case 'strike': return v('strikethrough', 'violation')
    case 'colour': return v('color', 'violation')
    case 'anchor': {
      const values = e.values ?? []
      // Text's vertical alignment: top/center/bottom only. A nine-point resize anchor (left, topLeft...) is another thing.
      if (values.filter((x) => ['top', 'bottom', 't', 'b', 'ctr', 'middle', 'center'].includes(x)).length >= 2 && !values.some((x) => /left|right|^[lr]$/i.test(x))) return v('verticalAlign', 'violation')
      return null
    }
    case 'dur': return v('duration', 'violation')
    case 'seconds': return v('duration', 'violation', 'a time is one JSON number of seconds named for what it is (time, start, duration); no member says the unit')
    case 'length': return timeLike(e) ? v('duration', 'review', 'length as a time') : null
    case 'in': case 'from': return timeLike(e) ? v('start', 'violation', `${n} as a time`) : null
    case 'out': case 'to': return timeLike(e) ? v('end', 'violation', `${n} as a time`) : null
    case 'object': case 'target': case 'handle': case 'item': {
      if (e.side !== 'param' || e.where !== 'param') return null
      // A kit that names one of its object types with this word (film's project item, `item`): a
      // command acting on an object of that type takes `id`, and one acting on another object names the
      // object of that type it refers to by the type's name (commands.md P2). Which of the two a command
      // is, its schema does not say.
      // The command's id says which: a command of the type's own namespace acts on one.
      const type = concepts.objectTypes?.[e.kit]?.[n]
      if (type) {
        const ns = namespaceOf(e.command)
        if (ns && type.namespace && ns !== type.namespace) return null
        if (ns && ns === type.namespace) return v('id', 'violation', `an ${type.namespace}.* command acts on ${e.kit}'s ${type.name}: its own object takes \`id\` (commands.md P2)`)
        return v('id', 'review', `${n} names ${e.kit}'s object type (${type.name}): a command acting on one takes \`id\`; one acting on another object keeps \`${n}\` for it (commands.md P2)`)
      }
      if (n === 'target') {
        // Where pixels go (a layer's pixels, its mask, a channel), or a link's HTML target beside its url.
        if (PIXEL_PLACES.test(e.description ?? '') || e.siblings.includes('url')) return null
        // A connector end's destination, beside the end it moves, or as the command says (it moves
        // something to another object or to a free point).
        if (e.siblings.includes('end') && e.siblings.includes('side')) return null
        if (/\bmoves?\b[^.]*\bto\b[^.]*\bpoint\b/i.test(e.commandDescription ?? '')) return null
        // A role the kit stores under the same name, in the type of the command's namespace (a
        // constraint's target, the loudness Auto-Match aims at), that is aimed at or reached.
        const ns = namespaceOf(e.command)?.toLowerCase()
        const stored = context.storedTypes?.('target') ?? []
        if (AIMED_AT.test(e.description ?? '') && (stored.some((t) => ns && t.toLowerCase().startsWith(ns)) || (stored.length && /\bpoint\b/.test(e.description ?? '')))) return null
      }
      // Section 4.4 bans these only as the name of an id: a parameter whose description says it is a
      // point, a cell range (A1) or not an object is another thing (a look-at point, a fill range, a
      // link's HTML target), unless it also takes an id.
      if (NOT_AN_ID.test(e.description ?? '') && !/\bids?\b/.test(e.description ?? '')) return null
      const idish = ['string', 'integer', 'number'].includes(e.kind) || (e.kind === 'list' && ['string', 'integer', 'number'].includes(e.itemKind))
      if (idish) return v('id', 'violation', `${n} as the name of an id parameter`)
      if (['json', 'union', null].includes(e.kind)) return v('id', 'review', `${n}: an id or a structured target?`)
      return null
    }
    default: return null
  }
}

const ISO_PAPER = /^[abc](?:10|\d)$/
const NOTE_NAMES = ['a', 'b', 'c', 'd', 'e', 'f', 'g']

/** A command id's form (commands.md I1, I2): two or three dot-separated lower camelCase segments. */
export const OPERATION_NAME = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*){1,2}$/

/** The value with every proper name of `exceptions.properNames` taken out where it stands as whole
 * camelCase words (at the start in lower case, elsewhere capitalised). */
export function withoutProperNames(value, concepts) {
  let rest = String(value)
  for (const { name } of concepts.exceptions?.properNames ?? []) {
    const cap = name[0].toUpperCase() + name.slice(1)
    rest = rest.replace(new RegExp(`(?:^${name}|${cap})(?=[A-Z\\d]|$)`, 'g'), '')
  }
  return rest
}

/** S4/C3 verdicts for one enum: `[{value, target, severity, check, note}]`. */
export function enumVerdicts(values, concepts, origin) {
  const out = []
  const strings = values.filter((x) => typeof x === 'string')
  const set = new Set(strings)
  const ab = concepts.enumAbbreviations
  const positional = strings.filter((x) => ['t', 'b', 'l', 'r', 'tl', 'tr', 'bl', 'br', 'ctr'].includes(x)).length >= 2
  // An enum with all seven letters a to g names the notes of music: they are the notes' names.
  const notes = NOTE_NAMES.every((name) => set.has(name))
  const vertical = (set.has('top') || set.has('t')) && (set.has('bottom') || set.has('b'))
  const underline = ['single', 'sng', 'dotted', 'wavy', 'double', 'dbl', 'dash'].some((x) => set.has(x))
  const always = { ...ab.dataLabel, ...ab.dash, ...ab.lineEnd, sng: 'single', dbl: 'double' }
  // Short values that are units, formats or whole words, not abbreviations (`is`, a filter's
  // operator; `ai`, table's field kind).
  const units = new Set(['pt', 'px', 'mm', 'cm', 'in', 'em', 'ex', 'ms', 'm', 's', 'x', 'y', 'z', 'on', 'off', 'no', 'up', 'to', 'or', 'is', 'ai', 'id', 'ok', 'go', 'rgb', 'hsl', 'hsv', 'lab', 'xyz', 'svg', 'pdf', 'png', 'gif', 'jpg', 'csv', 'md', 'tsv', 'zip', 'all', 'any', 'and', 'add', 'new', 'end', 'top', 'row', 'set', 'max', 'min', 'sum', 'avg', 'yes', 'web', 'url', 'raw', 'key', 'cut', 'pen', 'mix'])
  for (const value of strings) {
    const push = (target, severity, check, note) => out.push({ value, target, severity: origin === 'description' ? 'review' : severity, check, note })
    if (Object.hasOwn(always, value)) { push(always[value], 'violation', 'abbreviation'); continue }
    if (positional && Object.hasOwn({ ...ab.position, ...ab.grid }, value)) { push({ ...ab.position, ...ab.grid }[value], 'violation', 'abbreviation'); continue }
    if (value === 'in' && set.has('ctr')) { push('inside', 'violation', 'abbreviation'); continue }
    if (value === 'middle' && vertical) {
      if (set.has('center')) push('center', 'review', 'word', 'vertical alignment uses center, but this enum has both axes and center is taken')
      else push('center', 'violation', 'word', 'vertical alignment uses center')
      continue
    }
    if (value === 'heavy' && underline) { push('thick', 'review', 'abbreviation'); continue }
    // A registered proper name (a codec profile such as ProRes LT) is a name, not abbreviations;
    // the rest of the value is still read.
    const tokens = camelTokens(withoutProperNames(value, concepts))
    const hard = tokens.find((t) => ['lg', 'sm', 'med', 'sng', 'dbl', 'ctr', 'sys'].includes(t))
    if (hard && KEY.test(value)) {
      const expand = { lg: 'long', sm: 'small', med: 'medium', sng: 'single', dbl: 'double', ctr: 'center', sys: 'short' }
      const words = value.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g).map((t) => expand[t.toLowerCase()] ?? t.toLowerCase())
      push(words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join(''), 'violation', 'abbreviation')
      continue
    }
    // T11: not a word of the enum but a value of another form: a MIME type, a placeholder of the
    // catalogue's own (`<path name>`, `lib:<id>`), a file path; in a description, `n` standing for a number.
    if (/^[a-z]+\/[\w.+-]+$/.test(value) || /^(?:[a-z]+:)?<[^<>]+>$/.test(value) || /^(?:\/|\.{1,2}\/|~\/)\S+$/.test(value)) continue
    if (origin === 'description' && value === 'n') continue
    if (!KEY.test(value)) {
      if (value === '') continue
      // A template's placeholder (`{index}` of a file-name pattern such as "row-{index}") is a token of
      // the template, not a word of an enum; its word is still lower camelCase.
      const placeholder = /^\{([^{}]+)\}$/.exec(value)
      if (placeholder) { if (!KEY.test(placeholder[1])) push(`{${camel(placeholder[1])}}`, 'violation', 'case', 'a template placeholder'); continue }
      if (/^-?\d+(?:\.\d+)?$/.test(value)) { push(null, 'review', 'number', 'a number stored as a word'); continue }
      if (/^(?:NaN|-?inf(?:inity)?)$/i.test(value)) { push(null, 'review', 'literal'); continue }
      if (/^[A-Z0-9]+$/.test(value)) { push(null, 'review', 'literal', 'all capitals: an acronym or a format code?'); continue }
      if (/^[-+][a-z]$/.test(value)) { push(`${value[0] === '-' ? 'negative' : 'positive'}${value[1].toUpperCase()}`, 'review', 'case', 'a signed axis'); continue }
      if (/-/.test(value) && /\d/.test(value) && !/[_\s]/.test(value)) { push(camel(value), 'review', 'case', 'a hyphenated name with digits: a standard or format name?'); continue }
      if (/^[a-z]{2,3}(?:-[A-Za-z0-9]+)+$/.test(value) && value.length <= 10 && /-[A-Z]{2}\b|-[A-Z][a-z]{3}\b/.test(value)) { push(null, 'review', 'literal', 'a language tag?'); continue }
      // An operation's name (`cells.set`, `records.create` of a transaction's ops) has the form of a
      // command id (commands.md I1, I2), not of an enum word.
      if (OPERATION_NAME.test(value)) continue
      if (/[/.:#+*=<>(),]/.test(value) || /[^\x20-\x7e]/.test(value)) { push(null, 'review', 'literal', 'not a word: a format literal or a label?'); continue }
      if (/^\d/.test(value)) { push(camel(value), 'review', 'case', 'starts with a digit'); continue }
      push(camel(value), 'violation', 'case')
      continue
    }
    const slot = /^(lt|dk)(\d)$/.exec(value)
    if (slot) { push(`${slot[1] === 'lt' ? 'light' : 'dark'}${slot[2]}`, 'review', 'abbreviation', 'a theme colour slot; not in the table of section 5 yet'); continue }
    const soft = tokens.find((t) => ['horz', 'vert', 'btm', 'pct', 'rt', 'lt', 'dk'].includes(t))
    if (soft) { push(null, 'review', 'abbreviation', `contains ${soft}`); continue }
    // ISO 216 paper sizes (A0-A10, B0-B10, C0-C10) are the sizes' names, written as words.
    if (ISO_PAPER.test(value)) continue
    if (notes && NOTE_NAMES.includes(value)) continue
    if (value.length <= 2 && !units.has(value) && !positional) push(null, 'review', 'abbreviation', 'a one- or two-letter value')
  }
  return out
}

const TIME_NAME = /dur|time|delay|start|end|fade|interval|period|timeout|hold|wait|^(?:at|in|out|from|to|length|seconds|ms)$|Ms$|Seconds$/i
const TIMELINE_NAME = /^(?:duration|start|end|delay|time|at)$/
const RATE_NAME = /rate|fps|speed|perSecond|frequency|hz/i
const RASTER = /pixel|raster|bitmap|render|resolution|thumbnail|preview|export|image|dpi|ppi|canvas|viewport|screen/i
// A list of objects holds none: its members have their own units (a driver's variables).
const quantityKind = (e) => numeric(e) || (['list', 'tuple', 'time', null, 'json', 'union'].includes(e.kind) && !(e.kind === 'list' && e.itemKind === 'object'))

/**
 * The registered exception (`exceptions.units` of the concepts file) that lets one kit's value have
 * `unit` though the kit's own unit for its kind is another (motion's lens focal length, in mm beside
 * the film size), or undefined.
 */
export function registeredUnit(e, unit, concepts) {
  return (concepts.exceptions?.units ?? []).find((x) => x.kit === e.kit && (x.path ? x.path === e.path : x.name === (e.name ?? e.owner)) && x.unit === unit)
}

/**
 * The registered code (`exceptions.codes` of the concepts file: a standard's code or acronym, or a
 * decision of vocabulary.md 7.1) that is one kit's enum value as it is, or undefined.
 */
export function registeredCode(kit, value, concepts) {
  return (concepts.exceptions?.codes ?? []).find((x) => (!x.kits || x.kits.includes(kit)) &&
    ((x.values ?? []).includes(value) || (x.pattern && new RegExp(x.pattern).test(value))))
}

/** The registered name (`exceptions.names`, `exceptions.keptForWriteBack`) that lets one kit's member keep its name, or undefined. */
export function registeredName(e, concepts) {
  const x = (concepts.exceptions?.names ?? []).find((x) => x.kit === e.kit && x.path === e.path && x.name === e.name)
  return x ?? (concepts.exceptions?.keptForWriteBack ?? []).find((x) => x.kit === e.kit && x.names.includes(e.name))
}

/** The registered kind (`exceptions.kinds`) that lets one kit's quantity name hold another kind of value, or undefined. */
export function registeredKind(e, kind, concepts) {
  return (concepts.exceptions?.kinds ?? []).find((x) => x.kit === e.kit && x.names.includes(e.name) && x.kind === kind &&
    (!x.type || e.typeName === x.type || (e.path ?? '').startsWith(`${x.type}.`)))
}

/** Whether two JSON values are the same, members in any order. */
const sameJson = (a, b) => {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && sameJson(a[k], b[k]))
}

/** Whether a kit's enum definition holds only words of the shared enum (the same concept copied). */
const copiedWords = (node, sharedNode) =>
  Array.isArray(node?.values) && Array.isArray(sharedNode?.values) && node.values.length > 0 && node.values.every((w) => sharedNode.values.includes(w))

/**
 * Whether a kit's definition named after the concept `frame` (the shared office.Frame's name) is the
 * kit's own frame: a box whose members are the concept's ({x, y, width, height, rotation?, flipH?,
 * flipV?}, `value` of the concepts file) in the kit's own length unit, with width and height, and
 * placed either by x and y or by a transform in their stead (`placedBy` of the concept). Such a box
 * is the kit's frame, not a copy of office.Frame (photo and vector in px, design by its transform).
 */
export function kitFrame(def, node, concepts) {
  const concept = concepts.byName?.frame
  if (!concept || def.split('.').pop() !== `${concept.name[0].toUpperCase()}${concept.name.slice(1)}`) return false
  const box = (concept.value ?? '').replace(/[{}?\s]/g, '').split(',').filter(Boolean)
  const placedBy = concept.placedBy ?? []
  const keys = Object.keys(node?.members ?? {})
  if (!keys.includes('width') || !keys.includes('height')) return false
  if (!keys.every((k) => box.includes(k) || placedBy.includes(k))) return false
  const byXY = keys.includes('x') && keys.includes('y')
  const byOther = keys.some((k) => placedBy.includes(k))
  return byXY !== byOther
}

/**
 * The registered exception (`exceptions.copies` of the concepts file) that says one kit's definition
 * is another concept than the shared type it has the members of (film's pixel aspect ratio, `{num,
 * den}` like kdm.FrameRate), or undefined.
 */
export function registeredCopy(kit, definition, shared, concepts) {
  return (concepts.exceptions?.copies ?? []).find((x) => x.kit === kit && x.definition === definition && x.shared === shared)
}

/**
 * The registered exception (`exceptions.colorTypes` of the concepts file) that lets one kit keep its
 * own colour type beside kdm.Color (layout's print ink value, InkColor), or undefined.
 */
export function registeredColourType(kit, definition, concepts) {
  return (concepts.exceptions?.colorTypes ?? []).find((x) => x.kit === kit && x.definition === definition)
}

// What a description says beside a unit's name that makes the name no unit of the value. Each is
// taken out of the description before its units are read (`effectiveHints`).
const NOT_THE_VALUES_UNIT = [
  // T8: a ratio that says how it reads as a percentage ("1 = 100%", "0.5 is 50%", "1 for 100%",
  // "1.2 = 120%"), or a percent only quoted as an example ("0.0%") or named as a kind of threshold.
  /[-+]?\d+(?:\.\d+)?\s*(?:=|is|for)\s*[-+]?\d+(?:\.\d+)?\s*%/gi,
  /"[^"]*"/g,
  /\bpercent(?:age|ile)?s?\b\s*(?:and|or|\||,)?(?=\s*(?:percentile|formula|\||,|or\b|\)|\}))/gi,
  /\{\s*"?kind"?:\s*"?percent"?\s*\}/gi,
  /\bshown in percent\b/gi,
  // T8, T19: a default or a share given as a percentage of another quantity ("0.5% of the space
  // extents", "6 % of its diagonal").
  /\d+(?:\.\d+)?\s*%\s*of\b/gi,
  // T19: pixels or points that are things, not a unit: an image's own pixels, a polygon's points.
  /\b(?:transparent|opaque) pixels\b/gi,
  /\bpicture's pixels'?/gi,
  /\b(?:polygon|lasso|outline|path) in points\b/gi,
  // How many of the value's unit a second holds ("ticks, 254016000000 a second"): a rate, no seconds.
  /\b\d[\d,_ ]*\s+an?\s+second\b/gi,
]
// T4, T7: a rate or a density ("pixels per point", "samples per pixel", "points per curved
// segment", "72 gives one point per pixel") is no length.
const RATE = /\b(?:pixels?|points?|samples?|dots?)\s+per\b|\bper\s+(?:(?:preview|render|picture|document|drawing)\s+)?(?:pixel|point|inch)\b/i
// T17: a compound physical unit (newton seconds, newton metres per radian) is no time or angle.
const COMPOUND = /\bnewtons?\b/i
// T5: the size or a coordinate of a picture in its own pixels (7.1-2).
const PICTURE_PIXELS = /\bpixels?\s+from\s+the\s+(?:image|picture)|\b(?:image|picture|raster image)'s\s+size\s+in\s+pixels/i
// T6: a pixel of the screen.
const SCREEN_PIXELS = /\b(?:viewport|view|screen|preview)(?:'s)?\b[^.;]*\bpixels?\b|\bpixels?\b[^.;]*\b(?:viewport|screen|render size)\b/i

/**
 * The units a description gives the entry's value, without the units it names for something else:
 * a ratio read as a percentage, a quoted example, a share of another quantity, a picture's own
 * pixels, a rate (per pixel), a compound physical unit, a pixel of the screen or of a picture.
 */
export function effectiveHints(e, concepts) {
  if (!e.hints?.length) return e.hints ?? []
  let text = e.description ?? ''
  for (const rx of NOT_THE_VALUES_UNIT) text = text.replace(rx, ' ')
  let hints = unitHints(text)
  // A ratio said in words: "a ratio", "as ratios, 0 to 1", "a fraction".
  if (/\b(?:a|as)\s+(?:ratio|fraction)s?\b|\bratios?,?\s+0\s+to\s+1\b/i.test(text)) hints = hints.filter((h) => h !== 'percent')
  if (RATE.test(text)) hints = hints.filter((h) => unitCategory(h) !== 'length')
  if (COMPOUND.test(text)) hints = hints.filter((h) => !['time', 'angle'].includes(unitCategory(h)))
  if (pictureSize(e) || screenPixel(e, concepts)) hints = hints.filter((h) => h !== 'px')
  if (previewTime(e)) hints = hints.filter((h) => h !== 's')
  return hints
}

/** T5, T4: a picture's size in its own pixels (7.1-2): a pixel* name, a member of pixels, a picture's coordinates; KHP's preview (file.render's scale and maxSize, its picture's width and height). */
const pictureSize = (e) => /^pixels?(?:[A-Z]|$)/.test(e.name ?? '') || /(?:^|\.)pixels\.\w+$/.test(e.path ?? '') || PICTURE_PIXELS.test(e.description ?? '') ||
  (e.command === 'file.render' && (['scale', 'maxSize'].includes(e.name) || (e.side === 'output' && ['width', 'height'].includes(e.name)))) ||
  (/^file\.(?:export|render)/.test(e.command ?? '') && e.name === 'scale' && /\braster\b|\bpng\b/i.test(e.description ?? ''))
/** The time a preview shows (file.render's `target.time` and `target.range`): seconds in every kit, as Kition's inspect tools take it (commands.md S5). */
const previewTime = (e) => e.side === 'param' && e.command === 'file.render' && /(?:^|[ .])target\.(?:time|range(?:\.(?:start|duration))?)$/.test(e.path ?? '')
/** T6: a pixel of the viewport or the screen: a parameter of a command that works on the screen, or one described so. */
const screenPixel = (e, concepts) => (e.side === 'param' || e.side === 'output') &&
  ((concepts?.units?.screen?.namespaces ?? []).includes(namespaceOf(e.command)) || SCREEN_PIXELS.test(e.description ?? ''))
/** 7.1-77, 7.1-97: a paper's size or margin, by its path or description; `named` only the value called paper. */
const paperContext = (e) => /(?:^|[ .])(?:paper|page|pageSetup)(?:[ .]|$)|\bplot\.pageSetup\b/.test(e.path ?? '') || /\bpaper/i.test(e.description ?? '') || e.name === 'paper'

/**
 * The shared types' form of a stored value a kit writes another way (`sharedForms` in the concepts):
 * a member by another name (`offset` for a gradient stop's `position`) or an enum's word (`butt` for
 * a stroke cap's `flat`). `{current, target, note}` or null; `word` is the enum value, for a word.
 */
export function sharedForm({ name, path }, concepts, word) {
  if (!name) return null
  const parent = (path ?? '').slice(0, Math.max(0, (path ?? '').lastIndexOf('.')))
  for (const form of concepts?.sharedForms ?? []) {
    if (word === undefined) {
      if (form.member === name && new RegExp(form.in).test(parent)) return { current: name, target: form.use, note: `${form.concept}: ${form.from}` }
    } else if (form.words && Object.hasOwn(form.words, word) && form.members.includes(name)) {
      return { current: word, target: form.words[word], note: `${form.concept}: ${form.from}` }
    }
  }
  return null
}

/**
 * The stored length of something that sounds in clock time in a kit whose time follows the tempo
 * (music, in beats): the types the kit's units name (`clockTypes`: `Recording`). It is declared in
 * the kit's clock unit (`wallClock`); every other length there, a note's or a clip's, is in beats.
 */
const clockLength = (e, kitUnits) => Boolean(kitUnits.clockTypes?.includes(e.typeName)) && e.side === 'storage' && /^duration$|Duration$/.test(e.name ?? '')

/** Unit verdicts for one entry against the kit's units: `[{current, target, severity, check, note}]`. */
export function unitVerdicts(e, kitUnits, concepts) {
  const out = []
  if (!kitUnits) return out
  // A unit from a description counts only on a value that can hold a quantity.
  const units = e.unitDeclared ? [e.unit] : quantityKind(e) ? e.hints : []
  const severity = e.unitDeclared ? 'violation' : 'review'
  const from = e.unitDeclared ? 'declared' : 'description'
  for (const u of units) {
    const cat = unitCategory(u)
    if (cat === 'length' || u === 'emu' || u === 'twip') {
      const font = isFontSize(e)
      const target = font ? kitUnits.fontSize : kitUnits.length
      // 7.1-77, 7.1-97: a paper size is millimetres in every kit; the value called paper in another unit is a violation.
      const paper = concepts?.units?.paper?.use
      if (paper && u === paper && paperContext(e)) continue
      if (paper && e.name === 'paper' && u !== paper) { out.push({ current: u, target: paper, severity: 'violation', check: 'length', note: `${from}; a paper size is ${paper} in every kit (7.1-97)` }); continue }
      // A kit without a font-size unit sizes its text in its length unit (scene's text object in metres).
      if (font && (target === null || target === undefined) && u === kitUnits.length) continue
      // A picture's own pixels (7.1-2) and a pixel of the screen are no document length.
      if (u === 'px' && (pictureSize(e) || screenPixel(e, concepts))) continue
      if (target === null || target === undefined) { out.push({ current: u, target: null, severity: 'review', check: 'length', note: `${from}; the kit has no ${font ? 'font-size' : 'length'} unit in section 3.1` }); continue }
      if (target === 'drawing') { if (u !== 'drawing') out.push({ current: u, target: 'drawing', severity: 'review', check: 'length', note: `${from}; cad uses the drawing's units` }); continue }
      if (u === target) continue
      // A kit whose section 3.1 row names the unit of its text measures (photo: pt, like the font size).
      if (u === kitUnits.textMeasure && textContext(e)) continue
      if (u === kitUnits.fontSize && textContext(e)) { out.push({ current: u, target, severity: 'review', check: 'length', note: `${from}; a text measure (leading, indent, spacing): section 3.1 names only the font size` }); continue }
      if (u === 'px' && RASTER.test(`${e.typeName} ${e.path}`)) { out.push({ current: u, target, severity: 'review', check: 'length', note: `${from}; the pixel size of a picture or render?` }); continue }
      out.push({ current: u, target, severity, check: font ? 'fontSize' : 'length', note: from })
    } else if (cat === 'angle') {
      if (u === 'rad') out.push({ current: 'rad', target: 'deg', severity, check: 'angle', note: from })
    } else if (cat === 'ratio') {
      if (u === 'percent') out.push({ current: 'percent', target: 'ratio (0-1)', severity, check: 'ratio', note: from })
    } else if (cat === 'music') {
      if (clockLength(e, kitUnits)) out.push({ current: u, target: kitUnits.wallClock, severity, check: 'time', note: `${from}; how long a ${e.typeName} sounds does not follow the tempo` })
      else if (u !== 'beat') out.push({ current: u, target: 'beat', severity, check: 'music', note: `${from}; a kit declares a position in music in beats (kdm.Beat) and Kition shows it to an agent in quarter notes` })
    } else if (cat === 'time') {
      if (!e.unitDeclared && !(e.kind === 'time' || TIME_NAME.test(e.owner ?? '')) ) continue
      if (RATE_NAME.test(e.owner ?? '')) continue
      // A wall-clock time (vocabulary.md 7.1-80: an auto-save interval, how long work took) is integer ms
      // in every kit. In film and motion the stored document and the times of the concept table
      // (duration, start, end, delay, time) are on the timeline, in ticks; a command's parameter or
      // read declared ms is a wall-clock time.
      if (u === kitUnits.wallClock && e.unitDeclared && e.side !== 'storage' && e.side !== 'shared' && !TIMELINE_NAME.test(e.name ?? e.owner ?? '')) continue
      if (u === kitUnits.wallClock && e.unitDeclared && clockLength(e, kitUnits)) continue
      if (u !== kitUnits.time) out.push({ current: u, target: clockLength(e, kitUnits) ? kitUnits.wallClock : kitUnits.time, severity, check: 'time', note: u === 's' && kitUnits.time === 'tick' && e.side !== 'storage' ? `${from}; a film or motion command declares ticks (unit tick) and Kition shows each time to an agent as one JSON number of seconds; a {seconds} form is refused at that boundary` : from })
    }
  }
  if (e.direction === 'counterClockwise' && !kitUnits.angle3d) {
    out.push({ current: 'counterClockwise', target: 'clockwise', severity: (e.unit === 'deg' || e.hints.includes('deg')) ? 'violation' : 'review', check: 'angleDirection', note: 'description' })
  }
  return out
}

// S7 (T12): a suffix restates the stem's value only as a flag of how it was written (Kept, Set,
// Auto, Raw), a rule or a choice of its style (an enum: underlineStyle beside underline), or a unit
// (Lines, Pct, Percent, Share) of the same number. A free string naming a style (plotStyle beside the
// boolean plot, headingStyle beside the heading's text) or a list or count of something else
// (patternLines, seriesLines, warichuLines) is another property.
const UNIT_SUFFIX = new Set(['Lines', 'Pct', 'Percent', 'Share'])
function restatesStem(e, suffix, stem) {
  if (suffix === 'Style') return Boolean(e.values)
  if (UNIT_SUFFIX.has(suffix)) return numeric(e) && (!stem || numeric(stem) || stem.kind === null)
  return true
}
// Parameters whose values are names a user gives (layout's parent page, by its prefix A).
const USER_NAMED = new Set(['parent'])

/**
 * The kind of value an entry holds when names are compared across kits (S1, C1), or null when it
 * does not count: a switch of an apply, match or array command (apply the rotation, match by
 * duration) and a control of the editor's view or preferences say nothing about the quantity; an
 * object {min, max} is a range of it and a numeric enum (0, 90, 180, 270) is a number; a kit with 3D
 * angles gives a rotation as Euler [x, y, z]; a registered kind (7.1-94, 7.1-95) is the kit's.
 */
export function sameNameKind(e, kitUnits, concepts) {
  const k = numeric(e) ? 'number' : e.kind
  if (!k) return null
  if (registeredKind(e, k, concepts)) return null
  if (k === 'boolean' && (/^(?:array|apply|match)/.test(actionOf(e.command)) || /\bmatch\.\w+$/.test(e.path ?? ''))) return null
  if (/^(?:view|prefs)\.|\.view\./.test(e.command ?? '')) return null
  if (k === 'object' && e.members?.length === 2 && e.members.includes('min') && e.members.includes('max')) return 'number'
  if (k === 'enum' && (e.values ?? []).length && e.values.every((x) => typeof x === 'number')) return 'number'
  if (k === 'list' && kitUnits?.angle3d && /\bEuler\b/.test(e.description ?? '')) return 'number'
  return k
}

const DATE_NAMES = /^(created|edited|modified|updated|deleted|lastModified|timestamp|date|dateTime)$|(created|updated|modified|edited|deleted|saved|opened|resolved)(At|Date)$/i
const QUANTITY_NAMES = new Set(['x', 'y', 'width', 'height', 'rotation', 'opacity', 'fontSize', 'duration', 'start', 'end', 'delay', 'angle', 'scale', 'lineSpacing', 'time', 'size', 'radius', 'offset', 'spacing', 'indent'])
/** Names whose kind must agree across kits (C1/S1): the concept table's quantities, one meaning each. */
const SAME_KIND_NAMES = new Set(['width', 'height', 'rotation', 'opacity', 'fontSize', 'duration', 'delay', 'lineSpacing'])

/**
 * Whether a kit's definition whose name says colour describes a colour space rather than holding a
 * colour (S2): an object of named choices and flags only (film's ColorInfo: matrix, transfer,
 * primaries, range). A colour holds components (numbers, a tuple, a string such as #RRGGBB) or is a
 * union of colour models; a definition that is neither, or is unknown, counts as a colour.
 */
export function describesColourSpace(node) {
  if (!node || node.variants || node.oneOf || node.format || node.kind || node.tuple || !node.members) return false
  const members = Object.values(node.members)
  return members.length > 0 && members.every((m) => Array.isArray(m?.values) || m?.kind === 'boolean')
}

// The checks whose heuristic findings are settled: the review of every finding of 2026-12-17 (the
// vocabulary triage) found each one that the rules above still report to be a real thing to change,
// so they are violations. Only S2's comparisons with the shared types stay a review.
export const SETTLED = new Set([
  'S1 crossKitKind', 'S3 dateTime', 'S3 ratio', 'S3 time', 'S3 length', 'S3 keyCase', 'S3 unitInName', 'S4 abbreviation', 'S4 case', 'S4 literal', 'S4 number', 'S4 word',
  'S6 abbreviation', 'S7 secondMember', 'S7 twoNames', 'C1 time', 'C1 unitInName', 'C1 angleDirection', 'C1 crossKitKind', 'C1 ratio', 'C1 length', 'C1 fontSize', 'C1 angle',
  'C2 alias', 'C2 tag', 'C3 word', 'C3 literal', 'C3 case', 'C3 number', 'C3 abbreviation', 'C4 paramVsField', 'X1 readWrite', 'W1 alias', 'W3 keyCase',
])

/** All findings for the loaded kits. */
export function analyze(model, concepts) {
  const findings = []
  const add = (f) => {
    const rule = f.rule
    findings.push({
      id: [rule, f.kit, f.side, f.path, f.check, f.current ?? ''].join('|'),
      rule, ...(LOCK_GAPS[rule] ? { lockGap: LOCK_GAPS[rule] } : {}),
      severity: f.severity === 'review' && SETTLED.has(`${rule} ${f.check}`) ? 'violation' : f.severity, kit: f.kit, side: f.side, check: f.check, file: f.file ? rel(model.root, f.file) : null,
      path: f.path, ...(f.command ? { command: f.command } : {}), name: f.name ?? null, current: f.current ?? null, target: f.target ?? null,
      ...(f.note ? { note: f.note } : {}),
    })
  }
  // The units a description gives each value, without those it names for something else.
  for (const part of model.parts) for (const e of part.entries) if (!e.unitDeclared) e.hints = effectiveHints(e, concepts)
  // What each kit stores, for the alias verdicts: the types with a member of a name, and the definitions.
  const storedTypesOf = new Map()
  for (const part of model.parts.filter((p) => p.side === 'storage')) {
    const names = new Map()
    for (const e of part.entries) if (e.name) { if (!names.has(e.name)) names.set(e.name, new Set()); names.get(e.name).add(e.typeName) }
    storedTypesOf.set(part.kit, names)
  }
  const contexts = new Map()
  const contextOf = (kit) => {
    if (!contexts.has(kit)) {
      const definitions = model.parts.find((p) => p.kit === kit && p.side === 'storage')?.schema?.definitions ?? {}
      contexts.set(kit, { storedTypes: (name) => [...(storedTypesOf.get(kit)?.get(name) ?? [])], definition: (ref) => (ref ? definitions[ref] ?? model.shared?.types?.[ref] : undefined) })
    }
    return contexts.get(kit)
  }
  const unitsOf = (kit) => (kit === 'sdk' ? { length: 'pt', fontSize: 'pt', time: 'ms' } : concepts.kitUnits[kit])
  // The one colour type (section 3: `units.color.use`), and the namespaces of the shared types.
  const COLOR = concepts.units.color.use
  // The shared tick type (`units.time.filmMotionType`, `kdm.Tick`) is film and motion's time: ticks.
  const tickType = concepts.units.time.filmMotionType
  const unitsFor = (e) =>
    e.kit === 'sdk' && (e.path === tickType || e.path?.startsWith(`${tickType}.`)) ? { ...unitsOf('sdk'), time: concepts.units.time.filmMotion } : unitsOf(e.kit)
  const isShared = (ref) => ref.startsWith('office.') || ref.startsWith('kdm.')

  // Storage and shared types: S3 (keys, null, units), W1 (aliases), W6 (tags), S4 (enums), S2 (copies, colours)
  const sharedPt = sharedTypesWithUnit(model.shared, 'pt')
  const ownColor = new Map() // "kit Ref" -> entries that use a kit's own colour type
  for (const part of model.parts) {
    const storageSide = part.side === 'storage' || part.side === 'shared'
    const byPath = new Map(part.entries.map((e) => [e.path, e]))
    for (const e of part.entries) {
      if (e.name !== null && !['variant', 'item'].includes(e.where)) {
        // A map keyed by number (a list style's levels "1" to "9") has keys, not member names.
        if (!KEY.test(e.name) && !(e.siblings.length && e.siblings.every((s) => /^\d+$/.test(s)))) {
          const hard = /[_\-\s]/.test(e.name) || /^[A-Z]/.test(e.name)
          const derived = e.where === 'derived'
          add({ ...e, rule: storageSide ? 'S3' : 'W3', check: 'keyCase', current: e.name, target: hard ? camel(e.name) : null, severity: hard && !derived ? 'violation' : 'review', note: derived ? 'a derived (premise) name, not stored' : hard ? undefined : 'not a plain key (dots or digits)' })
        }
        const alias = registeredName(e, concepts) ? null : aliasVerdict(e, concepts, contextOf(e.kit))
        if (alias) add({ ...e, rule: storageSide ? 'W1' : 'C2', check: 'alias', current: e.name, target: alias.target, severity: alias.severity, note: alias.note })
        const suffix = /[a-z](Pt|Px|Ms|Deg|Rad|Pct|Percent|Emu|Twips?|Seconds|Secs?|S)$/.exec(e.name)
        if (suffix && (numeric(e) || e.kind === null || e.kind === 'list' || e.kind === 'tuple') && !/^(?:has|is)[A-Z]/.test(e.name) && !(suffix[1] === 'S' && !/[a-z]{2}S$/.test(e.name))) {
          add({ ...e, rule: storageSide ? 'S3' : 'C1', check: 'unitInName', current: e.name, target: e.name.slice(0, -suffix[1].length), severity: 'review', note: 'the unit is in the name; the vocabulary names the concept and declares the unit' })
        }
      }
      if (storageSide && e.tuple != null) {
        const owner = e.owner ?? ''
        if (!pointTuple(e) && !controlPointsTuple(e) && !COMPONENT_OWNERS.has(owner)) {
          add({ ...e, rule: 'S5', check: 'tuple', current: `[${e.inner.map((k) => k ?? '?').join(', ')}]`, target: 'an object with named members', severity: 'violation', note: 'a tuple whose order is a convention: only a point and a colour\'s components are tuples' })
        }
      }
      if (storageSide && e.name && !['variant', 'item'].includes(e.where)) {
        const short = camelTokens(e.name).filter((t) => Object.hasOwn(ABBREVIATIONS, t))
        if (short.length) add({ ...e, rule: 'S6', check: 'abbreviation', current: e.name, target: short.map((t) => `${t} -> ${ABBREVIATIONS[t]}`).join(', '), severity: 'review', note: 'a member name in a file format\'s abbreviation, not the word' })
        const second = SECOND_WAY.exec(e.name)
        if (second && e.siblings.includes(second[1]) && !registeredName(e, concepts) && restatesStem(e, second[2], byPath.get(`${parentOf(e.path)}.${second[1]}`))) add({ ...e, rule: 'S7', check: 'secondMember', current: e.name, target: second[1], severity: 'review', note: `\`${e.name}\` beside \`${second[1]}\`: one concept stored in two members` })
      }
      const form = storageSide && !['variant', 'item'].includes(e.where) ? sharedForm(e, concepts) : null
      if (form) add({ ...e, rule: 'S7', check: 'sharedForm', ...form, severity: 'violation' })
      if (storageSide && e.tickString) add({ ...e, rule: 'S3', check: 'time', current: 'ticks as a decimal string', target: 'ticks as a JSON integer', severity: 'violation', note: 'section 3.2 and decision 3: one spelling, a JSON integer' })
      if (storageSide && e.twoSpellings) add({ ...e, rule: 'S3', check: 'time', current: 'integer or decimal string', target: 'ticks as a JSON integer', severity: 'violation', note: 'two spellings of one value; decision 3 keeps only the integer' })
      if (e.defaultNull && storageSide) add({ ...e, rule: 'S3', check: 'null', current: 'default null', target: 'leave the value out', severity: 'violation' })
      for (const u of unitVerdicts(e, unitsFor(e), concepts).filter((u) => !registeredUnit(e, u.current, concepts))) add({ ...e, rule: storageSide ? 'S3' : 'C1', check: u.check, current: u.current, target: u.target, severity: u.severity, note: u.note })
      if (storageSide && e.name && DATE_NAMES.test(e.name) && numeric(e) && !(e.unit && unitCategory(e.unit) === 'time' && /duration/i.test(e.description ?? ''))) {
        add({ ...e, rule: 'S3', check: 'dateTime', current: e.kind, target: 'ISO 8601 string', severity: /unix|epoch|since 1970/i.test(e.description ?? '') ? 'violation' : 'review' })
      }
      if (storageSide && e.owner && /colou?r$/i.test(e.owner) && e.where !== 'item') {
        const members = e.members ?? []
        if (e.tuple >= 3 && e.inner.every((k) => k === 'number' || k === 'integer')) add({ ...e, rule: 'S2', check: 'color', current: `[${e.inner.map(() => 'n').join(', ')}] tuple`, target: COLOR, severity: 'violation' })
        else if (['r', 'g', 'b'].every((m) => members.includes(m))) add({ ...e, rule: 'S2', check: 'color', current: `{${members.join(', ')}}`, target: COLOR, severity: 'violation' })
        else if (e.kind === 'list' && ['number', 'integer'].includes(e.itemKind)) add({ ...e, rule: 'S2', check: 'color', current: 'number list', target: COLOR, severity: 'violation' })
        else if (e.kind === 'string' && e.side === 'storage') add({ ...e, rule: 'S2', check: 'color', current: 'string', target: COLOR, severity: 'review', note: `a colour as a string, not ${COLOR}` })
        else if (e.ref && !isShared(e.ref) && /colou?r/i.test(e.ref) && e.side === 'storage') {
          const key = `${e.kit} ${e.ref}`
          ownColor.set(key, [...(ownColor.get(key) ?? []), e])
        }
      }
      if (e.side === 'storage' && e.ref && sharedPt.has(e.ref) && unitsOf(e.kit)?.length && unitsOf(e.kit).length !== 'pt') {
        add({ ...e, rule: 'S3', check: 'length', current: `pt (through ${e.ref})`, target: unitsOf(e.kit).length, severity: 'review', note: `the shared type stores points; the kit's length unit is ${unitsOf(e.kit).length}` })
      }
    }
    for (const t of part.tags) {
      if (t.tag !== 'kind') add({ ...t, rule: storageSide ? 'W6' : 'C2', check: 'tag', current: t.tag, target: 'kind', severity: 'violation' })
    }
    for (const en of part.enums) {
      // KHP's error codes are the protocol's words (kebab-case by the KHP specification), not the kit's.
      if (part.side === 'output' && /\berror(?:s\[\])?\.code$/.test(en.path)) continue
      for (const word of storageSide ? en.values : []) {
        const form = sharedForm(en, concepts, word)
        if (form) add({ ...en, path: `${en.path} = ${word}`, rule: 'S7', check: 'sharedForm', ...form, severity: 'violation' })
      }
      for (const v of enumVerdicts(en.values, concepts, en.origin)) {
        // A registered code (a standard's code or acronym, a decision of 7.1), and the names a user
        // gives (a parent page's prefix, A), are values as they are.
        if (registeredCode(en.kit, v.value, concepts) || (USER_NAMED.has(en.name) && !KEY.test(v.value))) continue
        add({ ...en, path: `${en.path} = ${v.value}`, rule: storageSide ? 'S4' : 'C3', check: v.check, current: v.value, target: v.target, severity: v.severity, note: [en.origin === 'description' ? 'listed in a description' : null, en.origin === 'variants' ? 'a variant name' : null, v.note].filter(Boolean).join('; ') || undefined })
      }
    }
  }

  for (const [, uses] of ownColor) {
    const e = uses[0]
    const definition = model.parts.find((p) => p.kit === e.kit && p.side === 'storage' && p.schema?.definitions?.[e.ref])?.schema.definitions[e.ref]
    if (describesColourSpace(definition) || registeredColourType(e.kit, e.ref, concepts)) continue
    add({ ...e, path: e.ref, name: e.ref, rule: 'S2', check: 'color', current: e.ref, target: COLOR, severity: 'review', note: `the kit's own colour type, used by ${uses.length} value(s): ${uses.slice(0, 4).map((u) => u.path).join(', ')}${uses.length > 4 ? ', ...' : ''}` })
  }

  // S2: kit definitions that copy a shared type
  const copied = new Set()
  for (const part of model.parts.filter((p) => p.side === 'storage')) {
    for (const [def, node] of Object.entries(part.schema?.definitions ?? {})) {
      const keys = node.members ? Object.keys(node.members) : null
      for (const [shared, info] of model.sharedShapes) {
        if (registeredCopy(part.kit, def, shared, concepts)) continue
        if (keys && keys.length >= 2 && info.keys.length >= 2) {
          // A member counts when the shared type has it with the same kind of value: four strokes or
          // four flags by side are not office.Crop's four ratios.
          const inter = keys.filter((k) => info.keys.includes(k) && sameValueKind(node.members[k], info.members[k])).length
          const jaccard = inter / new Set([...keys, ...info.keys]).size
          if (jaccard === 1) { copied.add(`${part.kit}|${def}|${shared}`); add({ kit: part.kit, side: 'storage', file: part.file, path: def, name: def, rule: 'S2', check: 'copy', current: def, target: shared, severity: 'violation', note: 'same members as the shared type' }); continue }
          if (jaccard >= 0.6 && inter >= 3) { copied.add(`${part.kit}|${def}|${shared}`); add({ kit: part.kit, side: 'storage', file: part.file, path: def, name: def, rule: 'S2', check: 'copy', current: def, target: shared, severity: 'review', note: `members overlap ${Math.round(jaccard * 100)}%` }); continue }
        }
      }
    }
  }

  // S2: a kit's value definition (the schema's definitions, not its object types) with the name of a
  // top-level shared type (kdm.X, office.X), unless it is exactly the shared definition or the kit's
  // own frame box. An enum whose words are all the shared enum's is the same concept copied; anything
  // else is the same name with other content.
  const topShared = Object.entries(model.shared?.types ?? {}).filter(([name]) => name.split('.').length === 2)
  for (const part of model.parts.filter((p) => p.side === 'storage')) {
    for (const [def, node] of Object.entries(part.schema?.definitions ?? {})) {
      for (const [shared, sharedNode] of topShared) {
        if (shared.split('.').pop() !== def.split('.').pop()) continue
        if (copied.has(`${part.kit}|${def}|${shared}`) || registeredCopy(part.kit, def, shared, concepts)) continue
        if (sameJson(node, sharedNode) || kitFrame(def, node, concepts)) continue
        const finding = { kit: part.kit, side: 'storage', file: part.file, path: def, name: def, rule: 'S2', check: 'copy', current: def, severity: 'review' }
        if (copiedWords(node, sharedNode)) add({ ...finding, target: shared, note: `the same concept copied: every word is ${shared}'s; refer to ${shared} and declare the words the kit takes in kit.json agent.values` })
        else add({ ...finding, target: `another name than ${shared}`, note: `the same name, other content: the kit's ${def} is not ${shared}; give it another name` })
      }
    }
  }

  // S1 and C1: one name, one kind and unit across kits
  for (const [rule, sides] of [['S1', ['storage', 'shared']], ['C1', ['param']]]) {
    const byName = new Map()
    for (const part of model.parts.filter((p) => sides.includes(p.side))) {
      for (const e of part.entries) {
        if (!e.name || e.where === 'derived') continue
        if (!byName.has(e.name)) byName.set(e.name, [])
        byName.get(e.name).push(e)
      }
    }
    for (const [name, list] of byName) {
      const kits = new Set(list.map((e) => e.kit))
      if (kits.size < 2) continue
      // Units: a declared unit other than a length (lengths differ by kit on purpose, section 3.1)
      const perUnit = new Map()
      for (const e of list) {
        const u = e.unitDeclared ? e.unit : null
        if (!u || unitCategory(u) === 'length') continue
        // Times differ by kit on purpose too (section 3.2): ms, tick in film and motion, and ms for a
        // wall-clock time (7.1-80). The kit's own check (S3, C1 time) reports a time in another unit.
        const own = unitsFor(e)
        if (unitCategory(u) === 'time' && (u === own?.time || u === own?.wallClock)) continue
        const key = u
        if (!perUnit.has(key)) perUnit.set(key, new Set())
        perUnit.get(key).add(e.kit)
      }
      const cats = new Map()
      for (const [u, ks] of perUnit) { const c = unitCategory(u) ?? u; if (!cats.has(c)) cats.set(c, []); cats.get(c).push([u, ks]) }
      for (const [, units] of cats) {
        if (units.length < 2) continue
        const summary = units.map(([u, ks]) => `${u}: ${[...ks].sort().join(', ')}`).join('; ')
        const preferred = units.find(([u]) => ['deg', 'ratio', 'ms', 'tick'].includes(u))?.[0] ?? null
        for (const [u, ks] of units) {
          if (u === preferred) continue
          for (const kit of [...ks].sort()) add({ kit, side: sides[0] === 'param' ? 'param' : 'storage', path: name, name, rule, check: 'crossKitUnit', current: u, target: preferred, severity: 'violation', note: summary })
        }
      }
      // Kinds: only for the quantity names of the concept table
      if (SAME_KIND_NAMES.has(name)) {
        const kinds = new Map()
        for (const e of list) {
          const k = sameNameKind(e, unitsFor(e), concepts)
          if (!k || ['json', 'any', 'union', 'other', 'ref'].includes(k)) continue
          if (!kinds.has(k)) kinds.set(k, new Set())
          kinds.get(k).add(e.kit)
        }
        if (kinds.size > 1) {
          const summary = [...kinds].map(([k, ks]) => `${k}: ${[...ks].sort().join(', ')}`).join('; ')
          const main = 'number' // every name here is a number in the vocabulary
          for (const [k, ks] of kinds) {
            if (k === main) continue
            for (const kit of [...ks].sort()) add({ kit, side: sides[0] === 'param' ? 'param' : 'storage', path: name, name, rule, check: 'crossKitKind', current: k, target: main, severity: 'review', note: summary })
          }
        }
      }
    }
  }

  // C4: a parameter with the name of a stored field, with another unit
  for (const kit of model.kits) {
    const stored = new Map()
    for (const part of model.parts.filter((p) => p.kit === kit && p.side === 'storage')) {
      for (const e of part.entries) if (e.name && e.unitDeclared) { if (!stored.has(e.name)) stored.set(e.name, new Set()); stored.get(e.name).add(e.unit) }
    }
    for (const part of model.parts.filter((p) => p.kit === kit && p.side === 'param')) {
      for (const e of part.entries) {
        if (!e.name || !stored.has(e.name)) continue
        const units = e.unitDeclared ? [e.unit] : e.hints
        for (const u of units) {
          const want = [...stored.get(e.name)].filter((s) => unitCategory(s) === unitCategory(u))
          if (want.length && !want.includes(u)) add({ ...e, rule: 'C4', check: 'paramVsField', current: u, target: want.join(' or '), severity: 'review', note: `stored ${e.name} is ${want.join('/')}; matched by name only (${e.unitDeclared ? 'declared' : 'description'})` })
        }
      }
    }
  }

  // X1: within a kit, a concept read under one name and written under another
  for (const kit of model.kits) {
    const seen = { param: new Map(), output: new Map() }
    for (const part of model.parts.filter((p) => p.kit === kit && (p.side === 'param' || p.side === 'output'))) {
      for (const e of part.entries) {
        if (!e.name) continue
        let concept = namedConcept(e, concepts)?.name ?? null
        if (!concept) { const a = aliasVerdict(e, concepts); if (a) concept = a.target }
        if (!concept || ['id', 'name', 'anchor', 'kind'].includes(concept) && e.name === concept) continue
        const m = seen[part.side]
        if (!m.has(concept)) m.set(concept, new Map())
        if (!m.get(concept).has(e.name)) m.get(concept).set(e.name, [])
        m.get(concept).get(e.name).push(e)
      }
    }
    for (const [concept, reads] of seen.output) {
      const writes = seen.param.get(concept)
      if (!writes) continue
      for (const [readName, list] of reads) {
        if (writes.has(readName)) continue
        const writeNames = [...writes.keys()]
        const e = list[0]
        const note = `read as ${readName} in ${list.length} output(s) (first: ${e.command}); written as ${writeNames.join(', ')} (first: ${writes.get(writeNames[0])[0].command}); the vocabulary name is ${concept}`
        if (readName === concept) {
          // The read side has the vocabulary's name: the write side is off.
          for (const w of writeNames) { const we = writes.get(w)[0]; add({ ...we, rule: 'X1', check: 'readWrite', current: w, target: concept, severity: 'review', note }) }
        } else add({ ...e, rule: 'X1', check: 'readWrite', current: readName, target: concept, severity: 'review', note })
      }
    }
  }

  // S7 across the storage: a concept's other names while its kept name is stored somewhere.
  const stored = model.parts.filter((p) => p.side === 'storage' || p.side === 'shared').flatMap((p) => p.entries).filter((e) => e.name && !['variant', 'item'].includes(e.where))
  const seen = new Set(stored.map((e) => e.name))
  // A value of a named type has the kind of that type's definition (the kit's, or a shared type).
  const definitions = new Map(model.parts.filter((p) => p.side === 'storage').map((p) => [p.kit, p.schema?.definitions ?? {}]))
  const storedKind = (e) => valueKind(e) ?? (e.ref ? valueKind(definitions.get(e.kit)?.[e.ref] ?? model.shared?.types?.[e.ref]) : null)
  for (const [kept, ...others] of ONE_CONCEPT) {
    // A name that holds another kind of value than the kept name is another concept (cad's boolean
    // `alt`, alternate units, is not `altText`; a `span` object of rowSpan and columnSpan is not `columnSpan`).
    const keptKinds = new Set([ONE_CONCEPT_KIND[kept], ...stored.filter((x) => x.name === kept).map(storedKind)].filter(Boolean))
    for (const e of stored.filter((x) => others.includes(x.name))) {
      if (keptKinds.size && storedKind(e) && !keptKinds.has(storedKind(e))) continue
      add({ ...e, rule: 'S7', check: 'twoNames', current: e.name, target: kept, severity: seen.has(kept) ? 'violation' : 'review', note: seen.has(kept) ? `the same concept is stored as \`${kept}\` elsewhere` : 'a name the office storage inventory unifies' })
    }
  }

  findings.sort((a, b) => RULES.indexOf(a.rule) - RULES.indexOf(b.rule) || a.kit.localeCompare(b.kit) || a.path.localeCompare(b.path) || a.check.localeCompare(b.check))
  // One finding per id.
  const unique = new Map()
  for (const f of findings) if (!unique.has(f.id)) unique.set(f.id, f)
  return [...unique.values()]
}

/** Shared types that store `unit` somewhere inside them, following references between shared types. */
function sharedTypesWithUnit(shared, unit) {
  const types = shared?.types ?? {}
  const direct = new Map()
  for (const [name, node] of Object.entries(types)) {
    const refs = new Set()
    let has = false
    const walk = (n) => {
      if (Array.isArray(n)) return n.forEach(walk)
      if (!n || typeof n !== 'object') return
      if (n.unit === unit) has = true
      if (typeof n.type === 'string') refs.add(n.type)
      for (const [k, v] of Object.entries(n)) if (k !== 'default') walk(v)
    }
    walk(node)
    direct.set(name, { has, refs })
  }
  const result = new Set()
  const visiting = new Set()
  const check = (name) => {
    if (result.has(name)) return true
    if (visiting.has(name) || !direct.has(name)) return false
    visiting.add(name)
    const d = direct.get(name)
    const yes = d.has || [...d.refs].some(check)
    if (yes) result.add(name)
    return yes
  }
  for (const name of direct.keys()) check(name)
  return result
}

const rel = (root, file) => (file && root ? path.relative(root, file) : file)

// ---------------------------------------------------------------------------------------------------
// The model: everything loaded and walked

/** Loads the concepts file and indexes it. */
export function loadConcepts(file = DEFAULT_CONCEPTS) {
  const data = readJson(file)
  data.byName = Object.fromEntries(data.concepts.map((c) => [c.name, c]))
  return data
}

/** Loads and walks the kits and the shared types. */
export function buildModel({ root, kits = KITS, catalogues = [], idMap = null, catalogueDate = null, sdk = SDK } = {}) {
  const shared = readJson(path.join(sdk, 'schemas/shared-types.json'))
  const sharedFile = path.join(sdk, 'schemas/shared-types.json')
  const parts = []
  const sharedWalk = walkStorage('sdk', { types: shared.types }, sharedFile, 'shared')
  parts.push({ kit: 'sdk', side: 'shared', file: sharedFile, schema: shared, ...sharedWalk })
  // A shared type's members: its own and, for a type told apart by its variants (`kdm.Color`), every
  // variant's.
  const membersOf = (t) => [...new Set([...Object.keys(t.members ?? {}), ...Object.values(t.variants ?? {}).flatMap((v) => Object.keys(v?.members ?? {}))])]
  const memberNodes = (t) => Object.assign({}, ...Object.values(t.variants ?? {}).map((v) => v?.members ?? {}), t.members ?? {})
  const sharedShapes = new Map(Object.entries(shared.types).map(([name, t]) => [name, { keys: membersOf(t), members: memberNodes(t) }]).filter(([, info]) => info.keys.length))
  const loaded = []
  for (const kit of kits) {
    const k = loadKit(root, kit, { catalogues, idMap, catalogueDate, sdk })
    loaded.push(k)
    if (k.schema) parts.push({ kit, side: 'storage', file: k.schemaFile, schema: k.schema, ...walkStorage(kit, k.schema, k.schemaFile) })
    const params = collector()
    const outputs = collector()
    for (const [id, c] of [...k.commands].sort(([a], [b]) => a.localeCompare(b))) {
      if (c.params) {
        const w = walkJson(kit, 'param', c.paramsFrom, id, c.params, true)
        for (const e of w.entries) e.commandDescription = c.description ?? null
        params.entries.push(...w.entries); params.enums.push(...w.enums); params.tags.push(...w.tags)
      }
      if (c.output) {
        const w = walkJson(kit, 'output', c.outputFrom, id, c.output, false)
        outputs.entries.push(...w.entries); outputs.enums.push(...w.enums); outputs.tags.push(...w.tags)
      }
    }
    parts.push({ kit, side: 'param', file: null, ...params })
    parts.push({ kit, side: 'output', file: null, ...outputs })
  }
  return { root, sdk, kits, shared, sharedFile, sharedGit: gitInfo(sdk, sharedFile), sharedShapes, parts, loaded }
}

// ---------------------------------------------------------------------------------------------------
// Measures, the lock, the report

const count = (list, key) => { const m = {}; for (const x of list) { const k = key(x); if (k != null) m[k] = (m[k] ?? 0) + 1 } return Object.fromEntries(Object.entries(m).sort()) }

/** Per kit: units found by side (declared and from descriptions), angle directions, and coverage. */
export function measures(model, concepts) {
  const out = {}
  for (const kit of ['sdk', ...model.kits]) {
    const parts = model.parts.filter((p) => p.kit === kit)
    const k = model.loaded.find((x) => x.kit === kit)
    const m = { target: kit === 'sdk' ? { length: 'pt', fontSize: 'pt', time: 'ms', note: 'office shared types' } : concepts.kitUnits[kit] }
    for (const side of ['storage', 'shared', 'param', 'output']) {
      const entries = parts.filter((p) => p.side === side).flatMap((p) => p.entries)
      if (!entries.length && side === 'shared') continue
      if (side === 'shared' && kit !== 'sdk') continue
      m[side] = {
        entries: entries.length,
        named: entries.filter((e) => e.name).length,
        declaredUnits: count(entries.filter((e) => e.unitDeclared), (e) => e.unit),
        describedUnits: count(entries.flatMap((e) => e.hints.map((h) => ({ h }))), (x) => x.h),
        directions: count(entries.filter((e) => e.direction), (e) => e.direction),
        undeclaredQuantities: entries.filter((e) => e.name && QUANTITY_NAMES.has(e.name) && numeric(e) && !e.unitDeclared).length,
      }
    }
    if (k) {
      m.commands = k.commands.size
      m.commandsWithParams = [...k.commands.values()].filter((c) => c.params).length
      m.commandsWithOutput = [...k.commands.values()].filter((c) => c.output).length
      m.paramsFrom = count([...k.commands.values()].filter((c) => c.params), (c) => c.paramsFrom)
      m.outputFrom = count([...k.commands.values()].filter((c) => c.output), (c) => c.outputFrom)
    }
    out[kit] = m
  }
  return out
}

const describeEntry = (e) => {
  const bits = [e.kind ?? (e.format ? 'string' : 'any')]
  if (e.format) bits.push(`format:${e.format}`)
  if (e.ref) bits.push(`-> ${e.ref}`)
  if (e.unit) bits.push(e.unit)
  if (e.minimum !== null || e.maximum !== null) bits.push(`[${e.minimum ?? ''}, ${e.maximum ?? ''}]`)
  if (e.values) bits.push(`{${e.values.join('|')}}`)
  return bits.join(' ')
}

/** The draft lock: sources, the concept table, and one line per stored value, parameter and output name. */
export function buildLock(model, concepts) {
  const lock = {
    format: 1,
    status: 'draft: step 1 of the vocabulary lock (measure only); the owner approves every change',
    generator: 'kition-sdk tools/vocabulary.mjs',
    concepts: Object.fromEntries(concepts.concepts.map((c) => [c.name, { concept: c.concept, ...(c.value ? { value: c.value } : {}), ...(c.unit ? { unit: c.unit } : {}), banned: c.banned, ...(c.review ? { review: c.review } : {}) }])),
    units: { perKit: concepts.kitUnits, shared: concepts.units },
    enumAbbreviations: concepts.enumAbbreviations,
    sources: {
      shared: { file: 'kition-sdk schemas/shared-types.json', commit: model.sharedGit.commit, date: model.sharedGit.date },
      kits: Object.fromEntries(model.loaded.map((k) => [k.kit, {
        schema: k.schemaFile ? { file: `kition-${k.kit} ${path.relative(k.repo, k.schemaFile)}`, commit: k.schemaGit?.commit, date: k.schemaGit?.date } : null,
        commands: k.sources.map((s) => ({ source: s.source, ...(s.package ? { package: s.package } : {}), commit: s.commit ?? null, date: s.date ?? null, commands: s.commands, ...(s.partial ? { partial: true } : {}), ...(s.olderThanSchema ? { olderThanSchema: true } : {}) })),
      }])),
    },
    sharedTypes: Object.fromEntries(Object.entries(model.shared.types).map(([name, t]) => [name, t.members ? Object.keys(t.members).sort().join(',') : t.values ? `{${t.values.join('|')}}` : t.variants ? `<${Object.keys(t.variants).join('|')}>` : 'value'])),
    storage: {},
    commands: {},
    outputs: {},
  }
  for (const part of model.parts) {
    if (part.side === 'storage' || part.side === 'shared') {
      const target = (lock.storage[part.kit] ??= {})
      for (const e of part.entries) if (e.name || e.unit || e.values) target[e.path] = describeEntry(e)
    } else {
      const target = ((part.side === 'param' ? lock.commands : lock.outputs)[part.kit] ??= {})
      for (const e of part.entries) if (e.name || e.unit || e.values) target[e.path] = describeEntry(e)
    }
  }
  for (const group of [lock.storage, lock.commands, lock.outputs]) {
    for (const kit of Object.keys(group)) group[kit] = Object.fromEntries(Object.entries(group[kit]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  }
  return lock
}

/** JSON with each leaf object or array on one line, so a lock change is a one-line diff. */
export function stringifyLock(value, indent = '') {
  const flat = (v) => JSON.stringify(v)
  if (Array.isArray(value)) return flat(value)
  if (!value || typeof value !== 'object') return flat(value)
  const entries = Object.entries(value)
  if (!entries.length) return '{}'
  if (entries.every(([, v]) => v === null || typeof v !== 'object' || (typeof v === 'object' && Object.values(v).every((x) => x === null || typeof x !== 'object' || Array.isArray(x)) && JSON.stringify(v).length < 140))) {
    if (JSON.stringify(value).length < 140) return flat(value)
  }
  const inner = indent + '  '
  return `{\n${entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${stringifyLock(v, inner)}`).join(',\n')}\n${indent}}`
}

/** What makes two findings the same for the distinct count: one name or value in one kit, wherever it repeats. */
export const distinctKey = (f) => [f.rule, f.kit, f.side, f.check, f.current, f.target, f.side === 'storage' || f.side === 'shared' ? f.path : ''].join('|')

/** Totals by rule, by kit and by rule and kit, split by severity. */
export function totals(findings) {
  const by = (key, list) => {
    const m = {}
    for (const f of list) {
      const k = key(f)
      m[k] ??= { violation: 0, review: 0 }
      m[k][f.severity]++
    }
    return m
  }
  // The same name or value repeated in many commands' parameters or outputs counts once in `distinct`.
  const seen = new Set()
  const distinct = findings.filter((f) => { const k = distinctKey(f); if (seen.has(k)) return false; seen.add(k); return true })
  return {
    all: { violation: findings.filter((f) => f.severity === 'violation').length, review: findings.filter((f) => f.severity === 'review').length },
    distinct: { violation: distinct.filter((f) => f.severity === 'violation').length, review: distinct.filter((f) => f.severity === 'review').length },
    byRule: by((f) => f.rule, findings), byKit: by((f) => f.kit, findings), byRuleKit: by((f) => `${f.rule} ${f.kit}`, findings), byCheck: by((f) => `${f.rule} ${f.check}`, findings),
    distinctByRule: by((f) => f.rule, distinct), distinctByKit: by((f) => f.kit, distinct),
  }
}

/** The full report: sources, measures, totals and findings grouped by rule and kit. */
export function buildReport(model, concepts, findings = analyze(model, concepts)) {
  const grouped = {}
  for (const f of findings) ((grouped[f.rule] ??= {})[f.kit] ??= []).push(f)
  return {
    format: 1,
    generator: 'kition-sdk tools/vocabulary.mjs',
    sources: buildLock(model, concepts).sources,
    lockGaps: LOCK_GAPS,
    measures: measures(model, concepts),
    totals: totals(findings),
    findings: grouped,
  }
}

/** What the lock and the kits say about a word: its concept, and where each kit uses it. */
export function find(model, concepts, word) {
  const lower = word.toLowerCase()
  // The concept named so first: a name can also be banned as another concept's alias in some places (body).
  const concept = concepts.concepts.find((c) => c.name.toLowerCase() === lower || c.concept.toLowerCase() === lower) ??
    concepts.concepts.find((c) => (c.banned ?? []).includes(word) || (c.review ?? []).includes(word))
  const uses = {}
  for (const part of model.parts) {
    for (const e of part.entries) {
      if (e.name !== word) continue
      const u = ((uses[part.kit] ??= {})[part.side] ??= { count: 0, kinds: {}, units: {}, examples: [] })
      u.count++
      u.kinds[e.kind ?? 'any'] = (u.kinds[e.kind ?? 'any'] ?? 0) + 1
      if (e.unit) u.units[e.unit] = (u.units[e.unit] ?? 0) + 1
      if (u.examples.length < 3) u.examples.push(e.path)
    }
  }
  return { word, concept: concept ? { name: concept.name, concept: concept.concept, banned: concept.banned, ...(concept.owners ? { where: concept.context } : {}), use: concept.name === word ? 'this is the name to use' : `use ${concept.name}` } : null, uses }
}

function renderText(report) {
  const lines = []
  lines.push('Vocabulary lock, step 1 (measure only)')
  lines.push('')
  lines.push('Command sources:')
  for (const [kit, s] of Object.entries(report.sources.kits)) {
    lines.push(`  ${kit.padEnd(7)} schema ${s.schema?.date?.slice(0, 10) ?? '-'}; ${s.commands.map((c) => `${c.source.replace(/^kition-\S+ /, '')} ${c.date?.slice(0, 10) ?? '?'} (${c.commands}${c.partial ? ', partial' : ''}${c.olderThanSchema ? ', older than schema' : ''})`).join('; ')}`)
  }
  lines.push('')
  const t = report.totals
  const row = (label, all, distinct) => `  ${label.padEnd(7)} ${String(all.violation).padStart(6)} violations ${String(all.review).padStart(6)} review   distinct ${String(distinct?.violation ?? 0).padStart(5)} / ${String(distinct?.review ?? 0).padStart(5)}`
  lines.push(`Findings: ${t.all.violation} violations, ${t.all.review} to review (distinct names and values: ${t.distinct.violation} / ${t.distinct.review})`)
  lines.push('By rule:')
  for (const [rule, x] of Object.entries(t.byRule)) lines.push(`${row(rule, x, t.distinctByRule[rule])}${report.lockGaps[rule] ? `   (not a lock rule yet: ${report.lockGaps[rule]})` : ''}`)
  lines.push('By kit:')
  for (const [kit, x] of Object.entries(t.byKit).sort()) lines.push(row(kit, x, t.distinctByKit[kit]))
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------------
// Command line

/**
 * Checks whose finding on one kit depends on what the other kits hold: `twoNames` reports a name
 * only when no other kit stores the kept name with another kind of value.
 */
const CROSS_KIT_CHECKS = new Set(['crossKitUnit', 'crossKitKind', 'twoNames'])

/** Whether a run over `kits` sees every finding: it ran every kit of `all`, and every one is `present`. */
export function coversAllKits({ kits, all = KITS, present = kits }) {
  return all.every((kit) => kits.includes(kit) && present.includes(kit))
}

/**
 * The known ids (`known`) that no `findings` has any more, sorted. A run that covers all kits
 * ([`coversAllKits`]) sees every finding, so every such id is stale. Any other run sees part of the
 * findings: an id is stale only when its kit (the id's second part) was run and is present, and its
 * finding depends on that kit alone (not a cross-kit check, not the SDK's).
 */
export function staleKnown(known, findings, { kits, all = KITS, present = kits }) {
  const run = new Set(kits.filter((kit) => present.includes(kit)))
  const complete = coversAllKits({ kits, all, present })
  const have = new Set(findings.map((f) => f.id))
  const decided = (id) => {
    if (complete) return true
    const parts = id.split('|')
    return run.has(parts[1]) && !CROSS_KIT_CHECKS.has(parts[4])
  }
  return [...new Set(known)].filter((id) => !have.has(id) && decided(id)).sort()
}

function parseArgs(argv) {
  const o = { sdk: SDK, root: path.resolve(SDK, '..'), kits: null, json: false, findings: null, writeLock: null, catalogues: [], idMap: null, catalogueDate: null, check: false, known: DEFAULT_KNOWN, lock: null, writeKnown: null, find: null, concepts: DEFAULT_CONCEPTS }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value`); return v }
    if (a === '--root') o.root = path.resolve(next())
    else if (a === '--sdk') o.sdk = path.resolve(next())
    else if (a === '--kits') o.kits = next().split(',').filter(Boolean)
    else if (a === '--json') o.json = true
    else if (a === '--findings') o.findings = next()
    else if (a === '--write-lock') o.writeLock = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : DEFAULT_LOCK
    else if (a === '--catalogue') o.catalogues.push(path.resolve(next()))
    else if (a === '--catalogue-date') o.catalogueDate = next()
    else if (a === '--id-map') o.idMap = path.resolve(next())
    else if (a === '--check') o.check = true
    else if (a === '--known') o.known = next()
    else if (a === '--lock') o.lock = next()
    else if (a === '--write-known') o.writeKnown = next()
    else if (a === '--find') o.find = next()
    else if (a === '--concepts') o.concepts = next()
    else if (a === '-h' || a === '--help') o.help = true
    else throw new Error(`unknown argument ${a}`)
  }
  return o
}

export function main(argv = process.argv.slice(2)) {
  let o
  try { o = parseArgs(argv) } catch (error) { console.error(`vocabulary: ${error.message}`); return 2 }
  if (o.help) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 30).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); return 0 }
  const concepts = loadConcepts(o.concepts)
  const model = buildModel({ root: o.root, sdk: o.sdk, kits: o.kits ?? KITS, catalogues: o.catalogues, idMap: o.idMap, catalogueDate: o.catalogueDate })
  if (o.find) { console.log(JSON.stringify(find(model, concepts, o.find), null, 2)); return 0 }
  const findings = analyze(model, concepts)
  const report = buildReport(model, concepts, findings)
  const lock = buildLock(model, concepts)
  if (o.findings) fs.writeFileSync(o.findings, `${JSON.stringify(report, null, 1)}\n`)
  if (o.writeLock) fs.writeFileSync(o.writeLock, `${stringifyLock(lock)}\n`)
  if (o.writeKnown) fs.writeFileSync(o.writeKnown, `${JSON.stringify({ format: 1, findings: findings.map((f) => f.id).sort() }, null, 1)}\n`)
  if (o.json) console.log(JSON.stringify(report, null, 1))
  else console.log(renderText(report))
  if (!o.check) return 0
  let failed = false
  const known = fs.existsSync(o.known) ? new Set(readJson(o.known).findings) : new Set()
  const fresh = findings.filter((f) => !known.has(f.id))
  if (fresh.length) {
    failed = true
    console.error(`\nvocabulary: ${fresh.length} finding(s) not in ${path.relative(process.cwd(), o.known)}:`)
    for (const f of fresh.slice(0, 50)) console.error(`  ${f.rule} ${f.kit} ${f.path}: ${f.current ?? ''} -> ${f.target ?? '(review)'} [${f.check}]`)
    if (fresh.length > 50) console.error(`  ... and ${fresh.length - 50} more`)
  }
  // The list only gets shorter: a known id the kits cleared is removed from it. Only a run over all
  // kits fails on one; a kit's own run (its CI checks against this repository's main) only notes it,
  // so a kit that clears a finding can land before the id is removed here.
  // A kit counts as there only when its inputs loaded: a folder without its storage schema (an
  // incomplete checkout) is not covered, so no finding of it is called stale.
  const present = model.loaded.filter((kit) => kit.schema).map((kit) => kit.kit)
  const stale = staleKnown([...known], findings, { kits: model.kits, all: KITS, present })
  if (stale.length && coversAllKits({ kits: model.kits, all: KITS, present })) {
    failed = true
    console.error(`\nvocabulary: ${stale.length} known finding(s) no longer occur; remove them from ${path.relative(process.cwd(), o.known)}:`)
    for (const id of stale) console.error(`  stale known finding: ${id}`)
  } else {
    for (const id of stale) console.error(`note: known finding no longer occurs: ${id} (delete it from tools/vocabulary-known.json)`)
  }
  if (o.lock) {
    const want = `${stringifyLock(lock)}\n`
    const have = fs.existsSync(o.lock) ? fs.readFileSync(o.lock, 'utf8') : ''
    if (want !== have) { failed = true; console.error(`\nvocabulary: X2: ${o.lock} differs from what the code gives; regenerate it with --write-lock and have the owner approve the diff`) }
  }
  return failed ? 1 : 0
}

// Through a symlink (macOS's /tmp, a linked checkout) argv[1] is not the module's real path: compare real paths,
// or the tool would exit 0 without checking anything.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main()
