import { defineConfig } from 'vitest/config'

export default defineConfig({
  // A string tsconfig skips the lookup, which otherwise climbs to the desktop app's tsconfig.
  oxc: { tsconfig: false },
  test: {
    include: ['test/**/*.test.ts'],
    // Each file starts its own wrangler dev; one at a time keeps ports and CPU calm.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000
  }
})
