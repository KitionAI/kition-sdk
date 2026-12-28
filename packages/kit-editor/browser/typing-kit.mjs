// The typing kit (this folder: a small engine and its editor page) under Vite's development server, for the
// browser tests here and in the packages that show a kit.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * Runs `run(page, origin)` on the typing kit in `which` (`chromium`, `webkit` or `all`) and prints what it
 * answers, or how it failed; answers how many failed. The page may also load the files in `folders` (`/@fs/`).
 */
export async function runOnTypingKit(which, run, folders = []) {
  const { chromium, webkit } = await import('@playwright/test')
  const { createServer } = await import('vite')
  const sdk = path.resolve(here, '..', '..', '..')
  const server = await createServer({
    root: here,
    configFile: false,
    logLevel: 'error',
    resolve: { dedupe: ['react', 'react-dom'] },
    esbuild: { jsx: 'automatic' },
    worker: { format: 'es' },
    server: { host: '127.0.0.1', port: 0, fs: { allow: [sdk, path.resolve(sdk, '..', 'kition-tessera'), ...folders] } },
  })
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}/`
  let failures = 0
  for (const name of which === 'all' ? ['chromium', 'webkit'] : [which]) {
    const browser = await (name === 'webkit' ? webkit : chromium).launch()
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
    try {
      console.log(`PASS ${name}: ${await run(page, origin)}`)
    } catch (error) {
      failures += 1
      console.log(`FAIL ${name}: ${error instanceof Error ? error.stack : String(error)}`)
    } finally {
      await browser.close()
    }
  }
  await server.close()
  return failures
}
