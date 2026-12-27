#!/usr/bin/env node
// Checks a Kition kit manifest (kit.json): the shape in schemas/kit.schema.json, then the rules a
// schema cannot express. Two texts set them, and every message names its rule as one of them:
//
// - KHP rules (KHP 202612, KHP spec/manifest.md): the fields khp, id, name, version,
//   formats, creates, exports, agent, and level; K1, K2, K4, K5, K16, K17, K19, K21 (agent.links).
// - Platform rules (the Kition kit platform, docs/platform/kits/manifest.md): engine, model, ui,
//   headless, collaboration, files, and the rest; K3, K6 to K15, K18, K21 (agent.describe, render,
//   parts, export), K22, K26 (common, commonExempt), M21, M23, U5b. They key off the platform fields themselves
//   (engine.contract, model, ui), never off the KHP version. KHP K21 and platform K21 are two
//   rules; the label says which.
//
// It prints WARN for what a manifest alone cannot settle (the package's agent/ files, proposed
// rules), then the platform conformance levels the manifest supports (docs/platform/kits/levels.md).
//
//   node tools/check-manifest.mjs path/to/kit.json [--module <engine dir>]
//
// With --module (a wasm-pack output folder, or a ts-worker engine's folder), it also loads the
// built engine and checks that the manifest matches it: the class exists, contractVersion()
// matches engine.contract, a contract 2 engine has the session members (the change exchange, and
// the drafts, restore, receipt and object-model members export_kit_session! writes: K3a), it has
// the instantiation members instantiateFormat and forkFile (K3b, TI1), and every declared extra exists. A kit runs it on its built engine from web/package.json, as a test
// script CI runs after the engine build:
//
//   "test:contract": "node ../../kition-sdk/tools/check-manifest.mjs ../kit.json --module public/engine"
//
// (`--module` names the folder the kit's `engine` script writes). Then it also checks the files the
// kit brings, in `resources.lock.json` and `resources/` beside that folder (docs/standards/kit-resources.md, RS).
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkKitNaming } from './kit-naming.mjs'
import { LOCK_FILE, groupsOf, nameOf } from './resources.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const schema = JSON.parse(fs.readFileSync(path.join(root, 'schemas', 'kit.schema.json'), 'utf8'))
const file = process.argv[2]
if (!file) {
  console.error('usage: check-manifest.mjs <kit.json> [--module <dir>] [--commands <file>]')
  process.exit(2)
}
const moduleIndex = process.argv.indexOf('--module')
const moduleDir = moduleIndex > 0 ? path.resolve(process.argv[moduleIndex + 1]) : null
// --commands: a JSON file listing every command of the kit (ids, `{ id }` objects, or `{ commands }`
// of either), against which agent.editorOnly's family keys are checked.
const commandsIndex = process.argv.indexOf('--commands')
const commandsFile = commandsIndex > 0 ? path.resolve(process.argv[commandsIndex + 1]) : null

/** The members of a contract 2 engine's session beyond the change exchange (engine contract K3a). */
const CONTRACT_2_SESSION = ['mergeChanges', 'compareChanges', 'restoreState', 'changesSince', 'modelReply', 'modelBatch', 'modelDescribe']

const failures = []
const fail = (where, message) => failures.push(`${where || '(root)'}: ${message}`)
const warnings = []
const warn = (where, message) => warnings.push(`${where || '(root)'}: ${message}`)
/** Rule labels: a KHP rule (KHP spec/), or a Kition platform rule (docs/platform/). */
const KHP = (rule) => `(KHP ${rule})`
const PLATFORM = (rule) => `(platform ${rule})`

/** A small validator for the JSON Schema subset kit.schema.json uses. */
function validate(node, value, where) {
  if (node.$ref) node = node.$ref.split('/').slice(1).reduce((at, key) => at[key], schema)
  if (node.const !== undefined && value !== node.const) return fail(where, `must be ${JSON.stringify(node.const)}`)
  if (node.enum && !node.enum.includes(value)) return fail(where, `must be one of ${node.enum.join(', ')}`)
  if (node.type) {
    const ok = {
      object: value !== null && typeof value === 'object' && !Array.isArray(value),
      array: Array.isArray(value),
      string: typeof value === 'string',
      integer: Number.isInteger(value),
      number: typeof value === 'number',
      boolean: typeof value === 'boolean',
    }[node.type]
    if (!ok) return fail(where, `must be ${node.type === 'integer' ? 'an integer' : `a${/^[aeiou]/.test(node.type) ? 'n' : ''} ${node.type}`}`)
  }
  if (typeof value === 'string') {
    if (node.pattern && !new RegExp(node.pattern).test(value)) fail(where, `"${value}" does not match ${node.pattern}`)
    if (node.minLength && value.length < node.minLength) fail(where, 'must not be empty')
  }
  if (typeof value === 'number' && node.minimum !== undefined && value < node.minimum) fail(where, `must be at least ${node.minimum}`)
  if (typeof value === 'number' && node.maximum !== undefined && value > node.maximum) fail(where, `must be at most ${node.maximum}`)
  if (Array.isArray(value)) {
    if (node.minItems && value.length < node.minItems) fail(where, `needs at least ${node.minItems} item(s)`)
    if (node.uniqueItems && new Set(value.map((item) => JSON.stringify(item))).size !== value.length) fail(where, 'has duplicates')
    if (node.items) value.forEach((item, index) => validate(node.items, item, `${where}[${index}]`))
  }
  if (node.type === 'object' && value && typeof value === 'object') {
    for (const key of node.required ?? []) if (!(key in value)) fail(where, `missing "${key}"`)
    for (const [key, item] of Object.entries(value)) {
      const at = where ? `${where}.${key}` : key
      if (node.propertyNames?.pattern && !new RegExp(node.propertyNames.pattern).test(key)) fail(at, `name does not match ${node.propertyNames.pattern}`)
      if (node.properties?.[key]) validate(node.properties[key], item, at)
      else if (node.additionalProperties === false) fail(at, 'is not a manifest field')
      else if (typeof node.additionalProperties === 'object') validate(node.additionalProperties, item, at)
    }
  }
}

const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
validate(schema, manifest, '')
for (const message of checkKitNaming(manifest)) failures.push(message)

// KHP rules beyond the schema (KHP spec/manifest.md).
const owned = new Set((manifest.formats ?? []).filter((format) => format.role === 'edit').flatMap((format) => format.extensions))
for (const created of manifest.creates ?? []) {
  if (!owned.has(created.extension)) fail(`creates.${created.id}`, `.${created.extension} is not a format the kit edits ${KHP('K4')}`)
}
// An edit format may also be in `exports` (K5): its export writes a new file that is not the open
// document; Save and Save As write the document.

// Template formats (platform K27, KitTemplates 1.0 TF1): instantiatesAs names another format of the
// same manifest, which itself has none (no chains).
const formatList = Array.isArray(manifest.formats) ? manifest.formats : []
const formatIds = new Map(formatList.map((format) => [format?.id, format]))
const templateFormats = formatList.filter((format) => typeof format?.instantiatesAs === 'string')
for (const format of templateFormats) {
  const target = formatIds.get(format.instantiatesAs)
  const where = `formats.${format.id}.instantiatesAs`
  if (format.instantiatesAs === format.id) fail(where, `names the format itself; it names the document format a template is written in ${PLATFORM('K27')}`)
  else if (!target) fail(where, `"${format.instantiatesAs}" is no format of this manifest ${PLATFORM('K27')}`)
  else if (typeof target.instantiatesAs === 'string') fail(where, `"${format.instantiatesAs}" is a template format itself; a document format has no instantiatesAs ${PLATFORM('K27')}`)
}

// One extension, one format: a file's format is found by its extension, compared without regard to
// case (KitTemplates 1.0 TF1, Kit Process Protocol section 5.7), so a second format with the same
// extension would never be found.
const extensionOwner = new Map()
for (const format of formatList) {
  for (const extension of Array.isArray(format?.extensions) ? format.extensions : []) {
    if (typeof extension !== 'string') continue
    const key = extension.toLowerCase()
    const owner = extensionOwner.get(key)
    if (owner === undefined) extensionOwner.set(key, format.id)
    else if (owner !== format.id) fail(`formats.${format.id}.extensions`, `.${extension} is also an extension of the format "${owner}"; a file's format is found by its extension, so one extension names one format ${PLATFORM('K27')}`)
  }
}

// The tier the kit claims (K19) and what it asks of the manifest (K16) and the package (K17).
const level = manifest.level ?? 'basic'
const agentReady = level === 'agent-ready' || level === 'agent-ready-complete'
const features = Array.isArray(manifest.headless?.features) ? manifest.headless.features : null
const serves = (...names) => features !== null && names.every((name) => features.includes(name))
const beside = (name) => fs.existsSync(path.join(path.dirname(path.resolve(file)), name))
if (agentReady) {
  if (!manifest.agent) fail('agent', `a kit that claims ${level} names its tool prefix in agent.prefix ${KHP('K16')}`)
  for (const field of ['objectModel', 'layout']) {
    if (manifest.agent && typeof manifest.agent[field] !== 'boolean') {
      fail(`agent.${field}`, `a kit that claims ${level} says true or false: it decides which tools and answers khp check requires ${KHP('K16')}`)
    }
  }
  if (!beside('agent/checks.json')) warn('agent/checks.json', `not beside kit.json; the package of an ${level} kit must contain its check catalogue ${KHP('K17')}`)
  if (level === 'agent-ready-complete' && !beside('agent/guide.md')) {
    warn('agent/guide.md', `not beside kit.json; the package of an agent-ready-complete kit must contain its guide ${KHP('K17')}`)
  }
}
// template.instantiate forks first (KitTemplates 1.0 TI1): the executable that serves it serves
// file.identity, and kition-kit-server lists the one only beside the other (platform K9).
if (serves('template.instantiate') && !serves('file.identity')) {
  fail('headless.features', `lists template.instantiate without file.identity; an instance is forked first (KitTemplates TI1) ${PLATFORM('K9')}`)
}
// agent.editorOnly (platform K21): what an agent uses instead of each command, or `false` for a
// command or parameter Kition closes to agents in every kit, which opens it for the kit's agents;
// never for who a comment is by.
const closedByDefault = Object.keys(schema.properties.agent.properties.editorOnly.properties)
for (const [command, instead] of Object.entries(manifest.agent?.editorOnly ?? {})) {
  if (closedByDefault.includes(command) && instead !== false && (typeof instead !== 'string' || instead === '')) {
    fail(`agent.editorOnly.${command}`, `says what an agent uses instead, or is false to open it for the kit's agents ${PLATFORM('K21')}`)
  }
}
// agent.links (K21, every tier; the schema refuses a value that is not a boolean): a kit whose
// documents link or embed other files says true and ships conformance/links-outside.<ext> beside
// kit.json, named as khp check names it (the first extension of the format the kit edits), which
// phase 11 opens and fails without.
if (manifest.agent?.links === true) {
  const formats = Array.isArray(manifest.formats) ? manifest.formats : []
  const extension = (formats.find((format) => format?.role === 'edit') ?? formats[0])?.extensions?.[0]
  const fixture = `conformance/links-outside.${extension}`
  if (typeof extension === 'string' && !beside(fixture)) {
    fail(fixture, `not beside kit.json; a kit that declares agent.links: true ships it, and khp check fails phase 11 without it ${KHP('K21')}`)
  }
}
// agent.objectModel says whether the kit offers <prefix>_query and <prefix>_batch; on the platform
// they are its headless executable's model.describe and model.batch (platform K9).
if (manifest.agent?.objectModel === true && features !== null && !serves('model.describe', 'model.batch')) {
  fail('agent.objectModel', `is true, but headless.features lacks model.describe and model.batch ${KHP('K16')}, ${PLATFORM('K9')}`)
}
if (agentReady && manifest.agent && manifest.agent.objectModel !== true && serves('model.describe', 'model.batch')) {
  fail('agent.objectModel', `the headless executable serves model.describe and model.batch, so the object model tools are offered: say true ${KHP('K16')}`)
}

// Platform rules (docs/platform/kits/manifest.md). They key off the platform fields, never khp.
if (manifest.agent && !manifest.agent.tools) fail('agent.tools', `say "document" or "commands" ${PLATFORM('kits/manifest.md')}`)
if (agentReady) {
  if (!manifest.headless?.executable) warn('headless.executable', `an ${level} Kition kit serves its tools from a headless executable ${PLATFORM('K16, proposed')}`)
  else if (!serves('file.check')) warn('headless.features', `an ${level} Kition kit serves file.check ${PLATFORM('K16, proposed')}`)
  if (manifest.agent?.layout === true && manifest.headless?.executable && !serves('view.layout')) {
    warn('headless.features', `an ${level} layout kit serves view.layout ${PLATFORM('K16, proposed')}`)
  }
}
// file.text is a platform capability, not a protocol feature (K22, KitText 1.0).
if (serves('file.text')) fail('headless.features', `file.text is declared as the capability document-text in headless.capabilities ${PLATFORM('K22')}`)
// The editor state inspect() reports (K23): hosts leave it out of what an agent reads as the
// document. The schema checks its shape; the kit's own test checks that it is the engine's list.
if (manifest.engine && !Array.isArray(manifest.engine.editorState)) {
  warn('engine.editorState', `not declared, so a host reads every key of inspect() as the document: list the engine's editor state, [] when it reports none ${PLATFORM('K23')}`)
}
// An embedded UI names its entry (K8).
if (manifest.ui?.mode === 'embedded' && !manifest.ui.entry) fail('ui.entry', `an embedded UI names its HTML entry ${PLATFORM('K8')}`)

// Engine contract 2: a kit on the Kit Data Model (K10 to K14).
const contract = manifest.engine?.contract
const kdm = (manifest.capabilities ?? []).includes('kdm')
if (contract === 2 && !kdm) fail('capabilities', `an engine contract 2 kit lists the kdm capability ${PLATFORM('K10')}`)
if (kdm && contract !== 2) fail('engine.contract', `the kdm capability needs engine contract 2 ${PLATFORM('K10')}`)
let modelSchema = null
if (contract === 2) {
  if (!manifest.distribution) fail('distribution', `an engine contract 2 kit says "default" or "plugin" ${PLATFORM('K11')}`)
  if (manifest.engine && !manifest.engine.runtime) fail('engine.runtime', `an engine contract 2 kit says "rust-wasm" or "ts-worker" ${PLATFORM('K11')}`)
  if (!manifest.model) fail('model', `an engine contract 2 kit names its KDM schema ${PLATFORM('K12')}`)
  if (!manifest.collaboration) fail('collaboration', `an engine contract 2 kit declares its collaboration (leases, comment commands) ${PLATFORM('K13')}`)
  if (!manifest.objectModel) fail('objectModel', `an engine contract 2 kit names its object model namespace ${PLATFORM('K14')}`)
}
if (typeof manifest.model?.schema === 'string') {
  const schemaFile = path.resolve(path.dirname(path.resolve(file)), manifest.model.schema)
  if (!fs.existsSync(schemaFile)) fail('model.schema', `${manifest.model.schema} does not exist next to kit.json ${PLATFORM('K12')}`)
  else {
    try {
      modelSchema = JSON.parse(fs.readFileSync(schemaFile, 'utf8'))
    } catch (error) {
      fail('model.schema', `${manifest.model.schema} is not JSON: ${error.message} ${PLATFORM('K12')}`)
    }
  }
  if (modelSchema) {
    if (modelSchema.kdm !== 1) fail('model.schema', `the schema has kdm ${JSON.stringify(modelSchema.kdm)}; this checker reads kdm 1 ${PLATFORM('K12')}`)
    if (modelSchema.kit !== manifest.id) fail('model.schema', `the schema belongs to ${JSON.stringify(modelSchema.kit)}, not ${manifest.id} ${PLATFORM('K12')}`)
    if (modelSchema.schemaVersion !== manifest.model.schemaVersion) {
      fail('model.schemaVersion', `is ${manifest.model.schemaVersion}, but the schema file says ${modelSchema.schemaVersion} ${PLATFORM('K12')}`)
    }
    if (!modelSchema.types || typeof modelSchema.types !== 'object' || !modelSchema.types[modelSchema.root]) {
      fail('model.schema', `the schema has no types or no root type ${PLATFORM('K12')}`)
    }
  }
}
for (const lease of manifest.collaboration?.leases ?? []) {
  if (lease !== '*' && !/^[A-Za-z0-9._:-]*(\{objectId\}[A-Za-z0-9._:-]*)?$/.test(lease)) {
    fail('collaboration.leases', `"${lease}" is not a scope pattern: a name, a name with {objectId}, or * ${PLATFORM('M21')}`)
  }
}

// Files beyond the document (K15): the files capability and its lists go together, and the
// lists cover the exports, which go through files/create.
const filesCapability = (manifest.capabilities ?? []).includes('files')
if (manifest.files && !filesCapability) fail('capabilities', `a kit that declares files lists the files capability ${PLATFORM('K15')}`)
if (filesCapability && !manifest.files) fail('files', `a kit that lists the files capability declares what it may ask for ${PLATFORM('K15')}`)
if (manifest.files) {
  const creates = new Set(manifest.files.create ?? [])
  for (const exported of manifest.exports ?? []) {
    if (!creates.has(exported.extension)) fail('files.create', `does not cover the export .${exported.extension} ${PLATFORM('K15')}`)
  }
}

// Export commands (K21): <prefix>_export and the kit's self-test run agent.export.command for every
// format, and nothing reads exports[].command (optional in the schema, to be omitted); where a kit
// still names one that disagrees, the check says so. The export command is one the agent may run. The manifest cannot say which of two disagreeing commands is right (the
// engine decides), so these are warnings, as is a command agent/commands.json shows the agent
// cannot run.
const agentExport = typeof manifest.agent?.export?.command === 'string' ? manifest.agent.export.command : null
const exportNames = [...new Set((manifest.exports ?? []).map((exported) => exported.command).filter((command) => typeof command === 'string'))]
if (exportNames.length > 1) {
  warn('exports', `name ${exportNames.length} commands (${exportNames.join(', ')}), but agent.export runs one command for every format: give them one command that switches on format ${PLATFORM('K21')}`)
}
if (agentExport) {
  for (const exported of manifest.exports ?? []) {
    if (typeof exported.command === 'string' && exported.command !== agentExport) {
      warn(
        `exports.${exported.extension}.command`,
        `"${exported.command}", but agent.export.command is "${agentExport}": ${manifest.agent.prefix}_export and the kit's self-test run ${agentExport} for .${exported.extension}, and nothing reads exports[].command: omit it ${PLATFORM('K21')}`,
      )
    }
  }
}
const catalogueFile = path.join(path.dirname(path.resolve(file)), 'agent', 'commands.json')
let catalogue = null
if (fs.existsSync(catalogueFile)) {
  try {
    const listed = JSON.parse(fs.readFileSync(catalogueFile, 'utf8')).commands
    if (Array.isArray(listed)) catalogue = new Set(listed.map((entry) => entry?.command))
  } catch {
    warn('agent/commands.json', `is not JSON, so the export commands cannot be checked against it ${PLATFORM('K17')}`)
  }
}
/** Why the agent cannot run `command`, when the manifest and its package show it; null otherwise. */
const notAgentFacing = (command) => {
  if (catalogue && !catalogue.has(command)) return 'agent/commands.json does not list it'
  return null
}
// agent.editorOnly families (K21): `<namespace>.*` closes every command whose id begins with
// `<namespace>.`, with one text; an exact key wins over its family. A family key must name at least
// one of the kit's commands (--commands), and no command an agent is offered (agent/commands.json)
// may be closed.
const editorOnlyEntries = Object.entries(manifest.agent?.editorOnly ?? {})
const familyOf = (key) => (key.endsWith('.*') && !key.includes('#') && key.length > 2 ? key.slice(0, -2) : null)
const closedBy = (command) => {
  const exact = editorOnlyEntries.find(([key]) => key === command)
  if (exact) return exact[1] === false ? null : exact[0]
  let found = null
  for (const [key, instead] of editorOnlyEntries) {
    const namespace = familyOf(key)
    if (namespace && instead !== false && command.startsWith(`${namespace}.`) && command.length > namespace.length + 1) {
      if (!found || namespace.length > familyOf(found).length) found = key
    }
  }
  return found
}
let kitCommands = null
if (commandsFile) {
  try {
    const read = JSON.parse(fs.readFileSync(commandsFile, 'utf8'))
    const listed = Array.isArray(read) ? read : read?.commands
    kitCommands = (Array.isArray(listed) ? listed : []).map((entry) => (typeof entry === 'string' ? entry : entry?.id)).filter((id) => typeof id === 'string')
  } catch (error) {
    fail('--commands', `cannot be read as JSON: ${error.message}`)
  }
}
for (const [key] of editorOnlyEntries) {
  const namespace = familyOf(key)
  if (!namespace) continue
  if (kitCommands === null) {
    warn(`agent.editorOnly.${key}`, `a family key; pass --commands <file> to check that it names at least one of the kit's commands ${PLATFORM('K21')}`)
  } else if (!kitCommands.some((command) => command.startsWith(`${namespace}.`) && command.length > namespace.length + 1)) {
    fail(`agent.editorOnly.${key}`, `names no command of the kit: none begins with "${namespace}." ${PLATFORM('K21')}`)
  }
}
for (const command of catalogue ?? []) {
  const key = typeof command === 'string' ? closedBy(command) : null
  if (key) fail(`agent.editorOnly.${key}`, `closes "${command}", which agent/commands.json offers the agent: a command is offered or closed, not both ${PLATFORM('K21')}`)
}
const exportCommands = new Map()
if (agentExport) exportCommands.set(agentExport, 'agent.export.command')
for (const exported of manifest.exports ?? []) {
  if (typeof exported.command === 'string' && !exportCommands.has(exported.command)) exportCommands.set(exported.command, `exports.${exported.extension}.command`)
}
for (const [command, where] of exportCommands) {
  const why = notAgentFacing(command)
  if (why) warn(where, `"${command}" is not an agent-facing command: ${why} ${PLATFORM('K21')}`)
}

// Comment commands (M23): they write comment threads, which the KDM schema declares; never the
// history or a file command, which a commenter's read-only session refuses whatever the list says.
const commentCommands = manifest.collaboration?.comments?.commands
if (Array.isArray(commentCommands)) {
  if (!manifest.model) fail('collaboration.comments', `comment commands need a KDM schema (model) ${PLATFORM('M23')}`)
  if (modelSchema && !(modelSchema.types?.CommentThread && modelSchema.types?.Comment)) {
    fail('collaboration.comments', `the schema declares no CommentThread and Comment types for its comment commands ${PLATFORM('M23')}`)
  }
  for (const id of commentCommands) {
    if (typeof id === 'string' && (/^(edit\.)?(undo|redo)$/.test(id) || id.startsWith('file.'))) {
      fail('collaboration.comments.commands', `"${id}" is not a comment command: the history and file commands stay refused for a commenter ${PLATFORM('M23')}`)
    }
  }
  // The objects a comment is made of besides the comment types (a PDF annotation on its page): types
  // and fields of the schema, never the comment types themselves.
  const commentObjects = manifest.collaboration?.comments?.objects
  if (commentObjects && typeof commentObjects === 'object' && !Array.isArray(commentObjects) && modelSchema) {
    for (const [type, fields] of Object.entries(commentObjects)) {
      const at = `collaboration.comments.objects.${type}`
      if (type === 'CommentThread' || type === 'Comment') fail(at, `the comment types need no entry: a comment command writes them anyway ${PLATFORM('M23')}`)
      else if (!modelSchema.types?.[type]) fail(at, `is not a type of the KDM schema ${PLATFORM('M23')}`)
      else for (const field of Array.isArray(fields) ? fields : []) if (!modelSchema.types[type].fields?.[field]) fail(at, `"${field}" is not a field of ${type} in the KDM schema ${PLATFORM('M23')}`)
    }
  }
}

// KitCommon 1.0 (CM1, CM2): exemptions belong to a declared set, one entry per rule; whether the
// kit meets the set's rules is tools/check-common.mjs's to say.
if (Array.isArray(manifest.commonExempt)) {
  if (manifest.common === undefined) fail('commonExempt', `lists exemptions from KitCommon, but the kit does not declare "common": "1.0" ${PLATFORM('K26, CM2')}`)
  const rules = manifest.commonExempt.map((entry) => entry?.rule)
  for (const [index, rule] of rules.entries()) {
    if (typeof rule !== 'string') continue
    const group = rule.match(/^CM-[FCST]/)?.[0]
    if (group && rule !== group && rules.includes(group)) fail(`commonExempt[${index}]`, `"${rule}" is inside the group ${group}, which is exempt already ${PLATFORM('K26, CM2')}`)
  }
}

/** The files under `folder`, as paths there. */
function filesUnder(folder) {
  if (!fs.existsSync(folder)) return []
  return fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
}

/** A piece of a file that is found again where the file was compiled in: a linker keeps a run of bytes that are not zeros whole. */
function pieceOf(bytes) {
  const size = 64
  for (let at = bytes.length >> 1; at + size <= bytes.length; at += size) {
    const piece = bytes.subarray(at, at + size)
    if (new Set(piece).size > size / 4 && !piece.includes(Buffer.alloc(4))) return piece
  }
  return bytes
}

/**
 * The sizes of the font files compiled into `bytes`: each begins with a table directory, whose entries say how far it
 * reaches. An engine's own code names the tables too, so a directory counts only when every entry of it is a table's
 * (a printable tag, a place after the directory, inside `bytes`).
 */
function fontsIn(bytes) {
  const found = new Map()
  for (const outlines of ['glyf', 'CFF ', 'CFF2']) {
    for (let at = bytes.indexOf(outlines); at >= 0; at = bytes.indexOf(outlines, at + 4)) {
      for (let entry = 0; entry < 64; entry++) {
        const start = at - 12 - entry * 16
        if (start < 0) break
        const tables = bytes.readUInt16BE(start + 4)
        const directory = 12 + tables * 16
        if (![0x00010000, 0x4f54544f, 0x74727565].includes(bytes.readUInt32BE(start)) || tables <= entry || tables > 64 || start + directory > bytes.length) continue
        const ends = Array.from({ length: tables }, (_, table) => {
          const head = start + 12 + table * 16
          const offset = bytes.readUInt32BE(head + 8)
          const end = offset + bytes.readUInt32BE(head + 12)
          const isTable = /^[ -~]{4}$/.test(bytes.toString('latin1', head, head + 4)) && offset >= directory && start + end <= bytes.length
          return isTable ? end : Infinity
        })
        if (Math.max(...ends) === Infinity) continue
        found.set(start, Math.max(...ends))
        break
      }
    }
  }
  return [...found.values()]
}

/** The files a kit brings (docs/standards/kit-resources.md), in the folder the page is served from: its lock and, by their content, those the lock lists. */
function checkResources(page) {
  const RS = (rule) => `(kit resources ${rule})`
  const FONT = /\.(ttf|otf|ttc|otc|woff2?)$/i
  /** What the fonts an engine has before the first file is there may take together (RS6). */
  const FIRST_FONTS = 1536 * 1024
  for (const name of filesUnder(page)) {
    if (FONT.test(name) && !name.startsWith('resources/')) fail(name, `a font is a file of the kit's resources ${RS('RS1')}`)
  }
  const wasm = filesUnder(moduleDir).filter((name) => name.endsWith('.wasm'))
  const engine = Buffer.concat(wasm.map((name) => fs.readFileSync(path.join(moduleDir, name))))
  const kept = filesUnder(path.join(page, 'resources'))
  const lockFile = path.join(page, LOCK_FILE)
  const files = fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile, 'utf8')).files : []
  const groups = groupsOf(manifest)
  const groupOf = (file) => file.path.split('/').slice(0, 2).join('/')
  for (const { group, install } of groups) {
    const listed = files.filter((file) => groupOf(file) === group)
    if (!listed.length) fail(LOCK_FILE, `lists no file of ${group}, which kit.json names ${RS('RS2')}`)
    else if (listed.some((file) => file.install !== install)) fail(LOCK_FILE, `has ${group} installed otherwise than kit.json says ${RS('RS2')}`)
  }
  for (const file of files) {
    if (!groups.some(({ group }) => group === groupOf(file))) fail(LOCK_FILE, `lists ${file.path}, and kit.json does not name its group ${RS('RS2')}`)
    if (!kept.includes(nameOf(file))) {
      fail(`resources/${nameOf(file)}`, `is not there: it is ${file.path} ${RS('RS2')}`)
      continue
    }
    const bytes = fs.readFileSync(path.join(page, 'resources', nameOf(file)))
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== file.sha256) fail(`resources/${nameOf(file)}`, `has not the content its name says ${RS('RS2')}`)
    if (!file.license) continue
    if (!files.some(({ path }) => path === file.license.text)) fail(LOCK_FILE, `${file.path} has no licence text in it ${RS('RS3')}`)
    // A font may be one the engine begins with too: those are counted below.
    if (!FONT.test(file.path) && bytes.length > 0 && engine.includes(pieceOf(bytes))) fail(file.path, `is compiled into the engine too ${RS('RS5')}`)
  }
  const names = new Set(files.map(nameOf))
  for (const name of kept) {
    if (!names.has(name)) fail(`resources/${name}`, `${LOCK_FILE} does not list it ${RS('RS2')}`)
  }
  const fonts = fontsIn(engine)
  if (fonts.reduce((sum, size) => sum + size, 0) > FIRST_FONTS) {
    const sizes = fonts.sort((a, b) => b - a).map((size) => Math.round(size / 1024)).join(', ')
    fail('engine', `fonts of ${sizes} KB are compiled into ${wasm.join(', ')}, over ${FIRST_FONTS / 1024} KB together; the others are files of the kit's resources ${RS('RS6')}`)
  }
}

// A brand color must read well (U5b). The same math as packages/kit-editor/src/brand.ts.
const luminance = (hex) => {
  const value = parseInt(hex.slice(1), 16)
  const channel = (v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
  return 0.2126 * channel((value >> 16) & 255) + 0.7152 * channel((value >> 8) & 255) + 0.0722 * channel(value & 255)
}
const contrast = (a, b) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}
const HEX = /^#[0-9a-fA-F]{6}$/
const brand = manifest.ui?.brand
if (brand && HEX.test(brand.light ?? '') && HEX.test(brand.dark ?? '')) {
  if (contrast(brand.light, '#ffffff') < 4.5) fail('ui.brand.light', `needs at least 4.5:1 with white text (has ${contrast(brand.light, '#ffffff').toFixed(2)}) ${PLATFORM('U5b')}`)
  if (contrast(brand.dark, '#000000') < 4.5) fail('ui.brand.dark', `needs at least 4.5:1 with black text (has ${contrast(brand.dark, '#000000').toFixed(2)}) ${PLATFORM('U5b')}`)
  for (const surface of ['#1b1e23', '#323232']) {
    if (contrast(brand.dark, surface) < 3) fail('ui.brand.dark', `needs at least 3:1 on the dark surface ${surface} (has ${contrast(brand.dark, surface).toFixed(2)}) ${PLATFORM('U5b')}`)
  }
}

if (moduleDir && manifest.engine) {
  const sdk = await import(pathToFileURL(path.join(moduleDir, `${manifest.engine.module}.js`)).href)
  if (manifest.engine.runtime === 'ts-worker') {
    // A TypeScript engine prepares itself from its folder; in Node it reads its files through `read`.
    const base = pathToFileURL(moduleDir + path.sep).href
    if (typeof sdk.default === 'function') await sdk.default({ base, read: async (name) => new Uint8Array(fs.readFileSync(path.join(moduleDir, name))) })
  } else {
    await sdk.default({ module_or_path: fs.readFileSync(path.join(moduleDir, `${manifest.engine.module}_bg.wasm`)) })
  }
  const Document = sdk[manifest.engine.class]
  if (!Document) fail('engine.class', `${manifest.engine.module} exports no ${manifest.engine.class}`)
  else {
    const version = typeof Document.contractVersion === 'function' ? Document.contractVersion() : 1
    // A contract 2 engine keeps contract 1's members, so engines built for contract 1 hosts still
    // answer 1; its session members are what make it contract 2.
    const accepted = manifest.engine.contract === 2 ? [1, 2] : [manifest.engine.contract]
    if (!accepted.includes(version)) fail('engine.contract', `the module implements contract ${version} ${PLATFORM('K3')}`)
    if (manifest.engine.contract === 2) {
      if (typeof Document.openWithKdmState !== 'function') fail('engine.contract', `a contract 2 module has a static openWithKdmState ${PLATFORM('K3')}`)
      for (const member of ['version', 'exportChanges', 'importChanges', 'snapshot', 'executeAs']) {
        if (typeof Document.prototype[member] !== 'function') fail('engine.contract', `a contract 2 module has ${member} ${PLATFORM('K3')}`)
      }
      // What `export_kit_session!` adds: drafts (merge, compare), restore, receipts and the object
      // model. A hand-written surface without them loads, and its editor silently loses them.
      for (const member of CONTRACT_2_SESSION) {
        if (typeof Document.prototype[member] !== 'function') fail('engine.contract', `a contract 2 module has ${member}, as export_kit_session! writes it ${PLATFORM('K3a')}`)
      }
    }
    // The instantiation members, which export_kit_document! writes: instantiateFormat (engine rule
    // E23, K3b) and forkFile (KitTemplates 1.0 TI1: the page forks a template before it
    // instantiates it, and does neither without both). A kit with a template format, or one whose
    // executable serves template.instantiate, fails without one; for the others a missing member is
    // a warning until every kit is built on an SDK that writes it.
    for (const [member, rule] of [['instantiateFormat', 'K3b, E23'], ['forkFile', 'K3b, TI1']]) {
      if (typeof Document[member] === 'function') continue
      const message = `the module has no static ${member}, as export_kit_document! writes it ${PLATFORM(rule)}`
      if (templateFormats.length || serves('template.instantiate')) fail('engine.class', message)
      else warn('engine.class', message)
    }
    // The engine-tools capability is a fixed set of members (docs/platform/kits/ui.md, U8a).
    if ((manifest.capabilities ?? []).includes('engine-tools')) {
      for (const member of ['tools', 'tool', 'selectTool', 'pointer', 'toolKey', 'toolText', 'toolState']) {
        if (typeof Document.prototype[member] !== 'function') fail('capabilities.engine-tools', `the module has no ${member} ${PLATFORM('U8a')}`)
      }
    }
    for (const extra of Object.keys(manifest.extras ?? {})) {
      if (typeof Document.prototype[extra] !== 'function') fail(`extras.${extra}`, `the module has no such method ${PLATFORM('K6')}`)
    }
  }
}

if (moduleDir) checkResources(path.dirname(moduleDir))

for (const message of warnings) console.log(`WARN ${message}`)
if (failures.length) {
  for (const message of failures) console.log(`FAIL ${message}`)
  console.log(`${path.basename(file)}: ${failures.length} problem(s)`)
  process.exit(1)
}
console.log(
  `PASS ${manifest.id} ${manifest.version}: KHP ${manifest.khp} manifest, tier ${level} claimed (khp check tests it), and Kition platform fields${moduleDir ? '; matches its module' : ''}`,
)

// Kition platform conformance levels (docs/platform/kits/levels.md), not KHP tiers, as far as a
// manifest shows them. L1 needs check_contract and tools/check-sdk.mjs too, L4 the kit in
// @kition/dsh-kits (plugins/deepseek-harness/kition-kits, which serves every published kit:
// published-kits.json), and L5 the kit's import/export round trip tests.
const levels = ['L1']
const notes = []
if (manifest.ui && (manifest.creates ?? []).length) levels.push('L2')
else notes.push('L2 needs ui and creates')
if (levels.includes('L2') && manifest.agent) levels.push('L3')
else if (levels.includes('L2')) notes.push('L3 needs agent')
if (levels.includes('L3')) notes.push('L4 needs the kit published in @kition/dsh-kits (published-kits.json; not checked here)')
// The object model's typings are generated from the schema into @kition/script's kits/ (L5).
const typings = manifest.objectModel ? path.join(root, 'packages', 'script', 'kits', `${manifest.objectModel.namespace.toLowerCase()}.ts`) : null
if (contract === 2 && modelSchema && typings && !fs.existsSync(typings)) {
  notes.push(`L5 needs object model typings generated into packages/script/kits/${path.basename(typings)}`)
} else if (contract === 2 && modelSchema && manifest.objectModel) {
  levels.push('L5')
} else notes.push('L5 needs engine contract 2, a KDM schema, and an object model namespace (platform K10 to K14)')
console.log(`PLATFORM LEVELS ${levels.join(' ')}${notes.length ? ` (${notes.join('; ')})` : ''}`)
