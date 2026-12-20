// What tools/docs.mjs and tools/check-docs.mjs read from the Markdown pages under docs/: each page's
// header (a flat YAML front matter), its headings with their GitHub anchors, and its rule rows.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The layers a page header may name, in the order the map lists them. */
export const LAYERS = ['map', 'architecture', 'standard', 'contract', 'guide', 'reference']

/** A rule id: one to three capitals and one to three digits (D5, K12, S1). */
export const RULE_ID = /^[A-Z]{1,3}[0-9]{1,3}$/

/**
 * A page's header: the lines between a first line `---` and the next `---`, each `key: value` (a
 * value is one line; ` # ...` after it is a comment). Null when the page has none. `lines` gives
 * each key's line (1-based), `end` the closing line, `foreign` a header of another format (a skill's
 * `name:` with no `layer:`).
 */
export function parseHeader(text) {
  const lines = text.split('\n')
  if (lines[0].trim() !== '---') return null
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---')
  if (end < 0) return null
  const fields = {}
  const at = {}
  for (let i = 1; i < end; i++) {
    const match = lines[i].match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/)
    if (!match) continue
    fields[match[1]] = match[2].replace(/\s+#\s.*$/, '').trim()
    at[match[1]] = i + 1
  }
  return { fields, lines: at, end: end + 1, foreign: 'name' in fields && !('layer' in fields) }
}

/** `D1-D3, K1` -> [D1, D2, D3, K1]: a range runs by number under one prefix. */
export function expandRules(list) {
  const ids = []
  for (const part of String(list ?? '').split(/[,;\s]+/).filter(Boolean)) {
    const range = part.match(/^([A-Z]{1,3})([0-9]{1,3})-([A-Z]{1,3})?([0-9]{1,3})$/)
    if (range && (!range[3] || range[3] === range[1])) {
      for (let n = Number(range[2]); n <= Number(range[4]); n++) ids.push(`${range[1]}${n}`)
    } else ids.push(part)
  }
  return ids
}

/** For each line, whether it is inside a fenced code block (the fences included). */
export function codeLines(text) {
  const out = []
  let fence = null
  for (const line of text.split('\n')) {
    const match = line.match(/^ {0,3}(`{3,}|~{3,})/)
    if (fence) {
      out.push(true)
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length && !line.trim().slice(match[1].length).trim()) fence = null
    } else if (match) {
      out.push(true)
      fence = match[1]
    } else out.push(false)
  }
  return out
}

/** A heading's text as GitHub renders it: links to their text, no code ticks, emphasis or tags. */
function plain(text) {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[`*]/g, '')
}

/** GitHub's anchor for a heading: lower case, punctuation dropped, each space a `-`. */
export function slug(text) {
  return plain(text)
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M} _-]/gu, '')
    .replace(/ /g, '-')
}

/** The ATX headings outside code: { level, text, line (1-based), anchor }, repeats numbered `-1`, `-2`. */
export function headings(text) {
  const code = codeLines(text)
  const seen = new Map()
  const out = []
  text.split('\n').forEach((line, i) => {
    if (code[i]) return
    const match = line.match(/^ {0,3}(#{1,6})\s+(.*?)\s*$/)
    if (!match) return
    const title = match[2].replace(/(^|\s+)#+\s*$/, '').trim()
    const base = slug(title)
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    out.push({ level: match[1].length, text: title, line: i + 1, anchor: count ? `${base}-${count}` : base })
  })
  return out
}

/** Every anchor a link can name in a page: its headings' and `<a id>`/`<a name>` targets. */
export function anchors(text) {
  const set = new Set(headings(text).map((h) => h.anchor))
  for (const match of text.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) set.add(match[1])
  return set
}

const cells = (line) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim())
const isTableLine = (line) => line.trim().startsWith('|')
const isSeparator = (line) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line)

/** The header cells that open a rule table: `#`, `Rule`, `Id` or nothing, bold or not. */
const RULE_HEADS = new Set(['#', 'rule', 'id', ''])
const unbold = (cell) => cell.replace(/^(\*\*|__)(.*)\1$/, '$2').trim()

/**
 * The rule rows of a page: rows (outside code) whose first cell is a rule id, bold or not, of a
 * rule table. A rule table's header row starts with `#`, `Rule`, `Id` or an empty cell, and at
 * least two of its rows have ids of one letter prefix (so a table of keys such as F1 is not one).
 * `checkedBy` is the cell under the table's `Checked by` column, or null when it has none.
 */
export function ruleRows(text) {
  const code = codeLines(text)
  const lines = text.split('\n')
  const rows = []
  for (let i = 0; i < lines.length; i++) {
    if (code[i] || !isTableLine(lines[i]) || i + 1 >= lines.length || !isSeparator(lines[i + 1])) continue
    const head = cells(lines[i])
    let end = i + 2
    while (end < lines.length && !code[end] && isTableLine(lines[end])) end++
    const index = head.findIndex((cell) => cell.replace(/[*_]/g, '').trim().toLowerCase() === 'checked by')
    const column = index < 0 ? null : index
    const table = []
    for (let j = i + 2; j < end; j++) {
      const row = cells(lines[j])
      const id = unbold(row[0])
      if (!RULE_ID.test(id)) continue
      row[0] = id
      table.push({ id, cells: row, line: j + 1, checkedBy: column === null ? null : (row[column] ?? '') })
    }
    const prefixes = new Map()
    for (const { id } of table) {
      const prefix = id.match(/^[A-Z]+/)[0]
      prefixes.set(prefix, (prefixes.get(prefix) ?? 0) + 1)
    }
    if (RULE_HEADS.has(unbold(head[0]).toLowerCase()) && [...prefixes.values()].some((count) => count >= 2)) rows.push(...table)
    i = end - 1
  }
  return rows
}

// `*` within a folder, `**` across folders (a leading `**` and slash also match no folder), anchored.
export function globToRegExp(glob) {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        out += '(?:.*/)?'
        i += 2
      } else {
        out += '.*'
        i += 1
      }
    } else if (c === '*') out += '[^/]*'
    else if (c === '?') out += '[^/]'
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`)
}

/** The Markdown pages under `<root>/docs`, sorted, each read and parsed once. */
export function loadPages(root) {
  const docs = path.join(root, 'docs')
  if (!fs.existsSync(docs)) return []
  return fs
    .readdirSync(docs, { recursive: true })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => file.endsWith('.md') && fs.statSync(path.join(docs, file)).isFile())
    .sort()
    .map((file) => {
      const text = fs.readFileSync(path.join(docs, file), 'utf8')
      return { path: file, text, lines: text.split('\n'), header: parseHeader(text), headings: headings(text), rules: ruleRows(text) }
    })
}

/** The repository this tool belongs to. */
export const SDK_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
