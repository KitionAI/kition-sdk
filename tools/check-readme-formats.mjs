#!/usr/bin/env node
// Checks the README's formats table against kit.json (docs/standards/kit-repository.md, KR6): under
// "### Formats", "| Opens | Creates | Exports |" names the extensions of kit.json's formats, creates
// and exports, each in its column, and no other. A person who reads the page and an agent that reads
// kit.json are told the same.
//
//   node tools/check-readme-formats.mjs --repo <kit checkout> [--repo ...]
//
// tools/sync-community.mjs reports the same findings with the rest of the README's. Exits 1 on a
// finding, 2 when README.md or kit.json cannot be read. Needs Node only (no install): Kition's kit CI
// runs it from a sparse checkout, for a change of text alone too.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

/** The text's lines as a reader sees them: fenced code blocks (and their fences) and HTML comments blanked. */
export function prose(text) {
  let fence = null
  let comment = false
  return text.split(/\r?\n/).map((line) => {
    if (!comment) {
      const marker = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(line)
      if (fence === null && marker) {
        fence = marker[1]
        return ''
      }
      if (fence !== null) {
        // The fence that closes is one of the same character, no shorter, with nothing after it.
        if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null
        return ''
      }
    }
    let shown = ''
    let rest = line
    while (rest) {
      const at = rest.indexOf(comment ? '-->' : '<!--')
      if (at < 0) {
        if (!comment) shown += rest
        break
      }
      if (!comment) shown += rest.slice(0, at)
      rest = rest.slice(at + (comment ? 3 : 4))
      comment = !comment
    }
    return shown
  })
}

/** What kit.json says of each column of the table: the field, and its extensions. */
const COLUMNS = {
  Opens: ['formats', (manifest) => (manifest.formats ?? []).flatMap((format) => format.extensions ?? [])],
  Creates: ['creates', (manifest) => (manifest.creates ?? []).map((created) => created.extension)],
  Exports: ['exports', (manifest) => (manifest.exports ?? []).map((exported) => exported.extension)],
}

/** The cells of a table's row; the bars at its ends may be left out. */
const cellsOf = (line) => line.trim().replace(/^\||\|$/g, '').split('|')

/** The cells of each row of the table whose head is line `head`: a table goes on to an empty line or a heading. */
function rows(lines, head) {
  const after = lines.slice(head + 2)
  const end = after.findIndex((line) => !line.trim() || /^ {0,3}#{1,6}(\s|$)/.test(line))
  return after.slice(0, end < 0 ? undefined : end).map(cellsOf)
}

/** The code in `text`, without its backticks. */
const CODE = /(?<!`)(`+)(?!`)(.*?[^`])\1(?!`)/g

/** Findings about the README's formats table, as strings. An extension is written as code, `.md`. */
export function checkFormats(readme, manifest) {
  const lines = prose(readme)
  const heading = lines.findIndex((line) => /^###\s+Formats\s*$/.test(line))
  const next = lines.findIndex((line, index) => index > heading && /^#{1,3}\s/.test(line))
  const names = Object.keys(COLUMNS)
  const head = heading < 0 ? -1 : lines.slice(0, next < 0 ? undefined : next).findIndex((line, index) => index > heading && line.trim() === `| ${names.join(' | ')} |`)
  if (head < 0) return [`no table "| ${names.join(' | ')} |" under "### Formats"`]
  const line = cellsOf(lines[head + 1] ?? '')
  if (line.length !== names.length || !line.every((cell) => /^\s*:?-+:?\s*$/.test(cell))) return [`the formats table has no line "| ${names.map(() => '---').join(' | ')} |" under its head, so it is not shown as a table`]
  const table = rows(lines, head)
  const uneven = table.filter((cells) => cells.length !== names.length)
  if (uneven.length > 0) return [`the formats table has a row of ${uneven[0].length} cells; it has ${names.length} columns`]
  return names.flatMap((name, column) => {
    const [field, extensions] = COLUMNS[name]
    const text = table.map((cells) => cells[column]).join(' ')
    const wanted = new Set(extensions(manifest).map((extension) => `.${extension.toLowerCase()}`))
    const code = [...text.matchAll(CODE)].map((match) => match[2].trim())
    const said = new Set(code.filter((span) => /^\.[A-Za-z0-9]+$/.test(span)).map((span) => span.toLowerCase()))
    const other = [...new Set(code.filter((span) => !/^\.[A-Za-z0-9]+$/.test(span)))]
    const plain = [...new Set([...text.replace(CODE, ' ').matchAll(/(?<![\w.])\.[A-Za-z0-9]+/g)].map((match) => match[0]))]
    const list = (set, without) => [...set].filter((extension) => !without.has(extension)).sort().join(', ')
    const [missing, extra] = [list(wanted, said), list(said, wanted)]
    return [
      ...(missing ? [`the formats table's ${name} column lacks ${missing} (kit.json's ${field})`] : []),
      ...(extra ? [`the formats table's ${name} column names ${extra}, which kit.json's ${field} does not have`] : []),
      ...(plain.length > 0 ? [`the formats table's ${name} column names ${plain.join(', ')} as plain text; write an extension as code`] : []),
      ...(other.length > 0 ? [`the formats table's ${name} column has the code \`${other.join('`, `')}\`; code there is one extension, like \`.md\``] : []),
    ]
  })
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { repo: { type: 'string', multiple: true } } })
  if (!values.repo) {
    console.error('usage: check-readme-formats.mjs --repo <kit checkout> [--repo ...]')
    process.exit(2)
  }
  let failed = 0
  for (const repo of values.repo) {
    try {
      const read = (file) => fs.readFileSync(path.join(repo, file), 'utf8')
      const findings = checkFormats(read('README.md'), JSON.parse(read('kit.json')))
      for (const finding of findings) console.error(`FAIL ${path.join(repo, 'README.md')}: ${finding}`)
      if (findings.length > 0) failed = Math.max(failed, 1)
      else console.log(`PASS ${path.join(repo, 'README.md')}: the formats are the ones of kit.json`)
    } catch (error) {
      console.error(`FAIL ${repo}: ${error.message}`)
      failed = 2
    }
  }
  process.exitCode = failed
}
