import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// The viewer example's page, run by serve.mjs. It imports @kition/sdk/embed as an integrator
// would: the built library (`pnpm example:viewer` builds it), not its sources.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: {
    alias: {
      '@kition/sdk/embed': fileURLToPath(new URL('../../packages/embed/dist/index.js', import.meta.url)),
    },
  },
  clearScreen: false,
})
