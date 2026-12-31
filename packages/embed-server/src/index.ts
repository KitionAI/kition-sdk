/**
 * `@kition/embed-server`: the embed server for URL embedding (docs/platform/url-embedding.md,
 * docs/sdk/url.md). `createEmbedServer` answers a Node `http` handler; `startEmbedServer` listens,
 * and serves kit packages from a directory on a second port when asked.
 */
import { createServer, type Server } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { createEmbedServer, type EmbedServerConfig } from './server'

export { createEmbedServer, documentDataBody, splitDocumentData, DATA_VERSION_HEADER, FILE_STAMP_HEADER, type EmbedServerConfig, type Integrator, type KitRoute } from './server'
export { callbackHeaders, signCallback, verifyCallback, CALLBACK_SKEW_SECS } from './callbacks'
export { makeSession, readSession, type Session } from './session'

const listen = (server: Server, port: number, host: string) =>
  new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve((server.address() as { port: number }).port))
  })

/** The path in the directory of kit packages that `url` names. */
const pathIn = (url: string) => normalize(decodeURIComponent(new URL(url, 'http://kits').pathname)).replace(/^[/\\]+/, '')

/** What the directory `dir` of kit packages serves at `url`; `null`: nothing, or a path that leads out of it. */
async function served(dir: string, url: string) {
  const relative = pathIn(url)
  if (relative.startsWith('..') || relative.includes(`${sep}..`)) return null
  return readFile(join(dir, relative.endsWith(sep) || !relative ? join(relative, 'index.html') : relative)).catch(() => null)
}

/**
 * Listens on `port` (0: any free one). With `kitsDir`, also serves the kit packages there on
 * `kitsPort`, another origin, and `kitsUrl` defaults to it.
 */
export async function startEmbedServer(config: Omit<EmbedServerConfig, 'kitsUrl'> & { kitsUrl?: string; port?: number; host?: string; kitsDir?: string; kitsPort?: number }) {
  const host = config.host ?? '127.0.0.1'
  let kits: Server | null = null
  let kitsUrl = config.kitsUrl
  let kitManifest = config.kitManifest
  if (config.kitsDir) {
    const dir = config.kitsDir
    kitManifest ??= async (path) => JSON.parse((await served(dir, path))?.toString('utf8') ?? 'null') as unknown
    kits = createServer(async (request, response) => {
      const relative = pathIn(request.url ?? '/')
      const bytes = await served(dir, request.url ?? '/')
      if (!bytes) {
        response.writeHead(404).end()
        return
      }
      const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json' }[extname(relative) || '.html']
      response.writeHead(200, { 'content-type': type ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' })
      response.end(bytes)
    })
    const port = await listen(kits, config.kitsPort ?? 0, host)
    kitsUrl ??= `http://${host}:${port}/`
  }
  if (!kitsUrl) throw new Error('kitsUrl or kitsDir is needed')
  const server = createServer(createEmbedServer({ ...config, kitsUrl, ...(kitManifest ? { kitManifest } : {}) }))
  const port = await listen(server, config.port ?? 0, host)
  return {
    url: `http://${host}:${port}`,
    kitsUrl,
    close: async () => {
      await new Promise((resolve) => server.close(resolve))
      if (kits) await new Promise((resolve) => kits!.close(resolve))
    },
  }
}
