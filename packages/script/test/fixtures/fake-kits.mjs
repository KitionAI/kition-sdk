#!/usr/bin/env node
// A stand-in `kition-kits` for `KitsService.launch`: checks its arguments the way `kition-kits
// serve` takes them, answers `kits.initialize`, `documents.create` and `model.describe` on its
// standard input and output, and exits when its input closes. `FAKE_KITS_START` is what it does in
// place of that: `silent` answers nothing and stays when its input closes or it is asked to end, and
// anything else is the line it answers everything with.
import { writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

if (process.env.FAKE_KITS_EXIT) process.exit(Number(process.env.FAKE_KITS_EXIT))
const start = process.env.FAKE_KITS_START
if (start === 'silent') {
  process.on('SIGTERM', () => {})
  setInterval(() => {}, 1_000)
}
if (process.env.FAKE_KITS_PID) writeFileSync(process.env.FAKE_KITS_PID, String(process.pid))
const args = process.argv.slice(2)
const flag = (name) => args[args.indexOf(name) + 1]
if (args[0] !== 'serve' || !flag('--workspace')) {
  process.stderr.write('fake-kits: usage: serve --workspace <folder>\n')
  process.exit(2)
}
const values = (name) => args.flatMap((arg, index) => (arg === name ? [args[index + 1]] : []))
const kits = values('--kit')
const fonts = values('--fonts')

const reply = (id, body) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...body })}\n`)
const state = (path) => ({ kitId: 'kit.fake', documentId: '1', path, title: path, format: 'fake', readOnly: false, dirty: false, canUndo: false, canRedo: false, conflict: false, version: 0, summary: '', details: {} })
createInterface({ input: process.stdin })
  .on('line', (line) => {
    if (start === 'silent') return
    if (start) return process.stdout.write(`${start}\n`)
    const { id, method, params } = JSON.parse(line)
    if (method === 'kits.initialize') {
      reply(id, { result: { serviceVersion: 1, protocolVersion: 1, workspace: flag('--workspace'), kits: [{ id: 'kit.fake', name: 'Fake', extensions: ['fake'], creates: ['fake'], installed: true, from: kits, ...(fonts.length ? { fonts } : {}) }] } })
    } else if (method === 'documents.create' || method === 'documents.open') {
      reply(id, { result: state(params.path) })
    } else if (method === 'model.describe') {
      reply(id, { result: { capability: 'KitObjectModel 1.0', kit: 'kit.fake', schemaVersion: 1, root: 'Presentation', rootId: 'slide', types: { Presentation: { fields: { title: { kind: 'string' } } } }, commands: [] } })
    } else reply(id, { error: { code: -32601, message: `method not found: ${method}` } })
  })
  .on('close', () => start !== 'silent' && process.exit(0))
