import config from './playwright.config'

// The files the kits share, end to end (`pnpm test:gateway:resources`, local only: it needs Design
// and Table built beside this checkout, e2e/local-packages.ts): e2e/resources.e2e.ts.
export default { ...config, testMatch: /resources\.e2e\.ts$/ }
