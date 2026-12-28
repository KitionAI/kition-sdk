// The pages that say how to host a kit's editor, against the command that writes it (`kition kit
// export`, crates/kition-cli/src/commands/kit.rs, whose own test is tests/resources.rs): the npm package of
// a kit has none of the fonts, so a page that leaves out `resources/`, or tells to unpack that
// package, gives an editor without them. And what the command line's page says of a pinned kit.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
/** The text of a page with its lines joined, so a sentence is found wherever it breaks. */
const prose = (file) => read(file).replace(/\s+/g, ' ')

/** Every page a person reads: docs/, the READMEs, and the templates of the kits' own. */
function pages() {
  const found = ['README.md']
  const walk = (folder) => {
    for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
      const at = `${folder}/${entry.name}`
      if (entry.isDirectory()) walk(at)
      else if (entry.name.endsWith('.md')) found.push(at)
    }
  }
  walk('docs')
  walk('base/docs')
  walk('base/templates')
  for (const packages of ['packages', 'base/packages']) {
    for (const name of fs.readdirSync(path.join(root, packages))) if (fs.existsSync(path.join(root, packages, name, 'README.md'))) found.push(`${packages}/${name}/README.md`)
  }
  return found
}

/** The top of the folder an indented tree draws: its names, without what is below them. */
function treeTop(page, first) {
  const lines = page.slice(page.indexOf(`${first}\n  note-ui/`)).split('```')[0].split('\n').slice(1)
  return lines.flatMap((line) => /^ {2}(\S+)/.exec(line)?.[1] ?? [])
}

/** The pages that take a person through hosting a kit's editor. */
const GUIDES = ['README.md', 'docs/sdk/cli.md', 'docs/sdk/embed.md', 'docs/sdk/url.md', 'docs/sdk/viewer.md', 'docs/platform/reference/embed.md']

describe('the pages on hosting a kit', () => {
  it.each(GUIDES)('%s writes the editor with the command, and names the folder of its fonts', (guide) => {
    const page = prose(guide)
    expect(page).toMatch(/kition\/cli kit export (\w+ )+--out \S+/)
    expect(page).toContain('resources/')
    expect(page).toMatch(/beside|as it is/)
  })

  it('draw the folder the command writes: the editor, and what every kit shares beside it', () => {
    const command = read('crates/kition-cli/src/commands/kit.rs')
    const shared = /pub const OWN_FOLDER: &str = "(\w+)"/.exec(read('crates/kition-cli/src/resources.rs'))[1]
    expect(command).toContain('out.join(format!("{name}-ui"))')
    expect(command).toContain('out.join(kition_cli::resources::OWN_FOLDER)')
    for (const guide of ['docs/sdk/cli.md', 'docs/platform/reference/embed.md']) expect(treeTop(read(guide), 'kition/'), guide).toEqual(['note-ui/', `${shared}/`])
  })

  it('say nowhere that the npm package has the fonts, or to take the editor from it by hand', () => {
    const wrong = /npm pack @kition\/(?!sdk|cli)\S+|editor, (its )?engine,? and (its )?fonts/i
    expect(['npm pack @kition/note --silent', 'npm pack @kition/<kit>', '(editor, engine and fonts, self-contained)'].filter((text) => !wrong.test(text))).toEqual([])
    expect(pages().filter((page) => wrong.test(prose(page)))).toEqual([])
  })

  it('copy the fonts too where they unpack an editor (an SDK bundle’s kits/ has both)', () => {
    const fences = pages().flatMap((page) => [...read(page).matchAll(/^```\w*\n([\s\S]*?)^```/gm)].map((fence) => ({ page, text: fence[1] })))
    const unpack = fences.filter((fence) => /tar -x\w* .*package\/[\w<>]+-ui/.test(fence.text))
    expect(unpack.map((fence) => fence.page).sort()).toEqual(['docs/platform/getting-the-sdk.md', 'docs/sdk/distribution.md'])
    expect(unpack.filter((fence) => !/cp -R kits\/resources public\/kits\//.test(fence.text)).map((fence) => fence.page)).toEqual([])
  })
})

describe('the command line’s page on a pinned kit', () => {
  it('says what `kit upgrade` does: with a name it unpins, without one it passes the kit over', () => {
    const command = read('crates/kition-cli/src/commands/kit.rs')
    // The two branches the sentences are about.
    expect(command).toContain('stays at {pinned} (pinned)')
    // After the new version is in; a kit newer than the index is unpinned before that, in a branch of its own.
    expect(/^fn upgrade_one\([\s\S]*?^}/m.exec(command)[0]).toMatch(/\binstalled\?;[\s\S]*\bheld\.pin\(None\)\?;/)
    const page = prose('docs/sdk/cli.md')
    expect(page).toContain('`kit upgrade` without a kit leaves it alone')
    expect(page).toContain('`kit upgrade <kit>` unpins the kit')
    expect(/^kition kit upgrade .*$/m.exec(read('docs/sdk/cli.md'))[0]).toMatch(/unpin it.*every kit not pinned/)
  })
})
