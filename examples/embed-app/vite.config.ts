import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// The example page, run by serve.mjs. It imports @kition/sdk/embed and @kition/sdk/script as an integrator
// would: the built libraries (`pnpm example:embed` builds them), not their sources.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: {
    alias: {
      '@kition/sdk/embed': fileURLToPath(new URL('../../packages/embed/dist/index.js', import.meta.url)),
      '@kition/sdk/script/kits/note': fileURLToPath(new URL('../../packages/script/dist/kits/note.js', import.meta.url)),
      '@kition/sdk/script': fileURLToPath(new URL('../../packages/script/dist/index.js', import.meta.url)),
    },
  },
  clearScreen: false,
})
