import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const example = JSON.parse(fs.readFileSync(path.join(root, 'examples/grid-kit/kit.json'), 'utf8'))

function check(ui) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-manifest-'))
  const file = path.join(dir, 'kit.json')
  fs.writeFileSync(file, JSON.stringify({ ...example, ui: { ...example.ui, mode: 'embedded', entry: 'ui/index.html', ...ui } }))
  const result = spawnSync(process.execPath, [path.join(root, 'tools/check-manifest.mjs'), file], { encoding: 'utf8' })
  fs.rmSync(dir, { recursive: true, force: true })
  return { code: result.status, out: result.stdout }
}

describe('check-manifest ui.brand', () => {
  it('accepts a brand with enough contrast', () => {
    expect(check({ brand: { light: '#2b5fd9', dark: '#6b9bff' } }).code).toBe(0)
  })

  it('refuses a malformed color', () => {
    const result = check({ brand: { light: 'blue', dark: '#6b9bff' } })
    expect(result.code).toBe(1)
    expect(result.out).toContain('ui.brand.light')
  })

  it('refuses a light brand that white text cannot read on', () => {
    const result = check({ brand: { light: '#e08a00', dark: '#ffb340' } })
    expect(result.code).toBe(1)
    expect(result.out).toContain('white text')
  })

  it('refuses a dark brand too dim on dark surfaces', () => {
    const result = check({ brand: { light: '#2b5fd9', dark: '#2b2bff' } })
    expect(result.code).toBe(1)
    expect(result.out).toContain('ui.brand.dark')
  })
})

describe('check-manifest ui.display', () => {
  it('accepts a default display mode', () => {
    for (const display of ['menus', 'classic']) expect(check({ display }).code).toBe(0)
  })

  it('refuses anything but Menus or Classic as the default, Single line and Focus included (platform U5c)', () => {
    for (const display of ['line', 'focus', 'ribbon']) {
      const result = check({ display })
      expect(result.code).toBe(1)
      expect(result.out).toContain('ui.display')
    }
  })
})

function checkManifest(manifest) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-manifest-'))
  const file = path.join(dir, 'kit.json')
  fs.writeFileSync(file, JSON.stringify(manifest))
  const result = spawnSync(process.execPath, [path.join(root, 'tools/check-manifest.mjs'), file], { encoding: 'utf8' })
  fs.rmSync(dir, { recursive: true, force: true })
  return { code: result.status, out: result.stdout }
}

describe('check-manifest headless.features', () => {
  const headless = (features) => checkManifest({ ...example, headless: { executable: 'kit-grid', protocol: 'kition-kit/1', features } })

  it('accepts the object model features', () => {
    expect(headless(['model.describe', 'model.batch', 'view.describe']).code).toBe(0)
  })

  it('refuses a malformed or repeated feature', () => {
    const malformed = headless(['Model Describe'])
    expect(malformed.code).toBe(1)
    expect(malformed.out).toContain('headless.features[0]')
    expect(headless(['model.batch', 'model.batch']).code).toBe(1)
  })
})

describe('check-manifest headless.capabilities (platform K22)', () => {
  const headless = (fields) => checkManifest({ ...example, headless: { executable: 'kit-grid', protocol: 'kition-kit/1', ...fields } })

  it('accepts document-text', () => {
    expect(headless({ capabilities: ['document-text'] }).code).toBe(0)
  })

  it('refuses an unknown or repeated capability', () => {
    const unknown = headless({ capabilities: ['file.text'] })
    expect(unknown.code).toBe(1)
    expect(unknown.out).toContain('headless.capabilities[0]')
    expect(headless({ capabilities: ['document-text', 'document-text'] }).code).toBe(1)
  })

  it('refuses file.text listed as a feature, naming the capability', () => {
    const result = headless({ features: ['file.text'] })
    expect(result.code).toBe(1)
    expect(result.out).toContain('document-text in headless.capabilities')
  })
})

/** Writes `manifest` and the given side files to a new folder and checks it; `args` follow the path. */
function checkFolder(manifest, files = {}, args = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-manifest-'))
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content))
  }
  fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify(manifest))
  const result = spawnSync(process.execPath, [path.join(root, 'tools/check-manifest.mjs'), path.join(dir, 'kit.json'), ...args.map((arg) => arg.replace('$DIR', dir))], { encoding: 'utf8' })
  fs.rmSync(dir, { recursive: true, force: true })
  return { code: result.status, out: result.stdout }
}

describe('check-manifest engine contract 2 (platform K10 to K14)', () => {
  const schema = { kdm: 1, kit: example.id, schemaVersion: 3, root: 'Grid', types: { Grid: { fields: { cells: { kind: 'map' } } } } }
  const v2 = {
    ...example,
    distribution: 'plugin',
    engine: { ...example.engine, runtime: 'rust-wasm', contract: 2 },
    capabilities: [...(example.capabilities ?? []), 'kdm'],
    model: { schema: 'model/schema.json', schemaVersion: 3 },
    collaboration: { merge: ['grid'], leases: ['cell:{objectId}', '*'], serverValidation: false },
    // A namespace with generated typings in packages/script/kits/ (L5).
    objectModel: { namespace: 'Note' },
  }

  it('accepts a contract 2 manifest under KHP 202612 and reports platform level L5', () => {
    const result = checkFolder(v2, { 'model/schema.json': schema })
    expect(result.out).toContain('PASS example.grid 0.1.0: KHP 202612 manifest, tier basic claimed')
    expect(result.code).toBe(0)
    expect(result.out).toMatch(/PLATFORM LEVELS L1 .*L5\b/)
    expect(result.out.match(/LEVELS ([L0-9 ]+)/)?.[1].trim().split(' ')).toEqual(['L1', 'L2', 'L3', 'L5'])
  })

  it('refuses a host-drawn editor (K8)', () => {
    const result = checkFolder({ ...v2, ui: { ...example.ui, mode: 'host' } }, { 'model/schema.json': schema })
    expect(result.code).toBe(1)
    expect(result.out).toContain('ui.mode')
  })

  it('accepts an embedded UI, whatever the KHP version', () => {
    const result = checkFolder({ ...v2, ui: { ...example.ui, mode: 'embedded', entry: 'ui/index.html' } }, { 'model/schema.json': schema })
    expect(result.code).toBe(0)
  })

  it('refuses the old field name standard, with no alias (K2)', () => {
    const { khp, ...rest } = v2
    const result = checkFolder({ ...rest, standard: khp }, { 'model/schema.json': schema })
    expect(result.code).toBe(1)
    expect(result.out).toContain('FAIL (root): missing "khp"')
    expect(result.out).toContain('FAIL standard: is not a manifest field')
  })

  it('accepts six-digit KHP months at both ends of the year (K2)', () => {
    for (const khp of ['202601', '202612']) {
      const result = checkFolder({ ...v2, khp }, { 'model/schema.json': schema })
      expect(result.code).toBe(0)
      expect(result.out).toContain(`KHP ${khp} manifest`)
    }
  })

  it('refuses invalid months and non-month KHP versions (K2)', () => {
    for (const khp of ['2.0', '1', 'KHP 1.0', '1.0', '202600', '202613', '20261', '2026120', 202612]) {
      const result = checkFolder({ ...v2, khp }, { 'model/schema.json': schema })
      expect(result.code).toBe(1)
      expect(result.out).toContain('FAIL khp:')
    }
  })

  it('ties the kdm capability to engine contract 2, not to khp (platform K10)', () => {
    const noKdm = checkFolder({ ...v2, capabilities: [] }, { 'model/schema.json': schema })
    expect(noKdm.out).toContain('FAIL capabilities: an engine contract 2 kit lists the kdm capability (platform K10)')
    const contract1 = checkFolder({ ...v2, engine: { ...v2.engine, contract: 1 } }, { 'model/schema.json': schema })
    expect(contract1.out).toContain('FAIL engine.contract: the kdm capability needs engine contract 2 (platform K10)')
  })

  it('accepts a KDM schema on an engine contract 1 kit, without L5', () => {
    const { collaboration, objectModel, ...rest } = v2
    void collaboration, objectModel
    const result = checkFolder({ ...rest, engine: { ...v2.engine, contract: 1 }, capabilities: [] }, { 'model/schema.json': schema })
    expect(result.code).toBe(0)
    expect(result.out).toContain('L5 needs engine contract 2, a KDM schema, and an object model namespace (platform K10 to K14)')
  })

  it('refuses a contract 2 manifest without its model, collaboration, or namespace', () => {
    const { model, collaboration, objectModel, distribution, ...bare } = v2
    void model, collaboration, objectModel, distribution
    const result = checkFolder(bare)
    expect(result.code).toBe(1)
    for (const field of ['model', 'collaboration', 'objectModel', 'distribution']) expect(result.out).toContain(`FAIL ${field}:`)
    expect(result.out).toContain('an engine contract 2 kit names its KDM schema (platform K12)')
  })

  it('checks the schema file against the manifest', () => {
    expect(checkFolder(v2).out).toContain('does not exist')
    expect(checkFolder(v2, { 'model/schema.json': { ...schema, schemaVersion: 2 } }).out).toContain('the schema file says 2')
    expect(checkFolder(v2, { 'model/schema.json': { ...schema, kit: 'kit.other' } }).out).toContain('belongs to "kit.other"')
  })

  it('needs generated typings for L5', () => {
    const result = checkFolder({ ...v2, objectModel: { namespace: 'Grid' } }, { 'model/schema.json': schema })
    expect(result.code).toBe(0)
    expect(result.out).toContain('L5 needs object model typings generated into packages/script/kits/grid.ts')
  })

  it('accepts comment commands over a schema with the comment types, and refuses the history, file commands, or no comment types', () => {
    const commented = { ...schema, types: { ...schema.types, CommentThread: { fields: {} }, Comment: { fields: {} } } }
    const comments = (commands) => ({ ...v2, collaboration: { ...v2.collaboration, comments: { commands } } })
    expect(checkFolder(comments(['comment.add', 'comment.reply']), { 'model/schema.json': commented }).code).toBe(0)
    const history = checkFolder(comments(['comment.add', 'edit.undo', 'file.save']), { 'model/schema.json': commented })
    expect(history.code).toBe(1)
    expect(history.out).toContain('"edit.undo" is not a comment command')
    expect(history.out).toContain('"file.save" is not a comment command')
    expect(checkFolder(comments(['comment.add']), { 'model/schema.json': schema }).out).toContain('no CommentThread and Comment types')
    expect(checkFolder(comments(['comment']), { 'model/schema.json': commented }).out).toContain('collaboration.comments.commands[0]')
    const { model, ...unmodelled } = comments(['comment.add'])
    void model
    expect(checkFolder({ ...unmodelled, engine: { ...v2.engine, contract: 1 }, capabilities: [] }).out).toContain('comment commands need a KDM schema (model) (platform M23)')
  })

  it('accepts the objects a comment is made of besides the comment types, as types and fields of the schema (comments-by-hand-1216 shared-2)', () => {
    const commented = { ...schema, types: { ...schema.types, CommentThread: { fields: {} }, Comment: { fields: {} }, Annotation: { fields: { body: { kind: 'text' } } } } }
    const objects = (declared) => ({ ...v2, collaboration: { ...v2.collaboration, comments: { commands: ['comment.add'], objects: declared } } })
    expect(checkFolder(objects({ Annotation: ['body'] }), { 'model/schema.json': commented }).code).toBe(0)
    const wrong = checkFolder(objects({ Annotation: ['color'], Link: ['url'], Comment: ['body'] }), { 'model/schema.json': commented })
    expect(wrong.code).toBe(1)
    expect(wrong.out).toContain('"color" is not a field of Annotation')
    expect(wrong.out).toContain('collaboration.comments.objects.Link')
    expect(wrong.out).toContain('the comment types need no entry')
    expect(checkFolder(objects({ Annotation: 'body' }), { 'model/schema.json': commented }).code).toBe(1)
  })

  it('loads a ts-worker engine with --module: prepared from its folder, then checked like a wasm one', () => {
    const tsWorker = { ...v2, distribution: 'default', capabilities: ['kdm'], engine: { ...v2.engine, runtime: 'ts-worker' } }
    const session = ['version', 'exportChanges', 'importChanges', 'snapshot', 'executeAs', 'mergeChanges', 'compareChanges', 'restoreState', 'changesSince', 'modelReply', 'modelBatch', 'modelDescribe']
    const members = session.map((name) => `${name}() {}`).join(' ')
    const engine = (extra) => `
      import fs from 'node:fs'
      let ready = false
      export default async function prepare({ base, read }) { ready = (await read('data.bin')).length === 3 && base.startsWith('file:') }
      export class ${v2.engine.class} { static contractVersion() { if (!ready) throw new Error('not prepared'); return 1 } static openWithKdmState() {} ${members} ${extra} }
    `
    const files = (extra = '') => ({ 'model/schema.json': schema, [`engine/${v2.engine.module}.js`]: engine(extra), 'engine/data.bin': 'abc' })
    const extras = Object.keys(v2.extras ?? {}).map((name) => `${name}() {}`).join(' ')
    const passed = checkFolder(tsWorker, files(extras), ['--module', '$DIR/engine'])
    expect(passed.out).toContain('matches its module')
    expect(passed.code).toBe(0)
    const missing = checkFolder({ ...tsWorker, engine: { ...tsWorker.engine, class: 'OtherDocument' } }, files(extras), ['--module', '$DIR/engine'])
    expect(missing.out).toContain('exports no OtherDocument')
  })

  it('refuses a contract 2 module without the drafts, restore, receipt and object-model members (K3a)', () => {
    const tsWorker = { ...v2, distribution: 'default', capabilities: ['kdm'], engine: { ...v2.engine, runtime: 'ts-worker' } }
    const exchange = ['version', 'exportChanges', 'importChanges', 'snapshot', 'executeAs']
    const engine = (names) => `export class ${v2.engine.class} { static contractVersion() { return 2 } static openWithKdmState() {} ${names.map((name) => `${name}() {}`).join(' ')} }`
    const extras = Object.keys(v2.extras ?? {})
    const handWritten = checkFolder(tsWorker, { 'model/schema.json': schema, [`engine/${v2.engine.module}.js`]: engine([...exchange, ...extras, 'modelBatch', 'modelDescribe']) }, ['--module', '$DIR/engine'])
    expect(handWritten.code).toBe(1)
    for (const member of ['mergeChanges', 'compareChanges', 'restoreState', 'changesSince', 'modelReply']) expect(handWritten.out).toContain(`a contract 2 module has ${member}`)
    expect(handWritten.out).not.toContain('a contract 2 module has modelBatch')
  })

  it('accepts collaboration without merge classes, as the manifest reference writes it, and still checks listed ones (platform K13)', () => {
    const leasesOnly = checkFolder({ ...v2, collaboration: { leases: [] } }, { 'model/schema.json': schema })
    expect(leasesOnly.out).toContain('PASS example.grid 0.1.0: KHP 202612 manifest, tier basic claimed')
    expect(leasesOnly.out).not.toContain('collaboration')
    expect(leasesOnly.code).toBe(0)
    const listed = checkFolder({ ...v2, collaboration: { merge: ['structured', 'overlay'], leases: [] } }, { 'model/schema.json': schema })
    expect(listed.code).toBe(0)
  })

  it('refuses an unknown merge class and a malformed lease scope', () => {
    const result = checkFolder({ ...v2, collaboration: { merge: ['magic'], leases: ['layer {id}'] } }, { 'model/schema.json': schema })
    expect(result.out).toContain('collaboration.merge[0]')
    expect(result.out).toContain('is not a scope pattern')
  })
})

describe('check-manifest KHP 202612 fields', () => {
  const agentReady = {
    ...example,
    level: 'agent-ready',
    agent: { ...example.agent, drafts: true, objectModel: true, layout: false },
    headless: { executable: 'kit-grid', protocol: 'kition-kit/1', features: ['file.check', 'model.describe', 'model.batch'] },
  }

  it('names KHP rules and platform rules apart', () => {
    const result = checkManifest({ ...example, creates: [{ ...example.creates[0], extension: 'png' }], ui: { ...example.ui, brand: { light: '#e08a00', dark: '#ffb340' } } })
    expect(result.code).toBe(1)
    expect(result.out).toContain('is not a format the kit edits (KHP K4)')
    expect(result.out).toContain('(platform U5b)')
  })

  it('accepts the format roles edit and view, and refuses read', () => {
    const formats = (role) => [...example.formats, { id: 'grid-import', extensions: ['csv'], role }]
    expect(checkManifest({ ...example, formats: formats('view') }).code).toBe(0)
    const read = checkManifest({ ...example, formats: formats('read') })
    expect(read.code).toBe(1)
    expect(read.out).toContain('formats[1].role')
  })

  it('accepts the three tiers and refuses another (K19)', () => {
    for (const level of ['basic', 'agent-ready', 'agent-ready-complete']) {
      const result = checkFolder({ ...agentReady, level }, { 'agent/checks.json': [], 'agent/guide.md': '# Grid' })
      expect(result.out).toContain(`tier ${level} claimed`)
      expect(result.code).toBe(0)
    }
    const unknown = checkManifest({ ...example, level: 'gold' })
    expect(unknown.code).toBe(1)
    expect(unknown.out).toContain('FAIL level:')
  })

  it('reads a missing level as basic', () => {
    expect(checkManifest(example).out).toContain('tier basic claimed')
  })

  it('needs agent, objectModel, and layout from an agent-ready kit (K16)', () => {
    const { agent, ...noAgent } = agentReady
    void agent
    expect(checkFolder(noAgent).out).toContain('FAIL agent: a kit that claims agent-ready names its tool prefix in agent.prefix (KHP K16)')
    const unsaid = checkFolder({ ...agentReady, agent: { prefix: 'grid', tools: 'document' } })
    expect(unsaid.code).toBe(1)
    expect(unsaid.out).toContain('FAIL agent.objectModel:')
    expect(unsaid.out).toContain('FAIL agent.layout:')
  })

  it('checks agent.objectModel against the headless object model features', () => {
    const claimed = checkManifest({ ...example, agent: { ...example.agent, objectModel: true }, headless: { ...agentReady.headless, features: ['file.check'] } })
    expect(claimed.out).toContain('FAIL agent.objectModel: is true, but headless.features lacks model.describe and model.batch (KHP K16), (platform K9)')
    const hidden = checkFolder({ ...agentReady, agent: { ...agentReady.agent, objectModel: false } }, { 'agent/checks.json': [] })
    expect(hidden.out).toContain('so the object model tools are offered: say true (KHP K16)')
  })

  it('warns about what the package and the proposed platform rules still need', () => {
    const result = checkFolder({ ...agentReady, agent: { ...agentReady.agent, layout: true }, headless: { ...agentReady.headless, features: ['model.describe', 'model.batch'] } })
    expect(result.code).toBe(0)
    expect(result.out).toContain('WARN agent/checks.json: not beside kit.json')
    expect(result.out).toContain('(KHP K17)')
    expect(result.out).toContain('WARN headless.features: an agent-ready Kition kit serves file.check (platform K16, proposed)')
    expect(result.out).toContain('serves view.layout (platform K16, proposed)')
    const complete = checkFolder({ ...agentReady, level: 'agent-ready-complete' }, { 'agent/checks.json': [] })
    expect(complete.out).toContain('WARN agent/guide.md')
    expect(checkFolder(agentReady, { 'agent/checks.json': [] }).out).not.toContain('WARN')
  })

  it('accepts the files, preview, and opening capabilities, and ties files to its lists (platform K15)', () => {
    const exported = example.exports?.map((item) => item.extension) ?? []
    const files = { read: ['png'], create: [...exported, 'txt'], folders: false, print: true }
    expect(checkManifest({ ...example, capabilities: [...(example.capabilities ?? []), 'files', 'preview-files', 'open-file', 'open-url'], files }).code).toBe(0)
    const unlisted = checkManifest({ ...example, files })
    expect(unlisted.code).toBe(1)
    expect(unlisted.out).toContain('FAIL capabilities: a kit that declares files lists the files capability (platform K15)')
    const undeclared = checkManifest({ ...example, capabilities: [...(example.capabilities ?? []), 'files'] })
    expect(undeclared.out).toContain('FAIL files: a kit that lists the files capability declares what it may ask for (platform K15)')
    const malformed = checkManifest({ ...example, capabilities: [...(example.capabilities ?? []), 'files'], files: { read: ['.png'], write: ['pdf'] } })
    expect(malformed.out).toContain('FAIL files.read[0]')
    expect(malformed.out).toContain('FAIL files.write: is not a manifest field')
  })

  it('needs files.create to cover every export (platform K15)', () => {
    const result = checkManifest({ ...example, exports: [{ extension: 'pdf' }], capabilities: [...(example.capabilities ?? []), 'files'], files: { create: ['png'] } })
    expect(result.code).toBe(1)
    expect(result.out).toContain('FAIL files.create: does not cover the export .pdf (platform K15)')
  })

  it('refuses an unknown agent field', () => {
    const result = checkManifest({ ...example, agent: { ...example.agent, preview: true } })
    expect(result.code).toBe(1)
    expect(result.out).toContain('FAIL agent.preview: is not a manifest field')
  })
})

describe('check-manifest agent.links (KHP K21)', () => {
  const linking = (links) => ({ ...example, agent: { ...example.agent, links } })

  it('accepts agent.links omitted or false, without the links-outside fixture', () => {
    expect(checkFolder(example).code).toBe(0)
    const unlinked = checkFolder(linking(false))
    expect(unlinked.out).not.toContain('FAIL')
    expect(unlinked.code).toBe(0)
  })

  it('refuses an agent.links that is not a boolean', () => {
    for (const links of ['true', 1, null, {}]) {
      const result = checkManifest(linking(links))
      expect(result.code).toBe(1)
      expect(result.out).toContain('FAIL agent.links: must be a boolean')
    }
  })

  it('needs conformance/links-outside.<ext> beside kit.json when agent.links is true, at every tier', () => {
    const missing = checkFolder(linking(true))
    expect(missing.code).toBe(1)
    expect(missing.out).toContain(
      'FAIL conformance/links-outside.grid: not beside kit.json; a kit that declares agent.links: true ships it, and khp check fails phase 11 without it (KHP K21)',
    )
    const shipped = checkFolder(linking(true), { 'conformance/links-outside.grid': '[[../outside-canary.bin]]' })
    expect(shipped.out).not.toContain('FAIL')
    expect(shipped.code).toBe(0)
  })

  it('names the fixture after the first extension of the format the kit edits, as khp check does', () => {
    const formats = [{ id: 'grid-import', extensions: ['csv'], role: 'view' }, ...example.formats]
    const viewOnly = checkFolder({ ...linking(true), formats }, { 'conformance/links-outside.csv': 'a,b' })
    expect(viewOnly.code).toBe(1)
    expect(viewOnly.out).toContain('FAIL conformance/links-outside.grid:')
    expect(checkFolder({ ...linking(true), formats }, { 'conformance/links-outside.grid': 'a' }).code).toBe(0)
  })
})

// Regression: regressions/issue-export-command-sources. The kit's self-test used to run each
// exports[].command while <prefix>_export runs agent.export.command; Photo and Motion named
// different commands in the two places, and Photo's was not one the agent may run.
describe('check-manifest export commands (platform K21)', () => {
  const exporting = (exports, agent = {}) => ({ ...example, exports, agent: { ...example.agent, ...agent } })
  const png = (command) => ({ extension: 'png', mime: 'image/png', command })

  // regressions/issue-export-command-optional: an export entry is { extension, mime? } (KHP K5);
  // agent.export.command is the one export command (K21), and nothing reads exports[].command.
  it('accepts exports without a command, the form K5 gives them', () => {
    const result = checkManifest(exporting([{ extension: 'png', mime: 'image/png' }, { extension: 'jpg' }], { export: { command: 'file.exportBytes', data: 'data' } }))
    expect(result.out).not.toContain('FAIL')
    expect(result.out).not.toContain('WARN')
    expect(result.code).toBe(0)
  })

  it('accepts one export command named in both places', () => {
    const result = checkManifest(exporting([png('file.exportBytes')], { export: { command: 'file.exportBytes', data: 'data' } }))
    expect(result.code).toBe(0)
    expect(result.out).not.toContain('WARN')
  })

  it('warns when exports[].command and agent.export.command disagree for a format', () => {
    const result = checkManifest(exporting([png('file.export.quickExport'), { extension: 'jpg', command: 'file.exportImage' }], { export: { command: 'file.exportImage', data: 'data' } }))
    expect(result.code).toBe(0)
    expect(result.out).toContain(
      'WARN exports.png.command: "file.export.quickExport", but agent.export.command is "file.exportImage": grid_export and the kit\'s self-test run file.exportImage for .png, and nothing reads exports[].command: omit it (platform K21)',
    )
    expect(result.out).not.toContain('WARN exports.jpg')
    expect(result.out).toContain('WARN exports: name 2 commands (file.export.quickExport, file.exportImage), but agent.export runs one command for every format')
  })

  it('warns when the formats name several export commands, which agent.export cannot follow', () => {
    const result = checkManifest(exporting([{ extension: 'html', command: 'file.exportHtml' }, { extension: 'pdf', command: 'file.exportPdf' }]))
    expect(result.code).toBe(0)
    expect(result.out).toContain('WARN exports: name 2 commands (file.exportHtml, file.exportPdf), but agent.export runs one command for every format: give them one command that switches on format (platform K21)')
  })

  it('takes false in agent.editorOnly only for a command or parameter Kition closes to agents by default', () => {
    const opened = checkManifest(exporting([png()], { editorOnly: { 'file.render': false, 'file.inspect': 'example_inspect', 'comment.add#created': false, 'edit.undo#scope': false } }))
    expect(opened.out).not.toContain('FAIL')
    for (const editorOnly of [{ 'shape.insert': false }, { 'file.properties': false }, { 'comment.add#name': false }, { 'comment.add#body': false }, { 'edit.undo#steps': false }, { 'file.render': true }, { 'file.render': '' }]) {
      const refused = checkManifest(exporting([png()], { editorOnly }))
      expect(refused.code).not.toBe(0)
      expect(refused.out).toContain(`agent.editorOnly.${Object.keys(editorOnly)[0]}`)
    }
  })

  it('lets no kit open who a comment is by', () => {
    for (const key of ['comment.add#author', 'comment.add#name', 'comment.reply#author', 'comment.reply#name', 'comment.edit#author', 'comment.resolve#author', 'comment.resolve#name', 'comment.move#author', 'comment.delete#author', 'comment.mark#name', 'comment.setReviewState#author']) {
      const refused = checkManifest(exporting([png()], { editorOnly: { [key]: false } }))
      expect(refused.code, key).not.toBe(0)
      expect(refused.out).toContain(`agent.editorOnly.${key}`)
      expect(checkManifest(exporting([png()], { editorOnly: { [key]: 'leave it out' } })).out).not.toContain('FAIL')
    }
  })

  it('takes a family key in agent.editorOnly that names a command, and refuses one that names none or closes an offered command', () => {
    const family = { editorOnly: { 'effect.*': 'effect.apply {ids, effect}', 'effect.apply': 'never' } }
    const commands = { 'commands.json': ['effect.blur', 'effect.color.curves', 'effect.apply', 'shape.set'] }
    const named = checkFolder(exporting([png()], family), commands, ['--commands', '$DIR/commands.json'])
    expect(named.out).not.toContain('FAIL')
    expect(named.code).toBe(0)
    const unchecked = checkFolder(exporting([png()], family))
    expect(unchecked.out).toContain('WARN agent.editorOnly.effect.*: a family key; pass --commands <file>')
    const none = checkFolder(exporting([png()], { editorOnly: { 'filter.*': 'effect.apply {ids, effect}' } }), commands, ['--commands', '$DIR/commands.json'])
    expect(none.code).not.toBe(0)
    expect(none.out).toContain('agent.editorOnly.filter.*: names no command of the kit: none begins with "filter."')
    const offered = checkFolder(exporting([png()], family), { 'agent/commands.json': { khp: '202612', kit: example.id, commands: [{ command: 'effect.blur' }] } })
    expect(offered.code).not.toBe(0)
    expect(offered.out).toContain('agent.editorOnly.effect.*: closes "effect.blur", which agent/commands.json offers the agent')
    const malformed = checkManifest(exporting([png()], { editorOnly: { 'effect*': 'x' } }))
    expect(malformed.code).not.toBe(0)
  })

  it('warns when an export command is not one the agent may run', () => {
    // A command kept for a person (agent.editorOnly) is still the export's: Kition's tools run it
    // themselves. The patterns agent.include and agent.exclude are gone: a manifest with one fails.
    const personal = checkManifest(exporting([png('file.exportBytes')], { export: { command: 'file.exportBytes', data: 'data' }, editorOnly: { 'file.exportBytes': 'example_export' } }))
    expect(personal.out).not.toContain('WARN')
    for (const gone of [{ exclude: ['file.export*'] }, { include: ['edit.*'] }]) {
      const refused = checkManifest(exporting([png('file.exportBytes')], { export: { command: 'file.exportBytes', data: 'data' }, ...gone }))
      expect(refused.code).not.toBe(0)
      expect(refused.out).toContain(Object.keys(gone)[0])
    }
    const unlisted = checkFolder(exporting([png('file.render')]), { 'agent/commands.json': { khp: '202612', kit: example.id, commands: [{ command: 'file.export' }] } })
    expect(unlisted.out).toContain('WARN exports.png.command: "file.render" is not an agent-facing command: agent/commands.json does not list it (platform K21)')
    expect(unlisted.code).toBe(0)
  })
})

// sdk.agent.manifest-edit-export/edit-format-exported: an edit format may also be an export
// (KHP K5): its export writes a new file in that format that is not the open document.
describe('check-manifest an edit format in exports (KHP K5)', () => {
  it('accepts an edit format that is also listed in exports', () => {
    expect(example.formats.some((format) => format.role === 'edit' && format.extensions.includes('grid'))).toBe(true)
    const result = checkManifest({
      ...example,
      exports: [{ extension: 'grid', mime: 'application/vnd.kition.grid+json' }, { extension: 'png', mime: 'image/png' }],
      agent: { ...example.agent, export: { command: 'file.export', data: 'data' } },
    })
    expect(result.out).not.toContain('FAIL')
    expect(result.out).not.toContain('exports.grid')
    expect(result.code).toBe(0)
  })

  it('still refuses a creates entry that is not an edit format (KHP K4)', () => {
    const result = checkManifest({ ...example, creates: [{ id: 'picture', extension: 'png' }] })
    expect(result.code).toBe(1)
    expect(result.out).toContain('.png is not a format the kit edits (KHP K4)')
  })
})

// The editor state a kit's inspect() reports, published to hosts (platform K23).
describe('check-manifest engine.editorState (platform K23)', () => {
  const declaring = (editorState) => ({ ...example, engine: { ...example.engine, editorState } })

  it('accepts JSON Pointers, names, and an empty list', () => {
    for (const editorState of [[], ['/selection', '/view/zoom', '/a~1b', 'selected'], ['keyedNow']]) {
      const result = checkManifest(declaring(editorState))
      expect(result.out).not.toContain('engine.editorState')
      expect(result.code).toBe(0)
    }
  })

  it('refuses a list that is not of pointers and names', () => {
    for (const [editorState, where] of [
      ['/view', 'engine.editorState: must be an array'],
      [['/view', '/view'], 'engine.editorState: has duplicates'],
      [[''], 'engine.editorState[0]'],
      [['/bad~2escape'], 'engine.editorState[0]'],
      [['view/zoom'], 'engine.editorState[0]'],
      [[3], 'engine.editorState[0]: must be a string'],
    ]) {
      const result = checkManifest(declaring(editorState))
      expect(result.code, JSON.stringify(editorState)).toBe(1)
      expect(result.out).toContain(`FAIL ${where}`)
    }
  })

  it('warns when an engine declares none, since a host then reads all of inspect() as the document', () => {
    const { editorState: _declared, ...engine } = example.engine
    const result = checkManifest({ ...example, engine })
    expect(result.code).toBe(0)
    expect(result.out).toContain('WARN engine.editorState: not declared, so a host reads every key of inspect() as the document')
    expect(result.out).toContain('(platform K23)')
  })
})

describe('check-manifest common (platform K26)', () => {
  it('accepts the set with its exemptions', () => {
    const result = checkManifest({ ...example, common: '1.0', commonExempt: [{ rule: 'CM-S7', reason: 'No text content to search' }, { rule: 'CM3', reason: 'The monitor zooms on its own' }] })
    expect(result.out).not.toContain('common')
  })

  it('refuses another version, a rule that is not one, and a missing reason', () => {
    expect(checkManifest({ ...example, common: '1.1' }).out).toContain('common: must be "1.0"')
    expect(checkManifest({ ...example, common: '1.0', commonExempt: [{ rule: 'CM-X1', reason: 'x' }] }).out).toContain('commonExempt[0].rule')
    expect(checkManifest({ ...example, common: '1.0', commonExempt: [{ rule: 'CM-F' }] }).out).toContain('commonExempt[0]: missing "reason"')
  })

  it('refuses exemptions without the set, and a rule inside a group already exempt', () => {
    expect(checkManifest({ ...example, commonExempt: [{ rule: 'CM-F', reason: 'No export' }] }).out).toContain('does not declare "common": "1.0" (platform K26, CM2)')
    expect(checkManifest({ ...example, common: '1.0', commonExempt: [{ rule: 'CM-F', reason: 'No export' }, { rule: 'CM-F7', reason: 'No dialog' }] }).out).toContain('"CM-F7" is inside the group CM-F, which is exempt already')
  })
})

describe('check-manifest template formats (KitTemplates 1.0: platform K27, K3b, K9)', () => {
  const template = (format) => ({ ...example, formats: [...example.formats, { id: 'gridtpl', extensions: ['gridtpl'], role: 'edit', ...format }] })

  it('accepts a template format that names another format of the manifest', () => {
    const result = checkManifest(template({ instantiatesAs: 'grid' }))
    expect(result.out).not.toContain('instantiatesAs')
    expect(result.code).toBe(0)
  })

  it('refuses instantiatesAs naming no format, the format itself, or another template format', () => {
    const unknown = checkManifest(template({ instantiatesAs: 'sheet' }))
    expect(unknown.code).toBe(1)
    expect(unknown.out).toContain('formats.gridtpl.instantiatesAs: "sheet" is no format of this manifest (platform K27)')
    const itself = checkManifest(template({ instantiatesAs: 'gridtpl' }))
    expect(itself.out).toContain('names the format itself')
    const chain = checkManifest({
      ...example,
      formats: [...example.formats, { id: 'a', extensions: ['a'], role: 'view', instantiatesAs: 'b' }, { id: 'b', extensions: ['b'], role: 'view', instantiatesAs: 'grid' }],
    })
    expect(chain.code).toBe(1)
    expect(chain.out).toContain('"b" is a template format itself')
    const malformed = checkManifest(template({ instantiatesAs: 'Grid Doc' }))
    expect(malformed.code).toBe(1)
  })

  it('refuses two formats that share an extension, in any case (a file\'s format is found by its extension)', () => {
    const shared = checkManifest(template({ extensions: ['GRID'], instantiatesAs: 'grid' }))
    expect(shared.code).toBe(1)
    expect(shared.out).toContain('formats.gridtpl.extensions: .GRID is also an extension of the format "grid"')
    const distinct = checkManifest(template({ extensions: ['gridtpl', 'gridt'], instantiatesAs: 'grid' }))
    expect(distinct.out).not.toContain('is also an extension')
    expect(distinct.code).toBe(0)
  })

  it('takes template.instantiate in headless.features only beside file.identity (TI1)', () => {
    const headless = (features) => checkManifest({ ...example, headless: { executable: 'kit-grid', protocol: 'kition-kit/1', features } })
    expect(headless(['file.identity', 'template.instantiate']).code).toBe(0)
    const alone = headless(['template.instantiate'])
    expect(alone.code).toBe(1)
    expect(alone.out).toContain('lists template.instantiate without file.identity')
  })

  it('needs instantiateFormat on the built module of a kit with a template format, and warns for the others (K3b)', () => {
    // The grid's engine tools are not this test's: the module has none, so the manifest claims none.
    const tsWorker = (manifest) => ({ ...manifest, capabilities: [], engine: { ...manifest.engine, runtime: 'ts-worker' } })
    const engine = (statics) => `export class ${example.engine.class} { static contractVersion() { return 1 } ${statics} }`
    const extras = Object.keys(example.extras ?? {}).map((name) => `${name}() {}`).join(' ')
    const module = (statics) => ({ [`engine/${example.engine.module}.js`]: engine(`${statics} ${extras}`) })
    const missing = checkFolder(tsWorker(template({ instantiatesAs: 'grid' })), module(''), ['--module', '$DIR/engine'])
    expect(missing.code).toBe(1)
    expect(missing.out).toContain('FAIL engine.class: the module has no static instantiateFormat')
    const present = checkFolder(tsWorker(template({ instantiatesAs: 'grid' })), module('static instantiateFormat() {} static forkFile() {}'), ['--module', '$DIR/engine'])
    expect(present.code).toBe(0)
    const plain = checkFolder(tsWorker(example), module(''), ['--module', '$DIR/engine'])
    expect(plain.code).toBe(0)
    expect(plain.out).toContain('WARN engine.class: the module has no static instantiateFormat')
  })

  it('needs forkFile beside instantiateFormat by the same rule: fails for a template format or template.instantiate, warns for the others (K3b, TI1)', () => {
    const tsWorker = (manifest) => ({ ...manifest, capabilities: [], engine: { ...manifest.engine, runtime: 'ts-worker' } })
    const engine = (statics) => `export class ${example.engine.class} { static contractVersion() { return 1 } ${statics} }`
    const extras = Object.keys(example.extras ?? {}).map((name) => `${name}() {}`).join(' ')
    const module = (statics) => ({ [`engine/${example.engine.module}.js`]: engine(`${statics} ${extras}`) })
    const noFork = module('static instantiateFormat() {}')
    const templated = checkFolder(tsWorker(template({ instantiatesAs: 'grid' })), noFork, ['--module', '$DIR/engine'])
    expect(templated.code).toBe(1)
    expect(templated.out).toContain('FAIL engine.class: the module has no static forkFile')
    expect(templated.out).not.toContain('no static instantiateFormat')
    const serving = checkFolder(tsWorker({ ...example, headless: { executable: 'kit-grid', protocol: 'kition-kit/1', features: ['file.identity', 'template.instantiate'] } }), noFork, ['--module', '$DIR/engine'])
    expect(serving.code).toBe(1)
    expect(serving.out).toContain('FAIL engine.class: the module has no static forkFile')
    const plain = checkFolder(tsWorker(example), noFork, ['--module', '$DIR/engine'])
    expect(plain.code).toBe(0)
    expect(plain.out).toContain('WARN engine.class: the module has no static forkFile')
  })
})

describe('check-manifest resources (kit resources RS)', () => {
  // A module with every member the manifest needs, and the engine's WebAssembly beside it, which only the resource check reads.
  const manifest = { ...example, capabilities: [], engine: { ...example.engine, runtime: 'ts-worker' } }
  const extras = Object.keys(example.extras ?? {}).map((name) => `${name}() {}`).join(' ')
  const module = `export class ${example.engine.class} { static contractVersion() { return 1 } ${extras} }`
  const noise = (size, seed) => {
    let state = seed * 2654435761
    return Buffer.from(Array.from({ length: size }, () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 24))
  }
  /** A font file of `size` bytes, as far as its table directory tells. */
  const font = (size, seed = 1) => {
    const bytes = noise(size, seed)
    bytes.writeUInt32BE(0x00010000, 0)
    bytes.writeUInt16BE(1, 4)
    bytes.write('glyf', 12, 'latin1')
    bytes.writeUInt32BE(28, 20)
    bytes.writeUInt32BE(size - 28, 24)
    return bytes
  }
  const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
  const FONT = font(4000)
  const PIANO = noise(3000, 2)
  const OFL = 'the font licence'
  const NOTICE = 'CC0'
  const listed = (name, bytes, install, license) => ({ path: name, sha256: sha256(bytes), size: bytes.length, install, ...(license ? { license } : {}) })
  const lock = [
    listed('fonts/song/Song.ttf', FONT, 'kit', { id: 'OFL-1.1', text: 'fonts/song/OFL.txt' }),
    listed('fonts/song/OFL.txt', OFL, 'kit'),
    listed('instruments/piano/piano.opus', PIANO, 'use', { id: 'CC0-1.0', text: 'instruments/piano/NOTICE.txt' }),
    listed('instruments/piano/NOTICE.txt', NOTICE, 'use'),
  ]
  const named = (name) => `resources/${['piano', 'notice'].includes(name) ? 'instruments' : 'fonts'}/${sha256({ font: FONT, piano: PIANO, ofl: OFL, notice: NOTICE }[name])}.${{ font: 'ttf', piano: 'opus' }[name] ?? 'txt'}`
  const good = { [named('font')]: FONT, [named('ofl')]: OFL, [named('piano')]: PIANO, [named('notice')]: NOTICE, 'sample/a.kgrid': 'x' }
  const check = ({ files = good, wasm = '', list = lock, resources = { kit: ['fonts/song'], use: ['instruments/piano'] } } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-resources-'))
    const all = { [`engine/${manifest.engine.module}.js`]: module, [`engine/${manifest.engine.module}_bg.wasm`]: wasm, 'resources.lock.json': JSON.stringify({ format: 1, files: list }), ...files }
    for (const [name, content] of Object.entries(all)) {
      fs.mkdirSync(path.dirname(path.join(dir, 'public', name)), { recursive: true })
      fs.writeFileSync(path.join(dir, 'public', name), content)
    }
    fs.writeFileSync(path.join(dir, 'kit.json'), JSON.stringify({ ...manifest, resources }))
    const result = spawnSync(process.execPath, [path.join(root, 'tools/check-manifest.mjs'), path.join(dir, 'kit.json'), '--module', path.join(dir, 'public/engine')], { encoding: 'utf8' })
    fs.rmSync(dir, { recursive: true, force: true })
    return { code: result.status, out: result.stdout }
  }

  it('accepts the files the lock lists, by their content, and an engine with a small first font', () => {
    const result = check({ wasm: Buffer.concat([noise(500, 3), font(9000, 4), noise(500, 5)]) })
    expect(result.out).toContain('PASS')
    expect(result.code).toBe(0)
  })

  it('refuses a font elsewhere, and a file the lock does not list, has not, or has with other bytes (RS1, RS2)', () => {
    const { [named('piano')]: _, ...rest } = good
    const result = check({ files: { ...rest, 'fonts/B.ttf': font(100), 'resources/loose.bin': 'x', [named('ofl')]: 'other terms' } })
    expect(result.code).toBe(1)
    expect(result.out).toContain("FAIL fonts/B.ttf: a font is a file of the kit's resources")
    expect(result.out).toContain('FAIL resources/loose.bin: resources.lock.json does not list it')
    expect(result.out).toContain(`FAIL ${named('piano')}: is not there: it is instruments/piano/piano.opus`)
    expect(result.out).toContain(`FAIL ${named('ofl')}: has not the content its name says`)
    expect(result.out).not.toContain(named('font'))
  })

  it('refuses a lock that is not of the groups kit.json names, and a file without its licence (RS2, RS3)', () => {
    const other = check({ resources: { use: ['fonts/song', 'fonts/arabic'] } })
    expect(other.code).toBe(1)
    expect(other.out).toContain('FAIL resources.lock.json: has fonts/song installed otherwise than kit.json says')
    expect(other.out).toContain('FAIL resources.lock.json: lists no file of fonts/arabic, which kit.json names')
    expect(other.out).toContain('FAIL resources.lock.json: lists instruments/piano/piano.opus, and kit.json does not name its group')
    const { [named('notice')]: _, ...files } = good
    expect(check({ files, list: lock.slice(0, 3) }).out).toContain('FAIL resources.lock.json: instruments/piano/piano.opus has no licence text in it')
  })

  it('refuses a resource that is compiled into the engine too, and counts a font among those it begins with (RS5)', () => {
    const result = check({ wasm: Buffer.concat([noise(500, 3), PIANO, noise(500, 5), FONT]) })
    expect(result.code).toBe(1)
    expect(result.out).toContain('FAIL instruments/piano/piano.opus: is compiled into the engine too')
    expect(result.out).not.toContain('Song.ttf')
  })

  it('takes no table names in the engine\'s own code for a font (RS6)', () => {
    // A directory's first bytes and a table's name, as an engine that reads fonts has them, with no font behind them.
    const names = Buffer.alloc(12 + 16 * 4, 0xe4)
    names.writeUInt32BE(0x00010000, 0)
    names.writeUInt16BE(4, 4)
    names.write('glyf', 12 + 16)
    const result = check({ wasm: Buffer.concat([noise(500, 3), names, noise(500, 5)]) })
    expect(result.out).not.toContain('are compiled into')
    expect(result.code).toBe(0)
  })

  it('refuses an engine with more fonts compiled in than it needs to begin with (RS6)', () => {
    const result = check({ wasm: Buffer.concat([font(900 * 1024, 4), noise(64, 3), font(900 * 1024, 5)]) })
    expect(result.code).toBe(1)
    expect(result.out).toContain('fonts of 900, 900 KB are compiled into')
  })
})
