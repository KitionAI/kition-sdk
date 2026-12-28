import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { brokenLinks, linkedLocally, shipFiles, shippedFiles } from './bundle-docs.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const scratch = []
afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/** The bundle's documents, laid out as tools/sdk-bundle.mjs lays them out. */
function bundleDocs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kition-bundle-docs-'))
  scratch.push(dir)
  shipFiles(root, dir)
  return dir
}

describe('the documents an SDK bundle carries', () => {
  it('include the Kit Process Protocol, the host and engine contracts, and the schemas', () => {
    const files = [...shippedFiles(root).keys()]
    for (const needed of [
      'docs/platform/reference/kit-process-protocol.md',
      'docs/platform/kits/host.md',
      'docs/platform/kits/engine.md',
      'docs/platform/sets/agent.md',
      'docs/platform/sets/files.md',
      'docs/sdk/hosts.md',
      'schemas/kit-process-protocol.schema.json',
      'schemas/kit.schema.json',
      'schemas/kits-service.schema.json',
      'examples/hosts/go/main.go',
    ]) {
      expect(files).toContain(needed)
    }
  })

  it('link only to files the bundle has', () => {
    expect(brokenLinks(bundleDocs())).toEqual([])
  })

  it('open its pages there, not on GitHub', () => {
    const dir = bundleDocs()
    const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8')
    expect(read('docs/sdk/hosts.md')).toContain('](../platform/')
    for (const file of fs.readdirSync(path.join(dir, 'docs'), { recursive: true }).filter((file) => file.endsWith('.md'))) {
      for (const [, , target] of read(path.join('docs', file)).matchAll(/\]\(https:\/\/github\.com\/(KitionAI\/kition-sdk|KitionPkg\/kition-base)\/blob\/main\/(docs\/[^)\s#]+)/g)) {
        expect(fs.existsSync(path.join(dir, target)), `docs/${file} -> ${target}`).toBe(false)
      }
    }
    const files = shippedFiles(root)
    expect(linkedLocally('[E9](https://github.com/KitionPkg/kition-base/blob/main/docs/platform/kits/engine.md#e9) [x](https://github.com/KitionPkg/kition-base/blob/main/docs/standards/commands.md)', 'docs/sdk/kdm.md', files))
      .toBe('[E9](../platform/kits/engine.md#e9) [x](https://github.com/KitionPkg/kition-base/blob/main/docs/standards/commands.md)')
  })

  it('finds a link to a file the bundle lacks', () => {
    const dir = bundleDocs()
    fs.writeFileSync(path.join(dir, 'docs/sdk/extra.md'), '[gone](../standard/kits/host.md) [outside](../../../etc/passwd) [web](https://kition.ai) [here](hosts.md#errors) `^[a-z](?:[a-z0-9_]*[a-z0-9])?$`\n')
    expect(brokenLinks(dir)).toEqual(['docs/sdk/extra.md -> ../standard/kits/host.md', 'docs/sdk/extra.md -> ../../../etc/passwd'])
  })
})
