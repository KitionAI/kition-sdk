// The files the GitHub workflows (.github/workflows) and the root package.json's scripts run, import
// or read are files of this repository or of its base/ submodule: one that moved to the base is
// named there. A workflow is run by hand and seldom, so a path that has moved is found here first.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workflows = path.join(root, '.github/workflows')
const tracked = new Set(execFileSync(process.env.GIT ?? 'git', ['ls-files', '-z', '--recurse-submodules'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean))
const roots = new Set([...tracked].map((file) => file.split('/')[0]))
/** What a run makes: not files of the repository. */
const MADE = new Set(['target', 'node_modules'])

/**
 * The repository files a shell script names, from the repository's root: a program node or a shell
 * runs, a path after ./ or $GITHUB_WORKSPACE/, and any path into one of the repository's folders. A
 * path that starts with another variable or with .. (a checkout beside this one) is not one.
 */
function filesNamed(script) {
  const named = new Set()
  const code = script.split('\n').filter((line) => !/^\s*(?:#|\/\/)/.test(line)).join('\n')
  for (const match of code.matchAll(/(?<before>\b(?:node|bash|sh)\s+["']?)?(?<![\w./@${}-])(?<file>[\w.$@{}/-]+\.(?:mjs|cjs|js|ts|sh|ps1|json|toml))(?![\w-])/g)) {
    const given = match.groups.file.replace(/^\$(?:GITHUB_WORKSPACE|\{GITHUB_WORKSPACE\})\//, './')
    const file = given.replace(/^(?:\.\/)+/, '')
    const top = file.split('/')[0]
    if (/^\$|^\.\.|^\//.test(file) || MADE.has(top)) continue
    if (match.groups.before || given.startsWith('./') || (file.includes('/') && roots.has(top))) named.add(file)
  }
  return [...named]
}

const missing = (script) => filesNamed(script).filter((file) => !tracked.has(file))
const names = fs.readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name)).sort()
const scripts = (name) => Object.entries(YAML.parse(fs.readFileSync(path.join(workflows, name), 'utf8')).jobs)
  .flatMap(([job, { steps = [] }]) => steps.filter((step) => step.run).map((step) => ({ step: `${job}: ${step.name ?? step.run.split('\n')[0]}`, run: step.run })))

describe('the files the workflows name', () => {
  it('reads a path however a script names it, and no path of another folder', () => {
    expect(filesNamed(`node tools/a.mjs --lock target/lock/kits.lock.json`)).toEqual(['tools/a.mjs'])
    expect(filesNamed(`(cd "$out" && node "$GITHUB_WORKSPACE/tools/b.mjs" --max 2)`)).toEqual(['tools/b.mjs'])
    expect(filesNamed(`node -e "import { c } from './tools/c.mjs'; require('./sdk.json')"`)).toEqual(['tools/c.mjs', 'sdk.json'])
    expect(filesNamed(`node nowhere/d.mjs`)).toEqual(['nowhere/d.mjs'])
    expect(filesNamed(`bash "../kition-$kit/tools/scripts/fetch-fonts.sh" x\nnode "$cli" kit list\n# node tools/e.mjs`)).toEqual([])
  })

  it.each(names)('%s names only files that are there', (name) => {
    expect(scripts(name).flatMap(({ step, run }) => missing(run).map((file) => `${step}: ${file}`))).toEqual([])
  })

  it('the package scripts name only files that are there', () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    expect(Object.entries(scripts).flatMap(([name, run]) => missing(run).map((file) => `${name}: ${file}`))).toEqual([])
  })

  it('the CI runs every browser check of the packages', () => {
    const { scripts: packageScripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    const run = scripts('ci.yml').flatMap(({ run }) => [...run.matchAll(/^pnpm (test:[\w:-]+)$/gm)]).flatMap(([, script]) => filesNamed(packageScripts[script]))
    const checks = [...tracked].filter((file) => /^packages\/[^/]+\/browser\/[^/]+\.mjs$/.test(file))
    expect(checks).not.toEqual([])
    expect(checks.filter((file) => !run.includes(file))).toEqual([])
  })

  it('finds the tools the release and the kit index run', () => {
    const all = (name) => scripts(name).flatMap(({ run }) => filesNamed(run))
    expect(all('kits-index.yml')).toEqual(expect.arrayContaining(['base/tools/kit-npm.mjs', 'tools/kits-index.mjs', 'tools/check-released-sdk.mjs', 'base/tools/kit-npm-package.mjs']))
    expect(all('release.yml')).toEqual(expect.arrayContaining(['base/tools/glibc-floor.mjs', 'tools/stage-package.mjs', 'packages/kition/src/platforms.json', 'base/published-kits.json', 'sdk.json']))
  })
})
