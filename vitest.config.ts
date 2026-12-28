import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // @kition/tessera is linked from a kition-tessera checkout with its own React; one React for the tests.
    dedupe: ['react', 'react-dom'],
  },
  test: {
    // Kition Base's tests are run in its own repository.
    exclude: [...configDefaults.exclude, 'base/**'],
    // Tessera's floating layers (LayerPortal) use Radix from the checkout: bundled, it takes the one React too.
    server: { deps: { inline: [/radix-ui/] } },
  },
})
