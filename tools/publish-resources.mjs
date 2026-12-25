#!/usr/bin/env node
// Publishes the files kits bring that are not in their engines (docs/standards/kit-resources.md) on npm:
// one package for each group of kition-resources, @kition/resource-<kind>-<group>, with the group's
// files, their licence and a README that says whose they are. That repository's workflow Publish runs it.
//
//   node tools/publish-resources.mjs --from <kition-resources checkout> --registry <address> [--dry-run] [--provenance]
//       Publishes every group whose version the registry lacks, then waits until the registry shows
//       each with its bytes. A group has a version of its own (its resource.json), which rises when a
//       file of it changes and not with a release: most runs publish nothing. It fails, before it
//       publishes anything, when the registry has a group's version with other files. Run again after
//       a failure, it publishes what is left. --dry-run packs and lists, and publishes nothing;
//       --provenance is `npm publish --provenance` (in a workflow with `id-token: write`).
//       KITION_NPM_SCOPE is the npm scope (@kition); npm publishes as it is logged in.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_SCOPE, npmScope, registryVersion, tarballPath } from './kit-npm.mjs'
import { pack, waitVisible } from './kit-npm-package.mjs'
import { KINDS, filesOfPackage, packageOf, readGroup, sha256 } from './resources.mjs'

/** The repository that has the groups: npm takes a provenance only from the one a package names. */
const REPOSITORY = 'https://github.com/KitionAI/kition-resources'

/** Every group of the kition-resources checkout `root`. */
export function groupsIn(root) {
  return Object.keys(KINDS).flatMap((kind) => {
    const names = fs.existsSync(path.join(root, kind)) ? fs.readdirSync(path.join(root, kind), { withFileTypes: true }) : []
    return names.filter((entry) => entry.isDirectory()).map((entry) => `${kind}/${entry.name}`).sort().map((group) => readGroup(group, root))
  })
}

/** What npm shows of the package `name`: whose files they are, where they come from and their terms. */
function readmeOf({ group, title, authors, source, changes, license, files }, name) {
  const size = (bytes) => (bytes < 1e5 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`)
  return `# ${name}

${title}, for the kits of [Kition](https://kition.ai). \`kition\` and Kition Desktop install these files
once on a computer, for every kit that uses them. They are not Kition's work:

- **Authors:** ${authors}
- **From:** ${source}
- **Changed by Kition:** ${changes ?? 'nothing; these are the files the authors published.'}
- **License:** ${license.id}, in [${license.text}](${license.text})

| File | Size | SHA-256 |
| --- | --- | --- |
${files.map((file) => `| \`${file.path}\` | ${size(file.bytes.length)} | \`${sha256(file.bytes)}\` |`).join('\n')}

Kition keeps them in [kition-resources](${REPOSITORY}/tree/main/${group}). The version
rises only when a file changes, not with Kition's releases.
`
}

/** Writes the npm package of the group `read` as a folder in `out`; answers its name and version. */
export function writePackage(read, out, scope = DEFAULT_SCOPE) {
  const { group, version, title, authors, license, files } = read
  const name = packageOf(group, scope)
  const folder = path.join(out, name.slice(name.indexOf('/') + 1))
  fs.rmSync(folder, { recursive: true, force: true })
  for (const file of files) {
    fs.mkdirSync(path.join(folder, path.dirname(file.path)), { recursive: true })
    fs.writeFileSync(path.join(folder, file.path), file.bytes)
  }
  const manifest = {
    name,
    version,
    description: `${title}, for Kition's kits. kition installs it for the kits that use it.`,
    author: { name: authors },
    license: license.id,
    repository: { type: 'git', url: `git+${REPOSITORY}.git`, directory: group },
    files: [group.split('/')[0]],
  }
  fs.writeFileSync(path.join(folder, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  fs.writeFileSync(path.join(folder, 'README.md'), readmeOf(read, name))
  return { name, version, folder }
}

/**
 * Those of `groups` whose version `registry` lacks. One it has must have the group's files: the locks
 * of kits name the version, and a version is published once.
 */
export async function unpublished(groups, registry, { scope = DEFAULT_SCOPE, fetchImpl = globalThis.fetch } = {}) {
  const base = registry.endsWith('/') ? registry : `${registry}/`
  const lacks = []
  for (const read of groups) {
    const name = packageOf(read.group, scope)
    if (!(await registryVersion(base, name, read.version, fetchImpl))) {
      lacks.push(read)
      continue
    }
    const response = await fetchImpl(`${base}${tarballPath(name, read.version)}`)
    if (!response.ok) throw new Error(`${name}@${read.version} is listed on ${base}, and its package answers HTTP ${response.status}: it is being published, ask again in a few minutes`)
    const wanted = read.files.map((file) => ({ path: file.path, sha256: sha256(file.bytes) }))
    if (!filesOfPackage(Buffer.from(await response.arrayBuffer()), wanted)) {
      throw new Error(`${name}@${read.version} is on ${base} with other files than ${read.folder}: raise the version in its resource.json and write the kits' locks again`)
    }
  }
  return lacks
}

/** `npm publish` of the packed `file`. npm holding the version already (it did not show it yet) is no failure: its bytes are asked for next. */
async function npmPublish(file, registry, provenance) {
  const args = ['publish', file, '--registry', registry, '--access', 'public', '--tag', 'latest', provenance ? '--provenance' : '--no-provenance', '--ignore-scripts']
  const { error, said } = await new Promise((done) => execFile('npm', args, (error, stdout, stderr) => done({ error, said: `${stdout}${stderr}` })))
  if (error && !/EPUBLISHCONFLICT|cannot publish over|previously published version/i.test(said)) throw new Error(`npm publish ${path.basename(file)} failed:\n${said.trim() || error.message}`)
}

/** Publishes what the registry at `address` lacks of the groups in `root`; answers the packages, `{ name, version, size, integrity }`. */
export async function publish(root, address, { scope = DEFAULT_SCOPE, dryRun = false, provenance = false, wait = {}, log = () => {} } = {}) {
  const registry = address.endsWith('/') ? address : `${address}/`
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'kition-publish-'))
  try {
    const lacks = await unpublished(groupsIn(root), registry, { scope })
    const packed = lacks.map((read) => pack({ folder: writePackage(read, path.join(out, 'folders'), scope).folder, out: path.join(out, 'packed') }))
    log(`${packed.length} packages ${registry} lacks`)
    for (const { name, version, size } of packed) log(`  ${name}@${version} (${(size / 1e6).toFixed(1)} MB)`)
    if (dryRun) return packed
    for (const { file, name, version } of packed) {
      await npmPublish(file, registry, provenance)
      log(`published ${name}@${version}`)
    }
    for (const { name, version, integrity } of packed) {
      await waitVisible({ registry, name, version, ...wait }, { log })
      const shown = (await registryVersion(registry, name, version)).dist.integrity
      if (shown !== integrity) throw new Error(`${registry} shows ${name}@${version} with ${shown}; this run packed ${integrity}`)
    }
    return packed
  } finally {
    fs.rmSync(out, { recursive: true, force: true })
  }
}

/** Asks npmmirror, which mainland China reaches, to copy `name` now and not on its own schedule. A refusal stops nothing: kition falls back to npmjs.org. */
async function askMirror(name) {
  const response = await fetch(`https://registry-direct.npmmirror.com/-/package/${name}/syncs`, { method: 'PUT' }).catch((error) => ({ ok: false, status: error.message }))
  if (!response.ok) console.log(`npmmirror did not take the copy request for ${name} (${response.status})`)
}

async function main(args) {
  const valued = (name) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : undefined)
  const flag = (name) => args.includes(name) && Boolean(args.splice(args.indexOf(name), 1))
  const [root, registry, dryRun, provenance] = [valued('--from'), valued('--registry'), flag('--dry-run'), flag('--provenance')]
  if (!root || !registry || args.length) throw new Error('node tools/publish-resources.mjs --from <kition-resources> --registry <address> [--dry-run] [--provenance]')
  const scope = npmScope()
  const packages = await publish(path.resolve(root), registry, { scope, dryRun, provenance, log: console.log })
  if (!dryRun && scope === DEFAULT_SCOPE && /^https:\/\/registry\.npmjs\.org\/?$/.test(registry)) for (const { name } of packages) await askMirror(name)
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error(`publish-resources: ${error.message}`)
    process.exit(1)
  }
}
