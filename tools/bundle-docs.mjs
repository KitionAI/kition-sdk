// What documents the SDK bundle carries (tools/sdk-bundle.mjs) and whether their links hold: a
// bundle holder has only the bundle, so every relative link in it must name a file in it.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/** The examples the guide links to, as their repository tracks them (no builds, no node_modules). */
export const SHIPPED_EXAMPLES = ['agent-mcp', 'embed-app', 'hosts', 'sdk-scripts', 'viewer-chat']

/** The repositories whose files a bundle carries, by their folder in this checkout: this one and the base (`base/`). */
const REPOSITORIES = { '': 'https://github.com/KitionAI/kition-sdk', base: 'https://github.com/KitionPkg/kition-base' }

/** The files of one of the two that the bundle carries, by their path in it. */
function filesOf(root) {
  const tree = (dir) => !fs.existsSync(path.join(root, dir)) ? [] :
    fs
      .readdirSync(path.join(root, dir), { recursive: true })
      .map((file) => path.join(dir, file))
      .filter((file) => fs.statSync(path.join(root, file)).isFile())
  const schemas = fs
    .readdirSync(path.join(root, 'schemas'))
    .filter((file) => file.endsWith('.schema.json') || file === 'shared-types.json')
    .map((file) => path.join('schemas', file))
  const examples = execFileSync('git', ['ls-files', ...SHIPPED_EXAMPLES.map((name) => `examples/${name}`)], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
  return [...tree('docs/sdk'), ...tree('docs/platform'), ...schemas, ...examples]
}

/**
 * The files the bundle carries, by their path in it, each with where it is: the SDK guide and the
 * platform documents it links to (the Kit Process Protocol, the host and engine contracts, the
 * capability sets), the schemas, the examples, the changelog and the licence. Those of the base are at
 * the same paths as the SDK's. (The KHP, from a KHP specification checkout, goes to `docs/khp/`.)
 */
export function shippedFiles(root) {
  const files = new Map()
  for (const folder of Object.keys(REPOSITORIES)) {
    for (const file of filesOf(path.join(root, folder))) {
      if (files.has(file)) throw new Error(`${file} is in the SDK and in the base`)
      files.set(file, path.join(root, folder, file))
    }
  }
  for (const file of ['CHANGELOG.md', 'LICENSE']) files.set(file, path.join(root, file))
  return files
}

/** The text of the page `file` with its links to pages on GitHub that `files` holds made relative: in the bundle they open there. */
export function linkedLocally(text, file, files) {
  return text.replace(/\]\((https:\/\/github\.com\/[^/]+\/[^/]+)\/blob\/main\/([^)\s#]+)(#[^)\s]*)?\)/g, (link, repository, target, anchor = '') =>
    Object.values(REPOSITORIES).includes(repository) && files.has(target) && target.startsWith('docs/') ? `](${path.posix.relative(path.posix.dirname(file), target)}${anchor})` : link)
}

/** Writes the bundle's files (`shippedFiles`) into `dir`; answers where each is. */
export function shipFiles(root, dir) {
  const files = shippedFiles(root)
  return [...files].map(([file, from]) => {
    const to = path.join(dir, file)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    if (file.startsWith('docs/') && file.endsWith('.md')) fs.writeFileSync(to, linkedLocally(fs.readFileSync(from, 'utf8'), file, files))
    else fs.copyFileSync(from, to)
    return to
  })
}

/** Every relative link of `dir`'s Markdown that names no file in `dir`: `file -> target`. */
export function brokenLinks(dir) {
  const broken = []
  for (const file of fs.readdirSync(dir, { recursive: true }).filter((file) => file.endsWith('.md'))) {
    // Code is never a link: fenced blocks, and inline spans (a regex such as `^[a-z](?:x)?$`).
    const text = fs.readFileSync(path.join(dir, file), 'utf8').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '')
    for (const match of text.matchAll(/\]\(([^)\s#]+)(?:#[^)\s]*)?\)/g)) {
      const target = match[1]
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue
      const resolved = path.resolve(dir, path.dirname(file), decodeURI(target))
      if (!resolved.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(resolved)) broken.push(`${file} -> ${target}`)
    }
  }
  return broken
}
