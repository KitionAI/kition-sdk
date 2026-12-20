#!/usr/bin/env node
// Looks things up in the documentation without reading whole pages.
//
//   node tools/docs.mjs [--root <repository>] --map | --find <word> | --rule [<page>:]<id> | --section <page>[#<anchor>] | --for <path>
//
//   --map            one line per page with a header, by layer (map, architecture, standard,
//                    contract, guide, reference): its path under docs/, summary and read-when; the
//                    pages without a header are only counted
//   --find <word>    the header fields and headings (# to ####) that contain the word, any case:
//                    `<page>:<line>  <text>`, at most 40 lines
//   --rule [<page>:]<id>  the rule's table row, its page and line, and its Checked by cell, for
//                    every page that defines it; `<page>:` (a path under docs/, `.md` optional, or a
//                    unique file stem such as `document-data`) picks one page
//   --section <p>#a  only that section of page <p> (under docs/), to the next heading of its level
//                    or higher; without `#a`, the page's header and its headings with line numbers
//   --for <path>     the pages to read before changing <path> (a path in this repository, or
//                    `kition-<kit>/...` in a kit), from the routes in docs/routes.json
//
// The root defaults to the repository this tool is in. Exit codes: 0 found, 1 not found, 2 usage.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LAYERS, SDK_ROOT, globToRegExp, loadPages } from './docs-lib.mjs'

const FIND_LIMIT = 40

const headed = (page) => page.header && !page.header.foreign

/** --map: the headed pages by layer, then how many have no header. */
export function mapLines(pages) {
  const lines = []
  const groups = [...LAYERS, ...new Set(pages.filter(headed).map((page) => page.header.fields.layer).filter((layer) => !LAYERS.includes(layer)))]
  for (const layer of groups) {
    const members = pages.filter((page) => headed(page) && page.header.fields.layer === layer)
    if (!members.length) continue
    lines.push(layer || '(no layer)')
    for (const page of members) {
      const { summary = '', 'read-when': readWhen = '' } = page.header.fields
      lines.push(`  ${page.path}  ${summary}  [read when: ${readWhen}]`)
    }
  }
  const bare = pages.filter((page) => !page.header).length
  if (bare) lines.push(`${bare} pages have no header yet`)
  return lines
}

/** --find: header fields and headings that contain the word. */
export function findPages(pages, word) {
  const needle = word.toLowerCase()
  const hits = []
  for (const page of pages) {
    if (headed(page)) {
      for (const [key, value] of Object.entries(page.header.fields)) {
        const text = `${key}: ${value}`
        if (text.toLowerCase().includes(needle)) hits.push(`${page.path}:${page.header.lines[key]}  ${text}`)
      }
    }
    for (const heading of page.headings) {
      if (heading.level <= 4 && heading.text.toLowerCase().includes(needle)) hits.push(`${page.path}:${heading.line}  ${'#'.repeat(heading.level)} ${heading.text}`)
    }
  }
  if (hits.length <= FIND_LIMIT) return hits
  return [...hits.slice(0, FIND_LIMIT), `… ${hits.length - FIND_LIMIT} more`]
}

/** The page a `--rule <page>:<id>` names: its path under docs/, with or without `.md`, or a unique file stem. */
export function pickPage(pages, name) {
  const wanted = name.replace(/^\.\//, '').replace(/^docs\//, '')
  const exact = pages.filter((page) => page.path === wanted || page.path === `${wanted}.md`)
  if (exact.length) return { pages: exact }
  const stem = pages.filter((page) => path.posix.basename(page.path, '.md') === wanted)
  if (stem.length > 1) return { error: `${name} names more than one page: ${stem.map((page) => page.path).join(', ')}` }
  if (!stem.length) return { error: `no page ${name}` }
  return { pages: stem }
}

/** --rule: the rule's row, where it is and its Checked by, one block per page that defines it. */
export function ruleLines(pages, spec) {
  const colon = spec.lastIndexOf(':')
  const id = colon < 0 ? spec : spec.slice(colon + 1)
  let scope = pages
  if (colon >= 0) {
    const picked = pickPage(pages, spec.slice(0, colon))
    if (picked.error) return { lines: [picked.error], code: 1 }
    scope = picked.pages
  }
  const found = scope.flatMap((page) => page.rules.filter((rule) => rule.id === id).map((rule) => ({ page, rule })))
  if (!found.length) return { lines: [colon < 0 ? `no rule ${id}` : `no rule ${id} in ${scope[0].path}`], code: 1 }
  const blocks = found.map(({ page, rule }) => {
    const checked = rule.checkedBy === null ? '(the table has no Checked by column)' : rule.checkedBy || '(empty)'
    return [rule.cells.join(' | '), `  ${page.path}:${rule.line}`, `  checked by: ${checked}`]
  })
  return { lines: blocks.flatMap((block, i) => (i ? ['', ...block] : block)), code: 0 }
}

/** --section: one section of a page, or the page's header and headings. */
export function sectionLines(pages, spec) {
  const hash = spec.indexOf('#')
  const file = hash < 0 ? spec : spec.slice(0, hash)
  const anchor = hash < 0 ? null : spec.slice(hash + 1)
  const page = pages.find((each) => each.path === file.replace(/^\.\//, '').replace(/^docs\//, ''))
  if (!page) return { lines: [`no page ${file}`], code: 1 }
  if (anchor === null) {
    const lines = []
    if (page.header) lines.push(...page.lines.slice(1, page.header.end - 1), '')
    else lines.push('(no header yet)', '')
    const width = String(page.headings.at(-1)?.line ?? 0).length
    for (const heading of page.headings) {
      lines.push(`  ${String(heading.line).padStart(width)}  ${'  '.repeat(Math.max(0, heading.level - 2))}${'#'.repeat(heading.level)} ${heading.text}  (#${heading.anchor})`)
    }
    return { lines, code: 0 }
  }
  const index = page.headings.findIndex((heading) => heading.anchor === anchor)
  if (index < 0) return { lines: [`no section #${anchor} in ${page.path}`], code: 1 }
  const start = page.headings[index]
  const next = page.headings.slice(index + 1).find((heading) => heading.level <= start.level)
  return { lines: page.lines.slice(start.line - 1, next ? next.line - 1 : page.lines.length), code: 0 }
}

/** The routes of docs/routes.json. */
export function readRoutes(root) {
  const file = path.join(root, 'docs', 'routes.json')
  if (!fs.existsSync(file)) return []
  return JSON.parse(fs.readFileSync(file, 'utf8')).routes ?? []
}

/** --for: the pages of every route that matches the path, once each, with their summaries. */
export function forPath(root, pages, target) {
  const wanted = target.replace(/^\.\//, '')
  const read = []
  for (const route of readRoutes(root)) {
    if (!globToRegExp(route.match).test(wanted)) continue
    for (const page of route.read ?? []) if (!read.includes(page)) read.push(page)
  }
  if (!read.length) return { lines: [`no route for ${target}`], code: 1 }
  const lines = read.map((name) => {
    const page = pages.find((each) => each.path === name.split('#')[0])
    if (!page) return `${name}  (missing page)`
    return `${name}  ${headed(page) ? page.header.fields.summary : '(no header yet)'}`
  })
  return { lines, code: 0 }
}

function usage(message) {
  if (message) console.error(`docs: ${message}`)
  console.error('usage: docs.mjs [--root <dir>] --map | --find <word> | --rule [<page>:]<id> | --section <page>[#<anchor>] | --for <path>')
  process.exit(2)
}

function main() {
  const args = process.argv.slice(2)
  let root = SDK_ROOT
  let mode = null
  let value = null
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--root') {
      if (args[i + 1] === undefined) usage('--root needs a directory')
      root = path.resolve(args[++i])
    } else if (arg === '--map') {
      if (mode) usage('one mode at a time')
      mode = arg
    } else if (['--find', '--rule', '--section', '--for'].includes(arg)) {
      if (mode) usage('one mode at a time')
      if (args[i + 1] === undefined) usage(`${arg} needs a value`)
      mode = arg
      value = args[++i]
    } else usage(`unknown argument ${arg}`)
  }
  if (!mode) usage()
  const pages = loadPages(root)
  const result =
    mode === '--map'
      ? { lines: mapLines(pages), code: 0 }
      : mode === '--find'
        ? (() => {
            const lines = findPages(pages, value)
            return lines.length ? { lines, code: 0 } : { lines: [`nothing matches ${value}`], code: 1 }
          })()
        : mode === '--rule'
          ? ruleLines(pages, value)
          : mode === '--section'
            ? sectionLines(pages, value)
            : forPath(root, pages, value)
  for (const line of result.lines) console.log(line)
  process.exit(result.code)
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main()
