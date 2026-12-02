#!/usr/bin/env node
/**
 * Runs the example integrator page and the kit packages it embeds on two origins, as a real
 * deployment would: the page (Vite) on 127.0.0.1:EMBED_APP_PORT (5310), and the kit packages from
 * KITION_KITS_DIR (default: the sibling Kition checkout's public/kits) on 127.0.0.1:EMBED_KITS_PORT
 * (5311). The page embeds the Note kit, whose package is note-ui/ there.
 *
 * The kit origin (kit-origin.mjs) serves the packages with the policy the Kit UI protocol asks for
 * (UI-H3). Build @kition/sdk/embed first (`pnpm example:embed` does).
 *
 * With EMBED_WORKSPACE set to a folder, the page keeps its files there (workspace.mjs) instead of
 * in the browser, so an agent can edit the same files over MCP (examples/agent-mcp), headless on the
 * folder or, through agent-relay.mjs, in the editor the person has open (`editor.agentPort`).
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { kitsDir, pagePolicy, serveKits } from './kit-origin.mjs'
import { workspaceFiles } from './workspace.mjs'

const { agentRelays } = process.env.EMBED_WORKSPACE ? await import('./agent-relay.mjs') : {}

const here = path.dirname(fileURLToPath(import.meta.url))
const sdkRoot = path.resolve(here, '..', '..')
const host = '127.0.0.1'
const appPort = Number(process.env.EMBED_APP_PORT || 5310)
const kitsPort = Number(process.env.EMBED_KITS_PORT || 5311)
const appOrigin = `http://${host}:${appPort}`
const kitsOrigin = `http://${host}:${kitsPort}`
const workspace = process.env.EMBED_WORKSPACE ? path.resolve(process.env.EMBED_WORKSPACE) : null

await serveKits({ host, port: kitsPort, appOrigin })
const app = await createServer({
  configFile: path.join(here, 'vite.config.ts'),
  define: {
    __KITS_ORIGIN__: JSON.stringify(kitsOrigin),
    __WORKSPACE__: JSON.stringify(Boolean(workspace)),
  },
  plugins: [
    ...(workspace
      ? [
          {
            name: 'workspace-files',
            configureServer: (server) => {
              server.middlewares.use('/api/files', workspaceFiles(workspace))
              server.middlewares.use('/api/agent', agentRelays())
            },
          },
        ]
      : []),
  ],
  server: { host, port: appPort, strictPort: true, headers: { 'content-security-policy': pagePolicy(kitsOrigin) } },
})
await app.listen()
console.log(`kit packages: ${kitsOrigin}/ (from ${path.relative(sdkRoot, kitsDir) || kitsDir})`)
console.log(`embed example: ${appOrigin}/`)
if (workspace) console.log(`files: ${workspace}`)
