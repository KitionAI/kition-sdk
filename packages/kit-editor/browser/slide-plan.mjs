// Exercise the built worker and Slide WASM over their browser message boundary.
// Pass a shipped slide-ui directory to check exactly the pair served by a kit.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { preview } from 'vite'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kition-slide-plan-'))
let server
let browser
try {
  const shipped = process.argv[2]
  let assets = path.join(import.meta.dirname, '../../sdk/dist/lib/assets')
  let engine
  if (shipped) {
    assets = path.join(shipped, 'assets')
    engine = path.join(shipped, 'engine')
  } else {
    const archive = execFileSync('npm', ['pack', '@kition/slide@0.2.7', '--ignore-scripts', '--silent'], { cwd: tmp, encoding: 'utf8' }).trim()
    execFileSync('tar', ['-xzf', archive, 'package/slide-ui/engine'], { cwd: tmp })
    engine = path.join(tmp, 'package/slide-ui/engine')
  }
  const workers = fs.readdirSync(assets).filter(file => /^kitEngine\.worker-[\w-]+\.js$/.test(file))
  assert.equal(workers.length, 1, 'expected one built kit editor worker in ' + assets)
  const root = path.join(tmp, 'site')
  fs.mkdirSync(root)
  fs.copyFileSync(path.join(assets, workers[0]), path.join(root, workers[0]))
  fs.cpSync(engine, path.join(root, 'engine'), { recursive: true })
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>Slide plan test</title>')
  server = await preview({ configFile: false, root, build: { outDir: root }, preview: { host: '127.0.0.1', port: 0 } })
  browser = await chromium.launch()
  const page = await browser.newPage()
  await page.goto(server.resolvedUrls.local[0])
  const result = await page.evaluate(async file => {
    const worker = new Worker(file, { type: 'module' })
    let id = 0
    // Requests are sequential. The worker can send font events between replies.
    const call = (method, fields = {}) => new Promise((resolve, reject) => {
      const requestId = ++id
      const timer = setTimeout(() => reject(new Error(method + ' timed out')), 30_000)
      worker.onerror = event => {
        clearTimeout(timer)
        reject(new Error(event.message))
      }
      worker.onmessage = ({ data }) => {
        if (data.id !== requestId) return
        clearTimeout(timer)
        if (data.ok) resolve(data.value)
        else reject(new Error(data.error))
      }
      worker.postMessage({ id: requestId, request: { method, ...fields } })
    })
    const manifest = { kitId: 'kit.slide', module: 'kition_slide_kit', base: './engine/', documentClass: 'SlideDocument', setup: [{ method: 'setSingle', args: [true] }] }
    const name = 'plan.pptx'
    const origin = { kind: 'agent', principal: 'test' }
    const execute = step => call('execute', { ...step, origin })
    const plan = params => call('premiseRead', { name: 'plan', params })
    try {
      await call('create', { manifest, name, width: 960, height: 540 })
      const { bytes } = await call('save')
      await call('open', { manifest, name, bytes, lent: null, kdmState: { follow: true, stored: null } })
      // A newline in one text run round-trips differently through PPTX. The edit also creates undo history.
      await execute({
        command: 'drawing.insert',
        params: {
          kind: 'textBox',
          frame: { x: 40, y: 40, width: 500, height: 80 },
          text: { paragraphs: [{ runs: [{ text: 'First line\nSecond line', fontSize: 36 }] }] },
        },
      })
      await call('save')
      const saved = await call('markSaved')
      const before = await call('modelVersion')
      const add = { command: 'slide.new', params: { at: 2, layout: 'blank' } }
      const paint = { command: 'slide.background', params: { color: { rgb: '#102B36' } } }
      const { token } = await plan({ action: 'begin', step: 1, steps: [add] })
      try {
        await plan({ action: 'read', token, method: 'under', params: { ...paint, step: 1 } })
        await plan({ action: 'advance', token, step: 2, steps: [paint] })
      } finally {
        await plan({ action: 'end', token })
      }
      const afterPlan = await call('modelVersion')
      await execute(add)
      await execute(paint)
      const inspection = await call('execute', { command: 'slide.inspect', params: { index: 1 }, origin: { kind: 'person', principal: 'test' } })
      return { canUndo: saved.canUndo, token, before, afterPlan, after: await call('modelVersion'), slide: JSON.parse(inspection.result) }
    } finally {
      worker.terminate()
    }
  }, './' + workers[0])
  assert.ok(result.canUndo, 'the saved document still has undo history')
  assert.ok(result.token)
  assert.ok(result.before)
  assert.equal(result.afterPlan, result.before, 'planning leaves the live KDM state at its inspected version')
  assert.notEqual(result.after, result.before)
  assert.equal(result.slide.background.color.rgb.toUpperCase(), '#102B36')
  console.log('PASS', workers[0], 'planned and applied slide.new + slide.background')
} finally {
  await browser?.close()
  await server?.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}
