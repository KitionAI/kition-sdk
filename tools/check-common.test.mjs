import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { checkCommon, COMMON_NAMES, COMMON_TERMS, isTitleCase, parameterFormats } from './check-common.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const command = (id, schema = {}) => ({ id, title: id, menu: [], shortcut: null, mutates: false, enabled: true, schema })
const BASE = [command('file.inspect'), command('file.render', { target: { type: 'string' }, scale: { type: 'number' } }), command('file.properties', { set: { type: 'json' } })]
const EXPORT = command('file.export', {
  format: { type: 'string', enum: ['png', 'pdf'], required: true },
  pages: { type: 'string' },
  scale: { type: 'number', description: 'Pixels per unit. Formats: png.' },
})

/** A kit repository in a temporary folder: kit.json, the command list, and files under web/src. */
function kit({ manifest = {}, commands = [...BASE, EXPORT], files = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-common-'))
  dirs.push(dir)
  fs.writeFileSync(
    path.join(dir, 'kit.json'),
    JSON.stringify({ id: 'kit.sample', exports: [{ extension: 'png', mime: 'image/png' }, { extension: 'pdf', mime: 'application/pdf' }], agent: { export: { command: 'file.export', data: 'data' } }, ...manifest }),
  )
  fs.writeFileSync(path.join(dir, 'commands.json'), JSON.stringify(commands))
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
  return dir
}

const run = (dir, ...args) => spawnSync(process.execPath, [path.join(root, 'tools/check-common.mjs'), '--repo', dir, '--commands', path.join(dir, 'commands.json'), ...args], { encoding: 'utf8' })
const status = (report, rule) => report.rules.find((result) => result.rule === rule)?.status

describe('check-common', () => {
  it('allows the frame to own the comments panel but still requires every navigation command', async () => {
    const comments = ['add', 'reply', 'edit', 'resolve', 'delete', 'move', 'list', 'goto', 'next', 'previous']
    for (const missing of [null, 'goto', 'next', 'previous']) {
      const dir = kit({ commands: [...BASE, EXPORT, ...comments.filter((name) => name !== missing).map((name) => command('comment.' + name))] })
      const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
      const rule = report.rules.find((item) => item.rule === 'CM-C2')
      expect(rule.status).toBe(missing ? 'fail' : 'pass')
      if (missing) expect(rule.messages).toEqual([`has comment.add but not comment.${missing}`])
    }
  })

  it('passes a kit that declares the set and meets it', async () => {
    const dir = kit({ manifest: { common: '1.0' } })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(report.failed).toBe(0)
    expect(status(report, 'CM1')).toBe('pass')
    expect(status(report, 'CM-F4')).toBe('pass')
    expect(status(report, 'CM-C2')).toBe('n/a')
    expect(run(dir).status).toBe(0)
  })

  it('only reports for a kit that does not declare the set', () => {
    const dir = kit({ commands: [...BASE, command('file.exportPdf'), EXPORT] })
    const result = run(dir)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('not declared (report only)')
    expect(result.stdout).toContain('the engine answers file.exportPdf: use file.export with a parameter')
  })

  it('fails a declaring kit on a replaced id, and prints JSON for machines', () => {
    const dir = kit({ manifest: { common: '1.0' }, commands: [...BASE, EXPORT, command('file.saveACopy'), command('comment.new')] })
    const result = run(dir, '--json')
    expect(result.status).toBe(1)
    const report = JSON.parse(result.stdout)
    expect(report.rules.find((rule) => rule.rule === 'CM-F6')).toMatchObject({ status: 'fail', messages: ['the engine answers file.saveACopy: use file.saveCopy'] })
    expect(report.rules.find((rule) => rule.rule === 'CM-C2').status).toBe('fail')
  })

  it('compares exports with the formats file.export accepts (CM-F4)', async () => {
    const dir = kit({ manifest: { common: '1.0', exports: [{ extension: 'png' }, { extension: 'svg', command: 'file.exportBytes' }] } })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    const messages = report.rules.find((rule) => rule.rule === 'CM-F4').messages
    expect(messages).toContain('exports.svg.command is "file.exportBytes": every entry names file.export')
    expect(messages).toContain('exports lists svg, which file.export\'s format does not accept')
    expect(messages).toContain('file.export accepts pdf, which exports does not list')
  })

  // sdk.agent.manifest-edit-export/dialog-offers-exports: an edit format in exports (KHP K5) is
  // one more export format; the dialog still offers exactly the manifest's exports (CM-F4).
  it('takes an edit format listed in exports like any other export format (CM-F4)', async () => {
    const formats = [{ id: 'svg', extensions: ['svg'], role: 'edit' }]
    const exports = [{ extension: 'svg', mime: 'image/svg+xml' }, { extension: 'png', mime: 'image/png' }]
    const exporting = (accepted) => [...BASE, command('file.export', { format: { type: 'string', enum: accepted, required: true } })]
    const equal = kit({ manifest: { common: '1.0', formats, exports }, commands: exporting(['svg', 'png']) })
    const passed = await checkCommon(equal, { commands: path.join(equal, 'commands.json') })
    expect(status(passed, 'CM-F4')).toBe('pass')
    expect(passed.rules.find((rule) => rule.rule === 'CM-F4').messages ?? []).toEqual([])
    const missing = kit({ manifest: { common: '1.0', formats, exports }, commands: exporting(['png']) })
    const failed = await checkCommon(missing, { commands: path.join(missing, 'commands.json') })
    expect(status(failed, 'CM-F4')).toBe('fail')
    expect(failed.rules.find((rule) => rule.rule === 'CM-F4').messages).toContain("exports lists svg, which file.export's format does not accept")
    const unlisted = kit({ manifest: { common: '1.0', formats, exports: [{ extension: 'png', mime: 'image/png' }] }, commands: exporting(['svg', 'png']) })
    const extra = await checkCommon(unlisted, { commands: path.join(unlisted, 'commands.json') })
    expect(extra.rules.find((rule) => rule.rule === 'CM-F4').messages).toContain('file.export accepts svg, which exports does not list')
  })

  it('names the common parameter for a kit-specific one (CM-F2, CM-C2)', async () => {
    const dir = kit({
      commands: [
        ...BASE,
        command('file.export', { format: { type: 'string', enum: ['png', 'pdf'], required: true }, page: { type: 'string' } }),
        ...['comment.add', 'comment.reply', 'comment.edit', 'comment.resolve', 'comment.delete', 'comment.move', 'comment.list', 'comment.goto', 'comment.next', 'comment.previous', 'view.comments'].map((id) => command(id, id === 'comment.reply' ? { thread: { type: 'string' }, body: { type: 'string' } } : {})),
      ],
    })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(report.rules.find((rule) => rule.rule === 'CM-F2').messages).toEqual(['file.export takes "page": the common name is "pages"'])
    expect(report.rules.find((rule) => rule.rule === 'CM-C2').messages).toEqual(['comment.reply takes "thread": the common name is "id"'])
  })

  it('asks view.zoom for zoom, a ratio, not percent (CM-S2)', async () => {
    const zoomGroup = ['view.zoomIn', 'view.zoomOut', 'view.zoomToFit', 'view.zoomToActual']
    const zoom = (schema) => kit({ commands: [...BASE, EXPORT, ...zoomGroup.map((id) => command(id)), command('view.zoom', schema)] })
    const percent = zoom({ percent: { type: 'number', required: true } })
    const refused = await checkCommon(percent, { commands: path.join(percent, 'commands.json') })
    expect(refused.rules.find((rule) => rule.rule === 'CM-S2')).toMatchObject({ status: 'fail', messages: ['view.zoom takes "percent": the common name is "zoom"'] })
    const ratio = zoom({ zoom: { type: 'number', required: true, unit: 'ratio' } })
    const passed = await checkCommon(ratio, { commands: path.join(ratio, 'commands.json') })
    expect(passed.rules.find((rule) => rule.rule === 'CM-S2')).toEqual({ rule: 'CM-S2', status: 'pass', messages: [] })
  })

  it('asks for the whole group of a function the kit has', async () => {
    const dir = kit({ commands: [...BASE, EXPORT, command('comment.add'), command('view.zoomIn')] })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(report.rules.find((rule) => rule.rule === 'CM-C2').messages[0]).toMatch(/^has comment\.add but not comment\.reply, comment\.edit/)
    expect(report.rules.find((rule) => rule.rule === 'CM-S2').messages[0]).toBe('has the function but not view.zoomOut, view.zoomToFit, view.zoomToActual, view.zoom')
  })

  it('finds kit-local copies of shared components, unless exempt (CM3)', async () => {
    const files = { 'web/src/ExportDialog.tsx': 'export function ExportDialog() {}', 'web/src/status/Zoom.tsx': 'export const ZoomBox = () => null', 'web/src/ExportDialog.test.tsx': 'export function ExportDialog() {}' }
    const dir = kit({ manifest: { common: '1.0', commonExempt: [{ rule: 'CM-S2', reason: 'The monitor zooms on its own' }] }, files })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(report.rules.find((rule) => rule.rule === 'CM-F7')).toMatchObject({ status: 'fail', messages: ['web/src/ExportDialog.tsx defines ExportDialog: use ExportDialog (useExport) (CM3)'] })
    expect(report.rules.find((rule) => rule.rule === 'CM-S2')).toMatchObject({ status: 'exempt', messages: ['web/src/status/Zoom.tsx defines ZoomBox: use ZoomControl (the frame status bar) (CM3)', 'exempt: The monitor zooms on its own'] })
    expect(report.failed).toBe(1)
  })

  it('reports the shared keys a kit command holds as information (CM-T4)', async () => {
    const dir = kit({ manifest: { common: '1.0' }, commands: [...BASE, EXPORT, { ...command('change.track'), shortcut: 'Cmd+Shift+E' }, { ...command('link.insert'), shortcut: 'Cmd+K' }, { ...command('history.show'), moreShortcuts: ['Cmd+H'] }] })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(report.rules.find((rule) => rule.rule === 'CM-T4')).toEqual({
      rule: 'CM-T4',
      status: 'info',
      messages: ["Cmd+Shift+E is the kit's change.track (every platform): Export… has no key in this kit", "Ctrl+H is the kit's history.show (off a Mac): Replace… has no key in this kit"],
    })
    expect(report.failed).toBe(0)
  })

  it('names a shared action a kit leaves with no entry at all (CM-T4)', async () => {
    const dir = kit({ commands: [...BASE, EXPORT, { ...command('link.insert'), shortcut: 'Cmd+Shift+P' }, { ...command('edit.find'), shortcut: null, menu: [] }, { ...command('format.flip'), shortcut: 'Cmd+F' }] })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    const messages = report.rules.find((rule) => rule.rule === 'CM-T4').messages
    expect(messages).toContain('The command palette has no key and no other entry in this kit: a person cannot reach it')
    expect(messages).toContain('Find… has no key and no other entry in this kit: a person cannot reach it')
  })

  it.each([
    ['inline hook', 'const row = { onSelect: () => useFramePalette()?.show() }'],
    ['menu callback', 'const commands = useFramePalette(); const row = { onSelect: commands?.show }'],
    ['forwarded action', 'const palette = useFramePalette(); useImperativeHandle(ref, () => ({ show: () => palette?.show() }))'],
    ['palette dialog', 'function Dialog() { return <CommandPalette onClose={close} /> }'],
    ['palette dialog, the editor library from @kition/sdk', 'function Dialog() { return <CommandPalette onClose={close} /> }', '@kition/sdk/editor'],
  ])('recognizes a palette entry in editor source (%s)', async (_, source, library = '@kition/base/editor') => {
    const dir = kit({ manifest: { ui: { keys: ['Cmd+Shift+P'] } }, files: {
      'web/src/Commands.tsx': `import { CommandPalette, useFramePalette } from '${library}'\n` + source,
    } })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(report.rules.find((rule) => rule.rule === 'CM-T4').messages).toEqual([
      "Cmd+Shift+P is the kit's kit:Cmd+Shift+P (every platform): the command palette has no key in this kit",
    ])
  })

  it('still reports a missing palette entry for unused hooks, examples and tests', async () => {
    const dir = kit({ commands: [...BASE, { ...command('change.track'), shortcut: 'Cmd+Shift+P' }], files: {
      'web/src/App.tsx': "import { CommandPalette, useFramePalette } from '@kition/base/editor'\nconst p = useFramePalette(); other.show(); // p.show()\nconst help = '<CommandPalette />'",
      'web/src/App.test.tsx': 'const p = useFramePalette(); p.show()',
    } })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(report.rules.find((rule) => rule.rule === 'CM-T4').messages).toContain('The command palette has no key and no other entry in this kit: a person cannot reach it')
  })

  it('leaves a product of its own alone, still flags a fixed copy, reads ui.keys, warns on quality and default authors (round 7)', async () => {
    const dir = kit({
      manifest: { commonOwn: [{ command: 'file.exportFrame', reason: 'Puts a frame into the project' }, { command: 'file.exportPng', reason: 'Quick' }], ui: { keys: [{ key: 'Cmd+Shift+P', platform: 'mac' }] } },
      commands: [...BASE, command('file.export', { format: { type: 'string', enum: ['png', 'pdf'], required: true }, quality: { type: 'integer', minimum: 0, maximum: 100 } }), command('file.exportFrame'), command('file.exportPng'), command('file.import', { path: { type: 'string' }, base64: { type: 'string' }, format: { type: 'string' } })],
      files: { 'crates/engine/src/comment.rs': 'let author = "Kition Board User";' },
    })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    const f1 = report.rules.find((rule) => rule.rule === 'CM-F1').messages
    expect(f1.some((message) => message.includes('file.exportFrame'))).toBe(false)
    expect(f1).toContain('commonOwn lists file.exportPng, which only fixes the format or the scope of file.export: it is a copy, not a product of its own')
    expect(report.rules.find((rule) => rule.rule === 'CM-F2').messages).toContain('file.export\'s "quality" runs 0 to 100: it is 1 to 100 in every kit')
    expect(report.rules.find((rule) => rule.rule === 'CM-T4').messages).toContain("Cmd+Shift+P is the kit's kit:Cmd+Shift+P (on a Mac): the command palette has no key in this kit")
    expect(report.rules.find((rule) => rule.rule === 'CM-C5')).toMatchObject({ status: 'warn', messages: ['a default author name: crates/engine/src/comment.rs ("Kition Board User")'] })
    expect(status(report, '§3')).toBe('pass')
  })

  it('accepts a format the path decides when the description says so (CM-F2)', async () => {
    const free = (description) => [...BASE, command('file.export', { format: { type: 'string', enum: ['png', 'pdf'], description }, path: { type: 'string' } })]
    const decided = kit({ commands: free("png or pdf. Without it the path's extension decides.") })
    expect(status(await checkCommon(decided, { commands: path.join(decided, 'commands.json') }), 'CM-F2')).toBe('pass')
    const open = kit({ commands: free('png or pdf') })
    expect((await checkCommon(open, { commands: path.join(open, 'commands.json') })).rules.find((rule) => rule.rule === 'CM-F2').messages).toEqual([`file.export's "format" is neither required nor described with "Without it the path's extension decides."`])
  })

  it('passes a kit that finds and does not replace, and checks the frame zoom control without zoom commands (CM-S7, CM-S2)', async () => {
    const dir = kit({ commands: [...BASE, EXPORT, command('edit.find', { text: { type: 'string' }, backward: { type: 'boolean' } }), command('comment.reply', {})], files: { 'web/src/App.tsx': '<EditorFrame tabs={tabs} canvas={canvas} zoom={view.zoom}>' } })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(status(report, 'CM-S7')).toBe('pass')
    expect(report.rules.find((rule) => rule.rule === 'CM-S2')).toEqual({ rule: 'CM-S2', status: 'pass', messages: ["the frame's zoom control (no view.zoom* commands)"] })
  })

  it('fails kit strings that shadow shared ones, and warns about clipboard rows of a context menu of its own (CM-T1, CM-S4)', async () => {
    const files = { 'web/src/strings.ts': "export const EN = { commonExport: 'Download', title: 'Plan' }", 'web/src/Menu.tsx': "<ContextMenu at={at}><MenuItem label={'Copy'} /></ContextMenu>" }
    const dir = kit({ files })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(report.rules.find((rule) => rule.rule === 'CM-T1')).toMatchObject({ status: 'fail', messages: ['kit strings define shared ones (createKitStrings leaves them out): web/src/strings.ts (commonExport)'] })
    expect(report.rules.find((rule) => rule.rule === 'CM-S4')).toMatchObject({ status: 'warn', messages: ['web/src/Menu.tsx draw clipboard rows of their own: start the menu with clipboardItems()'] })
  })

  it('fails a kit that turns the frame status bar off (CM-S3)', async () => {
    const dir = kit({ files: { 'web/src/App.tsx': '<EditorFrame tabs={tabs} statusBar={false}>' } })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(report.rules.find((rule) => rule.rule === 'CM-S3')).toMatchObject({ status: 'fail', messages: ["web/src/App.tsx turns the frame's status bar off (statusBar={false})"] })
    expect(status(await checkCommon(kit(), { commands: path.join(dir, 'commands.json') }), 'CM-S3')).toBe('pass')
  })

  it('finds replaced ids in the sources, tests aside', async () => {
    const files = { 'crates/engine/src/cmd.rs': 'spec("file.exportImage", "Export image")', 'crates/engine/tests/old.rs': 'run("file.exportMovie")', 'web/src/menu.ts': "run('kit:print')" }
    const dir = kit({ files })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(report.rules.find((rule) => rule.rule === 'CM-F1').messages).toEqual(['file.exportImage is named in crates/engine/src/cmd.rs: use file.export with a parameter'])
    expect(report.rules.find((rule) => rule.rule === 'CM-F6').messages).toEqual(['kit:print is named in web/src/menu.ts: use file.print'])
  })

  it('reports the rules that need the command list as not checked without one', async () => {
    const dir = kit()
    const report = await checkCommon(dir, { module: path.join(dir, 'no-engine') })
    expect(report.source).toBe('none')
    expect(status(report, '§3')).toBe('unchecked')
    expect(status(report, 'CM-F4')).toBe('unchecked')
  })

  it('exempts a group with its rules (CM2)', async () => {
    const dir = kit({ manifest: { common: '1.0', commonExempt: [{ rule: 'CM-F', reason: 'No export yet' }] }, commands: [...BASE, command('file.exportPng')] })
    const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
    expect(status(report, 'CM-F1')).toBe('exempt')
    expect(report.failed).toBe(0)
  })

  it('reads the formats a parameter applies to from its description (CM-F3)', () => {
    expect(parameterFormats({ description: 'Pixels per unit. Formats: png, JPG.' })).toEqual(['png', 'jpg'])
    expect(parameterFormats({ description: 'A white page behind' })).toBeNull()
  })
})

describe('check-common, round 13', () => {
  it("takes edit.replace's stay as a common parameter (replace and stay), and asks nothing new of a kit without it", async () => {
    const find = command('edit.find', { text: { type: 'string' }, matchCase: { type: 'boolean' }, wholeWord: { type: 'boolean' } })
    const replace = (extra = {}) => command('edit.replace', { text: { type: 'string' }, replacement: { type: 'string' }, all: { type: 'boolean' }, ...extra })
    const staying = kit({ manifest: { common: '1.0' }, commands: [...BASE, EXPORT, find, replace({ stay: { type: 'boolean' } })] })
    const plain = kit({ manifest: { common: '1.0' }, commands: [...BASE, EXPORT, find, replace()] })
    for (const dir of [staying, plain]) {
      const report = await checkCommon(dir, { commands: path.join(dir, 'commands.json') })
      expect(report.failed).toBe(0)
      expect(report.rules.find((rule) => rule.rule === 'CM-S7')?.messages ?? []).toEqual([])
    }
    const other = kit({ manifest: { common: '1.0' }, commands: [...BASE, EXPORT, find, replace({ keep: { type: 'boolean' } })] })
    const report = await checkCommon(other, { commands: path.join(other, 'commands.json') })
    expect(report.rules.find((rule) => rule.rule === 'CM-S7').messages).toEqual(['edit.replace takes "keep", which is not one of its common parameters (text, replacement, matchCase, wholeWord, all, stay)'])
  })
})

describe('check-common, words (ui-audit-1223)', () => {
  const shown = (id, title) => ({ ...command(id), title, menu: ['Edit'] })
  const check = async (options) => {
    const dir = kit(options)
    return checkCommon(dir, { commands: path.join(dir, 'commands.json') })
  }
  const rule = (report, name) => report.rules.find((item) => item.rule === name)

  it('reads Title Case: small words stay small inside a title, and names keep their own capitals', () => {
    for (const title of ['Bring to Front', 'Paste without Formatting', 'Save As…', 'Spelling & Grammar', 'Sync with iPad Notes', 'Add Anchor (Pen)', '100%', 'Install Plug-in…', '32-bit Preview Options…', 'Vanishing Point (.vpe)', 'Move between Layers']) expect(isTitleCase(title), title).toBe(true)
    for (const title of ['Bring to front', 'bring to Front', 'Track this Property', 'Smart fill', 'Fit To frame…', 'Turn on', 'New Page.']) expect(isTitleCase(title), title).toBe(false)
  })

  it('warns about a menu command whose title is not in Title Case, and leaves a command no menu shows alone (CM-T5)', async () => {
    const report = await check({ commands: [...BASE, EXPORT, shown('art.insert', 'Art text'), shown('page.add', 'New Page'), { ...command('page.read'), title: 'Read the page' }] })
    expect(rule(report, 'CM-T5')).toMatchObject({ status: 'warn', messages: ['1 command title is not in Title Case: art.insert "Art text"'] })
    expect(rule(await check(), 'CM-T5').status).toBe('pass')
  })

  it('warns about three periods in place of an ellipsis (CM-T6)', async () => {
    const report = await check({ commands: [...BASE, EXPORT, shown('table.add', 'Table... (Old)'), shown('file.place', 'Place…')] })
    expect(rule(report, 'CM-T6')).toMatchObject({ status: 'warn', messages: ['1 command title has three periods, not "…": table.add "Table... (Old)"'] })
  })

  it('warns about another name for a shared action (CM-T7)', async () => {
    const report = await check({ commands: [...BASE, EXPORT, shown('edit.delete', 'Clear'), shown('edit.selectAll', 'Select All'), shown('edit.deselectAll', 'Select None'), { ...command('edit.duplicate'), title: 'Duplicate Layers' }] })
    expect(rule(report, 'CM-T7')).toMatchObject({ status: 'warn', messages: ['edit.delete is "Clear": its name in every kit is "Delete"', 'edit.deselectAll is "Select None": its name in every kit is "Deselect All"'] })
  })

  it('warns about another Chinese word for a shared term, by the English text or by the key of both (CM-T8)', async () => {
    const files = {
      'web/src/strings.ts': "export const ZH = { 'Select All': '全部选择', 'Send to Back…': '置于底层…', bold: '粗体', group: '组', cutout: '切换' }\nexport const EN = { bold: 'Bold', group: 'Group', cutout: 'Quality' }",
      'web/src/locales/en-US/menu.json': '{ "cm.forward": "Bring Forward" }',
      'web/src/locales/zh-CN/menu.json': '{ "cm.forward": "前移一层" }',
      'web/src/strings.test.ts': "const T = { 'Redo': '再来' }",
      // Another language in Han characters, and one key of many labels, are no translations of a term.
      'web/src/ja.ts': "export const JA = { 'Undo': '元に戻す' }",
      'web/src/rows.ts': "const ROWS = [{ label: 'Bring to Front' }, { label: 'Open' }]\nconst ROWS_ZH = [{ label: '打开' }]",
    }
    expect(rule(await check({ files }), 'CM-T8')).toMatchObject({ status: 'warn', messages: ['"Bold" is 粗体: 加粗 in every kit', '"Bring Forward" is 前移一层: 上移一层 in every kit', '"Select All" is 全部选择: 全选 in every kit'] })
    expect(rule(await check(), 'CM-T8').status).toBe('n/a')
  })

  it('lists in the standard the names and terms it checks', () => {
    const page = fs.readFileSync(path.join(root, 'docs/platform/sets/common.md'), 'utf8')
    for (const [id, name] of Object.entries(COMMON_NAMES)) expect(page, id).toContain(`| \`${id}\` | ${name} |`)
    for (const [term, chinese] of Object.entries(COMMON_TERMS)) expect(page, term).toContain(`| ${term} | ${chinese} |`)
  })

  it('warns when a kit with a clipboard draws every context menu without the shared rows (CM-S4)', async () => {
    const files = { 'web/src/LayerMenu.tsx': '<ContextMenu at={at}>{rows}</ContextMenu>', 'web/src/KeyMenu.tsx': '<ContextMenu at={at}>{keys}</ContextMenu>' }
    const clipboard = [...BASE, EXPORT, command('edit.copy'), command('edit.paste')]
    expect(rule(await check({ files, commands: clipboard }), 'CM-S4')).toMatchObject({ status: 'warn', messages: ['no context menu starts with clipboardItems() (web/src/KeyMenu.tsx, web/src/LayerMenu.tsx)'] })
    expect(rule(await check({ files }), 'CM-S4').status).toBe('pass')
    expect(rule(await check({ files: { ...files, 'web/src/CanvasMenu.tsx': '<ContextMenu at={at}>{clipboardItems()}</ContextMenu>' }, commands: clipboard }), 'CM-S4').status).toBe('pass')
  })

  it('does not take a key of the kit strings for a replaced command id (CM-C2)', async () => {
    const files = { 'web/src/strings.ts': "export const EN = { 'comment.new': 'New Comment' }", 'web/src/Pin.tsx': "<Button label={t('comment.new')} />" }
    expect(status(await check({ files }), 'CM-C2')).not.toBe('fail')
    expect(status(await check({ files: { 'web/src/Pin.tsx': "t(existing ? 'comment.edit' : 'comment.new')" } }), 'CM-C2')).not.toBe('fail')
    expect(status(await check({ files: { 'web/src/Pin.tsx': "run('comment.new')" } }), 'CM-C2')).toBe('fail')
    expect(status(await check({ files: { 'web/src/Pin.tsx': "run(old ? 'comment.new' : 'comment.add')" } }), 'CM-C2')).toBe('fail')
  })
})
