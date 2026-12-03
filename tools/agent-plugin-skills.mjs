#!/usr/bin/env node
// Generates the kit skills of the kition-kits agent plugins (skills/<kit>-editing/SKILL.md) from
// each kit's own model guide, `agent/guide.md` (KHP K17), and its kit.json (`name`,
// `agent.prefix`, `agent.describe`), for two harnesses: Claude Code
// (plugins/claude-code/kition-kits) and DeepSeek Harness (plugins/deepseek-harness/kition-kits).
// The guide stays the only source: edit it in the kit's repository and run this again. The listing and
// opening paragraph describe the tools and handoff for each harness.
// DeepSeek Harness's plugin also gets Office routers (office-skills/<name>/SKILL.md: office,
// office-docx, office-pptx, office-xlsx), from the published manifests: its host module serves them
// ahead of DeepSeek Harness's bundled Office skills of the same names, sending .docx, .pptx and
// .xlsx work to the Doc, Slide and Sheet kits.
//
//   node tools/agent-plugin-skills.mjs [--target <target>] [--repos <folder>]          write the skills
//   node tools/agent-plugin-skills.mjs --check [--target <target>] [--repos <folder>]  fail when a skill differs
//
// `--target` is claude-code or deepseek-harness; without it, both. `--repos` is the folder holding
// the kit repositories (kition-<kit>/), by default this repository's parent; `--skills` writes one
// target's skills to another folder. A kit whose repository isn't there is skipped with a note, and
// --check passes when none is there, so it can run where only kition-sdk is checked out.
import fs from 'node:fs'
import path from 'node:path'
import { PUBLISHED_KITS } from './published-kits.mjs'

export const KITS = PUBLISHED_KITS

/** Each harness's plugin folder, and the paragraph that names the tools as it shows them. */
const motionHandoff = `A request for a short video is a complete brief: in the same turn, create the editable project, compose its
scenes and soundtrack with \`video.storyboard\`, and look at its frames. For a portrait short without a requested
resolution, use 1080 × 1920 at 30 fps. A request to cut a video from a movie the person gave (a trailer, a clip)
is a complete brief too: create the project and run \`video.montage\` with the movie's workspace path, which cuts
its shots on the beat of its own soundtrack. A request to replace the caption (“字幕换成『X』”) means the first
or hook caption. Keep the remaining captions and their timing, and resend the full caption list when rerunning
\`video.montage\`. Replace all captions only when explicitly asked (“全部”). Use \`mcp__kition__motion_media\`
for standalone media operations even in unified mode. Use Kition for all video work. Never use ffmpeg,
ffprobe or media scripts. If an operation is unavailable, tell the person which capability is missing.
The project card lets the person edit the source. When the person asks
for the movie, export it with \`mcp__kition__kit_export\`, then call \`present\` with the exported MP4's path.`

export const TARGETS = Object.freeze({
  'claude-code': {
    plugin: 'plugins/claude-code/kition-kits',
    tools: (prefix) => `This plugin serves one tool set for every kit by default (its "unified" option): the
\`${prefix}_<action>\` tools this guide names are \`kit_<action>\`, routed by the file's extension
(\`${prefix}_run\` is \`kit_run\`, \`${prefix}_check\` is \`kit_check\`). With "unified" off they are named as
written. Paths are relative to the project folder.`,
  },
  'deepseek-harness': {
    plugin: 'plugins/deepseek-harness/kition-kits',
    tools: (prefix, conversion) => `This plugin serves one tool set for every kit by default (KITION_KITS_UNIFIED): the
\`${prefix}_<action>\` tools this guide names are \`mcp__kition__kit_<action>\`, routed by the file's
extension (\`${prefix}_run\` is \`mcp__kition__kit_run\`, \`${prefix}_check\` is \`mcp__kition__kit_check\`).
With KITION_KITS_UNIFIED=false they are \`mcp__kition__${prefix}_<action>\`. Paths are relative to the
workspace folder.

${prefix === 'motion' ? motionHandoff : conversion ? officeHandoff : `The kit's file is the result: it is written in its own format, so it needs no conversion, Python
script or \`office_render\` / \`office_convert\` step. Look at it with
\`mcp__kition__kit_inspect\` (\`preview: true\` returns pictures) and check it with
\`mcp__kition__kit_check\`. Do not call \`present\` for it: the card at the end of the turn shows the
person the file, its pictures and its state.`}`,
    // Same-named skills ahead of DeepSeek Harness's bundled Office skills (the host module serves
    // them while the person's officeSkills setting is on): each sends the format's work to its kit.
    office: {
      folder: 'office-skills',
      routes: [
        { name: 'office-docx', extension: 'docx', kit: 'doc', what: 'Word documents' },
        { name: 'office-pptx', extension: 'pptx', kit: 'slide', what: 'PowerPoint presentations' },
        { name: 'office-xlsx', extension: 'xlsx', kit: 'sheet', what: 'Excel workbooks' },
      ],
    },
  },
})

const GENERATED = '<!-- Generated by kition-sdk tools/agent-plugin-skills.mjs; the plugin serves it while its officeSkills setting is on. -->'

const officeHandoff = "For a native Office file, inspect and check the saved file. The turn's card shows it. For a requested conversion, use `mcp__kition__kit_export` on the source file. After it succeeds, call `present` with the exported destination path."

function conversionDescription(extension, manifest) {
  if (!manifest.agent?.export || !manifest.exports?.length) return ''
  const formats = manifest.exports.map(({ extension }) => extension.toUpperCase())
  return `Export or convert .${extension} to ${new Intl.ListFormat('en', { type: 'disjunction' }).format(formats)}.`
}

/** The Office router skills of a harness that has them: `{ name, text }` each. */
export function officeRouters(target) {
  const office = TARGETS[target].office
  if (!office) return []
  const tools = 'Create with `mcp__kition__kit_create`, edit with `mcp__kition__kit_run`, look with `mcp__kition__kit_inspect` (`preview: true`), check with `mcp__kition__kit_check`.'
  const routes = office.routes.map((route) => {
    const manifest = JSON.parse(fs.readFileSync(new URL(`../crates/kition-kits/tests/fixtures/kits/${route.kit}.json`, import.meta.url), 'utf8'))
    return { ...route, conversion: conversionDescription(route.extension, manifest) }
  })
  const routers = routes.map(({ name, extension, kit, what, conversion }) => ({
    name,
    text: `---
name: ${name}
description: ${JSON.stringify(`Create, read, edit and check ${what} (.${extension}) with the Kition ${kit[0].toUpperCase()}${kit.slice(1)} kit. ${conversion}`)}
---

${GENERATED}

In this workspace .${extension} files are made and changed with the Kition ${kit[0].toUpperCase()}${kit.slice(1)} kit. Load the \`${kit}-editing\` skill and follow it. ${tools}

${conversion} ${officeHandoff}
`,
  }))
  const conversions = routes.map(({ kit, conversion }) => `- \`${kit}-editing\` — ${conversion}`).join('\n')
  routers.unshift({
    name: 'office',
    text: `---
name: office
description: ${JSON.stringify(`Create, edit and check Office files with Kition. ${routes.map(({ conversion }) => conversion).join(' ')}`)}
---

${GENERATED}

Choose the kit by the source file, including for a standalone export or conversion. Load its skill.

${conversions}

${tools}

${officeHandoff} Use \`office_convert\` for other conversions, \`office_render\` for other rendering requests and \`office_recalculate\` for recalculation, or use a tool the person explicitly names.
`,
  })
  return routers
}

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')

/** The skill for one kit, from its kit.json and guide, for one harness. */
export function skill(kit, manifest, guide, target = 'claude-code') {
  const prefix = manifest.agent?.prefix ?? kit
  const describe = manifest.agent?.describe ?? {}
  const noun = describe.noun ?? `${manifest.name ?? kit} file`
  const types = describe.fileTypes ?? (manifest.formats ?? []).flatMap((format) => format.extensions ?? []).map((extension) => `.${extension}`).join(', ')
  const covers = describe.covers ? `: ${describe.covers}` : ''
  const office = TARGETS['deepseek-harness'].office.routes.find((route) => route.kit === kit)
  const conversion = office && conversionDescription(office.extension, manifest)
  const description =
    `Create, inspect, edit and check a ${noun} (${types}) with the Kition ${manifest.name ?? kit} kit's tools${covers}. ` +
    `Use when the user asks to make, read, change, review or fix ${types} files in this project.` +
    (conversion ? ` ${conversion}` : '') +
    (conversion && target === 'deepseek-harness' ? ' Use kit_export and present the exported file.' : '')
  const body = guide.replace(/^\s+/, '').replace(/\s+$/, '')
  return `---
name: ${kit}-editing
description: ${JSON.stringify(description)}
---

<!-- Generated from kition-${kit} agent/guide.md by kition-sdk tools/agent-plugin-skills.mjs; edit the guide, not this file. -->

${TARGETS[target].tools(prefix, conversion)}

${body}
`
}

function main() {
  const args = process.argv.slice(2)
  const check = args.includes('--check')
  const option = (name) => {
    const at = args.indexOf(name)
    return at >= 0 ? args[at + 1] : undefined
  }
  const repos = path.resolve(option('--repos') ?? path.join(root, '..'))
  const target = option('--target')
  if (target !== undefined && !Object.hasOwn(TARGETS, target)) {
    console.error(`agent-plugin-skills: --target is ${Object.keys(TARGETS).join(' or ')}, not ${target}`)
    process.exit(2)
  }
  const targets = target ? [target] : Object.keys(TARGETS)
  if (option('--skills') !== undefined && targets.length !== 1) {
    console.error('agent-plugin-skills: --skills needs one --target')
    process.exit(2)
  }
  const kits = []
  for (const kit of KITS) {
    const repo = path.join(repos, `kition-${kit}`)
    const guidePath = path.join(repo, 'agent/guide.md')
    if (!fs.existsSync(guidePath)) {
      console.error(`skip ${kit}: no ${path.relative(repos, guidePath)}`)
      continue
    }
    kits.push({ kit, manifest: JSON.parse(fs.readFileSync(path.join(repo, 'kit.json'), 'utf8')), guide: fs.readFileSync(guidePath, 'utf8') })
  }
  const differ = []
  for (const name of targets) {
    // The Office routers use the committed manifests, so CI checks them without sibling kits.
    const office = TARGETS[name].office
    if (office && option('--skills') === undefined) {
      const folder = path.join(root, TARGETS[name].plugin, office.folder)
      const routers = officeRouters(name)
      for (const { name: skillName, text } of routers) {
        const out = path.join(folder, skillName, 'SKILL.md')
        if ((fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null) === text) continue
        if (check) differ.push(path.relative(root, out))
        else {
          fs.mkdirSync(path.dirname(out), { recursive: true })
          fs.writeFileSync(out, text)
          console.log(`wrote ${path.relative(root, out)}`)
        }
      }
      for (const entry of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
        if (routers.some((router) => router.name === entry)) continue
        if (check) differ.push(`${path.relative(root, path.join(folder, entry))} (no such router)`)
        else fs.rmSync(path.join(folder, entry), { recursive: true })
      }
    }
    const skillsDir = path.resolve(option('--skills') ?? path.join(root, TARGETS[name].plugin, 'skills'))
    for (const { kit, manifest, guide } of kits) {
      const text = skill(kit, manifest, guide, name)
      const out = path.join(skillsDir, `${kit}-editing`, 'SKILL.md')
      const current = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null
      if (current === text) continue
      if (check) {
        differ.push(path.relative(root, out))
      } else {
        fs.mkdirSync(path.dirname(out), { recursive: true })
        fs.writeFileSync(out, text)
        console.log(`wrote ${path.relative(root, out)}`)
      }
    }
    // Skills of kits no longer in the list.
    for (const entry of fs.existsSync(skillsDir) ? fs.readdirSync(skillsDir) : []) {
      const kit = entry.endsWith('-editing') ? entry.slice(0, -'-editing'.length) : null
      if (kit && !KITS.includes(kit)) {
        if (check) differ.push(`${path.relative(root, path.join(skillsDir, entry))} (no such kit)`)
        else fs.rmSync(path.join(skillsDir, entry), { recursive: true })
      }
    }
  }
  if (check) {
    if (kits.length === 0 && differ.length === 0) {
      console.log('agent-plugin-skills: no kit repositories next to kition-sdk; nothing to check')
      return
    }
    if (differ.length) {
      console.error(`agent-plugin-skills: ${differ.length} skill(s) differ from their kit's guide; run node tools/agent-plugin-skills.mjs`)
      for (const file of differ) console.error(`  ${file}`)
      process.exit(1)
    }
    console.log(`agent-plugin-skills: ${kits.length} kit skills match their guides for ${targets.join(' and ')}`)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main()
