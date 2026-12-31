import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DraftCommandError, workspaceDrafts, type DraftVersions } from '../src/drafts'

/** A stand-in `kition-kits-mcp`: answers as `drafts` does, echoing its arguments. */
function fakeServer() {
  const dir = mkdtempSync(join(tmpdir(), 'kition-drafts-'))
  const script = join(dir, 'server.mjs')
  writeFileSync(
    script,
    `const args = process.argv.slice(2)
const [command, sub, path] = args
if (command !== 'drafts') process.exit(2)
const answer =
  sub === 'list' ? { drafts: [{ version: 'v1', path: 'a.xlsx', kit: 'kit.sheet', mode: 'kdmState', state: 'ready', baseSha256: 'x', created: 1, updated: 2, stale: false }], args } :
  sub === 'merge' && !args.includes('--overwrite') ? { error: { code: 'stale', message: path + ' changed' } } :
  sub === 'merge' ? { path, merged: true, sha256: 'y', args } :
  sub === 'compare' ? { path, kit: 'kit.sheet', mode: 'kdmState', state: 'ready', stale: false, diff: null, summary: {}, args } :
  { path, discarded: true, args }
console.log(JSON.stringify(answer))
process.exit(answer.error ? 1 : 0)
`,
  )
  return script
}

describe('workspaceDrafts', () => {
  const drafts = workspaceDrafts({ server: process.execPath, serverArgs: [fakeServer()], workspace: '/work', kits: { sheet: '/bin/kition-sheet' }, kitsDir: '/kits' })

  it('lists, compares, merges, and discards through `kition-kits-mcp drafts`', async () => {
    const listed = await drafts.list()
    expect(listed[0]).toMatchObject({ path: 'a.xlsx', state: 'ready', mode: 'kdmState' })
    const compared = (await drafts.compare('a.xlsx', { previews: true })) as unknown as { args: string[] }
    expect(compared.args).toEqual(['drafts', 'compare', 'a.xlsx', '--previews', '--workspace', '/work', '--kit', resolve('/bin/kition-sheet'), '--kits-dir', resolve('/kits')])
    expect(await drafts.merge('a.xlsx', { overwrite: true })).toMatchObject({ merged: true })
    expect(await drafts.discard('a.xlsx')).toMatchObject({ discarded: true })
  })

  // A kit starts in a folder of its own, where a relative path of the script names nothing.
  it('names the kits it starts by their full paths', async () => {
    const near = workspaceDrafts({ server: process.execPath, serverArgs: [fakeServer()], workspace: '/work', kits: { note: 'bin/kition-note', sheet: 'bin/kition-sheet' }, kitsDir: 'kits' })
    const { args } = (await near.compare('a.xlsx')) as unknown as { args: string[] }
    expect(args.slice(5)).toEqual(['--kit', resolve('bin/kition-note'), '--kit', resolve('bin/kition-sheet'), '--kits-dir', resolve('kits')])
  })

  // Windows takes `..` as the folder above the name before it, link or not.
  it('leaves it to the system what is above a link in the path of a kit', async () => {
    const linked = workspaceDrafts({ server: process.execPath, serverArgs: [fakeServer()], workspace: '/work', kits: { note: 'current/../kition-note' }, kitsDir: '/srv/current/../kits' })
    const { args } = (await linked.compare('a.xlsx')) as unknown as { args: string[] }
    const [kit, kits] = process.platform === 'win32' ? [resolve('kition-note'), resolve('/srv/kits')] : [`${process.cwd()}/current/../kition-note`, '/srv/current/../kits']
    expect(args.slice(5)).toEqual(['--kit', kit, '--kits-dir', kits])
  })

  // regressions/issue-drafts-reviewed-versions
  it('names the versions the person reviewed in a merge', async () => {
    const args = async (reviewed: DraftVersions) => ((await drafts.merge('a.xlsx', { overwrite: true, reviewed })) as unknown as { args: string[] }).args.slice(3, -6)
    expect(await args({ file: 'f1', data: 'd2' })).toEqual(['--overwrite', '--file-version', 'f1', '--data-version', 'd2'])
    // Data that did not read is a version of its own, not one left out.
    expect(await args({ file: 'f1', data: null })).toEqual(['--overwrite', '--file-version', 'f1', '--data-version', 'null'])
  })

  it('names the draft the person saw in a merge and a discard, and does nothing to one listed without a version', async () => {
    const args = (answer: unknown) => (answer as { args: string[] }).args.slice(1, -6)
    expect(args(await drafts.merge('a.xlsx', { version: 'v1', overwrite: true }))).toEqual(['merge', 'a.xlsx', '--draft-version', 'v1', '--overwrite'])
    expect(args(await drafts.discard('a.xlsx', { version: 'v1' }))).toEqual(['discard', 'a.xlsx', '--draft-version', 'v1'])
    expect(args(await drafts.discard('a.xlsx'))).toEqual(['discard', 'a.xlsx'])
    const none = workspaceDrafts({ server: '/no/such/program', workspace: '/work' })
    for (const refused of [none.merge('a.xlsx', { version: null }), none.discard('a.xlsx', { version: null })]) {
      await expect(refused).rejects.toMatchObject({ name: 'DraftCommandError', code: 'no-version' })
    }
  })

  it('names the draft in a merge without overwrite too', async () => {
    const echo = join(mkdtempSync(join(tmpdir(), 'kition-drafts-')), 'echo.mjs')
    writeFileSync(echo, 'console.log(JSON.stringify({ args: process.argv.slice(2) }))')
    const plain = workspaceDrafts({ server: process.execPath, serverArgs: [echo], workspace: '/work' })
    const args = async (options?: { version: string }) => ((await plain.merge('a.xlsx', options)) as unknown as { args: string[] }).args
    expect(await args({ version: 'v1' })).toEqual(['drafts', 'merge', 'a.xlsx', '--draft-version', 'v1', '--workspace', '/work'])
    expect(await args()).toEqual(['drafts', 'merge', 'a.xlsx', '--workspace', '/work'])
  })

  it('merges and discards by the path alone, as the function of a list of paths', async () => {
    const args = (answer: unknown) => (answer as { args: string[] }).args.slice(1, -6)
    // The place in the list, which `map` hands on too, is no option.
    const discarded = await Promise.all(['a.xlsx', 'b.xlsx'].map(drafts.discard))
    expect(discarded.map(args)).toEqual([['discard', 'a.xlsx'], ['discard', 'b.xlsx']])
    const merged = ['a.xlsx', 'b.xlsx'].map(drafts.merge).map((merge) => merge.catch((error: unknown) => (error as DraftCommandError).code))
    expect(await Promise.all(merged)).toEqual(['stale', 'stale'])
  })

  it('throws the refusal with its code', async () => {
    const refused = await drafts.merge('a.xlsx').catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(DraftCommandError)
    expect((refused as DraftCommandError).code).toBe('stale')
  })
})
