#!/usr/bin/env node
// Checks the layering of the documentation under docs/, so that it holds by check, not by
// convention.
//
//   node tools/check-docs.mjs [--root <repository>] [--check | --write-known]
//
// Findings (each has a stable id; `<page>` is a path under docs/):
//   no-header:<page>               a page without a header (a foreign header, such as a skill's
//                                  `name:` with no `layer:`, is left alone)
//   bad-header:<page>              an unknown layer, no summary or read-when, a summary over 160
//   too-long:<page>                over its layer's line budget: map 150, architecture and standard
//                                  300 (docs/README.md 80); guide, contract and reference have none
//   section-too-long:<page>#<a>    a reference or contract section (between `##` headings) over 200
//   duplicate-rule:<page>:<id>     a rule id defined twice in one page (pages number their own)
//   missing-rule:<id>              a header's `rules:` names an id its page defines in no table row
//   unchecked-rule:<id>            a rule of a standard page with no Checked by (`review` is one)
//   missing-checker:<path>         a `checked-by:` entry or a Checked by cell names a repository
//                                  path that does not exist
//   broken-link:<page>-><target>   a relative link or image whose file or anchor does not exist
//                                  (outside docs/, only the file is checked)
//   private-reference:<page>:<s>   a page names a private repository or the runner pools
//   bad-route:<page>               docs/routes.json reads a page that does not exist
//
// Prints `<id>  <page>:<line>  <message>` per finding, then `N findings, M known, K new`. The known
// findings are in tools/docs-known.json, which only gets shorter: --check exits 1 on a new finding
// and on a known one that no longer occurs. --write-known writes every current finding to it.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LAYERS, SDK_ROOT, anchors, codeLines, expandRules, loadPages } from './docs-lib.mjs'

const BUDGET = { map: 150, architecture: 300, standard: 300 }
const README_BUDGET = 80
const SECTION_BUDGET = 200
const SUMMARY_MAX = 160
/** Names that belong to private repositories or infrastructure, never to a public page. */
const PRIVATE = [['kition', 'plan'].join('-'), 'kit-docs/', 'KitionCI']

/** A page's line count (a final newline ends the last line, it does not start one). */
const lineCount = (page) => (page.text.endsWith('\n') ? page.lines.length - 1 : page.lines.length)

/** The repository paths an entry of `checked-by` or a Checked by cell names. */
export function checkerPaths(text) {
  const out = []
  for (const word of String(text ?? '').split(/[;,\s]+/)) {
    let token = word.replace(/`/g, '').replace(/[.:)]+$/, '')
    token = token.split('::')[0].split('#')[0]
    if (!token.includes('/') || token.includes('://') || token.includes('*') || !/^[\w.@/-]+$/.test(token)) continue
    out.push(token.replace(/\/$/, ''))
  }
  return out
}

/** The links of a page outside code: { target, line }. */
export function links(text) {
  const code = codeLines(text)
  const out = []
  text.split('\n').forEach((raw, i) => {
    if (code[i]) return
    const line = raw.replace(/`[^`]*`/g, '')
    for (const match of line.matchAll(/\]\(\s*<?([^)\s>]*)>?/g)) out.push({ target: match[1], line: i + 1 })
    const reference = line.match(/^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/)
    if (reference) out.push({ target: reference[1], line: i + 1 })
  })
  return out
}

/** Every finding under `<root>/docs`. */
export function checkDocs(root) {
  const docs = path.join(root, 'docs')
  const pages = loadPages(root)
  const byPath = new Map(pages.map((page) => [page.path, page]))
  const anchorCache = new Map()
  const anchorsOf = (page) => {
    if (!anchorCache.has(page.path)) anchorCache.set(page.path, anchors(page.text))
    return anchorCache.get(page.path)
  }
  const findings = []
  const add = (id, file, line, message) => findings.push({ id, path: file, line, message })

  for (const page of pages) {
    const { header } = page
    const fields = header && !header.foreign ? header.fields : null
    if (!header) add(`no-header:${page.path}`, page.path, 1, 'no header (layer, summary, read-when)')
    if (fields) {
      const problems = []
      if (!LAYERS.includes(fields.layer)) problems.push(fields.layer ? `unknown layer ${fields.layer}` : 'no layer')
      if (!fields.summary) problems.push('no summary')
      else if (fields.summary.length > SUMMARY_MAX) problems.push(`summary is ${fields.summary.length} characters, over ${SUMMARY_MAX}`)
      if (!fields['read-when']) problems.push('no read-when')
      if (problems.length) add(`bad-header:${page.path}`, page.path, 1, problems.join('; '))
    }

    // Line budgets.
    const layer = fields?.layer
    const budget = page.path === 'README.md' ? README_BUDGET : BUDGET[layer]
    if (budget && lineCount(page) > budget) add(`too-long:${page.path}`, page.path, 1, `${lineCount(page)} lines, over the ${page.path === 'README.md' ? 'README' : layer} budget of ${budget}`)
    if (layer === 'reference' || layer === 'contract') {
      const cuts = page.headings.filter((heading) => heading.level <= 2)
      const starts = [{ line: 1, anchor: '' }, ...cuts]
      for (let i = 0; i < starts.length; i++) {
        const from = starts[i].line
        const to = i + 1 < starts.length ? starts[i + 1].line : lineCount(page) + 1
        if (to - from > SECTION_BUDGET) add(`section-too-long:${page.path}#${starts[i].anchor}`, page.path, from, `section of ${to - from} lines, over ${SECTION_BUDGET}`)
      }
    }

    // Rules.
    if (fields?.rules) {
      const defined = new Set(page.rules.map((rule) => rule.id))
      for (const id of expandRules(fields.rules)) {
        if (!defined.has(id)) add(`missing-rule:${id}`, page.path, header.lines.rules, `the header names ${id}, which no table row of this page defines`)
      }
    }
    if (layer === 'standard') {
      for (const rule of page.rules) {
        if (!rule.checkedBy) add(`unchecked-rule:${rule.id}`, page.path, rule.line, rule.checkedBy === null ? 'the table has no Checked by column' : 'empty Checked by (name a tool or test, or `review`)')
      }
    }

    // Checkers.
    const checkers = [
      ...(fields ? checkerPaths(fields['checked-by']).map((file) => ({ file, line: header.lines['checked-by'] })) : []),
      ...page.rules.flatMap((rule) => checkerPaths(rule.checkedBy).map((file) => ({ file, line: rule.line }))),
    ]
    for (const { file, line } of checkers) {
      if (!fs.existsSync(path.join(root, file))) add(`missing-checker:${file}`, page.path, line, `${file} does not exist`)
    }

    // Links.
    for (const { target, line } of links(page.text)) {
      if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('/')) continue
      const hash = target.indexOf('#')
      const file = hash < 0 ? target : target.slice(0, hash)
      const anchor = hash < 0 ? null : target.slice(hash + 1)
      let resolved
      try {
        resolved = file ? path.resolve(docs, path.dirname(page.path), decodeURI(file)) : path.join(docs, page.path)
      } catch {
        resolved = path.resolve(docs, path.dirname(page.path), file)
      }
      const id = `broken-link:${page.path}->${target}`
      if (!fs.existsSync(resolved)) {
        add(id, page.path, line, `${file} does not exist`)
        continue
      }
      const inside = resolved.startsWith(path.resolve(docs) + path.sep)
      if (anchor === null || !inside || !resolved.endsWith('.md')) continue
      const linked = byPath.get(path.relative(docs, resolved).split(path.sep).join('/'))
      if (linked && !anchorsOf(linked).has(anchor)) add(id, page.path, line, `${file || page.path} has no anchor #${anchor}`)
    }

    // Private names.
    for (const word of PRIVATE) {
      const index = page.lines.findIndex((line) => line.includes(word))
      if (index >= 0) add(`private-reference:${page.path}:${word}`, page.path, index + 1, `names ${word}, which is private`)
    }
  }

  // A rule is defined once in its page (the same id in two pages is two rules).
  for (const page of pages) {
    const first = new Map()
    for (const rule of page.rules) {
      if (!first.has(rule.id)) first.set(rule.id, rule.line)
      else add(`duplicate-rule:${page.path}:${rule.id}`, page.path, rule.line, `${rule.id} is defined again here (first at line ${first.get(rule.id)})`)
    }
  }

  // Routes.
  const routesFile = path.join(docs, 'routes.json')
  if (fs.existsSync(routesFile)) {
    const text = fs.readFileSync(routesFile, 'utf8')
    let routes = []
    try {
      routes = JSON.parse(text).routes ?? []
    } catch (error) {
      add('bad-route:routes.json', 'routes.json', 1, `not JSON: ${error.message}`)
    }
    const lines = text.split('\n')
    for (const route of routes) {
      for (const entry of route.read ?? []) {
        if (byPath.has(String(entry).split('#')[0])) continue
        const index = lines.findIndex((line) => line.includes(`"${entry}"`))
        add(`bad-route:${entry}`, 'routes.json', index + 1 || 1, `${route.match} reads ${entry}, which does not exist`)
      }
    }
  }

  const seen = new Set()
  return findings.filter((finding) => !seen.has(finding.id) && seen.add(finding.id))
}

/** How the findings compare with the known ids: how many are known, the new ids, the known ids gone. */
export function compareKnown(findings, knownIds) {
  const known = new Set(knownIds)
  const current = new Set(findings.map((finding) => finding.id))
  return {
    known: findings.filter((finding) => known.has(finding.id)).length,
    fresh: [...current].filter((id) => !known.has(id)),
    stale: [...known].filter((id) => !current.has(id)),
  }
}

function usage(message) {
  if (message) console.error(`check-docs: ${message}`)
  console.error('usage: check-docs.mjs [--root <dir>] [--check | --write-known]')
  process.exit(2)
}

function main() {
  const args = process.argv.slice(2)
  let root = SDK_ROOT
  let mode = null
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--root') {
      if (args[i + 1] === undefined) usage('--root needs a directory')
      root = path.resolve(args[++i])
    } else if (args[i] === '--check' || args[i] === '--write-known') {
      if (mode) usage('one of --check and --write-known')
      mode = args[i]
    } else usage(`unknown argument ${args[i]}`)
  }
  if (!fs.existsSync(path.join(root, 'docs'))) usage(`${root} has no docs/ folder`)
  const findings = checkDocs(root)
  const knownFile = path.join(root, 'tools', 'docs-known.json')
  if (mode === '--write-known') {
    const ids = [...new Set(findings.map((finding) => finding.id))].sort()
    fs.mkdirSync(path.dirname(knownFile), { recursive: true })
    fs.writeFileSync(knownFile, `${JSON.stringify({ format: 1, findings: ids }, null, 1)}\n`)
    console.log(`wrote ${ids.length} findings to ${path.relative(process.cwd(), knownFile) || knownFile}`)
    process.exit(0)
  }
  const knownIds = fs.existsSync(knownFile) ? JSON.parse(fs.readFileSync(knownFile, 'utf8')).findings : []
  const { known, fresh, stale } = compareKnown(findings, knownIds)
  for (const finding of findings) console.log(`${finding.id}  ${finding.path}:${finding.line}  ${finding.message}`)
  for (const id of stale) console.log(`stale known finding: ${id}`)
  console.log(`${findings.length} findings, ${known} known, ${fresh.length} new`)
  process.exit(mode === '--check' && (fresh.length || stale.length) ? 1 : 0)
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main()
