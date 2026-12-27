import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const TOOL = path.resolve(import.meta.dirname, 'media-ffmpeg.mjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-ffmpeg-test-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

/** Runs the tool with a temporary folder of its own, which it leaves empty. */
function run(...args) {
  const temporary = path.join(root, 'temporary')
  fs.mkdirSync(temporary, { recursive: true })
  const done = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', env: { ...process.env, TMPDIR: temporary } })
  return { status: done.status, said: done.stderr, left: fs.readdirSync(temporary) }
}

describe('media-ffmpeg', () => {
  it('unpacks and builds nothing but the release it names', () => {
    const archive = path.join(root, 'ffmpeg-9.0.1.tar.xz')
    fs.writeFileSync(archive, 'another archive under the same name')
    const folder = path.join(root, 'out')
    const refused = run(folder, '--archive', archive)
    expect(refused.status).toBe(1)
    expect(refused.said).toContain('is not FFmpeg')
    expect(refused.left).toEqual([])
    expect(fs.existsSync(folder)).toBe(false)
  })

  it('says how it is used', () => {
    for (const args of [[], ['--archive', 'a'], ['out', '--archive'], ['out', 'a']]) {
      const refused = run(...args)
      expect([refused.status, refused.said.includes('usage:')]).toEqual([1, true])
    }
  })
})

/** What is compared in CI is compared: the job asks for the tools, and no other step installs one. */
describe('the job media-oracles', () => {
  const workflow = fs.readFileSync(path.resolve(import.meta.dirname, '../.github/workflows/ci.yml'), 'utf8')
  const job = workflow.split(/^ {2}(?=[a-z-]+:$)/m).find((part) => part.startsWith('media-oracles:')) ?? ''

  it('fails without FFmpeg and compares every container, APV and what codecs opens', () => {
    expect(job).toContain("KITION_MEDIA_REQUIRE_ORACLES: '1'")
    expect(job).toContain('node tools/media-ffmpeg.mjs')
    // Which crates that is, and that each comparison ran, is tools/media-oracles.test.mjs.
    expect(job).toMatch(/^ {6}- run: node tools\/media-oracles\.mjs$/m)
    expect(job).toMatch(/^ {4}permissions:\n {6}contents: read\n {4}\S/m)
    expect(workflow).not.toMatch(/apt-get install[^\n]* ffmpeg/)
  })
})
