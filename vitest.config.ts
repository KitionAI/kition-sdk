import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // @kition/tessera is linked from a kition-tessera checkout with its own React; one React for the tests.
    dedupe: ['react', 'react-dom'],
    // The DeepSeek Harness plugin is no package of the workspace: it takes the page's protocol as its build does (build-client.mjs).
    alias: { '@kition/gateway-page': fileURLToPath(new URL('packages/gateway-page/src/index.ts', import.meta.url)) },
  },
  test: {
    // Kition Base's tests are run in its own repository.
    exclude: [...configDefaults.exclude, 'base/**'],
    // Tessera's floating layers (LayerPortal) use Radix from the checkout: bundled, it takes the one React too.
    server: { deps: { inline: [/radix-ui/] } },
  },
})
