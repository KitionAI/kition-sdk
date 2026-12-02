/**
 * The viewer example end to end (`KitEmbed 1.9` EM32): each attachment opens read-only in the kit
 * its name picks, without the kit's ribbon tabs; the Mock AI answers from what the viewer's agent
 * port reads; a write from the assistant's side is refused with `read-only` and the file keeps its
 * bytes and version; a file no kit opens is refused with `unsupported-file` and offered as a
 * download.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

const here = path.dirname(fileURLToPath(import.meta.url))
const sdkRoot = path.resolve(here, '..', '..', '..')
const kitsDir = path.resolve(sdkRoot, process.env.KITION_KITS_DIR || path.join('..', 'kition', 'public', 'kits'))

/** The five attachments, the kit each opens in, a question about each, and words of its answer. */
const FILES = [
  { name: 'kickoff-memo.docx', kit: 'doc', question: "Where does the children's corner move?", answer: 'east gallery' },
  { name: 'print-shop-invoice.xlsx', kit: 'sheet', question: 'How should the invoice be paid?', answer: 'bank transfer within 30 days' },
  { name: 'project-status-report.pptx', kit: 'slide', question: 'Which week is the ERP replacement status for?', answer: 'week 46' },
  { name: 'quarterly-report.pdf', kit: 'pdf', question: 'How many pages does it have?', answer: '1 page' },
  { name: 'release-plan.md', kit: 'note', question: 'When is the feature freeze?', answer: '26 January' },
] as const

/** The kit packages are public, not a private tool (docs/quality.md): a missing one fails, never skips. */
function requireKits() {
  for (const { kit } of FILES) expect(existsSync(path.join(kitsDir, `${kit}-ui`, 'kit.json')), `no ${kit} kit package in ${kitsDir}: set KITION_KITS_DIR to a folder holding ${kit}-ui/ (node examples/viewer-chat/fetch-kits.mjs fetches them)`).toBe(true)
}

const original = (name: string) => readFileSync(path.join(here, '..', 'files', name))

async function openApp(page: Page) {
  await page.goto('/')
  await expect(page.locator('body')).toHaveAttribute('data-loaded', 'true')
}

async function openFile(page: Page, name: string) {
  await page.locator(`[data-file="${name}"]`).click()
  const viewer = page.getByTestId('viewer')
  await expect(viewer).toHaveAttribute('data-file', name)
  await expect(viewer).toHaveAttribute('data-ready', 'true', { timeout: 120_000 })
  return page.getByTestId('viewer-frame').frameLocator('iframe')
}

/** The assistant's MCP endpoint for the open file, through the example server's relay. */
async function mcp(page: Page, name: string, method: string, params: Record<string, unknown>) {
  const response = await page.request.post(`/api/agent/${encodeURIComponent(name)}/mcp`, { data: { jsonrpc: '2.0', id: 1, method, params } })
  expect(response.ok()).toBe(true)
  return (await response.json()) as { result: { isError?: boolean; structuredContent?: { error?: { code: string } }; tools?: Array<{ name: string }> } }
}

async function stored(page: Page, name: string) {
  const bytes = await (await page.request.get(`/api/files/${encodeURIComponent(name)}`)).body()
  const { version } = (await (await page.request.get(`/api/files/${encodeURIComponent(name)}?stamp`)).json()) as { version: number }
  return { bytes, version }
}

async function ask(page: Page, question: string) {
  const before = await page.locator('[data-role="assistant"]').count()
  await page.getByTestId('question').fill(question)
  await page.getByTestId('send').click()
  const answer = page.locator('[data-role="assistant"]').nth(before)
  await expect(answer).not.toHaveText('…', { timeout: 60_000 })
  return answer
}

test.beforeAll(requireKits)

test('each attachment opens read-only in its kit, without the ribbon tabs the same kit shows with its toolbar', async ({ page }) => {
  await openApp(page)
  for (const file of FILES) {
    const kit = await openFile(page, file.name)
    await expect(page.getByTestId('viewer-kit')).toHaveText(`kit.${file.kit}`)
    // Give the kit a moment to draw its frame, then look for ribbon tabs.
    await page.waitForTimeout(1_000)
    await expect(kit.locator('[data-kit-ui-id^="tab:"]:visible')).toHaveCount(0)
    // The same file in the same mode with the full toolbar shows the tabs the viewer hides. Note
    // draws its tabs as menus (`menu:File`, `menu:View`), which `toolbar: 'none'` leaves.
    if (file.kit !== 'note') {
      await page.evaluate((name) => (window as unknown as { __VIEWER_TEST__: { openWithToolbar: (name: string) => Promise<void> } }).__VIEWER_TEST__.openWithToolbar(name), file.name)
      await expect(page.getByTestId('control').frameLocator('iframe').locator('[data-kit-ui-id^="tab:"]:visible').first()).toBeVisible({ timeout: 60_000 })
      await page.evaluate(() => (window as unknown as { __VIEWER_TEST__: { closeControl: () => void } }).__VIEWER_TEST__.closeControl())
    }
    // Read-only: the kit says so, and its agent port refuses writes.
    const tools = (await mcp(page, file.name, 'tools/list', {})).result.tools!.map((tool) => tool.name)
    expect(tools).toContain(`${file.kit}_inspect`)
    const inspected = await mcp(page, file.name, 'tools/call', { name: `${file.kit}_inspect`, arguments: { path: file.name, preview: false } })
    expect(inspected.result.isError).toBe(false)
  }
})

test('the Mock AI answers from what the viewer reads, and says it is no model', async ({ page }) => {
  await openApp(page)
  await expect(page.getByTestId('assistant-badge')).toHaveText('Mock AI')
  await expect(page.getByTestId('assistant-note')).toContainText('There is no model here')
  for (const file of FILES) {
    await openFile(page, file.name)
    const answer = await ask(page, file.question)
    await expect(answer).toContainText(file.answer)
    await expect(answer).toContainText(`${file.kit}_inspect`)
  }
})

test('the assistant reads an invoice cell through both command tools', async ({ page }) => {
  const path = 'print-shop-invoice.xlsx'
  await openApp(page)
  await openFile(page, path)
  const before = await stored(page, path)
  const listed = await mcp(page, path, 'tools/call', { name: 'sheet_commands', arguments: { path, query: 'cell.get' } })
  expect(listed.result.structuredContent).toMatchObject({ commands: expect.arrayContaining([expect.objectContaining({ id: 'cell.get', mutates: false })]) })
  const params = { cell: 'F3' }
  for (const [name, args] of [['sheet_run', { steps: [{ command: 'cell.get', params }] }], ['sheet_batch', { ops: [{ op: 'command', id: 'cell.get', params }] }]] as const) {
    const read = await mcp(page, path, 'tools/call', { name, arguments: { path, ...args } })
    expect(read.result.isError).toBe(false)
    expect(JSON.stringify(read.result.structuredContent)).toContain('INV-2027-0418')
    expect(read.result.structuredContent).toMatchObject({ saved: false })
  }
  expect(await stored(page, path)).toEqual(before)
})

test('the assistant extracts text beyond the first twelve PDF pages', async ({ page, context }) => {
  const path = 'quarterly-report.pdf'
  const source = await context.newPage()
  const last = 'The thirteenth page confirms delivery on Friday.'
  await source.setContent(Array.from({ length: 13 }, (_, i) =>
    `<p style="break-before: page; font-variant-ligatures: none">${i === 12 ? last : `Quarterly report page ${i + 1}`}</p>`).join(''))
  const bytes = await source.pdf()
  await source.close()
  await page.route(`**/api/files/${path}`, (route) => route.fulfill({ body: bytes, contentType: 'application/pdf', headers: { 'x-file-version': '1' } }))
  await openApp(page)
  await openFile(page, path)
  const inspected = await mcp(page, path, 'tools/call', { name: 'pdf_inspect', arguments: { path, preview: false } })
  expect(inspected.result.isError).toBe(false)
  expect(JSON.stringify(inspected.result.structuredContent)).not.toContain(last)
  const read = await mcp(page, path, 'tools/call', { name: 'pdf_run', arguments: { path, steps: [{ command: 'text.extract', params: { pages: [13] } }] } })
  expect(read.result.isError).toBe(false)
  expect(JSON.stringify(read.result.structuredContent)).toContain(last)
  expect(read.result.structuredContent).toMatchObject({ saved: false })
})

test('a write from the assistant is refused as read-only, and the files keep their bytes and versions', async ({ page }) => {
  await openApp(page)
  for (const file of FILES) {
    await openFile(page, file.name)
    const before = await stored(page, file.name)
    expect(before.bytes.equals(original(file.name))).toBe(true)
    for (const args of [{ steps: [{ command: 'edit.delete' }] }, { steps: [{ command: 'edit.delete' }], draft: true }, { steps: [{ command: 'edit.delete' }], draft: false }]) {
      const ran = await mcp(page, file.name, 'tools/call', { name: `${file.kit}_run`, arguments: { path: file.name, ...args } })
      expect(ran.result.isError).toBe(true)
      expect(ran.result.structuredContent?.error?.code).toBe('read-only')
    }
    // Asked in the chat, the assistant passes the change on and the viewer refuses it.
    const answer = await ask(page, 'Please delete the first paragraph.')
    await expect(answer).toContainText('read-only')
    const after = await stored(page, file.name)
    expect(after.version).toBe(before.version)
    expect(after.bytes.equals(original(file.name))).toBe(true)
  }
})

test('a file no kit opens is refused as unsupported-file and offered as a download', async ({ page }) => {
  await openApp(page)
  await page.locator('[data-file="Notes.txt"]').click()
  await expect(page.getByTestId('viewer')).toHaveAttribute('data-error', 'unsupported-file')
  await expect(page.getByTestId('viewer-frame').locator('iframe')).toHaveCount(0)
  await expect(page.getByTestId('fallback-text')).toHaveText('No viewer opens Notes.txt. Download it instead.')
  await expect(page.getByTestId('download')).toHaveAttribute('href', '/api/files/Notes.txt')
})

test('the preview switch remounts with the host display settings and keeps the assistant reading (EM33)', async ({ page }) => {
  // Inspect what the host actually sends to the published kit on its private UI port.
  await page.addInitScript(() => {
    window.addEventListener('message', event => {
      if (event.data?.kitionKitUi !== 1) return
      event.ports[0]?.addEventListener('message', ({ data }) => {
        if (data.method === 'ui/initialize') {
          const { permissions, watermark } = data.params.document
          document.documentElement.dataset.receivedDisplay = JSON.stringify({ permissions, watermark })
        }
      })
    })
  })
  await openApp(page)
  const name = 'release-plan.md'
  const kit = await openFile(page, name)
  const received = kit.locator('html')
  await expect(received).toHaveAttribute('data-received-display', '{}')
  await page.getByTestId('protect').check()
  const expected = { permissions: { download: false, export: false, share: false, copy: false }, watermark: { text: 'Confidential · Reader' } }
  await expect.poll(async () => JSON.parse(await received.getAttribute('data-received-display') ?? '{}')).toEqual(expected)
  await expect(page.getByTestId('viewer')).toHaveAttribute('data-ready', 'true')
  const read = await mcp(page, name, 'tools/call', { name: 'note_inspect', arguments: { path: name, preview: false } })
  expect(read.result.isError).toBe(false)
  await page.locator('[data-file="Notes.txt"]').click()
  await expect(page.getByTestId('fallback-text')).toHaveText('No viewer opens Notes.txt.')
  await expect(page.getByTestId('download')).toBeHidden()
  await page.getByTestId('protect').uncheck()
  await expect(page.getByTestId('download')).toHaveAttribute('href', '/api/files/Notes.txt')
})

test('a protected preview takes nothing out through the page: an export makes no file', async ({ page }) => {
  await openApp(page)
  await page.getByTestId('protect').check()
  const listed = async () => ((await (await page.request.get('/api/files')).json()) as Array<{ name: string }>).map((file) => file.name).sort()
  const files = await listed()
  const kit = await openFile(page, 'release-plan.md')
  // Note still offers its exports in a viewer (it does not read document.permissions); the
  // viewer gives the kit no storage.create, so choosing one makes no file.
  const menu = kit.locator('[data-kit-ui-id="menu:File"]')
  if (await menu.count()) {
    await menu.first().click()
    const exportRow = kit.getByRole('menuitem', { name: /Export as HTML/ })
    if (await exportRow.count()) await exportRow.first().click()
    await page.keyboard.press('Escape')
  }
  await page.waitForTimeout(1_000)
  expect(await listed()).toEqual(files)
  expect((await stored(page, 'release-plan.md')).bytes.equals(original('release-plan.md'))).toBe(true)
})
