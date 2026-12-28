// tools/check-halves.mjs: the base uses nothing of the SDK, and the SDK uses the base as a dependency only.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LIST, checkHalves, places, strings } from './check-halves.mjs'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')

const made = []
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const HALVES = {
  base: ['crates/kition-kdm', 'crates/kition-kit-mock', 'crates/media', 'packages/kdm', 'schemas'],
  sdk: ['crates/kition-cli', 'packages/embed'],
}

/** A repository on disk with both halves, and `files` over it. */
function check(files = {}, list = HALVES) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'halves-'))
  made.push(dir)
  const all = {
    'crates/kition-kdm/Cargo.toml': '[package]\nname = "kition-kdm"\n',
    'crates/kition-kit-mock/Cargo.toml': '[package]\nname = "kition-kit-mock"\n',
    'crates/kition-kit-mock/src/main.rs': 'fn main() {}\n',
    'crates/media/time/Cargo.toml': '[package]\nname = "kition-media-time"\n',
    'crates/kition-cli/Cargo.toml': '[package]\nname = "kition-cli"\n\n[dependencies]\nkition-kdm = { path = "../kition-kdm" }\nkition-media-time = { path = "../media/time" }\n',
    'packages/kdm/package.json': '{ "name": "@kition/kdm" }',
    'packages/embed/package.json': '{ "name": "@kition/embed", "devDependencies": { "@kition/kdm": "workspace:*" } }',
    'packages/embed/src/index.ts': "import { read } from '@kition/kdm'\n",
    'schemas/kit.schema.json': '{}',
    ...files,
  }
  for (const [file, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  return checkHalves(dir, list)
}
const kdm = (deps) => ({ 'crates/kition-kdm/Cargo.toml': `[package]\nname = "kition-kdm"\n\n${deps}\n` })

describe('check-halves', () => {
  it('passes an SDK that depends on the base', () => {
    expect(check()).toMatchObject({ findings: [], problems: [] })
  })

  it.each([
    ['dependencies', '[dependencies]\nkition-cli = { path = "../kition-cli" }'],
    ['dev-dependencies', '[dev-dependencies]\nkition-cli = { workspace = true }'],
    ['build-dependencies', '[build-dependencies]\nkition-cli = "1"'],
    ['dependencies', "[target.'cfg(windows)'.dependencies]\nkition-cli = \"1\""],
    ['dependencies', '[dependencies]\nstore = { version = "1", package = "kition-cli" }'],
  ])('fails a base crate with a crate of the SDK in its %s', (table, deps) => {
    expect(check(kdm(deps)).findings).toEqual([`base-dependency|crates/kition-kdm/Cargo.toml|kition-cli (${table})`])
  })

  it('fails a base package that depends on a package of the SDK or imports one', () => {
    const files = {
      'packages/kdm/package.json': '{ "name": "@kition/kdm", "devDependencies": { "@kition/embed": "workspace:*" } }',
      'packages/kdm/test/a.test.ts': "import { mount } from '@kition/embed/viewer'\nconst later = () => import('@kition/embed')\n",
    }
    expect(check(files).findings).toEqual([
      'base-dependency|packages/kdm/package.json|@kition/embed (devDependencies)',
      'base-import|packages/kdm/test/a.test.ts|@kition/embed',
      'base-import|packages/kdm/test/a.test.ts|@kition/embed/viewer',
    ])
  })

  it('fails a base source that reads a file of the SDK', () => {
    const files = {
      'crates/kition-kdm/src/lib.rs': 'const A: &str = include_str!("../../kition-cli/src/a.json");\n',
      'packages/kdm/browser/a.mjs': "await import('/@fs/' + sdk + '/packages/embed/src/index.ts')\n",
    }
    expect(check(files).findings).toEqual([
      'base-file|crates/kition-kdm/src/lib.rs|crates/kition-cli/src/a.json',
      'base-file|packages/kdm/browser/a.mjs|packages/embed/src/index.ts',
    ])
  })

  it('fails an SDK source that reads a file of the base by its place, from its own folder or its crate', () => {
    const files = {
      'crates/kition-cli/build.rs': 'let path = format!("../kition-kdm/tests/fixtures/{kit}.json");\n',
      'crates/kition-cli/tests/cli.rs': 'let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("../media/time/a.bin");\n',
      'crates/kition-cli/src/index.rs': 'include_str!("../../../schemas/kit.schema.json")\n',
      'packages/embed/tsconfig.build.json': '{ "paths": { "@kition/kdm": ["../kdm/src/index.ts"] } }',
    }
    expect(check(files).findings).toEqual([
      'sdk-file|crates/kition-cli/build.rs|crates/kition-kdm/tests/fixtures',
      'sdk-file|crates/kition-cli/src/index.rs|schemas/kit.schema.json',
      'sdk-file|crates/kition-cli/tests/cli.rs|crates/media/time/a.bin',
      'sdk-file|packages/embed/tsconfig.build.json|packages/kdm/src/index.ts',
    ])
  })

  it("fails an SDK test that looks for the base's program in the target folder, and only that", () => {
    const files = {
      'crates/kition-cli/tests/gateway.rs': 'let mock = workspace_binary("kition-kit-mock")?;\n',
      'crates/kition-cli/tests/name.rs': 'assert_eq!(name, "kition-kit-mock");\n',
    }
    expect(check(files).findings).toEqual(['sdk-program|crates/kition-cli/tests/gateway.rs|kition-kit-mock'])
  })

  it('takes no comment, address or place in its own half for a use', () => {
    const files = {
      'crates/kition-kdm/src/lib.rs': [
        "// \"../../kition-cli/src/a.json\"",
        "fn a<'a>(x: &'a str) -> char { '\"' } /* \"../../kition-cli\" */",
        'const URL: &str = "https://github.com/KitionAI/kition-sdk/blob/main/crates/kition-cli/src/main.rs";',
        'const OWN: &str = include_str!("../../../schemas/kit.schema.json");',
      ].join('\n'),
    }
    expect(check(files).findings).toEqual([])
  })

  it('fails a part that is in neither half, in both, or gone', () => {
    const { problems } = check({ 'crates/kition-new/Cargo.toml': '[package]\nname = "kition-new"\n' }, { base: [...HALVES.base, 'packages/embed'], sdk: [...HALVES.sdk, 'plugins'] })
    expect(problems).toEqual([
      'packages/embed is in both halves',
      `plugins is in ${LIST} and not in the repository`,
      `crates/kition-new is in neither half: add it to "base" or "sdk" in ${LIST}`,
    ])
  })

  it('reads the strings of Rust and of TypeScript', () => {
    const values = (text, rust) => [...strings(text, rust)].map(({ value }) => value)
    expect(values('let a = r#"a "b" // c"#; let b = "d\\"e"; // "f"\n', true)).toEqual(['a "b" // c', 'd\\"e'])
    expect(values('const a = \'b\' + "c" + `d/${e}` // \'f\'\n', false)).toEqual(['b', 'c', 'd/${e}'])
  })

  it('finds a place up to its first placeholder', () => {
    expect(places('../b/${name}/c.json', ['packages/a'])).toEqual(['packages/b'])
    expect(places('node ../b/run.mjs --all', ['packages/a'])).toEqual(['packages/b/run.mjs'])
  })

  it('takes one file of a folder as a part of the other half', () => {
    const files = {
      'schemas/index.schema.json': '{}',
      'crates/kition-cli/src/index.rs': 'include_str!("../../../schemas/index.schema.json")\n',
      'crates/kition-kdm/src/lib.rs': 'const A: &str = include_str!("../../../schemas/index.schema.json");\n',
    }
    const list = { base: HALVES.base, sdk: [...HALVES.sdk, 'schemas/index.schema.json'] }
    expect(check(files, list)).toMatchObject({ findings: ['base-file|crates/kition-kdm/src/lib.rs|schemas/index.schema.json'], problems: [] })
  })

  // A finding is a new use across the halves: remove the use.
  it('holds for this repository', () => {
    const { findings, problems } = checkHalves(root, JSON.parse(fs.readFileSync(path.join(root, LIST), 'utf8')))
    expect(problems).toEqual([])
    expect(findings).toEqual([])
  })
})
