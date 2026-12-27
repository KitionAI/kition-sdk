// The comparisons of the media crates with FFmpeg (tools/media-oracles.mjs): each of them ran, or the run fails.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { comparisons, missing, testsOf } from './media-oracles.mjs'

const TOOL = path.resolve(import.meta.dirname, 'media-oracles.mjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-oracles-test-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const all = comparisons()
const names = (crate, target) => all[crate].filter((test) => test.target === target).map((test) => [test.module, test.name].filter(Boolean).join('::'))

/** What `cargo test` writes when `tests` pass. */
function output(tests) {
  const targets = Map.groupBy(tests, (test) => test.target)
  return [...targets].map(([target, of]) => [
    `     Running ${target.startsWith('src/') ? 'unittests ' : ''}${target} (target/debug/deps/x-0123456789abcdef)`,
    '', `running ${of.length} tests`,
    ...of.map((test) => `test ${[test.module, test.name].filter(Boolean).join('::')} ... ok`),
    '', `test result: ok. ${of.length} passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.10s`, '',
  ].join('\n')).join('\n')
}

describe('the comparisons', () => {
  it('are the tests of every file of the five crates that uses FFmpeg, those of a macro too', () => {
    expect(Object.keys(all)).toEqual(['apv', 'codecs', 'isobmff', 'matroska', 'mpeg2v'])
    expect(names('codecs', 'src/lib.rs')).toContain('tests::webm_vp9_altref_superframes_seek_bit_exact')
    expect(names('mpeg2v', 'src/lib.rs').every((name) => name.startsWith('synth_tests::'))).toBe(true)
    expect(names('mpeg2v', 'src/lib.rs').length).toBeGreaterThan(0)
    for (const target of ['draft_decoders', 'h264_draft', 'pool_bitexact', 'media_oracle', 'mp4_oracle', 'mxf_oracle', 'ogg_oracle', 'mpeg_oracle', 'matroska_audio_oracle']) {
      expect([target, names('codecs', `tests/${target}.rs`).length > 0]).toEqual([target, true])
    }
    expect(names('isobmff', 'tests/oracle_demux.rs')).toEqual(expect.arrayContaining(['specific_properties', 'h264_mov', 'av1_mp4']))
    expect(names('matroska', 'tests/oracle.rs')).not.toContain('generate_fixtures')
  })

  it('leave out what is ignored and take every name a macro is given', () => {
    const source = [
      'macro_rules! of_files {', '    ($($name:ident => $file:expr),* $(,)?) => {', '        $(#[test] fn $name() { check($file); })*', '    };', '}',
      'of_files! {', '    one => "one.mp4",', '    two => "two.mp4",', '}',
      '#[test]', '#[ignore = "makes the files"]', 'fn make() {}',
      '#[test]', '#[should_panic(expected = "x")]', 'fn refuses() {}', 'fn helper() {}',
    ].join('\n')
    expect(testsOf(source).sort()).toEqual(['one', 'refuses', 'two'])
  })

  it('are missed one by one when they did not run, failed or were ignored', () => {
    const { codecs } = all
    expect(missing(codecs, output(codecs))).toEqual([])
    // Without --lib nothing of src runs.
    const inSources = codecs.filter((test) => test.target === 'src/lib.rs')
    expect(missing(codecs, output(codecs.filter((test) => test.target !== 'src/lib.rs')))).toHaveLength(inSources.length)
    // Two targets have a test of this name.
    const name = 'draft_playback_never_reaches_exports'
    expect(missing(codecs, output(codecs.filter((test) => !(test.target === 'tests/h264_draft.rs' && test.name === name))))).toEqual([`tests/h264_draft.rs: ${name}`])
    for (const end of ['FAILED', 'ignored']) {
      expect(missing(codecs, output(codecs).replace('test bframe_mp4_duration_is_the_decoded_frame_count ... ok', `test bframe_mp4_duration_is_the_decoded_frame_count ... ${end}`)))
        .toEqual(['tests/mp4_oracle.rs: bframe_mp4_duration_is_the_decoded_frame_count'])
    }
  })
})

describe('the tool', () => {
  /** A cargo that writes `said`, in the colours a CI run asks for unless it is told not to, and notes how it was called. */
  function run(said, status, ...args) {
    const calls = path.join(root, 'calls')
    const cargo = path.join(root, 'cargo.mjs')
    fs.rmSync(calls, { force: true })
    fs.writeFileSync(path.join(root, 'said'), said)
    fs.writeFileSync(cargo, `#!${process.execPath}
import fs from 'node:fs'
fs.appendFileSync(${JSON.stringify(calls)}, [process.env.KITION_MEDIA_REQUIRE_ORACLES, ...process.argv.slice(2)].join(' ') + '\\n')
const said = fs.readFileSync(${JSON.stringify(path.join(root, 'said'))}, 'utf8')
process.stdout.write(process.env.CARGO_TERM_COLOR === 'never' ? said : said.replace(/^ +Running/gm, '\\x1b[1m\\x1b[92m$&\\x1b[0m'))
process.exitCode = ${status}
`, { mode: 0o755 })
    const done = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', env: { ...process.env, CARGO: cargo, CARGO_TERM_COLOR: 'always' } })
    return { status: done.status, stderr: done.stderr, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [] }
  }

  it('runs every target of each crate with the oracles required', () => {
    const { calls } = run('', 0)
    expect(calls).toEqual(['apv', 'codecs', 'isobmff', 'matroska', 'mpeg2v'].map((crate) => `1 test --no-fail-fast -p kition-media-${crate} --tests`))
  })

  it('fails when a comparison did not run although cargo is content, and when cargo is not', () => {
    const good = output(all.mpeg2v)
    expect(run(good, 0, 'mpeg2v')).toMatchObject({ status: 0, stderr: '' })
    const first = all.mpeg2v[0]
    const less = run(output(all.mpeg2v.slice(1)), 0, 'mpeg2v')
    expect([less.status, less.stderr.includes(`did not run and pass: ${first.target}: ${first.name}`)]).toEqual([1, true])
    expect(run(good, 101, 'mpeg2v')).toMatchObject({ status: 1, stderr: 'media-oracles: mpeg2v: cargo test failed\n' })
    expect(run(good, 0, 'mpegg')).toMatchObject({ status: 1, calls: [] })
  })
})
