#!/usr/bin/env node
// Checks a kit repository against KitCommon 1.0 (docs/platform/sets/common.md, section 9, item 2):
// the ids and parameter names of the common commands (section 3) for the functions the kit has,
// none of the ids the set replaced, `exports` equal to the formats `file.export` accepts (CM-F4),
// and no export dialog, comments panel, zoom control or find bar of the kit's own in `web/src`
// (CM3), and the frame's status bar left on (CM-S3). The words of CM-T5 to CM-T8 (titles, ellipses,
// the shared names and their Chinese terms) are warnings while the kits are brought to them. A rule
// the kit lists in `commonExempt` (CM2) is reported as exempt.
//
//   node tools/check-common.mjs --repo <kit repository> [--module <engine dir>] [--commands <file>] [--json]
//   node tools/check-common.mjs --published [--kits <dir>]
//
// `--published` compares the seven comment commands of the kits kition-sdk registers with their one
// form (CM-C2a, comment-commands.mjs): the package each module of packages/script/kits names,
// downloaded from npm, or read from <dir>/<kit>-ui/. It fails when a kit that is not on the list of
// those to be changed differs, and when one that does not is still on it.
//
// The command list comes from, in order: `--commands` (a file holding the engine's `commands()`
// JSON array, or `{ "commands": [...], "agentCommands": [...] }`); `--module` (a built engine folder, as check-manifest's);
// the kit's own build in `web/public/engine`, then `web/dist/engine`. Without one, the rules that
// need the command list are reported as not checked. Replaced ids are also looked for in the kit's
// Rust and TypeScript sources (tests aside), so a kit without a build still learns about them.
//
// Exit status: 0 for a kit that does not declare `"common": "1.0"` (a report only), whatever it
// finds; for a kit that declares it, 1 when any rule fails that it does not list in commonExempt.
// 2 for a usage error.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { download, parseModule, readTarball } from './check-kit-registry.mjs'
import { COMMENT_COMMANDS, COMMENT_TODO, commentVerdict } from './comment-commands.mjs'
import { PUBLISHED_KITS } from './published-kits.mjs'
import { agentCatalogue } from './writing-format.mjs'

/** The commands of section 3, with their parameter names, and the rule each belongs to. */
export const COMMON_COMMANDS = {
  'file.inspect': { rule: '§3', params: [] },
  'file.render': { rule: '§3', params: ['target', 'scale', 'maxSize'] },
  'file.export': { rule: 'CM-F2', params: ['format', 'path', 'pages', 'ids', 'perObject', 'scale', 'dpi', 'quality', 'background'], open: true },
  'file.saveCopy': { rule: 'CM-F6', params: ['path'] },
  'file.print': { rule: 'CM-F15', params: ['pages', 'copies'] },
  'file.properties': { rule: 'CM-S10', params: ['set'] },
  // A format's own parameters (`format`, `base64` for bytes given inline) are allowed (§3).
  'file.import': { rule: '§3', params: ['path'], open: true },
  'comment.add': { rule: 'CM-C2', params: ['body', 'anchor', 'mentions', 'name', 'author', 'created'] },
  'comment.reply': { rule: 'CM-C2', params: ['id', 'body', 'mentions', 'name', 'author', 'created'] },
  'comment.edit': { rule: 'CM-C2', params: ['id', 'body', 'mentions', 'author'] },
  'comment.resolve': { rule: 'CM-C2', params: ['id', 'resolved'] },
  'comment.delete': { rule: 'CM-C2', params: ['id', 'author'] },
  'comment.move': { rule: 'CM-C2', params: ['id', 'anchor', 'author'] },
  'comment.list': { rule: 'CM-C2', params: ['resolved', 'author'] },
  'comment.goto': { rule: 'CM-C2', params: ['id'] },
  'comment.next': { rule: 'CM-C2', params: ['id'] },
  'comment.previous': { rule: 'CM-C2', params: ['id'] },
  'view.comments': { rule: 'CM-C10', params: ['value'] },
  'view.zoomIn': { rule: 'CM-S2', params: [] },
  'view.zoomOut': { rule: 'CM-S2', params: [] },
  'view.zoomToFit': { rule: 'CM-S2', params: [] },
  'view.zoomToActual': { rule: 'CM-S2', params: [] },
  'view.zoom': { rule: 'CM-S2', params: ['zoom'] },
  'edit.find': { rule: 'CM-S7', params: ['text', 'replacement', 'matchCase', 'wholeWord', 'all', 'backward'] },
  'edit.replace': { rule: 'CM-S7', params: ['text', 'replacement', 'matchCase', 'wholeWord', 'all', 'stay'] },
}

/** Functions whose commands come together: a kit that has one of them has all (section 3, "Who"). */
export const COMMAND_GROUPS = [
  { rule: 'CM-C2', when: 'comment.add', ids: ['comment.add', 'comment.reply', 'comment.edit', 'comment.resolve', 'comment.delete', 'comment.move', 'comment.list', 'comment.goto', 'comment.next', 'comment.previous'] },
  { rule: 'CM-S2', when: /^view\.zoom/, ids: ['view.zoomIn', 'view.zoomOut', 'view.zoomToFit', 'view.zoomToActual', 'view.zoom'] },
  // Replace is there when the kit has `edit.replace`; a kit that only finds conforms (CM-S7).
  { rule: 'CM-S7', when: /^edit\.(find|replace)$/, ids: ['edit.find'] },
]

/** Commands every kit has (section 3, "All"). */
export const EVERY_KIT = ['file.inspect', 'file.render', 'file.properties']

/** Ids the set replaced (CM-F1, CM-F6, CM-C2), with the rule and what replaces each. */
export const REPLACED = [
  ...['Pdf', 'Png', 'Svg', 'Csv', 'Html', 'Epub', 'Image', 'Bytes', 'Media', 'Movie', 'Lottie', 'FramesPdf', 'Layers', 'Jpg', 'Jpeg', 'Gif', 'Mp4', 'Video', 'Audio'].map((name) => ({ id: `file.export${name}`, rule: 'CM-F1', by: 'file.export with a parameter' })),
  { id: /^kit:export-/, rule: 'CM-F1', by: 'file.export' },
  { id: 'file.saveACopy', rule: 'CM-F6', by: 'file.saveCopy' },
  { id: 'kit:print', rule: 'CM-F6', by: 'file.print' },
  { id: 'kit:save-copy', rule: 'CM-F6', by: 'file.saveCopy' },
  { id: 'comment.new', rule: 'CM-C2', by: 'comment.add' },
  { id: 'comment.threads', rule: 'CM-C2', by: 'comment.list' },
  { id: 'comment.setStatus', rule: 'CM-C2', by: 'comment.resolve' },
  { id: 'comment.replyCurrent', rule: 'CM-C2', by: 'comment.reply' },
  { id: 'comment.deleteCurrent', rule: 'CM-C2', by: 'comment.delete' },
  { id: 'comment.resolveCurrent', rule: 'CM-C2', by: 'comment.resolve' },
  { id: 'comment.pane', rule: 'CM-C2', by: 'view.comments' },
  { id: 'comment.open', rule: 'CM-C2', by: 'comment.goto' },
  { id: 'comment.zoom', rule: 'CM-C2', by: 'comment.goto' },
  { id: 'view.commentsPane', rule: 'CM-C2', by: 'view.comments' },
  { id: 'edit.clearComments', rule: 'CM-C2', by: 'comment.delete' },
]

/** Parameter names other kits use for a common parameter (CM-F2: one name in every kit). */
export const PARAMETER_NAMES = {
  'file.export': { page: 'pages', pageRange: 'pages', range: 'pages', slide: 'pages', slides: 'pages', sheet: 'pages', artboard: 'pages', id: 'ids', objects: 'ids', layers: 'ids', zoom: 'scale', resolution: 'dpi', ppi: 'dpi', jpegQuality: 'quality', transparent: 'background', file: 'path', output: 'path', filename: 'path', type: 'format', extension: 'format' },
  'file.print': { range: 'pages', page: 'pages', count: 'copies' },
  'file.render': { maxSide: 'maxSize', zoom: 'scale' },
  'file.import': { paths: 'path', file: 'path' },
  'file.saveCopy': { file: 'path', filename: 'path' },
  comment: { thread: 'id', threadId: 'id', text: 'body', message: 'body', commentId: 'comment', status: 'resolved' },
  view: { value: 'zoom', factor: 'zoom', percent: 'zoom', scale: 'zoom' },
  edit: { find: 'text', query: 'text', search: 'text', with: 'replacement', replace: 'replacement', caseSensitive: 'matchCase', matchWord: 'wholeWord', wholeWords: 'wholeWord', replaceAll: 'all' },
}

/** The table of other names that applies to a command's parameters. */
const namesFor = (id) => PARAMETER_NAMES[id] ?? (id.startsWith('comment.') ? PARAMETER_NAMES.comment : id === 'view.zoom' ? PARAMETER_NAMES.view : /^edit\.(find|replace)$/.test(id) ? PARAMETER_NAMES.edit : {})

/**
 * The shared actions' default keys (CM-T1, CM-S2, CM-S7, CM-S8), as @kition/base/editor's
 * SHARED_KEYS: `commands` are the ids that are the action itself; `offMac` keys exist only off a Mac.
 */
export const SHARED_KEYS = [
  { label: 'the command palette', shortcut: 'Cmd+Shift+P', commands: [] },
  { label: 'Export…', shortcut: 'Cmd+Shift+E', commands: ['file.export'] },
  { label: 'Print…', shortcut: 'Cmd+P', commands: ['file.print'] },
  { label: 'New Comment', shortcut: 'Cmd+Alt+M', commands: ['comment.add'] },
  { label: 'Find…', shortcut: 'Cmd+F', commands: ['edit.find'] },
  { label: 'Replace…', shortcut: 'Cmd+Alt+F', commands: ['edit.replace', 'edit.find'] },
  { label: 'Replace…', shortcut: 'Cmd+H', commands: ['edit.replace', 'edit.find'], offMac: true },
  { label: 'Find Next', shortcut: 'Cmd+G', commands: ['edit.find'] },
  { label: 'Find Next', shortcut: 'F3', commands: ['edit.find'] },
  { label: 'Find Previous', shortcut: 'Cmd+Shift+G', commands: ['edit.find'] },
  { label: 'Find Previous', shortcut: 'Shift+F3', commands: ['edit.find'] },
  { label: 'Fit', shortcut: 'Cmd+0', commands: ['view.zoomToFit'] },
  { label: 'Zoom In', shortcut: 'Cmd+=', commands: ['view.zoomIn'] },
  { label: 'Zoom Out', shortcut: 'Cmd+-', commands: ['view.zoomOut'] },
]

/** Keys Kition keeps for itself, which no kit command binds (kit-editor's RESERVED_SHORTCUTS). */
const RESERVED = new Set(['Cmd+N', 'Cmd+W', 'Cmd+O', 'Cmd+P', 'Cmd+Q', 'Cmd+,', 'Cmd+S', 'Cmd+Shift+S', 'Cmd+T', 'Cmd+.'])

/** A key written as kits write it, with its modifiers in one order (`Shift+Cmd+e` is `Cmd+Shift+E`). */
const normalKey = (shortcut) => {
  const parts = String(shortcut).split('+')
  const key = parts.pop() ?? ''
  const order = ['Cmd', 'Ctrl', 'Alt', 'Shift']
  return [...order.filter((mod) => parts.includes(mod)), key.length === 1 ? key.toUpperCase() : key].join('+')
}

/**
 * The shared keys a command of the kit holds (CM-T4): there the kit's command keeps the key and the
 * shared action has none. Answers `{ shortcut, label, command, platforms }` for each.
 */
export function cededSharedKeys(commands, own = []) {
  const found = []
  // The keys the kit's editor code handles (kit.json `ui.keys`) hold like commands' keys.
  const keyed = [
    ...commands,
    ...own.map((entry) => (typeof entry === 'string' ? { id: `kit:${entry}`, shortcut: entry } : { id: `kit:${entry.key}`, shortcut: entry.key, platform: entry.platform })),
  ]
  for (const key of SHARED_KEYS) {
    const holder = keyed.find((command) => !key.commands.includes(command.id) && [command.shortcut, ...(command.moreShortcuts ?? [])].some((bound) => bound && !RESERVED.has(normalKey(bound)) && normalKey(bound) === normalKey(key.shortcut)))
    if (holder) found.push({ shortcut: key.offMac ? 'Ctrl+H' : key.shortcut, label: key.label, command: holder.id, platforms: key.offMac ? 'off a Mac' : holder.platform === 'mac' ? 'on a Mac' : holder.platform === 'other' ? 'off a Mac' : 'every platform' })
  }
  return found
}

/**
 * The shared actions a kit leaves with no entry at all (CM-T4): every default key ceded and no
 * other way in. The frame gives Export… its button, New Comment the panel's button, Find Next and
 * Find Previous Enter and Shift+Enter in the bar, and zoom the status bar's control; the palette
 * can be opened by the kit's editor. Find… and Replace… have a menu row when the command has a menu path.
 */
export function unreachableActions(commands, ceded, paletteEntry = false) {
  const keysOf = (label) => SHARED_KEYS.filter((key) => key.label === label)
  const allCeded = (label) => keysOf(label).every((key) => ceded.some((item) => item.shortcut === (key.offMac ? 'Ctrl+H' : key.shortcut)))
  const hasRow = (id) => commands.some((command) => command.id === id && Array.isArray(command.menu) && command.menu.length > 0)
  const out = []
  if (allCeded('the command palette') && !paletteEntry) out.push('The command palette')
  if (commands.some((command) => command.id === 'edit.find') && allCeded('Find…') && !hasRow('edit.find')) out.push('Find…')
  if (commands.some((command) => command.id === 'edit.replace') && allCeded('Replace…') && !hasRow('edit.replace')) out.push('Replace…')
  return out
}

/** Actions with one name in every kit (CM-T7), beside those whose label is a shared string (CM-T1). */
export const COMMON_NAMES = {
  'edit.undo': 'Undo',
  'edit.redo': 'Redo',
  'edit.cut': 'Cut',
  'edit.copy': 'Copy',
  'edit.paste': 'Paste',
  'edit.delete': 'Delete',
  'edit.duplicate': 'Duplicate',
  'edit.selectAll': 'Select All',
  'edit.deselectAll': 'Deselect All',
  'arrange.bringToFront': 'Bring to Front',
  'arrange.bringForward': 'Bring Forward',
  'arrange.sendBackward': 'Send Backward',
  'arrange.sendToBack': 'Send to Back',
  'arrange.group': 'Group',
  'arrange.ungroup': 'Ungroup',
}

/** Terms with one Chinese (zh-CN) translation in every kit (CM-T8). */
export const COMMON_TERMS = {
  Undo: '撤销',
  Redo: '重做',
  Duplicate: '创建副本',
  'Select All': '全选',
  'Deselect All': '取消选择',
  'Bring to Front': '置于顶层',
  'Bring Forward': '上移一层',
  'Send Backward': '下移一层',
  'Send to Back': '置于底层',
  'Flip Horizontal': '水平翻转',
  'Flip Vertical': '垂直翻转',
  Bold: '加粗',
  Italic: '倾斜',
  Underline: '下划线',
  Strikethrough: '删除线',
  'Font Size': '字号',
  'Align Left': '左对齐',
  'Align Right': '右对齐',
  Link: '链接',
  Quality: '质量',
  'Actual Size': '实际大小',
  'No matches': '没有匹配项',
  'Horizontal scroll': '横向滚动',
  'Vertical scroll': '纵向滚动',
}

/** Articles, conjunctions and prepositions, which stay small inside a title (CM-T5). */
const SMALL_WORDS = new Set('a above across after against along among an and around as at before behind below between but by during for from in into nor of off on onto or out over per the through to under until up via vs with within without'.split(' '))

/** Whether a title is in Title Case (CM-T5): every word but a small one inside it starts with a capital, and no period ends it. */
export function isTitleCase(title) {
  if (/[^.]\.$/.test(title)) return false
  const words = String(title).replace(/(\.\.\.|…)$/, '').split(/\s+/).filter(Boolean)
  return words.every((word, index) => {
    // A number (`32-bit`), a file extension (`(.vpe)`) and a name with its own capitals (`iPad`) are as they are.
    if (!/^[a-z]/.test(word.replace(/^["'“(]+/, '')) || /[A-Z]/.test(word)) return true
    return index > 0 && index < words.length - 1 && SMALL_WORDS.has(word)
  })
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

/** The first `limit` of a list, and how many more there are. */
const some = (list, limit = 8) => `${list.slice(0, limit).join(', ')}${list.length > limit ? ` and ${list.length - limit} more` : ''}`

/** Files and components of a kit's own that stand for a shared one (CM3), with the rule of the action. */
export const LOCAL_COPIES = [
  { pattern: /^(ExportDialog|ExportGroup|ExportPanel)$/, rule: 'CM-F7', shared: 'ExportDialog (useExport)' },
  { pattern: /^(CommentsPanel|CommentPanel|CommentThread|CommentMarker)$/, rule: 'CM-C10', shared: 'CommentsPanel, CommentThread, CommentMarker (useComments)' },
  { pattern: /^(ZoomControl|ZoomBox|ZoomField|ZoomBar|ZoomMenu)$/, rule: 'CM-S2', shared: 'ZoomControl (the frame status bar)' },
  { pattern: /^(FindBar|FindReplace|FindReplaceDialog|FindDialog|SearchReplace)$/, rule: 'CM-S7', shared: 'FindBar (useFind)' },
  { pattern: /^(PropertiesDialog|DocumentProperties|FileProperties|DocumentPropertiesDialog)$/, rule: 'CM-S10', shared: 'PropertiesDialog (useProperties)' },
]

/**
 * The formats a parameter applies to (CM-F3), from its description: a sentence `Formats: png, jpg.`
 * (the word `Formats:` at the start of the description or of a sentence in it, then extensions of
 * `exports` separated by commas, in any case). `null`: every format.
 */
export function parameterFormats(node) {
  const text = typeof node?.description === 'string' ? node.description : ''
  const match = text.match(/(?:^|[.;]\s+)Formats:\s*([A-Za-z0-9]+(?:\s*,\s*[A-Za-z0-9]+)*)/)
  return match ? match[1].split(',').map((item) => item.trim().toLowerCase()) : null
}

/** Ids that only fix the format or the scope of `file.export`: copies, whatever `commonOwn` says (CM-F1). */
const FIXED_COPY = /^file\.export(Pdf|Png|Svg|Csv|Html|Epub|Image|Bytes|Jpg|Jpeg|Gif|Mp4|Video|Audio|Media|Movie|Lottie|FramesPdf)$/

/** The sentence of a `format` that is not required because the path's extension decides (CM-F2). */
export const PATH_DECIDES = "Without it the path's extension decides."

const isReplaced = (id) => REPLACED.find((entry) => (typeof entry.id === 'string' ? entry.id === id : entry.id.test(id)))

/** The rule entries of a kit: `exempt(rule)` answers the reason when a rule or its group is listed. */
function exemptions(manifest) {
  const listed = Array.isArray(manifest.commonExempt) ? manifest.commonExempt : []
  return (rule) => {
    // What an agent may do with other people's comments is no kit's to except.
    if (rule === 'CM-C2a') return null
    for (const entry of listed) {
      if (typeof entry?.rule !== 'string') continue
      if (entry.rule === rule || (/^CM-[FCST]$/.test(entry.rule) && rule.startsWith(`${entry.rule}`) && /^\d*$/.test(rule.slice(entry.rule.length)))) return entry.reason ?? ''
    }
    return null
  }
}

/** A command's parameter names, from `schema` (ParameterSchemaSpec) or, without one, its `params` notation. */
function parameterNames(command) {
  if (command.schema && typeof command.schema === 'object') return Object.keys(command.schema)
  if (typeof command.params === 'string') return [...command.params.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\??\s*:/g)].map((match) => match[1]).filter((name, index, all) => all.indexOf(name) === index)
  return []
}

/**
 * Loads a built engine (a wasm-pack folder, or a ts-worker module) and answers its commands:
 * `{ commands, agentCommands, agentError }`, the second null for an engine without an agent face of
 * its own, and for one whose agent face fails, with why in the third.
 */
export async function engineCommands(dir, manifest) {
  const { module, class: className, runtime } = manifest.engine ?? {}
  const entry = path.join(dir, `${module}.js`)
  if (!module || !className || !fs.existsSync(entry)) return null
  const sdk = await import(pathToFileURL(entry).href)
  if (runtime === 'ts-worker') {
    if (typeof sdk.default === 'function') await sdk.default({ base: pathToFileURL(dir + path.sep).href, read: (name) => fs.readFileSync(path.join(dir, name)) })
  } else sdk.initSync({ module: fs.readFileSync(path.join(dir, `${module}_bg.wasm`)) })
  const Document = sdk[className]
  const size = manifest.creates?.[0]?.size ?? {}
  const doc = Document.create('Untitled', size.width ?? 612, size.height ?? 792)
  try {
    const commands = JSON.parse(doc.commands())
    // The rules of the editor's list are checked also when the agent's does not load.
    try {
      return { commands, agentCommands: typeof doc.agentCommands === 'function' ? JSON.parse(doc.agentCommands()) : null, agentError: null }
    } catch (error) {
      return { commands, agentCommands: null, agentError: error instanceof Error ? error.message : String(error) }
    }
  } finally {
    doc.free?.()
  }
}

const SOURCE = /\.(rs|ts|tsx|js|mjs)$/
const TEST_PATH = /(^|\/)(tests?|__tests__|fixtures|e2e|benches|vendor|node_modules|target|dist|public)(\/|$)|\.(test|spec)\.[a-z]+$|_tests?\.rs$/

function walk(dir, visit, base = dir, pattern = SOURCE) {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    const relative = path.relative(base, full).split(path.sep).join('/')
    if (entry.isDirectory()) {
      if (!TEST_PATH.test(`${relative}/`)) walk(full, visit, base, pattern)
    } else if (pattern.test(entry.name) && !TEST_PATH.test(relative)) visit(full, relative)
  }
}

/**
 * Whether the string at `match` is a key of the kit's strings, not a command id: an entry of a
 * catalog (`'comment.new': 'New Comment'`, `['comment.new', 'New Comment', …]`), or what `t(…)` or a
 * `label` names.
 */
function stringKey(text, match) {
  const before = text.slice(Math.max(0, match.index - 120), match.index)
  const after = text.slice(match.index + match[0].length, match.index + match[0].length + 24)
  return (/(^|[{,\n])\s*$/.test(before) && /^\s*:\s*["'`]/.test(after)) || (/\[\s*$/.test(before) && /^\s*,\s*["'`][^"'`]*[A-Z ]/.test(after)) || /\bt\([^()]*$|\blabel:\s*$/.test(before)
}

/** Replaced ids written as strings in the kit's Rust and TypeScript sources, tests aside. */
function replacedInSources(repo) {
  const found = new Map()
  const ids = /["'`]((?:file\.(?:export[A-Z]\w*|saveACopy)|kit:(?:export-[\w-]+|print|save-copy)|comment\.(?:new|threads|setStatus|replyCurrent|deleteCurrent|resolveCurrent|pane|open|zoom)|view\.commentsPane|edit\.clearComments))["'`]/g
  for (const root of ['crates', 'web/src', 'src']) {
    walk(path.join(repo, root), (file, relative) => {
      const text = fs.readFileSync(file, 'utf8')
      for (const match of text.matchAll(ids)) {
        if (!isReplaced(match[1]) || (!file.endsWith('.rs') && stringKey(text, match))) continue
        const where = `${root}/${relative}`
        found.set(match[1], [...new Set([...(found.get(match[1]) ?? []), where])])
      }
    })
  }
  return found
}

/** The shared strings of KitCommon (CM-T1), as kit-editor's SHARED_STRING_KEYS: a kit's catalog never defines them. */
const SHARED_STRING = /^(common[A-Z]\w*|fact[A-Z]\w*|microphone[A-Z]\w*|exported|exportedMany|exportShow|exportDocumentFolder|commandPalette|commandPaletteHint|commandPaletteNone|commandUnavailable|keyboardShortcuts|keyboardShortcutsTitle|keyboardShortcutsFrame|keyCeded|findNext|findPrevious|printRun|printFailed|propertiesFailed|commentNeedsPlace|commentsNotKept|commentPlaceHint)$/

/** Kit catalog entries under `web/src` that would shadow a shared string (CM-T1). */
function sharedStrings(repo) {
  const found = []
  walk(path.join(repo, 'web', 'src'), (file, relative) => {
    const keys = [...fs.readFileSync(file, 'utf8').matchAll(/(?:^|[\s{,])['"]?([A-Za-z]\w*)['"]?\s*:\s*['"`]/gm)].map((match) => match[1]).filter((key) => SHARED_STRING.test(key))
    if (keys.length) found.push(`web/src/${relative} (${[...new Set(keys)].join(', ')})`)
  })
  return found
}

/** Text in Chinese: Han characters and no Japanese kana. */
const isChinese = (text) => /[\u4e00-\u9fff]/.test(text) && !/[\u3040-\u30ff]/.test(text)
const bare = (text) => text.replace(/(\.\.\.|…+)$/, '').trim()

/**
 * The shared terms the kit's strings translate another way (CM-T8), as `{ term, chinese }`; `null`
 * when `web/src` has no Chinese for any of them. Read from the catalogs as kits write them: the
 * English text as the key (`'Select All': '全选'`), the English beside its Chinese (`'Select All',
 * '全选'`), or one key in both languages. A key of several English texts (`label`) names none of
 * them, and a single word under a key that says another thing (`cutout`) is not the action's: both
 * are left alone.
 */
function otherTerms(repo) {
  const english = new Map()
  const chinese = new Map()
  const said = []
  const add = (map, key, value) => map.set(key, [...(map.get(key) ?? []), value])
  walk(path.join(repo, 'web', 'src'), (file) => {
    const text = fs.readFileSync(file, 'utf8')
    for (const match of text.matchAll(/(?:(["'])((?:(?!\1)[^\\\n]|\\.)+)\1|([A-Za-z_]\w*))\s*:\s*(["'])((?:(?!\4)[^\\\n]|\\.)*)\4/g)) add(isChinese(match[5]) ? chinese : english, match[2] ?? match[3], match[5])
    for (const match of text.matchAll(/(["'])([A-Z](?:(?!\1)[^\\\n])*)\1\s*,\s*(["'])((?:(?!\3)[^\\\n])*)\3/g)) if (isChinese(match[4])) said.push([match[2], match[4]])
  }, undefined, /\.(tsx?|json)$/)
  const flat = (text) => text.toLowerCase().replace(/[^a-z]/g, '')
  let found = false
  const other = new Map()
  for (const [term, expected] of Object.entries(COMMON_TERMS)) {
    const same = (text) => bare(text).toLowerCase() === term.toLowerCase()
    const values = said.filter(([text]) => same(text)).map(([, value]) => value)
    for (const [key, list] of chinese) {
      const own = /\s/.test(term) || flat(key.split('.').pop() ?? '') === flat(term)
      if (same(key) || (own && english.has(key) && english.get(key).every(same))) values.push(...list)
    }
    if (values.length) found = true
    const wrong = [...new Set(values.map(bare))].filter((value) => value !== expected)
    if (wrong.length) other.set(term, wrong)
  }
  return found ? [...other].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([term, wrong]) => ({ term, chinese: wrong })) : null
}

/** Default author names in the kit's sources (`author: 'Kition Doc User'`): CM-C5 gives none (a warning). */
function defaultAuthors(repo) {
  const found = []
  for (const root of ['crates', 'web/src']) {
    walk(path.join(repo, root), (file, relative) => {
      for (const match of fs.readFileSync(file, 'utf8').matchAll(/\b(?:author|name)\b[^\n]{0,60}?["'`]([A-Z][A-Za-z ]* (?:User|Author)|Presenter|You)["'`]/g)) found.push(`${root}/${relative} ("${match[1]}")`)
    })
  }
  return [...new Set(found)].slice(0, 5)
}

/** Context menus under `web/src` that draw clipboard rows of their own, not through `clipboardItems` (CM-S4). */
function ownClipboardRows(repo) {
  const found = []
  walk(path.join(repo, 'web', 'src'), (file, relative) => {
    const text = fs.readFileSync(file, 'utf8')
    if (!/<ContextMenu\b/.test(text) || /\bclipboardItems\(/.test(text)) return
    if (/['"`](edit\.(cut|copy|paste))['"`]|label=\{?['"`](Cut|Copy|Paste)['"`]/.test(text)) found.push(`web/src/${relative}`)
  })
  return found
}

/** The files under `web/src` that draw a context menu, when none of the kit's uses `clipboardItems` (CM-S4). */
function menusWithoutClipboard(repo) {
  const menus = []
  let shared = false
  walk(path.join(repo, 'web', 'src'), (file, relative) => {
    const text = fs.readFileSync(file, 'utf8')
    if (/\bclipboardItems\(/.test(text)) shared = true
    if (/<ContextMenu\b/.test(text)) menus.push(`web/src/${relative}`)
  })
  return shared ? [] : menus.sort()
}

/** CM-T4 counts the palette opener the kit wires in editor source, including one forwarded to a menu by ref. */
function hasPaletteEntry(repo) {
  let found = false
  walk(path.join(repo, 'web', 'src'), (file) => {
    if (found) return
    const source = fs.readFileSync(file, 'utf8')
    if (!source.includes('useFramePalette') && !source.includes('CommandPalette')) return
    // Ignore examples in comments and strings. Keep the module name of the editor library's import for JSX below.
    const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
      (token) => /^['"]@kition\/(?:base|sdk)\/editor['"]$/.test(token) ? token : ' ')
    if (/\buseFramePalette\s*\(\s*\)\s*\??\.\s*show\b/.test(code)
      || (/<CommandPalette\b/.test(code) && /\bimport\s*\{[^}]*\bCommandPalette\b[^}]*\}\s*from\s*['"]@kition\/(?:base|sdk)\/editor['"]/.test(code))) {
      found = true
      return
    }
    const controllers = new Set([...code.matchAll(/\b(?:const|let)\s+([\w$]+)\s*=\s*useFramePalette\s*\(\s*\)/g)].map((match) => match[1]))
    found = [...code.matchAll(/([\w$]+)\s*\??\.\s*show\b/g)].some((match) => controllers.has(match[1]))
  })
  return found
}

/** Whether the kit's editor draws the frame's zoom control (an `EditorFrame` or `ShellFrame` given `zoom`). */
function frameZoom(repo) {
  let found = false
  walk(path.join(repo, 'web', 'src'), (file) => {
    if (!found && /<(EditorFrame|ShellFrame)\b[^>]*?\bzoom=\{/s.test(fs.readFileSync(file, 'utf8'))) found = true
  })
  return found
}

/** Whether a Rust source of the kit, its tests first of all, runs the contract of the comment commands. */
function runsCommentContract(repo) {
  const look = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).some((entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return !/^(node_modules|target|dist|\..*)$/.test(entry.name) && look(full)
      return entry.name.endsWith('.rs') && fs.readFileSync(full, 'utf8').split('\n').some((line) => !/^\s*\/\//.test(line) && line.includes('comments_ready::check('))
    })
  return look(repo)
}

/** Places under `web/src` that turn the frame's status bar off for good (CM-S3): `statusBar={false}`. */
function statusBarOff(repo) {
  const found = []
  walk(path.join(repo, 'web', 'src'), (file, relative) => {
    if (/\bstatusBar=\{\s*false\s*\}/.test(fs.readFileSync(file, 'utf8'))) found.push(`web/src/${relative}`)
  })
  return found
}

/** Files or components under `web/src` whose names say they are a kit's own copy of a shared component (CM3). */
function localCopies(repo) {
  const found = []
  walk(path.join(repo, 'web', 'src'), (file, relative) => {
    const base = path.basename(file).replace(/\.(tsx?|jsx?|mjs)$/, '')
    const text = fs.readFileSync(file, 'utf8')
    const declared = [...text.matchAll(/(?:export\s+)?(?:function|const|class)\s+([A-Z][A-Za-z0-9]*)\b/g)].map((match) => match[1])
    for (const copy of LOCAL_COPIES) {
      const names = [base, ...declared].filter((name, index, all) => copy.pattern.test(name) && all.indexOf(name) === index)
      if (names.length) found.push({ file: `web/src/${relative}`, names, rule: copy.rule, shared: copy.shared })
    }
  })
  return found
}

/**
 * Checks one kit repository. Answers `{ kit, declared, source, rules: [{ rule, status, messages }],
 * failed }`; `status` is `pass`, `info` (passes; what it says is how the kit is, CM-T4), `warn`
 * (passes, with something to look at), `fail`, `exempt`,
 * `n/a` (the kit has no such function) or `unchecked` (needs the command list).
 */
export async function checkCommon(repo, options = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'kit.json'), 'utf8'))
  const exempt = exemptions(manifest)
  const results = new Map()
  // A rule's status is the worst noted: fail, then unchecked, warn, info, pass, n/a.
  const RANK = ['n/a', 'pass', 'info', 'warn', 'unchecked', 'fail']
  const note = (rule, status, message) => {
    const result = results.get(rule) ?? { rule, status, messages: [] }
    if (RANK.indexOf(status) > RANK.indexOf(result.status)) result.status = status
    if (message) result.messages.push(message)
    results.set(rule, result)
  }

  let commands = null
  let agentCommands = null
  let source = 'none'
  /** Why an engine that is there gave no commands, or none for an agent. */
  let broken = null
  if (options.commands) {
    const read = JSON.parse(fs.readFileSync(options.commands, 'utf8'))
    commands = Array.isArray(read) ? read : read.commands
    agentCommands = read.agentCommands ?? null
    source = path.relative(repo, path.resolve(options.commands)) || options.commands
  } else {
    const candidates = options.module ? [options.module] : [path.join(repo, 'web', 'public', 'engine'), path.join(repo, 'web', 'dist', 'engine')]
    for (const dir of candidates) {
      try {
        const engine = await engineCommands(path.resolve(dir), manifest)
        commands = engine?.commands ?? null
        agentCommands = engine?.agentCommands ?? null
        if (engine) broken = engine.agentError && `the engine in ${path.relative(repo, path.resolve(dir))} does not list an agent's commands: ${engine.agentError}`
        if (engine?.agentError) note('engine', 'unchecked', broken)
      } catch (error) {
        broken = `the engine in ${path.relative(repo, path.resolve(dir))} did not load: ${error instanceof Error ? error.message : String(error)}`
        note('engine', 'unchecked', broken)
      }
      if (commands) {
        source = path.relative(repo, path.resolve(dir))
        break
      }
    }
  }
  const byId = new Map((commands ?? []).map((command) => [command.id, command]))
  const has = (id) => byId.has(id)

  // CM1: the set is declared.
  if (manifest.common === '1.0') note('CM1', 'pass')
  else note('CM1', 'fail', 'kit.json does not declare "common": "1.0"')

  // CM2: every exemption names a rule and a reason (the schema checks the shape; tools/check-manifest.mjs too).
  for (const [index, entry] of (Array.isArray(manifest.commonExempt) ? manifest.commonExempt : []).entries()) {
    if (typeof entry?.rule !== 'string' || !/^(CM3|CM-[FCST]([1-9][0-9]*)?)$/.test(entry.rule) || typeof entry?.reason !== 'string' || !entry.reason.trim()) note('CM2', 'fail', `commonExempt[${index}] needs a rule (CM-F7, CM-S, CM3) and a reason`)
  }
  if (!results.has('CM2')) note('CM2', 'pass')

  const exports = Array.isArray(manifest.exports) ? manifest.exports : []
  const extensions = exports.map((entry) => String(entry.extension).toLowerCase())

  // Section 3: the ids and parameter names of the functions the kit has.
  if (!commands) {
    note('§3', 'unchecked', 'no command list: build the engine (web/public/engine) or pass --module or --commands')
  } else {
    for (const id of EVERY_KIT) if (!has(id)) note(COMMON_COMMANDS[id].rule, 'fail', `no ${id}: every kit answers it`)
    for (const group of COMMAND_GROUPS) {
      const present = commands.some((command) => (typeof group.when === 'string' ? command.id === group.when : group.when.test(command.id)))
      if (!present) {
        // A kit without zoom commands that draws the frame's zoom control has CM-S2 through it.
        if (group.rule === 'CM-S2' && frameZoom(repo)) note('CM-S2', 'pass', "the frame's zoom control (no view.zoom* commands)")
        else note(group.rule, 'n/a')
        continue
      }
      const missing = group.ids.filter((id) => !has(id))
      if (missing.length) note(group.rule, 'fail', `has ${typeof group.when === 'string' ? group.when : 'the function'} but not ${missing.join(', ')}`)
    }
    for (const [id, spec] of Object.entries(COMMON_COMMANDS)) {
      const command = byId.get(id)
      if (!command) continue
      const names = parameterNames(command)
      const synonyms = namesFor(id)
      // A parameter under another kit's name for a common one fails; one the set does not name is
      // the kit's own, which section 3 does not forbid: a warning to look at.
      for (const name of names) {
        if (synonyms[name] && !names.includes(synonyms[name])) note(spec.rule, 'fail', `${id} takes "${name}": the common name is "${synonyms[name]}"`)
        else if (!spec.open && !spec.params.includes(name)) note(spec.rule, 'warn', `${id} takes "${name}", which is not one of its common parameters (${spec.params.join(', ') || 'none'})`)
      }
      if (!results.has(spec.rule)) note(spec.rule, 'pass')
    }
    if (!results.has('§3')) note('§3', 'pass')
  }

  // CM-C2a: the seven comment commands have one form for an agent in every kit with comments: one
  // that lists any of them to a person or to an agent, or says where it keeps them.
  const kit = String(manifest.id).replace(/^kit\./, '')
  const kept = Boolean(manifest.collaboration?.comments)
  const comments = kept || [commands, agentCommands].some((listed) => (listed ?? []).some((command) => Object.hasOwn(COMMENT_COMMANDS, command.id)))
  if (!commands || broken) {
    // An engine that is there and does not answer what an agent may do is no reason to pass: it was
    // given, or the kit has comments.
    if (broken && (options.module || comments)) note('CM-C2a', COMMENT_TODO.includes(kit) ? 'warn' : 'fail', broken)
    else note('CM-C2a', 'unchecked', broken ?? 'no command list')
  } else if (!comments) note('CM-C2a', 'n/a')
  else {
    const { status, messages } = commentVerdict(kit, agentCatalogue(agentCommands ?? commands, manifest))
    note('CM-C2a', status)
    for (const message of messages) note('CM-C2a', status, message)
    // Whose words a command changes, and what a save keeps, no catalogue says.
    if (!runsCommentContract(repo)) note('CM-C2a', COMMENT_TODO.includes(kit) ? 'info' : 'fail', "no test of the kit runs the contract of the comment commands (kition_headless::comments_ready::check)")
  }

  // Replaced ids (CM-F1, CM-F6, CM-C2): in the engine's list, and in the sources. A command the
  // kit lists in `commonOwn` is a product of its own, unless it only fixes a format or a scope.
  const own = new Set((Array.isArray(manifest.commonOwn) ? manifest.commonOwn : []).filter((entry) => typeof entry?.command === 'string' && typeof entry?.reason === 'string' && entry.reason.trim()).map((entry) => entry.command))
  const ownProduct = (id) => own.has(id) && !FIXED_COPY.test(id)
  for (const id of own) if (FIXED_COPY.test(id)) note('CM-F1', 'fail', `commonOwn lists ${id}, which only fixes the format or the scope of file.export: it is a copy, not a product of its own`)
  for (const command of commands ?? []) {
    const replaced = ownProduct(command.id) ? null : isReplaced(command.id)
    if (replaced) note(replaced.rule, 'fail', `the engine answers ${command.id}: use ${replaced.by}`)
    // A note.* command that writes comment threads (CM-C2, CM-T3).
    if (/^note\./.test(command.id) && /\bcomment/i.test(`${command.title ?? ''} ${command.description ?? ''}`)) note('CM-C2', 'fail', `${command.id} works on comments: comment threads use the comment namespace`)
  }
  for (const [id, files] of replacedInSources(repo)) {
    if (ownProduct(id)) continue
    const replaced = isReplaced(id)
    note(replaced.rule, 'fail', `${id} is named in ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}: use ${replaced.by}`)
  }

  // CM-F1, CM-F3, CM-F4: one export command, whose formats are the manifest's.
  if (!exports.length) {
    for (const rule of ['CM-F1', 'CM-F3', 'CM-F4']) note(rule, 'n/a')
  } else {
    const agentExport = manifest.agent?.export?.command
    if (agentExport !== undefined && agentExport !== 'file.export') note('CM-F4', 'fail', `agent.export.command is "${agentExport}": every format is written by file.export`)
    for (const entry of exports) if (entry.command !== undefined && entry.command !== 'file.export') note('CM-F4', 'fail', `exports.${entry.extension}.command is "${entry.command}": every entry names file.export`)
    if (!commands) {
      note('CM-F1', 'unchecked', 'no command list')
      note('CM-F3', 'unchecked', 'no command list')
      note('CM-F4', 'unchecked', 'no command list: the accepted formats are not checked')
    } else if (!has('file.export')) {
      note('CM-F1', 'fail', 'the manifest has exports, and the engine has no file.export')
    } else {
      note('CM-F1', 'pass')
      const schema = byId.get('file.export').schema ?? {}
      const accepted = Array.isArray(schema.format?.enum) ? schema.format.enum.map((item) => String(item).toLowerCase()) : null
      // `format` is required, unless the path's extension decides without it (CM-F2): the
      // description says so in the sentence "Without it the path's extension decides."
      if (!schema.format) note('CM-F2', 'fail', 'file.export takes no "format"')
      else if (schema.format.required !== true && !String(schema.format.description ?? '').includes(PATH_DECIDES)) note('CM-F2', 'fail', `file.export's "format" is neither required nor described with "${PATH_DECIDES}"`)
      if (accepted) {
        const notAccepted = extensions.filter((extension) => !accepted.includes(extension))
        const notListed = accepted.filter((format) => !extensions.includes(format))
        if (notAccepted.length) note('CM-F4', 'fail', `exports lists ${notAccepted.join(', ')}, which file.export's format does not accept`)
        if (notListed.length) note('CM-F4', 'fail', `file.export accepts ${notListed.join(', ')}, which exports does not list`)
      } else note('CM-F4', 'fail', 'file.export\'s "format" lists no enum, so the accepted formats cannot be compared with exports')
      // `quality` is 1 to 100 in every kit (CM-F2).
      if (schema.quality && (schema.quality.minimum !== undefined || schema.quality.maximum !== undefined) && !(schema.quality.minimum === 1 && schema.quality.maximum === 100)) note('CM-F2', 'warn', `file.export's "quality" runs ${schema.quality.minimum ?? '?'} to ${schema.quality.maximum ?? '?'}: it is 1 to 100 in every kit`)
      for (const [name, node] of Object.entries(schema)) {
        if (name === 'format') continue
        const formats = parameterFormats(node)
        const unknown = (formats ?? []).filter((format) => !extensions.includes(format))
        if (unknown.length) note('CM-F3', 'fail', `file.export's "${name}" names formats the kit does not export: ${unknown.join(', ')}`)
      }
      note('CM-F3', 'pass')
      note('CM-F4', 'pass')
    }
  }

  // CM-T4: shared keys the kit's commands hold stay theirs; reported as information, never a failure.
  if (commands) {
    const ceded = cededSharedKeys(commands, Array.isArray(manifest.ui?.keys) ? manifest.ui.keys : [])
    note('CM-T4', ceded.length ? 'info' : 'pass')
    for (const key of ceded) note('CM-T4', 'info', `${key.shortcut} is the kit's ${key.command} (${key.platforms}): ${key.label} has no key in this kit`)
    const paletteEntry = ceded.some((key) => key.label === 'the command palette') && hasPaletteEntry(repo)
    for (const label of unreachableActions(commands, ceded, paletteEntry)) note('CM-T4', 'info', `${label} has no key and no other entry in this kit: a person cannot reach it`)
  }

  // CM3: no kit-local copy of a shared component (each under the rule of its action).
  for (const copy of localCopies(repo)) note(copy.rule, 'fail', `${copy.file} defines ${copy.names.join(', ')}: use ${copy.shared} (CM3)`)
  for (const rule of ['CM-F7', 'CM-C10', 'CM-S2', 'CM-S7', 'CM-S10']) if (!results.has(rule)) note(rule, 'pass')

  // CM-C5: a comment's author is the host's, and without one the empty name: no kit default.
  const defaults = defaultAuthors(repo)
  if (defaults.length) note('CM-C5', 'warn', `a default author name: ${defaults.join('; ')}`)

  // CM-T1: the shared strings are the SDK's; a kit catalog that defines one fails.
  const shadowing = sharedStrings(repo)
  note('CM-T1', shadowing.length ? 'fail' : 'pass', shadowing.length ? `kit strings define shared ones (createKitStrings leaves them out): ${shadowing.join('; ')}` : undefined)

  // CM-T5 to CM-T7: the titles of the commands a menu shows. Warnings until the kits are brought to them.
  if (!commands) for (const rule of ['CM-T5', 'CM-T6', 'CM-T7']) note(rule, 'unchecked', 'no command list')
  else {
    const titled = commands.filter((command) => Array.isArray(command.menu) && command.menu.length > 0 && typeof command.title === 'string')
    const list = (found) => some(found.map((command) => `${command.id} "${command.title}"`))
    const cased = titled.filter((command) => !isTitleCase(command.title))
    note('CM-T5', cased.length ? 'warn' : 'pass', cased.length ? `${plural(cased.length, 'command title is', 'command titles are')} not in Title Case: ${list(cased)}` : undefined)
    const dotted = titled.filter((command) => command.title.includes('...'))
    note('CM-T6', dotted.length ? 'warn' : 'pass', dotted.length ? `${plural(dotted.length, 'command title has', 'command titles have')} three periods, not "…": ${list(dotted)}` : undefined)
    note('CM-T7', 'pass')
    for (const command of titled) {
      const name = Object.hasOwn(COMMON_NAMES, command.id) ? COMMON_NAMES[command.id] : null
      if (name && bare(command.title) !== name) note('CM-T7', 'warn', `${command.id} is "${command.title}": its name in every kit is "${name}"`)
    }
  }

  // CM-T8: the shared terms in Chinese. A warning too.
  const terms = otherTerms(repo)
  note('CM-T8', terms === null ? 'n/a' : terms.length ? 'warn' : 'pass')
  for (const { term, chinese } of terms ?? []) note('CM-T8', 'warn', `"${term}" is ${chinese.join(' and ')}: ${COMMON_TERMS[term]} in every kit`)

  // CM-S4: a context menu starts with clipboardItems' rows; one that draws its own is a warning,
  // and so is a kit with a clipboard whose menus never use them.
  const ownRows = ownClipboardRows(repo)
  const unshared = !ownRows.length && ['edit.cut', 'edit.copy', 'edit.paste'].some(has) ? menusWithoutClipboard(repo) : []
  if (unshared.length) note('CM-S4', 'warn', `no context menu starts with clipboardItems() (${some(unshared)})`)
  note('CM-S4', ownRows.length ? 'warn' : 'pass', ownRows.length ? `${ownRows.join(', ')} draw clipboard rows of their own: start the menu with clipboardItems()` : undefined)

  // CM-S3: every editor has the frame's status bar (a person may hide it; the kit does not).
  const off = statusBarOff(repo)
  note('CM-S3', off.length ? 'fail' : 'pass', off.length ? `${off.join(', ')} turn${off.length === 1 ? 's' : ''} the frame's status bar off (statusBar={false})` : undefined)

  for (const result of results.values()) {
    if (result.status !== 'fail') continue
    const reason = exempt(result.rule) ?? (result.messages.every((message) => message.endsWith('(CM3)')) ? exempt('CM3') : null)
    if (reason !== null) {
      result.status = 'exempt'
      result.messages.push(`exempt: ${reason}`)
    }
  }
  const order = (rule) => (rule === 'CM1' ? 0 : rule === 'CM2' ? 1 : rule === '§3' ? 2 : rule === 'engine' ? 9 : 3)
  const rules = [...results.values()].sort((a, b) => order(a.rule) - order(b.rule) || a.rule.localeCompare(b.rule, 'en', { numeric: true }))
  const declared = manifest.common === '1.0'
  const failed = rules.filter((result) => result.status === 'fail').length
  return { kit: manifest.id, declared, source, rules, failed }
}

function print(report) {
  console.log(`${report.kit}: KitCommon ${report.declared ? '1.0 declared' : 'not declared (report only)'}; commands from ${report.source}`)
  for (const result of report.rules) {
    console.log(`${result.status.toUpperCase().padEnd(9)} ${result.rule}`)
    for (const message of result.messages) console.log(`          ${message}`)
  }
  console.log(`${report.failed} rule(s) fail${report.declared ? '' : ' (not declared: exit 0)'}`)
}

const MODULES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'script', 'kits')

/** Writes the engine and the kit.json of the editor package `name@version` of `kit` into `to`. */
async function unpackEngine(kit, { name, version }, to) {
  const from = `package/${kit}-ui/`
  for (const [file, bytes] of readTarball(await download(name, version))) {
    if (file !== `${from}kit.json` && !file.startsWith(`${from}engine/`)) continue
    const target = path.join(to, file.slice(from.length))
    if (!target.startsWith(to + path.sep)) throw new Error(`${name}@${version} has a file outside its folder: ${file}`)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, bytes)
  }
}

/**
 * Compares the comment commands of the kits kition-sdk registers with their one form (CM-C2a).
 * Answers `[{ kit, source, status, messages }]`. `kits` is a folder of `<kit>-ui/` packages to read
 * instead of npm.
 */
export async function checkPublished({ kits, modules = MODULES } = {}) {
  const reports = []
  for (const kit of PUBLISHED_KITS) {
    const { source } = parseModule(fs.readFileSync(path.join(modules, `${kit}.ts`), 'utf8'))
    const unpacked = kits ? null : fs.mkdtempSync(path.join(os.tmpdir(), `kition-${kit}-`))
    const dir = unpacked ?? path.join(path.resolve(kits), `${kit}-ui`)
    try {
      if (unpacked) await unpackEngine(kit, source, unpacked)
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'kit.json'), 'utf8'))
      const engine = await engineCommands(path.join(dir, 'engine'), manifest)
      if (!engine) throw new Error('the package has no engine')
      if (engine.agentError) throw new Error(`the engine does not list an agent's commands: ${engine.agentError}`)
      const verdict = commentVerdict(kit, agentCatalogue(engine.agentCommands ?? engine.commands, manifest), { published: true })
      reports.push({ kit, source: kits ? dir : `${source.name}@${source.version}`, ...verdict })
    } catch (error) {
      reports.push({ kit, source: kits ? dir : `${source?.name}@${source?.version}`, status: 'fail', messages: [error instanceof Error ? error.message : String(error)] })
    } finally {
      if (unpacked) fs.rmSync(unpacked, { recursive: true, force: true })
    }
  }
  return reports
}

const invoked = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
if (invoked) {
  const args = process.argv.slice(2)
  const value = (flag) => {
    const index = args.indexOf(flag)
    return index >= 0 ? args[index + 1] : undefined
  }
  if (args.includes('--published')) {
    const reports = await checkPublished({ kits: value('--kits') })
    for (const { source, status, messages } of reports) {
      console.log(`${status.toUpperCase().padEnd(9)} ${source}`)
      for (const message of messages) console.log(`          ${message}`)
    }
    const count = (status) => reports.filter((report) => report.status === status).length
    console.log(`the comment commands of ${reports.length} kits (KitCommon CM-C2a): ${count('pass') + count('info')} right, ${count('warn')} to be changed, ${count('fail')} fail`)
    process.exit(count('fail') ? 1 : 0)
  }
  const repo = value('--repo')
  if (!repo || !fs.existsSync(path.join(repo, 'kit.json'))) {
    console.error('usage: check-common.mjs --repo <kit repository> [--module <engine dir>] [--commands <file>] [--json]\n       check-common.mjs --published [--kits <dir>]')
    process.exit(2)
  }
  const report = await checkCommon(path.resolve(repo), { module: value('--module'), commands: value('--commands') })
  if (args.includes('--json')) console.log(JSON.stringify(report, null, 2))
  else print(report)
  process.exit(report.declared && report.failed ? 1 : 0)
}
