// The command list of docs/sdk/cli.md is the command line's own (`COMMANDS` in
// crates/kition-cli/src/commands/help.rs): a command a person can run is on the page.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')

/** Every command of the command line, as it is typed: `kition kit export`. */
function commands() {
  const table = /pub const COMMANDS: [^=]*= &\[([\s\S]*?)\n\];/.exec(read('crates/kition-cli/src/commands/help.rs'))[1]
  return [...table.matchAll(/\("([a-z]+)", &\[([^\]]*)\]\)/g)].flatMap(([, name, below]) => {
    const names = [...below.matchAll(/"([a-z]+)"/g)].map(([, sub]) => `kition ${name} ${sub}`)
    return names.length ? names : [`kition ${name}`]
  })
}

describe('the command line’s page', () => {
  it('lists every command', () => {
    const page = read('docs/sdk/cli.md')
    const list = page.slice(page.indexOf('## Commands'), page.indexOf('`kition <command> --help`'))
    expect(commands()).toContain('kition kit export')
    expect(commands().filter((command) => !new RegExp(`^${command}\\b`, 'm').test(list))).toEqual([])
  })
})
