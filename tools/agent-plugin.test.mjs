// The kition-kits agent plugins' generated kit skills (tools/agent-plugin-skills.mjs), for Claude
// Code and DeepSeek Harness, and the Claude Code plugin (plugins/claude-code/kition-kits): its
// draft skills and the launcher that turns the plugin's options into kition-kits-mcp arguments.
// The DeepSeek Harness plugin's own files: tools/dsh-plugin.test.mjs.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { PUBLISHED_KITS } from '../base/tools/published-kits.mjs'
import { KITS, TARGETS, skill } from './agent-plugin-skills.mjs'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const plugin = path.join(root, 'plugins/claude-code/kition-kits')
const frontmatter = (text) => Object.fromEntries([...text.matchAll(/^([a-z-]+): (.*)$/gm)].map(([, key, value]) => [key, value]))

it('the SDK\'s skill for every kit offers the published kits, and only files that one of them makes', () => {
  const [, header, body] = fs.readFileSync(path.join(root, 'docs/sdk/skill/SKILL.md'), 'utf8').split('---\n')
  const kits = body.slice(body.indexOf('published kits and their prefixes are'), body.indexOf('`kition mcp` installs'))
  expect([...kits.matchAll(/`([a-z]+)`/g)].map(([, prefix]) => prefix).sort()).toEqual([...PUBLISHED_KITS])
  const formats = (text) => [...text.matchAll(/\(([a-z, \n]+)\)/g)].flatMap(([, list]) => list.split(/[,\s]+/))
  const offered = header.slice(header.indexOf('Markdown notes'), header.indexOf(', with the'))
  expect(formats(offered).filter((format) => !formats(kits).includes(format))).toEqual([])
  expect(offered).toContain('music')
})

describe('kit skills', () => {
  it('are the guide under a frontmatter that says when to use the kit', () => {
    const manifest = { name: 'Slide', agent: { prefix: 'slide', describe: { noun: 'slide file', fileTypes: '.kslide and .pptx', covers: 'slides and shapes' } } }
    const text = skill('slide', manifest, '\n# Slide\n\nInspect first.\n\n')
    const fields = frontmatter(text.split('---')[1])
    expect(fields.name).toBe('slide-editing')
    expect(JSON.parse(fields.description)).toBe(
      "Create, inspect, edit and check a slide file (.kslide and .pptx) with the Kition Slide kit's tools: slides and shapes. Use when the user asks to make, read, change, review or fix .kslide and .pptx files in this project.",
    )
    expect(text).toContain('`slide_run` is `kit_run`')
    expect(text.endsWith('# Slide\n\nInspect first.\n')).toBe(true)
  })

  it('name the tools as DeepSeek Harness shows them, for its plugin', () => {
    const manifest = { name: 'Slide', agent: { prefix: 'slide' } }
    const claude = skill('slide', manifest, '# Slide\n', 'claude-code')
    const dsh = skill('slide', manifest, '# Slide\n', 'deepseek-harness')
    expect(dsh).toContain('`slide_run` is `mcp__kition__kit_run`')
    expect(dsh).toContain('`mcp__kition__slide_<action>`')
    expect(dsh).not.toContain('`slide_run` is `kit_run`')
    // The frontmatter and the guide are the same for both harnesses.
    expect(dsh.split('---')[1]).toBe(claude.split('---')[1])
    expect(dsh.endsWith('# Slide\n')).toBe(true)
  })

  it('ships both video recipes up front and the complete Motion guide on demand', () => {
    const folder = path.join(root, TARGETS['deepseek-harness'].plugin, 'skills/motion-editing')
    const fast = fs.readFileSync(path.join(folder, 'SKILL.md'), 'utf8')
    const guide = fs.readFileSync(path.join(folder, 'references/guide.md'), 'utf8')
    const footage = fast.slice(fast.indexOf('## Cutting a video'), fast.indexOf('## One prompt'))
    expect(fast.length).toBeLessThan(6000)
    expect(fast).toContain('`references/guide.md`')
    expect(guide.length).toBeGreaterThan(fast.length)
    expect(guide).toContain('## Media files')
    expect(fast).toContain('"command":"video.storyboard"')
    expect(fast).toContain('"frames":8')
    expect(footage).toContain('"command":"video.montage"')
    expect(footage).toMatch(/motion_media[\s\S]*"command":"analyze"[\s\S]*"command":"video\.montage"[\s\S]*motion_export/)
    expect(footage).toContain('Read the timed visual cues before writing any copy')
    expect(footage).toContain('present the returned MP4 in this turn')
    expect(footage).toContain('"basis":"<returned revision>"')
    expect(footage).not.toMatch(/"command":"(?:media\.|video\.storyboard)|motion_inspect|"preview":true/)
  })

  it('ships a compact Photo entry and the complete guide on demand', () => {
    const folder = path.join(root, TARGETS['deepseek-harness'].plugin, 'skills/photo-editing')
    const entry = fs.readFileSync(path.join(folder, 'SKILL.md'), 'utf8')
    const guide = fs.readFileSync(path.join(folder, 'references/guide.md'), 'utf8')
    expect(entry.length).toBeLessThan(6000)
    expect(entry).toContain('references/guide.md')
    expect(entry).toMatch(/poster/i)
    for (const layout of ['band', 'fullBleed', 'minimal']) expect(entry).toContain(`\`${layout}\``)
    expect(entry).toContain('{"command":"text.posterLayout","params":{"emphasis":1.25}}')
    expect(entry).toContain('{"command":"text.posterLayout","params":{"position":"topRight"}}')
    expect(entry).toContain('"save":true')
    expect(entry).toContain('present')
    expect(guide.length).toBeGreaterThan(entry.length)
    const example = '# Photo kit\n\nMake a cover.\n\n<!-- extended-guide -->\n\nFull editing reference.'
    const fast = skill('photo', { name: 'Photo' }, example, 'deepseek-harness')
    expect(fast).toContain('Make a cover.')
    expect(fast).not.toContain('Full editing reference.')
  })

  it("match their kit's guide (skipped where the kit repositories aren't checked out)", () => {
    expect(() => execFileSync(process.execPath, [path.join(root, 'tools/agent-plugin-skills.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow()
  })

  it('exist for every kit in both plugins, with a description within the skill listing limit', () => {
    for (const { plugin: folder } of Object.values(TARGETS)) {
      for (const kit of KITS) {
        const text = fs.readFileSync(path.join(root, folder, 'skills', `${kit}-editing`, 'SKILL.md'), 'utf8')
        const fields = frontmatter(text.split('---')[1])
        expect(fields.name).toBe(`${kit}-editing`)
        expect(JSON.parse(fields.description).length).toBeLessThanOrEqual(1536)
      }
    }
  })
})

describe('office-export-routing', () => {
  const dsh = path.join(root, TARGETS['deepseek-harness'].plugin)
  const router = (name) => fs.readFileSync(path.join(dsh, 'office-skills', name, 'SKILL.md'), 'utf8')
  it.each([
    ['doc', 'docx', ['pdf', 'png']],
    ['slide', 'pptx', ['pdf', 'png', 'jpg']],
    ['sheet', 'xlsx', ['pdf', 'csv', 'html', 'png', 'xltx']],
  ])('routes conversion of %s files to their kit', (kit, extension, formats) => {
    const office = router('office')
    const perFormat = router('office-' + extension)
    for (const { plugin: folder } of Object.values(TARGETS)) {
      const file = fs.readFileSync(path.join(root, folder, 'skills', kit + '-editing', 'SKILL.md'), 'utf8')
      const description = JSON.parse(frontmatter(file.split('---')[1]).description)
      for (const listing of [description, JSON.parse(frontmatter(perFormat.split('---')[1]).description)]) {
        expect(listing).toMatch(/export or convert/i)
        expect(listing).toContain('.' + extension)
        for (const format of formats) expect(listing.toLowerCase()).toContain(format)
      }
      if (folder === TARGETS['deepseek-harness'].plugin) {
        expect(description).toContain('present the exported file')
        const example = file.match(/mcp__kition__kit_export`? (?:with `)?(\{[^\n`]+?\})/)
        const args = JSON.parse(example[1])
        expect(args).toMatchObject({ format: 'pdf' })
        expect(args.path.endsWith('.' + extension)).toBe(true)
        expect(args.to.endsWith('.pdf')).toBe(true)
        const handoff = file.match(/present (\{"files":\[.*?\]\})/)
        expect(JSON.parse(handoff[1]).files[0].path).toBe(args.to)
        for (const prompt of [file, perFormat, office]) {
          expect(prompt).toContain('mcp__kition__kit_export')
          expect(prompt).toMatch(/present[^\n]*exported|exported[^\n]*`present`/i)
          expect(prompt).not.toMatch(/Do not call `present`|no export step|no `present` call/i)
        }
      }
    }
    expect(office).toContain(kit + '-editing')
  })
})

describe('draft skills', () => {
  it('leave merging and discarding to the person (KHP A14)', () => {
    for (const name of ['drafts-merge', 'drafts-discard']) {
      const fields = frontmatter(fs.readFileSync(path.join(plugin, 'skills', name, 'SKILL.md'), 'utf8').split('---')[1])
      expect(fields['disable-model-invocation'], name).toBe('true')
    }
    for (const name of ['drafts-list', 'drafts-compare']) {
      const fields = frontmatter(fs.readFileSync(path.join(plugin, 'skills', name, 'SKILL.md'), 'utf8').split('---')[1])
      expect(fields['disable-model-invocation'], name).toBeUndefined()
    }
  })
})

describe('the launcher', () => {
  // Stand-ins for kition-kits-mcp and kition that print the arguments they were started with.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kition-kits-plugin-'))
  const fake = path.join(dir, 'kition-kits-mcp')
  fs.writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 })
  const repos = path.join(dir, 'repos')
  for (const [repo, executable] of [['kition-slide', 'kition-slide'], ['kition-doc', null], ['kition-scene-curves', 'kition-scene']]) {
    fs.mkdirSync(path.join(repos, repo, 'target/debug'), { recursive: true })
    if (executable) fs.writeFileSync(path.join(repos, repo, 'target/debug', executable), '', { mode: 0o755 })
  }
  const run = (args, env) =>
    execFileSync(path.join(plugin, 'scripts/kits-mcp.sh'), args, { env: { PATH: '/usr/bin:/bin', ...env }, encoding: 'utf8' }).trim().split('\n')

  it('serves one tool set for every kit by default, with the built kit repositories', () => {
    expect(run(['--workspace', '/w'], { KITION_KITS_MCP: fake, KITION_KIT_REPOS: repos, KITION_KITS_DIR: '${user_config.kits_dir}' })).toEqual([
      '--workspace',
      '/w',
      '--kit',
      path.join(repos, 'kition-slide/target/debug/kition-slide'),
      '--unified',
    ])
  })

  it('gives each kit its own tools when unified is off, and never passes --unified to drafts', () => {
    expect(run(['--workspace', '/w'], { KITION_KITS_MCP: fake, KITION_KITS_UNIFIED: 'false', KITION_KITS_DIR: '/kits' })).toEqual(['--workspace', '/w', '--kits-dir', '/kits'])
    expect(run(['drafts', 'list', '--workspace', '/w'], { KITION_KITS_MCP: fake })).toEqual(['drafts', 'list', '--workspace', '/w'])
  })

  it('takes kition-kits-mcp from the PATH when the option is unset', () => {
    expect(run(['--workspace', '/w'], { PATH: `${dir}:/usr/bin:/bin`, KITION_KITS_MCP: '${user_config.kits_mcp}', KITION_KITS_UNIFIED: 'false' })).toEqual(['--workspace', '/w'])
  })

  it('prefers kition, from the option or the PATH, and starts it as kition mcp', () => {
    const bin = path.join(dir, 'with-kition')
    fs.mkdirSync(bin, { recursive: true })
    const kition = path.join(bin, 'kition')
    fs.writeFileSync(kition, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 })
    const both = `${bin}:${dir}:/usr/bin:/bin`
    expect(run(['--workspace', '/w'], { PATH: both, KITION_KITS_MCP: '${user_config.kits_mcp}' })).toEqual(['mcp', '--workspace', '/w', '--unified'])
    expect(run(['drafts', 'list', '--workspace', '/w'], { PATH: both, KITION_KITS_MCP: '' })).toEqual(['mcp', 'drafts', 'list', '--workspace', '/w'])
    expect(run(['--workspace', '/w'], { KITION_KITS_MCP: kition, KITION_KITS_DIR: '/kits', KITION_KITS_UNIFIED: 'false' })).toEqual(['mcp', '--workspace', '/w', '--kits-dir', '/kits'])
  })

  it('falls back to the npm launcher through npx, without the unset option in its environment', () => {
    // A stand-in npx that prints its arguments, then what KITION_KITS_MCP is.
    const bin = path.join(dir, 'npx-only')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\nprintf "%s\\n" "$@"\nprintf "env=%s\\n" "${KITION_KITS_MCP-unset}"\n', { mode: 0o755 })
    const env = { PATH: `${bin}:/usr/bin:/bin`, KITION_KITS_MCP: '${user_config.kits_mcp}', KITION_KITS_DIR: '' }
    expect(run(['--workspace', '/w'], env)).toEqual(['-y', '@kition/cli', 'mcp', '--workspace', '/w', '--unified', 'env=unset'])
    expect(run(['drafts', 'list', '--workspace', '/w'], env)).toEqual(['-y', '@kition/cli', 'mcp', 'drafts', 'list', '--workspace', '/w', 'env=unset'])
  })
})

describe('movie-export', () => {
  it.each(['film', 'motion', 'slide', 'scene', 'photo', 'html'])('routes a movie from %s through the kit export tool', (kit) => {
    for (const { plugin: folder } of Object.values(TARGETS)) {
      const text = fs.readFileSync(path.join(root, folder, 'skills', kit + '-editing', 'SKILL.md'), 'utf8')
      expect(JSON.parse(frontmatter(text.split('---')[1]).description)).toContain('MP4')
      expect(text).toContain(kit + '_export')
      if (kit === 'scene') expect(text).toContain('"path":"voice.wav"')
      expect(text).toContain('.mp4')
      if (folder === TARGETS['deepseek-harness'].plugin) {
        expect(text).toContain('mcp__kition__kit_export')
        expect(text).toContain('present')
      }
    }
  })
})

describe('movie-export sound options', () => {
  it.each(['photo', 'mockup', 'html', 'motion'])('teaches the options supported by %s', (kit) => {
    for (const { plugin: folder } of Object.values(TARGETS)) {
      const guide = fs.readFileSync(path.join(root, folder, 'skills', kit + '-editing', 'SKILL.md'), 'utf8')
      if (kit === 'html') {
        expect(guide).toContain('<audio autoplay>')
        expect(guide).toContain('muted')
      } else if (kit === 'motion') {
        expect(guide).toContain('"codec":"hevc"')
        expect(guide).toContain('"codec":"av1"')
      } else {
        expect(guide).toContain('options.sourceAudio')
        expect(guide).toContain('options.audio')
        expect(guide).toContain('"path":"music.wav"')
      }
    }
  })
})

describe('movie-export playback and frame cues', () => {
  it('describes local playback and timed recordings for both hosts', () => {
    for (const { plugin: folder } of Object.values(TARGETS)) {
      const read = (kit) => fs.readFileSync(path.join(root, folder, 'skills', kit + '-editing', 'SKILL.md'), 'utf8')
      expect(read('note')).toContain('play, pause or seek')
      const scene = read('scene')
      expect(scene).toContain('"path":"music.flac"')
      expect(scene).toContain('"frame":37,"path":"voice.m4a"')
      expect(scene).toContain('"loop":true')
      expect(scene).toContain('fadeOut')
    }
  })
})
