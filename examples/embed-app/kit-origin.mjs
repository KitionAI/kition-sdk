/**
 * The kit origin of the examples (embed-app, viewer-chat): the kit packages in `kitsDir` served on
 * their own origin, as a real deployment serves them, and the policies of the two origins.
 *
 * The kit origin serves its packages with the policy the Kit UI protocol asks for (UI-H3): their
 * own scripts and workers, 'wasm-unsafe-eval', nothing from other origins, and only the page's
 * origin may frame them.
 */
import { createReadStream, existsSync, statSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const sdkRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** KITION_KITS_DIR, or the sibling Kition checkout's public/kits. */
export const kitsDir = path.resolve(sdkRoot, process.env.KITION_KITS_DIR || path.join('..', 'kition', 'public', 'kits'))

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

/** UI-H3: the kit's own scripts, workers, and WebAssembly; nothing from elsewhere; framed only by the page. */
export function kitPolicy(appOrigin) {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data: blob:",
    "connect-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'self'",
    `frame-ancestors ${appOrigin}`,
  ].join('; ')
}

/**
 * The page's own policy (E5): kit frames only from the kit origin; Vite's own socket and inline
 * styles for its CSS injection in development.
 */
export function pagePolicy(kitsOrigin) {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    `frame-src ${kitsOrigin}`,
    "connect-src 'self' ws:",
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ')
}

/** Serves `kitsDir` on `host:port` for pages on `appOrigin`; exits when the folder is missing. */
export function serveKits({ host, port, appOrigin }) {
  if (!existsSync(kitsDir)) {
    console.error(`No kit packages at ${kitsDir}: set KITION_KITS_DIR to a folder holding the kit packages (<kit>-ui/, such as note-ui/).`)
    process.exit(1)
  }
  const policy = kitPolicy(appOrigin)
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${host}:${port}`)
    let file = path.join(kitsDir, decodeURIComponent(url.pathname))
    if (!file.startsWith(kitsDir + path.sep)) {
      response.writeHead(403).end()
      return
    }
    if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, 'index.html')
    if (!existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
      return
    }
    response.writeHead(200, {
      'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': statSync(file).size,
      'content-security-policy': policy,
      // The packages are public: any page may fetch them (a kit's own requests are same-origin).
      'access-control-allow-origin': '*',
      'cross-origin-resource-policy': 'cross-origin',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-cache',
    })
    if (request.method === 'HEAD') response.end()
    else createReadStream(file).pipe(response)
  })
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)))
}
