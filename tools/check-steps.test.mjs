import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { checkSteps, cleanRust, globToRegExp, rustTests, shellWords } from './check-steps.mjs'

const tool = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-steps.mjs')
const dirs = []
const git = process.env.GIT ?? 'git'
// The fixtures are not git checkouts: the tool reads their files from the folder.
process.env.GIT = 'git-not-installed'

/** What `check` returns with git's list of the files, as the tool reads a repository. */
function withGit(check) {
  const none = process.env.GIT
  process.env.GIT = git
  try {
    return check()
  } finally {
    process.env.GIT = none
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-steps-'))
  dirs.push(dir)
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  return dir
}

const feature = (id, { cases = [], paths = [] } = {}) =>
  `  - id: ${id}\n    title: t\n    paths: [${paths.join(', ')}]\n    cases: [${cases.join(', ')}]\n`
const features = (...entries) => `format: 1\nkit: x\nfeatures:\n${entries.join('')}`
const kase = (id, steps, { layer = 'gate', feature: owner = 'x.a' } = {}) =>
  `format: 1\nid: ${id}\nfeature: ${owner}\nintent: i\nlayer: ${layer}\nsteps:\n${steps.map((step) => `  - ${step}\n`).join('')}expected: []\n`

/** A small Rust workspace: a crate with unit tests, an integration target with a #[path] module, an ignored test and a macro-made one. */
const crate = {
  'crates/eng/Cargo.toml': '[package]\nname = "eng"\nversion = "0.1.0"\n\n[[test]]\nname = "custom"\npath = "tests/extra/custom.rs"\n',
  'crates/eng/src/lib.rs': [
    'pub mod model;',
    '#[cfg(test)]',
    'mod tests {',
    '    #[test]',
    '    fn adds_two() {',
    '        let s = "a { brace in a string";',
    '        assert_eq!(s.len(), 21);',
    '    }',
    '}',
    '',
  ].join('\n'),
  'crates/eng/src/model.rs': '#[cfg(test)]\n#[path = "model_tests.rs"]\nmod tests;\n',
  'crates/eng/src/model_tests.rs': '#[test]\nfn model_round_trips() {}\n',
  'crates/eng/tests/flows.rs': [
    '#[path = "support/shared.rs"]',
    'mod shared;',
    'macro_rules! case {',
    '    ($name:ident) => {',
    '        #[test]',
    '        fn $name() {}',
    '    };',
    '}',
    'case!(made_by_a_macro);',
    '#[tokio::test]',
    'async fn an_async_flow_runs() {}',
    '#[test]',
    '#[ignore]',
    'fn a_slow_flow_only_by_hand() {}',
    '// #[test] fn commented_out_test() {}',
    '',
  ].join('\n'),
  'crates/eng/tests/support/shared.rs': '#[test]\nfn shared_helper_test() {}\n',
  'crates/eng/tests/extra/custom.rs': '#[rstest]\n#[case(1)]\nfn takes_cases(#[case] n: u8) {}\n',
}

describe('check-steps', () => {
  it('resolves every kind of reference in a well-formed repository', () => {
    const dir = repo({
      ...crate,
      'features.yaml': features(feature('x.a', { cases: ['x.a/one'], paths: ['crates/eng/src/**', 'web/tests/*.mjs'] })),
      'cases/x.a/one/case.yaml': kase('x.a/one', [
        '{ cargo-test: { package: eng, filter: adds_two } }',
        '{ cargo-test: { package: eng, filter: "model::tests::model_round" } }',
        '{ cargo-test: { package: eng, test: flows, filter: "shared::shared_helper" } }',
        '{ cargo-test: { package: eng, test: flows, filter: made_by_a_macro } }',
        '{ cargo-test: { package: eng, test: custom, filter: "takes_cases::case_1" } }',
        '{ exec: { cmd: [cargo, test, -q, -p, eng, --test, flows, --, an_async, --ignored, a_slow_flow] } }',
        '{ exec: { cmd: [pnpm, --dir, web, exec, vitest, run, src/a.test.ts, -t, "outer adds"] } }',
        '{ exec: { cmd: [pnpm, --dir, web, test:keys] } }',
        '{ exec: { cmd: [node, web/tests/hand.mjs, chromium, typing, 3] } }',
        '{ exec: { cmd: [node, --test, --test-name-pattern, "reads a file", web/tests/unit.test.mjs] } }',
        '{ exec: { cmd: [sh, -c, "cd web && pnpm -s test:keys && node tests/hand.mjs webkit menus"] } }',
        '{ flow: { spec: web/tests/flow.mjs, scenario: open-file, browsers: [chromium] } }',
      ]),
      'web/package.json': JSON.stringify({ scripts: { 'test:keys': 'node tests/hand.mjs all' } }),
      'web/src/a.test.ts': "describe('outer', () => {\n  it('adds', () => {})\n})\n",
      'web/tests/hand.mjs': "import { menus } from './segments.mjs'\nconst segments = { async typing() {}, menus }\n",
      'web/tests/segments.mjs': 'export async function menus() {}\n',
      'web/tests/unit.test.mjs': "test('reads a file', () => {})\n",
      'web/tests/flow.mjs': "scenario('open-file', async () => {})\n",
    })
    const result = checkSteps(dir)
    expect(result.findings).toEqual([])
    expect(result.warnings).toEqual([])
    expect(result.resolved).toBe(18)
  })

  it('takes a test that a script starts through the kit\'s web/tests/ci.mjs for one that runs', () => {
    const dir = repo({
      ...crate,
      'features.yaml': features(feature('x.a', { cases: ['x.a/one'] })),
      'cases/x.a/one/case.yaml': kase('x.a/one', ['{ cargo-test: { package: eng } }']),
      'web/package.json': JSON.stringify({ scripts: { 'test:type3': 'node tests/ci.mjs type3' } }),
      'web/tests/ci.mjs': "const suites = { type3: { harness: 'type3.mjs', pin: 'pin.mjs' } }\nspawnSync('node', [resolve(web, 'tests', suites[process.argv[2]].harness)])\n",
      'web/tests/type3.mjs': "run('tests/after-type3.mjs')\n",
      'web/tests/after-type3.mjs': '// started by the one before\n',
      'web/tests/pin.mjs': '// started by ci.mjs\n',
      'web/tests/idle.mjs': "run('started-by-idle.mjs')\n",
      'web/tests/started-by-idle.mjs': '// only a file nothing runs names it\n',
    })
    expect(checkSteps(dir).warnings).toEqual(
      ['idle', 'started-by-idle'].map((name) => `warning: web/tests/${name}.mjs: no package.json script, case step or test file runs it`),
    )
  })

  it('finds each reference that does not resolve', () => {
    const dir = repo({
      ...crate,
      'features.yaml': features(feature('x.a', { cases: ['x.a/one', 'x.a/gone'], paths: ['crates/missing/**'] })),
      'cases/x.a/one/case.yaml': kase('x.a/one', [
        '{ cargo-test: { package: nope } }',
        '{ cargo-test: { package: eng, test: nope } }',
        '{ cargo-test: { package: eng, filter: renamed_test } }',
        '{ cargo-test: { package: eng, test: flows, filter: a_slow_flow } }',
        '{ cargo-test: { package: eng, test: flows, filter: commented_out } }',
        '{ cargo-test: adds_two }',
        '{ exec: { cmd: [pnpm, --dir, web, test:gone] } }',
        '{ exec: { cmd: [node, web/tests/hand.mjs, chromium, nothing] } }',
        '{ exec: { cmd: [pnpm, --dir, web, exec, vitest, run, src/a.test.ts, -t, "no such title"] } }',
        '{ exec: { cmd: [node, --test, web/tests/gone.test.mjs] } }',
        '{ flow: { spec: web/tests/flow.mjs, scenario: missing-scenario } }',
      ]),
      'cases/x.a/moved/case.yaml': kase('x.a/elsewhere', ['{ cargo-test: { package: eng } }'], { feature: 'x.gone' }),
      'cases/x.a/idle/case.yaml': kase('x.a/idle', ['{ run: { command: doc.open } }']),
      'web/package.json': JSON.stringify({ scripts: {} }),
      'web/src/a.test.ts': "it('adds', () => {})\n",
      'web/tests/hand.mjs': 'const segments = { async typing() {} }\n',
      'web/tests/flow.mjs': "scenario('open-file', async () => {})\n",
      'web/tests/forgotten.mjs': '// nothing runs this\n',
    })
    const result = checkSteps(dir)
    const lines = result.findings.map(({ file, message }) => `${file}: ${message}`)
    expect(lines).toEqual([
      'features.yaml: feature x.a: path crates/missing/** matches no file',
      'features.yaml: feature x.a: case x.a/gone has no cases/x.a/gone/case.yaml',
      'cases/x.a/idle/case.yaml: a gate case with no step that runs a test (cargo-test, exec or flow)',
      "cases/x.a/moved/case.yaml: id x.a/elsewhere is not the case's path (x.a/moved)",
      'cases/x.a/moved/case.yaml: feature x.gone is not in features.yaml',
      'cases/x.a/one/case.yaml: cargo test: package nope is not in the workspace',
      'cases/x.a/one/case.yaml: cargo test: no test target nope in eng (tests/nope.rs, tests/nope/main.rs or a [[test]])',
      'cases/x.a/one/case.yaml: cargo test: filter "renamed_test" matches no test in eng',
      'cases/x.a/one/case.yaml: cargo test: filter "a_slow_flow" matches only #[ignore] tests in eng, which a plain run skips',
      'cases/x.a/one/case.yaml: cargo test: filter "commented_out" matches no test in eng --test flows',
      'cases/x.a/one/case.yaml: cargo-test: adds_two is the string form; a cargo-test step is { package, test?, filter? }',
      'cases/x.a/one/case.yaml: pnpm test:gone: no script test:gone in web/package.json',
      'cases/x.a/one/case.yaml: node web/tests/hand.mjs: segment nothing is not named in web/tests/hand.mjs',
      'cases/x.a/one/case.yaml: vitest: test name pattern "no such title" matches no test in web/src/a.test.ts',
      'cases/x.a/one/case.yaml: node --test: web/tests/gone.test.mjs does not exist',
      'cases/x.a/one/case.yaml: flow: scenario missing-scenario is not named in web/tests/flow.mjs',
    ])
    expect(result.warnings).toEqual(['warning: web/tests/forgotten.mjs: no package.json script, case step or test file runs it'])
    expect(result.notResolved).toBe(lines.length)
  })

  it('prints the counts and exits 1 on a finding, 0 when every reference resolves or there is no catalogue, 2 for cases/ without features.yaml', () => {
    const run = (dir, ...args) => spawnSync(process.execPath, [tool, '--repo', dir, ...args], { encoding: 'utf8', env: { ...process.env, GIT: 'git-not-installed' } })
    const good = repo({ ...crate, 'features.yaml': features(feature('x.a', { cases: ['x.a/one'] })), 'cases/x.a/one/case.yaml': kase('x.a/one', ['{ cargo-test: { package: eng, filter: adds_two } }']) })
    expect(run(good)).toMatchObject({ status: 0, stdout: 'resolved 5, not resolved 0\n' })
    const bad = repo({ ...crate, 'features.yaml': features(feature('x.a')), 'cases/x.a/one/case.yaml': kase('x.a/one', ['{ cargo-test: { package: eng, filter: gone } }']) })
    const failed = run(bad)
    expect(failed.status).toBe(1)
    expect(failed.stdout).toBe('cases/x.a/one/case.yaml: cargo test: filter "gone" matches no test in eng\nresolved 3, not resolved 1\n')
    const json = JSON.parse(run(bad, '--json').stdout)
    expect(json).toMatchObject({ resolved: 3, notResolved: 1, findings: [{ file: 'cases/x.a/one/case.yaml' }] })
    expect(run(repo({ 'README.md': '' }))).toMatchObject({ status: 0, stdout: 'no catalogue\n' })
    expect(run(repo({ 'cases/x.a/one/case.yaml': kase('x.a/one', []) })).status).toBe(2)
  })

  it('passes a repository without a catalogue, and finds one left in a repository whose cases are none', () => {
    const empty = repo({ 'README.md': '', 'src/index.ts': '' })
    expect(checkSteps(empty)).toEqual({ catalogue: false, resolved: 0, notResolved: 0, findings: [], warnings: [] })
    expect(checkSteps(empty, { cases: 'none' })).toMatchObject({ catalogue: false, notResolved: 0 })
    const left = repo({ 'features.yaml': features(feature('x.a')), 'cases/x.a/one/case.yaml': kase('x.a/one', []) })
    expect(checkSteps(left, { cases: 'none' }).findings).toEqual([
      { file: 'features.yaml', message: 'the quality table says cases: none, but the repository has features.yaml' },
      { file: 'cases', message: 'the quality table says cases: none, but the repository has cases/' },
    ])
  })

  it('resolves every reference of this repository, so a test that moves takes its case along', () => {
    const own = path.resolve(path.dirname(tool), '..')
    // Git's files, as a clean checkout has them: one that is only left in the folder resolves nothing.
    expect(spawnSync(git, ['-C', own, 'ls-files', 'package.json'], { encoding: 'utf8' }).stdout).toBe('package.json\n')
    expect(withGit(() => checkSteps(own)).findings).toEqual([])
  }, 60_000)

  it('does not resolve a reference with a file that git ignores', () => {
    const dir = repo({ 'features.yaml': features(feature('x.a', { paths: ['made/out.ts'] })), '.gitignore': 'made/\n', 'made/out.ts': '' })
    expect(checkSteps(dir).findings).toEqual([])
    expect(spawnSync(git, ['init', '--quiet', dir]).status).toBe(0)
    expect(withGit(() => checkSteps(dir)).findings).toEqual([{ file: 'features.yaml', message: 'feature x.a: path made/out.ts matches no file' }])
  })

  it('reads no script, no test target and no included source that git ignores', () => {
    const dir = repo({
      ...crate,
      'crates/eng/Cargo.toml': '[package]\nname = "eng"\n\n[[test]]\nname = "custom"\npath = "made/custom.rs"\n\n[[test]]\nname = "gone"\npath = "tests/not_there.rs"\n\n[[test]]\nname = "flows"\nharness = true\n',
      'crates/eng/made/custom.rs': '#[test]\nfn made_test() {}\n',
      'crates/eng/made/more.rs': '#[test]\nfn included_test() {}\n',
      'crates/eng/tests/more.rs': 'include!("../made/more.rs");\n',
      'made/package.json': JSON.stringify({ scripts: { check: 'vitest run' } }),
      '.gitignore': 'made/\n',
      'features.yaml': features(feature('x.a', { cases: ['x.a/one'] })),
      'cases/x.a/one/case.yaml': kase('x.a/one', [
        '{ cargo-test: { package: eng, test: custom, filter: made_test } }',
        '{ cargo-test: { package: eng, test: custom } }',
        '{ cargo-test: { package: eng, test: gone } }',
        '{ cargo-test: { package: eng, test: more, filter: included_test } }',
        '{ cargo-test: { package: eng, test: flows, filter: an_async_flow } }',
        '{ exec: { cmd: [pnpm, --dir, made, check] } }',
      ]),
    })
    const findings = () => checkSteps(dir).findings.map(({ message }) => message)
    const gone = 'cargo test: no test target gone in eng (tests/gone.rs, tests/gone/main.rs or a [[test]])'
    // Without git the folder's files are the repository's: only the target without a file is missing.
    expect(findings()).toEqual([gone])
    expect(spawnSync(git, ['init', '--quiet', dir]).status).toBe(0)
    const custom = 'cargo test: no test target custom in eng (tests/custom.rs, tests/custom/main.rs or a [[test]])'
    expect(withGit(findings)).toEqual([
      custom,
      custom,
      gone,
      'cargo test: filter "included_test" matches no test in eng --test more',
      'pnpm check: no script check in made/package.json',
    ])
  })

  it('collects Rust test paths through modules, #[path], macros and nested inline modules', () => {
    const dir = repo(crate)
    expect(rustTests(dir, 'eng').tests.sort()).toEqual(
      [
        'a_slow_flow_only_by_hand',
        'an_async_flow_runs',
        'made_by_a_macro',
        'model::tests::model_round_trips',
        'shared::shared_helper_test',
        'takes_cases',
        'tests::adds_two',
      ].sort(),
    )
    expect([...rustTests(dir, 'eng', { test: 'flows' }).ignored]).toEqual(['a_slow_flow_only_by_hand'])
    expect(rustTests(dir, 'eng', { lib: true }).tests.sort()).toEqual(['model::tests::model_round_trips', 'tests::adds_two'])
  })

  it('reads source and command lines the way the tools do', () => {
    expect(cleanRust('let a = "{"; // }\n/* { */ let b = \'}\';')).toBe('let a = " "; \n let b = \' \';')
    expect(cleanRust('fn f<\'a>(x: &\'a str) {}')).toBe("fn f<'a>(x: &'a str) {}")
    expect(globToRegExp('crates/**/src/*.rs').test('crates/a/b/src/lib.rs')).toBe(true)
    expect(globToRegExp('crates/**/src/*.rs').test('crates/src/lib.rs')).toBe(true)
    expect(globToRegExp('web/*.{ts,tsx}').test('web/src/a.ts')).toBe(false)
    expect(shellWords(`cd web && node tests/a.mjs "two words" 'x y'`)).toEqual(['cd', 'web', '&&', 'node', 'tests/a.mjs', 'two words', 'x y'])
  })
})
