/**
 * The files the kits share, end to end (`pnpm test:gateway:resources`; docs/standards/kit-resources.md):
 * Design's editor in the gateway's page and Table's program under `kition mcp`, both built beside
 * this checkout and installed into an empty Kition home from a registry of the test's own
 * (local-packages.ts), which can be slow or gone.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, test, type Frame, type Page } from '@playwright/test'
import { environment, kition, McpClient, openUrl, repo, scratch, startGateway, type Gateway } from './helpers'
import { packKits, Registry } from './local-packages'
import { kitFrame, opened, watch } from './page'

/** Text only a font of Chinese has, and text only a font of Korean has (its letters are narrower than a full square, so a wrong measure shows). */
const CHINESE = '\u5b63\u5ea6\u8ba1\u5212'
const KOREAN = '\ubd84\uae30\uacc4\ud68d'
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="120"><text x="200" y="80" font-size="40" text-anchor="middle">${CHINESE}</text></svg>`
/** Longer than the pause of a host between two tries for a file it could not get. */
const TRIED_AGAIN_MS = 2500

type Tool = { structured: Record<string, any>; images: string[] }
type Step = { command: string; params: Record<string, unknown> }
type Connection = {
  ai: { run: (steps: Step[], save: boolean) => Promise<unknown>; inspect: () => Promise<{ details: { layers: number } }> }
  model: { describe: () => Promise<any>; batch: (request: { ops: never[]; load: Array<{ target: string }> }) => Promise<any> }
}

let packed: Awaited<ReturnType<typeof packKits>>
let stage: string
/** The versions of Table: its own, and a later one with the same shared files. */
let table: string[]
test.beforeAll(async () => {
  stage = scratch('resources-packages').base
  packed = await packKits(stage, { design: 1, table: 2 })
  table = Object.keys(packed.index.kits.table.versions)
})
test.afterAll(() => fs.rmSync(stage, { recursive: true, force: true }))

/** What a test stops and removes when it ends. */
let ending: Array<() => unknown> = []
test.afterEach(async () => {
  for (const end of ending.reverse()) await end()
  ending = []
})

/** A registry, a Kition home and a workspace of one test, with two empty designs and a table in it. */
async function world(name: string) {
  const registry = await new Registry(packed.files).start()
  const { base, home, workspace } = scratch(name)
  ending.push(() => fs.rmSync(base, { recursive: true, force: true }), () => registry.stop())
  /** The index with Table up to `version`. */
  const indexUpTo = (version: string) => {
    const index = structuredClone(packed.index)
    for (const later of table.slice(table.indexOf(version) + 1)) delete index.kits.table.versions[later]
    const file = path.join(base, `index-${version}.json`)
    fs.writeFileSync(file, JSON.stringify(index))
    return file
  }
  fs.copyFileSync(path.join(repo, '../kition-table/conformance/basic.ktable'), path.join(workspace, 'basic.ktable'))
  for (const name of ['a.kdesign', 'b.kdesign']) fs.copyFileSync(path.join(repo, '../kition-design/conformance/check-empty-component.kdesign'), path.join(workspace, name))
  const env = environment(home, { KITION_INDEX: indexUpTo(table[0]), KITION_NPM_REGISTRY: registry.url })
  const resources = path.join(home, 'resources')
  return {
    registry, workspace, env, resources, indexUpTo,
    /** The files of the home's folder, by their names in it: `fonts/<sha256>.ttf`. */
    held: () =>
      (fs.existsSync(resources) ? fs.readdirSync(resources, { recursive: true, withFileTypes: true }) : [])
        .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
        .map((entry) => path.relative(resources, path.join(entry.parentPath, entry.name)))
        .sort(),
    /** `kition kit <args>`; the registry it asks is in this process, so nothing here may block. */
    kit: async (...args: string[]) => (await promisify(execFile)(kition, ['kit', ...args], { env })).stdout,
    async gateway() {
      const served = await startGateway(home, workspace, [], env)
      ending.push(served.stop)
      return served
    },
    /** `kition mcp` on its own: the kits' programs, not an editor that is open. */
    async mcp() {
      const client = new McpClient(home, workspace, ['--no-relay'], env)
      ending.push(() => client.stop())
      await client.initialize()
      return client
    },
    async openDesign(page: Page, name = 'a.kdesign') {
      const started = Date.now()
      await page.goto(openUrl(home, workspace, name, false, env))
      await opened(page)
      return Date.now() - started
    },
  }
}
type World = Awaited<ReturnType<typeof world>>

const inDesign = <T>(page: Page, act: (connection: Connection, given: T) => Promise<any>, given: T) =>
  page.evaluate(`(${act})(window.kitionGatewayPage.state.connection, ${JSON.stringify(given)})`) as Promise<any>
const layers = (page: Page): Promise<number> => inDesign(page, async ({ ai }) => (await ai.inspect()).details.layers, null)

/** The boxes of the layers with `text`, as the design stores them: x, y, width and height. */
async function boxes(page: Page, text: string): Promise<number[][]> {
  const objects = await inDesign(
    page,
    async ({ model }) => {
      const { types, rootId } = await model.describe()
      const refs = (value: any): string[] => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(refs) : [])
      const seen = new Set<string>([rootId])
      const objects = []
      for (let wave: string[] = [rootId]; wave.length; ) {
        const { loaded } = await model.batch({ ops: [], load: wave.map((target) => ({ target })) })
        wave = []
        for (const object of loaded) {
          objects.push(object)
          for (const [name, value] of Object.entries(object.fields)) {
            if (!types[types[object.type]?.fields?.[name]?.of]) continue
            for (const id of refs(value)) if (!seen.has(id)) wave.push((seen.add(id), id))
          }
        }
      }
      return objects
    },
    null,
  )
  return objects
    .filter(({ type, fields }: any) => type === 'Node' && JSON.stringify(fields.text)?.includes(text))
    .map(({ fields: { frame } }: any) => [frame.transform.e, frame.transform.f, frame.width, frame.height])
}

/** What the editor tells the person now. */
const notices = (frame: Frame) => frame.locator('[role=status], [role=alert]').allTextContents()

/** Drops the SVG on the canvas, as a person does. */
async function dropSvg(page: Page) {
  await kitFrame(page).evaluate((svg) => {
    const surface = document.querySelector('[data-testid="kit-canvas-surface"]')!
    const box = surface.getBoundingClientRect()
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File([svg], 'a.svg', { type: 'image/svg+xml' }))
    const at = { bubbles: true, cancelable: true, dataTransfer, clientX: box.left + 200, clientY: box.top + 200 }
    for (const type of ['dragenter', 'dragover', 'drop']) surface.dispatchEvent(new DragEvent(type, at))
  }, SVG)
}
/** Drops the SVG and answers how long its text took to be in the design. */
async function importSvg(page: Page) {
  const before = await layers(page)
  const started = Date.now()
  await dropSvg(page)
  await expect.poll(() => layers(page), { timeout: 65_000 }).toBeGreaterThan(before)
  return Date.now() - started
}

/** Writes Chinese in Table's first record. */
async function writeChinese(mcp: McpClient) {
  const { structured }: Tool = await mcp.answer('kit_inspect', { path: 'basic.ktable' })
  const [first] = structured.details.tables
  const values = { [first.fields[0].id]: CHINESE }
  await mcp.call('kit_run', { path: 'basic.ktable', steps: [{ command: 'record.set', params: { records: [{ id: first.records.records[0].id, values }] } }] })
}
/** What Table draws of its file. */
async function picture(mcp: McpClient) {
  const { images } = await mcp.answer('kit_inspect', { path: 'basic.ktable', preview: true })
  expect(images.length).toBeGreaterThan(0)
  return images[0]
}

test('an editor and a program that want the same files at once get each of them once', async ({ page, context }) => {
  const here = await world('resources-once')
  await here.gateway()
  const mcp = await here.mcp()
  const problems = watch(page)
  const [cold, drawn] = await Promise.all([
    here.openDesign(page).then(async (ms) => (await importSvg(page), ms)),
    writeChinese(mcp).then(() => picture(mcp)),
  ])
  const stored = await boxes(page, CHINESE)
  expect(stored).toHaveLength(1)
  const asked = here.registry.resources()
  expect(new Set(asked).size, asked.join(', ')).toBe(asked.length)
  expect(asked).toContain('@kition/resource-fonts-droid-sans-fallback 200')
  const files = here.held()
  expect(new Set(files.map((file) => file.split('.')[0])).size).toBe(files.length)

  // With every file there: the same boxes and the same picture, and nothing asked for again.
  const second = await context.newPage()
  const warm = await here.openDesign(second, 'b.kdesign')
  await importSvg(second)
  expect(await boxes(second, CHINESE)).toEqual(stored)
  expect(await picture(await here.mcp())).toBe(drawn)
  expect(here.registry.resources()).toEqual(asked)
  expect(here.held()).toEqual(files)
  expect(problems).toEqual([])
  console.log(`opened in ${cold} ms with no file there and ${warm} ms with every file`)
})

test('without a connection what would store a wrong measure is refused, and it is done once the connection is back', async ({ page }) => {
  const here = await world('resources-offline')
  await here.kit('install', 'table', 'design')
  fs.rmSync(here.resources, { recursive: true, force: true })
  here.registry.online = false
  await here.gateway()
  const mcp = await here.mcp()
  await here.openDesign(page)
  await writeChinese(mcp)
  // The program names the file it lacks, and still reads the document.
  await expect(picture(mcp)).rejects.toThrow(/fonts\//)
  await mcp.call('kit_inspect', { path: 'basic.ktable' })

  const before = await layers(page)
  await dropSvg(page)
  await expect.poll(() => notices(kitFrame(page))).toContainEqual(expect.stringMatching(/Not done: .* could not be downloaded/))
  expect(await layers(page)).toBe(before)

  here.registry.online = true
  await page.waitForTimeout(TRIED_AGAIN_MS)
  await importSvg(page)
  expect(await boxes(page, CHINESE)).toHaveLength(1)
  await picture(mcp)
})

test('an import waits for a file that is slow to come, and stores what it stores with the file there', async ({ page, context }) => {
  const here = await world('resources-slow')
  here.registry.delay = 5000
  await here.gateway()
  await here.openDesign(page)
  expect(await importSvg(page)).toBeGreaterThan(1000)
  const stored = await boxes(page, CHINESE)
  const second = await context.newPage()
  await here.openDesign(second, 'b.kdesign')
  await importSvg(second)
  expect(await boxes(second, CHINESE)).toEqual(stored)
})

/** Types `text` in a new text on the canvas by hand, saves, and answers its box. */
async function type(page: Page, here: World, text: string) {
  const file = path.join(here.workspace, 'a.kdesign')
  const before = fs.statSync(file).mtimeMs
  const canvas = kitFrame(page).locator('[data-testid="kit-canvas-surface"]')
  await canvas.click({ position: { x: 40, y: 600 } })
  await page.keyboard.press('t')
  await canvas.click({ position: { x: 100, y: 550 } })
  // The editor puts its text field on the caret once the new text is open.
  await expect(kitFrame(page).getByTestId('kit-text-sink')).toHaveAttribute('style', /left/)
  await page.keyboard.insertText(text)
  await page.keyboard.press('Escape')
  await expect.poll(() => boxes(page, text)).toHaveLength(1)
  await page.keyboard.press('ControlOrMeta+s')
  await expect.poll(() => fs.statSync(file).mtimeMs).toBeGreaterThan(before)
  return boxes(page, text)
}

test('typing goes on without the font, says so, and the next opening measures it with the font', async ({ context }) => {
  const here = await world('resources-typing')
  const file = path.join(here.workspace, 'a.kdesign')
  const empty = fs.readFileSync(file)
  let served: Gateway = await here.gateway()
  const visit = async <T>(act: (page: Page) => Promise<T>) => {
    const page = await context.newPage()
    await here.openDesign(page)
    const answer = await act(page)
    await page.close()
    return answer
  }
  await visit((page) => type(page, here, KOREAN))
  const everything = here.held()
  // The font may have come while the first text was typed, so what is right is typed with it there.
  fs.writeFileSync(file, empty)
  const right = await visit((page) => type(page, here, KOREAN))

  await served.stop()
  fs.writeFileSync(file, empty)
  const lock = JSON.parse(fs.readFileSync(path.join(repo, '../kition-design/resources.lock.json'), 'utf8')) as { files: Array<{ path: string; sha256: string }> }
  const interface_ = lock.files.filter(({ path: at }) => at.startsWith('fonts/inter/')).map(({ sha256 }) => sha256)
  for (const name of everything) if (!interface_.includes(path.basename(name).split('.')[0])) fs.rmSync(path.join(here.resources, name))
  here.registry.online = false
  served = await here.gateway()
  await visit(async (page) => {
    await type(page, here, KOREAN)
    await expect.poll(() => notices(kitFrame(page))).toContainEqual(expect.stringMatching(/could not be downloaded/))
  })
  here.registry.online = true
  await new Promise((done) => setTimeout(done, TRIED_AGAIN_MS))
  await visit((page) => expect.poll(() => boxes(page, KOREAN)).toEqual(right))
})

test('a new version of a kit with the same files downloads none of them', async () => {
  const here = await world('resources-upgrade')
  await here.kit('install', 'table')
  const files = here.held()
  const from = here.registry.asked.length
  here.env.KITION_INDEX = here.indexUpTo(table[1])
  expect(await here.kit('upgrade', 'table')).toContain(`upgraded table ${table[0]} -> ${table[1]}`)
  expect(here.registry.resources(from)).toEqual([])
  expect(here.held()).toEqual(files)
})
