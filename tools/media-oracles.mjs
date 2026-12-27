#!/usr/bin/env node
/**
 * Runs the tests of the media crates that compare with FFmpeg, and fails unless each of them ran.
 *
 *   node tools/media-oracles.mjs [crate ...]      codecs mpeg2v ... ; without one, each of CRATES
 *
 * Which these are, the sources say: the tests of a file under a crate's `src` or `tests` that uses
 * `kition-media-testkit`, itself or through its `tests/common`. So a new comparison is expected without a
 * word here, and one that did not run is an error, whatever left it out. A tool that is missing and a
 * fixture that cannot be made fail too (KITION_MEDIA_REQUIRE_ORACLES=1). CARGO names the cargo to use.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TESTKIT = 'kition_media_testkit'
/**
 * The containers, what codecs opens, APV and MPEG-2. Not here: the crate of a decoder or an encoder alone
 * whose tests also ask for an encoder of macOS or for streams downloaded from elsewhere.
 */
const CRATES = ['apv', 'codecs', 'isobmff', 'matroska', 'mpeg2v']

/** Every Rust file under `folder`, by its path from it, in order. */
const sources = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }) : [])
  .map((file) => file.split(path.sep).join('/')).filter((file) => file.endsWith('.rs')).sort()

/** The names of the tests `source` has and does not ignore. */
export function testsOf(source) {
  const found = []
  for (const [, attributes, name] of source.matchAll(/^[ \t]*#\[test\]((?:\s*#\[[^\n]*\]|\s*\/\/[^\n]*)*)\s*(?:pub )?fn (\w+)/gm)) {
    if (!/#\[ignore/.test(attributes)) found.push(name)
  }
  // A macro that writes one test for each name it is given: `fixture_tests! { h264_mov => "h264.mov", … }`.
  for (const [, macro, body] of source.matchAll(/^macro_rules! (\w+) \{\n([\s\S]*?)^\}/gm)) {
    if (!/#\[test\]\s*fn \$/.test(body)) continue
    for (const [, given] of source.matchAll(new RegExp(`^${macro}!\\s*[({]\\n([\\s\\S]*?)^[)}]`, 'gm'))) {
      for (const [, name] of given.matchAll(/^\s*(\w+)\s*(?:=>[^\n]*)?,?\s*$/gm)) found.push(name)
    }
  }
  return found
}

/** The comparisons of each crate of `names`: { codecs: [{ target: 'tests/mxf_oracle.rs', module: '', name }] }. */
export function comparisons(names = CRATES) {
  const crates = {}
  const media = path.join(ROOT, 'crates/media')
  for (const crate of names) {
    const read = (file) => fs.readFileSync(path.join(media, crate, file), 'utf8')
    const common = fs.existsSync(path.join(media, crate, 'tests/common/mod.rs')) && read('tests/common/mod.rs').includes(TESTKIT)
    const found = []
    for (const file of sources(path.join(media, crate, 'tests'))) {
      const source = file.includes('/') ? '' : read(`tests/${file}`)
      if (!source.includes(TESTKIT) && !(common && /^mod common;/m.test(source))) continue
      for (const name of testsOf(source)) found.push({ target: `tests/${file}`, module: '', name })
    }
    for (const file of sources(path.join(media, crate, 'src'))) {
      const source = read(`src/${file}`)
      if (!source.includes(TESTKIT)) continue
      const module = file.replace(/\.rs$/, '').replace(/(^|\/)(lib|mod)$/, '').replaceAll('/', '::')
      for (const name of testsOf(source)) found.push({ target: 'src/lib.rs', module, name })
    }
    crates[crate] = found
  }
  return crates
}

/** The tests that passed, by target, from what `cargo test` wrote. */
export function passed(output) {
  const targets = new Map()
  let tests = null
  for (const line of output.split(/\r?\n/)) {
    const target = line.match(/^\s*Running (?:unittests )?(\S+\.rs) \(/)?.[1]
    if (target) targets.set(target, (tests = targets.get(target) ?? []))
    const name = line.match(/^test (\S+)(?: - should panic)? \.\.\. ok$/)?.[1]
    if (name) tests?.push(name)
  }
  return targets
}

/** Those of `expected` that did not pass in `output`, one line each. */
export function missing(expected, output) {
  const targets = passed(output)
  const is = (name, test) => name === [test.module, test.name].filter(Boolean).join('::')
    || (test.module !== '' && name.startsWith(`${test.module}::`) && name.endsWith(`::${test.name}`))
  return expected.filter((test) => !(targets.get(test.target) ?? []).some((name) => is(name, test)))
    .map((test) => `${test.target}: ${[test.module, test.name].filter(Boolean).join('::')}`)
}

/** Runs one crate's tests and answers what they wrote, in the order it was written. */
function run(crate) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'media-oracles-'))
  const log = path.join(folder, 'log')
  const to = fs.openSync(log, 'w')
  try {
    // Every target, so that no list of them can leave one out.
    const done = spawnSync(process.env.CARGO || 'cargo', ['test', '--no-fail-fast', '-p', `kition-media-${crate}`, '--tests'], {
      // Without colours, whatever the caller set: `passed` reads the lines as text.
      cwd: ROOT, stdio: ['ignore', to, to], env: { ...process.env, CARGO_TERM_COLOR: 'never', KITION_MEDIA_REQUIRE_ORACLES: '1' },
    })
    if (done.error) throw done.error
    return { status: done.status, output: fs.readFileSync(log, 'utf8') }
  } finally {
    fs.closeSync(to)
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

function main(asked) {
  const unknown = asked.filter((crate) => !CRATES.includes(crate))
  if (unknown.length > 0) {
    console.error(`media-oracles: not ${unknown.join(', ')}: the crates are ${CRATES.join(', ')}`)
    return 1
  }
  const failed = []
  for (const [crate, expected] of Object.entries(comparisons(asked.length > 0 ? asked : CRATES))) {
    const began = Date.now()
    const { status, output } = run(crate)
    process.stdout.write(output)
    const left = missing(expected, output)
    if (status !== 0) failed.push(`${crate}: cargo test failed`)
    if (expected.length === 0) failed.push(`${crate}: its tests name no comparison`)
    for (const test of left) failed.push(`${crate}: did not run and pass: ${test}`)
    console.log(`media-oracles: ${crate}: ${expected.length - left.length} of ${expected.length} comparisons passed in ${Math.round((Date.now() - began) / 1000)} s\n`)
  }
  for (const line of failed) console.error(`media-oracles: ${line}`)
  return failed.length === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2))
